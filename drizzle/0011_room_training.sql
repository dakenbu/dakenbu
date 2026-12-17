-- A membership belongs to exactly one room. A single insert wins the first pass.
CREATE TABLE IF NOT EXISTS room_training_passes (
  member_id TEXT NOT NULL REFERENCES room_members(id) ON DELETE CASCADE,
  exam_id TEXT NOT NULL,
  guided INTEGER NOT NULL CHECK (guided IN (0, 1)),
  PRIMARY KEY (member_id, exam_id)
);
