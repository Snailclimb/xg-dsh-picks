import { commentReviewLabels } from "../community/nickname-policy";
import { reportFingerprint } from "../community/report-version";
import { and, asc, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { readOptionalPublicCatalog } from "../catalog/public-runtime";
import { database } from "../community/db";
import { siteUserName } from "./display-name";
import type { AdminIdentity } from "./auth";
import { comments, reports, user } from "../community/schema";
import { readCursor, writeCursor } from "../community/validation";
import { AdminError } from "./http";

export const queueModes = ["comments", "pending", "recent"] as const;
export type QueueMode = typeof queueModes[number];
const size = 24;

function cursorValue(value: string | null) {
  try { return readCursor(value); } catch { throw new AdminError(422, "INVALID_CURSOR"); }
}

// A receipt has a composite primary key. Never put a reporter's UUID in a reversible cursor.
const receiptKey = sql<string>`md5(${reports.commentId}::text || ':' || ${reports.userId}::text)`;
const receiptCursor = z.tuple([z.iso.datetime(), z.string().regex(/^[a-f0-9]{32}$/)]);

function readReceiptCursor(value: string | null) {
  if (value === null) return;
  try {
    if (!/^[a-zA-Z0-9_-]{1,160}$/.test(value)) throw new Error();
    return receiptCursor.parse(JSON.parse(Buffer.from(value, "base64url").toString()));
  } catch { throw new AdminError(422, "INVALID_CURSOR"); }
}

export async function reportDetails(id: string, mode: QueueMode, cursor: string | null) {
  const after = readReceiptCursor(cursor);
  const recent = mode === "recent";
  const order = recent ? desc : asc;
  const rows = await database().select({ id: receiptKey, createdAt: reports.createdAt,
    reason: reports.reason, result: reports.result }).from(reports)
    .where(and(eq(reports.commentId, z.uuid().parse(id)), recent ? undefined : isNull(reports.handledAt),
      after && sql`(${reports.createdAt}, ${receiptKey}) ${recent ? sql`<` : sql`>`} (${after[0]}::timestamptz, ${after[1]})`))
    .orderBy(order(reports.createdAt), order(receiptKey)).limit(11);
  return receiptPage(rows);
}

function receiptPage(rows: { id: string; reason: typeof reports.$inferSelect.reason; result: typeof reports.$inferSelect.result; createdAt: Date }[]) {
  return { items: rows.slice(0, 10).map(r => ({ reason: r.reason, result: r.result, createdAt: r.createdAt.toISOString() })),
    nextCursor: rows.length > 10 ? Buffer.from(JSON.stringify([rows[9].createdAt, rows[9].id])).toString("base64url") : null };
}

// Fetch the first receipt page for all displayed groups in one round trip.
async function firstReceipts(ids: string[], recent: boolean) {
  const order = recent ? desc : asc;
  const ranked = database().select({ group: reports.commentId, id: receiptKey.as("receipt_key"), createdAt: reports.createdAt,
    reason: reports.reason, result: reports.result,
    position: sql<number>`row_number() over(partition by ${reports.commentId} order by ${order(reports.createdAt)}, ${order(receiptKey)})`.as("position"),
  }).from(reports).where(and(inArray(reports.commentId, ids), recent ? undefined : isNull(reports.handledAt))).as("receipts");
  const rows = await database().select().from(ranked).where(lte(ranked.position, 11)).orderBy(ranked.group, ranked.position);
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const group = groups.get(row.group);
    if (group) group.push(row);
    else groups.set(row.group, [row]);
  }
  return groups;
}

export async function moderationPage(mode: QueueMode, cursor: string | null, role: AdminIdentity["role"]) {
  const after = cursorValue(cursor);
  const rows = mode === "comments"
    ? await database().select({ id: comments.id, authorId: comments.userId, pluginId: comments.pluginId, status: comments.status, body: comments.body,
      revision: comments.revision, createdAt: comments.updatedAt }).from(comments).where(and(eq(comments.status, "pending"),
        after && sql`(${comments.updatedAt}, ${comments.id}) > (${after.createdAt.toISOString()}::timestamptz, ${after.id}::uuid)`))
      .orderBy(asc(comments.updatedAt), asc(comments.id)).limit(size + 1)
    : await reportGroups(mode, after);
  const visible = rows.slice(0, size);
  const [catalog, reasons, authors] = await Promise.all([
    visible.length ? readOptionalPublicCatalog() : null,
    mode === "comments" || !visible.length ? undefined : firstReceipts(visible.map(row => row.id), mode === "recent"),
    visible.length ? database().select({ id: user.id, name: siteUserName })
      .from(user).where(inArray(user.id, visible.map(row => row.authorId))) : [],
  ]);
  const names = new Map(authors.map(author => [author.id, author.name]));
  const items = visible.map(row => ({
    author: names.get(row.authorId) ?? "站点用户",
    ...(role === "admin" && { authorHref: "/admin/users/site/" + row.authorId }),
    termLabels: mode === "comments" && row.body ? commentReviewLabels(row.body) : [],
    reasons: receiptPage(reasons?.get(row.id) ?? []),
    id: row.id, status: row.status, body: row.body, revision: row.revision, createdAt: row.createdAt.toISOString(),
    pluginName: catalog?.publicPlugin(row.pluginId)?.name ?? row.pluginId,
    href: catalog?.publicPlugin(row.pluginId) ? "/plugins/" + catalog.canonicalPluginId(row.pluginId) + "?" +
      new URLSearchParams({ discussion: row.id, ...(catalog.canonicalPluginId(row.pluginId) === row.pluginId ? {} : { component: row.pluginId }) }) + "#comments" : null,
    groupVersion: "groupVersion" in row ? String(row.groupVersion) : null,
    pending: "pending" in row && Boolean(row.pending),
  }));
  return { items, nextCursor: rows.length > size ? writeCursor(rows[size - 1]) : null };
}

// All receipts participate in the version even when the pending view shows only unresolved ones.
async function reportGroups(mode: "pending" | "recent", after: ReturnType<typeof readCursor>) {
  const pending = mode === "pending";
  const grouped = database().select({ id: reports.commentId, hash: reportFingerprint.as("hash"),
    at: (pending ? sql`min(created_at) filter (where handled_at is null)` : sql`max(created_at)`).mapWith(reports.createdAt).as("at"),
    pending: sql<boolean>`bool_or(handled_at is null)`.as("pending"),
  }).from(reports).groupBy(reports.commentId).as("groups");
  const order = pending ? asc : desc;
  return database().select({ id: comments.id, authorId: comments.userId, pluginId: comments.pluginId, body: comments.body, status: comments.status,
    revision: comments.revision, createdAt: grouped.at, pending: grouped.pending,
    groupVersion: sql<string>`${comments.revision}::text || ':' || ${grouped.hash}`,
  }).from(grouped).innerJoin(comments, eq(comments.id, grouped.id)).where(and(pending ? eq(grouped.pending, true) : undefined,
    after && sql`(${grouped.at}, ${grouped.id}) ${pending ? sql`>` : sql`<`} (${after.createdAt.toISOString()}::timestamptz, ${after.id}::uuid)`))
    .orderBy(order(grouped.at), order(grouped.id)).limit(size + 1);
}
