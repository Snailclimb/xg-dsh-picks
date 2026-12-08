-- Serialize these indirect references with catalog erasure, then recheck targets.
CREATE FUNCTION guard_catalog_erasure_indirect_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  plugin_id text;
  comment_key text;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(1145811764);
  IF TG_TABLE_NAME = 'catalog_group_revision' THEN
    IF EXISTS (
      SELECT 1
      FROM jsonb_array_elements_text(coalesce(NEW.fields->'memberIds', '[]') ||
        coalesce(NEW.fields->'standaloneIds', '[]') ||
        jsonb_build_array(NEW.fields->>'parentPluginId')) AS member(id)
      JOIN catalog_erased_identity erasure ON erasure.digest =
        encode(sha256(convert_to('plugin:' || member.id, 'UTF8')), 'hex')
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'CATALOG_IDENTITY_ERASED';
    END IF;
  ELSIF TG_TABLE_NAME = 'community_like' THEN
    IF starts_with(NEW.target, 'plugin:') THEN
      plugin_id := substr(NEW.target, 8);
      IF EXISTS (SELECT 1 FROM catalog_erased_identity WHERE digest =
        encode(sha256(convert_to('plugin:' || plugin_id, 'UTF8')), 'hex')) THEN RETURN NULL; END IF;
    ELSIF starts_with(NEW.target, 'comment:') THEN
      comment_key := substr(NEW.target, 9);
      IF comment_key !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN RETURN NULL; END IF;
      IF NOT EXISTS (SELECT 1 FROM community_comment WHERE id = comment_key::uuid) THEN RETURN NULL; END IF;
    END IF;
  ELSE
    IF NEW.event_id ~ '^(comment|reply|like):' THEN
      comment_key := split_part(NEW.event_id, ':', 2);
      IF comment_key !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN RETURN NULL; END IF;
      IF NOT EXISTS (SELECT 1 FROM community_comment WHERE id = comment_key::uuid) THEN RETURN NULL; END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM community_plugin_update WHERE id = NEW.event_id) THEN
      RETURN NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER guard_erased_group_reference BEFORE INSERT OR UPDATE OF fields ON catalog_group_revision
FOR EACH ROW EXECUTE FUNCTION guard_catalog_erasure_indirect_write();
--> statement-breakpoint
CREATE TRIGGER guard_erased_like_reference BEFORE INSERT ON community_like
FOR EACH ROW EXECUTE FUNCTION guard_catalog_erasure_indirect_write();
--> statement-breakpoint
CREATE TRIGGER guard_erased_receipt_reference BEFORE INSERT ON community_notification_read
FOR EACH ROW EXECUTE FUNCTION guard_catalog_erasure_indirect_write();
