CREATE TABLE "admin_idempotency" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid NOT NULL,
	"action" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"result" jsonb,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "catalog_candidate" (
	"candidate_id" text PRIMARY KEY NOT NULL,
	"identity" jsonb NOT NULL,
	"identity_key" text,
	"npm_packages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"topics" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"origins" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"plugin_id" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_candidate_status" CHECK ("catalog_candidate"."status" in ('pending', 'approved', 'needs-info', 'rejected')),
	CONSTRAINT "catalog_candidate_version" CHECK ("catalog_candidate"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "catalog_discovery_state" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"observation_id" uuid,
	"cursor" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_discovery_state_singleton" CHECK ("catalog_discovery_state"."id" = true)
);
--> statement-breakpoint
CREATE TABLE "catalog_group_revision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" text NOT NULL,
	"baseline_release_id" text,
	"state" text DEFAULT 'editing' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"fields" jsonb NOT NULL,
	"published_release_id" text,
	"editor_id" uuid,
	"editor_name" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_group_revision_state" CHECK ("catalog_group_revision"."state" in ('editing', 'ready', 'frozen', 'published', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "catalog_job" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"input" jsonb NOT NULL,
	"baseline_release_id" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"run_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"claimed_by" text,
	"lease_until" timestamp (3) with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"progress" jsonb,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_job_status" CHECK ("catalog_job"."status" in ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'blocked'))
);
--> statement-breakpoint
CREATE TABLE "catalog_logo_asset" (
	"sha256" text PRIMARY KEY NOT NULL,
	"content_type" text NOT NULL,
	"bytes_base64" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"source_url" text NOT NULL,
	"source_label" text NOT NULL,
	"basis" text NOT NULL,
	"checked_at" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_logo_asset_type" CHECK ("catalog_logo_asset"."content_type" in ('image/png', 'image/webp')),
	CONSTRAINT "catalog_logo_asset_size" CHECK (length("catalog_logo_asset"."bytes_base64") between 1 and 32768),
	CONSTRAINT "catalog_logo_asset_dimensions" CHECK ("catalog_logo_asset"."width" between 1 and 1024 and "catalog_logo_asset"."height" between 1 and 1024)
);
--> statement-breakpoint
CREATE TABLE "catalog_observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" text NOT NULL,
	"fingerprint" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"captured_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_observations_fingerprint" CHECK ("catalog_observations"."fingerprint" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "catalog_plugin" (
	"id" text PRIMARY KEY NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "catalog_plugin_revision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plugin_id" text NOT NULL,
	"source_candidate_id" text,
	"source_review_id" uuid,
	"baseline_release_id" text,
	"state" text DEFAULT 'editing' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"mapping" jsonb,
	"icon" jsonb,
	"intent" text DEFAULT 'publish' NOT NULL,
	"published_release_id" text,
	"editor_id" uuid,
	"editor_name" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_plugin_revision_state" CHECK ("catalog_plugin_revision"."state" in ('editing', 'ready', 'frozen', 'published', 'superseded')),
	CONSTRAINT "catalog_plugin_revision_intent" CHECK ("catalog_plugin_revision"."intent" in ('publish', 'unpublish')),
	CONSTRAINT "catalog_plugin_revision_version" CHECK ("catalog_plugin_revision"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "catalog_release" (
	"id" text PRIMARY KEY NOT NULL,
	"schema_version" integer DEFAULT 1 NOT NULL,
	"baseline_release_id" text,
	"source_commit" text NOT NULL,
	"data_fingerprint" text NOT NULL,
	"input_package" jsonb NOT NULL,
	"affected_plugin_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'frozen' NOT NULL,
	"build_directory" text,
	"build_identity" jsonb,
	"note" text,
	"operator_id" uuid,
	"operator_name" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp (3) with time zone,
	CONSTRAINT "catalog_release_status" CHECK ("catalog_release"."status" in ('frozen', 'running', 'succeeded', 'failed')),
	CONSTRAINT "catalog_release_commit" CHECK ("catalog_release"."source_commit" ~ '^[a-f0-9]{40}$'),
	CONSTRAINT "catalog_release_fingerprint" CHECK ("catalog_release"."data_fingerprint" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "catalog_release_state" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"active_release_id" text,
	"previous_release_id" text,
	"intent" jsonb,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_release_state_singleton" CHECK ("catalog_release_state"."id" = true)
);
--> statement-breakpoint
CREATE TABLE "catalog_review" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" text NOT NULL,
	"version" integer NOT NULL,
	"status" text NOT NULL,
	"target_plugin_id" text,
	"source_mapping" jsonb,
	"reason" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"actor_name" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_review_status" CHECK ("catalog_review"."status" in ('pending', 'approved', 'needs-info', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "catalog_seed_import" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"manifest_hash" text NOT NULL,
	"data_fingerprint" text NOT NULL,
	"counts" jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "catalog_discovery_state" ADD CONSTRAINT "catalog_discovery_state_observation_id_catalog_observations_id_fk" FOREIGN KEY ("observation_id") REFERENCES "public"."catalog_observations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_plugin_revision" ADD CONSTRAINT "catalog_plugin_revision_plugin_id_catalog_plugin_id_fk" FOREIGN KEY ("plugin_id") REFERENCES "public"."catalog_plugin"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_plugin_revision" ADD CONSTRAINT "catalog_plugin_revision_source_candidate_id_catalog_candidate_candidate_id_fk" FOREIGN KEY ("source_candidate_id") REFERENCES "public"."catalog_candidate"("candidate_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_plugin_revision" ADD CONSTRAINT "catalog_plugin_revision_source_review_id_catalog_review_id_fk" FOREIGN KEY ("source_review_id") REFERENCES "public"."catalog_review"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_release_state" ADD CONSTRAINT "catalog_release_state_active_release_id_catalog_release_id_fk" FOREIGN KEY ("active_release_id") REFERENCES "public"."catalog_release"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_release_state" ADD CONSTRAINT "catalog_release_state_previous_release_id_catalog_release_id_fk" FOREIGN KEY ("previous_release_id") REFERENCES "public"."catalog_release"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_review" ADD CONSTRAINT "catalog_review_candidate_id_catalog_candidate_candidate_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."catalog_candidate"("candidate_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "admin_idempotency_scope_unique" ON "admin_idempotency" USING btree ("actor_id","action","idempotency_key");--> statement-breakpoint
CREATE INDEX "admin_idempotency_created_idx" ON "admin_idempotency" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_candidate_identity_unique" ON "catalog_candidate" USING btree ("identity_key") WHERE "catalog_candidate"."identity_key" is not null;--> statement-breakpoint
CREATE INDEX "catalog_candidate_status_idx" ON "catalog_candidate" USING btree ("status","updated_at" DESC NULLS LAST,"candidate_id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_group_revision_active_unique" ON "catalog_group_revision" USING btree ("group_id") WHERE "catalog_group_revision"."state" in ('editing', 'ready', 'frozen');--> statement-breakpoint
CREATE INDEX "catalog_group_revision_group_idx" ON "catalog_group_revision" USING btree ("group_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "catalog_job_queue_idx" ON "catalog_job" USING btree ("status","run_at","id");--> statement-breakpoint
CREATE INDEX "catalog_observations_captured_idx" ON "catalog_observations" USING btree ("captured_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_plugin_revision_active_unique" ON "catalog_plugin_revision" USING btree ("plugin_id") WHERE "catalog_plugin_revision"."state" in ('editing', 'ready', 'frozen');--> statement-breakpoint
CREATE INDEX "catalog_plugin_revision_plugin_idx" ON "catalog_plugin_revision" USING btree ("plugin_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "catalog_plugin_revision_state_idx" ON "catalog_plugin_revision" USING btree ("state","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "catalog_release_created_idx" ON "catalog_release" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "catalog_release_status_idx" ON "catalog_release" USING btree ("status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_review_candidate_version_unique" ON "catalog_review" USING btree ("candidate_id","version");--> statement-breakpoint
CREATE INDEX "catalog_review_candidate_idx" ON "catalog_review" USING btree ("candidate_id","version" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_seed_import_manifest_unique" ON "catalog_seed_import" USING btree ("manifest_hash");