import { z } from "zod";
import { SERIES_GAMES } from "../../shared/series";
import { seriesResult } from "./series-result";
import { cupResult } from "./cup-result";
import { fixedStanding } from "./fixed-standing";
import { raceResult } from "./relay-result";
import { exchangeOutcome } from "../../shared/exchange-rules";
import { HOST_GRACE } from "../../shared/tournament";
import { active, scope } from "./conditions";
import { rememberLiveOperation, unusedOperation } from "./operations";
import type { TournamentRecords } from "./ports";
import { readState } from "./room-state";
import { NOW } from "./sql";

const player = {
  number: z.int().min(1).max(20),
  name: z.string().min(1).max(80).refine(name => !/\p{Cc}/u.test(name)),
  team: z.enum(["blue", "white"]),
};
const pair = z.strictObject({
  blue: player.name, white: player.name, outcome: z.enum(["blue", "white", "draw", "void"]),
});
const result = z.strictObject({
  pairs: z.array(pair).min(2).max(10).optional(),
  outcome: z.enum(["blue", "white", "draw"]),
  values: z.strictObject({ blue: z.int().nonnegative(), white: z.int().nonnegative() }),
  players: z.array(z.discriminatedUnion("status", [
    z.strictObject({ ...player, status: z.literal("accepted"), score: z.int().nonnegative() }),
    z.strictObject({ ...player, status: z.enum(["empty", "withdrawn", "missing"]) }),
  ])).min(4).max(20),
}).refine(({ players }) => new Set(players.map(p => p.number)).size === players.length &&
  players.every(p => p.number <= players.length) && players.some(p => p.status === "accepted") &&
  players.filter(p => p.team === "blue").length * 2 === players.length)
  .refine(({ players, pairs, outcome, values }) => {
    if (!pairs) return true;
    const remaining = new Map(players.map(p => [p.name, p]));
    if (remaining.size !== players.length) return false;
    const wins = { blue: 0, white: 0 };
    for (const match of pairs) {
      const blue = remaining.get(match.blue), white = remaining.get(match.white);
      if (blue?.team !== "blue" || white?.team !== "white" ||
        exchangeOutcome(blue.status === "accepted" ? blue.score : undefined,
          white.status === "accepted" ? white.score : undefined) !== match.outcome) return false;
      remaining.delete(match.blue);
      remaining.delete(match.white);
      if (match.outcome === "blue" || match.outcome === "white") wins[match.outcome]++;
    }
    return !remaining.size && wins.blue === values.blue && wins.white === values.white &&
      exchangeOutcome(wins.blue, wins.white) === outcome;
  });

// Publication accepts only the room's allowlisted candidate, tied to
// the original format and roster size, never a client-provided result.
export async function publish(
  db: D1Database, request: Parameters<TournamentRecords["publish"]>[0],
): ReturnType<TournamentRecords["publish"]> {
  const parsed = z.union([result, raceResult, fixedStanding, cupResult, seriesResult]).nullable().safeParse(request.result);
  if (!parsed.success) return { status: "denied" };
  const fields = { ...request, result: parsed.data, ownerAwards:request.ownerAwards === true && parsed.data !== null && "mode" in parsed.data && parsed.data.mode === "series" };
  return readState(db, fields, [
    `UPDATE tournament_matches AS m SET published_at=${NOW},result_json=:result,
        reason=CASE WHEN :result IS NULL AND json_type(m.settings_json,'$.config.wordsPerLeg')='integer'
          THEN 'no-finisher' ELSE m.reason END,
        outcome=CASE WHEN :result IS NULL THEN 'void' ELSE 'completed' END
      FROM tournaments t JOIN tournament_rooms r ON r.tournament_id=t.id AND r.generation=t.generation
      WHERE ${scope} AND m.id=r.match_id AND m.tournament_id=t.id AND ${active}
        AND r.phase='saving' AND r.attempt=:attempt AND r.progress_seq+1=:sequence AND m.outcome IS NULL AND ${unusedOperation}
        AND json_extract(m.settings_json,'$.config.mode') IN ('total','wins','relay','cup','series')
        AND (json_extract(m.settings_json,'$.config.mode')<>'series' OR r.round_number=${SERIES_GAMES})
        AND (json_extract(m.settings_json,'$.config.mode')<>'cup' OR
          (:result IS NOT NULL AND json_extract(:result,'$.size')=m.player_count AND json_array_length(:result,'$.rounds')=r.round_number))
        AND (:result IS NULL OR json_extract(m.settings_json,'$.config.mode')=
          CASE WHEN json_extract(:result,'$.mode')='fixed-relay' THEN 'relay'
            WHEN json_extract(:result,'$.mode') IN ('cup','relay','series') THEN json_extract(:result,'$.mode')
            WHEN json_type(:result,'$.pairs')='array' THEN 'wins' ELSE 'total' END)
        AND (:result IS NULL OR CASE WHEN json_type(m.settings_json,'$.config.wordsPerLeg') IS NOT NULL THEN
          json_extract(:result,'$.mode')='fixed-relay'
          AND json_extract(:result,'$.config.wordsPerLeg')=json_extract(m.settings_json,'$.config.wordsPerLeg')
          AND json_extract(:result,'$.config.teamSize')=json_extract(m.settings_json,'$.config.teamSize')
          AND json_extract(:result,'$.config.teamCount')=coalesce(json_extract(m.settings_json,'$.config.teamCount'),2)
          AND json_extract(:result,'$.config.signupMinutes')=json_extract(m.settings_json,'$.config.signupMinutes')
          AND json_extract(:result,'$.config.packId')=json_extract(m.settings_json,'$.packId')
          ELSE json_extract(:result,'$.mode') IS NOT 'fixed-relay' END)
        AND (json_extract(:result,'$.mode') IS NOT 'relay' OR
          json_extract(m.settings_json,'$.config.teamSize')=(SELECT max(json_extract(value,'$.leg')) FROM json_each(:result,'$.players')))
        AND (:result IS NULL OR json_extract(:result,'$.mode')='cup' OR
          json_array_length(:result,'$.players')=m.player_count*CASE WHEN json_extract(:result,'$.mode')='series' THEN ${SERIES_GAMES} ELSE 1 END)`,
    rememberLiveOperation,
    `UPDATE tournament_rooms AS r SET phase='published',check_at=NULL,
      owner_awards=CASE WHEN r.owner_plays=1 AND :ownerAwards=1 THEN 1 ELSE 0 END,
      absent_at=m.published_at+${HOST_GRACE},progress_seq=:sequence,progress_operation=:operationId
      FROM tournament_matches m WHERE ${scope} AND r.match_id=m.id AND r.phase='saving'
        AND m.published_at IS NOT NULL AND m.generation=r.generation`,
  ], "r.phase='published' AND r.progress_seq=:sequence AND r.progress_operation=:operationId AND r.attempt=:attempt AND m.result_json IS :result");
}
