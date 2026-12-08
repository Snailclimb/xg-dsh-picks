import { and, count, eq, ne, sql } from "drizzle-orm";
import type { AdminIdentity } from "./auth";
import { adminDatabase } from "./db";
import { AdminError } from "./http";
import { adminRoleGuard, adminSession, adminUser } from "./schema";

export type AdminTransaction = Parameters<Parameters<ReturnType<typeof adminDatabase>["transaction"]>[0]>[0];

/**
 * The single console mutation lock. Every staff write takes this advisory lock
 * and then the guard row before it reads or locks an account. The fixed order
 * (guard -> actor -> target) is what prevents two administrators from
 * disabling or demoting each other in parallel. Read-only participants such as
 * login revalidation and site-user actions take the same locks without
 * bumping the revision.
 */
export async function lockRoleGuard(tx: Pick<AdminTransaction, "execute" | "insert" | "select" | "update">, bump = true) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('dsh-admin-role-guard', 0))`);
  await tx.insert(adminRoleGuard).values({ id: true }).onConflictDoNothing();
  const [current] = await tx.select({ revision: adminRoleGuard.revision }).from(adminRoleGuard)
    .where(eq(adminRoleGuard.id, true)).for("update");
  const revision = (current?.revision ?? 0) + (bump ? 1 : 0);
  if (bump) await tx.update(adminRoleGuard).set({ revision, updatedAt: new Date() }).where(eq(adminRoleGuard.id, true));
  return revision;
}

export async function activeAdminCount(tx: AdminTransaction, excludeId?: string) {
  const [row] = await tx.select({ value: count() }).from(adminUser).where(and(
    eq(adminUser.role, "admin"),
    eq(adminUser.status, "active"),
    excludeId ? ne(adminUser.id, excludeId) : undefined,
  ));
  return Number(row?.value ?? 0);
}

export async function lockAdminUser(tx: Pick<AdminTransaction, "select">, id: string) {
  const [row] = await tx.select().from(adminUser).where(eq(adminUser.id, id)).for("update");
  return row ?? null;
}

/**
 * Re-read the acting administrator under the guard lock. A request that
 * resolved its cookie before a concurrent demotion or disablement must not be
 * allowed to finish as if the old role were still valid.
 */
export async function assertActorLive(tx: Pick<AdminTransaction, "select">, identity: AdminIdentity) {
  const actor = await lockAdminUser(tx, identity.id);
  if (!actor || actor.status !== "active" || actor.role !== "admin") {
    throw new AdminError(401, "AUTH_REQUIRED");
  }
  const [live] = await tx.select({ id: adminSession.id }).from(adminSession)
    .where(and(eq(adminSession.id, identity.sessionId), eq(adminSession.userId, identity.id))).limit(1);
  if (!live) throw new AdminError(401, "AUTH_REQUIRED");
  return actor;
}

/** Actor lock for self-service password changes, where either role is valid. */
export async function assertSelfLive(tx: AdminTransaction, identity: AdminIdentity) {
  const actor = await lockAdminUser(tx, identity.id);
  if (!actor || actor.status !== "active") throw new AdminError(401, "AUTH_REQUIRED");
  const [live] = await tx.select({ id: adminSession.id }).from(adminSession)
    .where(and(eq(adminSession.id, identity.sessionId), eq(adminSession.userId, identity.id))).limit(1);
  if (!live) throw new AdminError(401, "AUTH_REQUIRED");
  return actor;
}
