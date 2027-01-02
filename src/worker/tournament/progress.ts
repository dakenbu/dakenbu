import { RELAY_LEAD, RELAY_HANDOFF } from "../../shared/relay";
import { LIVE_DURATION, LIVE_AFTER_COLLECTION, LIVE_GRACE, TEMP_FINISH_WINDOW, TEMP_LIFETIME, TEMP_START_WINDOW } from "../../shared/room-live";
import { SERIES_GAMES, SERIES_REST } from "../../shared/series";
import { seriesDeadline } from "../../shared/series-rules";
import { HOST_GRACE } from "../../shared/tournament";
import { active, director, holder, scope, startDeadline } from "./conditions";
import { rememberLiveOperation, unusedOperation } from "./operations";
import type { FirstStart, TournamentRecords } from "./ports";
import { readState } from "./room-state";
import { organizer, NOW } from "./sql";

const transition = `FROM tournaments t JOIN tournament_matches m ON m.tournament_id=t.id
  WHERE m.id=r.match_id AND r.tournament_id=t.id AND ${scope} AND ${active}`;
const step = "r.progress_seq+1=:sequence";
const decided = "r.progress_seq=:sequence AND r.progress_operation=:operationId";

export function heartbeat(db: D1Database, request: Parameters<TournamentRecords["heartbeat"]>[0]) {
  // A retry keeps the absence deadline and fail advances only choice.
  const stage = "r.progress_seq=:progressSeq AND r.choice=:choice";
  const fields = { ...request, ...request.session };
  return readState(db, fields, [
    { heartbeat: true, commit: `UPDATE tournament_rooms AS r SET presence_seq=:sequence,absent_at=${NOW}+${HOST_GRACE}
      ${transition} AND ${director} AND r.absent_at IS NOT NULL
        AND r.presence_seq<:sequence AND ${stage}`,
      replay: `${active} AND ${organizer}` },
  ], `${holder} AND r.presence_seq=:sequence AND ${stage}`);
}

// A disconnect and a pending start race in D1. A disconnect can only raise
// the lobby revision. If the start won, return its committed phase unchanged.
export function disconnected(db: D1Database, request: Parameters<TournamentRecords["disconnected"]>[0]) {
  return readState(db, request, [
    `UPDATE tournament_rooms AS r SET connection_version=:connectionVersion
      ${transition} AND r.phase IN ('lobby','break') AND :connectionVersion>coalesce(r.connection_version,0)`,
  ]);
}

// The director's login is checked independently of the complete set of input
// logins. A login used for both roles is valid. Duplicate seats are not.
const authenticatedRoster = (count = "m.player_count", owner = ":ownerPlays") => `
  json_array_length(:playerKeys)=CASE WHEN t.login_required=1 THEN ${count} ELSE ${owner} END
  AND (SELECT count(DISTINCT l.user_id)=json_array_length(:playerKeys)
         AND count(CASE WHEN l.user_id=t.owner_id THEN 1 END)=${owner}
       FROM json_each(:playerKeys) j
       JOIN room_live_logins l ON l.login_key=j.value AND l.user_id IS NOT NULL AND l.expires_at>${NOW}
       JOIN tournament_connections c ON c.login_key=l.login_key AND c.tournament_id=t.id
        AND c.generation=r.generation AND c.expires_at>${NOW})`;

const fixed = "json_extract(m.settings_json,'$.config.mode')='relay' AND json_type(m.settings_json,'$.config.wordsPerLeg')='integer'";
const startDuration = `:closeAfterMs=CASE WHEN ${fixed} THEN 0 ELSE ${TEMP_FINISH_WINDOW}+CASE WHEN json_extract(m.settings_json,'$.config.mode')='relay'
  THEN ${RELAY_LEAD}+(json_extract(m.settings_json,'$.config.teamSize')-1)*${LIVE_DURATION+RELAY_HANDOFF} ELSE 0 END END`;

export function start(db: D1Database, request: FirstStart) {
  const fields = { ...request, ...request.session };
  return readState(db, fields, [
    // The room serializes roster and socket revisions. Remember only these
    // counters, even when the subsequent login check fails. A delayed packet
    // cannot reinstate an older roster after a rejected start.
    `UPDATE tournament_rooms AS r SET roster_version=:rosterVersion,connection_version=:connectionVersion
      ${transition} AND ${director} AND ${step} AND ${unusedOperation} AND r.phase='lobby'
        AND :rosterVersion>=coalesce(r.roster_version,0)
        AND :connectionVersion>=coalesce(r.connection_version,0)`,
    { commit: `UPDATE tournament_rooms AS r SET phase='playing',started_at=${NOW},absent_at=NULL,
        room_deadline=min(m.opened_at+${TEMP_LIFETIME},max(m.opened_at+${TEMP_START_WINDOW},${NOW}+:closeAfterMs)),
        owner_plays=:ownerPlays,progress_seq=:sequence,progress_operation=:operationId
      ${transition} AND ${director} AND ${step} AND ${unusedOperation} AND r.phase='lobby'
        AND json_extract(m.settings_json,'$.config.mode') IN ('total','wins','relay','cup','series')
        AND r.roster_version=:rosterVersion AND r.connection_version=:connectionVersion
        AND ${startDuration}
        AND ${NOW}<:connectedUntil AND ${NOW}<=${startDeadline} AND ${authenticatedRoster()}`,
      replay: `${active} AND ${organizer} AND ${authenticatedRoster()}` },
    rememberLiveOperation,
  ], `${holder} AND ${decided} AND r.phase='playing' AND ${startDuration} AND r.room_deadline=min(m.opened_at+${TEMP_LIFETIME},
      max(m.opened_at+${TEMP_START_WINDOW},r.started_at+:closeAfterMs))
    AND r.roster_version=:rosterVersion AND r.connection_version=:connectionVersion AND r.owner_plays=:ownerPlays`);
}

// Until the cue the normal deadline is opening + 60 minutes. Only the
// original race can extend it, once, and never after closure.
export function fixedDeadline(db: D1Database, request: Parameters<TournamentRecords["fixedDeadline"]>[0]) {
  return readState(db, request, [
    `UPDATE tournament_rooms AS r SET room_deadline=:closesAt
      ${transition} AND ${fixed} AND r.phase='playing' AND r.started_at=:startedAt
        AND r.room_deadline=m.opened_at+${TEMP_START_WINDOW}
        AND :closesAt BETWEEN r.room_deadline AND m.opened_at+${TEMP_LIFETIME}`,
  ], `${active} AND ${fixed} AND r.started_at=:startedAt AND r.room_deadline=:closesAt`);
}

// Store only the control transition. Individual scores and bracket state
// stay in the room until the entire competition can be published.
const series = "json_extract(m.settings_json,'$.config.mode')='series'";
const rounds = `CASE WHEN ${series} THEN ${SERIES_GAMES} WHEN json_extract(m.settings_json,'$.config.mode')='cup'
  THEN CASE json_extract(m.settings_json,'$.config.size') WHEN 4 THEN 2 WHEN 8 THEN 3 WHEN 16 THEN 4 END END`;
const nextLimit = `(m.opened_at + CASE WHEN ${series} AND r.round_number=1
  THEN ${seriesDeadline(0,2)} ELSE ${TEMP_START_WINDOW} END)`;
const nextReady = `(NOT (${series}) OR (${NOW}>=r.break_at+${SERIES_REST} AND :readyCount=m.player_count
  AND :ownerPresent=r.owner_plays))`;

export function intermission(db: D1Database, request: Parameters<TournamentRecords["intermission"]>[0]) {
  return readState(db, request, [
    `UPDATE tournament_rooms AS r SET phase='break',break_at=${NOW},absent_at=${NOW}+${HOST_GRACE},
      room_deadline=CASE WHEN ${series} AND ${NOW}+${SERIES_REST}>${nextLimit}
        THEN ${NOW} ELSE ${nextLimit}+1 END,roster_version=roster_version+1,
      progress_seq=:sequence,progress_operation=:operationId
      ${transition} AND r.phase='playing' AND ${step} AND ${unusedOperation}
        AND r.round_number=:roundNumber AND r.round_number<${rounds}`,
    rememberLiveOperation,
  ], `${decided} AND r.phase='break' AND r.round_number=:roundNumber`);
}

export function resume(db: D1Database, request: Parameters<TournamentRecords["resume"]>[0]) {
  const fields = { ...request, ...request.session };
  const roster = authenticatedRoster(":readyCount", ":ownerPresent");
  return readState(db, fields, [
    { commit: `UPDATE tournament_rooms AS r SET phase='playing',break_at=NULL,absent_at=NULL,
        round_number=:roundNumber,connection_version=:connectionVersion,
        room_deadline=min(m.opened_at+${TEMP_LIFETIME},max(m.opened_at+${TEMP_START_WINDOW},${NOW}+${TEMP_FINISH_WINDOW})),
        progress_seq=:sequence,progress_operation=:operationId
      ${transition} AND ${director} AND ${step} AND ${unusedOperation}
        AND r.phase='break' AND ${NOW}<:connectedUntil AND ${nextReady} AND r.round_number+1=:roundNumber AND :roundNumber<=${rounds}
        AND r.roster_version=:rosterVersion AND :connectionVersion>=r.connection_version
        AND :readyCount BETWEEN :ownerPresent AND m.player_count AND :ownerPresent<=r.owner_plays
        AND ${roster}`,
      replay: `${active} AND ${organizer} AND ${roster} AND (NOT (${series}) OR (:readyCount=m.player_count AND :ownerPresent=r.owner_plays))` },
    rememberLiveOperation,
  ], `${holder} AND ${decided} AND r.phase='playing' AND r.round_number=:roundNumber
    AND r.connection_version=:connectionVersion AND r.roster_version=:rosterVersion`);
}

export const SAVE_CHECK_MS = 5_000;
// The initial attempt starts when typing ends. A retry already has the
// final candidate. This is the earliest time for a failed attempt to be
// fenced, not a timer that can skip an outstanding submission check.
export const FIRST_CHECK_MS = LIVE_GRACE + LIVE_AFTER_COLLECTION + SAVE_CHECK_MS;

export function collecting(db: D1Database, request: Parameters<TournamentRecords["collecting"]>[0]) {
  return readState(db, request, [
    `UPDATE tournament_rooms AS r SET phase='saving',attempt=attempt+1,check_at=${NOW}+${FIRST_CHECK_MS},
      progress_seq=:sequence,progress_operation=:operationId
      ${transition} AND r.phase='playing' AND ${step} AND ${unusedOperation}
        AND (NOT (${series}) OR r.round_number=${SERIES_GAMES})`,
    rememberLiveOperation,
  ], `${active} AND ${decided} AND r.phase='saving'`);
}

export function retry(db: D1Database, request: Parameters<TournamentRecords["retry"]>[0]) {
  const fields = { ...request, ...request.session };
  return readState(db, fields, [
    { commit: `UPDATE tournament_rooms AS r SET phase='saving',attempt=attempt+1,check_at=${NOW}+${SAVE_CHECK_MS},
      progress_seq=:sequence,progress_operation=:operationId
      ${transition} AND ${director} AND r.phase='failed' AND r.choice=:choice AND ${step} AND ${unusedOperation}`,
      replay: `${active} AND ${organizer}` },
    rememberLiveOperation,
  ], `${holder} AND ${decided} AND r.phase='saving' AND r.choice=:choice`);
}

// The choice number, not the control generation, fences the competing
// retry/abort requests. A later failure cannot grant another two minutes.
export function fail(db: D1Database, request: Parameters<TournamentRecords["fail"]>[0]) {
  return readState(db, request, [
    `UPDATE tournament_rooms AS r SET phase='failed',check_at=NULL,choice=choice+1,
      absent_at=coalesce(r.absent_at,${NOW}+${HOST_GRACE})
      ${transition} AND r.phase='saving' AND r.attempt=:attempt AND r.check_at<=${NOW}`,
  ], `${active} AND r.attempt=:attempt AND r.phase IN ('failed','published')`);
}

export function fence(db: D1Database, request: Parameters<TournamentRecords["fence"]>[0]) {
  const fields = { choice: null, ...request };
  return readState(db, fields, [
    `UPDATE tournament_rooms AS r SET progress_seq=:sequence,progress_operation=NULL,
      choice=CASE WHEN :choice IS NULL THEN choice ELSE choice+1 END
      ${transition} AND ${step} AND ${unusedOperation}
        AND (:choice IS NULL OR (r.phase='failed' AND r.choice=:choice))`,
    rememberLiveOperation,
  ], `m.closed_at IS NOT NULL OR r.progress_seq>=:sequence OR NOT ${unusedOperation}`);
}
