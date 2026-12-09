import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { readPublicCatalog } from "../catalog/public-runtime";
import type { AccountTab, ActivityPage, ActivityRow } from "../../lib/community";
import { database } from "./db";
import { githubName } from "./github-profile";
import { archivePublicVersions, deliverUpdates } from "./plugin-updates";
import { comments, favorites, ratings, user } from "./schema";
import { publicProfile, writeActivityCursor, type ActivityCursor } from "./validation";

type Catalog = Awaited<ReturnType<typeof readPublicCatalog>>;
const pageSize = 20;
const target = alias(comments, "activity_reply_target");
const targetUser = alias(user, "activity_reply_user");

export async function favoriteIds(userId: string, catalog?: Catalog) {
  const { publicCommunityPluginIds: pluginIds, canonicalPluginId } = catalog ?? await readPublicCatalog();
  const rows = await database().select({ id: favorites.pluginId }).from(favorites)
    .where(and(eq(favorites.userId, userId), inArray(favorites.pluginId, pluginIds))).limit(pluginIds.length);
  return [...new Set(rows.flatMap(({ id }) => [id, canonicalPluginId(id)]))];
}

export async function setFavorite(userId: string, pluginId: string, saved: boolean, catalog?: Catalog) {
  const current = catalog ?? await readPublicCatalog();
  const { publicCommunityPluginIds: pluginIds, canonicalPluginId } = current;
  pluginId = canonicalPluginId(pluginId);
  const db = database();
  if (saved) {
    await db.insert(favorites).values({ userId, pluginId }).onConflictDoNothing();
  } else {
    await db.transaction(async tx => {
      await archivePublicVersions(tx, current);
      await deliverUpdates(tx, userId, current);
      await tx.delete(favorites).where(and(eq(favorites.userId, userId), inArray(favorites.pluginId, pluginIds.filter(id => canonicalPluginId(id) === pluginId))));
    });
  }
}

export async function importFavorites(userId: string, ids: readonly string[], catalog?: Catalog) {
  const { canonicalPluginId } = catalog ?? await readPublicCatalog();
  if (ids.length) {
    await database().insert(favorites).values([...new Set(ids.map(canonicalPluginId))].map((pluginId) => ({ userId, pluginId }))).onConflictDoNothing();
  }
}

export async function activity(userId: string, tab: Exclude<AccountTab, "profile" | "notifications" | "contributions">, cursor?: ActivityCursor, catalog?: Catalog): Promise<ActivityPage> {
  const { publicCommunityPluginIds: pluginIds } = catalog ?? await readPublicCatalog();
  const db = database();
  let rows: ActivityRow[];
  if (tab === "favorites") {
    const result = await db.select({ pluginId: favorites.pluginId, at: favorites.createdAt }).from(favorites)
      .where(and(eq(favorites.userId, userId), inArray(favorites.pluginId, pluginIds), cursor
        ? sql`(${favorites.createdAt}, ${favorites.pluginId}) < (${cursor.at}::timestamptz, ${cursor.id}::varchar)` : undefined))
      .orderBy(desc(favorites.createdAt), desc(favorites.pluginId)).limit(pageSize + 1);
    rows = result.map(({ at, ...row }) => ({ ...row, createdAt: at.toISOString(), kind: "favorite" }));
  } else if (tab === "ratings") {
    const result = await db.select({ pluginId: ratings.pluginId, value: ratings.value, at: ratings.updatedAt }).from(ratings)
      .where(and(eq(ratings.userId, userId), inArray(ratings.pluginId, pluginIds), cursor
        ? sql`(${ratings.updatedAt}, ${ratings.pluginId}) < (${cursor.at}::timestamptz, ${cursor.id}::varchar)` : undefined))
      .orderBy(desc(ratings.updatedAt), desc(ratings.pluginId)).limit(pageSize + 1);
    rows = result.map(({ at, ...row }) => ({ ...row, createdAt: at.toISOString(), kind: "rating" }));
  } else {
    const result = await db.select({
      id: comments.id, pluginId: comments.pluginId, rootId: comments.rootId, status: comments.status,
      at: comments.createdAt,
      targetAuthor: { id: targetUser.id, email: targetUser.email, githubName: githubName(targetUser), approvedNickname: targetUser.approvedNickname },
      summary: sql<string | null>`case when ${comments.status} = 'visible' then left(${comments.body}, 160) end`,
    }).from(comments).leftJoin(target, and(eq(target.id, comments.replyToId), eq(target.status, "visible")))
      .leftJoin(targetUser, eq(targetUser.id, target.userId))
      .where(and(eq(comments.userId, userId), inArray(comments.pluginId, pluginIds), cursor
        ? sql`(${comments.createdAt}, ${comments.id}) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)` : undefined))
      .orderBy(desc(comments.createdAt), desc(comments.id)).limit(pageSize + 1);
    rows = result.map(({ at, targetAuthor, ...row }) => ({
      ...row, createdAt: at.toISOString(), kind: "comment", replyTo: targetAuthor ? publicProfile(targetAuthor).name : null,
    }));
  }
  const last = rows[pageSize - 1];
  return {
    rows: rows.slice(0, pageSize),
    nextCursor: rows.length > pageSize ? writeActivityCursor({ at: last.createdAt, id: last.kind === "comment" ? last.id : last.pluginId }) : null,
  };
}
