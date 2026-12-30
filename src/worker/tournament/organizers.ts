import type { OrganizerAccess, OrganizerRequest } from "../../shared/tournament/organizer";
import type { Identity } from "./ports";
import { authenticated, NOW, registerLogin, statement } from "./sql";

// A dashboard visit must not register a live login. A missing row is a
// fresh cookie, but a row with a null user is a recorded logout.
const current = `SELECT u.id AS userId, coalesce(a.status,'none') AS status,
    a.application_id AS applicationId, a.requested_at AS requestedAt, a.decided_at AS decidedAt
  FROM users u LEFT JOIN room_live_logins l ON l.login_key=:key
  LEFT JOIN tournament_organizers a ON a.user_id=u.id
  WHERE u.id=:userId AND :expires>${NOW}
    AND ((u.login_generation=0 AND l.login_key IS NULL) OR (l.user_id=u.id AND l.expires_at=:expires))`;

const submit = `INSERT INTO tournament_organizers(user_id,application_id,status,purpose,requested_at)
  SELECT :userId,:newId,'pending',:purpose,${NOW}
  WHERE ${authenticated} AND (
    :previous IS NULL OR EXISTS (SELECT 1 FROM tournament_organizers
      WHERE user_id=:userId AND application_id=:previous))
  ON CONFLICT(user_id) DO UPDATE SET
    application_id=excluded.application_id, status='pending', purpose=excluded.purpose,
    requested_at=excluded.requested_at, decided_at=NULL
  WHERE application_id=:previous AND status IN ('rejected','withdrawn','revoked')
  RETURNING 1`;

const withdraw = `UPDATE tournament_organizers SET status='withdrawn', purpose=NULL, decided_at=${NOW}
  WHERE user_id=:userId AND application_id=:applicationId AND status='pending' AND ${authenticated}
  RETURNING 1`;

// Only the operator can approve. Never take status, dates or a target account
// from a form. A stale application ID cannot withdraw or replace another one.
export async function organizerAccess(db: D1Database, identity: Identity, command?: OrganizerRequest) {
  const fields = { userId: identity.userId, ...identity.session };
  const read = statement(db, current, fields);
  if (!command) return { access: await read.first<OrganizerAccess>(), changed: false };
  if (command.expectedUserId !== identity.userId) return { access: null, changed: false };
  const update = command.op === "apply" ?
    statement(db, submit, { ...fields, newId: crypto.randomUUID(), previous: command.previous, purpose: command.purpose }) :
    statement(db, withdraw, { ...fields, applicationId: command.applicationId });
  const [, written, latest] = await db.batch([statement(db, registerLogin, fields), update, read]);
  return { access: latest.results[0] as OrganizerAccess | undefined, changed: written.results.length === 1 };
}
