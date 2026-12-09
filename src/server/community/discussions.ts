import { and, asc, count, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Comment, CommentThread, CommunityFeed, LocatedDiscussion, ReplyPage } from "../../lib/community";
import { publicProfileHref } from "../../lib/public-profile";
import { database } from "./db";
import { githubName } from "./github-profile";
import { contributionLevelFor } from "./contributions";
import { ratingAggregates, ratingSummary } from "./rating-aggregate";
import { comments, ratings, user } from "./schema";
import { CommunityError } from "./store";
import { publicProfile, writeCursor, type Cursor } from "./validation";

type Reader = Pick<ReturnType<typeof database>, "select">;
const rootsPerPage = 20;
const firstReplies = 3;
const repliesPerPage = 10;
const target = alias(comments, "reply_target");
const targetUser = alias(user, "reply_target_user");
const reply = alias(comments, "visible_reply");

const fields = {
  pluginId: comments.pluginId, id: comments.id, rootId: comments.rootId, status: comments.status,
  body: sql<string | null>`case when ${comments.status} = 'visible' then ${comments.body} end`,
  experience: comments.experience, revision: comments.revision, createdAt: comments.createdAt,
  updatedAt: comments.updatedAt,
  author: {
    id: user.id, email: user.email, image: user.image, githubName: githubName(user), approvedNickname: user.approvedNickname, profileAvatar: user.profileAvatar,
    status: user.status, profilePublic: user.profilePublic, publicId: user.publicId,
  },
  contributionLevel: contributionLevelFor(sql`"user"."id"`),
  targetId: target.id,
  targetAuthor: { id: targetUser.id, email: targetUser.email, githubName: githubName(targetUser), approvedNickname: targetUser.approvedNickname },
};

function selectDiscussion(db: Reader) {
  return db.select(fields).from(comments)
    .innerJoin(user, eq(user.id, comments.userId))
    .leftJoin(target, and(eq(target.id, comments.replyToId), eq(target.status, "visible")))
    .leftJoin(targetUser, eq(targetUser.id, target.userId));
}

type Row = Awaited<ReturnType<typeof selectDiscussion>>[number];

function publicComment(row: Row): Comment {
  const profileHref = row.author.status === "active" && row.author.profilePublic && row.author.publicId
    ? publicProfileHref(row.author.publicId)
    : null;
  return {
    id: row.id, status: "visible", rootId: row.rootId, body: row.body!, experience: row.experience,
    revision: row.revision, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
    author: { ...publicProfile(row.author), contributionLevel: row.contributionLevel, ...(profileHref ? { profileHref } : {}) },
    replyTo: row.rootId ? { id: row.targetId, name: row.targetAuthor ? publicProfile(row.targetAuthor).name : null } : null,
  };
}

const publicRoot = or(eq(comments.status, "visible"), sql`exists (
  select 1 from ${comments} as ${sql.identifier("visible_reply")}
  where ${reply.rootId} = ${comments.id} and ${reply.status} = 'visible'
)`);

async function selectReplies(db: Reader, rootId: string, limit: number, cursor?: Cursor) {
  const rows = await selectDiscussion(db)
    .where(and(eq(comments.rootId, rootId), eq(comments.status, "visible"), cursor
      ? sql`(${comments.createdAt}, ${comments.id}) > (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id}::uuid)`
      : undefined))
    .orderBy(asc(comments.createdAt), asc(comments.id)).limit(limit + 1);
  return {
    replies: rows.slice(0, limit).map(publicComment),
    nextCursor: rows.length > limit ? writeCursor(rows[limit - 1]) : null,
  } satisfies ReplyPage;
}

async function threadsWithReplies(db: Reader, roots: Row[]): Promise<CommentThread[]> {
  if (!roots.length) return [];
  const ranked = db.select({
    id: comments.id,
    position: sql<number>`row_number() over (partition by ${comments.rootId} order by ${comments.createdAt}, ${comments.id})`.as("reply_position"),
    total: sql<number>`count(*) over (partition by ${comments.rootId})::int`.as("reply_total"),
  }).from(comments).where(and(inArray(comments.rootId, roots.map(root => root.id)), eq(comments.status, "visible"))).as("ranked_replies");

  const selected = await db.select({ ...fields, total: ranked.total }).from(ranked)
    .innerJoin(comments, eq(comments.id, ranked.id))
    .innerJoin(user, eq(user.id, comments.userId))
    .leftJoin(target, and(eq(target.id, comments.replyToId), eq(target.status, "visible")))
    .leftJoin(targetUser, eq(targetUser.id, target.userId))
    .where(lte(ranked.position, firstReplies))
    .orderBy(asc(comments.createdAt), asc(comments.id));

  const byRoot = new Map<string, typeof selected>();
  for (const item of selected) {
    const id = item.rootId!;
    const rows = byRoot.get(id);
    if (rows) rows.push(item);
    else byRoot.set(id, [item]);
  }
  return roots.map(root => {
    const rows = byRoot.get(root.id) ?? [];
    const replyCount = rows[0]?.total ?? 0;
    const replyPage = { replies: rows.map(publicComment), replyCount,
      nextReplyCursor: replyCount > rows.length ? writeCursor(rows[rows.length - 1]) : null };
    if (root.status === "visible") return { ...publicComment(root), ...replyPage };
    return { id: root.id, rootId: null, status: root.status === "deleted" ? "deleted" : "hidden", ...replyPage };
  });
}

export async function feed(pluginId: string, cursor?: Cursor): Promise<CommunityFeed> {
  return database().transaction(async (db) => {
    const [rating] = await db.select(ratingAggregates).from(ratings).where(eq(ratings.pluginId, pluginId));
    const [visible] = await db.select({ value: count() }).from(comments).where(and(eq(comments.pluginId, pluginId), eq(comments.status, "visible")));
    const roots = await selectDiscussion(db).where(and(eq(comments.pluginId, pluginId), isNull(comments.rootId), publicRoot, cursor
        ? sql`(${comments.createdAt}, ${comments.id}) < (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id}::uuid)` : undefined))
      .orderBy(desc(comments.createdAt), desc(comments.id)).limit(rootsPerPage + 1);
    return {
      rating: ratingSummary(rating),
      visibleCount: visible.value,
      comments: await threadsWithReplies(db, roots.slice(0, rootsPerPage)),
      nextCursor: roots.length > rootsPerPage ? writeCursor(roots[rootsPerPage - 1]) : null,
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function replies(rootId: string, cursor?: Cursor, includePreview = false) {
  return database().transaction(async (db) => {
    const [root] = await db.select({ pluginId: comments.pluginId }).from(comments)
      .where(and(eq(comments.id, rootId), isNull(comments.rootId), publicRoot));
    if (!root) throw new CommunityError(404, "NOT_FOUND");
    return { pluginId: root.pluginId, page: await selectReplies(db, rootId, repliesPerPage + (!cursor && includePreview ? firstReplies : 0), cursor) };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function locateDiscussion(id: string): Promise<{ pluginId: string; located: LocatedDiscussion }> {
  return database().transaction(async (db) => {
    const [item] = await selectDiscussion(db).where(eq(comments.id, id));
    if (!item || (item.rootId && item.status !== "visible")) throw new CommunityError(404, "NOT_FOUND");
    const [root] = await selectDiscussion(db).where(and(eq(comments.id, item.rootId ?? item.id), isNull(comments.rootId), publicRoot));
    if (!root) throw new CommunityError(404, "NOT_FOUND");
    const [thread] = await threadsWithReplies(db, [root]);
    return { pluginId: root.pluginId, located: { thread, target: item.rootId ? publicComment(item) : null } };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
