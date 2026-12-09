-- Resolve the enum at insert time: a fresh install adds the pending label earlier in the same transaction.
ALTER TABLE "community_comment" ALTER COLUMN "status" SET DEFAULT ('pending'::text)::public.community_comment_status;
--> statement-breakpoint
-- An older writer can edit a published body without sending a new moderation state.
CREATE FUNCTION "public"."queue_changed_comment_body"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.status := 'pending';
  NEW.revision := greatest(NEW.revision, OLD.revision + 1);
  NEW.updated_at := statement_timestamp();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "community_comment_body_review"
  BEFORE UPDATE OF "body" ON "public"."community_comment"
  FOR EACH ROW WHEN (NEW.body IS DISTINCT FROM OLD.body AND NEW.body IS NOT NULL AND NEW.status <> 'deleted')
  EXECUTE FUNCTION "public"."queue_changed_comment_body"();
