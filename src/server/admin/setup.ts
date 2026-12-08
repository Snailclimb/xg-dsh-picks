import { createHmac, randomBytes } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { z } from "zod";
import { adminSecret, adminSetupTokenMs, validAdminPassword } from "./config";
import { adminDatabase } from "./db";
import { AdminError } from "./http";
import { recordAudit } from "./audit";
import { lockAdminUser, lockRoleGuard, type AdminTransaction } from "./guard";
import { adminAccount, adminPasswordSetup, adminSession, adminUser } from "./schema";

const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export const setupInput = z.strictObject({
  token: z.string().regex(tokenPattern),
  // The token is accepted only in the POST body; the route never reads it from
  // the URL, and this module never logs or audits it.
  password: z.string().min(12).max(128),
});

export function newSetupToken() {
  return randomBytes(32).toString("base64url");
}

/**
 * Keyed digest. A leaked database row cannot be replayed without the console
 * secret, and the plaintext token is never persisted.
 */
export function setupDigest(token: string) {
  const secret = adminSecret();
  if (!secret) throw new AdminError(503, "UNAVAILABLE");
  return createHmac("sha256", secret).update("dsh-admin-setup-v1\0").update(token).digest("hex");
}

export type SetupIssue = { token: string; id: string; expiresAt: Date; purpose: "initial" | "reset" };

/**
 * Must run inside the console transaction that already locked the role guard
 * and the target account. Any open token for the account is revoked in the
 * same statement window, so only the newest credential can be consumed.
 */
export async function issueSetupToken(tx: AdminTransaction, input: {
  userId: string;
  purpose: "initial" | "reset";
  createdBy: string;
  now?: Date;
}): Promise<SetupIssue> {
  const now = input.now ?? new Date();
  // Replacing an open credential keeps its original purpose. An account that
  // was reset stays a reset even after its old password hash is deleted; when
  // no token is open (for example after a disable revoked it) the most recent
  // setup row still carries that intent.
  const [open] = await tx.select({ purpose: adminPasswordSetup.purpose }).from(adminPasswordSetup).where(and(
    eq(adminPasswordSetup.userId, input.userId),
    isNull(adminPasswordSetup.consumedAt),
    isNull(adminPasswordSetup.revokedAt),
  )).limit(1);
  let purpose: "initial" | "reset" = input.purpose;
  if (open?.purpose === "initial" || open?.purpose === "reset") {
    purpose = open.purpose;
  } else if (!open) {
    const [latest] = await tx.select({ purpose: adminPasswordSetup.purpose }).from(adminPasswordSetup)
      .where(eq(adminPasswordSetup.userId, input.userId))
      .orderBy(desc(adminPasswordSetup.createdAt), desc(adminPasswordSetup.id)).limit(1);
    if (latest?.purpose === "reset") purpose = "reset";
  }

  await tx.update(adminPasswordSetup).set({ revokedAt: now }).where(and(
    eq(adminPasswordSetup.userId, input.userId),
    isNull(adminPasswordSetup.consumedAt),
    isNull(adminPasswordSetup.revokedAt),
  ));
  const token = newSetupToken();
  const expiresAt = new Date(now.getTime() + adminSetupTokenMs);
  const [row] = await tx.insert(adminPasswordSetup).values({
    userId: input.userId,
    purpose,
    digest: setupDigest(token),
    expiresAt,
    createdBy: input.createdBy,
  }).returning({ id: adminPasswordSetup.id });
  return { token, id: row.id, expiresAt, purpose };
}

export async function revokeSetupTokens(tx: AdminTransaction, userId: string, now = new Date()) {
  await tx.update(adminPasswordSetup).set({ revokedAt: now }).where(and(
    eq(adminPasswordSetup.userId, userId),
    isNull(adminPasswordSetup.consumedAt),
    isNull(adminPasswordSetup.revokedAt),
  ));
}

/**
 * Consumes a setup credential exactly once. Lock order is the same as every
 * console mutation: role guard -> account -> setup token. The owner is located
 * with an unlocked digest read first, so the later lock order can never be
 * token -> account (which deadlocked against disable/reset).
 */
export async function consumeSetupToken(raw: unknown) {
  const input = setupInput.parse(raw);
  if (!validAdminPassword(input.password)) throw new AdminError(422, "VALIDATION_FAILED");
  const digest = setupDigest(input.token);
  const [located] = await adminDatabase().select({ userId: adminPasswordSetup.userId })
    .from(adminPasswordSetup).where(eq(adminPasswordSetup.digest, digest)).limit(1);
  if (!located) throw new AdminError(401, "SETUP_TOKEN_INVALID");
  const passwordHash = await hashPassword(input.password);

  return adminDatabase().transaction(async (tx) => {
    const now = new Date();
    await lockRoleGuard(tx, false);
    const account = await lockAdminUser(tx, located.userId);
    if (!account) throw new AdminError(401, "SETUP_TOKEN_INVALID");

    const [row] = await tx.select().from(adminPasswordSetup)
      .where(eq(adminPasswordSetup.digest, digest)).for("update");
    if (!row || row.userId !== account.id || row.consumedAt || row.revokedAt || row.expiresAt.getTime() <= now.getTime()) {
      throw new AdminError(401, "SETUP_TOKEN_INVALID");
    }
    // A suspended console account cannot be revived by a stale credential.
    if (account.status === "disabled") throw new AdminError(409, "ACCOUNT_UNAVAILABLE");
    if (account.status !== "pending_setup") throw new AdminError(401, "SETUP_TOKEN_INVALID");

    const updated = await tx.update(adminAccount)
      .set({ password: passwordHash, updatedAt: now })
      .where(and(eq(adminAccount.userId, account.id), eq(adminAccount.providerId, "credential")))
      .returning({ id: adminAccount.id });
    if (updated.length === 0) {
      await tx.insert(adminAccount).values({
        accountId: account.id,
        providerId: "credential",
        userId: account.id,
        password: passwordHash,
      });
    }

    await tx.delete(adminSession).where(eq(adminSession.userId, account.id));
    await tx.update(adminUser).set({ status: "active", updatedAt: now }).where(eq(adminUser.id, account.id));
    await tx.update(adminPasswordSetup).set({ consumedAt: now }).where(eq(adminPasswordSetup.id, row.id));

    await recordAudit({
      actor: { type: account.role === "admin" ? "admin" : "editor", id: account.id, name: account.username },
      action: "staff.password.setup",
      targetType: "admin_user",
      targetId: account.id,
      result: "success",
      detail: { username: account.username, purpose: row.purpose, setupId: row.id },
    }, tx);

    return { ok: true as const, userId: account.id, username: account.username };
  });
}
