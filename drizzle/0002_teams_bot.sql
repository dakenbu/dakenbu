-- Support Microsoft Teams Bot App linking codes and channel target lookup
ALTER TABLE room_webhooks ADD COLUMN external_target_id TEXT;
CREATE INDEX IF NOT EXISTS idx_room_webhooks_external_target ON room_webhooks(external_target_id);

CREATE TABLE IF NOT EXISTS teams_link_codes (
  code TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_teams_link_codes_room_id ON teams_link_codes(room_id);
