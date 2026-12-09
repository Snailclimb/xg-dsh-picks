ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "public_id" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "profile_public" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "user_public_id_idx" ON "user" USING btree ("public_id") WHERE "user"."public_id" is not null;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.user'::regclass AND conname = 'user_public_profile_id'
  ) THEN
    ALTER TABLE "user" ADD CONSTRAINT "user_public_profile_id" CHECK (not "user"."profile_public" or "user"."public_id" is not null);
  END IF;
END;
$$;
