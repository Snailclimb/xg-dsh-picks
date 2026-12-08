import { reportFingerprint } from "./report-version";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Experience, ReportReason } from "../../lib/community";
import { catalogErasureLockKey } from "../catalog/erased-identities";
import { database } from "./db";
import { invalidatePublicRatings, ratingAggregates, ratingSummary } from "./rating-aggregate";
import { comments, moderationLog, ratings, reports, writeLimits } from "./schema";

type Database = ReturnType<typeof database>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type CommentInput = { body: string; experience: Experience | null };

export class CommunityError extends Error {
  constructor(readonly status: number, readonly code: string, readonly retryAfter?: number) {
    super(code);
  }
}

const limits = {
  rating: { max: 10, seconds: 60 },
  comment: { max: 20, seconds: 3600 },
  report: { max: 10, seconds: 3600 },
  feedback: { max: 5, seconds: 3600 },
} as const;

export async function charge(tx: Transaction, userId: string, action: keyof typeof limits) {
  const { max, seconds } = limits[action];
  const expired = sql`${writeLimits.startedAt} <= statement_timestamp() - make_interval(secs => ${seconds})`;
  const [row] = await tx.insert(writeLimits).values({ userId, action, count: 1, startedAt: sql`statement_timestamp()` })
    .onConflictDoUpdate({
      target: [writeLimits.userId, writeLimits.action],
      set: {
        count: sql`case when ${expired} then 1 else ${writeLimits.count} + 1 end`,
        startedAt: sql`case when ${expired} then statement_timestamp() else ${writeLimits.startedAt} end`,
      },
      setWhere: sql`${expired} or ${writeLimits.count} < ${max}`,
    }).returning({ count: writeLimits.count });
  if (!row) {
    const [state] = await tx.select({
      remaining: sql<number>`ceil(extract(epoch from ${writeLimits.startedAt} + make_interval(secs => ${seconds}) - statement_timestamp()))::int`,
    }).from(writeLimits).where(and(eq(writeLimits.userId, userId), eq(writeLimits.action, action)));
    throw new CommunityError(429, "RATE_LIMITED", Math.max(1, state?.remaining ?? seconds));
  }
}

export async function myRating(pluginId: string, userId: string) {
  const [row] = await database().select({ value: ratings.value }).from(ratings)
    .where(and(eq(ratings.pluginId, pluginId), eq(ratings.userId, userId)));
  return row?.value ?? null;
}

export async function myComments(pluginId: string, userId: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await database().select({ id: comments.id }).from(comments)
    .where(and(eq(comments.pluginId, pluginId), eq(comments.userId, userId), eq(comments.status, "visible"), inArray(comments.id, ids)));
  return rows.map(({ id }) => id);
}

export async function saveRating(pluginId: string, userId: string, value: number | null) {
  const result = await database().transaction(async (tx) => {
    await charge(tx, userId, "rating");
    if (value === null) {
      await tx.delete(ratings).where(and(eq(ratings.pluginId, pluginId), eq(ratings.userId, userId)));
    } else {
      await tx.insert(ratings).values({ pluginId, userId, value }).onConflictDoUpdate({
        target: [ratings.pluginId, ratings.userId], set: { value, updatedAt: sql`statement_timestamp()` },
        setWhere: sql`${ratings.value} <> ${value}`,
      });
    }
    const [summary] = await tx.select(ratingAggregates).from(ratings).where(eq(ratings.pluginId, pluginId));
    return ratingSummary(summary);
  });
  invalidatePublicRatings();
  return result;
}

export async function createComment(pluginId: string, userId: string, submissionKey: string, input: CommentInput & { replyToId?: string }) {
  // Preserve the original hash format for root submissions made before the migration.
  const payload = input.replyToId ? [input.body, input.experience, input.replyToId] : [input.body, input.experience];
  const submissionHash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  return database().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${catalogErasureLockKey})`);
    const bySubmission = and(eq(comments.pluginId, pluginId), eq(comments.userId, userId), eq(comments.submissionKey, submissionKey));
    const replay = (existing: { id: string; hash: string }) => {
      if (existing.hash !== submissionHash) throw new CommunityError(409, "SUBMISSION_CONFLICT");
      return { id: existing.id, replayed: true };
    };
    const [previous] = await tx.select({ id: comments.id, hash: comments.submissionHash }).from(comments).where(bySubmission);
    if (previous) return replay(previous);

    let rootId: string | null = null;
    if (input.replyToId) {
      const [target] = await tx.select({
        id: comments.id, rootId: comments.rootId, pluginId: comments.pluginId, status: comments.status,
      }).from(comments).where(eq(comments.id, input.replyToId)).for("share");
      if (!target || target.pluginId !== pluginId || target.status !== "visible") throw new CommunityError(404, "REPLY_TARGET_UNAVAILABLE");
      rootId = target.rootId ?? target.id;
    }

    const [created] = await tx.insert(comments).values({ pluginId, userId, submissionKey, submissionHash, rootId, ...input, status: "pending" })
      .onConflictDoNothing({ target: [comments.pluginId, comments.userId, comments.submissionKey] })
      .returning({ id: comments.id });
    if (created) {
      await charge(tx, userId, "comment");
      return { id: created.id, replayed: false };
    }
    const [existing] = await tx.select({ id: comments.id, hash: comments.submissionHash }).from(comments)
      .where(bySubmission);
    return replay(existing);
  });
}

async function commentForUpdate(tx: Pick<Transaction, "select">, id: string) {
  const [row] = await tx.select({
    id: comments.id, pluginId: comments.pluginId, userId: comments.userId, status: comments.status, revision: comments.revision,
  }).from(comments).where(eq(comments.id, id)).for("update");
  return row;
}

export async function changeComment(id: string, userId: string, isPublic: (id: string) => boolean, input?: CommentInput & { revision: number }) {
  await database().transaction(async (tx) => {
    const row = await commentForUpdate(tx, id);
    if (!row || !isPublic(row.pluginId) || row.status === "deleted") throw new CommunityError(404, "NOT_FOUND");
    if (row.userId !== userId) throw new CommunityError(row.status === "visible" ? 403 : 404, row.status === "visible" ? "FORBIDDEN" : "NOT_FOUND");
    if (input && input.revision !== row.revision) throw new CommunityError(409, "EDIT_CONFLICT");
    if (input && row.status !== "visible") throw new CommunityError(404, "NOT_FOUND");
    await charge(tx, userId, "comment");
    const next = input
      ? { body: input.body, experience: input.experience, status: "pending" as const }
      : { body: null, experience: null, status: "deleted" as const };
    if (!input) await finishReports(tx, id, "removed");
    await tx.update(comments).set({ ...next, revision: row.revision + 1, updatedAt: sql`statement_timestamp()` }).where(eq(comments.id, id));
  });
}

export async function reportComment(id: string, userId: string, reason: ReportReason, isPublic: (id: string) => boolean) {
  return database().transaction(async (tx) => {
    const row = await commentForUpdate(tx, id);
    if (!row || !isPublic(row.pluginId) || row.status !== "visible") throw new CommunityError(404, "NOT_FOUND");
    if (row.userId === userId) throw new CommunityError(403, "FORBIDDEN");
    const [created] = await tx.insert(reports).values({ commentId: id, userId, reason })
      .onConflictDoNothing().returning({ id: reports.commentId });
    if (created) await charge(tx, userId, "report");
    return Boolean(created);
  });
}

export async function listReports(pending = false) {
  return database().select({
    commentId: reports.commentId, pluginId: comments.pluginId, reason: reports.reason,
    status: comments.status, body: comments.body, createdAt: reports.createdAt, result: reports.result,
  }).from(reports).innerJoin(comments, eq(comments.id, reports.commentId))
    .where(pending ? isNull(reports.handledAt) : undefined)
    .orderBy(pending ? asc(reports.createdAt) : desc(reports.createdAt), asc(reports.commentId)).limit(100);
}

export async function listPendingComments() {
  return database().select({
    id: comments.id, pluginId: comments.pluginId, body: comments.body, revision: comments.revision, updatedAt: comments.updatedAt,
  }).from(comments).where(eq(comments.status, "pending"))
    .orderBy(asc(comments.updatedAt), asc(comments.id));
}

export async function reviewCommentIn(tx: Pick<Transaction, "select" | "update" | "insert" | "execute">, id: string,
  revision: number, action: "approve" | "reject", operator: string) {
  const row = await commentForUpdate(tx, id);
  if (!row || row.status === "deleted") throw new CommunityError(404, "NOT_FOUND");
  if (row.status !== "pending" || row.revision !== revision) throw new CommunityError(409, "COMMENT_REVIEW_CONFLICT");
  // Distinguish an approved revision from an old application's hide/restore.
  if (action === "approve") {
    await tx.execute(sql`select set_config('dsh_picks.approved_comment', ${row.id + ":" + row.revision}, true)`);
  }
  await tx.update(comments).set({
    status: action === "approve" ? "visible" : "rejected",
    revision: row.revision + 1,
    updatedAt: sql`statement_timestamp()`,
  }).where(eq(comments.id, id));
  await tx.insert(moderationLog).values({ commentId: id, action, operator });
}

export async function finishReports(tx: Pick<Transaction, "update">, id: string, result: "hidden" | "dismissed" | "removed") {
  return tx.update(reports).set({ result, handledAt: sql`statement_timestamp()` })
    .where(and(eq(reports.commentId, id), isNull(reports.handledAt)));
}

export async function moderateCommentIn(tx: Pick<Transaction, "select" | "update" | "insert">, id: string, action: "hide" | "restore" | "dismiss", operator: string, version?: string) {
  const row = await commentForUpdate(tx, id);
  if (!row || row.status === "deleted") throw new CommunityError(404, "NOT_FOUND");
  if (version) {
    const [receipts] = await tx.select({ hash: reportFingerprint }).from(reports).where(eq(reports.commentId, id));
    if (version !== row.revision + ":" + receipts.hash) throw new CommunityError(409, "COMMENT_REVIEW_CONFLICT");
  }
  if (action === "dismiss") {
    await finishReports(tx, id, "dismissed");
    return;
  }
  if (row.status === "pending" || row.status === "rejected") throw new CommunityError(409, "COMMENT_REVIEW_CONFLICT");
  const status = action === "hide" ? "hidden" : "visible";
  if (action === "hide") await finishReports(tx, id, "hidden");
  if (row.status === status) return;
  await tx.update(comments).set({ status, revision: row.revision + 1, updatedAt: sql`statement_timestamp()` }).where(eq(comments.id, id));
  await tx.insert(moderationLog).values({ commentId: id, action, operator });
}

export async function moderateComment(id: string, action: "hide" | "restore", operator: string) {
  return database().transaction(tx => moderateCommentIn(tx, id, action, operator));
}
