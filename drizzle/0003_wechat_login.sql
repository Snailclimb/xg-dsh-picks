CREATE TABLE "wechat_browser" (
	"key" text PRIMARY KEY NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"transition_id" uuid,
	"transition_until" timestamp (3) with time zone,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wechat_challenge" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"purpose" text NOT NULL,
	"app_id" text NOT NULL,
	"browser_key" text NOT NULL,
	"generation" integer NOT NULL,
	"secret_hash" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"owner_id" uuid,
	"session_id" uuid,
	"destination" text NOT NULL,
	"phrase_hash" text,
	"open_id" text,
	"confirmation_hash" text,
	"pkce_verifier" text,
	"status" text DEFAULT 'pending' NOT NULL,
	CONSTRAINT "wechat_challenge_purpose" CHECK (("wechat_challenge"."purpose" = 'login' and "wechat_challenge"."owner_id" is null and "wechat_challenge"."session_id" is null)
    or ("wechat_challenge"."purpose" in ('link', 'github') and "wechat_challenge"."owner_id" is not null and "wechat_challenge"."session_id" is not null)),
	CONSTRAINT "wechat_challenge_status" CHECK ("wechat_challenge"."status" in ('pending', 'confirmed', 'cancelled', 'consumed'))
);
--> statement-breakpoint
CREATE TABLE "wechat_delivery" (
	"key" text PRIMARY KEY NOT NULL,
	"reply" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wechat_identity" (
	"app_id" text NOT NULL,
	"open_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "wechat_identity_app_id_open_id_pk" PRIMARY KEY("app_id","open_id"),
	CONSTRAINT "wechat_user_app_unique" UNIQUE("user_id","app_id")
);
--> statement-breakpoint
CREATE TABLE "wechat_limit" (
	"key" text PRIMARY KEY NOT NULL,
	"count" integer NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wechat_challenge" ADD CONSTRAINT "wechat_challenge_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wechat_identity" ADD CONSTRAINT "wechat_identity_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wechat_browser_updated" ON "wechat_browser" USING btree ("updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "wechat_active_phrase_unique" ON "wechat_challenge" USING btree ("app_id","phrase_hash") WHERE "wechat_challenge"."status" in ('pending', 'confirmed');--> statement-breakpoint
CREATE INDEX "wechat_challenge_expiration" ON "wechat_challenge" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "wechat_delivery_age" ON "wechat_delivery" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "wechat_limit_age" ON "wechat_limit" USING btree ("started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "github_identity_unique" ON "account" USING btree ("account_id") WHERE "account"."provider_id" = 'github';--> statement-breakpoint
CREATE UNIQUE INDEX "github_user_unique" ON "account" USING btree ("user_id") WHERE "account"."provider_id" = 'github';