CREATE TABLE IF NOT EXISTS open_players (
  id TEXT PRIMARY KEY NOT NULL,
  player_token TEXT NOT NULL UNIQUE,
  nickname TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS open_play_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  topic TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_open_play_sessions_expires
  ON open_play_sessions (expires_at);

CREATE TABLE IF NOT EXISTS open_scores (
  id TEXT PRIMARY KEY NOT NULL,
  topic TEXT NOT NULL,
  player_id TEXT NOT NULL REFERENCES open_players(id) ON DELETE CASCADE,
  score INTEGER NOT NULL,
  keys_per_sec REAL NOT NULL,
  accuracy REAL NOT NULL,
  correct_keys INTEGER NOT NULL,
  miss_keys INTEGER NOT NULL,
  completed_words INTEGER NOT NULL,
  week_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_open_scores_topic_week
  ON open_scores (topic, week_key, score DESC);

CREATE INDEX IF NOT EXISTS idx_open_scores_topic_player
  ON open_scores (topic, player_id);
