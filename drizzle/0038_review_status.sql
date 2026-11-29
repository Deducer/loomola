-- Stage 25: owner-set review status on a video (shown on the version
-- switcher, the share page and dashboard cards). Null = no status.
ALTER TABLE "media_objects" ADD COLUMN IF NOT EXISTS "review_status" text;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "media_objects" ADD CONSTRAINT "media_objects_review_status_check"
    CHECK ("review_status" IN ('approved', 'needs_changes'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
