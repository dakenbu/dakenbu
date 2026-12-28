import { z } from "zod";
import { exchangeTeams, EXCHANGE_TEAMS, mapTeams } from "../../shared/exchange";
import { exchangeOutcome } from "../../shared/exchange-rules";
import { LIVE_MAX_KEYS } from "../../shared/room-live";
import { computeScoreMetrics } from "../../shared/scoring";

const team = z.enum(EXCHANGE_TEAMS);
const row = {
  number: z.int().min(1).max(20),
  leg: z.int().min(1).max(10),
  team,
  name: z
    .string()
    .min(1)
    .max(80)
    .refine((name) => !/\p{Cc}/u.test(name)),
};
const runner = z.discriminatedUnion("status", [
  z.strictObject({
    ...row,
    status: z.literal("accepted"),
    score: z.int().min(0).max(computeScoreMetrics(LIVE_MAX_KEYS, 0).score),
  }),
  z.strictObject({ ...row, status: z.enum(["withdrawn", "missing", "empty", "absent", "failed", "invalid"]) }),
]);

// The configured count and number of legs are checked in the publication
// transaction. No provisional score, sample, key or account field is stored.
export const raceResult = z
  .strictObject({
    mode: z.literal("relay"),
    outcome: z.enum(["blue", "white", "draw", "ranked"]),
    values: z.partialRecord(team, z.int().nonnegative()),
    ranks: z.partialRecord(team, z.int().positive()).optional(),
    noRecord: z.array(team).max(9),
    players: z.array(runner).min(4).max(20),
  })
  .refine(({ players, values, outcome, noRecord, ranks }) => {
    const count = Object.keys(values).length;
    const teams = exchangeTeams(count);
    const size = players.length / count;
    if (
      count < 2 ||
      !Number.isInteger(size) ||
      size < 2 ||
      teams.some((t) => values[t] === undefined) ||
      new Set(players.map((p) => p.number)).size !== players.length ||
      new Set(players.map((p) => p.name)).size !== players.length ||
      new Set(players.map((p) => p.team + p.leg)).size !== players.length ||
      players.some((p) => p.number > players.length || !teams.includes(p.team) || p.leg > size)
    )
      return false;
    const sums = mapTeams(teams, () => 0);
    const scored = new Set<string>();
    for (const p of players)
      if (p.status === "accepted") {
        scored.add(p.team);
        sums[p.team] += p.score;
      }
    if (
      !scored.size ||
      noRecord.length !== count - scored.size ||
      teams.some((t) => values[t] !== sums[t] || noRecord.includes(t) === scored.has(t))
    )
      return false;
    if (count === 2)
      return (
        !ranks &&
        outcome ===
          exchangeOutcome(scored.has("blue") ? sums.blue : undefined, scored.has("white") ? sums.white : undefined)
      );
    return (
      !!ranks &&
      outcome === "ranked" &&
      Object.keys(ranks).length === scored.size &&
      teams.every(
        (t) => !scored.has(t) || ranks[t] === 1 + teams.filter((s) => scored.has(s) && sums[s] > sums[t]).length,
      )
    );
  });
