import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth-schema";

const at = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });

export const wechatIdentity = pgTable("wechat_identity", {
  appId: text("app_id").notNull(),
  openId: text("open_id").notNull(),
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
}, row => [
  primaryKey({ columns: [row.appId, row.openId] }),
  unique("wechat_user_app_unique").on(row.userId, row.appId),
]);

export const wechatBrowser = pgTable("wechat_browser", {
  key: text().primaryKey(),
  generation: integer().notNull().default(0),
  transitionId: uuid("transition_id"),
  transitionUntil: at("transition_until"),
  updatedAt: at("updated_at").notNull().defaultNow(),
}, row => [index("wechat_browser_updated").on(row.updatedAt)]);

export const wechatChallenge = pgTable("wechat_challenge", {
  id: uuid().primaryKey().defaultRandom(),
  purpose: text({ enum: ["login", "link", "github"] }).notNull(),
  appId: text("app_id").notNull(),
  browserKey: text("browser_key").notNull(),
  generation: integer().notNull(),
  secretHash: text("secret_hash").notNull(),
  expiresAt: at("expires_at").notNull(),
  ownerId: uuid("owner_id").references(() => user.id, { onDelete: "cascade" }),
  sessionId: uuid("session_id"),
  destination: text().notNull(),
  phraseHash: text("phrase_hash"),
  openId: text("open_id"),
  confirmationHash: text("confirmation_hash"),
  pkceVerifier: text("pkce_verifier"),
  status: text({ enum: ["pending", "confirmed", "cancelled", "consumed"] }).notNull().default("pending"),
}, row => [
  uniqueIndex("wechat_active_phrase_unique").on(row.appId, row.phraseHash).where(sql`${row.status} in ('pending', 'confirmed')`),
  index("wechat_challenge_expiration").on(row.expiresAt),
  check("wechat_challenge_purpose", sql`(${row.purpose} = 'login' and ${row.ownerId} is null and ${row.sessionId} is null)
    or (${row.purpose} in ('link', 'github') and ${row.ownerId} is not null and ${row.sessionId} is not null)`),
  check("wechat_challenge_status", sql`${row.status} in ('pending', 'confirmed', 'cancelled', 'consumed')`),
]);

export const wechatLimit = pgTable("wechat_limit", {
  key: text().primaryKey(),
  count: integer().notNull(),
  startedAt: at("started_at").notNull(),
}, row => [index("wechat_limit_age").on(row.startedAt)]);

export const wechatDelivery = pgTable("wechat_delivery", {
  key: text().primaryKey(),
  reply: text(),
  createdAt: at("created_at").notNull().defaultNow(),
}, row => [index("wechat_delivery_age").on(row.createdAt)]);

// A used or superseded number stays reserved until expiry so it cannot
// authenticate a different follower during the validity printed in WeChat.
export const wechatLoginCode = pgTable("wechat_login_code", {
  codeHash: text("code_hash").primaryKey(),
  appId: text("app_id").notNull(),
  openId: text("open_id"),
  expiresAt: at("expires_at").notNull(),
}, row => [
  unique("wechat_login_code_sender").on(row.appId, row.openId),
  index("wechat_login_code_expiry").on(row.expiresAt),
]);
