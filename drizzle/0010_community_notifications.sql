CREATE TABLE "community_like" (
	"user_id" uuid NOT NULL,
	"target" varchar(160) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_like_user_id_target_pk" PRIMARY KEY("user_id","target")
);
--> statement-breakpoint
CREATE TABLE "community_read" (
	"plugin_id" varchar(120) NOT NULL,
	"visitor" varchar(64) NOT NULL,
	"day" varchar(10) NOT NULL,
	CONSTRAINT "community_read_plugin_id_visitor_day_pk" PRIMARY KEY("plugin_id","visitor","day")
);
--> statement-breakpoint
CREATE TABLE "community_notification_read" (
	"user_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_notification_read_user_id_event_id_pk" PRIMARY KEY("user_id","event_id")
);
--> statement-breakpoint
ALTER TABLE "community_like" ADD CONSTRAINT "community_like_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_notification_read" ADD CONSTRAINT "community_notification_read_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_like_target" ON "community_like" USING btree ("target");