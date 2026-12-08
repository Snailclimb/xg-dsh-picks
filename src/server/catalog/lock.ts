import { sql } from "drizzle-orm";
import type { PoolClient } from "pg";
import { catalogLockKey } from "./config";
import type { CatalogTransaction } from "./db";

/** Non-blocking transaction lock. Returns false when the CLI holds the lock. */
export async function tryCatalogTransactionLock(tx: CatalogTransaction) {
  const result = await tx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(${catalogLockKey}) as locked`);
  return result.rows[0]?.locked === true;
}

/**
 * Session lock for a whole CLI run. The caller keeps this dedicated
 * connection open until the run finishes, so the lock cannot be released by an
 * unrelated pooled statement.
 */
export async function acquireCatalogSessionLock(client: PoolClient) {
  const result = await client.query<{ locked: boolean }>("select pg_try_advisory_lock($1) as locked", [catalogLockKey]);
  return result.rows[0]?.locked === true;
}

export async function releaseCatalogSessionLock(client: PoolClient) {
  await client.query("select pg_advisory_unlock($1)", [catalogLockKey]);
}
