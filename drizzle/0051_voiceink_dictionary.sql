-- Server-only snapshot. Hand-edited terms remain in dictionary_terms.
CREATE TABLE voiceink_dictionaries (
  owner_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  words jsonb NOT NULL,
  corrections jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE voiceink_dictionaries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON voiceink_dictionaries FROM PUBLIC;
