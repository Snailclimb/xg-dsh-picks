import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const at = (name: string) => timestamp(name, { precision: 3, withTimezone: true });
const createdAt = () => at("created_at").notNull().defaultNow();
const updatedAt = () => at("updated_at").notNull().defaultNow().$onUpdate(() => new Date());

/** Better Auth uses its own PostgreSQL schema and expects its built-in model fields. */
export const adminAuth = pgSchema("admin_auth");

export const adminUser = adminAuth.table("user", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  username: text("username").notNull(),
  role: text("role").notNull().default("editor"),
  status: text("status").notNull().default("active"),
  lastLoginAt: at("last_login_at"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (row) => [
  uniqueIndex("admin_user_email_unique").on(row.email),
  uniqueIndex("admin_user_username_unique").on(row.username),
  check("admin_user_role", sql`${row.role} in ('admin', 'editor')`),
  check("admin_user_status", sql`${row.status} in ('pending_setup', 'active', 'disabled')`),
]);

export const adminSession = adminAuth.table("session", {
  id: uuid("id").defaultRandom().primaryKey(),
  expiresAt: at("expires_at").notNull(),
  token: text("token").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: uuid("user_id").notNull().references(() => adminUser.id, { onDelete: "cascade" }),
  lastSeenAt: at("last_seen_at").notNull().defaultNow(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (row) => [
  uniqueIndex("admin_session_token_unique").on(row.token),
  index("admin_session_user_idx").on(row.userId),
  index("admin_session_expiry_idx").on(row.expiresAt),
]);

export const adminAccount = adminAuth.table("account", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: uuid("user_id").notNull().references(() => adminUser.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: at("access_token_expires_at"),
  refreshTokenExpiresAt: at("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (row) => [
  index("admin_account_user_idx").on(row.userId),
  uniqueIndex("admin_account_credential_unique").on(row.userId).where(sql`${row.providerId} = 'credential'`),
]);

export const adminVerification = adminAuth.table("verification", {
  id: uuid("id").defaultRandom().primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: at("expires_at").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (row) => [index("admin_verification_identifier_idx").on(row.identifier)]);

export const adminRateLimit = adminAuth.table("rate_limit", {
  id: uuid("id").defaultRandom().primaryKey(),
  key: text("key").notNull(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
}, (row) => [
  uniqueIndex("admin_rate_limit_key_unique").on(row.key),
  index("admin_rate_limit_seen_idx").on(row.lastRequest),
]);

/** The shape Better Auth's Drizzle adapter resolves by model name. */
export const adminAuthSchema = {
  user: adminUser,
  session: adminSession,
  account: adminAccount,
  verification: adminVerification,
  rateLimit: adminRateLimit,
};

export type AdminUserRow = typeof adminUser.$inferSelect;
export type AdminSessionRow = typeof adminSession.$inferSelect;

/**
 * Append-only audit trail. The migration installs triggers that reject
 * UPDATE and DELETE, so no application path can rewrite history.
 */
export const adminAuditLog = pgTable("admin_audit_log", {
  id: uuid("id").defaultRandom().primaryKey(),
  occurredAt: at("occurred_at").notNull().defaultNow(),
  actorType: text("actor_type").notNull(),
  actorId: uuid("actor_id"),
  actorName: text("actor_name"),
  action: text("action").notNull(),
  targetType: text("target_type"),
  targetId: text("target_id"),
  result: text("result").notNull(),
  reason: text("reason"),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
}, (row) => [
  index("admin_audit_occurred_idx").on(row.occurredAt.desc(), row.id.desc()),
  index("admin_audit_actor_idx").on(row.actorId, row.occurredAt.desc()),
  index("admin_audit_action_idx").on(row.action, row.occurredAt.desc()),
  check("admin_audit_actor_type", sql`${row.actorType} in ('admin', 'editor', 'cli', 'system')`),
  check("admin_audit_result", sql`${row.result} in ('success', 'failure')`),
]);

/**
 * Single-row guard that serializes first-admin initialization and later
 * role/status changes. Lock order is guard -> user everywhere.
 */
export const adminRoleGuard = pgTable("admin_role_guard", {
  id: boolean("id").primaryKey().default(true),
  revision: integer("revision").notNull().default(0),
  updatedAt: at("updated_at").notNull().defaultNow(),
}, (row) => [check("admin_role_guard_singleton", sql`${row.id} = true`)]);

/**
 * One-time password setup tokens. Only the keyed digest is stored; the
 * plaintext token exists solely in the first successful console response and
 * is delivered offline. A partial unique index keeps at most one open token
 * per account, so issuing a new one revokes the previous one.
 */
export const adminPasswordSetup = pgTable("admin_password_setup", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull(),
  purpose: text("purpose").notNull(),
  digest: text("digest").notNull(),
  expiresAt: at("expires_at").notNull(),
  consumedAt: at("consumed_at"),
  revokedAt: at("revoked_at"),
  createdBy: uuid("created_by"),
  createdAt: createdAt(),
}, (row) => [
  // Keep the deployed cross-schema constraint names from migration 0006.
  foreignKey({
    name: "admin_password_setup_user_id_admin_auth_user_id_fk",
    columns: [row.userId], foreignColumns: [adminUser.id],
  }).onDelete("cascade"),
  foreignKey({
    name: "admin_password_setup_created_by_admin_auth_user_id_fk",
    columns: [row.createdBy], foreignColumns: [adminUser.id],
  }).onDelete("set null"),
  uniqueIndex("admin_password_setup_digest_unique").on(row.digest),
  uniqueIndex("admin_password_setup_open_unique").on(row.userId)
    .where(sql`${row.consumedAt} is null and ${row.revokedAt} is null`),
  index("admin_password_setup_user_idx").on(row.userId, row.createdAt.desc()),
  check("admin_password_setup_purpose", sql`${row.purpose} in ('initial', 'reset')`),
  check("admin_password_setup_lifecycle", sql`${row.consumedAt} is null or ${row.revokedAt} is null`),
]);

export type AdminAuditRow = typeof adminAuditLog.$inferSelect;
export type AdminPasswordSetupRow = typeof adminPasswordSetup.$inferSelect;
