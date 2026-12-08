ALTER TYPE "public"."feedback_kind" ADD VALUE 'support';--> statement-breakpoint
ALTER TABLE "feedback" ADD COLUMN "public_reply" text;--> statement-breakpoint
ALTER TABLE "community_report" ADD COLUMN "result" text;--> statement-breakpoint
ALTER TABLE "community_report" ADD COLUMN "handled_at" timestamp (3) with time zone;--> statement-breakpoint
CREATE INDEX "report_pending" ON "community_report" USING btree ("created_at") WHERE "community_report"."handled_at" is null;--> statement-breakpoint
ALTER TABLE "community_report" ADD CONSTRAINT "report_resolution" CHECK (("community_report"."handled_at" is null and "community_report"."result" is null) or
    ("community_report"."handled_at" is not null and "community_report"."result" in ('hidden', 'dismissed', 'removed') and "community_report"."result" is not null));
--> statement-breakpoint
UPDATE "community_report" AS r SET "handled_at" = statement_timestamp(),
  "result" = CASE WHEN c."status" = 'hidden' THEN 'hidden' ELSE 'removed' END
FROM "community_comment" AS c WHERE c."id" = r."comment_id" AND c."status" IN ('hidden', 'deleted');
