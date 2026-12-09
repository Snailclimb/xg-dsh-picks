ALTER TABLE "user" ADD COLUMN "approved_nickname" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "requested_nickname" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "nickname_request_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "user_pending_nickname_idx" ON "user" USING btree ("nickname_request_id") WHERE "user"."nickname_request_id" is not null;--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_pending_nickname" CHECK ("user"."nickname_request_id" is null or "user"."requested_nickname" is not null);
--> statement-breakpoint
-- Existing custom names have no approval record. Keep the original value for rollback.
UPDATE "user" SET "requested_nickname" = "profile_name", "nickname_request_id" = gen_random_uuid()
WHERE "profile_name" IS NOT NULL;
