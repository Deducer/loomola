-- Live call partner, phase 0: caption lines pushed by the desktop app while
-- a note records, so an agent can read a call in progress. Append-only.
-- "seq" orders the feed; "client_key" makes a retried push a no-op.
CREATE TABLE IF NOT EXISTS "live_caption_lines" (
  "seq" bigserial PRIMARY KEY,
  "media_object_id" uuid NOT NULL REFERENCES "media_objects"("id") ON DELETE cascade,
  "owner_id" uuid NOT NULL,
  "client_key" text NOT NULL,
  "source" text NOT NULL,
  "speaker" integer,
  "text" text NOT NULL,
  "start_sec" double precision NOT NULL,
  "end_sec" double precision NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "live_caption_lines_source_check" CHECK ("source" IN ('mic', 'system'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "live_caption_lines_media_key_idx"
  ON "live_caption_lines" USING btree ("media_object_id", "client_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "live_caption_lines_owner_created_idx"
  ON "live_caption_lines" USING btree ("owner_id", "created_at");
--> statement-breakpoint
ALTER TABLE "live_caption_lines" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Server-only: the app reaches this table through its own connection.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'live_caption_lines'
      AND policyname = 'live_caption_lines_no_role_access'
  ) THEN
    CREATE POLICY "live_caption_lines_no_role_access" ON "live_caption_lines"
      AS PERMISSIVE FOR ALL TO authenticated, anon
      USING (false)
      WITH CHECK (false);
  END IF;
END $$;
