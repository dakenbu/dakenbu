import { CUP_SIZES, type CupConfig, type CupOutcome, type CupResult, type CupSize, type CupSlots } from "./cup";
import type { ExchangeRecord } from "./exchange";
import { exchangeOutcome } from "./exchange-rules";
import { LIVE_MAX_KEYS } from "./room-live";
import { computeScoreMetrics } from "./scoring";

const maxScore = computeScoreMetrics(LIVE_MAX_KEYS, 0).score;

function cupSize(size: number): size is CupSize {
  return CUP_SIZES.some(allowed => size === allowed);
}

export function validCupConfig(config: CupConfig) {
  return cupSize(config?.size) && Number.isInteger(config.signupMinutes) &&
    config.signupMinutes >= 1 && config.signupMinutes <= 60 &&
    Number.isInteger(config.replySeconds) && config.replySeconds >= 30 && config.replySeconds <= 300;
}

function checkSlots(slots: readonly (string | null)[], first: boolean) {
  if (!cupSize(slots.length)) throw new Error("Invalid cup size");
  const used = new Set<string>();
  for (const id of slots) {
    if (id === null && !first) continue;
    if (typeof id !== "string" || !id || used.has(id)) throw new Error("Invalid cup roster");
    used.add(id);
  }
}

function orderedIds(ids: readonly string[]) {
  checkSlots(ids, true);
  return [...ids].sort();
}

// The draw follows member IDs across roster edits, renames and tab changes.
export function cupRosterKey(ids: readonly string[]) {
  return JSON.stringify(orderedIds(ids));
}

export function cupDraw(ids: readonly string[], permutation: readonly number[]): string[] {
  const ordered = orderedIds(ids);
  if (permutation.length !== ordered.length || new Set(permutation).size !== ordered.length) {
    throw new Error("Invalid cup permutation");
  }
  const draw: string[] = [];
  for (const index of permutation) {
    if (!Number.isInteger(index) || index < 0 || index >= ordered.length) throw new Error("Invalid cup permutation");
    draw.push(ordered[index]);
  }
  return draw;
}

function bandWidth(size: number, round: number) {
  if (!cupSize(size) || !Number.isInteger(round) || round < 1 || round > Math.log2(size)) {
    throw new Error("Invalid cup round");
  }
  return size / 2 ** (round - 1);
}

/** One-based ranks and rounds. The pair index is zero-based within the whole round. */
export function cupBand(size: CupSize, round: number, pair: number) {
  const width = bandWidth(size, round);
  if (!Number.isInteger(pair) || pair < 0 || pair >= size / 2) throw new Error("Invalid cup pair");
  const start = Math.floor(2 * pair / width) * width;
  return { first: start + 1, last: start + width };
}

function points(record?: ExchangeRecord) {
  if (!record || record.status === "empty" || record.status === "withdrawn" || record.status === "missing") return;
  if (record.status !== "accepted" || !Number.isInteger(record.score) || record.score < 0 || record.score > maxScore) {
    throw new Error("Invalid cup score");
  }
  return record.score;
}

type Match = { outcome: CupOutcome; upper: string | null; lower: string | null };

function match(left: string | null, right: string | null, records: ReadonlyMap<string, ExchangeRecord>): Match {
  // Empty seats are settled at the start. Entries in the records map cannot turn a bye into a game.
  if (left === null || right === null) {
    const upper = left ?? right;
    return { outcome: upper === null ? "empty" : "bye", upper, lower: null };
  }
  const a = points(records.get(left)), b = points(records.get(right));
  switch (exchangeOutcome(a, b)) {
    case "blue": return b === undefined ? { outcome: "left-only", upper: left, lower: null }
      : { outcome: "left", upper: left, lower: right };
    case "white": return a === undefined ? { outcome: "right-only", upper: right, lower: null }
      : { outcome: "right", upper: right, lower: left };
    case "void": return { outcome: "void", upper: null, lower: null };
    case "draw": return { outcome: "draw", upper: left, lower: right };
  }
}

function matches(round: number, slots: readonly (string | null)[], records: ReadonlyMap<string, ExchangeRecord>) {
  checkSlots(slots, round === 1);
  return Array.from({ length: slots.length / 2 }, (_, i) => match(slots[2 * i], slots[2 * i + 1], records));
}

/** Only intermediate draws need a saved pick. An absent pick must never default to one side. */
export function cupTies(round: number, slots: readonly (string | null)[], records: ReadonlyMap<string, ExchangeRecord>) {
  const width = bandWidth(slots.length, round);
  const games = matches(round, slots, records);
  return width === 2 ? [] : games.flatMap((game, i) => game.outcome === "draw" ? [i] : []);
}

export function scoreCup(round: number, slots: readonly (string | null)[], records: ReadonlyMap<string, ExchangeRecord>,
  picks: ReadonlyMap<number, 0 | 1>): CupResult {
  const width = bandWidth(slots.length, round);
  const games = matches(round, slots, records);
  let used = 0;
  for (const [i, game] of games.entries()) {
    if (width === 2 || game.outcome !== "draw") continue;
    const pick = picks.get(i);
    if (pick !== 0 && pick !== 1) throw new Error("Invalid cup pick");
    if (pick === 1) [game.upper, game.lower] = [game.lower, game.upper];
    game.outcome = pick === 0 ? "draw-left" : "draw-right";
    used++;
  }
  if (used !== picks.size) throw new Error("Unexpected cup pick");
  const outcomes = games.map(game => game.outcome);
  if (width === 2 || games.every(game => game.upper === null)) {
    // Final draws share the higher rank. An empty final never promotes a lower pair.
    const ranks = Array.from({ length: slots.length }, (): string[] => []);
    for (const [i, { upper, lower, outcome }] of games.entries()) {
      if (upper !== null) ranks[2 * i].push(upper);
      if (lower !== null) ranks[2 * i + (outcome === "draw" ? 0 : 1)].push(lower);
    }
    return { outcomes, ranks };
  }
  // Preserve every position, including nulls. Adjacent pairs within each rank band
  // send their upper players to its first half and lower players to its second half.
  const next: CupSlots = [];
  for (let i = 0; i < games.length; i += width / 2) {
    const group = games.slice(i, i + width / 2);
    next.push(...group.map(game => game.upper), ...group.map(game => game.lower));
  }
  return { outcomes, next };
}

/** Common commentary may describe only the stage, even when the last round has no games. */
export function cupAnnouncement(round: number, size: CupSize, finished: boolean) {
  const width = bandWidth(size, round);
  if (width === 2) return "決勝と順位決定戦が終了しました。";
  if (finished) return "打鍵杯が終了しました。";
  return width === 4 ? "次は決勝と順位決定戦です。" : `次は第${round + 1}回です。`;
}
