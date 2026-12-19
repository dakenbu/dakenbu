-- NULL keeps the read-only API disabled for both existing and new rooms.
ALTER TABLE rooms ADD COLUMN ranking_api_key_hash TEXT;
