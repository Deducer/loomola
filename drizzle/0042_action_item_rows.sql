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
--> statement-breakpoint
-- Existing audio notes: copy their items in as suggestions. Nothing is marked finalised.
INSERT INTO "action_items" ("media_object_id", "owner_id", "position", "text", "timestamp_sec")
SELECT m."id", m."owner_id", (item.ordinality - 1)::int, left(item.value->>'text', 1000),
       CASE WHEN jsonb_typeof(item.value->'timestamp_sec') = 'number' THEN (item.value->>'timestamp_sec')::double precision END
FROM "ai_outputs" a
JOIN "media_objects" m ON m."id" = a."media_object_id"
CROSS JOIN LATERAL jsonb_array_elements(a."action_items") WITH ORDINALITY AS item(value, ordinality)
WHERE m."type" = 'audio'
  AND jsonb_typeof(a."action_items") = 'array'
  AND coalesce(item.value->>'text', '') <> ''
  AND NOT EXISTS (SELECT 1 FROM "action_items" x WHERE x."media_object_id" = m."id");
