import { randomBytes } from "node:crypto";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Experience } from "../../lib/community";
import type { ContributionKind, ContributionLevel } from "../../lib/contributions";
import {
  isValidPublicId,
  publicProfileHref,
  type PublicProfileActivityItem,
  type PublicProfileActivityPage,
  type PublicProfileFavoriteItem,
  type PublicProfileFavoritePage,
  type PublicProfileListSummary,
  type PublicProfilePageData,
  type PublicProfileState,
} from "../../lib/public-profile";
import { readPublicCatalog } from "../catalog/public-runtime";
import { getContributionSummary } from "./contributions";
import { database } from "./db";
import { githubName } from "./github-profile";
import { user as siteUser } from "./auth-schema";
import { pluginListItems, pluginLists } from "./schema";
import { CommunityError } from "./store";
import { publicProfile, readActivityCursor, uuid, writeActivityCursor, type ActivityCursor } from "./validation";

export type PublicCatalogView = Pick<
  Awaited<ReturnType<typeof readPublicCatalog>>,
  "publicCommunityPluginIds" | "publicPlugin" | "canonicalPluginId"
>;

export type PublicProfileCursor = {
  at: string;
  source: "contribution" | "comment";
  id: string;
};

const activityPageSize = 20;
const favoritePageSize = 20;

const cursorSchema = z.strictObject({
  at: z.iso.datetime(),
  source: z.enum(["contribution", "comment"]),
  id: uuid,
});

export function readPublicProfileCursor(encoded: string | null): PublicProfileCursor | undefined {
  if (encoded === null) return undefined;
  if (!/^[a-zA-Z0-9_-]{1,260}$/.test(encoded)) throw new Error("Invalid cursor");
  return cursorSchema.parse(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")));
}

export function writePublicProfileCursor(cursor: PublicProfileCursor) {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

export function readPublicFavoriteCursor(encoded: string | null): ActivityCursor | undefined {
  return readActivityCursor(encoded, false);
}

export function generatePublicId() {
  return randomBytes(16).toString("base64url");
}

export function toPublicProfileState(row: {
  profilePublic?: boolean | null;
  publicId?: string | null;
  profileShowFavorites?: boolean | null;
}): PublicProfileState {
  const enabled = Boolean(row.profilePublic && row.publicId);
  return {
    enabled,
    publicId: enabled ? row.publicId! : null,
    href: enabled ? publicProfileHref(row.publicId!) : null,
    showFavorites: Boolean(row.profileShowFavorites),
  };
}

export async function setPublicProfileVisibility(
  userId: string,
  input: boolean | { enabled?: boolean; showFavorites?: boolean },
): Promise<PublicProfileState> {
  const options = typeof input === "boolean" ? { enabled: input } : input;
  const patch: Record<string, unknown> = {};
  if (options.enabled === true) {
    patch.profilePublic = true;
    patch.publicId = sql`coalesce(${siteUser.publicId}, ${generatePublicId()})`;
  } else if (options.enabled === false) {
    patch.profilePublic = false;
  }
  if (options.showFavorites !== undefined) {
    patch.profileShowFavorites = options.showFavorites;
  }

  const [updated] = await database()
    .update(siteUser)
    .set(patch)
    .where(and(eq(siteUser.id, userId), eq(siteUser.status, "active")))
    .returning({
      profilePublic: siteUser.profilePublic,
      publicId: siteUser.publicId,
      profileShowFavorites: siteUser.profileShowFavorites,
    });
  if (!updated) throw new CommunityError(401, "SIGN_IN_REQUIRED");
  return toPublicProfileState(updated);
}

type QueryExecutor = Pick<ReturnType<typeof database>, "execute" | "select">;

type RawActivityRow = {
  id: string;
  source: "contribution" | "comment";
  at: Date | string;
  plugin_id: string;
  contribution_kind: ContributionKind | null;
  body: string | null;
  experience: Experience | null;
  is_reply: boolean;
};

function commentHref(pluginId: string, commentId: string, catalog: PublicCatalogView) {
  const canonical = catalog.canonicalPluginId(pluginId);
  const component = pluginId === canonical ? "" : `component=${encodeURIComponent(pluginId)}&`;
  return `/plugins/${canonical}?${component}discussion=${commentId}#comments`;
}

function mapActivityRow(row: RawActivityRow, catalog: PublicCatalogView): PublicProfileActivityItem | null {
  const canonical = catalog.canonicalPluginId(row.plugin_id);
  const plugin = catalog.publicPlugin(canonical);
  if (!plugin) return null;
  const at = new Date(row.at).toISOString();
  if (row.source === "contribution" && row.contribution_kind) {
    return {
      id: row.id,
      kind: "contribution",
      contributionKind: row.contribution_kind,
      at,
      plugin: { id: plugin.id, name: plugin.name },
      href: `/plugins/${plugin.id}`,
    };
  }
  if (row.source === "comment" && row.body !== null) {
    return {
      id: row.id,
      kind: "comment",
      at,
      plugin: { id: plugin.id, name: plugin.name },
      href: commentHref(row.plugin_id, row.id, catalog),
      body: row.body,
      experience: row.experience,
      isReply: Boolean(row.is_reply),
    };
  }
  return null;
}

async function queryPublicActivity(
  db: QueryExecutor,
  userId: string,
  catalog: PublicCatalogView,
  cursor?: PublicProfileCursor,
  limit = activityPageSize,
): Promise<PublicProfileActivityPage> {
  if (!catalog.publicCommunityPluginIds.length) return { items: [], nextCursor: null };
  const pluginIdsJson = JSON.stringify(catalog.publicCommunityPluginIds);
  const cursorCondition = cursor
    ? sql`and (at, source, id) < (${cursor.at}::timestamptz, ${cursor.source}::text, ${cursor.id}::uuid)`
    : sql``;

  const result = await db.execute(sql`
    with catalog_ids as (
      select jsonb_array_elements_text(${pluginIdsJson}::jsonb) as id
    ),
    contrib_slice as (
      select
        cc.feedback_id as id,
        'contribution'::text as source,
        cc.accepted_at as at,
        cc.plugin_id as plugin_id,
        cc.kind::text as contribution_kind,
        null::text as body,
        null::text as experience,
        false as is_reply
      from feedback f
      inner join community_contribution cc on cc.feedback_id = f.id
      inner join catalog_ids p on p.id = cc.plugin_id
      where f.user_id = ${userId}::uuid
        ${cursor ? sql`and (cc.accepted_at, 'contribution'::text, cc.feedback_id) < (${cursor.at}::timestamptz, ${cursor.source}::text, ${cursor.id}::uuid)` : sql``}
      order by cc.accepted_at desc, cc.feedback_id desc
      limit ${limit + 1}
    ),
    comment_slice as (
      select
        c.id as id,
        'comment'::text as source,
        c.created_at as at,
        c.plugin_id as plugin_id,
        null::text as contribution_kind,
        left(c.body, 320) as body,
        c.experience::text as experience,
        (c.root_id is not null) as is_reply
      from community_comment c
      inner join catalog_ids p on p.id = c.plugin_id
      where c.user_id = ${userId}::uuid
        and c.status = 'visible'
        ${cursor ? sql`and (c.created_at, 'comment'::text, c.id) < (${cursor.at}::timestamptz, ${cursor.source}::text, ${cursor.id}::uuid)` : sql``}
      order by c.created_at desc, c.id desc
      limit ${limit + 1}
    ),
    combined as (
      select * from contrib_slice
      union all
      select * from comment_slice
    )
    select * from combined
    where true ${cursorCondition}
    order by at desc, source desc, id desc
    limit ${limit + 1}
  `);

  const rows = result.rows as unknown as RawActivityRow[];
  const pageRows = rows.slice(0, limit);
  const items = pageRows.map(row => mapActivityRow(row, catalog)).filter((item): item is PublicProfileActivityItem => item !== null);
  const last = pageRows.at(-1);
  return {
    items,
    nextCursor: rows.length > limit && last
      ? writePublicProfileCursor({ at: new Date(last.at).toISOString(), source: last.source, id: last.id })
      : null,
  };
}

async function queryPublicLists(
  db: QueryExecutor,
  userId: string,
  catalog: PublicCatalogView,
): Promise<PublicProfileListSummary[]> {
  const rows = await db.select({
    id: pluginLists.id,
    title: pluginLists.title,
    shareToken: pluginLists.shareToken,
    pluginId: pluginListItems.pluginId,
  })
    .from(pluginLists)
    .leftJoin(pluginListItems, eq(pluginListItems.listId, pluginLists.id))
    .where(and(
      eq(pluginLists.ownerId, userId),
      eq(pluginLists.listedOnProfile, true),
      isNotNull(pluginLists.shareToken),
    ))
    .orderBy(asc(pluginLists.title), asc(pluginLists.id), asc(pluginListItems.position));

  const grouped = new Map<string, {
    id: string;
    title: string;
    shareToken: string;
    seen: Set<string>;
    plugins: { id: string; name: string }[];
  }>();

  for (const row of rows) {
    if (!row.shareToken) continue;
    let current = grouped.get(row.id);
    if (!current) {
      current = { id: row.id, title: row.title, shareToken: row.shareToken, seen: new Set(), plugins: [] };
      grouped.set(row.id, current);
    }
    if (!row.pluginId) continue;
    const canonical = catalog.canonicalPluginId(row.pluginId);
    const plugin = catalog.publicPlugin(canonical);
    if (plugin && !current.seen.has(plugin.id)) {
      current.seen.add(plugin.id);
      current.plugins.push({ id: plugin.id, name: plugin.name });
    }
  }

  return [...grouped.values()]
    .filter(item => item.plugins.length > 0)
    .map(item => ({
      id: item.id,
      title: item.title,
      shareToken: item.shareToken,
      href: `/lists/${item.shareToken}`,
      count: item.plugins.length,
      previewPlugins: item.plugins.slice(0, 4),
    }));
}

async function queryPublicFavorites(
  db: QueryExecutor,
  userId: string,
  catalog: PublicCatalogView,
  cursor?: ActivityCursor,
  limit = favoritePageSize,
): Promise<PublicProfileFavoritePage> {
  if (!catalog.publicCommunityPluginIds.length) return { items: [], nextCursor: null };
  const mapping = catalog.publicCommunityPluginIds.map(id => ({ id, canonical: catalog.canonicalPluginId(id) }));
  const result = await db.execute(sql`
    with catalog_map as (
      select * from jsonb_to_recordset(${JSON.stringify(mapping)}::jsonb) as p(id text, canonical text)
    ),
    dedup as (
      select p.canonical as plugin_id, max(f.created_at) as saved_at
      from community_favorite f
      inner join catalog_map p on p.id = f.plugin_id
      where f.user_id = ${userId}::uuid
      group by p.canonical
    )
    select plugin_id, saved_at
    from dedup
    where ${cursor ? sql`(saved_at, plugin_id) < (${cursor.at}::timestamptz, ${cursor.id}::text)` : sql`true`}
    order by saved_at desc, plugin_id desc
    limit ${limit + 1}
  `);

  const rows = result.rows as unknown as { plugin_id: string; saved_at: Date | string }[];
  const pageRows = rows.slice(0, limit);
  const items: PublicProfileFavoriteItem[] = [];
  for (const row of pageRows) {
    const plugin = catalog.publicPlugin(row.plugin_id);
    if (!plugin) continue;
    items.push({
      pluginId: plugin.id,
      name: plugin.name,
      summary: plugin.shortDescription || plugin.summary,
      category: plugin.category,
      author: plugin.author,
      repositoryUrl: plugin.repositoryUrl,
      savedAt: new Date(row.saved_at).toISOString(),
    });
  }
  const last = pageRows.at(-1);
  return {
    items,
    nextCursor: rows.length > limit && last
      ? writeActivityCursor({ at: new Date(last.saved_at).toISOString(), id: last.plugin_id })
      : null,
  };
}

async function queryPublicStats(db: QueryExecutor, userId: string, catalog: PublicCatalogView, includeFavorites: boolean) {
  if (!catalog.publicCommunityPluginIds.length) {
    return includeFavorites ? { contributions: 0, comments: 0, favorites: 0 } : { contributions: 0, comments: 0 };
  }
  const mapping = catalog.publicCommunityPluginIds.map(id => ({ id, canonical: catalog.canonicalPluginId(id) }));
  const result = await db.execute(sql`
    with catalog_map as (
      select * from jsonb_to_recordset(${JSON.stringify(mapping)}::jsonb) as p(id text, canonical text)
    )
    select
      (
        select count(*)::int
        from feedback f
        inner join community_contribution cc on cc.feedback_id = f.id
        inner join catalog_map p on p.id = cc.plugin_id
        where f.user_id = ${userId}::uuid
      ) as contributions,
      (
        select count(*)::int
        from community_comment c
        inner join catalog_map p on p.id = c.plugin_id
        where c.user_id = ${userId}::uuid and c.status = 'visible'
      ) as comments,
      ${includeFavorites
        ? sql`(
            select count(distinct p.canonical)::int
            from community_favorite fav
            inner join catalog_map p on p.id = fav.plugin_id
            where fav.user_id = ${userId}::uuid
          )`
        : sql`null::int`} as favorites
  `);
  const row = result.rows[0] as { contributions?: number; comments?: number; favorites?: number | null } | undefined;
  return {
    contributions: Number(row?.contributions ?? 0),
    comments: Number(row?.comments ?? 0),
    ...(includeFavorites ? { favorites: Number(row?.favorites ?? 0) } : {}),
  };
}

export async function readPublicProfile(publicId: string, providedCatalog?: PublicCatalogView): Promise<PublicProfilePageData | null> {
  if (!isValidPublicId(publicId)) return null;
  const catalog = providedCatalog ?? await readPublicCatalog();
  return database().transaction(async (db) => {
    const [row] = await db.select({
      id: siteUser.id,
      email: siteUser.email,
      image: siteUser.image,
      githubName: githubName(siteUser), approvedNickname: siteUser.approvedNickname,
      profileAvatar: siteUser.profileAvatar,
      publicId: siteUser.publicId,
      profileShowFavorites: siteUser.profileShowFavorites,
      createdAt: siteUser.createdAt,
    })
      .from(siteUser)
      .where(and(eq(siteUser.publicId, publicId), eq(siteUser.status, "active"), eq(siteUser.profilePublic, true)))
      .limit(1);

    if (!row || !row.publicId) return null;

    const showFavorites = Boolean(row.profileShowFavorites);
    const contribution = await getContributionSummary(row.id);
    const stats = await queryPublicStats(db, row.id, catalog, showFavorites);
    const activity = await queryPublicActivity(db, row.id, catalog);
    const lists = await queryPublicLists(db, row.id, catalog);
    const favorites = showFavorites ? await queryPublicFavorites(db, row.id, catalog) : null;

    return {
      publicId: row.publicId,
      profile: publicProfile(row),
      contributionLevel: contribution.level as ContributionLevel,
      joinedAt: row.createdAt.toISOString(),
      stats: {
        ...stats,
        lists: lists.length,
      },
      activity,
      lists,
      favorites,
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function readPublicProfileActivityByPublicId(
  publicId: string,
  cursor?: PublicProfileCursor,
  providedCatalog?: PublicCatalogView,
): Promise<PublicProfileActivityPage | null> {
  if (!isValidPublicId(publicId)) return null;
  const catalog = providedCatalog ?? await readPublicCatalog();
  return database().transaction(async (db) => {
    const [row] = await db.select({ id: siteUser.id })
      .from(siteUser)
      .where(and(eq(siteUser.publicId, publicId), eq(siteUser.status, "active"), eq(siteUser.profilePublic, true)))
      .limit(1);
    if (!row) return null;
    return queryPublicActivity(db, row.id, catalog, cursor);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function readPublicProfileFavoritesByPublicId(
  publicId: string,
  cursor?: ActivityCursor,
  providedCatalog?: PublicCatalogView,
): Promise<PublicProfileFavoritePage | null> {
  if (!isValidPublicId(publicId)) return null;
  const catalog = providedCatalog ?? await readPublicCatalog();
  return database().transaction(async (db) => {
    const [row] = await db.select({ id: siteUser.id })
      .from(siteUser)
      .where(and(
        eq(siteUser.publicId, publicId),
        eq(siteUser.status, "active"),
        eq(siteUser.profilePublic, true),
        eq(siteUser.profileShowFavorites, true),
      ))
      .limit(1);
    if (!row) return null;
    return queryPublicFavorites(db, row.id, catalog, cursor);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
