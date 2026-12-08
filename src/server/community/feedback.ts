import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { npmName, relativePath, repoSlug } from "../../../scripts/data/schema";
import { communityText } from "../../lib/community";
import { feedbackFields, validFeedbackText, type FeedbackField, type FeedbackInput } from "../../lib/feedback";
import { database } from "./db";
import { jsonBody, requirePublicPlugin, requireViewer, requireWriter, response, route } from "./http";
import { comments, feedback, reports } from "./schema";
import { charge, CommunityError } from "./store";
import { uuid } from "./validation";

const plain = (max: number, min: number) => z.string().max(max).transform(communityText)
  .refine(value => validFeedbackText(value, min));
const field = (key: FeedbackField, min = 1) => plain(feedbackFields[key].max, min);

const repository = field("repositoryUrl").transform((value, ctx) => {
  // Reject dot segments and encoded paths before URL normalizes them.
  const normalized = /^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}\/?$/i.test(value) ? "https://github.com/" + value : value;
  const matched = /^https:\/\/github\.com\/([a-z\d][a-z\d-]{0,38})\/([a-z\d_.-]{1,100})\/?$/i.exec(normalized);
  const slug = matched ? repoSlug("https://github.com/" + matched[1] + "/" + matched[2]) : null;
  if (!slug) {
    ctx.addIssue({ code: "custom", message: "GitHub repository required" });
    return z.NEVER;
  }
  return "https://github.com/" + slug;
});

const submissionSchema = z.strictObject({
  kind: z.literal("submission"),
  repositoryUrl: repository,
  summary: field("summary", 0).default(""),
  subpath: field("subpath", 0).pipe(relativePath).refine(value => !/^[a-z]:/i.test(value)).default(""),
  npmPackage: field("npmPackage", 0).transform(value => value || null).pipe(npmName.nullable()).default(null),
  evidence: field("evidence", 0).default(""),
});
const correctionSchema = z.strictObject({
  kind: z.literal("correction"),
  pluginId: z.string().min(1).max(120),
  issue: field("issue"),
  evidence: field("evidence"),
});
const supportSchema = z.strictObject({
  kind: z.literal("support"),
  topic: z.enum(["help", "data", "delete_account"]),
  issue: field("issue"),
});
export const feedbackInput = z.discriminatedUnion("kind", [submissionSchema, correctionSchema, supportSchema]);

export const postFeedback = route(async (request: Request) => {
  const userId = await requireWriter(request);
  if (!request.headers.has("x-account-id")) throw new CommunityError(409, "ACCOUNT_CHANGED");
  const submissionKey = uuid.parse(request.headers.get("idempotency-key"));
  const parsed = feedbackInput.safeParse(await jsonBody(request));
  if (!parsed.success) {
    const fieldName = parsed.error.issues[0]?.path[0];
    const field = typeof fieldName === "string" && Object.hasOwn(feedbackFields, fieldName) ? fieldName : undefined;
    return response({ error: "INVALID_INPUT", field }, 400);
  }
  const result = await createFeedback(userId, submissionKey, parsed.data);
  return response({ id: result.id }, result.replayed ? 200 : 201);
});

export const myFeedback = route(async (request: Request) => {
  const { id } = await requireViewer(request);
  const db = database();
  const [items, reportsList] = await Promise.all([
    db.select({ id: feedback.id, input: feedback.input, status: feedback.status, note: feedback.publicReply,
      createdAt: feedback.createdAt }).from(feedback).where(eq(feedback.userId, id))
      .orderBy(desc(feedback.createdAt), desc(feedback.id)).limit(50),
    db.select({ commentId: reports.commentId, pluginId: comments.pluginId, reason: reports.reason,
      result: reports.result, createdAt: reports.createdAt }).from(reports).innerJoin(comments, eq(comments.id, reports.commentId))
      .where(eq(reports.userId, id)).orderBy(desc(reports.createdAt), desc(reports.commentId)).limit(50),
  ]);
  return response({ items, reports: reportsList });
});

export async function createFeedback(userId: string, submissionKey: string, input: FeedbackInput) {
  const pluginId = input.kind === "correction" ? await requirePublicPlugin(input.pluginId) : null;
  const submissionHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  return database().transaction(async (tx) => {
    const [created] = await tx.insert(feedback).values({ userId, submissionKey, submissionHash, input, kind: input.kind, pluginId })
      .onConflictDoNothing({ target: [feedback.userId, feedback.submissionKey] }).returning({ id: feedback.id });
    if (created) {
      await charge(tx, userId, "feedback");
      return { id: created.id, replayed: false };
    }
    const [previous] = await tx.select({ id: feedback.id, hash: feedback.submissionHash }).from(feedback)
      .where(and(eq(feedback.userId, userId), eq(feedback.submissionKey, submissionKey)));
    if (!previous || previous.hash !== submissionHash) throw new CommunityError(409, "SUBMISSION_CONFLICT");
    return { id: previous.id, replayed: true };
  });
}

export async function listFeedback(status: typeof feedback.$inferSelect.status) {
  return database().select({ id: feedback.id, kind: feedback.kind, pluginId: feedback.pluginId, createdAt: feedback.createdAt })
    .from(feedback).where(eq(feedback.status, status)).orderBy(desc(feedback.createdAt), desc(feedback.id)).limit(100);
}

export async function getFeedback(id: string) {
  const [row] = await database().select({
    id: feedback.id, kind: feedback.kind, pluginId: feedback.pluginId, input: feedback.input, status: feedback.status,
    createdAt: feedback.createdAt, handledAt: feedback.handledAt, operator: feedback.operator, note: feedback.note,
  }).from(feedback).where(eq(feedback.id, id));
  if (!row) throw new CommunityError(404, "NOT_FOUND");
  return row;
}

export async function handleFeedback(id: string, status: "resolved" | "rejected", operator: string, note: string) {
  const [row] = await database().update(feedback).set({ status, operator, note, handledAt: sql`statement_timestamp()` })
    .where(and(eq(feedback.id, id), eq(feedback.status, "pending"))).returning({ id: feedback.id });
  if (!row) throw new CommunityError(409, "ALREADY_HANDLED_OR_MISSING");
  return row;
}
