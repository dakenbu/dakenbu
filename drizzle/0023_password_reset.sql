-- Existing email verification status is unknown. Keep existing logins at generation zero.
ALTER TABLE users ADD COLUMN email_verified_at INTEGER;
ALTER TABLE users ADD COLUMN login_generation INTEGER NOT NULL DEFAULT 0;

CREATE TABLE password_reset_links (
  token_hash TEXT PRIMARY KEY NOT NULL,
  -- NULL for an ineligible request. No identity is attached later.
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  operation_id TEXT
);
CREATE INDEX idx_password_reset_user ON password_reset_links(user_id);
CREATE INDEX idx_password_reset_expiry ON password_reset_links(expires_at);

-- Independent of link consumption, registration and account deletion.
CREATE TABLE password_reset_requests (
  request_id TEXT PRIMARY KEY NOT NULL,
  address_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_password_reset_address ON password_reset_requests(address_hash, created_at);
CREATE INDEX idx_password_reset_request_time ON password_reset_requests(created_at);
