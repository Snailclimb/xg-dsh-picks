CREATE TABLE "community_plugin_update" (
	"id" text PRIMARY KEY NOT NULL,
	"plugin_id" varchar(120) NOT NULL,
	"kind" varchar(24) NOT NULL,
	"title" varchar(200) NOT NULL,
	"body" text NOT NULL,
	"source_url" text,
	"published_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"recorded_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_update_kind" CHECK ("community_plugin_update"."kind" in ('version', 'github_release', 'announcement'))
);
--> statement-breakpoint
CREATE TABLE "community_update_delivery" (
	"user_id" uuid NOT NULL,
	"update_id" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_update_delivery_user_id_update_id_pk" PRIMARY KEY("user_id","update_id")
);
--> statement-breakpoint
CREATE TABLE "community_update_sync" (
	"repository" text PRIMARY KEY NOT NULL,
	"next_page" integer DEFAULT 1 NOT NULL,
	"next_attempt_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"last_success_at" timestamp (3) with time zone,
	"error" text,
	CONSTRAINT "update_sync_page_positive" CHECK ("community_update_sync"."next_page" > 0)
);
--> statement-breakpoint
ALTER TABLE "community_update_delivery" ADD CONSTRAINT "community_update_delivery_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_update_delivery" ADD CONSTRAINT "community_update_delivery_update_id_community_plugin_update_id_fk" FOREIGN KEY ("update_id") REFERENCES "public"."community_plugin_update"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "plugin_update_history" ON "community_plugin_update" USING btree ("plugin_id","published_at" DESC NULLS LAST,"id" DESC NULLS LAST);