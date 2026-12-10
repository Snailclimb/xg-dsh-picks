import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { repoSlug } from "../../../scripts/data/schema";
import { publicPlugins } from "../../data/public-catalog";
import { readPublicCatalog } from "../catalog/public-runtime";
import { contributionKinds } from "../../lib/contributions";
import type { FeedbackFilters } from "../../lib/admin-feedback";
import type { FeedbackInput } from "../../lib/feedback";
import { contributions, feedback, seniorContributors, user } from "../community/schema";
import { writeCursor, type Cursor } from "../community/validation";
import { recordAudit } from "./audit";
import { siteUserName } from "./display-name";
import type { AdminIdentity } from "./auth";
import { adminDatabase } from "./db";
import { assertActorLive, assertSelfLive, lockRoleGuard } from "./guard";
import { AdminError } from "./http";
import { idempotent, requireIdempotencyKey } from "./idempotency";

const reason = z.string().trim().min(1).max(2000);
const reviewInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("accept"), kind: z.enum(contributionKinds), pluginId: z.string().min(1).max(120), reason }),
  z.strictObject({ action: z.enum(["resolve", "reject"]), reason }),
]);
const seniorInput = z.strictObject({ action: z.enum(["confirm", "revoke"]), reason });

export async function listFeedbackQueue(status: NonNullable<FeedbackFilters["status"]>, cursor?: Cursor, contributor?: string, kind?: FeedbackFilters["kind"]) {
  const limit = 25;
  const rows = await adminDatabase().select({
    id: feedback.id, kind: feedback.kind, name: siteUserName,
    // Only select the subject fields. In particular, support bodies stay in the detail query.
    topic: sql<"help" | "data" | "delete_account">`${feedback.input}->>'topic'`,
    repositoryUrl: sql<string>`${feedback.input}->>'repositoryUrl'`, pluginId: feedback.pluginId,
    createdAt: feedback.createdAt, accepted: contributions.feedbackId,
  }).from(feedback).innerJoin(user, eq(user.id, feedback.userId)).leftJoin(contributions, eq(contributions.feedbackId, feedback.id))
    .where(and(eq(feedback.status, status),
      kind ? eq(feedback.kind, kind) : undefined,
      contributor ? and(eq(feedback.userId, contributor), isNotNull(contributions.feedbackId)) : undefined,
      cursor
      ? sql`(${feedback.createdAt}, ${feedback.id}) < (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id}::uuid)`
      : undefined))
    .orderBy(desc(feedback.createdAt), desc(feedback.id)).limit(limit + 1);
  return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? writeCursor(rows[limit - 1]) : null };
}

export async function seniorConfirmation(userId: string) {
  const [row] = await adminDatabase().select({ reason: seniorContributors.reason }).from(seniorContributors)
    .where(eq(seniorContributors.userId, userId));
  return row ?? null;
}

export async function feedbackReviewDetail(id: string) {
  const [row] = await adminDatabase().select({
    feedback, contributor: { id: user.id, name: siteUserName }, contribution: contributions,
  }).from(feedback).innerJoin(user, eq(user.id, feedback.userId))
    .leftJoin(contributions, eq(contributions.feedbackId, feedback.id)).where(eq(feedback.id, id));
  return row ?? null;
}

export function matchingPublicSubmissions(input: Extract<FeedbackInput, { kind: "submission" }>, plugins = publicPlugins) {
  const slug = repoSlug(input.repositoryUrl)?.toLowerCase();
  return plugins.filter(plugin => slug && repoSlug(plugin.repositoryUrl)?.toLowerCase() === slug &&
    (plugin.subpath ?? "") === input.subpath && (!input.npmPackage || plugin.metrics.npm.name === input.npmPackage));
}

export async function reviewFeedback(id: string, body: unknown, identity: AdminIdentity, header: string | null) {
  const input = reviewInput.parse(body);
  const action = "feedback." + input.action;
  const key = requireIdempotencyKey(header);
  return adminDatabase().transaction(async tx => {
    await lockRoleGuard(tx, false);
    const actor = await assertSelfLive(tx, identity);
    return (await idempotent(tx, { actorId: identity.id, action, key }, { id, input }, async () => {
      const [row] = await tx.select().from(feedback).where(eq(feedback.id, id)).for("update");
      if (!row) throw new AdminError(404, "FEEDBACK_NOT_FOUND");
      const [accepted] = await tx.select({ id: contributions.feedbackId }).from(contributions)
        .where(eq(contributions.feedbackId, id));
      if (accepted || row.status === "rejected" || (row.status === "resolved" && input.action !== "accept")) {
        throw new AdminError(409, "FEEDBACK_ALREADY_HANDLED");
      }

      let acceptedPluginId: string | undefined;
      if (input.action === "accept") {
        if (row.input.kind === "support") throw new AdminError(422, "CONTRIBUTION_PLUGIN_MISMATCH");
        const { canonicalPluginId, publicPlugin, publicSuiteMembers, publicPlugins } = await readPublicCatalog();
        const pluginId = canonicalPluginId(input.pluginId);
        if (row.input.kind === "submission") {
          if (input.kind !== "submission" || !matchingPublicSubmissions(row.input, publicPlugins).some(plugin => plugin.id === pluginId)) {
            throw new AdminError(422, "SUBMISSION_NOT_PUBLISHED");
          }
          const memberIds = publicSuiteMembers(pluginId).map(plugin => plugin.id);
          const [existing] = await tx.select({ id: contributions.feedbackId }).from(contributions)
            .where(and(eq(contributions.kind, "submission"), inArray(contributions.pluginId, [pluginId, ...memberIds]))).limit(1);
          if (existing) throw new AdminError(409, "CONTRIBUTION_DUPLICATE");
        } else if (input.kind === "submission" || !row.pluginId || canonicalPluginId(row.pluginId) !== pluginId || !publicPlugin(pluginId)) {
          throw new AdminError(422, "CONTRIBUTION_PLUGIN_MISMATCH");
        }
        const [duplicate] = await tx.select({ id: contributions.feedbackId }).from(feedback)
          .innerJoin(contributions, eq(contributions.feedbackId, feedback.id))
          .where(and(eq(feedback.userId, row.userId), eq(feedback.submissionHash, row.submissionHash))).limit(1);
        if (duplicate) throw new AdminError(409, "CONTRIBUTION_DUPLICATE");

        await tx.insert(contributions).values({ feedbackId: id, pluginId, kind: input.kind, evidence: input.reason });
        acceptedPluginId = pluginId;
      }

      // Retain the original disposition when separately confirming a historical acceptance.
      if (row.status === "pending") await tx.update(feedback).set({
        status: input.action === "reject" ? "rejected" : "resolved",
        handledAt: sql`statement_timestamp()`, operator: actor.username, note: input.reason, publicReply: input.reason,
      }).where(eq(feedback.id, id));

      await recordAudit({
        actor: { type: actor.role === "admin" ? "admin" : "editor", id: actor.id, name: actor.username },
        action, targetType: "feedback", targetId: id, result: "success", reason: input.reason,
        detail: input.action === "accept" ? { kind: input.kind, pluginId: acceptedPluginId } : undefined,
      }, tx);
      return { id };
    })).result;
  });
}

export async function reviewSeniorContribution(id: string, body: unknown, identity: AdminIdentity, header: string | null) {
  const input = seniorInput.parse(body);
  const action = "contribution.senior." + input.action;
  const key = requireIdempotencyKey(header);
  return adminDatabase().transaction(async tx => {
    await lockRoleGuard(tx, false);
    const actor = await assertActorLive(tx, identity);
    return (await idempotent(tx, { actorId: identity.id, action, key }, { id, input }, async () => {
      const [target] = await tx.select({ status: user.status }).from(user).where(eq(user.id, id)).for("update");
      if (!target) throw new AdminError(404, "ACCOUNT_UNAVAILABLE");
      if (input.action === "confirm") {
        const [accepted] = await tx.select({ id: contributions.feedbackId }).from(feedback)
          .innerJoin(contributions, eq(contributions.feedbackId, feedback.id)).where(eq(feedback.userId, id)).limit(1);
        if (target.status !== "active" || !accepted) throw new AdminError(422, "SENIOR_CONTRIBUTION_REQUIRED");
        const [inserted] = await tx.insert(seniorContributors).values({ userId: id, reason: input.reason })
          .onConflictDoNothing().returning({ id: seniorContributors.userId });
        if (!inserted) throw new AdminError(409, "SENIOR_ALREADY_REVIEWED");
      } else {
        const [removed] = await tx.delete(seniorContributors).where(eq(seniorContributors.userId, id))
          .returning({ id: seniorContributors.userId });
        if (!removed) throw new AdminError(409, "SENIOR_ALREADY_REVIEWED");
      }
      await recordAudit({
        actor: { type: "admin", id: actor.id, name: actor.username },
        action, targetType: "site_user", targetId: id, result: "success", reason: input.reason,
      }, tx);
      return { id };
    })).result;
  });
}
