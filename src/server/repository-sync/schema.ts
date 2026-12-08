import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { catalogObservation } from "../catalog/schema";

export const runStatuses = ["queued", "running", "retrying", "succeeded", "partial", "failed", "skipped", "interrupted"] as const;
export type RunStatus = typeof runStatuses[number];
export const openStatuses: RunStatus[] = ["queued", "running", "retrying"];
export const retryableStatuses: RunStatus[] = ["partial", "failed", "interrupted"];
export type RunTrigger = "scheduled" | "manual" | "retry";
export type RunCounts = {
  total: number; succeeded: number; unchanged: number; skipped: number; failed: number; deferred: number; changed: number;
  continuationAt?: number;
  blocked?: number;
  npmDownloadPackages?: number;
  npmDownloadPendingPackages?: number;
  npmMappingConflictPackages?: number;
  npmDownloadIntervalMs?: number;
  npmDownload429?: number;
  npmDownload429Streak?: number;
  npmDownloadCooldownUntil?: number | null;
  npmRateLimitedPackages?: number;
};
export type RunDetail = { target: string; code: string; retained?: boolean; pluginId?: string };

const at = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });

export const repositorySyncRun = pgTable("repository_sync_runs", {
  id: uuid().primaryKey().defaultRandom(),
  jobId: uuid("job_id").notNull(),
  attempt: integer().notNull(),
  retryOf: uuid("retry_of").references((): AnyPgColumn => repositorySyncRun.id, { onDelete: "set null" }),
  trigger: text().$type<RunTrigger>().notNull(),
  operatorId: uuid("operator_id"),
  queuedAt: at("queued_at").notNull().defaultNow(),
  startedAt: at("started_at"),
  finishedAt: at("finished_at"),
  heartbeatAt: at("heartbeat_at"),
  status: text().$type<RunStatus>().notNull(),
  reasonCode: text("reason_code"),
  counts: jsonb().$type<RunCounts>(),
  requests: integer().notNull().default(0),
  cooldownUntil: at("cooldown_until"),
  observationId: uuid("observation_id").references(() => catalogObservation.id, { onDelete: "set null" }),
  baselineReleaseId: text("baseline_release_id"),
  details: jsonb().$type<RunDetail[]>().notNull().default([]),
}, (row) => [
  uniqueIndex("repository_sync_job_attempt_idx").on(row.jobId, row.attempt),
  // This table is dedicated to a single task.
  uniqueIndex("repository_sync_one_open_idx").on(sql`(1)`).where(sql`${row.status} in ('queued', 'running', 'retrying')`),
  index("repository_sync_history_idx").on(row.queuedAt.desc(), row.id.desc()),
  index("repository_sync_retry_of_idx").on(row.retryOf),
  check("repository_sync_run_status", sql`${row.status} in ('queued', 'running', 'retrying', 'succeeded', 'partial', 'failed', 'skipped', 'interrupted')`),
  check("repository_sync_run_trigger", sql`${row.trigger} in ('scheduled', 'manual', 'retry')`),
  check("repository_sync_run_attempt", sql`${row.attempt} between 1 and 3`),
]);

export const repositorySyncSchedule = pgTable("repository_sync_schedule", {
  id: boolean().primaryKey().default(true),
  cron: text().notNull(),
  heartbeatAt: at("heartbeat_at"),
  coveredThrough: at("covered_through").notNull(),
}, (row) => [
  check("repository_sync_schedule_singleton", sql`${row.id} = true`),
]);

export type RepositorySyncRun = typeof repositorySyncRun.$inferSelect;
