-- Live call partner, rung 1: what the partner noticed on a call, shown in the
-- desktop Partner tab, plus one heartbeat row per call for the "listening"
-- indicator. Written by an agent through MCP, read by the note's owner.
CREATE TABLE IF NOT EXISTS "partner_sessions" (
  "media_object_id" uuid PRIMARY KEY REFERENCES "media_objects"("id") ON DELETE cascade,
  "owner_id" uuid NOT NULL,
  "playbook" text NOT NULL,
  "last_seq" bigint DEFAULT 0 NOT NULL,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "partner_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "media_object_id" uuid NOT NULL REFERENCES "media_objects"("id") ON DELETE cascade,
  "owner_id" uuid NOT NULL,
  "client_key" text NOT NULL,
  "lane" text NOT NULL,
  "status" text DEFAULT 'open' NOT NULL,
  "title" text NOT NULL,
  "detail" text,
  "source_label" text,
  "source_url" text,
  "evidence" text,
  "at_sec" double precision,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "partner_events_lane_check" CHECK ("lane" IN ('heard', 'facts', 'ideas')),
  CONSTRAINT "partner_events_status_check" CHECK ("status" IN ('open', 'cancelled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "partner_events_media_key_idx"
  ON "partner_events" USING btree ("media_object_id", "client_key");
--> statement-breakpoint
ALTER TABLE "partner_sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "partner_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'partner_sessions' AND policyname = 'partner_sessions_no_role_access') THEN
    CREATE POLICY "partner_sessions_no_role_access" ON "partner_sessions"
      AS PERMISSIVE FOR ALL TO authenticated, anon USING (false) WITH CHECK (false);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'partner_events' AND policyname = 'partner_events_no_role_access') THEN
    CREATE POLICY "partner_events_no_role_access" ON "partner_events"
      AS PERMISSIVE FOR ALL TO authenticated, anon USING (false) WITH CHECK (false);
  END IF;
END $$;
