import { randomUUID } from "node:crypto";
import { count, eq } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { normalizeAdminUsername, validAdminPassword, validAdminUsername } from "./config";
import { adminDatabase } from "./db";
import { recordAudit } from "./audit";
import { lockRoleGuard, type AdminTransaction } from "./guard";
import { adminAccount, adminUser } from "./schema";

export type StaffRole = "admin" | "editor";

export type StaffInput = {
  username: string;
  displayName: string;
  password: string;
  role: StaffRole;
  actorName?: string;
};

export type StaffResult =
  | { ok: true; id: string; username: string; role: StaffRole }
  | { ok: false; code: "ALREADY_INITIALIZED" | "ADMIN_REQUIRED" | "USERNAME_TAKEN" | "INVALID_INPUT" };

function validate(input: StaffInput) {
  const username = normalizeAdminUsername(input.username);
  const name = input.displayName.trim();
  if (!validAdminUsername(username) || name.length < 1 || name.length > 80) return null;
  if (!validAdminPassword(input.password)) return null;
  return { username, name };
}

async function userCount(tx: AdminTransaction) {
  const rows = await tx.select({ value: count() }).from(adminUser);
  return Number(rows[0]?.value ?? 0);
}

async function insertStaff(
  tx: AdminTransaction,
  input: StaffInput,
  username: string,
  name: string,
  passwordHash: string,
) {
  const id = randomUUID();
  await tx.insert(adminUser).values({
    id,
    name,
    email: `${id}@admin.invalid`,
    emailVerified: false,
    username,
    role: input.role,
    status: "active",
  });
  await tx.insert(adminAccount).values({
    accountId: id,
    providerId: "credential",
    userId: id,
    password: passwordHash,
  });
  return id;
}

/** First administrator only. A second run is a no-op, never a duplicate. */
export async function initializeFirstAdmin(input: StaffInput): Promise<StaffResult> {
  const parsed = validate(input);
  if (!parsed) return { ok: false, code: "INVALID_INPUT" };
  const passwordHash = await hashPassword(input.password);
  return adminDatabase().transaction(async (tx) => {
    await lockRoleGuard(tx);
    if (await userCount(tx) > 0) return { ok: false, code: "ALREADY_INITIALIZED" } as const;
    const id = await insertStaff(tx, { ...input, role: "admin" }, parsed.username, parsed.name, passwordHash);
    await recordAudit({
      actor: { type: "cli", name: input.actorName ?? "local-cli" },
      action: "admin.init",
      targetType: "admin_user",
      targetId: id,
      result: "success",
      detail: { username: parsed.username, role: "admin" },
    }, tx);
    return { ok: true, id, username: parsed.username, role: "admin" } as const;
  });
}

/**
 * Local CLI-only staff creation for fixtures and recovery. The admin console
 * deliberately has no user-management endpoints until stage 3.
 */
export async function createStaff(input: StaffInput): Promise<StaffResult> {
  const parsed = validate(input);
  if (!parsed) return { ok: false, code: "INVALID_INPUT" };
  const passwordHash = await hashPassword(input.password);
  return adminDatabase().transaction(async (tx) => {
    await lockRoleGuard(tx);
    const admins = await tx.select({ value: count() }).from(adminUser).where(eq(adminUser.role, "admin"));
    if (Number(admins[0]?.value ?? 0) === 0) return { ok: false, code: "ADMIN_REQUIRED" } as const;
    const existing = await tx.select({ id: adminUser.id }).from(adminUser)
      .where(eq(adminUser.username, parsed.username)).limit(1);
    if (existing[0]) return { ok: false, code: "USERNAME_TAKEN" } as const;
    const id = await insertStaff(tx, input, parsed.username, parsed.name, passwordHash);
    await recordAudit({
      actor: { type: "cli", name: input.actorName ?? "local-cli" },
      action: "staff.create",
      targetType: "admin_user",
      targetId: id,
      result: "success",
      detail: { username: parsed.username, role: input.role },
    }, tx);
    return { ok: true, id, username: parsed.username, role: input.role } as const;
  });
}
