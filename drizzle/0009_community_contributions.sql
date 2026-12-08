CREATE TYPE "public"."community_contribution_kind" AS ENUM('submission', 'correction', 'problem_report', 'usage_experience');--> statement-breakpoint
CREATE TABLE "community_contribution" (
	"feedback_id" uuid PRIMARY KEY NOT NULL,
	"plugin_id" varchar(120) NOT NULL,
	"kind" "community_contribution_kind" NOT NULL,
	"evidence" text NOT NULL,
	"accepted_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "community_senior_contributor" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"confirmed_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "community_contribution" ADD CONSTRAINT "community_contribution_feedback_id_feedback_id_fk" FOREIGN KEY ("feedback_id") REFERENCES "public"."feedback"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_senior_contributor" ADD CONSTRAINT "community_senior_contributor_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contribution_submission_plugin" ON "community_contribution" USING btree ("plugin_id") WHERE "community_contribution"."kind" = 'submission';
