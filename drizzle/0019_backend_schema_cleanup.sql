LOCK TABLE "public"."catalog_job" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public"."catalog_job") THEN
    RAISE EXCEPTION 'catalog_job contains rows. Review them before removing the unused table.';
  END IF;
END
$$;--> statement-breakpoint
DROP TABLE "public"."catalog_job";--> statement-breakpoint
DROP INDEX "admin_auth"."admin_session_seen_idx";--> statement-breakpoint
DROP INDEX "catalog_review_candidate_idx";--> statement-breakpoint
CREATE INDEX "comment_root_lookup" ON "community_comment" USING btree ("root_id","plugin_id");--> statement-breakpoint
CREATE INDEX "comment_reply_to_lookup" ON "community_comment" USING btree ("reply_to_id");--> statement-breakpoint
CREATE INDEX "comment_review_queue" ON "community_comment" USING btree ("status","updated_at","id");--> statement-breakpoint
CREATE INDEX "favorite_plugin" ON "community_favorite" USING btree ("plugin_id");--> statement-breakpoint
CREATE INDEX "notification_read_event" ON "community_notification_read" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "report_user_activity" ON "community_report" USING btree ("user_id","created_at" DESC NULLS FIRST,"comment_id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "update_delivery_update" ON "community_update_delivery" USING btree ("update_id");--> statement-breakpoint
CREATE INDEX "catalog_candidate_updated_idx" ON "catalog_candidate" USING btree ("updated_at" DESC NULLS FIRST,"candidate_id" DESC NULLS FIRST);
