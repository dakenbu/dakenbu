import { z } from "zod";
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
const result = z.strictObject({
  outcome: z.enum(["blue", "white", "draw"]),
  values: z.strictObject({ blue: z.int().nonnegative(), white: z.int().nonnegative() }),
  players: z.array(z.discriminatedUnion("status", [
    z.strictObject({ ...player, status: z.literal("accepted"), score: z.int().nonnegative() }),
    z.strictObject({ ...player, status: z.enum(["empty", "withdrawn", "missing"]) }),
  ])).min(4).max(20),
}).refine(({ players }) => new Set(players.map(p => p.number)).size === players.length &&
  players.every(p => p.number <= players.length) && players.some(p => p.status === "accepted") &&
  players.filter(p => p.team === "blue").length * 2 === players.length);

// Scoring and all competition rules stay in the live room. Only accept
// the allowlisted shape, with exactly the configured number of players.
export async function publish(
  db: D1Database, request: Parameters<TournamentRecords["publish"]>[0],
): ReturnType<TournamentRecords["publish"]> {
  const parsed = result.nullable().safeParse(request.result);
  if (!parsed.success) return { status: "denied" };
  const fields = { ...request, result: parsed.data };
  return readState(db, fields, [
    `UPDATE tournament_matches AS m SET published_at=${NOW},result_json=:result,
        outcome=CASE WHEN :result IS NULL THEN 'void' ELSE 'completed' END
      FROM tournaments t JOIN tournament_rooms r ON r.tournament_id=t.id AND r.generation=t.generation
      WHERE ${scope} AND m.id=r.match_id AND m.tournament_id=t.id AND ${active}
        AND r.phase='saving' AND r.attempt=:attempt AND r.progress_seq+1=:sequence AND m.outcome IS NULL AND ${unusedOperation}
        AND json_extract(m.settings_json,'$.config.mode')='total'
        AND (:result IS NULL OR json_array_length(:result,'$.players')=m.player_count)`,
    rememberLiveOperation,
    `UPDATE tournament_rooms AS r SET phase='published',check_at=NULL,
      absent_at=m.published_at+${HOST_GRACE},progress_seq=:sequence,progress_operation=:operationId
      FROM tournament_matches m WHERE ${scope} AND r.match_id=m.id AND r.phase='saving'
        AND m.published_at IS NOT NULL AND m.generation=r.generation`,
  ], "r.phase='published' AND r.progress_seq=:sequence AND r.progress_operation=:operationId AND r.attempt=:attempt AND m.result_json IS :result");
}
