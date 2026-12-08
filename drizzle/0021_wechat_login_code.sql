CREATE TABLE IF NOT EXISTS "wechat_login_code" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"open_id" text,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "wechat_login_code_sender" UNIQUE("app_id","open_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wechat_login_code_expiry" ON "wechat_login_code" USING btree ("expires_at");