-- Only live control data. A break is dated by D1, independently of the
-- director's heartbeat. The award flag conveys no identity or score.
-- All three fields disappear with the room on closure.
ALTER TABLE tournament_rooms ADD COLUMN round_number INTEGER NOT NULL DEFAULT 1 CHECK (round_number BETWEEN 1 AND 4);
ALTER TABLE tournament_rooms ADD COLUMN break_at INTEGER;
ALTER TABLE tournament_rooms ADD COLUMN owner_awards INTEGER NOT NULL DEFAULT 0 CHECK (owner_awards IN (0,1));
