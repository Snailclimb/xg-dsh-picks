import { createHash } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { adminLoginLimits } from "./config";
import { adminDatabase } from "./db";
import { adminRateLimit } from "./schema";

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

export type LoginAttemptKeys = {
  keys: string[];
  retryAfter: number | null;
};

function bucket(now: number, windowMs: number) {
  return Math.floor(now / windowMs);
}

/**
 * Persistent failure budget. The reservation and the check run in one
 * transaction, serialized by PostgreSQL advisory locks, so parallel guesses
 * cannot pass a stale read. Successful sign-ins release only their own
 * reservation; earlier failures remain counted.
 */
export async function consumeLoginAttempt(username: string, source: string, now = Date.now()): Promise<LoginAttemptKeys> {
  const limits = adminLoginLimits();
  const windowMs = limits.windowSeconds * 1000;
  const currentBucket = bucket(now, windowMs);
  const retryAfter = Math.max(1, Math.ceil(((currentBucket + 1) * windowMs - now) / 1000));
  const rows = [
    { key: `admin-login:v1:combo:${digest(username + "\0" + source)}:${currentBucket}`, max: limits.combination },
    { key: `admin-login:v1:user:${digest(username)}:${currentBucket}`, max: limits.username },
    { key: `admin-login:v1:source:${digest(source)}:${currentBucket}`, max: limits.source },
  ];

  return adminDatabase().transaction(async (tx) => {
    const counts: number[] = [];
    for (const row of rows) {
      // Fixed lock order: combo, username, source.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${row.key}, 0))`);
      const existing = await tx.select({ count: adminRateLimit.count }).from(adminRateLimit)
        .where(eq(adminRateLimit.key, row.key)).limit(1);
      counts.push(existing[0]?.count ?? 0);
    }

    const blocked = rows.some((row, index) => counts[index] >= row.max);
    if (blocked) return { keys: [], retryAfter };

    for (const row of rows) {
      await tx.execute(sql`
        insert into ${adminRateLimit} (key, count, last_request)
        values (${row.key}, 1, ${now})
        on conflict (key) do update
          set count = ${adminRateLimit.count} + 1, last_request = ${now}
      `);
    }
    await tx.execute(sql`delete from ${adminRateLimit} where last_request < ${now - Math.max(windowMs * 2, 24 * 60 * 60 * 1000)}`);
    return { keys: rows.map((row) => row.key), retryAfter: null };
  });
}

/** A successful sign-in does not consume the failure budget. */
export async function releaseLoginAttempt(keys: string[]) {
  if (keys.length === 0) return;
  await adminDatabase().update(adminRateLimit)
    .set({ count: sql`greatest(${adminRateLimit.count} - 1, 0)` })
    .where(inArray(adminRateLimit.key, keys));
}

/**
 * Persistent budget for sensitive authenticated actions (password
 * re-verification) and the public one-time setup page. It uses separate keys
 * from sign-in so a wrong console password cannot lock the login account, and
 * a failed setup attempt cannot spend the login budget.
 */
export async function consumeSensitiveAttempt(
  kind: "reauth" | "setup" | "rescue" | "repository-sync",
  subject: string,
  source: string,
  now = Date.now(),
): Promise<LoginAttemptKeys> {
  const limits = adminLoginLimits();
  const windowMs = limits.windowSeconds * 1000;
  const currentBucket = bucket(now, windowMs);
  const retryAfter = Math.max(1, Math.ceil(((currentBucket + 1) * windowMs - now) / 1000));
  const rows = [
    { key: `admin-guard:v1:${kind}:combo:${digest(subject + "\0" + source)}:${currentBucket}`, max: limits.combination },
    { key: `admin-guard:v1:${kind}:subject:${digest(subject)}:${currentBucket}`, max: limits.username },
    { key: `admin-guard:v1:${kind}:source:${digest(source)}:${currentBucket}`, max: limits.source },
  ];

  return adminDatabase().transaction(async (tx) => {
    const counts: number[] = [];
    for (const row of rows) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${row.key}, 0))`);
      const existing = await tx.select({ count: adminRateLimit.count }).from(adminRateLimit)
        .where(eq(adminRateLimit.key, row.key)).limit(1);
      counts.push(existing[0]?.count ?? 0);
    }
    if (rows.some((row, index) => counts[index] >= row.max)) return { keys: [], retryAfter };

    for (const row of rows) {
      await tx.execute(sql`
        insert into ${adminRateLimit} (key, count, last_request)
        values (${row.key}, 1, ${now})
        on conflict (key) do update
          set count = ${adminRateLimit.count} + 1, last_request = ${now}
      `);
    }
    await tx.execute(sql`delete from ${adminRateLimit} where last_request < ${now - Math.max(windowMs * 2, 24 * 60 * 60 * 1000)}`);
    return { keys: rows.map((row) => row.key), retryAfter: null };
  });
}
