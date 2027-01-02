-- Independent exports. Nothing here updates an issued share or a recording.
CREATE TABLE client_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recording_id uuid NOT NULL REFERENCES media_objects(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'rendering' CHECK (state IN ('rendering','draft','live','failed','revoked')),
  recipient text,
  feedback boolean NOT NULL,
  settings jsonb NOT NULL,
  result jsonb,
  CHECK (recipient IS NOT NULL OR NOT feedback)
);
CREATE INDEX delivery_recording ON client_deliveries(recording_id,created_at);
CREATE TABLE delivery_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES client_deliveries(id) ON DELETE CASCADE,
  proof text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  verified boolean NOT NULL DEFAULT false
);
CREATE INDEX delivery_access_idx ON delivery_access(delivery_id,expires_at);
CREATE TABLE delivery_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES client_deliveries(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES delivery_messages(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  from_owner boolean NOT NULL,
  at_sec double precision NOT NULL CHECK (at_sec >= 0),
  body text NOT NULL
);
CREATE INDEX delivery_thread ON delivery_messages(delivery_id,created_at);
ALTER TABLE client_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON client_deliveries, delivery_access, delivery_messages FROM anon, authenticated;
