import { sql } from "drizzle-orm";
import {
  boolean, check, foreignKey, index, integer, jsonb, pgEnum, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex, uuid, varchar,
} from "drizzle-orm/pg-core";
import type { FeedbackInput } from "../../lib/feedback";
import { contributionKinds } from "../../lib/contributions";
import { user } from "./auth-schema";

export * from "./auth-schema";

export const commentStatus = pgEnum("community_comment_status", ["visible", "deleted", "hidden", "pending", "rejected"]);
export const experience = pgEnum("community_experience", ["used", "unused"]);
export const reportReason = pgEnum("community_report_reason", ["spam", "abuse", "off_topic", "other"]);
export const moderationAction = pgEnum("community_moderation_action", ["hide", "restore", "approve", "reject"]);
export const writeAction = pgEnum("community_write_action", ["rating", "comment", "report", "feedback"]);
export const feedbackKind = pgEnum("feedback_kind", ["submission", "correction", "support"]);
export const feedbackStatus = pgEnum("feedback_status", ["pending", "resolved", "rejected"]);
export const contributionKind = pgEnum("community_contribution_kind", contributionKinds);

const time = (name: string) => timestamp(name, { precision: 3, withTimezone: true }).notNull().defaultNow();
const pluginKey = () => varchar("plugin_id", { length: 120 }).notNull();

export const ratings = pgTable("community_rating", {
  pluginId: pluginKey(),
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  value: smallint().notNull(),
  /** Historical usage confirmations, retained for older releases. */
  used: boolean(),
  createdAt: time("created_at"),
  updatedAt: time("updated_at"),
}, (row) => [
  primaryKey({ columns: [row.pluginId, row.userId] }),
  index("rating_user_activity").on(row.userId, row.updatedAt.desc(), row.pluginId.desc()),
  check("rating_value_1_to_5", sql`${row.value} between 1 and 5`),
]);

export const favorites = pgTable("community_favorite", {
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  pluginId: pluginKey(),
  createdAt: time("created_at"),
}, (row) => [
  primaryKey({ columns: [row.userId, row.pluginId] }),
  index("favorite_user_activity").on(row.userId, row.createdAt.desc(), row.pluginId.desc()),
  index("favorite_plugin").on(row.pluginId),
]);

export const comments = pgTable("community_comment", {
  id: uuid().primaryKey().defaultRandom(),
  pluginId: pluginKey(),
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  rootId: uuid("root_id"),
  replyToId: uuid("reply_to_id"),
  body: text(),
  experience: experience(),
  status: commentStatus().notNull().default("pending"),
  submissionKey: uuid("submission_key").notNull(),
  submissionHash: varchar("submission_hash", { length: 64 }).notNull(),
  revision: integer().notNull().default(1),
  createdAt: time("created_at"),
  updatedAt: time("updated_at"),
}, (row) => [
  unique("comment_id_plugin_unique").on(row.id, row.pluginId),
  foreignKey({ name: "comment_root_plugin_fk", columns: [row.rootId, row.pluginId], foreignColumns: [row.id, row.pluginId] }).onDelete("cascade"),
  foreignKey({ name: "comment_reply_to_plugin_fk", columns: [row.replyToId], foreignColumns: [row.id] }).onDelete("set null"),
  check("comment_root_relation", sql`(${row.rootId} is not null or ${row.replyToId} is null) and ${row.id} is distinct from ${row.rootId} and ${row.id} is distinct from ${row.replyToId}`),
  uniqueIndex("comment_submission_key").on(row.pluginId, row.userId, row.submissionKey),
  index("comment_feed").on(row.pluginId, row.status, row.createdAt.desc(), row.id.desc()),
  index("comment_root_feed").on(row.pluginId, row.createdAt.desc(), row.id.desc()).where(sql`${row.rootId} is null`),
  index("comment_reply_feed").on(row.rootId, row.createdAt, row.id).where(sql`${row.status} = 'visible'`),
  index("comment_user_activity").on(row.userId, row.createdAt.desc(), row.id.desc()),
  index("comment_root_lookup").on(row.rootId, row.pluginId),
  index("comment_reply_to_lookup").on(row.replyToId),
  index("comment_review_queue").on(row.status, row.updatedAt, row.id),
  check("comment_revision_positive", sql`${row.revision} > 0`),
  check("comment_body_lifecycle", sql`
    (${row.status} = 'deleted' and ${row.body} is null)
    or (${row.status} <> 'deleted' and ${row.body} is not null and char_length(${row.body}) between 2 and 2000)
  `),
]);

export const reports = pgTable("community_report", {
  commentId: uuid("comment_id").notNull().references(() => comments.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  reason: reportReason().notNull(),
  result: text().$type<"hidden" | "dismissed" | "removed">(),
  handledAt: timestamp("handled_at", { precision: 3, withTimezone: true }),
  createdAt: time("created_at"),
}, (row) => [
  primaryKey({ columns: [row.commentId, row.userId] }),
  index("report_pending").on(row.createdAt).where(sql`${row.handledAt} is null`),
  index("report_user_activity").on(row.userId, row.createdAt.desc().nullsFirst(), row.commentId.desc().nullsFirst()),
  // CHECK accepts UNKNOWN, so handled reports must explicitly require a result.
  check("report_resolution", sql`(${row.handledAt} is null and ${row.result} is null) or
    (${row.handledAt} is not null and ${row.result} in ('hidden', 'dismissed', 'removed') and ${row.result} is not null)`),
]);

export const moderationLog = pgTable("community_moderation_log", {
  id: uuid().primaryKey().defaultRandom(),
  commentId: uuid("comment_id").notNull().references(() => comments.id, { onDelete: "cascade" }),
  action: moderationAction().notNull(),
  operator: varchar({ length: 100 }).notNull(),
  createdAt: time("created_at"),
}, (row) => [index("moderation_comment").on(row.commentId, row.createdAt)]);

export const writeLimits = pgTable("community_write_limit", {
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  action: writeAction().notNull(),
  count: integer().notNull(),
  startedAt: time("started_at"),
}, (row) => [primaryKey({ columns: [row.userId, row.action] })]);

export const feedback = pgTable("feedback", {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  // Query fields extracted from the validated input when the feedback is created.
  kind: feedbackKind().notNull(),
  pluginId: varchar("plugin_id", { length: 120 }),
  input: jsonb().$type<FeedbackInput>().notNull(),
  status: feedbackStatus().notNull().default("pending"),
  createdAt: time("created_at"),
  submissionKey: uuid("submission_key").notNull(),
  submissionHash: varchar("submission_hash", { length: 64 }).notNull(),
  handledAt: timestamp("handled_at", { precision: 3, withTimezone: true }),
  operator: varchar({ length: 100 }),
  /** The maintenance CLI can record an internal note without sending a reply. */
  note: text(),
  publicReply: text("public_reply"),
}, (row) => [
  unique("feedback_submission_key").on(row.userId, row.submissionKey),
  index("feedback_queue").on(row.status, row.createdAt.desc(), row.id.desc()),
  check("feedback_plugin_by_kind", sql`(${row.kind} = 'correction') = (${row.pluginId} is not null)`),
  check("feedback_resolution_metadata", sql`(${row.status} = 'pending' and ${row.handledAt} is null and ${row.operator} is null and ${row.note} is null)
    or (${row.status} <> 'pending' and ${row.handledAt} is not null and ${row.operator} is not null and ${row.note} is not null)`),
]);

export const contributions = pgTable("community_contribution", {
  feedbackId: uuid("feedback_id").primaryKey().references(() => feedback.id, { onDelete: "cascade" }),
  pluginId: pluginKey(),
  kind: contributionKind().notNull(),
  evidence: text().notNull(),
  acceptedAt: time("accepted_at"),
}, (row) => [
  uniqueIndex("contribution_submission_plugin").on(row.pluginId).where(sql`${row.kind} = 'submission'`),
]);

export const seniorContributors = pgTable("community_senior_contributor", {
  userId: uuid("user_id").primaryKey().references(() => user.id, { onDelete: "cascade" }),
  reason: text().notNull(),
  confirmedAt: time("confirmed_at"),
});

export * from "./wechat-schema";

/** Current target keys are plugin:<id> and comment:<uuid>. */
export const communityLikes = pgTable("community_like", {
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  target: varchar({ length: 160 }).notNull(),
  createdAt: time("created_at"),
}, row => [primaryKey({ columns: [row.userId, row.target] }), index("community_like_target").on(row.target)]);

export const communityReads = pgTable("community_read", {
  pluginId: pluginKey(),
  visitor: varchar({ length: 64 }).notNull(),
  day: varchar({ length: 10 }).notNull(),
}, row => [primaryKey({ columns: [row.pluginId, row.visitor, row.day] })]);

export const notificationReads = pgTable("community_notification_read", {
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  eventId: text("event_id").notNull(),
  createdAt: time("created_at"),
}, row => [
  primaryKey({ columns: [row.userId, row.eventId] }),
  index("notification_read_event").on(row.eventId),
]);

/** Immutable published update snapshots; upstream edits never overwrite history. */
export const pluginUpdates = pgTable("community_plugin_update", {
  id: text().primaryKey(),
  pluginId: pluginKey(),
  kind: varchar({ length: 24 }).$type<"version" | "github_release" | "announcement">().notNull(),
  title: varchar({ length: 200 }).notNull(),
  body: text().notNull(),
  sourceUrl: text("source_url"),
  publishedAt: time("published_at"),
  recordedAt: time("recorded_at"),
}, row => [index("plugin_update_history").on(row.pluginId, row.publishedAt.desc(), row.id.desc()),
  check("plugin_update_kind", sql`${row.kind} in ('version', 'github_release', 'announcement')`)]);

export const updateDeliveries = pgTable("community_update_delivery", {
  userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  updateId: text("update_id").notNull().references(() => pluginUpdates.id, { onDelete: "cascade" }),
  createdAt: time("created_at"),
}, row => [
  primaryKey({ columns: [row.userId, row.updateId] }),
  index("update_delivery_update").on(row.updateId),
]);

export const updateSyncState = pgTable("community_update_sync", {
  repository: text().primaryKey(),
  nextPage: integer("next_page").notNull().default(1),
  nextAttemptAt: time("next_attempt_at"),
  lastSuccessAt: timestamp("last_success_at", { precision: 3, withTimezone: true }),
  error: text(),
}, row => [check("update_sync_page_positive", sql`${row.nextPage} > 0`)]);

export const pluginLists = pgTable("community_plugin_list", {
  id: uuid().primaryKey(),
  ownerId: uuid("owner_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  title: varchar({ length: 80 }).notNull(),
  shareToken: uuid("share_token").unique(),
  listedOnProfile: boolean("listed_on_profile").default(false).notNull(),
  revision: integer().notNull().default(1),
}, row => [
  index("plugin_list_owner").on(row.ownerId),
  check("plugin_list_profile_requires_share", sql`not ${row.listedOnProfile} or ${row.shareToken} is not null`),
]);

export const pluginListItems = pgTable("community_plugin_list_item", {
  listId: uuid("list_id").notNull().references(() => pluginLists.id, { onDelete: "cascade" }),
  pluginId: pluginKey(),
  position: integer().notNull(),
  note: varchar({ length: 100 }).notNull(),
}, row => [
  primaryKey({ columns: [row.listId, row.pluginId] }),
  unique("plugin_list_item_position").on(row.listId, row.position),
  index("plugin_list_item_plugin").on(row.pluginId),
]);
