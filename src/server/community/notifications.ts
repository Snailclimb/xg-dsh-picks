import { sql } from "drizzle-orm";
import { readPublicCatalog } from "../catalog/public-runtime";
import { formatNotificationTitle, formatReleaseNoteExcerpt, truncateNotificationText } from "../../lib/notification-format";
import type { NotificationPage, NotificationItem, NotificationGroup } from "../../lib/notifications";
import { database } from "./db";
import { prepareUpdateInbox } from "./plugin-updates";

// Only the deployed public catalog is an update source. Draft observations never enter the inbox.
export async function notifications(userId: string, cursor?: { at: string; id: string }, ids?: string[], group: NotificationGroup = "all"): Promise<NotificationPage> {
  const catalog = await readPublicCatalog();
  const { publicCommunityPluginIds, publicPlugin, canonicalPluginId } = catalog;
  await prepareUpdateInbox(userId, catalog);
  const mapping = publicCommunityPluginIds.map(id => ({ id, canonical: canonicalPluginId(id) }));
  const result = await database().execute(sql`
    with catalog as (select * from jsonb_to_recordset(${JSON.stringify(mapping)}::jsonb)
      as p(id text, canonical text)),
    saved as (select p.canonical, min(f.created_at) as since from community_favorite f
      join catalog p on p.id = f.plugin_id where f.user_id = ${userId}::uuid group by p.canonical),
    events as (
      select u.id, u.kind, u.plugin_id, u.title, u.body,
        u.published_at as at, null::text as comment_id, u.source_url
      from community_update_delivery d join community_plugin_update u on u.id = d.update_id
      join catalog p on p.id = u.plugin_id where d.user_id = ${userId}::uuid
      union all
      select 'comment:' || c.id, case when t.user_id = ${userId}::uuid then 'reply' else 'comment' end,
        c.plugin_id, null::text as title, left(c.body, 160), c.created_at, c.id::text, null::text
      from community_comment c join catalog p on p.id = c.plugin_id
      left join community_comment t on t.id = c.reply_to_id and t.status = 'visible'
      left join saved s on s.canonical = p.canonical
      where c.status = 'visible' and c.user_id <> ${userId}::uuid
        and (t.user_id = ${userId}::uuid or (c.root_id is null and c.created_at > s.since))
      union all
      select 'like:' || c.id || ':' || l.user_id, 'like', c.plugin_id,
        null::text as title, '有人赞了你的评论：' || left(c.body, 120), l.created_at, c.id::text, null::text
      from community_like l join community_comment c on l.target = 'comment:' || c.id
      join catalog p on p.id = c.plugin_id
      where c.user_id = ${userId}::uuid and l.user_id <> ${userId}::uuid and c.status = 'visible'
    ), visible as (
      select e.*, r.event_id is not null as read,
        case when e.kind in ('version', 'github_release', 'announcement') then 'updates' else 'community' end as category
      from events e
      left join community_notification_read r on r.user_id = ${userId}::uuid and r.event_id = e.id
    ), totals as (
      select count(*)::int as total, count(*) filter (where not read)::int as unread,
        count(*) filter (where category = 'updates')::int as updates from visible
    ), page as (
      select * from visible
      where ${group === "all" ? sql`true` : sql`category = ${group}`}
        and ${ids ? sql`id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))` : sql`true`}
        and ${cursor ? sql`(at, id) < (${cursor.at}::timestamptz, ${cursor.id}::text)` : sql`true`}
      order by at desc, id desc limit ${ids ? 100 : 21}
    )
    select totals.*, page.* from totals left join page on true order by at desc, id desc
  `);
  const records = result.rows as unknown as {
    id: string; kind: NotificationItem["kind"]; plugin_id: string; title: string | null; body: string;
    at: string; comment_id: string | null; source_url: string | null; read: boolean; unread: number; total: number; updates: number;
  }[];
  const { total, updates, unread } = records[0];
  const rows = records.filter(row => row.id != null);
  const last = rows[19];
  return {
    rows: rows.slice(0, ids ? 100 : 20).map(row => {
      const canonical = canonicalPluginId(row.plugin_id);
      const component = row.plugin_id === canonical ? "" : `component=${encodeURIComponent(row.plugin_id)}&`;
      const plugin = publicPlugin(row.plugin_id)!;
      const title = formatNotificationTitle(row.kind, row.title);
      const text = row.kind === "github_release"
        ? formatReleaseNoteExcerpt(row.body, 320)
        : row.kind === "version" && row.source_url
          ? truncateNotificationText(row.body, 320)
          : row.body;
      return {
        id: row.id,
        kind: row.kind,
        pluginId: row.plugin_id,
        pluginName: plugin.name,
        pluginCategory: plugin.category,
        pluginRepositoryUrl: plugin.repositoryUrl,
        title,
        text,
        createdAt: new Date(row.at).toISOString(),
        read: row.read,
        sourceUrl: row.source_url,
        href: row.comment_id ? `/plugins/${canonical}?${component}discussion=${row.comment_id}#comments` : null,
      };
    }),
    unread, counts: { all: total, updates, community: total - updates },
    nextCursor: rows.length > 20 ? Buffer.from(JSON.stringify({ at: new Date(last.at).toISOString(), id: last.id })).toString("base64url") : null,
  };
}
