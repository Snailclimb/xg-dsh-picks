ALTER TABLE "community_rating" DROP CONSTRAINT "rating_usage_confirmed";--> statement-breakpoint
ALTER TABLE "community_rating" ALTER COLUMN "used" DROP NOT NULL;
