CREATE TABLE "repository_sync_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"retry_of" uuid,
	"trigger" text NOT NULL,
	"operator_id" uuid,
	"queued_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp (3) with time zone,
	"finished_at" timestamp (3) with time zone,
	"heartbeat_at" timestamp (3) with time zone,
	"status" text NOT NULL,
	"reason_code" text,
	"counts" jsonb,
	"requests" integer DEFAULT 0 NOT NULL,
	"cooldown_until" timestamp (3) with time zone,
	"observation_id" uuid,
	"baseline_release_id" text,
	"details" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "repository_sync_run_status" CHECK ("repository_sync_runs"."status" in ('queued', 'running', 'retrying', 'succeeded', 'partial', 'failed', 'skipped', 'interrupted')),
	CONSTRAINT "repository_sync_run_trigger" CHECK ("repository_sync_runs"."trigger" in ('scheduled', 'manual', 'retry')),
	CONSTRAINT "repository_sync_run_attempt" CHECK ("repository_sync_runs"."attempt" between 1 and 3)
);
--> statement-breakpoint
CREATE TABLE "repository_sync_schedule" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"cron" text NOT NULL,
	"heartbeat_at" timestamp (3) with time zone,
	"covered_through" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "repository_sync_schedule_singleton" CHECK ("repository_sync_schedule"."id" = true)
);
--> statement-breakpoint
ALTER TABLE "repository_sync_runs" ADD CONSTRAINT "repository_sync_runs_retry_of_repository_sync_runs_id_fk" FOREIGN KEY ("retry_of") REFERENCES "public"."repository_sync_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repository_sync_runs" ADD CONSTRAINT "repository_sync_runs_observation_id_catalog_observations_id_fk" FOREIGN KEY ("observation_id") REFERENCES "public"."catalog_observations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "repository_sync_job_attempt_idx" ON "repository_sync_runs" USING btree ("job_id","attempt");--> statement-breakpoint
CREATE UNIQUE INDEX "repository_sync_one_open_idx" ON "repository_sync_runs" USING btree ((1)) WHERE "repository_sync_runs"."status" in ('queued', 'running', 'retrying');--> statement-breakpoint
CREATE INDEX "repository_sync_history_idx" ON "repository_sync_runs" USING btree ("queued_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "repository_sync_retry_of_idx" ON "repository_sync_runs" USING btree ("retry_of");
