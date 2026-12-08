CREATE TYPE "public"."feedback_kind" AS ENUM('submission', 'correction');--> statement-breakpoint
CREATE TYPE "public"."feedback_status" AS ENUM('pending', 'resolved', 'rejected');--> statement-breakpoint
ALTER TYPE "public"."community_write_action" ADD VALUE 'feedback';--> statement-breakpoint
CREATE TABLE "feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" "feedback_kind" NOT NULL,
	"plugin_id" varchar(120),
	"input" jsonb NOT NULL,
	"status" "feedback_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"submission_key" uuid NOT NULL,
	"submission_hash" varchar(64) NOT NULL,
	"handled_at" timestamp (3) with time zone,
	"operator" varchar(100),
	"note" text,
	CONSTRAINT "feedback_submission_key" UNIQUE("user_id","submission_key"),
	CONSTRAINT "feedback_plugin_by_kind" CHECK (("feedback"."kind" = 'correction') = ("feedback"."plugin_id" is not null)),
	CONSTRAINT "feedback_resolution_metadata" CHECK (("feedback"."status" = 'pending' and "feedback"."handled_at" is null and "feedback"."operator" is null and "feedback"."note" is null)
    or ("feedback"."status" <> 'pending' and "feedback"."handled_at" is not null and "feedback"."operator" is not null and "feedback"."note" is not null))
);
--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feedback_queue" ON "feedback" USING btree ("status","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);