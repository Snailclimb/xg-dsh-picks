import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { AdminError } from "../admin/http";
import { canonicalJson } from "../preview-version";
import type { CatalogTransaction } from "./db";
import { adminIdempotency } from "./schema";

const keyPattern = /^[A-Za-z0-9._:-]{8,200}$/;

export function requireIdempotencyKey(value: string | null) {
  if (!value || !keyPattern.test(value)) throw new AdminError(400, "INVALID_IDEMPOTENCY_KEY");
  return value;
}

export function requestDigest(request: unknown) {
  return createHash("sha256").update(JSON.stringify(canonicalJson(request))).digest("hex");
}

type Scope = { actorId: string; action: string; key: string };

/**
 * Runs a mutation under a per-actor idempotency key. The ledger row is written
 * inside the same transaction as the mutation: a rolled-back attempt leaves no
 * key behind, while a concurrent duplicate waits on the unique index and then
 * replays the stored result. A different request body under the same key is a
 * conflict rather than a silent replay.
 */
export async function idempotent<Result extends Record<string, unknown>>(
  tx: CatalogTransaction,
  scope: Scope,
  request: unknown,
  run: () => Promise<Result>,
): Promise<{ replay: boolean; result: Result }> {
  const digest = requestDigest(request);
  const inserted = await tx.insert(adminIdempotency)
    .values({ actorId: scope.actorId, action: scope.action, key: scope.key, requestHash: digest })
    .onConflictDoNothing({ target: [adminIdempotency.actorId, adminIdempotency.action, adminIdempotency.key] })
    .returning({ id: adminIdempotency.id });

  if (inserted.length === 0) {
    const existing = await tx.select().from(adminIdempotency).where(and(
      eq(adminIdempotency.actorId, scope.actorId),
      eq(adminIdempotency.action, scope.action),
      eq(adminIdempotency.key, scope.key),
    )).limit(1);
    const row = existing[0];
    if (!row) throw new AdminError(409, "IDEMPOTENCY_IN_PROGRESS");
    if (row.requestHash !== digest) throw new AdminError(409, "IDEMPOTENCY_CONFLICT");
    if (!row.result) throw new AdminError(409, "IDEMPOTENCY_IN_PROGRESS");
    return { replay: true, result: row.result as Result };
  }

  const result = await run();
  await tx.update(adminIdempotency).set({ result }).where(eq(adminIdempotency.id, inserted[0].id));
  return { replay: false, result };
}
