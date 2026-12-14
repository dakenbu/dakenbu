-- Preserve existing home/demo visits and clients that omit the page.
ALTER TABLE home_visits ADD COLUMN page TEXT NOT NULL DEFAULT 'home'
  CHECK (page IN ('home', 'quantum', 'physics'));
CREATE INDEX idx_home_visits_page_created ON home_visits(page, created_at);
