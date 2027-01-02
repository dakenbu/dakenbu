import { DRAFT_LIFETIME, type MatchInput, type TournamentCommand, type TournamentInput } from "../../shared/tournament";
import { matchStartDeadline } from "../../shared/tournament/settings";
import { tournamentOpen } from "./conditions";
import { endTournament } from "./maintenance";
import type { Identity } from "./ports";
import { organizer, NOW, registerLogin, statement } from "./sql";

const editable = `t.id=:tournamentId AND t.owner_id=:userId AND ${organizer} AND ${tournamentOpen}`;
const pending = `m.opened_at IS NULL AND m.outcome IS NULL
  AND NOT EXISTS (SELECT 1 FROM tournament_rooms r WHERE r.match_id=m.id)`;

function settings(input: MatchInput) {
  const { config } = input;
  return {
    settings: input,
    signupMs: matchStartDeadline(0, config, input.packId),
    playerCount: config.mode === "cup" ? config.size : (config.teamCount ?? 2) * config.teamSize,
  };
}

export async function createTournament(db: D1Database, identity: Identity, input: TournamentInput) {
  const id = crypto.randomUUID();
  const fields = { ...input, ...identity.session, userId: identity.userId, id, recoveryKey: crypto.randomUUID() };
  const [, inserted] = await db.batch([
    statement(db, registerLogin, fields),
    statement(db, `INSERT INTO tournaments(id,owner_id,recovery_key,name,organizer_name,scheduled_at,
        login_required,created_at,expires_at)
      SELECT :id,:userId,:recoveryKey,:name,:organizerName,:scheduledAt,:loginRequired,${NOW},${NOW}+${DRAFT_LIFETIME}
      WHERE ${organizer} RETURNING id`, fields),
  ]);
  return inserted.results.length ? id : null;
}

// The first guarded update reserves a list version for this batch only.
// changes() reads the previous statement on this same D1 transaction.
// A stale operation therefore cannot add/remove/reorder rows, even if
// another transaction already advanced list_version to exactly old + 1.
function listChange(condition: string, mutation: string) {
  return [
    `UPDATE tournaments AS t SET list_version=list_version+1
      WHERE ${editable} AND t.list_version=:listVersion AND ${condition} RETURNING id`,
    mutation,
  ];
}

function reorder() {
  // The request is a permutation of all IDs. Fixed matches retain their
  // visible positions even if earlier deletions left holes in the indexes.
  return listChange(`
    json_array_length(:matchIds)=(SELECT count(*) FROM tournament_matches WHERE tournament_id=t.id)
    AND NOT EXISTS (
      SELECT 1 FROM (
        SELECT m.id, (${pending}) AS movable, row_number() OVER (ORDER BY m.position,m.id)-1 AS original
        FROM tournament_matches m WHERE m.tournament_id=:tournamentId
      ) fixed LEFT JOIN json_each(:matchIds) j ON j.value=fixed.id
      WHERE j.value IS NULL OR (NOT fixed.movable AND fixed.original<>j.key)
    )`,
    `UPDATE tournament_matches AS m SET position=j.key
      FROM json_each(:matchIds) j WHERE m.tournament_id=:tournamentId AND m.id=j.value AND changes()=1`);
}

export async function updateTournament(
  db: D1Database, identity: Identity, tournamentId: string,
  command: Exclude<TournamentCommand, { op: "delete" }>,
) {
  const base = { tournamentId, userId: identity.userId, ...identity.session };
  const run = async (queries: string[], input: object) => {
    const fields = { ...base, ...input };
    const [, result] = await db.batch([registerLogin, ...queries].map(query => statement(db, query, fields)));
    return result.results.length === 1;
  };
  switch (command.op) {
    case "edit":
      return run([`UPDATE tournaments AS t SET name=:name,organizer_name=:organizerName,scheduled_at=:scheduledAt,
        login_required=:loginRequired,version=version+1
        WHERE ${editable} AND t.version=:version AND t.opened_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM tournament_rooms WHERE tournament_id=t.id) RETURNING id`],
      { version: command.version, ...command.input });
    case "add":
      return run(listChange("1", `INSERT INTO tournament_matches(id,tournament_id,position,settings_json,signup_ms,player_count)
        SELECT :matchId,:tournamentId,(SELECT coalesce(max(position),-1)+1 FROM tournament_matches
          WHERE tournament_id=:tournamentId),:settings,:signupMs,:playerCount WHERE changes()=1`),
      { listVersion: command.listVersion, matchId: crypto.randomUUID(), ...settings(command.input) });
    case "editMatch":
      return run([`UPDATE tournament_matches AS m SET settings_json=:settings, signup_ms=:signupMs,
        player_count=:playerCount, version=m.version+1 FROM tournaments t
        WHERE m.tournament_id=t.id AND ${editable} AND m.id=:matchId AND m.version=:version AND ${pending}
        RETURNING id`], { matchId: command.matchId, version: command.version, ...settings(command.input) });
    case "remove":
      return run(listChange(`EXISTS (SELECT 1 FROM tournament_matches m WHERE m.tournament_id=t.id
        AND m.id=:matchId AND m.version=:version AND ${pending})`,
      "DELETE FROM tournament_matches WHERE id=:matchId AND tournament_id=:tournamentId AND changes()=1"), command);
    case "reorder":
      return run(reorder(), command);
    case "end":
      return endTournament(db, tournamentId, identity, command.listVersion, command.pendingCount);
  }
}
