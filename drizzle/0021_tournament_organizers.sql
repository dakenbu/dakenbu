-- Registration and room ownership grant no tournament authority. Keep one
-- application per account, and discard free text as soon as review ends.
CREATE TABLE tournament_organizers (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  application_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','withdrawn','revoked')),
  purpose TEXT,
  requested_at INTEGER NOT NULL,
  decided_at INTEGER,
  CHECK ((status='pending') = (decided_at IS NULL)),
  CHECK (CASE WHEN status='pending'
    THEN purpose IS NOT NULL AND length(trim(purpose)) BETWEEN 1 AND 200
    ELSE purpose IS NULL END)
);
--> statement-breakpoint
CREATE INDEX idx_tournament_organizers_queue ON tournament_organizers(status,requested_at,application_id);
--> statement-breakpoint
-- Invalidate a controller in the same transaction as revocation. Leave
-- player logins and the existing absence/automatic scoring deadlines alone.
CREATE TRIGGER tournament_organizer_revoked AFTER UPDATE OF status ON tournament_organizers
WHEN OLD.status='approved' AND NEW.status<>'approved'
BEGIN
  UPDATE tournament_rooms
    SET login_key=NULL, proof_hash=NULL, login_expires=NULL, control_operation=NULL,
        control_generation=control_generation+1, presence_seq=0
    WHERE tournament_id IN (SELECT id FROM tournaments WHERE owner_id=OLD.user_id)
      AND login_key IS NOT NULL;
END;
