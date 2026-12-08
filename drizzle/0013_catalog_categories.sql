CREATE TABLE "catalog_category_revision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"active_slot" boolean DEFAULT true NOT NULL,
	"state" text DEFAULT 'editing' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"definitions" jsonb NOT NULL,
	"published_release_id" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalog_category_revision_slot" CHECK ("catalog_category_revision"."active_slot" = true),
	CONSTRAINT "catalog_category_revision_state" CHECK ("catalog_category_revision"."state" in ('editing', 'ready', 'frozen', 'published', 'superseded')),
	CONSTRAINT "catalog_category_revision_version" CHECK ("catalog_category_revision"."version" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "catalog_category_revision_active_unique" ON "catalog_category_revision" USING btree ("active_slot") WHERE "catalog_category_revision"."state" in ('editing', 'ready', 'frozen');
