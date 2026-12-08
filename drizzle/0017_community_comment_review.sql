ALTER TYPE "public"."community_comment_status" ADD VALUE 'pending';--> statement-breakpoint
ALTER TYPE "public"."community_comment_status" ADD VALUE 'rejected';--> statement-breakpoint
ALTER TYPE "public"."community_moderation_action" ADD VALUE 'approve';--> statement-breakpoint
ALTER TYPE "public"."community_moderation_action" ADD VALUE 'reject';--> statement-breakpoint
ALTER TABLE "community_comment" ALTER COLUMN "status" DROP DEFAULT;
