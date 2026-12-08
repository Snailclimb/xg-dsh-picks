import { randomUUID } from "node:crypto";
import { and, count, desc, eq, getTableColumns, lt, or, sql } from "drizzle-orm";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import type { AdminIdentity } from "./auth";
import { normalizeAdminUsername, validAdminPassword, validAdminUsername } from "./config";
import { adminDatabase } from "./db";
import { AdminError } from "./http";
import { recordAudit } from "./audit";
import {
  activeAdminCount,
  assertActorLive,
  assertSelfLive,
  lockAdminUser,
  lockRoleGuard,
} from "./guard";
import { idempotent, requireIdempotencyKey } from "./idempotency";
import { consumeSensitiveAttempt, releaseLoginAttempt } from "./rate-limit";
import {
  adminAccount,
  adminPasswordSetup,
  adminSession,
  adminUser,
} from "./schema";
import { issueSetupToken, revokeSetupTokens } from "./setup";

export type StaffRole = "admin" | "editor";
export type StaffStatus = "pending_setup" | "active" | "disabled";

export type StaffSummary = {
  id: string;
  username: string;
  name: string;
  role: StaffRole;
  status: StaffStatus;
  createdAt: Date;
  lastLoginAt: Date | null;
  hasPassword: boolean;
  sessionCount: number;
};

export type StaffCursor = { createdAt: Date; id: string };

const pageSizeDefault = 25;
const actionRoles = new Set<StaffRole>(["admin", "editor"]);
const staffColumns = getTableColumns(adminUser);

export function encodeStaffCursor(cursor: StaffCursor) {
  return Buffer.from(JSON.stringify([cursor.createdAt.toISOString(), cursor.id])).toString("base64url");
}

export function decodeStaffCursor(value: string | null | undefined): StaffCursor | null {
  if (!value || value.length > 200) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== "string" || typeof parsed[1] !== "string") return null;
    const createdAt = new Date(parsed[0]);
    if (!Number.isFinite(createdAt.getTime()) || !/^[0-9a-f-]{36}$/i.test(parsed[1])) return null;
    return { createdAt, id: parsed[1] };
  } catch {
    return null;
  }
}

function role(value: string): StaffRole {
  return value === "admin" ? "admin" : "editor";
}

const outerAdminId = sql.raw('"admin_auth"."user"."id"');

const hasPasswordSql = sql<boolean>`exists (
  select 1 from ${adminAccount}
  where ${adminAccount.userId} = ${outerAdminId} and ${adminAccount.providerId} = 'credential'
)`;

const sessionCountSql = sql<number>`(
  select count(*)::int from ${adminSession} where ${adminSession.userId} = ${outerAdminId}
)`;

function summary(row: typeof adminUser.$inferSelect & { hasPassword?: boolean; sessionCount?: number }): StaffSummary {
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    role: role(row.role),
    status: row.status as StaffStatus,
    createdAt: row.createdAt,
    lastLoginAt: row.lastLoginAt,
    hasPassword: Boolean(row.hasPassword),
    sessionCount: Number(row.sessionCount ?? 0),
  };
}

export async function listStaff(input: {
  q?: string;
  role?: string | null;
  status?: string | null;
  cursor?: StaffCursor | null;
  limit?: number;
}) {
  const limit = Math.min(Math.max(input.limit ?? pageSizeDefault, 1), 100);
  const conditions = [];
  const q = input.q?.trim().toLowerCase().slice(0, 80) ?? "";
  if (q) {
    conditions.push(or(
      sql`position(${q} in lower(${adminUser.username})) > 0`,
      sql`position(${q} in lower(${adminUser.name})) > 0`,
      sql`${adminUser.id}::text like ${q + "%"}`,
    )!);
  }
  if (input.role === "admin" || input.role === "editor") conditions.push(eq(adminUser.role, input.role));
  if (input.status === "active" || input.status === "disabled" || input.status === "pending_setup") {
    conditions.push(eq(adminUser.status, input.status));
  }
  const filters = and(...conditions);
  const after = input.cursor ? or(
    lt(adminUser.createdAt, input.cursor.createdAt),
    sql`(${adminUser.createdAt} = ${input.cursor.createdAt} and ${adminUser.id} < ${input.cursor.id})`,
  ) : undefined;
  return adminDatabase().transaction(async tx => {
    const rows = await tx.select({
      ...staffColumns,
      hasPassword: hasPasswordSql,
      sessionCount: sessionCountSql,
    }).from(adminUser).where(and(filters, after))
      .orderBy(desc(adminUser.createdAt), desc(adminUser.id)).limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const [total] = await tx.select({ value: count() }).from(adminUser).where(filters);
    return {
      items: page.map(row => ({ ...summary(row), createdAt: row.createdAt.toISOString(), lastLoginAt: row.lastLoginAt?.toISOString() ?? null })),
      total: Number(total?.value ?? 0),
      nextCursor: rows.length > limit && last ? encodeStaffCursor({ createdAt: last.createdAt, id: last.id }) : null,
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function staffDetail(id: string) {
  const [row] = await adminDatabase().select({
    ...staffColumns,
    hasPassword: hasPasswordSql,
    sessionCount: sessionCountSql,
  }).from(adminUser).where(eq(adminUser.id, id)).limit(1);
  if (!row) return null;
  const [open] = await adminDatabase().select({
    id: adminPasswordSetup.id,
    purpose: adminPasswordSetup.purpose,
    expiresAt: adminPasswordSetup.expiresAt,
    createdAt: adminPasswordSetup.createdAt,
  }).from(adminPasswordSetup).where(and(
    eq(adminPasswordSetup.userId, id),
    sql`${adminPasswordSetup.consumedAt} is null`,
    sql`${adminPasswordSetup.revokedAt} is null`,
  )).limit(1);
  return { ...summary(row), openSetup: open ?? null };
}

export async function verifyActorPassword(
  tx: Pick<ReturnType<typeof adminDatabase>, "select">,
  actorId: string,
  password: string,
) {
  const [row] = await tx.select({ password: adminAccount.password }).from(adminAccount)
    .where(and(eq(adminAccount.userId, actorId), eq(adminAccount.providerId, "credential"))).limit(1);
  if (!row?.password) return false;
  return verifyPassword({ hash: row.password, password });
}

/** Shared recent-password gate for account creation and reset. */
async function reauthenticate(identity: AdminIdentity, password: string, source: string) {
  if (!password) throw new AdminError(403, "REAUTH_REQUIRED");
  const reservation = await consumeSensitiveAttempt("reauth", identity.id, source);
  if (reservation.retryAfter) throw new AdminError(429, "RATE_LIMITED", reservation.retryAfter);
  return reservation.keys;
}

async function auditReauthFailure(identity: AdminIdentity, sourceKind: string) {
  await recordAudit({
    actor: { type: identity.role, id: identity.id, name: identity.username },
    action: "auth.reauth.failure",
    targetType: "admin_user",
    targetId: identity.id,
    result: "failure",
    reason: "INVALID_CREDENTIALS",
    detail: { username: identity.username, source: sourceKind },
  }).catch(() => undefined);
}

function uniqueViolation(error: unknown) {
  const cause = (error as { cause?: { code?: string } })?.cause ?? error;
  return (cause as { code?: string })?.code === "23505";
}

const setupResult = (issued: { id: string; expiresAt: Date; purpose: string }) => ({
  id: issued.id,
  expiresAt: issued.expiresAt.toISOString(),
  purpose: issued.purpose,
});

export type CreateStaffInput = {
  username: string;
  displayName: string;
  role: string;
  currentPassword: string;
  source: string;
  sourceKind: string;
};

export async function createStaffAccount(raw: unknown, identity: AdminIdentity, key: string | null) {
  const input = parseCreateStaff(raw);
  const idempotencyKey = requireIdempotencyKey(key);
  const budget = await reauthenticate(identity, input.currentPassword, input.source);
  let token: string | undefined;

  try {
    const outcome = await adminDatabase().transaction(async (tx) => {
      const result = await idempotent(tx, { actorId: identity.id, action: "staff.create", key: idempotencyKey }, {
        username: input.username, displayName: input.displayName, role: input.role,
      }, async () => {
        const revision = await lockRoleGuard(tx);
        await assertActorLive(tx, identity);
        if (!await verifyActorPassword(tx, identity.id, input.currentPassword)) {
          throw new AdminError(403, "REAUTH_FAILED");
        }
        const existing = await tx.select({ id: adminUser.id }).from(adminUser)
          .where(eq(adminUser.username, input.username)).limit(1);
        if (existing.length) throw new AdminError(409, "USERNAME_TAKEN");

        const id = randomUUID();
        try {
          await tx.insert(adminUser).values({
            id,
            name: input.displayName,
            email: `${id}@admin.invalid`,
            emailVerified: false,
            username: input.username,
            role: input.role,
            status: "pending_setup",
          });
        } catch (error) {
          if (uniqueViolation(error)) throw new AdminError(409, "USERNAME_TAKEN");
          throw error;
        }
        const issued = await issueSetupToken(tx, { userId: id, purpose: "initial", createdBy: identity.id });
        token = issued.token;
        await recordAudit({
          actor: { type: identity.role, id: identity.id, name: identity.username },
          action: "staff.create",
          targetType: "admin_user",
          targetId: id,
          result: "success",
          reason: "管理员创建后台账号",
          detail: {
            username: input.username, role: input.role, status: "pending_setup",
            setupId: issued.id, guardRevision: revision,
          },
        }, tx);
        return {
          staff: { id, username: input.username, name: input.displayName, role: input.role, status: "pending_setup" as const },
          setup: setupResult(issued),
        };
      });
      return result;
    });
    await releaseLoginAttempt(budget).catch(() => undefined);
    return { ...outcome.result, replayed: outcome.replay, setupToken: outcome.replay ? null : token ?? null };
  } catch (error) {
    if (error instanceof AdminError && error.code === "REAUTH_FAILED") {
      await auditReauthFailure(identity, input.sourceKind);
      throw error;
    }
    await releaseLoginAttempt(budget).catch(() => undefined);
    throw error;
  }
}

function parseCreateStaff(raw: unknown) {
  if (typeof raw !== "object" || raw === null) throw new AdminError(422, "VALIDATION_FAILED");
  const value = raw as Record<string, unknown>;
  const username = normalizeAdminUsername(String(value.username ?? ""));
  const displayName = String(value.displayName ?? "").trim();
  const role = String(value.role ?? "editor");
  if (!validAdminUsername(username) || displayName.length < 1 || displayName.length > 80 || !actionRoles.has(role as StaffRole)) {
    throw new AdminError(422, "VALIDATION_FAILED");
  }
  return {
    username,
    displayName,
    role: role as StaffRole,
    currentPassword: String(value.currentPassword ?? ""),
    source: String(value.source ?? "loopback"),
    sourceKind: String(value.sourceKind ?? "loopback"),
  };
}

export type ResetStaffInput = {
  currentPassword: string;
  source: string;
  sourceKind: string;
  reason: string;
};

export async function resetStaffPassword(id: string, raw: unknown, identity: AdminIdentity, key: string | null) {
  const input = parseReset(raw);
  const idempotencyKey = requireIdempotencyKey(key);
  const budget = await reauthenticate(identity, input.currentPassword, input.source);
  let token: string | undefined;

  try {
    const outcome = await adminDatabase().transaction(async (tx) => {
      const result = await idempotent(tx, { actorId: identity.id, action: "staff.reset", key: idempotencyKey }, {
        id, reason: input.reason,
      }, async () => {
        const revision = await lockRoleGuard(tx);
        await assertActorLive(tx, identity);
        if (!await verifyActorPassword(tx, identity.id, input.currentPassword)) {
          throw new AdminError(403, "REAUTH_FAILED");
        }
        const target = await lockAdminUser(tx, id);
        if (!target) throw new AdminError(404, "NOT_FOUND");
        if (target.status === "disabled") throw new AdminError(409, "ACCOUNT_UNAVAILABLE");
        if (target.status === "active" && target.role === "admin" && await activeAdminCount(tx, target.id) === 0) {
          throw new AdminError(409, "LAST_ADMIN");
        }
        const [credential] = await tx.select({ id: adminAccount.id }).from(adminAccount)
          .where(and(eq(adminAccount.userId, target.id), eq(adminAccount.providerId, "credential"))).limit(1);
        const purpose = credential ? "reset" as const : "initial" as const;
        // The old hash must not survive a reset: otherwise disable + enable
        // would silently restore the previous password.
        await tx.delete(adminAccount).where(and(
          eq(adminAccount.userId, target.id), eq(adminAccount.providerId, "credential"),
        ));
        const sessions = await tx.delete(adminSession).where(eq(adminSession.userId, target.id))
          .returning({ id: adminSession.id });
        await revokeSetupTokens(tx, target.id);
        await tx.update(adminUser).set({ status: "pending_setup", updatedAt: new Date() }).where(eq(adminUser.id, target.id));
        const issued = await issueSetupToken(tx, {
          userId: target.id,
          purpose,
          createdBy: identity.id,
        });
        token = issued.token;
        await recordAudit({
          actor: { type: identity.role, id: identity.id, name: identity.username },
          action: "staff.reset",
          targetType: "admin_user",
          targetId: target.id,
          result: "success",
          reason: input.reason || null,
          detail: {
            username: target.username, fromStatus: target.status, toStatus: "pending_setup",
            role: target.role, sessionsRevoked: sessions.length,
            setupId: issued.id, guardRevision: revision,
          },
        }, tx);
        return {
          staff: { id: target.id, username: target.username, role: target.role as StaffRole, status: "pending_setup" as const },
          setup: setupResult(issued),
        };
      });
      return result;
    });
    await releaseLoginAttempt(budget).catch(() => undefined);
    return { ...outcome.result, replayed: outcome.replay, setupToken: outcome.replay ? null : token ?? null };
  } catch (error) {
    if (error instanceof AdminError && error.code === "REAUTH_FAILED") {
      await auditReauthFailure(identity, input.sourceKind);
      throw error;
    }
    await releaseLoginAttempt(budget).catch(() => undefined);
    throw error;
  }
}

function parseReset(raw: unknown): ResetStaffInput {
  if (typeof raw !== "object" || raw === null) throw new AdminError(422, "VALIDATION_FAILED");
  const value = raw as Record<string, unknown>;
  const reason = String(value.reason ?? "").trim().slice(0, 500);
  return {
    currentPassword: String(value.currentPassword ?? ""),
    source: String(value.source ?? "loopback"),
    sourceKind: String(value.sourceKind ?? "loopback"),
    reason,
  };
}

export async function changeStaffRole(id: string, raw: unknown, identity: AdminIdentity, key: string | null) {
  const keyValue = requireIdempotencyKey(key);
  if (typeof raw !== "object" || raw === null) throw new AdminError(422, "VALIDATION_FAILED");
  const value = raw as Record<string, unknown>;
  const nextRole = String(value.role ?? "");
  const reason = String(value.reason ?? "").trim().slice(0, 500);
  if (!actionRoles.has(nextRole as StaffRole)) throw new AdminError(422, "VALIDATION_FAILED");
  if (!reason) throw new AdminError(422, "REASON_REQUIRED");

  const outcome = await adminDatabase().transaction(async (tx) => idempotent(
    tx, { actorId: identity.id, action: "staff.role", key: keyValue }, { id, role: nextRole, reason },
    async () => {
      const revision = await lockRoleGuard(tx);
      await assertActorLive(tx, identity);
      const target = await lockAdminUser(tx, id);
      if (!target) throw new AdminError(404, "NOT_FOUND");
      if (target.role === nextRole) {
        return { staff: { id: target.id, username: target.username, role: nextRole as StaffRole, status: target.status }, changed: false };
      }
      if (target.role === "admin" && target.status === "active" && nextRole === "editor"
        && await activeAdminCount(tx, target.id) === 0) {
        throw new AdminError(409, "LAST_ADMIN");
      }
      await tx.update(adminUser).set({ role: nextRole, updatedAt: new Date() }).where(eq(adminUser.id, target.id));
      // Promotion and demotion both invalidate existing console sessions so a
      // stale role cannot keep acting under the old permissions.
      const sessions = await tx.delete(adminSession).where(eq(adminSession.userId, target.id))
        .returning({ id: adminSession.id });
      await recordAudit({
        actor: { type: identity.role, id: identity.id, name: identity.username },
        action: "staff.role",
        targetType: "admin_user",
        targetId: target.id,
        result: "success",
        reason,
        detail: {
          username: target.username, fromRole: target.role, toRole: nextRole,
          status: target.status, sessionsRevoked: sessions.length, guardRevision: revision,
        },
      }, tx);
      return { staff: { id: target.id, username: target.username, role: nextRole as StaffRole, status: target.status }, changed: true };
    },
  ));
  return { ...outcome.result, replayed: outcome.replay };
}

export async function setStaffStatus(id: string, raw: unknown, identity: AdminIdentity, key: string | null) {
  const keyValue = requireIdempotencyKey(key);
  if (typeof raw !== "object" || raw === null) throw new AdminError(422, "VALIDATION_FAILED");
  const value = raw as Record<string, unknown>;
  const action = String(value.status ?? "");
  const reason = String(value.reason ?? "").trim().slice(0, 500);
  if (action !== "active" && action !== "disabled") throw new AdminError(422, "VALIDATION_FAILED");
  if (action === "disabled" && !reason) throw new AdminError(422, "REASON_REQUIRED");

  const outcome = await adminDatabase().transaction(async (tx) => idempotent(
    tx, { actorId: identity.id, action: action === "disabled" ? "staff.disable" : "staff.enable", key: keyValue },
    { id, status: action, reason },
    async () => {
      const revision = await lockRoleGuard(tx);
      await assertActorLive(tx, identity);
      const target = await lockAdminUser(tx, id);
      if (!target) throw new AdminError(404, "NOT_FOUND");

      let nextStatus: StaffStatus;
      if (action === "disabled") {
        if (target.status === "disabled") {
          return { staff: { id: target.id, username: target.username, role: target.role as StaffRole, status: "disabled" as const }, changed: false };
        }
        if (target.status === "active" && target.role === "admin" && await activeAdminCount(tx, target.id) === 0) {
          throw new AdminError(409, "LAST_ADMIN");
        }
        nextStatus = "disabled";
      } else {
        if (target.status !== "disabled") {
          return { staff: { id: target.id, username: target.username, role: target.role as StaffRole, status: target.status as StaffStatus }, changed: false };
        }
        const [credential] = await tx.select({ id: adminAccount.id }).from(adminAccount)
          .where(and(eq(adminAccount.userId, target.id), eq(adminAccount.providerId, "credential"))).limit(1);
        nextStatus = credential ? "active" : "pending_setup";
      }

      await tx.update(adminUser).set({ status: nextStatus, updatedAt: new Date() }).where(eq(adminUser.id, target.id));
      const sessions = nextStatus === "disabled"
        ? await tx.delete(adminSession).where(eq(adminSession.userId, target.id)).returning({ id: adminSession.id })
        : [];
      if (nextStatus === "disabled") await revokeSetupTokens(tx, target.id);
      await recordAudit({
        actor: { type: identity.role, id: identity.id, name: identity.username },
        action: action === "disabled" ? "staff.disable" : "staff.enable",
        targetType: "admin_user",
        targetId: target.id,
        result: "success",
        reason: reason || null,
        detail: {
          username: target.username, fromStatus: target.status, toStatus: nextStatus,
          role: target.role, sessionsRevoked: sessions.length, guardRevision: revision,
        },
      }, tx);
      return { staff: { id: target.id, username: target.username, role: target.role as StaffRole, status: nextStatus }, changed: true };
    },
  ));
  return { ...outcome.result, replayed: outcome.replay };
}

export async function revokeStaffSessions(id: string, raw: unknown, identity: AdminIdentity, key: string | null) {
  const keyValue = requireIdempotencyKey(key);
  if (typeof raw !== "object" || raw === null) throw new AdminError(422, "VALIDATION_FAILED");
  const reason = String((raw as Record<string, unknown>).reason ?? "").trim().slice(0, 500);
  if (!reason) throw new AdminError(422, "REASON_REQUIRED");

  const outcome = await adminDatabase().transaction(async (tx) => idempotent(
    tx, { actorId: identity.id, action: "staff.sessions.revoke", key: keyValue }, { id, reason },
    async () => {
      const revision = await lockRoleGuard(tx);
      await assertActorLive(tx, identity);
      const target = await lockAdminUser(tx, id);
      if (!target) throw new AdminError(404, "NOT_FOUND");
      const sessions = await tx.delete(adminSession).where(eq(adminSession.userId, target.id))
        .returning({ id: adminSession.id });
      await recordAudit({
        actor: { type: identity.role, id: identity.id, name: identity.username },
        action: "staff.sessions.revoke",
        targetType: "admin_user",
        targetId: target.id,
        result: "success",
        reason,
        detail: {
          username: target.username, role: target.role, status: target.status,
          sessionsRevoked: sessions.length, guardRevision: revision,
        },
      }, tx);
      return {
        staff: { id: target.id, username: target.username, role: target.role as StaffRole, status: target.status as StaffStatus },
        sessionsRevoked: sessions.length,
        changed: sessions.length > 0,
      };
    },
  ));
  return { ...outcome.result, replayed: outcome.replay };
}

export async function changeOwnPassword(raw: unknown, identity: AdminIdentity) {
  if (typeof raw !== "object" || raw === null) throw new AdminError(422, "VALIDATION_FAILED");
  const value = raw as Record<string, unknown>;
  const currentPassword = String(value.currentPassword ?? "");
  const newPassword = String(value.newPassword ?? "");
  const source = String(value.source ?? "loopback");
  const sourceKind = String(value.sourceKind ?? "loopback");
  if (!validAdminPassword(newPassword)) throw new AdminError(422, "VALIDATION_FAILED");
  if (newPassword === currentPassword) throw new AdminError(422, "PASSWORD_UNCHANGED");

  const budget = await reauthenticate(identity, currentPassword, source);
  const nextHash = await hashPassword(newPassword);
  try {
    const result = await adminDatabase().transaction(async (tx) => {
      const revision = await lockRoleGuard(tx);
      await assertSelfLive(tx, identity);
      if (!await verifyActorPassword(tx, identity.id, currentPassword)) {
        throw new AdminError(403, "REAUTH_FAILED");
      }
      const updated = await tx.update(adminAccount).set({ password: nextHash, updatedAt: new Date() })
        .where(and(eq(adminAccount.userId, identity.id), eq(adminAccount.providerId, "credential")))
        .returning({ id: adminAccount.id });
      if (updated.length === 0) throw new AdminError(401, "AUTH_REQUIRED");
      const sessions = await tx.delete(adminSession).where(eq(adminSession.userId, identity.id))
        .returning({ id: adminSession.id });
      await recordAudit({
        actor: { type: identity.role, id: identity.id, name: identity.username },
        action: "staff.password.change",
        targetType: "admin_user",
        targetId: identity.id,
        result: "success",
        detail: { username: identity.username, sessionsRevoked: sessions.length, guardRevision: revision },
      }, tx);
      return { ok: true as const, sessionsRevoked: sessions.length };
    });
    await releaseLoginAttempt(budget).catch(() => undefined);
    return result;
  } catch (error) {
    if (error instanceof AdminError && error.code === "REAUTH_FAILED") {
      await auditReauthFailure(identity, sourceKind);
      throw error;
    }
    await releaseLoginAttempt(budget).catch(() => undefined);
    throw error;
  }
}

export type RescueInput = {
  username: string;
  password: string;
  role?: string;
  reason?: string;
  actorName?: string;
};

export type RescueResult =
  | { ok: true; id: string; username: string; role: StaffRole; promoted: boolean; fromStatus: string }
  | { ok: false; code: "INVALID_INPUT" | "NOT_FOUND" | "ADMIN_REQUIRED" };

/**
 * Local CLI rescue. It runs under the same single-row guard as console
 * mutations, restores the credential and active status in one transaction,
 * revokes sessions and setup credentials, and never echoes the password.
 * When no other enabled administrator exists it promotes the account so the
 * console has a way back in.
 */
export async function rescueStaffPassword(input: RescueInput): Promise<RescueResult> {
  const username = normalizeAdminUsername(input.username);
  if (!validAdminUsername(username) || !validAdminPassword(input.password)) {
    return { ok: false, code: "INVALID_INPUT" };
  }
  if (input.role !== undefined && input.role !== "admin" && input.role !== "editor") {
    return { ok: false, code: "INVALID_INPUT" };
  }
  const passwordHash = await hashPassword(input.password);
  return adminDatabase().transaction(async (tx) => {
    const revision = await lockRoleGuard(tx);
    const [target] = await tx.select().from(adminUser).where(eq(adminUser.username, username)).for("update");
    if (!target) return { ok: false, code: "NOT_FOUND" } as const;

    const others = await activeAdminCount(tx, target.id);
    let nextRole = (input.role ?? target.role) as StaffRole;
    let promoted = false;
    if (others === 0 && nextRole !== "admin") {
      nextRole = "admin";
      promoted = true;
    }

    const updated = await tx.update(adminAccount).set({ password: passwordHash, updatedAt: new Date() })
      .where(and(eq(adminAccount.userId, target.id), eq(adminAccount.providerId, "credential")))
      .returning({ id: adminAccount.id });
    if (updated.length === 0) {
      await tx.insert(adminAccount).values({
        accountId: target.id,
        providerId: "credential",
        userId: target.id,
        password: passwordHash,
      });
    }
    const sessions = await tx.delete(adminSession).where(eq(adminSession.userId, target.id))
      .returning({ id: adminSession.id });
    await revokeSetupTokens(tx, target.id);
    await tx.update(adminUser).set({ role: nextRole, status: "active", updatedAt: new Date() }).where(eq(adminUser.id, target.id));
    await recordAudit({
      actor: { type: "cli", name: input.actorName ?? "local-cli" },
      action: "staff.rescue",
      targetType: "admin_user",
      targetId: target.id,
      result: "success",
      reason: input.reason?.slice(0, 500) || "本机救援重置",
      detail: {
        username: target.username, fromRole: target.role, toRole: nextRole,
        fromStatus: target.status, toStatus: "active", sessionsRevoked: sessions.length,
        promoted, guardRevision: revision,
      },
    }, tx);
    return { ok: true, id: target.id, username: target.username, role: nextRole, promoted, fromStatus: target.status } as const;
  });
}
