import { TOURNAMENT_LIFETIME } from "../../shared/tournament";
import { close } from "./closing";
import { deadline, tables } from "./conditions";
import { expireTournaments } from "./lifecycle";
import { forgetEndedOperations } from "./operations";
import type { Identity, Scope } from "./ports";
import { NOW, organizer, registerLogin, statement } from "./sql";

type Probe = (scope: Scope) => Promise<"active" | "missing" | "unknown" | "quota">;

const unplayed = `UPDATE tournament_matches AS m
  SET outcome='unplayed',closed_at=t.ended_at
  FROM tournaments t WHERE t.id=m.tournament_id AND t.ended_at IS NOT NULL
    AND m.opened_at IS NULL AND m.outcome IS NULL
    AND NOT EXISTS (SELECT 1 FROM tournament_rooms r WHERE r.match_id=m.id)`;

// A changing pending count requires another confirmation. A competing
// reservation or unclosed match prevents the whole operation.
export async function endTournament(
  db: D1Database, tournamentId: string, identity: Identity, listVersion: number, pendingCount: number,
) {
  const fields = { tournamentId, userId: identity.userId, ...identity.session, listVersion, pendingCount };
  const [, ended] = await db.batch([
    statement(db, registerLogin, fields),
    statement(db, `UPDATE tournaments AS t SET ended_at=${NOW}
      WHERE id=:tournamentId AND owner_id=:userId AND ${organizer} AND t.list_version=:listVersion
        AND t.ended_at IS NULL AND ${NOW}<t.opened_at+${TOURNAMENT_LIFETIME} AND t.expires_at>${NOW}
        AND NOT EXISTS (SELECT 1 FROM tournament_rooms WHERE tournament_id=t.id)
        AND NOT EXISTS (SELECT 1 FROM tournament_matches WHERE tournament_id=t.id AND opened_at IS NOT NULL
          AND (closed_at IS NULL OR outcome IS NULL))
        AND :pendingCount=(SELECT count(*) FROM tournament_matches WHERE tournament_id=t.id AND opened_at IS NULL)
      RETURNING id`, fields),
    // Authorization was decided by the preceding statement. Rechecking
    // the clock here could split one successful end across two outcomes.
    statement(db, unplayed + " AND t.id=:tournamentId AND changes()=1", fields),
    statement(db, `DELETE FROM tournament_open_operations WHERE tournament_id=:tournamentId
      AND EXISTS (SELECT 1 FROM tournaments WHERE id=:tournamentId AND owner_id=:userId AND ended_at IS NOT NULL)`, fields),
  ]);
  return ended.results.length === 1;
}

// Recovery is independent of a particular session or a running room. A
// missing response is not evidence of a missing room. Each close rechecks
// its generation and current deadline in D1, including after a slow probe.
export async function sweepTournaments(db: D1Database, probe: Probe) {
  await expireTournaments(db, 5 * 60_000);
  const [released, , , , rooms] = await db.batch<Scope & { due: number }>([
    db.prepare(`DELETE FROM tournament_rooms WHERE phase='opening' AND reserved_until<=${NOW}
      RETURNING tournament_id AS tournamentId,match_id AS matchId,generation`),
    db.prepare(`UPDATE tournament_rooms SET login_key=NULL,proof_hash=NULL,login_expires=NULL,
      control_operation=NULL,control_generation=control_generation+1,presence_seq=0
      WHERE login_expires<=${NOW}`),
    db.prepare(`UPDATE tournaments SET ended_at=opened_at+${TOURNAMENT_LIFETIME}
      WHERE ended_at IS NULL AND opened_at<=${NOW}-${TOURNAMENT_LIFETIME}`),
    db.prepare(unplayed),
    db.prepare(`SELECT t.id AS tournamentId,m.id AS matchId,r.generation,${deadline}<=${NOW} AS due
      ${tables} WHERE r.phase<>'opening' AND m.closed_at IS NULL`),
    db.prepare(forgetEndedOperations),
  ]);
  const stats = { released: released.results.length, checked: rooms.results.length, closed: 0, unknown: 0 };
  // Ask the DO to release the matching quota lease only after D1 made
  // the reservation or generation unusable. A new lease is never affected.
  for (const scope of released.results) {
    try {
      if (await probe(scope) === "unknown") stats.unknown++;
    } catch {
      stats.unknown++;
    }
  }
  for (const { due, ...scope } of rooms.results) {
    try {
      const state = due ? "deadline" : await probe(scope);
      if (state === "unknown") { stats.unknown++; continue; }
      if (state === "active") continue;
      const reply = await close(db, { ...scope, reason: state === "missing" ? "lost" : state });
      if (reply.status === "ok") {
        stats.closed++;
        if (due && await probe(scope) === "unknown") stats.unknown++;
      }
      if (reply.status === "unknown") stats.unknown++;
    } catch {
      stats.unknown++;
    }
  }
  return stats;
}
