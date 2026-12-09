import { eq, sql } from "drizzle-orm";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth/minimal";
import { APIError } from "better-auth/api";
import { sessionLifetime } from "../../lib/session-lifetime";
import { renewSessionIfDue } from "../session-renewal";
import { isSuspendedAccountError } from "./account-status";
import { authConfigured, communityOrigin, githubCredentials } from "./config";
import { database } from "./db";
import { githubName } from "./github-profile";
import * as schema from "./auth-schema";
import { wechatAuthPlugin } from "./wechat-auth-plugin";

export const nicknameReviewStatus = sql<"pending" | "rejected" | null>`case
  when ${schema.user.nicknameRequestId} is not null then 'pending'
  when ${schema.user.requestedNickname} is not null then 'rejected'
  end`;

function createAuth() {
  const github = githubCredentials();
  return betterAuth({
    appName: "DeepSeek Harness 插件推荐",
    baseURL: communityOrigin()!,
    secret: process.env.BETTER_AUTH_SECRET!.trim(),
    database: drizzleAdapter(database(), { provider: "pg", schema, transaction: true }),
    plugins: [wechatAuthPlugin],
    socialProviders: github ? { github: { ...github, overrideUserInfoOnSignIn: true } } : {},
    account: { accountLinking: { enabled: false }, encryptOAuthTokens: true },
    rateLimit: { enabled: true, storage: "database" },
    session: { ...sessionLifetime, cookieCache: { enabled: false } },
    /**
     * Better Auth's adapter only returns schema-declared fields. Without these
     * declarations `findUserById` would hide `status` from the session hook,
     * which would then rely on the database trigger instead of mapping the
     * suspension to the controlled ACCOUNT_SUSPENDED error.
     */
    user: {
      additionalFields: {
        approvedNickname: { type: "string", required: false, input: false },
        profileAvatar: { type: "string", required: false, input: false },
        publicId: { type: "string", required: false, input: false },
        profilePublic: { type: "boolean", required: false, input: false },
        profileShowFavorites: { type: "boolean", required: false, input: false },
        status: { type: "string", required: false, input: false },
        suspendedAt: { type: "date", required: false, input: false },
      },
    },
    /**
     * Ordinary GitHub OAuth goes through Better Auth's session insert. Refuse
     * suspended accounts here so the callback can be redirected to a controlled
     * site error; the database trigger installed by the stage 3 migration is
     * the authoritative guard when a suspension commits concurrently.
     */
    databaseHooks: {
      user: {
        update: {
          before: async (changes, ctx) => {
            // Keep the identity email of a linked account when refreshing its GitHub name and avatar.
            if (ctx?.path === "/callback/:id" && ctx.params?.id === "github" && "name" in changes) {
              return { data: { ...changes, email: undefined, emailVerified: undefined } };
            }
          },
        },
      },
      session: {
        create: {
          before: async (session, context) => {
            const userId = typeof session.userId === "string" ? session.userId : "";
            if (!userId) return;
            let status: string | undefined;
            if (context) {
              const found = await context.context.internalAdapter.findUserById(userId) as
                (Record<string, unknown> & { status?: string }) | null;
              status = found?.status;
            } else {
              const [row] = await database().select({ status: schema.user.status }).from(schema.user)
                .where(eq(schema.user.id, userId)).limit(1);
              status = row?.status;
            }
            if (status !== undefined && status !== "active") {
              throw new APIError(403, { code: "ACCOUNT_SUSPENDED", message: "该账号已停用" });
            }
          },
        },
      },
    },
    advanced: { database: { generateId: "uuid" } },
    onAPIError: { errorURL: communityOrigin()! + "/auth/error" },
    logger: { disabled: true },
  });
}

let instance: ReturnType<typeof createAuth> | undefined;
let sessionGuardInstalled = false;

export function communityAuth() {
  if (!authConfigured()) return undefined;
  return instance ??= createAuth();
}

/**
 * Better Auth's router swallows non-API errors by default, which would turn a
 * session insert that races a suspension into an opaque 500 and log the failing
 * statement. Wrap the internal session creator so the trigger's exact
 * SQLSTATE/message becomes the controlled APIError before the router sees it.
 */
export async function ensureCommunitySessionGuard() {
  const auth = communityAuth();
  if (!auth || sessionGuardInstalled) return auth;
  const context = await auth.$context;
  const adapter = context.internalAdapter;
  const original = adapter.createSession.bind(adapter);
  adapter.createSession = (async (...args: Parameters<typeof adapter.createSession>) => {
    try {
      return await original(...args);
    } catch (error) {
      if (isSuspendedAccountError(error)) {
        throw new APIError(403, { code: "ACCOUNT_SUSPENDED", message: "该账号已停用" });
      }
      throw error;
    }
  }) as typeof adapter.createSession;
  sessionGuardInstalled = true;
  return auth;
}

/**
 * Every protected site operation funnels through here. The account row is
 * re-read on each request: a suspended account is treated exactly like no
 * session at all, which covers favorites, ratings, comments, feedback, account
 * pages and both linking flows without relying on a cached cookie.
 */
export async function readSession(request: Request, responseHeaders?: Headers) {
  const auth = await ensureCommunitySessionGuard();
  if (!auth) return null;
  const current = await auth.api.getSession({
    headers: request.headers,
    query: { disableCookieCache: true, disableRefresh: true },
  });
  if (!current) return null;
  const [row] = await database().select({ status: schema.user.status, githubName: githubName(schema.user), nicknameReviewStatus }).from(schema.user)
    .where(eq(schema.user.id, current.user.id)).limit(1);
  if (!row || row.status !== "active") return null;
  const expiresAt = await renewSessionIfDue(current.session.expiresAt, responseHeaders,
    () => auth.api.getSession({ headers: request.headers, returnHeaders: true }));
  if (!expiresAt) return null;
  current.session.expiresAt = expiresAt;
  return { ...current, user: { ...current.user, githubName: row.githubName }, nicknameReviewStatus: row.nicknameReviewStatus };
}

export async function sessionUser(request: Request) {
  return (await readSession(request))?.user ?? null;
}
