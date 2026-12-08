import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { Identity, Observations, Review } from "../../../scripts/data/schema";
import type { CategoryDefinition } from "../../data/category-ids";
import type { AuthorLogo, PluginIconKey } from "../../data/plugin-icons";

const at = (name: string) => timestamp(name, { precision: 3, withTimezone: true });
const createdAt = () => at("created_at").notNull().defaultNow();
const updatedAt = () => at("updated_at").notNull().defaultNow().$onUpdate(() => new Date());

export type CandidateStatus = "pending" | "approved" | "needs-info" | "rejected";
export type RevisionState = "editing" | "ready" | "frozen" | "published" | "superseded";
export type ReleaseStatus = "frozen" | "running" | "succeeded" | "failed";

export type PluginIconConfig =
  | { kind: "icon"; key: PluginIconKey }
  | ({ kind: "logo"; sha256: string; path: string } & Omit<AuthorLogo, "path">);

export type ReleaseInputPackage = {
  schemaVersion: 1;
  baselineReleaseId: string | null;
  generatedAt: string;
  sourceCommit: string;
  editorial: unknown[];
  reviews: Review[];
  groups: unknown[];
  categories?: CategoryDefinition[];
  icons: { iconByPlugin: Record<string, PluginIconKey>; authorLogos: Record<string, AuthorLogo> };
  /** Re-encoded logo bytes keyed by public path, so builds are reproducible offline. */
  assets: Record<string, { sha256: string; path: string; contentType: string; bytesBase64: string; width: number; height: number }>;
  observation: { id: string; snapshot: Observations };
  /** Avatar bytes collected for draft owners at freeze time. */
  authorAvatars?: NonNullable<Observations["authorAvatars"]>;
  selected: { pluginRevisionIds: string[]; groupRevisionIds: string[]; categoryRevisionId?: string };
  quickAction?: "feature" | "unpublish" | "introduction";
  /** Serialized public projection preserves the historical fingerprint's property order through JSONB. */
  publicPluginsJson?: string;
  affectedPluginIds: string[];
  dataFingerprint: string;
};

/**
 * Candidate queue. The current state and its optimistic version live on the
 * candidate; decisions are append-only rows in catalog_review.
 */
export const catalogCandidate = pgTable("catalog_candidate", {
  candidateId: text("candidate_id").primaryKey(),
  identity: jsonb().$type<Identity>().notNull(),
  // Normalized repository/package identity used for server-side de-duplication.
  identityKey: text("identity_key"),
  npmPackages: jsonb("npm_packages").$type<string[]>().notNull().default([]),
  summary: text().notNull().default(""),
  topics: jsonb().$type<string[]>().notNull().default([]),
  origins: jsonb().$type<unknown[]>().notNull().default([]),
  status: text().$type<CandidateStatus>().notNull().default("pending"),
  version: integer().notNull().default(1),
  pluginId: text("plugin_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (row) => [
  uniqueIndex("catalog_candidate_identity_unique").on(row.identityKey).where(sql`${row.identityKey} is not null`),
  index("catalog_candidate_status_idx").on(row.status, row.updatedAt.desc(), row.candidateId.desc()),
  index("catalog_candidate_updated_idx").on(row.updatedAt.desc().nullsFirst(), row.candidateId.desc().nullsFirst()),
  check("catalog_candidate_status", sql`${row.status} in ('pending', 'approved', 'needs-info', 'rejected')`),
  check("catalog_candidate_version", sql`${row.version} > 0`),
]);

/** Append-only review decisions. One decision per candidate version. */
export const catalogReview = pgTable("catalog_review", {
  id: uuid().primaryKey().defaultRandom(),
  candidateId: text("candidate_id").notNull().references(() => catalogCandidate.candidateId, { onDelete: "restrict" }),
  version: integer("version").notNull(),
  status: text().$type<CandidateStatus>().notNull(),
  targetPluginId: text("target_plugin_id"),
  sourceMapping: jsonb("source_mapping"),
  reason: text().notNull(),
  actorType: text("actor_type").notNull(),
  actorId: uuid("actor_id"),
  actorName: text("actor_name"),
  createdAt: createdAt(),
}, (row) => [
  uniqueIndex("catalog_review_candidate_version_unique").on(row.candidateId, row.version),
  check("catalog_review_status", sql`${row.status} in ('pending', 'approved', 'needs-info', 'rejected')`),
]);

/** Permanent plugin identity. Created by an approved candidate. */
export const catalogPlugin = pgTable("catalog_plugin", {
  id: text().primaryKey(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Digests prevent recreating removed catalog identities. */
export const catalogErasedIdentity = pgTable("catalog_erased_identity", {
  digest: text().primaryKey(),
});

/**
 * Revisions are immutable snapshots except for the single active draft
 * (editing/ready/frozen). At most one active revision exists per plugin.
 */
export const catalogPluginRevision = pgTable("catalog_plugin_revision", {
  id: uuid().primaryKey().defaultRandom(),
  pluginId: text("plugin_id").notNull().references(() => catalogPlugin.id, { onDelete: "cascade" }),
  sourceCandidateId: text("source_candidate_id").references(() => catalogCandidate.candidateId, { onDelete: "set null" }),
  sourceReviewId: uuid("source_review_id").references(() => catalogReview.id, { onDelete: "restrict" }),
  baselineReleaseId: text("baseline_release_id"),
  state: text().$type<RevisionState>().notNull().default("editing"),
  version: integer().notNull().default(1),
  /** JSON object of editorial fields; validated before ready/freeze. */
  fields: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  mapping: jsonb().$type<Record<string, unknown>>(),
  icon: jsonb().$type<PluginIconConfig>(),
  /** publish keeps the entry, unpublish removes it from the public catalog. */
  intent: text().notNull().default("publish"),
  publishedReleaseId: text("published_release_id"),
  editorId: uuid("editor_id"),
  editorName: text("editor_name"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (row) => [
  uniqueIndex("catalog_plugin_revision_active_unique").on(row.pluginId)
    .where(sql`${row.state} in ('editing', 'ready', 'frozen')`),
  index("catalog_plugin_revision_plugin_idx").on(row.pluginId, row.createdAt.desc()),
  index("catalog_plugin_revision_state_idx").on(row.state, row.updatedAt.desc()),
  check("catalog_plugin_revision_state", sql`${row.state} in ('editing', 'ready', 'frozen', 'published', 'superseded')`),
  check("catalog_plugin_revision_intent", sql`${row.intent} in ('publish', 'unpublish')`),
  check("catalog_plugin_revision_version", sql`${row.version} > 0`),
]);

/** Group draft revisions. The group ID is stable across revisions. */
export const catalogGroupRevision = pgTable("catalog_group_revision", {
  id: uuid().primaryKey().defaultRandom(),
  groupId: text("group_id").notNull(),
  baselineReleaseId: text("baseline_release_id"),
  state: text().$type<RevisionState>().notNull().default("editing"),
  version: integer().notNull().default(1),
  fields: jsonb().$type<Record<string, unknown>>().notNull(),
  publishedReleaseId: text("published_release_id"),
  editorId: uuid("editor_id"),
  editorName: text("editor_name"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (row) => [
  uniqueIndex("catalog_group_revision_active_unique").on(row.groupId)
    .where(sql`${row.state} in ('editing', 'ready', 'frozen')`),
  index("catalog_group_revision_group_idx").on(row.groupId, row.createdAt.desc()),
  check("catalog_group_revision_state", sql`${row.state} in ('editing', 'ready', 'frozen', 'published', 'superseded')`),
]);

/** One ordered category registry can be edited or frozen at a time. */
export const catalogCategoryRevision = pgTable("catalog_category_revision", {
  id: uuid().primaryKey().defaultRandom(),
  // Constant key shared by all rows covered by the partial unique index.
  activeSlot: boolean("active_slot").notNull().default(true),
  state: text().$type<RevisionState>().notNull().default("editing"),
  version: integer().notNull().default(1),
  definitions: jsonb().$type<CategoryDefinition[]>().notNull(),
  publishedReleaseId: text("published_release_id"),
  updatedAt: updatedAt(),
}, (row) => [
  uniqueIndex("catalog_category_revision_active_unique").on(row.activeSlot)
    .where(sql`${row.state} in ('editing', 'ready', 'frozen')`),
  check("catalog_category_revision_slot", sql`${row.activeSlot} = true`),
  check("catalog_category_revision_state", sql`${row.state} in ('editing', 'ready', 'frozen', 'published', 'superseded')`),
  check("catalog_category_revision_version", sql`${row.version} > 0`),
]);

/** Uploaded logos, de-duplicated by the SHA-256 of the cleaned image bytes. */
export const catalogLogoAsset = pgTable("catalog_logo_asset", {
  sha256: text().primaryKey(),
  contentType: text("content_type").notNull(),
  /** Base64 of the re-encoded image (at most 24 KiB decoded). */
  bytesBase64: text("bytes_base64").notNull(),
  width: integer().notNull(),
  height: integer().notNull(),
  sourceUrl: text("source_url").notNull(),
  sourceLabel: text("source_label").notNull(),
  basis: text("basis").notNull(),
  checkedAt: text("checked_at").notNull(),
  createdBy: uuid("created_by"),
  createdAt: createdAt(),
}, (row) => [
  check("catalog_logo_asset_type", sql`${row.contentType} in ('image/png', 'image/webp')`),
  check("catalog_logo_asset_size", sql`length(${row.bytesBase64}) between 1 and 32768`),
  check("catalog_logo_asset_dimensions", sql`${row.width} between 1 and 1024 and ${row.height} between 1 and 1024`),
]);

/** Versioned observation snapshots. */
export const catalogObservation = pgTable("catalog_observations", {
  id: uuid().primaryKey().defaultRandom(),
  runId: text("run_id").notNull(),
  fingerprint: text().notNull(),
  snapshot: jsonb().$type<Observations>().notNull(),
  capturedAt: at("captured_at").notNull(),
  createdAt: createdAt(),
}, (row) => [
  index("catalog_observations_captured_idx").on(row.capturedAt.desc(), row.id.desc()),
  check("catalog_observations_fingerprint", sql`${row.fingerprint} ~ '^[a-f0-9]{64}$'`),
]);

/** Single row: current observation and discovery cursor. */
export const catalogDiscoveryState = pgTable("catalog_discovery_state", {
  id: boolean().primaryKey().default(true),
  observationId: uuid("observation_id").references(() => catalogObservation.id, { onDelete: "restrict" }),
  cursor: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  revision: integer().notNull().default(0),
  updatedAt: updatedAt(),
}, (row) => [check("catalog_discovery_state_singleton", sql`${row.id} = true`)]);

/** Frozen release inputs and execution results. */
export const catalogRelease = pgTable("catalog_release", {
  id: text().primaryKey(),
  schemaVersion: integer("schema_version").notNull().default(1),
  baselineReleaseId: text("baseline_release_id"),
  sourceCommit: text("source_commit").notNull(),
  dataFingerprint: text("data_fingerprint").notNull(),
  /** Frozen build inputs. Keep the summary columns in sync when rewriting a package. */
  inputPackage: jsonb("input_package").$type<ReleaseInputPackage>().notNull(),
  affectedPluginIds: jsonb("affected_plugin_ids").$type<string[]>().notNull().default([]),
  status: text().$type<ReleaseStatus>().notNull().default("frozen"),
  buildDirectory: text("build_directory"),
  buildIdentity: jsonb("build_identity").$type<Record<string, unknown>>(),
  note: text(),
  operatorId: uuid("operator_id"),
  operatorName: text("operator_name"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  finishedAt: at("finished_at"),
}, (row) => [
  index("catalog_release_created_idx").on(row.createdAt.desc(), row.id.desc()),
  index("catalog_release_status_idx").on(row.status, row.createdAt.desc()),
  check("catalog_release_status", sql`${row.status} in ('frozen', 'running', 'succeeded', 'failed')`),
  check("catalog_release_commit", sql`${row.sourceCommit} ~ '^[a-f0-9]{40}$'`),
  check("catalog_release_fingerprint", sql`${row.dataFingerprint} ~ '^[a-f0-9]{64}$'`),
]);

/** Single row: active/previous pointers and the persisted switch intent. */
export const catalogReleaseState = pgTable("catalog_release_state", {
  id: boolean().primaryKey().default(true),
  activeReleaseId: text("active_release_id").references(() => catalogRelease.id, { onDelete: "restrict" }),
  previousReleaseId: text("previous_release_id").references(() => catalogRelease.id, { onDelete: "restrict" }),
  intent: jsonb().$type<Record<string, unknown>>(),
  updatedAt: updatedAt(),
}, (row) => [check("catalog_release_state_singleton", sql`${row.id} = true`)]);

/** Seed imports are idempotent by manifest hash. */
export const catalogSeedImport = pgTable("catalog_seed_import", {
  id: uuid().primaryKey().defaultRandom(),
  manifestHash: text("manifest_hash").notNull(),
  dataFingerprint: text("data_fingerprint").notNull(),
  counts: jsonb().$type<Record<string, number>>().notNull(),
  createdAt: createdAt(),
}, (row) => [uniqueIndex("catalog_seed_import_manifest_unique").on(row.manifestHash)]);

/** Idempotency ledger for admin mutations. */
export const adminIdempotency = pgTable("admin_idempotency", {
  id: uuid().primaryKey().defaultRandom(),
  actorId: uuid("actor_id").notNull(),
  action: text().notNull(),
  key: text("idempotency_key").notNull(),
  requestHash: text("request_hash").notNull(),
  result: jsonb().$type<Record<string, unknown>>(),
  createdAt: createdAt(),
}, (row) => [
  uniqueIndex("admin_idempotency_scope_unique").on(row.actorId, row.action, row.key),
  index("admin_idempotency_created_idx").on(row.createdAt.desc()),
]);
