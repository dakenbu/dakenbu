-- Order nickname changes within one membership, including A -> B -> A.
-- Existing participants and new ones both start at revision zero.
ALTER TABLE room_members ADD COLUMN nickname_revision INTEGER NOT NULL DEFAULT 0;
