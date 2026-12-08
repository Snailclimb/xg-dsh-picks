CREATE SCHEMA "admin_auth";
--> statement-breakpoint
CREATE TABLE "admin_auth"."account" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp (3) with time zone,
	"refresh_token_expires_at" timestamp (3) with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin_audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"occurred_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"actor_name" text,
	"action" text NOT NULL,
	"target_type" text,
	"target_id" text,
	"result" text NOT NULL,
	"reason" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "admin_audit_actor_type" CHECK ("admin_audit_log"."actor_type" in ('admin', 'editor', 'cli', 'system')),
	CONSTRAINT "admin_audit_result" CHECK ("admin_audit_log"."result" in ('success', 'failure'))
);
--> statement-breakpoint
CREATE TABLE "admin_auth"."rate_limit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"count" integer NOT NULL,
	"last_request" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin_role_guard" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_role_guard_singleton" CHECK ("admin_role_guard"."id" = true)
);
--> statement-breakpoint
CREATE TABLE "admin_auth"."session" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"token" text NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" uuid NOT NULL,
	"last_seen_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin_auth"."user" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"username" text NOT NULL,
	"role" text DEFAULT 'editor' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_login_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_user_role" CHECK ("admin_auth"."user"."role" in ('admin', 'editor')),
	CONSTRAINT "admin_user_status" CHECK ("admin_auth"."user"."status" in ('active', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "admin_auth"."verification" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "admin_auth"."account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "admin_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_auth"."session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "admin_auth"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_account_user_idx" ON "admin_auth"."account" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "admin_account_credential_unique" ON "admin_auth"."account" USING btree ("user_id") WHERE "admin_auth"."account"."provider_id" = 'credential';--> statement-breakpoint
CREATE INDEX "admin_audit_occurred_idx" ON "admin_audit_log" USING btree ("occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "admin_audit_actor_idx" ON "admin_audit_log" USING btree ("actor_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "admin_audit_action_idx" ON "admin_audit_log" USING btree ("action","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "admin_rate_limit_key_unique" ON "admin_auth"."rate_limit" USING btree ("key");--> statement-breakpoint
CREATE INDEX "admin_rate_limit_seen_idx" ON "admin_auth"."rate_limit" USING btree ("last_request");--> statement-breakpoint
CREATE UNIQUE INDEX "admin_session_token_unique" ON "admin_auth"."session" USING btree ("token");--> statement-breakpoint
CREATE INDEX "admin_session_user_idx" ON "admin_auth"."session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "admin_session_expiry_idx" ON "admin_auth"."session" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "admin_session_seen_idx" ON "admin_auth"."session" USING btree ("last_seen_at");--> statement-breakpoint
CREATE UNIQUE INDEX "admin_user_email_unique" ON "admin_auth"."user" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "admin_user_username_unique" ON "admin_auth"."user" USING btree ("username");--> statement-breakpoint
CREATE INDEX "admin_verification_identifier_idx" ON "admin_auth"."verification" USING btree ("identifier");--> statement-breakpoint
CREATE OR REPLACE FUNCTION "admin_audit_log_append_only"() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION 'admin_audit_log is append-only';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "admin_audit_log_no_update_delete"
	BEFORE UPDATE OR DELETE ON "admin_audit_log"
	FOR EACH ROW EXECUTE FUNCTION "admin_audit_log_append_only"();--> statement-breakpoint
CREATE TRIGGER "admin_audit_log_no_truncate"
	BEFORE TRUNCATE ON "admin_audit_log"
	FOR EACH STATEMENT EXECUTE FUNCTION "admin_audit_log_append_only"();