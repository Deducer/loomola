-- Client-facing share page, per recording: when true, visitors get the title
-- and the player only. False keeps every existing link as it is.
ALTER TABLE "media_objects" ADD COLUMN IF NOT EXISTS "client_facing" boolean DEFAULT false NOT NULL;
