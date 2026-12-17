-- Course membership is checked against the shared catalog by the Worker.
-- Constrain identifier syntax here so adding a course needs no table rebuild.
CREATE TABLE home_visits_next (
  id TEXT PRIMARY KEY NOT NULL,
  created_at INTEGER NOT NULL,
  device TEXT NOT NULL CHECK (device IN ('desktop', 'mobile')),
  source TEXT NOT NULL CHECK (source IN ('direct', 'x', 'search', 'chat', 'internal', 'other')),
  stage INTEGER NOT NULL DEFAULT 0 CHECK (stage IN (0, 1, 2)),
  page TEXT NOT NULL DEFAULT 'home' CHECK (length(page) BETWEEN 1 AND 48 AND page GLOB '[a-z]*' AND page NOT GLOB '*[^a-z0-9-]*'),
  campaign TEXT
);
INSERT INTO home_visits_next (id, created_at, device, source, stage, page, campaign)
  SELECT id, created_at, device, source, stage, page, campaign FROM home_visits;
DROP TABLE home_visits;
ALTER TABLE home_visits_next RENAME TO home_visits;
CREATE INDEX idx_home_visits_created ON home_visits(created_at);
CREATE INDEX idx_home_visits_page_created ON home_visits(page, created_at);
CREATE INDEX idx_home_visits_campaign_created ON home_visits(campaign, created_at) WHERE campaign IS NOT NULL;

CREATE TABLE visit_campaigns_next (
  code TEXT PRIMARY KEY NOT NULL CHECK (length(code) = 16),
  page TEXT NOT NULL CHECK (length(page) BETWEEN 1 AND 48 AND page GLOB '[a-z]*' AND page NOT GLOB '*[^a-z0-9-]*'),
  starts_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > starts_at)
);
INSERT INTO visit_campaigns_next (code, page, starts_at, expires_at)
  SELECT code, page, starts_at, expires_at FROM visit_campaigns;
DROP TABLE visit_campaigns;
ALTER TABLE visit_campaigns_next RENAME TO visit_campaigns;
