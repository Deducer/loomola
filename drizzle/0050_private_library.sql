-- An opaque, optional grouping for individually published, named copies.
-- No backfill. Existing links do not join a collection.
ALTER TABLE client_deliveries ADD COLUMN library_id uuid;
ALTER TABLE client_deliveries ADD CONSTRAINT library_requires_recipient
  CHECK (library_id IS NULL OR recipient IS NOT NULL);
CREATE INDEX library_members ON client_deliveries(library_id) WHERE library_id IS NOT NULL;
