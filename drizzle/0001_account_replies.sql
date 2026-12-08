CREATE TABLE "community_favorite" (
	"user_id" uuid NOT NULL,
	"plugin_id" varchar(120) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_favorite_user_id_plugin_id_pk" PRIMARY KEY("user_id","plugin_id")
);
--> statement-breakpoint
ALTER TABLE "community_comment" ADD COLUMN "root_id" uuid;--> statement-breakpoint
ALTER TABLE "community_comment" ADD COLUMN "reply_to_id" uuid;--> statement-breakpoint
ALTER TABLE "community_favorite" ADD CONSTRAINT "community_favorite_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "favorite_user_activity" ON "community_favorite" USING btree ("user_id","created_at" DESC NULLS LAST,"plugin_id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "community_comment" ADD CONSTRAINT "comment_id_plugin_unique" UNIQUE("id","plugin_id");--> statement-breakpoint
ALTER TABLE "community_comment" ADD CONSTRAINT "comment_root_plugin_fk" FOREIGN KEY ("root_id","plugin_id") REFERENCES "public"."community_comment"("id","plugin_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_comment" ADD CONSTRAINT "comment_reply_to_plugin_fk" FOREIGN KEY ("reply_to_id") REFERENCES "public"."community_comment"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comment_root_feed" ON "community_comment" USING btree ("plugin_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "community_comment"."root_id" is null;--> statement-breakpoint
CREATE INDEX "comment_reply_feed" ON "community_comment" USING btree ("root_id","created_at","id") WHERE "community_comment"."status" = 'visible';--> statement-breakpoint
CREATE INDEX "comment_user_activity" ON "community_comment" USING btree ("user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "rating_user_activity" ON "community_rating" USING btree ("user_id","updated_at" DESC NULLS LAST,"plugin_id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "community_comment" ADD CONSTRAINT "comment_root_relation" CHECK (("community_comment"."root_id" is not null or "community_comment"."reply_to_id" is null) and "community_comment"."id" is distinct from "community_comment"."root_id" and "community_comment"."id" is distinct from "community_comment"."reply_to_id");