CREATE TABLE IF NOT EXISTS pending_registrations (
  token_hash TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pending_registrations_email
  ON pending_registrations (email);

CREATE INDEX IF NOT EXISTS idx_pending_registrations_expires
  ON pending_registrations (expires_at);
