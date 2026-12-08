CREATE TABLE "community_plugin_list_item" (
	"list_id" uuid NOT NULL,
	"plugin_id" varchar(120) NOT NULL,
	"position" integer NOT NULL,
	"note" varchar(100) NOT NULL,
	CONSTRAINT "community_plugin_list_item_list_id_plugin_id_pk" PRIMARY KEY("list_id","plugin_id"),
	CONSTRAINT "plugin_list_item_position" UNIQUE("list_id","position")
);
--> statement-breakpoint
CREATE TABLE "community_plugin_list" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"title" varchar(80) NOT NULL,
	"share_token" uuid,
	"revision" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "community_plugin_list_share_token_unique" UNIQUE("share_token")
);
--> statement-breakpoint
ALTER TABLE "community_plugin_list_item" ADD CONSTRAINT "community_plugin_list_item_list_id_community_plugin_list_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."community_plugin_list"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_plugin_list" ADD CONSTRAINT "community_plugin_list_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "plugin_list_item_plugin" ON "community_plugin_list_item" USING btree ("plugin_id");--> statement-breakpoint
CREATE INDEX "plugin_list_owner" ON "community_plugin_list" USING btree ("owner_id");
--> statement-breakpoint
CREATE TRIGGER guard_erased_plugin_list_item BEFORE INSERT OR UPDATE OF plugin_id ON community_plugin_list_item
FOR EACH ROW EXECUTE FUNCTION guard_erased_catalog_identity('plugin', 'plugin_id');
