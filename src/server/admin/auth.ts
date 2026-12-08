import { and, eq } from "drizzle-orm";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth/minimal";
import { username } from "better-auth/plugins";
import { sessionLifetime } from "../../lib/session-lifetime";
import { renewSessionIfDue } from "../session-renewal";
import {
  adminConfigured,
  adminCookiePrefix,
  adminOrigin,
  adminSecret,
  adminSecureCookies,
  normalizeAdminUsername,
  validAdminUsername,
} from "./config";
import { adminDatabase } from "./db";
import { adminAccount, adminAuthSchema, adminSession, adminUser } from "./schema";

function createAdminAuth() {
  const origin = adminOrigin()!;
  const secureCookies = adminSecureCookies();
  const cookieAttributes = {
    path: "/admin",
    httpOnly: true,
    sameSite: "strict" as const,
    secure: secureCookies,
  };
  return betterAuth({
    appName: "DeepSeek Harness 插件推荐 管理后台",
    baseURL: origin,
    basePath: "/admin/api/auth",
    secret: adminSecret()!,
    trustedOrigins: [origin],
    database: drizzleAdapter(adminDatabase(), { provider: "pg", schema: adminAuthSchema, transaction: true }),
    plugins: [
      username({
        minUsernameLength: 3,
        maxUsernameLength: 32,
        displayUsername: false,
        usernameNormalization: normalizeAdminUsername,
        usernameValidator: validAdminUsername,
      }),
    ],
    // Self-service email sign-up, email sign-in and email verification stay off.
    // The username endpoint is wrapped below and is the only public auth entry.
    emailAndPassword: { enabled: false },
    session: {
      ...sessionLifetime,
      cookieCache: { enabled: false },
      additionalFields: {
        lastSeenAt: { type: "date", required: false, input: false },
      },
    },
    user: {
      additionalFields: {
        role: { type: "string", required: false, defaultValue: "editor", input: false },
        status: { type: "string", required: false, defaultValue: "active", input: false },
        lastLoginAt: { type: "date", required: false, input: false },
      },
    },
    account: { accountLinking: { enabled: false } },
    rateLimit: { enabled: false },
    advanced: {
      database: { generateId: "uuid" },
      cookiePrefix: adminCookiePrefix,
      useSecureCookies: secureCookies,
      defaultCookieAttributes: cookieAttributes,
      cookies: {
        session_token: { attributes: cookieAttributes },
        session_data: { attributes: cookieAttributes },
        account_data: { attributes: cookieAttributes },
        dont_remember: { attributes: cookieAttributes },
      },
      ipAddress: { disableIpTracking: true },
    },
    logger: { disabled: true },
    onAPIError: { errorURL: origin + "/admin/login" },
  });
}

let instance: ReturnType<typeof createAdminAuth> | undefined;

export function adminAuth() {
  if (!adminConfigured()) return undefined;
  return instance ??= createAdminAuth();
}

export function resetAdminAuthForTests() {
  instance = undefined;
}

export type AdminIdentity = {
  id: string;
  username: string;
  name: string;
  role: "admin" | "editor";
  sessionId: string;
  sessionCreatedAt: Date;
  sessionExpiresAt: Date;
  absoluteExpiresAt: Date;
  idleExpiresAt: Date;
};

function roleOf(value: string): "admin" | "editor" {
  return value === "admin" ? "admin" : "editor";
}

/** Page renders only validate. The session endpoint can also return a renewed cookie. */
export async function readAdminSession(request: Request, responseHeaders?: Headers): Promise<AdminIdentity | null> {
  const auth = adminAuth();
  if (!auth) return null;
  const current = await auth.api.getSession({
    headers: request.headers,
    query: { disableCookieCache: true, disableRefresh: true },
  });
  if (!current) return null;

  const db = adminDatabase();
  const rows = await db
    .select({
      sessionId: adminSession.id,
      createdAt: adminSession.createdAt,
      expiresAt: adminSession.expiresAt,
      lastSeenAt: adminSession.lastSeenAt,
      userId: adminUser.id,
      username: adminUser.username,
      name: adminUser.name,
      role: adminUser.role,
      status: adminUser.status,
    })
    .from(adminSession)
    .innerJoin(adminUser, eq(adminSession.userId, adminUser.id))
    .where(eq(adminSession.id, current.session.id))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  const now = Date.now();
  // An eight-hour session issued before the change must still pass its original idle check.
  const legacy = row.expiresAt.getTime() - row.createdAt.getTime() <= 8 * 60 * 60 * 1000;
  const legacyIdleExpired = legacy && row.lastSeenAt.getTime() + 30 * 60 * 1000 <= now;
  if (row.status !== "active" || row.expiresAt.getTime() <= now || legacyIdleExpired) {
    await db.delete(adminSession).where(and(eq(adminSession.id, row.sessionId), eq(adminSession.expiresAt, row.expiresAt)));
    return null;
  }

  const expiresAt = await renewSessionIfDue(row.expiresAt, responseHeaders,
    () => auth.api.getSession({ headers: request.headers, returnHeaders: true }));
  if (!expiresAt) return null;

  return {
    id: row.userId,
    username: row.username,
    name: row.name,
    role: roleOf(row.role),
    sessionId: row.sessionId,
    sessionCreatedAt: row.createdAt,
    sessionExpiresAt: expiresAt,
    absoluteExpiresAt: expiresAt,
    idleExpiresAt: expiresAt,
  };
}

export async function deleteAdminSessionByToken(token: string) {
  if (!token) return;
  await adminDatabase().delete(adminSession).where(eq(adminSession.token, token));
}

export async function findAdminByUsername(username: string) {
  const rows = await adminDatabase().select().from(adminUser)
    .where(eq(adminUser.username, normalizeAdminUsername(username))).limit(1);
  return rows[0] ?? null;
}

/** The credential hash observed before sign-in, used for the final race check. */
export async function adminCredentialHash(userId: string) {
  const [row] = await adminDatabase().select({ password: adminAccount.password }).from(adminAccount)
    .where(and(eq(adminAccount.userId, userId), eq(adminAccount.providerId, "credential"))).limit(1);
  return row?.password ?? null;
}
