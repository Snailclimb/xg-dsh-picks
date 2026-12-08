CREATE TABLE "catalog_erased_identity" (
	"digest" text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE FUNCTION guard_erased_catalog_identity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  position integer := 0;
  identifier text;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(1145811764);
  WHILE position < TG_NARGS LOOP
    identifier := to_jsonb(NEW) ->> TG_ARGV[position + 1];
    IF identifier IS NOT NULL AND EXISTS (
      SELECT 1 FROM catalog_erased_identity WHERE digest =
        encode(sha256(convert_to(TG_ARGV[position] || ':' || identifier, 'UTF8')), 'hex')
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'CATALOG_IDENTITY_ERASED';
    END IF;
    position := position + 2;
  END LOOP;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER guard_erased_plugin BEFORE INSERT ON catalog_plugin FOR EACH ROW
EXECUTE FUNCTION guard_erased_catalog_identity('plugin', 'id');
--> statement-breakpoint
CREATE TRIGGER guard_erased_candidate BEFORE INSERT OR UPDATE OF identity_key, plugin_id ON catalog_candidate FOR EACH ROW
EXECUTE FUNCTION guard_erased_catalog_identity('candidate', 'candidate_id', 'identity', 'identity_key', 'plugin', 'plugin_id');
--> statement-breakpoint
CREATE TRIGGER guard_erased_rating BEFORE INSERT ON community_rating FOR EACH ROW
EXECUTE FUNCTION guard_erased_catalog_identity('plugin', 'plugin_id');
--> statement-breakpoint
CREATE TRIGGER guard_erased_comment BEFORE INSERT ON community_comment FOR EACH ROW
EXECUTE FUNCTION guard_erased_catalog_identity('plugin', 'plugin_id');
--> statement-breakpoint
CREATE TRIGGER guard_erased_favorite BEFORE INSERT ON community_favorite FOR EACH ROW
EXECUTE FUNCTION guard_erased_catalog_identity('plugin', 'plugin_id');
--> statement-breakpoint
CREATE TRIGGER guard_erased_read BEFORE INSERT ON community_read FOR EACH ROW
EXECUTE FUNCTION guard_erased_catalog_identity('plugin', 'plugin_id');
--> statement-breakpoint
CREATE TRIGGER guard_erased_update BEFORE INSERT ON community_plugin_update FOR EACH ROW
EXECUTE FUNCTION guard_erased_catalog_identity('plugin', 'plugin_id');
--> statement-breakpoint
CREATE TRIGGER guard_erased_feedback BEFORE INSERT ON feedback FOR EACH ROW
EXECUTE FUNCTION guard_erased_catalog_identity('plugin', 'plugin_id');
