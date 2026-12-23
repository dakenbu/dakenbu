-- Only sessions that span a pack edit need a copy of their original prompts.
-- Expired sessions are deleted by the existing cleanup job.
CREATE TABLE IF NOT EXISTS play_session_words (
  session_id TEXT PRIMARY KEY NOT NULL REFERENCES play_sessions(id) ON DELETE CASCADE,
  words_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_play_sessions_active_pack
  ON play_sessions(pack_id, expires_at) WHERE consumed = 0;

-- A successful save records its version before changing any word rows.
ALTER TABLE word_packs ADD COLUMN edit_version TEXT NOT NULL DEFAULT '';
