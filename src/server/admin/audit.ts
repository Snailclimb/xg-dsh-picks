import { desc, eq, lt, or, sql, type SQL } from "drizzle-orm";
import { auditDisplayDetail } from "./audit-display";
import { adminDatabase } from "./db";
import { adminAuditLog } from "./schema";

type AdminDatabase = ReturnType<typeof adminDatabase>;
type AuditWriter = { insert: AdminDatabase["insert"] };

export type AuditActor = {
  type: "admin" | "editor" | "cli" | "system";
  id?: string | null;
  name?: string | null;
};

export type AuditEvent = {
  actor: AuditActor;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  result: "success" | "failure";
  reason?: string | null;
  detail?: Record<string, unknown>;
};

const sensitive = /password|passwd|token|secret|hash|credential/i;

/** Audit details are deliberately shallow and redacted before they reach SQL. */
export function sanitizeAuditDetail(input: Record<string, unknown> | undefined) {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input ?? {})) {
    if (sensitive.test(key)) continue;
    if (value === null || value === undefined) continue;
    if (typeof value === "string") output[key] = value.slice(0, 500);
    else if (typeof value === "number" || typeof value === "boolean") output[key] = value;
    else if (Array.isArray(value)) output[key] = value.slice(0, 20).filter((item) =>
      typeof item === "string" || typeof item === "number" || typeof item === "boolean");
    else output[key] = "[omitted]";
  }
  return output;
}

export async function recordAudit(event: AuditEvent, writer: AuditWriter = adminDatabase()) {
  await writer.insert(adminAuditLog).values({
    actorType: event.actor.type,
    actorId: event.actor.id ?? null,
    actorName: event.actor.name ?? null,
    action: event.action,
    targetType: event.targetType ?? null,
    targetId: event.targetId ?? null,
    result: event.result,
    reason: event.reason?.slice(0, 500) ?? null,
    detail: sanitizeAuditDetail(event.detail),
  });
}

export type AuditItem = {
  id: string;
  occurredAt: Date;
  actorType: string;
  actorId: string | null;
  actorName: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  result: string;
  reason: string | null;
  detail: Record<string, unknown>;
};

export type AuditCursor = { occurredAt: Date; id: string };

export function encodeAuditCursor(cursor: AuditCursor) {
  return Buffer.from(JSON.stringify([cursor.occurredAt.toISOString(), cursor.id])).toString("base64url");
}

export function decodeAuditCursor(value: string | null): AuditCursor | null {
  if (!value || value.length > 200) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== "string" || typeof parsed[1] !== "string") return null;
    const occurredAt = new Date(parsed[0]);
    if (!Number.isFinite(occurredAt.getTime())) return null;
    if (!/^[0-9a-f-]{36}$/i.test(parsed[1])) return null;
    return { occurredAt, id: parsed[1] };
  } catch {
    return null;
  }
}

export async function listAudit(input: {
  limit?: number;
  cursor?: AuditCursor | null;
  action?: string | null;
  result?: "success" | "failure" | null;
}) {
  const limit = Math.min(Math.max(input.limit ?? 25, 1), 100);
  const conditions: SQL[] = [];
  if (input.action) conditions.push(eq(adminAuditLog.action, input.action));
  if (input.result) conditions.push(eq(adminAuditLog.result, input.result));
  if (input.cursor) {
    conditions.push(or(
      lt(adminAuditLog.occurredAt, input.cursor.occurredAt),
      sql`(${adminAuditLog.occurredAt} = ${input.cursor.occurredAt} and ${adminAuditLog.id} < ${input.cursor.id})`,
    )!);
  }
  const where = conditions.length === 0 ? undefined : conditions.length === 1 ? conditions[0] : sql.join(conditions, sql` and `);
  const rows = await adminDatabase().select().from(adminAuditLog)
    .where(where)
    .orderBy(desc(adminAuditLog.occurredAt), desc(adminAuditLog.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(item => ({
      ...item, detail: auditDisplayDetail(item.action, item.detail),
      reason: item.reason?.slice(0, 200) ?? null,
    })),
    nextCursor: rows.length > limit && last ? encodeAuditCursor({ occurredAt: last.occurredAt, id: last.id }) : null,
  };
}

export const auditActions = [
  "admin.init",
  "staff.create",
  "staff.reset",
  "staff.role",
  "staff.disable",
  "staff.enable",
  "staff.sessions.revoke",
  "staff.password.change",
  "staff.password.setup",
  "staff.rescue",
  "auth.login.success",
  "auth.login.failure",
  "auth.logout",
  "auth.reauth.failure",
  "site_user.suspend",
  "site_user.resume",
  "site_user.sessions.revoke",
  "comment.approve", "comment.reject", "report.hide", "report.dismiss", "report.restore",
  "plugin.announcement.publish",
  "nickname.approve",
  "nickname.reject",
  "feedback.accept",
  "feedback.resolve",
  "feedback.reject",
  "contribution.senior.confirm",
  "contribution.senior.revoke",
  "catalog.seed",
  "candidate.create",
  "candidate.review",
  "plugin.draft.ready",
  "plugin.unpublish",
  "plugin.restore",
  "group.delete",
  "logo.upload",
  "release.export",
  "release.publish",
  "release.rollback",
  "release.baseline",
  "repository_sync.enqueue",
] as const;
