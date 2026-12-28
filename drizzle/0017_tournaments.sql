-- The caller's login, its exact expiry and ownership of all paused rooms
-- are checked once. This guard exists only inside the withdrawal batch.
CREATE TABLE IF NOT EXISTS account_withdrawal_guard (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL
);

-- All timestamps are Unix milliseconds. The owner is the only durable user link.
CREATE TABLE IF NOT EXISTS tournaments (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  recovery_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  organizer_name TEXT NOT NULL,
  scheduled_at INTEGER,
  login_required INTEGER NOT NULL CHECK (login_required IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1,
  list_version INTEGER NOT NULL DEFAULT 1,
  generation INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  opened_at INTEGER,
  ended_at INTEGER,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tournaments_owner ON tournaments(owner_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_tournaments_expiry ON tournaments(expires_at);
CREATE INDEX IF NOT EXISTS idx_tournaments_active ON tournaments(opened_at) WHERE ended_at IS NULL;

-- A released reservation must not allow the same request to open another match.
CREATE TABLE IF NOT EXISTS tournament_open_operations (
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  PRIMARY KEY (tournament_id, operation_id)
);

-- One row holds the entire official result. There is no table of staged scores.
CREATE TABLE IF NOT EXISTS tournament_matches (
  id TEXT PRIMARY KEY NOT NULL,
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  settings_json TEXT NOT NULL CHECK (json_valid(settings_json)),
  signup_ms INTEGER NOT NULL,
  player_count INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  generation INTEGER,
  opened_at INTEGER,
  start_deadline INTEGER,
  published_at INTEGER,
  closed_at INTEGER,
  outcome TEXT CHECK (outcome IN ('unplayed','expired','cancelled','void','completed')),
  reason TEXT,
  result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
  close_operation TEXT,
  CHECK ((outcome IS 'completed') = (result_json IS NOT NULL)),
  CHECK (closed_at IS NULL OR outcome IS NOT NULL),
  UNIQUE(tournament_id, generation)
);
CREATE INDEX IF NOT EXISTS idx_tournament_matches_order ON tournament_matches(tournament_id, position);

-- At most one reservation or open room per tournament. Erase on release or close.
CREATE TABLE IF NOT EXISTS tournament_rooms (
  tournament_id TEXT PRIMARY KEY NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  match_id TEXT NOT NULL UNIQUE REFERENCES tournament_matches(id) ON DELETE NO ACTION,
  generation INTEGER NOT NULL,
  version INTEGER NOT NULL,
  match_version INTEGER NOT NULL,
  open_operation TEXT NOT NULL UNIQUE,
  reserved_until INTEGER NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('opening','lobby','playing','break','saving','failed','published')),
  control_generation INTEGER NOT NULL DEFAULT 1,
  control_operation TEXT,
  login_key TEXT,
  proof_hash TEXT,
  login_expires INTEGER,
  presence_seq INTEGER NOT NULL DEFAULT 0,
  absent_at INTEGER,
  room_deadline INTEGER,
  started_at INTEGER,
  owner_plays INTEGER,
  roster_version INTEGER,
  connection_version INTEGER,
  progress_seq INTEGER NOT NULL DEFAULT 0,
  progress_operation TEXT,
  attempt INTEGER NOT NULL DEFAULT 0,
  check_at INTEGER,
  choice INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_tournament_rooms_login ON tournament_rooms(login_key);
CREATE INDEX IF NOT EXISTS idx_tournament_rooms_expiry ON tournament_rooms(reserved_until) WHERE phase='opening';

CREATE TABLE IF NOT EXISTS tournament_connections (
  tournament_id TEXT NOT NULL REFERENCES tournament_rooms(tournament_id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  login_key TEXT NOT NULL REFERENCES room_live_logins(login_key) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (tournament_id, generation, login_key)
);
CREATE INDEX IF NOT EXISTS idx_tournament_connections_login ON tournament_connections(login_key);

-- Pending logout deliveries and erasure acknowledgements must survive account deletion.
CREATE TABLE IF NOT EXISTS tournament_revocations (
  tournament_id TEXT NOT NULL REFERENCES tournament_rooms(tournament_id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  login_key TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (tournament_id, generation, login_key)
);
CREATE TABLE IF NOT EXISTS tournament_erasures (
  tournament_id TEXT PRIMARY KEY NOT NULL,
  generation INTEGER NOT NULL,
  erase_by INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tournament_erasures_deadline ON tournament_erasures(erase_by);

-- The cursor remains even after the last outbox entry is transferred or redacted.
CREATE TABLE IF NOT EXISTS tournament_recovery_cursor (
  id INTEGER PRIMARY KEY CHECK (id=1),
  seq INTEGER NOT NULL
);
INSERT OR IGNORE INTO tournament_recovery_cursor(id,seq) VALUES(1,0);
CREATE TABLE IF NOT EXISTS tournament_recovery_outbox (
  seq INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('open','delete','withdraw','gap')),
  recovery_key TEXT,
  at INTEGER NOT NULL,
  expires_at INTEGER,
  erase_by INTEGER,
  CHECK ((kind='gap') = (recovery_key IS NULL)),
  UNIQUE(recovery_key, kind)
);
CREATE INDEX IF NOT EXISTS idx_tournament_recovery_deadline ON tournament_recovery_outbox(erase_by);
