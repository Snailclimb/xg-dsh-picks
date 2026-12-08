import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "../admin/audit";
import type { AdminIdentity } from "../admin/auth";
import { AdminError } from "../admin/http";
import { catalogDatabase } from "./db";
import { catalogErasureLockKey } from "./erased-identities";
import { requireBaseline } from "./http";
import { idempotent, requireIdempotencyKey } from "./idempotency";
import { catalogCandidate, catalogReview } from "./schema";

const bulkRejectInput = z.strictObject({
  action: z.literal("reject"),
  items: z.array(z.strictObject({
    candidateId: z.string().min(1).max(200),
    version: z.number().int().positive(),
  })).min(1).max(100),
});

/** Deduplicates and validates bulk rejection targets in a deterministic lock order. */
export function normalizeBulkRejectItems(raw: unknown) {
  const input = bulkRejectInput.parse(raw);
  const unique = new Map<string, number>();
  for (const item of input.items) {
    const existingVersion = unique.get(item.candidateId);
    if (existingVersion !== undefined && existingVersion !== item.version) {
      throw new AdminError(422, "VALIDATION_FAILED", undefined, [{ path: "items", message: "候选列表包含冲突的版本" }]);
    }
    unique.set(item.candidateId, item.version);
  }
  return [...unique.entries()]
    .map(([candidateId, version]) => ({ candidateId, version }))
    .sort((a, b) => a.candidateId.localeCompare(b.candidateId));
}

export async function bulkRejectCandidates(raw: unknown, actor: AdminIdentity, key: string | null) {
  const items = normalizeBulkRejectItems(raw);
  const idempotencyKey = requireIdempotencyKey(key);
  await requireBaseline();

  return catalogDatabase().transaction(async (tx) => {
    const outcome = await idempotent(tx, { actorId: actor.id, action: "candidate.bulk_reject", key: idempotencyKey }, { items }, async () => {
      await tx.execute(sql`select pg_advisory_xact_lock_shared(${catalogErasureLockKey})`);
      const candidateIds = items.map((item) => item.candidateId);
      const rows = await tx.select().from(catalogCandidate)
        .where(inArray(catalogCandidate.candidateId, candidateIds))
        .orderBy(asc(catalogCandidate.candidateId))
        .for("update");
      const byId = new Map(rows.map((row) => [row.candidateId, row]));

      for (const item of items) {
        const row = byId.get(item.candidateId);
        if (!row) throw new AdminError(404, "NOT_FOUND", undefined, { candidateId: item.candidateId });
        if (row.version !== item.version) {
          throw new AdminError(409, "REVISION_CONFLICT", undefined, { candidateId: item.candidateId, currentVersion: row.version });
        }
        if (row.status !== "pending" && row.status !== "needs-info") {
          throw new AdminError(409, "INVALID_TRANSITION", undefined, { candidateId: item.candidateId, from: row.status, to: "rejected" });
        }
      }

      const inserted = await tx.insert(catalogReview).values(items.map((item) => {
        const row = byId.get(item.candidateId)!;
        return {
          candidateId: row.candidateId,
          version: row.version,
          status: "rejected" as const,
          targetPluginId: null,
          sourceMapping: null,
          reason: "",
          actorType: actor.role,
          actorId: actor.id,
          actorName: actor.username,
        };
      })).returning({ id: catalogReview.id, candidateId: catalogReview.candidateId });
      const reviewIds = new Map(inserted.map((row) => [row.candidateId, row.id]));

      const now = new Date();
      const updatedItems: { candidateId: string; status: "rejected"; version: number; reviewId: string }[] = [];
      for (const item of items) {
        const row = byId.get(item.candidateId)!;
        const updated = await tx.update(catalogCandidate).set({
          status: "rejected",
          version: row.version + 1,
          updatedAt: now,
        }).where(and(eq(catalogCandidate.candidateId, row.candidateId), eq(catalogCandidate.version, row.version)))
          .returning({ version: catalogCandidate.version });
        if (!updated[0]) throw new AdminError(409, "REVISION_CONFLICT");
        const reviewId = reviewIds.get(row.candidateId)!;
        updatedItems.push({ candidateId: row.candidateId, status: "rejected", version: updated[0].version, reviewId });
        await recordAudit({
          actor: { type: actor.role, id: actor.id, name: actor.username },
          action: "candidate.review",
          targetType: "candidate",
          targetId: row.candidateId,
          result: "success",
          reason: null,
          detail: { from: row.status, to: "rejected", version: row.version, reviewId, bulk: true },
        }, tx);
      }

      return { count: updatedItems.length, items: updatedItems };
    });
    return outcome.result;
  });
}
