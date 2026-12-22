import { createHash } from "node:crypto";
import { communityRequestUrlLimit, commentOwnershipIdLimit } from "../../lib/community";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { readPublicCatalog } from "../catalog/public-runtime";
import { database } from "./db";
import { sessionUser } from "./auth";
import { checkOrigin, jsonBody, requirePublicPlugin, requireViewer, requireWriter, response, route } from "./http";
import { comments, communityLikes, communityReads, notificationReads, rateLimit } from "./schema";
import { notifications } from "./notifications";
import { CommunityError } from "./store";

async function socialLimit(userId: string) {
  const now = Date.now();
  const expired = sql`${rateLimit.lastRequest} < ${now - 60_000}`;
  const rows = await database().insert(rateLimit).values({ key: `community-social:${userId}`, count: 1, lastRequest: now })
    .onConflictDoUpdate({ target: rateLimit.key, set: {
      count: sql`case when ${expired} then 1 else ${rateLimit.count} + 1 end`,
      lastRequest: sql`case when ${expired} then ${now} else ${rateLimit.lastRequest} end`,
    }, setWhere: sql`${expired} or ${rateLimit.count} < 120` }).returning({ id: rateLimit.id });
  if (!rows.length) throw new CommunityError(429, "RATE_LIMITED", 60);
}

type Context = { params: Promise<{ id: string }> };
const cursorSchema = z.strictObject({ at: z.iso.datetime(), id: z.string().min(1).max(400) });
export const getNotifications = route(async (request: Request) => {
  const viewer = await requireViewer(request);
  const params = new URL(request.url).searchParams;
  const group = z.enum(["all", "updates", "community"]).parse(params.get("group") ?? "community");
  const raw = params.get("cursor");
  let cursor;
  if (raw) {
    try { if (raw.length > 800) throw new Error(); cursor = cursorSchema.parse(JSON.parse(Buffer.from(raw, "base64url").toString())); }
    catch { throw new CommunityError(400, "INVALID_CURSOR"); }
  }
  const page = await notifications(viewer.id, cursor);
  // Older tabs still expect category counts and may request the retired updates feed.
  const counts = { all: page.total, community: page.total, updates: 0 };
  return response(group === "updates" ? { ...page, rows: [], nextCursor: null, counts } : { ...page, counts });
});
export const readNotifications = route(async (request: Request) => {
  const userId = await requireWriter(request);
  await socialLimit(userId);
  const { ids } = z.strictObject({ ids: z.array(z.string().min(1).max(400)).min(1).max(100) }).parse(await jsonBody(request));
  // A receipt is private and can only affect this account; only acknowledge events actually visible to it.
  const available = await notifications(userId, undefined, ids);
  const valid = available.rows.map(row => row.id);
  if (valid.length) await database().insert(notificationReads).values(valid.map(eventId => ({ userId, eventId }))).onConflictDoNothing();
  return response({ readIds: valid });
});

async function target(id: string, kind: "plugin" | "comment") {
  const catalog = await readPublicCatalog();
  if (kind === "plugin") {
    const pluginId = catalog.canonicalPluginId(await requirePublicPlugin(id, catalog));
    return { key: "plugin:" + pluginId, pluginId };
  }
  z.uuid().parse(id);
  const [comment] = await database().select().from(comments).where(and(eq(comments.id, id), eq(comments.status, "visible")));
  if (!comment) throw new CommunityError(404, "NOT_FOUND");
  await requirePublicPlugin(comment.pluginId, catalog);
  return { key: "comment:" + id, pluginId: comment.pluginId };
}
async function counts(key: string, pluginId: string, userId?: string) {
  const [likes, views, mine] = await Promise.all([
    database().select({ n: sql<number>`count(*)::int` }).from(communityLikes).where(eq(communityLikes.target, key)),
    key.startsWith("plugin:") ? database().select({ n: sql<number>`count(*)::int` }).from(communityReads).where(eq(communityReads.pluginId, pluginId)) : Promise.resolve([{ n: 0 }]),
    userId ? database().select({ target: communityLikes.target }).from(communityLikes).where(and(eq(communityLikes.target, key), eq(communityLikes.userId, userId))) : Promise.resolve([]),
  ]);
  return { likes: likes[0].n, views: views[0].n, liked: mine.length > 0 };
}
export const engagementGet = (kind: "plugin" | "comment") => route(async (request: Request, { params }: Context) => {
  const item = await target((await params).id, kind);
  const viewer = request.headers.has("x-account-id") ? await requireViewer(request) : await sessionUser(request);
  return response(await counts(item.key, item.pluginId, viewer?.id));
});
export const engagementPut = (kind: "plugin" | "comment") => route(async (request: Request, { params }: Context) => {
  const userId = await requireWriter(request);
  await socialLimit(userId);
  const item = await target((await params).id, kind);
  const { liked } = z.strictObject({ liked: z.boolean() }).parse(await jsonBody(request));
  if (liked) await database().insert(communityLikes).values({ userId, target: item.key }).onConflictDoNothing();
  else await database().delete(communityLikes).where(and(eq(communityLikes.userId, userId), eq(communityLikes.target, item.key)));
  return response(await counts(item.key, item.pluginId, userId));
});
export const recordRead = route(async (request: Request, { params }: Context) => {
  checkOrigin(request);
  const catalog = await readPublicCatalog();
  const id = catalog.canonicalPluginId(await requirePublicPlugin((await params).id, catalog));
  const { visitor } = z.strictObject({ visitor: z.uuid() }).parse(await jsonBody(request));
  const viewer = await sessionUser(request);
  const day = new Date().toISOString().slice(0, 10);
  const hash = createHash("sha256").update(`${id}:${day}:${viewer?.id ?? visitor}`).digest("hex");
  await database().insert(communityReads).values({ pluginId: id, visitor: hash, day }).onConflictDoNothing();
  return response({ recorded: true });
});

export const commentEngagementBatch = route(async (request: Request) => {
  const url = new URL(request.url);
  if (url.href.length > communityRequestUrlLimit) throw new CommunityError(400, "INVALID_INPUT");
  const ids = z.array(z.uuid()).min(1).max(commentOwnershipIdLimit).parse(url.searchParams.getAll("comment"));
  const viewer = request.headers.has("x-account-id") ? await requireViewer(request) : null;
  const catalog = await readPublicCatalog();
  const rows = await database().select({
    id: comments.id, likes: sql<number>`count(${communityLikes.target})::int`,
    liked: sql<boolean>`coalesce(bool_or(${communityLikes.userId} = ${viewer?.id ?? null}::uuid), false)`,
  }).from(comments).leftJoin(communityLikes, eq(communityLikes.target, sql`'comment:' || ${comments.id}::text`))
    .where(and(inArray(comments.id, ids), inArray(comments.pluginId, catalog.publicCommunityPluginIds), eq(comments.status, "visible")))
    .groupBy(comments.id);
  return response(Object.fromEntries(rows.map(row => [row.id, { likes: row.likes, liked: row.liked, views: 0 }])));
});
