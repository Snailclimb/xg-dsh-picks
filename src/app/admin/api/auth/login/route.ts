import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { recordAudit } from "@/server/admin/audit";
import {
  adminOrigin,
  adminRequestSource,
  adminTrustedSourceHeader,
  normalizeAdminUsername,
  validAdminUsername,
} from "@/server/admin/config";
import {
  adminAuth,
  adminCredentialHash,
  deleteAdminSessionByToken,
  findAdminByUsername,
} from "@/server/admin/auth";
import { adminDatabase } from "@/server/admin/db";
import { lockAdminUser, lockRoleGuard } from "@/server/admin/guard";
import {
  AdminError,
  adminJsonBody,
  adminResponse,
  adminRoute,
  checkAdminRequest,
} from "@/server/admin/http";
import { consumeLoginAttempt, releaseLoginAttempt } from "@/server/admin/rate-limit";
import { adminAccount, adminSession, adminUser, type AdminUserRow } from "@/server/admin/schema";

const loginInput = z.strictObject({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(128),
});

export const POST = adminRoute(async (request: Request) => {
  checkAdminRequest(request, true);
  const body = loginInput.parse(await adminJsonBody(request));
  const username = normalizeAdminUsername(body.username);
  const source = adminRequestSource(request);
  const sourceKind = adminTrustedSourceHeader() ? "trusted-header" : "loopback";

  const reservation = await consumeLoginAttempt(username, source);
  if (reservation.retryAfter) {
    await recordAudit({
      actor: { type: "system", name: "login" },
      action: "auth.login.failure",
      targetType: "admin_user",
      targetId: null,
      result: "failure",
      reason: "RATE_LIMITED",
      detail: { username, source: sourceKind },
    }).catch(() => undefined);
    throw new AdminError(429, "RATE_LIMITED", reservation.retryAfter);
  }

  if (!validAdminUsername(username)) {
    await recordAudit({
      actor: { type: "system", name: "login" },
      action: "auth.login.failure",
      targetType: "admin_user",
      targetId: null,
      result: "failure",
      reason: "INVALID_CREDENTIALS",
      detail: { username, source: sourceKind },
    }).catch(() => undefined);
    throw new AdminError(401, "INVALID_CREDENTIALS");
  }
  const auth = adminAuth();
  if (!auth) throw new AdminError(503, "UNAVAILABLE");

  // Record the credential version Better Auth is about to verify. The final
  // locked boundary refuses a session if a reset, rescue or password change
  // replaced that hash while sign-in was in flight.
  const known = await findAdminByUsername(username).catch(() => null);
  const hashBefore = known ? await adminCredentialHash(known.id).catch(() => null) : null;

  const headers = new Headers(request.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json");
  const signIn = await auth.handler(new Request(new URL("/admin/api/auth/sign-in/username", adminOrigin()!), {
    method: "POST",
    headers,
    body: JSON.stringify({ username, password: body.password, rememberMe: true }),
  }));

  if (!signIn.ok) {
    await recordAudit({
      actor: { type: "system", name: "login" },
      action: "auth.login.failure",
      targetType: "admin_user",
      targetId: null,
      result: "failure",
      reason: signIn.status >= 500 ? "AUTH_UNAVAILABLE" : "INVALID_CREDENTIALS",
      detail: { username, source: sourceKind },
    }).catch(() => undefined);
    if (signIn.status >= 500) throw new AdminError(503, "UNAVAILABLE");
    throw new AdminError(401, "INVALID_CREDENTIALS");
  }

  const payload = await signIn.json().catch(() => null) as { token?: unknown; user?: { id?: unknown } } | null;
  const token = typeof payload?.token === "string" ? payload.token : null;
  const userId = typeof payload?.user?.id === "string" ? payload.user.id : null;
  if (!token || !userId) throw new AdminError(503, "UNAVAILABLE");

  let outcome: { ok: true; user: AdminUserRow } | { ok: false; reason: string };
  try {
    outcome = await adminDatabase().transaction(async (tx) => {
      // Same guard order as every account mutation: guard -> account, then the
      // session row. This is the final lock boundary for a sign-in.
      await lockRoleGuard(tx, false);
      const actor = await lockAdminUser(tx, userId);
      const [live] = await tx.select({ id: adminSession.id }).from(adminSession)
        .where(and(eq(adminSession.token, token), eq(adminSession.userId, userId))).limit(1);
      const [credential] = await tx.select({ password: adminAccount.password }).from(adminAccount)
        .where(and(eq(adminAccount.userId, userId), eq(adminAccount.providerId, "credential"))).limit(1);

      let reason: string | null = null;
      if (!actor || actor.status !== "active") reason = "ACCOUNT_UNAVAILABLE";
      else if (!live) reason = "SESSION_REPLACED";
      else if (!hashBefore || !credential?.password || credential.password !== hashBefore) reason = "CREDENTIAL_CHANGED";
      if (reason) {
        await tx.delete(adminSession).where(eq(adminSession.token, token));
        return { ok: false as const, reason };
      }

      await tx.update(adminUser).set({ lastLoginAt: new Date() }).where(eq(adminUser.id, actor.id));
      await recordAudit({
        actor: { type: actor.role === "admin" ? "admin" : "editor", id: actor.id, name: actor.username },
        action: "auth.login.success",
        targetType: "admin_user",
        targetId: actor.id,
        result: "success",
        detail: { username: actor.username, source: sourceKind },
      }, tx);
      return { ok: true as const, user: actor };
    });
  } catch {
    await deleteAdminSessionByToken(token).catch(() => undefined);
    throw new AdminError(503, "UNAVAILABLE");
  }

  if (!outcome.ok) {
    await recordAudit({
      actor: { type: "system", name: "login" },
      action: "auth.login.failure",
      targetType: "admin_user",
      targetId: userId,
      result: "failure",
      reason: outcome.reason,
      detail: { username, source: sourceKind },
    }).catch(() => undefined);
    throw new AdminError(401, "INVALID_CREDENTIALS");
  }

  await releaseLoginAttempt(reservation.keys).catch(() => undefined);
  const result = adminResponse({
    ok: true,
    user: {
      id: outcome.user.id,
      username: outcome.user.username,
      name: outcome.user.name,
      role: outcome.user.role,
    },
  });
  for (const cookie of signIn.headers.getSetCookie()) result.headers.append("Set-Cookie", cookie);
  return result;
});

export const dynamic = "force-dynamic";
