-- Stage 3: site account lifecycle, session insert guard and one-time admin
-- password setup tokens. Every statement is safe to re-run.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "suspended_at" timestamp;--> statement-breakpoint
ALTER TABLE "user" DROP CONSTRAINT IF EXISTS "user_status";--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_status" CHECK ("status" in ('active', 'suspended'));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_status_created_idx" ON "user" USING btree ("status","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE OR REPLACE FUNCTION "community_session_user_guard"() RETURNS trigger AS $$
DECLARE
	current_status text;
BEGIN
	SELECT "status" INTO current_status FROM "user" WHERE "id" = NEW."user_id" FOR UPDATE;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'community_session_user_missing' USING ERRCODE = '23503';
	END IF;
	IF current_status <> 'active' THEN
		RAISE EXCEPTION 'community_account_suspended' USING ERRCODE = 'P0001';
	END IF;
	RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS "session_user_active_guard" ON "session";--> statement-breakpoint
CREATE TRIGGER "session_user_active_guard"
	BEFORE INSERT ON "session"
	FOR EACH ROW EXECUTE FUNCTION "community_session_user_guard"();--> statement-breakpoint
ALTER TABLE "admin_auth"."user" DROP CONSTRAINT IF EXISTS "admin_user_status";--> statement-breakpoint
ALTER TABLE "admin_auth"."user" ADD CONSTRAINT "admin_user_status" CHECK ("admin_auth"."user"."status" in ('pending_setup', 'active', 'disabled'));--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "admin_password_setup" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"digest" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"consumed_at" timestamp (3) with time zone,
	"revoked_at" timestamp (3) with time zone,
	"created_by" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_password_setup_purpose" CHECK ("admin_password_setup"."purpose" in ('initial', 'reset')),
	CONSTRAINT "admin_password_setup_lifecycle" CHECK ("admin_password_setup"."consumed_at" is null or "admin_password_setup"."revoked_at" is null)
);--> statement-breakpoint
ALTER TABLE "admin_password_setup" DROP CONSTRAINT IF EXISTS "admin_password_setup_user_id_admin_auth_user_id_fk";--> statement-breakpoint
ALTER TABLE "admin_password_setup" ADD CONSTRAINT "admin_password_setup_user_id_admin_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "admin_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_password_setup" DROP CONSTRAINT IF EXISTS "admin_password_setup_created_by_admin_auth_user_id_fk";--> statement-breakpoint
ALTER TABLE "admin_password_setup" ADD CONSTRAINT "admin_password_setup_created_by_admin_auth_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "admin_auth"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "admin_password_setup_digest_unique" ON "admin_password_setup" USING btree ("digest");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "admin_password_setup_open_unique" ON "admin_password_setup" USING btree ("user_id") WHERE "admin_password_setup"."consumed_at" is null and "admin_password_setup"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "admin_password_setup_user_idx" ON "admin_password_setup" USING btree ("user_id","created_at" DESC NULLS LAST);
