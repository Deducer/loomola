ALTER TABLE user_preferences ADD COLUMN notify_completion boolean NOT NULL DEFAULT false;

CREATE TABLE playback_visits (
 id uuid PRIMARY KEY,
 recording_id uuid NOT NULL REFERENCES media_objects(id) ON DELETE CASCADE,
 delivery_id uuid REFERENCES client_deliveries(id) ON DELETE CASCADE,
 viewer text NOT NULL,
 sequence integer NOT NULL,
 started_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 ranges jsonb NOT NULL,
 start_sec double precision NOT NULL,
 end_sec double precision NOT NULL,
 position double precision NOT NULL,
 seconds double precision NOT NULL,
 elapsed double precision NOT NULL,
 clicks integer NOT NULL,
 completed boolean NOT NULL DEFAULT false
);
CREATE INDEX visits_by_recording ON playback_visits(recording_id,updated_at);
CREATE INDEX visits_by_copy ON playback_visits(delivery_id,viewer);
ALTER TABLE playback_visits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON playback_visits FROM anon, authenticated;
