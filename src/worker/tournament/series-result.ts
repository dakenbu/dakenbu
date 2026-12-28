import { z } from "zod";
import type { ExchangeEntry, ExchangeRecord } from "../../shared/exchange";
import { LIVE_MAX_KEYS } from "../../shared/room-live";
import { computeScoreMetrics } from "../../shared/scoring";
import { SERIES_GAMES } from "../../shared/series";
import { scoreSeries } from "../../shared/series-rules";

const team = z.enum(["blue", "white"]);
const name = z
  .string()
  .min(1)
  .max(80)
  .refine((s) => !/\p{Cc}/u.test(s));
const score = z.int().min(0).max(computeScoreMetrics(LIVE_MAX_KEYS, 0).score);
const player = { name, team, number: z.int().min(1).max(20), round: z.int().min(1).max(SERIES_GAMES) };
const result = z.discriminatedUnion("status", [
  z.strictObject({ ...player, status: z.literal("accepted"), score }),
  z.strictObject({ ...player, status: z.enum(["withdrawn", "missing", "empty"]) }),
]);
const award = { name, team, scores: z.tuple([score, score, score]), total: z.int().nonnegative() };
const summary = {
  values: z.strictObject({ blue: z.int().nonnegative(), white: z.int().nonnegative() }),
  noRecord: z.array(team).max(2),
};
const outcome = z.enum(["blue", "white", "draw"]);

// Re-score all three games instead of trusting a supplied cumulative score,
// a claimed comeback margin, award recipient, or tie-break.
export const seriesResult = z
  .strictObject({
    mode: z.literal("series"),
    outcome,
    ...summary,
    rounds: z.array(z.strictObject({ ...summary, outcome: outcome.or(z.literal("void")) })).length(SERIES_GAMES),
    awards: z.strictObject({
      mvps: z.array(z.strictObject(award)).max(20),
      comebacks: z.array(z.strictObject({ ...award, improvement: z.int().positive() })).max(10),
    }),
    players: z
      .array(result)
      .min(4 * SERIES_GAMES)
      .max(20 * SERIES_GAMES),
  })
  .refine((input) => {
    const size = input.players.length / SERIES_GAMES;
    if (!Number.isInteger(size) || size % 2) return false;
    const entries: ExchangeEntry[] = [];
    const games = Array.from({ length: SERIES_GAMES }, () => new Map<string, ExchangeRecord>());
    for (const [i, row] of input.players.entries()) {
      const j = i % size,
        n = Math.floor(i / size);
      if (row.number !== j + 1 || row.round !== n + 1) return false;
      if (n === 0) entries.push({ name: row.name, team: row.team, memberId: row.name });
      if (row.name !== entries[j].name || row.team !== entries[j].team) return false;
      games[n].set(row.name, row);
    }
    if (games[0].size !== size || entries.filter((p) => p.team === "blue").length !== size / 2) return false;
    const expected = scoreSeries(entries, games);
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    return (
      expected.outcome === input.outcome &&
      same(expected.values, input.values) &&
      same(expected.noRecord, input.noRecord) &&
      same(expected.awards, input.awards) &&
      expected.rounds.every(
        (r, i) =>
          r.outcome === input.rounds[i].outcome &&
          same(r.values, input.rounds[i].values) &&
          same(r.noRecord, input.rounds[i].noRecord),
      )
    );
  });
