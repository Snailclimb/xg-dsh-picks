import { and, count, desc, eq, or, sql } from "drizzle-orm";
import type { AdminIdentity } from "./auth";
import { adminDatabase } from "./db";
import { AdminError } from "./http";
import { recordAudit } from "./audit";
import { assertActorLive, lockRoleGuard } from "./guard";
import { idempotent, requireIdempotencyKey } from "./idempotency";
import { account, comments, favorites, ratings, session, user, wechatIdentity } from "../community/schema";

export type SiteLoginMethods = { github: boolean; wechat: boolean };
export type SiteUserStatus = "active" | "suspended";

export type SiteUserSummary = {
  id: string;
  name: string;
  status: SiteUserStatus;
  createdAt: Date;
  suspendedAt: Date | null;
  loginMethods: SiteLoginMethods;
};

/**
 * `user.created_at` is a PostgreSQL timestamp with microsecond precision while
 * JavaScript Date keeps milliseconds. The cursor therefore stores the exact
 * database text and compares it as a timestamp, so two accounts created in the
 * same millisecond cannot be skipped.
 */
export type SiteUserCursor = { time: string; id: string };

const pageSizeDefault = 25;
const cursorTimePattern = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}$/;
// Correlated subqueries must qualify the outer row explicitly: Drizzle renders
// bare column names inside a select expression, and inner tables such as
// community_comment also have `id`.
const outerUserId = sql.raw('"user"."id"');

const githubSql = sql<boolean>`exists (
  select 1 from ${account} where ${account.userId} = ${outerUserId} and ${account.providerId} = 'github'
)`;
const wechatSql = sql<boolean>`exists (
  select 1 from ${wechatIdentity} where ${wechatIdentity.userId} = ${outerUserId}
)`;
const siteUserName = sql<string>`coalesce(${user.approvedNickname}, ${user.profileName}, ${user.name})`;
const siteUserFields = {
  id: user.id,
  name: siteUserName,
  status: user.status,
  createdAt: user.createdAt,
  suspendedAt: user.suspendedAt,
  hasGithub: githubSql,
  hasWechat: wechatSql,
};

export function encodeSiteUserCursor(cursor: SiteUserCursor) {
  return Buffer.from(JSON.stringify([cursor.time, cursor.id])).toString("base64url");
}

export function decodeSiteUserCursor(value: string | null | undefined): SiteUserCursor | null {
  if (!value || value.length > 200) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== "string" || typeof parsed[1] !== "string") return null;
    if (!cursorTimePattern.test(parsed[0]) || !/^[0-9a-f-]{36}$/i.test(parsed[1])) return null;
    return { time: parsed[0], id: parsed[1] };
  } catch {
    return null;
  }
}

function summary(row: Pick<typeof user.$inferSelect, "id" | "name" | "status" | "createdAt" | "suspendedAt"> & {
  hasGithub: boolean;
  hasWechat: boolean;
}): SiteUserSummary {
  return {
    id: row.id,
    name: row.name,
    status: row.status as SiteUserStatus,
    createdAt: row.createdAt,
    suspendedAt: row.suspendedAt,
    loginMethods: { github: Boolean(row.hasGithub), wechat: Boolean(row.hasWechat) },
  };
}

/**
 * The console deliberately reads only the display name, internal ID, status
 * and coarse login methods. Email addresses, OAuth subject IDs and session
 * material never enter this projection.
 */
export async function listSiteUsers(input: {
  q?: string;
  status?: string | null;
  method?: string | null;
  cursor?: SiteUserCursor | null;
  limit?: number;
}) {
  const limit = Math.min(Math.max(input.limit ?? pageSizeDefault, 1), 100);
  const conditions = [];
  const q = input.q?.trim().toLowerCase().slice(0, 80) ?? "";
  if (q) {
    conditions.push(or(
      sql`position(${q} in lower(${user.approvedNickname})) > 0`,
      sql`position(${q} in lower(${user.profileName})) > 0`,
      sql`position(${q} in lower(${user.name})) > 0`,
      sql`${user.id}::text like ${q + "%"}`,
    )!);
  }
  if (input.status === "active" || input.status === "suspended") conditions.push(eq(user.status, input.status));
  if (input.method === "github") conditions.push(githubSql);
  else if (input.method === "wechat") conditions.push(wechatSql);
  else if (input.method === "none") conditions.push(sql`not (${githubSql} or ${wechatSql})`);
  const filters = and(...conditions);
  const after = input.cursor ? or(
    sql`${user.createdAt} < ${input.cursor.time}::timestamp`,
    sql`(${user.createdAt} = ${input.cursor.time}::timestamp and ${user.id} < ${input.cursor.id})`,
  ) : undefined;
  return adminDatabase().transaction(async tx => {
    const rows = await tx.select({
      ...siteUserFields,
      cursorKey: sql<string>`to_char(${user.createdAt}, 'YYYY-MM-DD HH24:MI:SS.US')`,
    }).from(user).where(and(filters, after)).orderBy(desc(user.createdAt), desc(user.id)).limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const [total] = await tx.select({ value: count() }).from(user).where(filters);
    return {
      items: page.map(row => ({ ...summary(row), createdAt: row.createdAt.toISOString(), suspendedAt: row.suspendedAt?.toISOString() ?? null })),
      total: Number(total?.value ?? 0),
      nextCursor: rows.length > limit && last
        ? encodeSiteUserCursor({ time: last.cursorKey, id: last.id })
        : null,
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function siteUserDetail(id: string) {
  const [row] = await adminDatabase().select({
    ...siteUserFields,
    favoriteCount: sql<number>`(select count(*)::int from ${favorites} where ${favorites.userId} = ${outerUserId})`,
    ratingCount: sql<number>`(select count(*)::int from ${ratings} where ${ratings.userId} = ${outerUserId})`,
    commentCount: sql<number>`(select count(*)::int from ${comments} where ${comments.userId} = ${outerUserId} and ${comments.status} <> 'deleted')`,
  }).from(user).where(eq(user.id, id)).limit(1);
  if (!row) return null;
  return {
    ...summary(row),
    counts: {
      favorites: Number(row.favoriteCount ?? 0),
      ratings: Number(row.ratingCount ?? 0),
      comments: Number(row.commentCount ?? 0),
    },
  };
}

export type SiteUserAction = "suspend" | "resume" | "revoke-sessions";

/** Suspends, resumes or revokes every site session for one account. */
export async function actOnSiteUser(id: string, raw: unknown, identity: AdminIdentity, key: string | null) {
  if (typeof raw !== "object" || raw === null) throw new AdminError(422, "VALIDATION_FAILED");
  const value = raw as Record<string, unknown>;
  const action = String(value.action ?? "");
  const reason = String(value.reason ?? "").trim().slice(0, 500);
  if (action !== "suspend" && action !== "resume" && action !== "revoke-sessions") {
    throw new AdminError(422, "VALIDATION_FAILED");
  }
  if (!reason) throw new AdminError(422, "REASON_REQUIRED");
  const idempotencyKey = requireIdempotencyKey(key);

  const outcome = await adminDatabase().transaction(async (tx) => idempotent(
    tx, { actorId: identity.id, action: `site_user.${action}`, key: idempotencyKey },
    { id, action, reason },
    async () => {
      // Same lock order as every console mutation, with the admin account
      // before the public user. A session that was read before a concurrent
      // demotion cannot finish the action as an administrator.
      await lockRoleGuard(tx, false);
      await assertActorLive(tx, identity);
      const [target] = await tx.select().from(user).where(eq(user.id, id)).for("update");
      if (!target) throw new AdminError(404, "NOT_FOUND");
      const now = new Date();

      if (action === "revoke-sessions") {
        const sessions = await tx.delete(session).where(eq(session.userId, target.id))
          .returning({ id: session.id });
        await recordAudit({
          actor: { type: identity.role, id: identity.id, name: identity.username },
          action: "site_user.sessions.revoke",
          targetType: "site_user",
          targetId: target.id,
          result: "success",
          reason,
          detail: {
            name: target.name, status: target.status, sessionsRevoked: sessions.length,
            version: target.updatedAt.toISOString(),
          },
        }, tx);
        return { user: { id: target.id, name: target.name, status: target.status as SiteUserStatus }, changed: sessions.length > 0, sessionsRevoked: sessions.length };
      }

      const nextStatus: SiteUserStatus = action === "suspend" ? "suspended" : "active";
      if (target.status === nextStatus) {
        return { user: { id: target.id, name: target.name, status: nextStatus }, changed: false, sessionsRevoked: 0 };
      }

      await tx.update(user).set({
        status: nextStatus,
        suspendedAt: action === "suspend" ? now : null,
        updatedAt: now,
      }).where(eq(user.id, target.id));
      const sessions = action === "suspend"
        ? await tx.delete(session).where(eq(session.userId, target.id))
          .returning({ id: session.id })
        : [];
      await recordAudit({
        actor: { type: identity.role, id: identity.id, name: identity.username },
        action: action === "suspend" ? "site_user.suspend" : "site_user.resume",
        targetType: "site_user",
        targetId: target.id,
        result: "success",
        reason,
        detail: {
          name: target.name,
          fromStatus: target.status,
          toStatus: nextStatus,
          sessionsRevoked: sessions.length,
          fromVersion: target.updatedAt.toISOString(),
          toVersion: now.toISOString(),
        },
      }, tx);
      return { user: { id: target.id, name: target.name, status: nextStatus }, changed: true, sessionsRevoked: sessions.length };
    },
  ));
  return { ...outcome.result, replayed: outcome.replay };
}
