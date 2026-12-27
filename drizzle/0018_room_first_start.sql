-- Retain one start per membership, independently of short-lived game sessions.
ALTER TABLE room_members ADD COLUMN first_play_started_at INTEGER;
--> statement-breakpoint
CREATE TRIGGER room_first_play_start AFTER INSERT ON play_sessions
BEGIN
  UPDATE room_members SET first_play_started_at = NEW.started_at
    WHERE id = NEW.member_id AND room_id = NEW.room_id AND created_at <= NEW.started_at
      AND (first_play_started_at IS NULL OR first_play_started_at > NEW.started_at);
END;
--> statement-breakpoint
-- Only surviving sessions can establish the original start. A score alone
-- still counts as a start in the report, without inventing a timestamp.
UPDATE room_members AS m SET first_play_started_at = prior.started_at
FROM (
  SELECT s.member_id, s.room_id, MIN(s.started_at) AS started_at
  FROM play_sessions s JOIN room_members member
    ON member.id = s.member_id AND member.room_id = s.room_id
  WHERE s.started_at >= member.created_at
  GROUP BY s.member_id, s.room_id
) AS prior
WHERE m.id = prior.member_id AND m.room_id = prior.room_id
  AND (m.first_play_started_at IS NULL OR prior.started_at < m.first_play_started_at);
