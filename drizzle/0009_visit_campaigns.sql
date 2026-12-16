-- A link identifies a public page and a publication, never a visitor.
CREATE TABLE visit_campaigns (
  code TEXT PRIMARY KEY NOT NULL CHECK (length(code) = 16),
  page TEXT NOT NULL CHECK (page IN ('home', 'quantum', 'physics')),
  starts_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > starts_at)
);
ALTER TABLE home_visits ADD COLUMN campaign TEXT;
CREATE INDEX idx_home_visits_campaign_created ON home_visits(campaign, created_at) WHERE campaign IS NOT NULL;
