-- Action item review: one row per item with a review state, so the meeting
-- note is where items are approved, edited and finalised. ai_outputs.action_items
-- stays as the pipeline's raw output.
CREATE TABLE IF NOT EXISTS "action_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "media_object_id" uuid NOT NULL REFERENCES "media_objects"("id") ON DELETE cascade,
  "owner_id" uuid NOT NULL,
  "position" integer DEFAULT 0 NOT NULL,
  "text" text NOT NULL,
  "timestamp_sec" double precision,
  "origin" text DEFAULT 'ai' NOT NULL,
  "state" text DEFAULT 'suggested' NOT NULL,
  "kind" text,
  "assignee_person_id" uuid REFERENCES "people"("id") ON DELETE set null,
  "assignee_label" text,
  "is_mine" boolean,
  "project" text,
  "due_on" date,
  "edited_at" timestamp with time zone,
  "external_ref" text,
  "external_url" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "action_items_origin_check" CHECK ("origin" IN ('ai', 'live', 'manual')),
  CONSTRAINT "action_items_state_check" CHECK ("state" IN ('suggested', 'approved', 'rejected'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "action_items_media_idx" ON "action_items" USING btree ("media_object_id", "position");
--> statement-breakpoint
ALTER TABLE "media_objects" ADD COLUMN IF NOT EXISTS "actions_finalized_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "action_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'action_items' AND policyname = 'action_items_no_role_access') THEN
    CREATE POLICY "action_items_no_role_access" ON "action_items"
      AS PERMISSIVE FOR ALL TO authenticated, anon USING (false) WITH CHECK (false);
  END IF;
END $$;
-- Existing meetings are not copied in: they keep their read-only list (Ian, 2026-12-10).
