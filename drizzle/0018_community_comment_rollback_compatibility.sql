ALTER TABLE "community_comment" ALTER COLUMN "status" SET DEFAULT 'visible';--> statement-breakpoint
CREATE FUNCTION "public"."guard_community_comment_review"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF OLD.status IN ('pending', 'rejected') AND NEW.status IN ('visible', 'hidden') AND NOT (
    OLD.status = 'pending' AND NEW.status = 'visible' AND
    coalesce(current_setting('dsh_picks.approved_comment', true), '') = OLD.id::text || ':' || OLD.revision::text
  ) THEN
    RAISE EXCEPTION 'COMMENT_REVIEW_CONFLICT' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "community_comment_review_guard"
  BEFORE UPDATE OF "status" ON "public"."community_comment"
  FOR EACH ROW EXECUTE FUNCTION "public"."guard_community_comment_review"();
