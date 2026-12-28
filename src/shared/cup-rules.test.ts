import { describe, expect, it } from "vitest";
import { CUP_SIZES, type CupConfig, type CupSlots } from "./cup";
import { cupAnnouncement, cupBand, cupDraw, cupRosterKey, cupTies, scoreCup, validCupConfig } from "./cup-rules";
import type { ExchangeRecord } from "./exchange";
import { LIVE_MAX_KEYS } from "./room-live";
import { computeScoreMetrics } from "./scoring";

const four = ["a", "b", "c", "d"];
const eight = [...four, "e", "f", "g", "h"];
const accepted = (score: number): ExchangeRecord => ({ status: "accepted", score });

function records(slots: CupSlots, ...scores: (number | null)[]) {
  const result = new Map<string, ExchangeRecord>();
  slots.forEach((id, i) => {
    const score = scores[i];
    if (id !== null && score != null) result.set(id, accepted(score));
  });
  return result;
}

describe("cup registration and bracket", () => {
  it("requires 4, 8 or 16 competitors and integer admission and reply deadlines", () => {
    const config: CupConfig = { size: 8, signupMinutes: 15, replySeconds: 60 };
    for (const size of CUP_SIZES) {
      expect(validCupConfig({ size, signupMinutes: 1, replySeconds: 30 })).toBe(true);
      expect(validCupConfig({ size, signupMinutes: 60, replySeconds: 300 })).toBe(true);
    }
    for (const size of [2, 3, 6, 12, 20, 32, "8", NaN]) {
      expect(validCupConfig({ ...config, size } as CupConfig)).toBe(false);
    }
    for (const signupMinutes of [0, 1.2, 61, NaN]) expect(validCupConfig({ ...config, signupMinutes })).toBe(false);
    for (const replySeconds of [29, 30.1, 301, Infinity]) expect(validCupConfig({ ...config, replySeconds })).toBe(false);
  });

  it("attaches the initial permutation to identities in canonical order, never to the joining order", () => {
    const shuffled = ["c", "b", "d", "a"];
    const order = [2, 1, 3, 0];
    expect(cupRosterKey(shuffled)).toBe(cupRosterKey(four));
    expect(cupRosterKey(["a,b", "c", "d", "e"])).not.toBe(cupRosterKey(["a", "b,c", "d", "e"]));
    expect(cupDraw(Object.freeze([...four]), order)).toEqual(shuffled);
    expect(cupDraw(shuffled, order)).toEqual(shuffled);
    expect(cupDraw(shuffled, [1, 2, 3, 0])).toEqual(["b", "c", "d", "a"]);
    expect(shuffled).toEqual(["c", "b", "d", "a"]);
  });

  it("rejects malformed rosters, draws and out-of-range rounds and pairs", () => {
    for (const ids of [[], four.slice(1), [...four, ...four], ["", ...four.slice(1)]]) {
      expect(() => cupRosterKey(ids)).toThrow();
      expect(() => cupDraw(ids, [0, 1, 2, 3])).toThrow();
    }
    for (const order of [[0, 1, 2], [0, 1, 2, 3, 4], [0, 1, 2, 2], [0, 1, 2, -1], [0, 1, 2, 4], [0, 1, 2, 0.5]]) {
      expect(() => cupDraw(four, order)).toThrow();
    }
    expect(() => scoreCup(1, [null, "b", "c", "d"], new Map(), new Map())).toThrow();
    expect(() => scoreCup(2, [null, "b", "c", "b"], new Map(), new Map())).toThrow();
    for (const round of [0, 1.5, 3, NaN]) {
      expect(() => cupBand(4, round, 0)).toThrow();
      expect(() => scoreCup(round, four, new Map(), new Map())).toThrow();
    }
    for (const pair of [-1, 0.5, 2]) expect(() => cupBand(4, 2, pair)).toThrow();
  });

  it("pairs adjacent winners and adjacent losers within the same band, regardless of overall points", () => {
    const initial = scoreCup(1, eight, records(eight, 99, 98, 2, 5, 7, 8, 9, 2), new Map());
    expect(initial.outcomes).toEqual(["left", "right", "right", "left"]);
    expect(initial.next).toEqual(["a", "d", "f", "g", "b", "c", "e", "h"]);
    expect([0, 1, 2, 3].map(i => cupBand(8, 2, i))).toEqual([
      { first: 1, last: 4 }, { first: 1, last: 4 }, { first: 5, last: 8 }, { first: 5, last: 8 },
    ]);
    const second = initial.next!;
    const final = scoreCup(2, second, records(second, 1, 2, 9, 4, 9, 1, 1, 9), new Map()).next!;
    expect(final).toEqual(["d", "f", "a", "g", "b", "h", "c", "e"]);
    expect([0, 1, 2, 3].map(i => cupBand(8, 3, i))).toEqual([
      { first: 1, last: 2 }, { first: 3, last: 4 }, { first: 5, last: 6 }, { first: 7, last: 8 },
    ]);
    expect(scoreCup(3, final, records(final, 1, 2, 4, 4, 10, 8, 1, 2), new Map())).toEqual({
      outcomes: ["right", "draw", "left", "right"], ranks: [["f"], ["d"], ["a", "g"], [], ["b"], ["h"], ["e"], ["c"]],
    });
  });
});

describe("cup adjudication", () => {
  it("requests exactly the intermediate ties and replays their stored picks", () => {
    const points = records(eight, 5, 4, 0, 0, null, null, 7, 7);
    const picks = new Map<number, 0 | 1>([[3, 1], [1, 0]]);
    expect(cupTies(1, eight, points)).toEqual([1, 3]);
    const result = scoreCup(1, eight, points, picks);
    expect(result).toEqual({
      outcomes: ["left", "draw-left", "void", "draw-right"], next: ["a", "c", null, "h", "b", "d", null, "g"],
    });
    expect(scoreCup(1, eight, points, picks)).toEqual(result);
    expect(() => scoreCup(1, eight, points, new Map([[3, 1]]))).toThrow();
    expect(() => scoreCup(1, eight, points, new Map(picks).set(3, 2 as 1))).toThrow();
    expect(() => scoreCup(1, eight, points, new Map(picks).set(0, 1))).toThrow();
    expect(cupTies(3, eight, points)).toEqual([]);
    expect(() => scoreCup(3, eight, points, picks)).toThrow();
  });

  it("distinguishes rounded zero from every form of no record and ignores extraneous records", () => {
    const zero = computeScoreMetrics(1, 4).score;
    expect(zero).toBe(0);
    for (const status of ["empty", "withdrawn", "missing"] as const) {
      const points = records(four, zero, null, null, zero);
      points.set("b", { status });
      points.set("visitor", accepted(50));
      expect(scoreCup(1, four, points, new Map())).toEqual({
        outcomes: ["left-only", "right-only"], next: ["a", "d", null, null],
      });
      expect(scoreCup(2, four, points, new Map())).toEqual({
        outcomes: ["left-only", "right-only"], ranks: [["a"], [], ["d"], []],
      });
    }
    const max = computeScoreMetrics(LIVE_MAX_KEYS, 0).score;
    expect(scoreCup(2, four, records(four, max, 1), new Map()).ranks).toEqual([["a"], ["b"], [], []]);
    for (const bad of [-1, 1.5, NaN, Infinity, max + 1]) {
      expect(() => scoreCup(1, four, records(four, bad), new Map())).toThrow();
    }
  });

  it("sends tied semifinalists with no surviving opponents to first and third without playing", () => {
    const semis = scoreCup(1, four, records(four, 10, 10), new Map([[0, 1]]));
    expect(semis).toEqual({ outcomes: ["draw-right", "void"], next: ["b", null, "a", null] });
    expect(scoreCup(2, semis.next!, new Map(), new Map())).toEqual({
      outcomes: ["bye", "bye"], ranks: [["b"], [], ["a"], []],
    });
  });

  it("keeps two survivors in separate byes for a whole round before they meet in the final", () => {
    const initial = scoreCup(1, eight, records(eight, 5, null, null, null, null, 1), new Map());
    expect(initial.next).toEqual(["a", null, "f", null, null, null, null, null]);
    const final = scoreCup(2, initial.next!, new Map(), new Map());
    expect(final).toEqual({
      outcomes: ["bye", "bye", "empty", "empty"], next: ["a", "f", null, null, null, null, null, null],
    });
    expect(scoreCup(3, final.next!, records(final.next!, 0, 0), new Map()).ranks).toEqual([["a", "f"], [], [], [], [], [], [], []]);
  });

  it("never awards a missing title to a lower bracket and stops as soon as nobody remains", () => {
    expect(scoreCup(2, [null, null, "a", "b"], records(four, 9, 8), new Map())).toEqual({
      outcomes: ["empty", "left"], ranks: [[], [], ["a"], ["b"]],
    });
    expect(scoreCup(1, four, new Map(), new Map())).toEqual({ outcomes: ["void", "void"], ranks: [[], [], [], []] });
    expect(scoreCup(2, eight.map(() => null), new Map(), new Map())).toEqual({
      outcomes: ["empty", "empty", "empty", "empty"], ranks: [[], [], [], [], [], [], [], []],
    });
  });

  it("limits common announcements to progression, including early termination", () => {
    expect(cupAnnouncement(1, 16, false)).toBe("次は第2回です。");
    expect(cupAnnouncement(2, 8, false)).toBe("次は決勝と順位決定戦です。");
    expect(cupAnnouncement(2, 4, true)).toBe("決勝と順位決定戦が終了しました。");
    expect(cupAnnouncement(1, 16, true)).toBe("打鍵杯が終了しました。");
  });
});

// Independent four-player oracle for the 6,593 cases in the specification review.
// A semifinal has nine pairs of record states plus a second pick for each valid tie.
function* semifinals(a: string, b: string) {
  for (const x of [null, 0, 1]) for (const y of [null, 0, 1]) {
    const points = [x, y];
    const first = x === null ? null : a;
    const second = y === null ? null : b;
    if (x === y && x !== null) {
      yield { points, high: a, low: b, pick: 0 as const };
      yield { points, high: b, low: a, pick: 1 as const };
    } else if ((x ?? -1) > (y ?? -1)) {
      yield { points, high: first, low: second };
    } else {
      yield { points, high: second, low: first };
    }
  }
}

function* placements(a: string | null, b: string | null) {
  // Both decline, either declines, or both enter. Only the last case has scores.
  yield { slots: [null, null], points: [null, null], ranks: [[], []] };
  if (a) yield { slots: [a, null], points: [null, null], ranks: [[a], []] };
  if (b) yield { slots: [null, b], points: [null, null], ranks: [[b], []] };
  if (!a || !b) return;
  for (const x of [null, 0, 1]) for (const y of [null, 0, 1]) {
    const ranks: string[][] = [[], []];
    if (x !== null) ranks[y !== null && y > x ? 1 : 0].push(a);
    if (y !== null) ranks[x !== null && x > y ? 1 : 0].push(b);
    yield { slots: [a, b], points: [x, y], ranks };
  }
}

describe("cup bracket coverage", () => {
  it("matches all four-player draws, missing records, zeroes, withdrawals, byes and final ranks", () => {
    let count = 0;
    for (const x of semifinals("a", "b")) for (const y of semifinals("c", "d")) {
      const picks = new Map<number, 0 | 1>();
      if (x.pick !== undefined) picks.set(0, x.pick);
      if (y.pick !== undefined) picks.set(1, y.pick);
      const points = records(four, ...x.points, ...y.points);
      expect(cupTies(1, four, points)).toEqual([...picks.keys()]);
      const start = scoreCup(1, four, points, picks);
      if (!x.high && !y.high) {
        expect(start.ranks).toEqual([[], [], [], []]);
        count++;
        continue;
      }
      expect(start.next).toEqual([x.high, y.high, x.low, y.low]);
      for (const top of placements(x.high, y.high)) for (const bottom of placements(x.low, y.low)) {
        const slots = [...top.slots, ...bottom.slots];
        const final = scoreCup(2, slots, records(slots, ...top.points, ...bottom.points), new Map());
        expect(final.ranks).toEqual([...top.ranks, ...bottom.ranks]);
        count++;
      }
    }
    expect(count).toBe(6_593);
  });

  it.each(CUP_SIZES)("lets every seat reach every rank without a rematch in a field of %i", size => {
    const entrants = Array.from({ length: size }, (_, i) => String(i));
    const results = new Map(entrants.map(id => [id, new Set<number>()]));
    // Alternate the winning side in each round according to a bit of the schedule.
    for (let schedule = 0; schedule < size; schedule++) {
      const played = new Set<string>();
      let slots: CupSlots = entrants;
      for (let round = 1; round <= Math.log2(size); round++) {
        expect([...slots].sort()).toEqual([...entrants].sort());
        for (let i = 0; i < size; i += 2) {
          const opponents = [slots[i], slots[i + 1]].sort().join(",");
          expect(played.has(opponents)).toBe(false);
          played.add(opponents);
        }
        const side = (schedule >> (round - 1)) & 1;
        const result = scoreCup(round, slots, records(slots, ...slots.map((_, i) => i % 2 === side ? 1 : 0)), new Map());
        if (round < Math.log2(size)) slots = result.next!;
        else result.ranks!.forEach(([id], i) => results.get(id)!.add(i + 1));
      }
    }
    for (const ranks of results.values()) expect(ranks.size).toBe(size);
  });
});
