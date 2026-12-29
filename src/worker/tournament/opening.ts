import { TEMP_LIFETIME, TEMP_START_WINDOW } from "../../shared/room-live";
import { ERASE_WITHIN, HOST_GRACE, RESERVATION_MS, RESULT_LIFETIME } from "../../shared/tournament";
import { active, mayOpen, scope, tables } from "./conditions";
import { rememberLiveOperation, rememberOpening, unusedOperation } from "./operations";
import { advanceCursor } from "./lifecycle";
import { readState } from "./room-state";
import { authenticated, NOW, organizer, registerLogin, statement } from "./sql";
import type { Identity, Opening, Reserve, Scope, Takeover, TournamentRecords } from "./ports";

const openingIdentity = `r.open_operation=:operationId AND r.control_generation=1
  AND r.login_key=:key AND r.login_expires=:expires AND r.proof_hash=:proofHash
  AND t.owner_id=:userId`;
const sameOpening = `${openingIdentity} AND ${organizer}`;
const openingState = `${sameOpening} AND
  ((r.phase='opening' AND ${NOW}<r.reserved_until AND ${mayOpen}) OR (${active}))`;
const connection = `INSERT OR IGNORE INTO tournament_connections(tournament_id,generation,login_key,expires_at)
  SELECT t.id,r.generation,:key,min(m.opened_at+${TEMP_LIFETIME},:expires) ${tables}
  WHERE ${scope} AND ${active} AND ${authenticated}`;
const registered = `EXISTS (SELECT 1 FROM tournament_connections c WHERE c.tournament_id=t.id
  AND c.generation=r.generation AND c.login_key=:key AND c.expires_at>${NOW})`;

const takeoverIdentity = `t.owner_id=:userId
  AND r.control_generation=:controlGeneration+1 AND r.control_operation=:operationId
  AND r.login_key=:key AND r.login_expires=:expires AND r.proof_hash=:proofHash`;
const takeoverState = `${takeoverIdentity} AND ${active} AND ${registered} AND ${organizer}`;

export function reserve(db: D1Database, request: Reserve) {
  const fields = { ...request, ...request.session, generation: request.previousGeneration + 1 };
  return readState(db, fields, [
    registerLogin,
    { commit: `INSERT INTO tournament_rooms(tournament_id,match_id,generation,version,match_version,
        open_operation,reserved_until,phase,login_key,proof_hash,login_expires)
      SELECT t.id,m.id,:generation,t.version,m.version,:operationId,${NOW}+${RESERVATION_MS},
        'opening',:key,:proofHash,:expires
      FROM tournaments t JOIN tournament_matches m ON m.tournament_id=t.id
      WHERE t.id=:tournamentId AND m.id=:matchId AND t.generation=:previousGeneration
        AND t.version=:version AND m.version=:matchVersion AND m.opened_at IS NULL AND m.outcome IS NULL
        AND t.owner_id=:userId AND ${organizer} AND ${mayOpen} AND ${unusedOperation}
        AND NOT EXISTS (SELECT 1 FROM tournament_rooms WHERE tournament_id=t.id)
      ON CONFLICT DO NOTHING`,
      replay: openingState },
    rememberOpening,
    `UPDATE tournaments SET generation=:generation WHERE id=:tournamentId AND generation=:previousGeneration
      AND EXISTS (SELECT 1 FROM tournament_rooms r WHERE ${scope} AND r.open_operation=:operationId)`,
  ], `${openingIdentity} AND r.version=:version AND r.match_version=:matchVersion`);
}

// A status query can arrive before the original request reaches the DO.
// Reserve and this receipt compete in one D1 transaction each. A query can
// neither consume a future generation nor move the tournament's generation.
export function fenceOpening(db: D1Database, request: Opening) {
  const fields = { ...request, ...request.session };
  return readState(db, fields, [
    registerLogin,
    `INSERT INTO tournament_open_operations(tournament_id,operation_id)
      SELECT t.id,:operationId FROM tournaments t JOIN tournament_matches m ON m.tournament_id=t.id
      WHERE t.id=:tournamentId AND m.id=:matchId AND t.generation+1=:generation
        AND m.opened_at IS NULL AND m.outcome IS NULL AND t.owner_id=:userId
        AND ${organizer} AND ${mayOpen} AND ${unusedOperation}`,
  ], openingState);
}

// Only the first statement chooses S. The rest of this transaction copies the
// same instant into the tournament, room deadlines and recovery ledger.
export async function confirm(db: D1Database, request: Opening & { quotaConfirmed: true }): ReturnType<TournamentRecords["confirm"]> {
  if (request.quotaConfirmed !== true) return { status: "denied" };
  const fields = { ...request, ...request.session };
  return readState(db, fields, [
    { commit: `UPDATE tournament_matches AS m SET generation=:generation,opened_at=${NOW},start_deadline=${NOW}+m.signup_ms
      FROM tournaments t JOIN tournament_rooms r ON r.tournament_id=t.id AND r.generation=t.generation
      WHERE m.id=r.match_id AND m.tournament_id=t.id AND m.opened_at IS NULL AND m.outcome IS NULL
        AND r.phase='opening' AND t.version=r.version AND m.version=r.match_version
        AND ${scope} AND ${sameOpening} AND ${NOW}<r.reserved_until AND ${mayOpen}`,
      replay: `${organizer} AND ${active} AND ${registered}` },
    `INSERT INTO tournament_recovery_outbox(seq,kind,recovery_key,at,expires_at,erase_by)
      SELECT (SELECT seq+1 FROM tournament_recovery_cursor WHERE id=1),'open',t.recovery_key,m.opened_at,
        m.opened_at+${RESULT_LIFETIME},m.opened_at+${RESULT_LIFETIME + ERASE_WITHIN}
      ${tables} WHERE ${scope} AND r.phase='opening' AND m.opened_at IS NOT NULL AND t.opened_at IS NULL`,
    advanceCursor,
    `UPDATE tournaments AS t SET opened_at=coalesce(t.opened_at,m.opened_at),
        expires_at=coalesce(t.opened_at,m.opened_at)+${RESULT_LIFETIME},list_version=t.list_version+1
      FROM tournament_rooms r JOIN tournament_matches m ON m.id=r.match_id
      WHERE t.id=r.tournament_id AND ${scope} AND r.phase='opening' AND m.opened_at IS NOT NULL`,
    `UPDATE tournament_rooms AS r SET phase='lobby',absent_at=m.opened_at+${HOST_GRACE},
        room_deadline=m.opened_at+${TEMP_START_WINDOW + 1}
      FROM tournament_matches m WHERE m.id=r.match_id AND ${scope} AND r.phase='opening' AND m.opened_at IS NOT NULL`,
    connection + ` AND ${sameOpening}`,
  ], `${openingIdentity} AND m.opened_at IS NOT NULL AND m.generation=r.generation AND r.phase<>'opening'`);
}

export async function cancel(db: D1Database, request: Scope & { operationId: string }): ReturnType<TournamentRecords["cancel"]> {
  try {
    const [, result] = await db.batch([
      statement(db, `DELETE FROM tournament_rooms AS r WHERE ${scope}
        AND r.phase='opening' AND r.open_operation=:operationId`, request),
      statement(db, `SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM tournament_rooms r WHERE ${scope})
        AND NOT EXISTS (SELECT 1 FROM tournament_matches WHERE id=:matchId
          AND tournament_id=:tournamentId AND generation=:generation)`, request),
    ]);
    return { status: result.results.length ? "ok" : "denied" };
  } catch {
    return { status: "unknown" };
  }
}

export function register(db: D1Database, request: Scope & Identity) {
  const fields = { ...request, ...request.session };
  const required = "(t.login_required=1 OR t.owner_id=:userId)";
  return readState(db, fields, [
    registerLogin + ` AND EXISTS (SELECT 1 ${tables} WHERE ${scope} AND ${active} AND ${required})`,
    connection + ` AND ${required}`,
  ], active, {
    allowed: `${required} AND ${authenticated} AND ${registered}`,
    // A missing connection or mismatched credentials alone cannot prove logout.
    invalid: `:expires<=${NOW} OR NOT EXISTS (SELECT 1 FROM users WHERE id=:userId)
      OR EXISTS (SELECT 1 FROM room_live_logins
      WHERE login_key=:key AND expires_at=:expires AND user_id IS NULL)`,
  });
}

export function takeover(db: D1Database, request: Takeover) {
  const fields = { ...request, ...request.session };
  return readState(db, fields, [
    registerLogin,
    { commit: `UPDATE tournament_rooms AS r SET control_generation=control_generation+1,control_operation=:operationId,
      login_key=:key,login_expires=:expires,proof_hash=:proofHash,presence_seq=0
      FROM tournaments t JOIN tournament_matches m ON m.tournament_id=t.id
      WHERE m.id=r.match_id AND r.tournament_id=t.id AND ${scope} AND ${active}
        AND t.owner_id=:userId AND ${organizer} AND r.control_generation=:controlGeneration
        AND ${unusedOperation}`,
      replay: `${active} AND ${registered} AND ${organizer}` },
    rememberLiveOperation,
    connection + " AND r.control_operation=:operationId AND t.owner_id=:userId AND r.login_key=:key",
  ], takeoverIdentity);
}

// The generation belongs to the old director until an actual transfer wins.
// An early status check records only the rejected ID, never a new controller.
export function fenceTakeover(db: D1Database, request: Takeover) {
  const fields = { ...request, ...request.session };
  return readState(db, fields, [
    registerLogin,
    `INSERT INTO tournament_open_operations(tournament_id,operation_id)
      SELECT t.id,'live:'||:operationId ${tables}
      WHERE ${scope} AND ${active} AND t.owner_id=:userId AND ${organizer}
        AND r.control_generation=:controlGeneration AND ${unusedOperation}`,
  ], takeoverState);
}
