import { RELAY_HANDOFF, RELAY_LEAD } from "../../shared/relay";
import { LIVE_DURATION, TEMP_LIFETIME, TEMP_START_WINDOW } from "../../shared/room-live";
import { TOURNAMENT_LIFETIME } from "../../shared/tournament";
import { NOW, organizer } from "./sql";

export const scope = "r.tournament_id=:tournamentId AND r.match_id=:matchId AND r.generation=:generation";
export const tables = `FROM tournaments t
  JOIN tournament_rooms r ON r.tournament_id=t.id AND r.generation=t.generation
  JOIN tournament_matches m ON m.id=r.match_id AND m.tournament_id=t.id`;
export const tournamentOpen = `t.ended_at IS NULL AND ${NOW}<t.expires_at
  AND (t.opened_at IS NULL OR ${NOW}<t.opened_at+${TOURNAMENT_LIFETIME})`;
export const mayOpen = `${tournamentOpen} AND (t.opened_at IS NULL
  OR ${NOW}<=t.opened_at+${TOURNAMENT_LIFETIME - TEMP_LIFETIME})`;
// Older timed relays reserved only four seconds before the first leg.
// Cap the live signup window without rewriting saved settings or history.
export const startDeadline = `CASE WHEN r.started_at IS NULL AND m.closed_at IS NULL
  AND json_extract(m.settings_json,'$.config.mode')='relay'
  AND json_type(m.settings_json,'$.config.wordsPerLeg') IS NOT 'integer'
  THEN min(m.start_deadline,m.opened_at+${TEMP_START_WINDOW - RELAY_LEAD}
    -(json_extract(m.settings_json,'$.config.teamSize')-1)*${LIVE_DURATION + RELAY_HANDOFF})
  ELSE m.start_deadline END`;

// The first-start cutoff is inclusive, but absence and all other deadlines
// are exclusive. Represent every effective closing instant as exclusive.
export const deadline = `min(r.room_deadline,coalesce(r.absent_at,r.room_deadline),
  m.opened_at+${TEMP_LIFETIME},t.opened_at+${TOURNAMENT_LIFETIME},
  CASE WHEN r.started_at IS NULL THEN ${startDeadline}+1 ELSE r.room_deadline END)`;
export const active = `${tournamentOpen} AND r.phase<>'opening' AND m.generation=r.generation
  AND m.closed_at IS NULL AND ${NOW}<${deadline}`;
export const holder = `t.owner_id=:userId
  AND r.login_key=:key AND r.login_expires=:expires
  AND r.proof_hash=:proofHash AND r.control_generation=:controlGeneration`;
export const director = `${holder} AND ${organizer}`;
