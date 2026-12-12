CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT,
  google_sub TEXT UNIQUE,
  plan TEXT NOT NULL DEFAULT 'free',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  passcode_hash TEXT,
  notify_config_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rooms_owner ON rooms(owner_id);

CREATE TABLE IF NOT EXISTS room_webhooks (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL UNIQUE REFERENCES rooms(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  encrypted_url TEXT NOT NULL,
  url_hint TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS word_packs (
  id TEXT PRIMARY KEY,
  room_id TEXT REFERENCES rooms(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'private',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_word_packs_room ON word_packs(room_id);

CREATE TABLE IF NOT EXISTS words (
  id TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL REFERENCES word_packs(id) ON DELETE CASCADE,
  display TEXT NOT NULL,
  reading TEXT NOT NULL,
  hint TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_words_pack ON words(pack_id, sort_order);

CREATE TABLE IF NOT EXISTS room_members (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  anonymous_token TEXT NOT NULL UNIQUE,
  nickname TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_room_members_room ON room_members(room_id);

CREATE TABLE IF NOT EXISTS play_sessions (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES room_members(id) ON DELETE CASCADE,
  pack_id TEXT NOT NULL REFERENCES word_packs(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_play_sessions_room ON play_sessions(room_id);

CREATE TABLE IF NOT EXISTS scores (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES room_members(id) ON DELETE CASCADE,
  pack_id TEXT NOT NULL REFERENCES word_packs(id) ON DELETE CASCADE,
  score INTEGER NOT NULL,
  keys_per_sec REAL NOT NULL,
  accuracy REAL NOT NULL,
  correct_keys INTEGER NOT NULL,
  miss_keys INTEGER NOT NULL,
  completed_words INTEGER NOT NULL,
  week_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scores_room_pack_week ON scores(room_id, pack_id, week_key, score DESC);
CREATE INDEX IF NOT EXISTS idx_scores_room_pack_member ON scores(room_id, pack_id, member_id, score DESC);
CREATE INDEX IF NOT EXISTS idx_scores_room_week ON scores(room_id, week_key);

CREATE TABLE IF NOT EXISTS notification_logs (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  member_id TEXT,
  pack_id TEXT,
  event_type TEXT NOT NULL,
  day_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notif_room_time ON notification_logs(room_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notif_cooldown ON notification_logs(room_id, member_id, pack_id, event_type, day_key);
