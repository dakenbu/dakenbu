-- Only login-backed live access is registered here. A NULL user invalidates
-- the login, including a ticket request still in flight when logout commits.
CREATE TABLE IF NOT EXISTS room_live_logins (
  login_key TEXT PRIMARY KEY NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_room_live_logins_user ON room_live_logins(user_id);
CREATE INDEX IF NOT EXISTS idx_room_live_logins_expiry ON room_live_logins(expires_at);

CREATE TABLE IF NOT EXISTS room_live_connections (
  login_key TEXT NOT NULL REFERENCES room_live_logins(login_key) ON DELETE CASCADE,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  PRIMARY KEY (login_key, room_id)
);
CREATE INDEX IF NOT EXISTS idx_room_live_connections_room ON room_live_connections(room_id);
