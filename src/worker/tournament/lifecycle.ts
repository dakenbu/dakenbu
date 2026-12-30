import { ERASE_WITHIN } from "../../shared/tournament";
import type { Identity, TournamentNotice } from "./ports";
import { NOW, organizer, registerLogin, statement } from "./sql";

// The outbox can be empty after transfer. Never derive the next sequence
// from the outbox alone, including for a multi-tournament withdrawal.
export const advanceCursor = `UPDATE tournament_recovery_cursor
  SET seq=max(seq,coalesce((SELECT max(seq) FROM tournament_recovery_outbox),0)) WHERE id=1`;

// Establish the set once. In the same batch, create erasure notices for
// every DO ever prepared (including failed reservations), then remove the
// tournament. Cascades discard its results, current room and login targets.
function removeTournaments(db: D1Database, kind: "delete" | "withdraw", condition: string, fields: object) {
  const targets = `FROM tournaments t JOIN tournament_recovery_outbox o ON o.recovery_key=t.recovery_key
    AND o.kind='${kind}' AND o.seq>(SELECT seq FROM tournament_recovery_cursor WHERE id=1)`;
  return [
    statement(db, `INSERT INTO tournament_recovery_outbox(seq,kind,recovery_key,at,expires_at,erase_by)
      SELECT (SELECT seq FROM tournament_recovery_cursor WHERE id=1) + row_number() OVER (ORDER BY t.id),
        '${kind}', t.recovery_key, ${NOW}, t.expires_at, min(${NOW},t.expires_at)+${ERASE_WITHIN}
      FROM tournaments t WHERE ${condition}`, fields),
    db.prepare(`UPDATE tournament_recovery_outbox AS e SET erase_by=(
        SELECT o.erase_by ${targets} WHERE t.recovery_key=e.recovery_key)
      WHERE kind='open' AND recovery_key IN (SELECT t.recovery_key ${targets})`),
    db.prepare(`INSERT INTO tournament_erasures(tournament_id,generation,erase_by)
      SELECT t.id,t.generation,o.erase_by ${targets} WHERE t.generation>0`),
    db.prepare(`DELETE FROM tournaments WHERE id IN (SELECT t.id ${targets}) RETURNING id`),
    db.prepare(advanceCursor),
  ];
}

export function revokeStatements(db: D1Database, keys: string, fields: object) {
  return [
    statement(db, `INSERT OR IGNORE INTO tournament_revocations(tournament_id,generation,login_key,expires_at)
      SELECT c.tournament_id,c.generation,c.login_key,c.expires_at
      FROM tournament_connections c WHERE c.login_key IN (${keys}) AND c.expires_at>${NOW}`, fields),
    statement(db, `UPDATE tournament_rooms SET login_key=NULL,proof_hash=NULL,login_expires=NULL,
      control_operation=NULL,control_generation=control_generation+1,presence_seq=0
      WHERE login_key IN (${keys})`, fields),
    statement(db, `DELETE FROM tournament_connections WHERE login_key IN (${keys})`, fields),
  ];
}

// Insert before the existing live login is marked revoked. A committed
// withdrawal has no remaining live links to rooms owned by this account.
export const withdrawalApproved = `EXISTS (SELECT 1 FROM account_withdrawal_guard
  WHERE user_id=:userId AND operation_id=:operation)`;

export function withdrawalStatements(db: D1Database, fields: { userId: string; operation: string }) {
  return [
    ...removeTournaments(db, "withdraw", `t.owner_id=:userId AND ${withdrawalApproved}`, fields),
    ...revokeStatements(db, `SELECT login_key FROM room_live_logins WHERE user_id=:userId AND ${withdrawalApproved}`, fields),
  ];
}

export function logoutStatements(db: D1Database, loginKey: string) {
  return revokeStatements(db, "SELECT :loginKey", { loginKey });
}

export async function deleteTournament(db: D1Database, tournamentId: string, identity: Identity) {
  const fields = { tournamentId, userId: identity.userId, ...identity.session };
  const results = await db.batch([
    statement(db, registerLogin, fields),
    ...removeTournaments(db, "delete",
      `t.id=:tournamentId AND t.owner_id=:userId AND t.expires_at>${NOW} AND ${organizer}`, fields),
  ]);
  return results.at(-2)!.results.length === 1;
}

export async function expireTournaments(db: D1Database, purgeAheadMs = 0) {
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO tournament_erasures(tournament_id,generation,erase_by)
      SELECT id,generation,expires_at+${ERASE_WITHIN} FROM tournaments WHERE expires_at<=${NOW} AND generation>0`),
    // A deadline could fall between these two statements. Never remove
    // an attempted room until its erasure ticket is durable in the batch.
    db.prepare(`DELETE FROM tournaments WHERE expires_at<=${NOW}
      AND (generation=0 OR id IN (SELECT tournament_id FROM tournament_erasures))`),
    db.prepare(`DELETE FROM tournament_connections WHERE expires_at<=${NOW}`),
    db.prepare(`DELETE FROM tournament_revocations WHERE expires_at<=${NOW}`),
    db.prepare(`UPDATE tournament_recovery_outbox SET kind='gap', at=${NOW},
      recovery_key=NULL,expires_at=NULL,erase_by=NULL WHERE erase_by<=${NOW}+?1`).bind(purgeAheadMs),
  ]);
}

export async function pendingTournamentNotices(db: D1Database): Promise<TournamentNotice[]> {
  const [erased, revoked] = await db.batch<TournamentNotice>([
    db.prepare(`SELECT 'erase' AS kind, tournament_id AS tournamentId,generation,erase_by AS eraseBy
      FROM tournament_erasures e WHERE NOT EXISTS (SELECT 1 FROM tournaments WHERE id=e.tournament_id)
      ORDER BY erase_by`),
    db.prepare(`SELECT 'revoke' AS kind,tournament_id AS tournamentId,generation,login_key AS loginKey,
      expires_at AS expiresAt FROM tournament_revocations WHERE expires_at>${NOW}`),
  ]);
  return [...erased.results, ...revoked.results];
}

export async function acknowledgeTournamentNotice(db: D1Database, notice: TournamentNotice) {
  await statement(db, notice.kind === "erase"
    ? "DELETE FROM tournament_erasures WHERE tournament_id=:tournamentId AND generation=:generation AND erase_by=:eraseBy"
    : "DELETE FROM tournament_revocations WHERE tournament_id=:tournamentId AND generation=:generation AND login_key=:loginKey",
  notice).run();
}
