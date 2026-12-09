ALTER TABLE "community_plugin_list" ADD COLUMN IF NOT EXISTS "listed_on_profile" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "profile_show_favorites" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.community_plugin_list'::regclass AND conname = 'plugin_list_profile_requires_share'
  ) THEN
    ALTER TABLE "community_plugin_list" ADD CONSTRAINT "plugin_list_profile_requires_share" CHECK (not "community_plugin_list"."listed_on_profile" or "community_plugin_list"."share_token" is not null);
  END IF;
END;
$$;
