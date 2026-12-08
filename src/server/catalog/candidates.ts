import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { candidate as candidateSchema, origin as originSchema, type Editorial } from "../../../scripts/data/schema";
import { recordAudit } from "../admin/audit";
import type { AdminIdentity } from "../admin/auth";
import { AdminError } from "../admin/http";
import { candidateLockKey } from "./config";
import { catalogDatabase } from "./db";
import { catalogErasureLockKey, erasedCandidateDigests, erasedDigest } from "./erased-identities";
import { baselineIcon } from "./icons";
import { requireBaseline } from "./http";
import { idempotent, requireIdempotencyKey } from "./idempotency";
import { catalogCandidate, catalogErasedIdentity, catalogPlugin, catalogPluginRevision, catalogReview } from "./schema";
import { activeBaseline, baselineEditorial, findCandidateByAliases } from "./store";
import {
  candidateIdentityKey,
  checkReadyDraft,
  mergeDraftFields,
  parseIdentity,
  parseMapping,
} from "./validation";

const reviewInput = z.strictObject({
  version: z.number().int().positive(),
  decision: z.enum(["pending", "approved", "needs-info", "rejected"]),
  reason: z.string().trim().max(1000).default(""),
  pluginId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,119}$/).optional(),
  mapping: z.unknown().optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
  continueDraft: z.boolean().optional(),
  reopen: z.boolean().optional(),
});

const createInput = z.strictObject({
  identity: z.unknown(),
  npmPackages: z.array(z.string()).max(20).optional(),
  summary: z.string().max(3000).optional(),
  topics: z.array(z.string().min(1).max(200)).max(100).optional(),
  origins: z.array(z.unknown()).max(20).optional(),
});

function stripWorkflow(entry: Editorial) {
  const { id: _id, candidateId: _candidateId, publicationStatus: _publicationStatus, verification: _verification, mapping: _mapping, ...fields } = entry;
  return fields;
}

function originFor(identity: ReturnType<typeof parseIdentity>, npmPackages: string[]) {
  const sourceUrl = identity.repositoryUrl ?? (npmPackages[0] ? "https://registry.npmjs.org/" + npmPackages[0] : null);
  if (!sourceUrl) return null;
  return originSchema.parse({
    source: identity.repositoryUrl ? "submission" : "npm",
    sourceUrl,
    query: null,
    discoveredAt: new Date().toISOString(),
    npmPackage: npmPackages[0] ?? null,
  });
}

async function activeRevision(
  tx: Parameters<Parameters<ReturnType<typeof catalogDatabase>["transaction"]>[0]>[0],
  pluginId: string,
  lock = false,
) {
  const query = tx.select().from(catalogPluginRevision)
    .where(and(eq(catalogPluginRevision.pluginId, pluginId), inArray(catalogPluginRevision.state, ["editing", "ready", "frozen"])))
    .limit(1);
  const rows = lock ? await query.for("update") : await query;
  return rows[0] ?? null;
}

export async function createCandidate(raw: unknown, actor: AdminIdentity, key: string | null) {
  const input = createInput.parse(raw);
  const idempotencyKey = requireIdempotencyKey(key);
  await requireBaseline();
  const identity = parseIdentity(input.identity);
  const npmPackages = input.npmPackages ?? [];
  const identityKey = candidateIdentityKey(identity, npmPackages);
  if (!identityKey || (!identity.repositoryUrl && !npmPackages[0])) {
    throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "identity", message: "至少提供仓库或 npm 包" }]);
  }
  const generated = "candidate-" + createHash("sha256").update(identityKey).digest("hex").slice(0, 24);
  const origin = originFor(identity, npmPackages);
  if (!origin) throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "origins", message: "缺少来源" }]);

  return catalogDatabase().transaction(async (tx) => {
    const outcome = await idempotent(tx, { actorId: actor.id, action: "candidate.create", key: idempotencyKey }, { input: raw }, async () => {
      // One transaction-scoped lock makes reverse-alias inserts serial across
      // concurrent manual/daily writes, so the second request finds the first.
      await tx.execute(sql`select pg_advisory_xact_lock(${candidateLockKey})`);
      const [erased] = await tx.select().from(catalogErasedIdentity)
        .where(inArray(catalogErasedIdentity.digest, erasedCandidateDigests(generated, identity, npmPackages))).limit(1);
      if (erased) throw new AdminError(409, "CATALOG_IDENTITY_ERASED");
      const existing = await findCandidateByAliases(tx, identity, npmPackages);
      if (existing) {
        if (existing.identity.repoId !== null && identity.repoId !== null && existing.identity.repoId !== identity.repoId) {
          throw new AdminError(409, "IDENTITY_CONFLICT", undefined, { repoId: existing.identity.repoId });
        }
        const nextIdentity = existing.identity.repoId === null && identity.repoId !== null ? identity : existing.identity;
        const mergedPackages = [...new Set([...existing.npmPackages, ...npmPackages])];
        const origins = [...(existing.origins as unknown[]), origin];
        const unique = origins.filter((value, index) => origins.findIndex((other) => JSON.stringify(other) === JSON.stringify(value)) === index);
        await tx.update(catalogCandidate)
          .set({
            identity: nextIdentity,
            identityKey: candidateIdentityKey(nextIdentity, mergedPackages) ?? existing.identityKey,
            npmPackages: mergedPackages,
            origins: unique.slice(-50),
            updatedAt: new Date(),
          })
          .where(eq(catalogCandidate.candidateId, existing.candidateId));
        return { candidateId: existing.candidateId, duplicate: true, status: existing.status, version: existing.version };
      }
      const candidate = candidateSchema.parse({
        candidateId: generated,
        identity,
        npmPackages,
        summary: input.summary ?? "",
        topics: input.topics ?? [],
        origins: [...(input.origins ?? []).map((value) => originSchema.parse(value)), origin],
        reviewStatus: "pending",
      });
      const inserted = await tx.insert(catalogCandidate).values({
        candidateId: candidate.candidateId,
        identity: candidate.identity,
        identityKey,
        npmPackages: candidate.npmPackages,
        summary: candidate.summary,
        topics: candidate.topics,
        origins: candidate.origins,
        status: "pending",
        version: 1,
      }).onConflictDoNothing().returning({ candidateId: catalogCandidate.candidateId });
      if (!inserted[0]) {
        // A concurrent insert won the race; report the existing record instead
        // of turning a uniqueness violation into a 503.
        const winner = await findCandidateByAliases(tx, identity, npmPackages);
        if (!winner) throw new AdminError(409, "IDENTITY_CONFLICT");
        return { candidateId: winner.candidateId, duplicate: true, status: winner.status, version: winner.version };
      }
      await recordAudit({
        actor: { type: actor.role, id: actor.id, name: actor.username },
        action: "candidate.create",
        targetType: "candidate",
        targetId: candidate.candidateId,
        result: "success",
        detail: { identityKey },
      }, tx);
      return { candidateId: candidate.candidateId, duplicate: false, status: "pending", version: 1 };
    });
    return outcome.result;
  });
}

export async function reviewCandidate(candidateId: string, raw: unknown, actor: AdminIdentity, key: string | null) {
  const input = reviewInput.parse(raw);
  const idempotencyKey = requireIdempotencyKey(key);
  await requireBaseline();

  return catalogDatabase().transaction(async (tx) => {
    const outcome = await idempotent(tx, { actorId: actor.id, action: "candidate.review", key: idempotencyKey }, { candidateId, input: raw }, async () => {
      await tx.execute(sql`select pg_advisory_xact_lock_shared(${catalogErasureLockKey})`);
      const rows = await tx.select().from(catalogCandidate)
        .where(eq(catalogCandidate.candidateId, candidateId)).limit(1).for("update");
      const row = rows[0];
      if (!row) throw new AdminError(404, "NOT_FOUND");
      if (row.version !== input.version) throw new AdminError(409, "REVISION_CONFLICT", undefined, { currentVersion: row.version });

      const from = row.status;
      const to = input.decision;
      const reopen = input.reopen === true;
      if (reopen && actor.role !== "admin") throw new AdminError(403, "FORBIDDEN");
      const allowed =
        (from === "pending" && ["approved", "needs-info", "rejected"].includes(to)) ||
        (from === "needs-info" && ["pending", "approved", "rejected"].includes(to)) ||
        (from === "rejected" && to === "pending" && reopen) ||
        (from === "approved" && to === "pending" && reopen);
      if (!allowed) throw new AdminError(409, "INVALID_TRANSITION", undefined, { from, to });
      if (to !== "rejected" && !input.reason.trim()) throw new AdminError(422, "REASON_REQUIRED");

      let pluginId: string | null = row.pluginId;
      let targetPluginId: string | null = null;
      let mapping: unknown = null;
      let draft: { id: string; version: number; state: string } | null = null;

      if (from === "approved" && to === "pending") {
        // A published approval is part of a release snapshot and cannot be withdrawn.
        const baseline = await activeBaseline();
        const inBaseline = baselineEditorial(baseline?.pkg).some((entry) =>
          entry.candidateId === candidateId && entry.publicationStatus === "published");
        const published = row.pluginId
          ? await tx.select({ id: catalogPluginRevision.id }).from(catalogPluginRevision)
            .where(and(eq(catalogPluginRevision.pluginId, row.pluginId), eq(catalogPluginRevision.state, "published"))).limit(1)
          : [];
        if (inBaseline || published.length) throw new AdminError(409, "ALREADY_PUBLISHED");
        if (row.pluginId) {
          const active = await activeRevision(tx, row.pluginId, true);
          if (active?.state === "frozen") throw new AdminError(409, "REVISION_FROZEN");
          if (active) {
            if (active.state === "editing") {
              await tx.delete(catalogPluginRevision).where(eq(catalogPluginRevision.id, active.id));
            } else {
              await tx.update(catalogPluginRevision).set({ state: "editing", updatedAt: new Date() })
                .where(eq(catalogPluginRevision.id, active.id));
            }
          }
          const remaining = await tx.select({ id: catalogPluginRevision.id }).from(catalogPluginRevision)
            .where(and(eq(catalogPluginRevision.pluginId, row.pluginId), eq(catalogPluginRevision.state, "published"))).limit(1);
          const baseEntry = baselineEditorial(baseline?.pkg).find((entry) => entry.id === row.pluginId);
          if (!remaining.length && !baseEntry) {
            await tx.delete(catalogPlugin).where(eq(catalogPlugin.id, row.pluginId));
          }
        }
        pluginId = null;
      }

      const inserted = await tx.insert(catalogReview).values({
        candidateId,
        version: row.version,
        status: to,
        targetPluginId: to === "approved" ? input.pluginId ?? null : to === "rejected" ? input.pluginId ?? null : null,
        sourceMapping: to === "approved" ? parseMapping(input.mapping) : null,
        reason: input.reason,
        actorType: actor.role,
        actorId: actor.id,
        actorName: actor.username,
      }).returning({ id: catalogReview.id });
      const reviewId = inserted[0].id;

      if (to === "approved") {
        if (!input.pluginId || !input.mapping) {
          throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "pluginId", message: "批准需要永久插件 ID 与来源映射" }]);
        }
        const parsedMapping = parseMapping(input.mapping);
        const sameSubpath = parsedMapping.subpath === row.identity.subpath;
        // A known numeric repository ID is authoritative: a same-URL draft
        // with a different ID must not pass review.
        const identityMatches = row.identity.repoId !== null
          ? parsedMapping.repoId === row.identity.repoId && sameSubpath
          : !!row.identity.repositoryUrl && parsedMapping.repoId !== null && sameSubpath &&
            parsedMapping.repositoryUrl.toLowerCase() === row.identity.repositoryUrl.toLowerCase();
        if (!identityMatches) {
          throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "mapping", message: "映射与候选身份不一致" }]);
        }
        if (!parsedMapping.repoId) {
          throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "mapping.repoId", message: "正式通过必须有数值仓库 ID" }]);
        }
        const baseline = await activeBaseline();
        const baseEntry = baselineEditorial(baseline?.pkg).find((entry) => entry.id === input.pluginId);
        const pluginRows = await tx.select().from(catalogPlugin).where(eq(catalogPlugin.id, input.pluginId)).limit(1);
        if (!pluginRows[0]) {
          const [erased] = await tx.select().from(catalogErasedIdentity)
            .where(eq(catalogErasedIdentity.digest, erasedDigest("plugin", input.pluginId))).limit(1);
          if (erased) throw new AdminError(409, "CATALOG_IDENTITY_ERASED");
          await tx.insert(catalogPlugin).values({ id: input.pluginId });
        }
        const activeDraft = await tx.select().from(catalogPluginRevision)
          .where(and(eq(catalogPluginRevision.pluginId, input.pluginId), inArray(catalogPluginRevision.state, ["editing", "ready", "frozen"])))
          .limit(1);
        if (activeDraft[0] && !input.continueDraft) {
          throw new AdminError(409, "ACTIVE_DRAFT", undefined, { draftId: activeDraft[0].id, version: activeDraft[0].version });
        }
        targetPluginId = input.pluginId;
        pluginId = input.pluginId;
        mapping = parsedMapping;

        if (activeDraft[0]) {
          draft = { id: activeDraft[0].id, version: activeDraft[0].version, state: activeDraft[0].state };
        } else {
          const fields = mergeDraftFields(baseEntry ? stripWorkflow(baseEntry) : {}, input.fields ?? {});
          const icon = baselineIcon(baseline?.pkg ?? null, input.pluginId, (fields.category as string | undefined) ?? "interface");
          // Incomplete drafts are allowed; readiness is checked when the
          // editor marks the draft ready or a release is frozen.
          void checkReadyDraft({ id: input.pluginId, candidateId, fields, mapping: parsedMapping });
          const created = await tx.insert(catalogPluginRevision).values({
            pluginId: input.pluginId,
            sourceCandidateId: candidateId,
            sourceReviewId: reviewId,
            baselineReleaseId: baseline?.release.id ?? null,
            state: "editing",
            version: 1,
            fields,
            mapping: parsedMapping,
            icon,
            intent: "publish",
            editorId: actor.id,
            editorName: actor.username,
          }).returning({ id: catalogPluginRevision.id, version: catalogPluginRevision.version, state: catalogPluginRevision.state });
          draft = created[0];
        }
      } else {
        targetPluginId = to === "rejected" ? input.pluginId ?? null : null;
        if (to === "pending") pluginId = row.pluginId;
      }

      const updated = await tx.update(catalogCandidate).set({
        status: to,
        version: row.version + 1,
        pluginId,
        updatedAt: new Date(),
      }).where(and(eq(catalogCandidate.candidateId, candidateId), eq(catalogCandidate.version, row.version)))
        .returning({ version: catalogCandidate.version, status: catalogCandidate.status, pluginId: catalogCandidate.pluginId });
      if (!updated[0]) throw new AdminError(409, "REVISION_CONFLICT");

      await recordAudit({
        actor: { type: actor.role, id: actor.id, name: actor.username },
        action: "candidate.review",
        targetType: "candidate",
        targetId: candidateId,
        result: "success",
        reason: input.reason.trim().slice(0, 500) || null,
        detail: { from, to, version: row.version, pluginId: pluginId ?? undefined, reviewId, draftId: draft?.id },
      }, tx);

      return {
        candidateId,
        status: updated[0].status,
        version: updated[0].version,
        pluginId: updated[0].pluginId,
        reviewId,
        draft,
        mapping,
        targetPluginId,
      };
    });
    return outcome.result;
  });
}

export type ReviewResult = Awaited<ReturnType<typeof reviewCandidate>>;
export { bulkRejectCandidates, normalizeBulkRejectItems } from "./candidate-bulk";
