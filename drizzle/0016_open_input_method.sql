-- Old rows were all typed with the romaji engine. Keep the existing rowids
-- used for same-player ties. Only v2 sessions carry replay parameters.
ALTER TABLE open_scores ADD COLUMN method TEXT NOT NULL DEFAULT 'roman' CHECK (method IN ('roman', 'kana'));
ALTER TABLE open_play_sessions ADD COLUMN method TEXT NOT NULL DEFAULT 'roman' CHECK (method IN ('roman', 'kana'));
ALTER TABLE open_play_sessions ADD COLUMN revision TEXT;
ALTER TABLE open_play_sessions ADD COLUMN first_word_id TEXT;
ALTER TABLE open_play_sessions ADD COLUMN seed INTEGER;
-- The guarded batch fixes one DB timestamp for eligibility and the JST week.
ALTER TABLE open_play_sessions ADD COLUMN registered_at INTEGER;
