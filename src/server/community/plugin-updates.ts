import { and, desc, inArray, sql } from "drizzle-orm";
import { readPublicCatalog } from "../catalog/public-runtime";
import { database } from "./db";
import type { Plugin } from "../../data/catalog-types";
import { pluginUpdates } from "./schema";

type Writer = Pick<ReturnType<typeof database>, "insert" | "execute">;
type Catalog = Awaited<ReturnType<typeof readPublicCatalog>>;
const updateCatalog = ({ publicCommunityPluginIds, canonicalPluginId }: Catalog) => publicCommunityPluginIds.map(id => ({ id, canonical: canonicalPluginId(id) }));

/** Durable delivery rows preserve already received updates even after unfavoriting. */
export async function deliverUpdates(writer: Writer = database(), userId?: string, catalog?: Catalog) {
  const mapping = JSON.stringify(updateCatalog(catalog ?? await readPublicCatalog()));
  await writer.execute(sql`
    insert into community_update_delivery (user_id, update_id)
    select distinct f.user_id, u.id from community_favorite f
    join jsonb_to_recordset(${mapping}::jsonb) as fp(id text, canonical text) on fp.id = f.plugin_id
    join jsonb_to_recordset(${mapping}::jsonb) as up(id text, canonical text) on up.canonical = fp.canonical
    join community_plugin_update u on u.plugin_id = up.id
    where u.published_at > f.created_at and u.published_at <= now()
      and ${userId ? sql`f.user_id = ${userId}::uuid` : sql`true`}
    on conflict do nothing
  `);
}

export async function archivePublicVersions(writer: Writer = database(), catalog?: Catalog) {
  const { publicCommunityPluginIds, publicPlugin } = catalog ?? await readPublicCatalog();
  return archiveCatalogVersions(publicCommunityPluginIds.map(id => publicPlugin(id)!), writer);
}

export async function archiveCatalogVersions(plugins: readonly Plugin[], writer: Writer = database()) {
  const rows = plugins.flatMap(plugin => {
    const id = plugin.id;
    const npm = plugin.metrics.npm;
    const version = npm.state === "confirmed" ? npm.version : null;
    if (!version?.publishedAt || !npm.name || !Number.isFinite(Date.parse(version.publishedAt)) || Date.parse(version.publishedAt) > Date.now()) return [];
    return [{ id: `version:${id}:${version.version}`, pluginId: id, kind: "version" as const,
      title: `新版本 ${version.version}`.slice(0, 200), body: `npm ${npm.name} 发布了 ${version.version}。`,
      sourceUrl: `https://www.npmjs.com/package/${encodeURIComponent(npm.name)}/v/${encodeURIComponent(version.version)}`,
      publishedAt: new Date(version.publishedAt) }];
  });
  if (!rows.length) return 0;
  return (await writer.insert(pluginUpdates).values(rows).onConflictDoNothing().returning({ id: pluginUpdates.id })).length;
}

export async function prepareUpdateInbox(userId?: string, catalog?: Catalog) {
  const current = catalog ?? await readPublicCatalog();
  await database().transaction(async tx => {
    await archivePublicVersions(tx, current);
    await deliverUpdates(tx, userId, current);
  });
}

export async function updateHistory(pluginId: string | undefined, cursor?: { at: string; id: string }, catalog?: Catalog) {
  const { publicCommunityPluginIds, canonicalPluginId } = catalog ?? await readPublicCatalog();
  const ids = pluginId ? publicCommunityPluginIds.filter(id => canonicalPluginId(id) === canonicalPluginId(pluginId)) : publicCommunityPluginIds;
  const rows = await database().select().from(pluginUpdates).where(and(inArray(pluginUpdates.pluginId, ids),
    cursor ? sql`(${pluginUpdates.publishedAt}, ${pluginUpdates.id}) < (${cursor.at}::timestamptz, ${cursor.id}::text)` : undefined))
    .orderBy(desc(pluginUpdates.publishedAt), desc(pluginUpdates.id)).limit(26);
  const last = rows[24];
  return { rows: rows.slice(0, 25), nextCursor: rows.length > 25 ? Buffer.from(JSON.stringify({ at: last.publishedAt.toISOString(), id: last.id })).toString("base64url") : null };
}
