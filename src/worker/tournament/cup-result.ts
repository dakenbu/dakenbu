import { z } from "zod";
import { CUP_SIZES, type CupSlots } from "../../shared/cup";
import { scoreCup } from "../../shared/cup-rules";
import type { ExchangeRecord } from "../../shared/exchange";
import { LIVE_MAX_KEYS } from "../../shared/room-live";
import { computeScoreMetrics } from "../../shared/scoring";

const name = z
  .string()
  .min(1)
  .max(80)
  .refine((value) => !/\p{Cc}/u.test(value));
const number = z.int().min(1).max(16);
const round = z.int().min(1).max(4);
const player = { name, number, round };
const row = z.discriminatedUnion("status", [
  z.strictObject({
    ...player,
    status: z.literal("accepted"),
    score: z.int().min(0).max(computeScoreMetrics(LIVE_MAX_KEYS, 0).score),
  }),
  z.strictObject({ ...player, status: z.enum(["missing", "withdrawn", "empty", "bye", "declined"]) }),
]);
const draw = z.strictObject({
  number: round,
  slots: z.array(name.nullable()).min(4).max(16),
  outcomes: z
    .array(
      z.enum(["left", "right", "left-only", "right-only", "draw-left", "draw-right", "draw", "bye", "void", "empty"]),
    )
    .min(2)
    .max(8),
});

// Replay the fixed picks, including decisions with a vacancy or a tie.
// This checks names, numbering, admission to each round and the exact final
// ranks without trusting any totals or generating a second random draw.
export const cupResult = z
  .strictObject({
    mode: z.literal("cup"),
    outcome: z.literal("ranked"),
    size: z.literal(CUP_SIZES),
    rounds: z.array(draw).min(1).max(4),
    ranks: z.array(z.array(name).max(2)).min(4).max(16),
    players: z.array(row).min(4).max(64),
  })
  .refine(({ size, rounds, ranks, players }) => {
    let expected: CupSlots | undefined = rounds[0].slots;
    if (
      expected.length !== size ||
      expected.includes(null) ||
      new Set(expected).size !== size ||
      ranks.length !== size ||
      rounds.length > Math.log2(size)
    )
      return false;
    const ids = new Map<string, number>();
    let index = 0;
    for (const [i, game] of rounds.entries()) {
      if (!expected || game.number !== i + 1 || game.slots.length !== size || game.outcomes.length !== size / 2)
        return false;
      const records = new Map<string, ExchangeRecord>();
      for (const [j, label] of expected.entries()) {
        if (label === null) {
          if (game.slots[j] !== null) return false;
          continue;
        }
        const entry = players[index++];
        if (!entry || entry.round !== game.number || entry.name !== label || entry.number > size) return false;
        if (!i) ids.set(label, entry.number);
        if (ids.get(label) !== entry.number) return false;
        if (entry.status === "declined") {
          if (!i || game.slots[j] !== null) return false;
        } else {
          if (game.slots[j] !== label || (entry.status === "bye") !== (game.slots[j ^ 1] === null)) return false;
          if (entry.status !== "bye")
            records.set(label, entry.status === "accepted" ? entry : { status: entry.status });
        }
      }
      const picks = new Map<number, 0 | 1>();
      game.outcomes.forEach((outcome, pair) => {
        if (outcome === "draw-left" || outcome === "draw-right") picks.set(pair, outcome === "draw-left" ? 0 : 1);
      });
      try {
        const verdict = scoreCup(game.number, game.slots, records, picks);
        if (verdict.outcomes.some((outcome, j) => outcome !== game.outcomes[j])) return false;
        if (verdict.ranks)
          return (
            i === rounds.length - 1 &&
            players.length === index &&
            new Set(ids.values()).size === size &&
            JSON.stringify(verdict.ranks) === JSON.stringify(ranks)
          );
        expected = verdict.next;
      } catch {
        return false;
      }
    }
    return false;
  });
