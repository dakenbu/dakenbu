-- One anonymous row per visible home/demo page, never linked to users or rooms.
CREATE TABLE IF NOT EXISTS home_visits (
  id TEXT PRIMARY KEY NOT NULL,
  created_at INTEGER NOT NULL,
  device TEXT NOT NULL CHECK (device IN ('desktop', 'mobile')),
  source TEXT NOT NULL CHECK (source IN ('direct', 'x', 'search', 'chat', 'internal', 'other')),
  stage INTEGER NOT NULL DEFAULT 0 CHECK (stage IN (0, 1, 2))
);

CREATE INDEX IF NOT EXISTS idx_home_visits_created ON home_visits(created_at);
CREATE INDEX IF NOT EXISTS idx_room_members_created ON room_members(created_at);
CREATE INDEX IF NOT EXISTS idx_scores_created ON scores(created_at);
CREATE INDEX IF NOT EXISTS idx_scores_room_created ON scores(room_id, created_at);
CREATE INDEX IF NOT EXISTS idx_scores_member_created ON scores(member_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_member_started ON play_sessions(member_id, started_at);
