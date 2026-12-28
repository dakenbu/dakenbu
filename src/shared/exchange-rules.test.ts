import { describe, expect, it } from "vitest";
import type { ExchangeConfig, ExchangeEntry, ExchangeRecord } from "./exchange";
import { exchangeRules as rules } from "./exchange-rules";
import { sixConfig, sixDraw, sixExpected, sixPlayers, sixRecords } from "./exchange.test-helper";
import { LIVE_MAX_KEYS } from "./room-live";
import { computeScoreMetrics } from "./scoring";

const four = [sixPlayers[0], sixPlayers[1], sixPlayers[3], sixPlayers[4]];
const twoPairs = sixDraw.slice(0, 2);
const total: ExchangeConfig = { ...sixConfig, teamSize: 2 };
const wins: ExchangeConfig = { ...total, mode: "wins" };
const accepted = (score: number): ExchangeRecord => ({ status: "accepted", score });

describe("exchange registration", () => {
  it("requires an integer team size and signup window and only accepts available modes", () => {
    for (const mode of ["total", "wins", "relay"] as const) {
      for (const signupMinutes of [1, 5, 30, 60]) expect(rules.validConfig({ ...total, mode, signupMinutes })).toBe(true);
    }
    for (const signupMinutes of [0, 1.5, 61, NaN, Infinity]) {
      expect(rules.validConfig({ ...total, signupMinutes })).toBe(false);
    }
    for (const teamSize of [0, 1, 2.5, 11, NaN, Infinity]) {
      expect(rules.validConfig({ ...total, teamSize })).toBe(false);
    }
    expect(rules.validConfig({ ...total, mode: "cup" } as unknown as ExchangeConfig)).toBe(false);
  });

  it("checks relay team membership without treating a relay as a single round", () => {
    const relay = { ...sixConfig, mode: "relay" } as const;
    expect(rules.complete(relay, sixPlayers)).toBe(true);
    expect(rules.complete(relay, four)).toBe(false);
    expect(() => rules.score(relay, sixPlayers, sixRecords, sixDraw)).toThrow(/confirmed legs/);
  });

  it.each([2, 3, 4, 5, 6, 7, 8, 9, 10])("requires exactly %i distinct participants on each side", teamSize => {
    const config = { ...wins, teamSize };
    const entries: ExchangeEntry[] = Array.from({ length: teamSize * 2 }, (_, i) => ({
      memberId: String(i), name: "同名", team: i < teamSize ? "blue" : "white",
    }));
    expect(rules.complete(config, entries)).toBe(true);
    expect(rules.complete(config, entries.slice(1))).toBe(false);
    expect(rules.complete(config, [{ ...entries[0], team: "white" }, ...entries.slice(1)])).toBe(false);
    for (const memberId of ["", entries[1].memberId, entries[teamSize].memberId]) {
      expect(rules.complete(config, [{ ...entries[0], memberId }, ...entries.slice(1)])).toBe(false);
    }
    const pairs = rules.draw(entries, Array.from({ length: teamSize }, (_, i) => teamSize - i - 1));
    expect(new Set(pairs.flatMap(pair => [pair.blue, pair.white]))).toEqual(new Set(entries.map(e => e.memberId)));
  });

  it("rejects unbalanced, incomplete and invalid teams before drawing or scoring", () => {
    const invalid = [{ ...four[0], team: "red" } as unknown as ExchangeEntry, ...four.slice(1)];
    expect(() => rules.rosterKey(invalid)).toThrow();
    for (const entries of [invalid, four.slice(1), [four[0], four[0], four[2], four[3]], [four[0], four[3]]]) {
      expect(rules.complete(total, entries)).toBe(false);
      expect(() => rules.draw(entries, [0, 1])).toThrow();
      expect(() => rules.score(total, entries, new Map())).toThrow();
    }
    expect(() => rules.score(sixConfig, four, new Map())).toThrow();
  });
});

describe("exchange scoring", () => {
  it("makes white win 2600–2200 on points, but blue win 2–1 in the same three matchups", () => {
    const points = rules.score(sixConfig, sixPlayers, sixRecords);
    expect(points).toMatchObject(sixExpected.total);
    expect(points).not.toHaveProperty("pairs");
    const matches = rules.score({ ...sixConfig, mode: "wins" }, sixPlayers, sixRecords, sixDraw);
    expect(matches).toMatchObject(sixExpected.wins);
    expect(matches.pairs).toEqual([
      { blue: "青1", white: "白1", outcome: "blue" },
      { blue: "青2", white: "白2", outcome: "blue" },
      { blue: "青3", white: "白3", outcome: "white" },
    ]);
    expect(matches.players).toEqual(points.players);
  });

  it("counts a rounded zero as a valid performance against any kind of no record", () => {
    const { score } = computeScoreMetrics(1, 4);
    expect(score).toBe(0);
    const records = new Map<string, ExchangeRecord>([
      ["b1", accepted(score)], ["b2", { status: "withdrawn" }], ["w2", { status: "empty" }],
    ]);
    expect(rules.score(total, four, records)).toMatchObject({ outcome: "blue", values: { blue: 0, white: 0 } });
    expect(rules.score(wins, four, records, twoPairs)).toEqual({
      outcome: "blue", values: { blue: 1, white: 0 },
      pairs: [{ blue: "青1", white: "白1", outcome: "blue" }, { blue: "青2", white: "白2", outcome: "void" }],
      players: [
        { name: "青1", team: "blue", status: "accepted", score: 0 },
        { name: "青2", team: "blue", status: "withdrawn" },
        { name: "白1", team: "white", status: "missing" },
        { name: "白2", team: "white", status: "empty" },
      ],
    });
    records.set("b1", { status: "empty" });
    for (const result of [rules.score(total, four, records), rules.score(wins, four, records, twoPairs)]) {
      expect(result).toMatchObject({ outcome: "void", values: { blue: 0, white: 0 } });
    }
    records.set("w2", accepted(0));
    expect(rules.score(total, four, records).outcome).toBe("white");
    expect(rules.score(wins, four, records, twoPairs)).toMatchObject({ outcome: "white", values: { blue: 0, white: 1 } });
  });

  it("counts tied pairs as zero wins and distinguishes a draw from a void", () => {
    const records = new Map(four.map(p => [p.memberId, accepted(0)]));
    expect(rules.score(total, four, records)).toMatchObject({ outcome: "draw", values: { blue: 0, white: 0 } });
    expect(rules.score(wins, four, records, twoPairs)).toMatchObject({
      outcome: "draw", values: { blue: 0, white: 0 }, pairs: [{ outcome: "draw" }, { outcome: "draw" }],
    });
    records.set("b1", accepted(1));
    records.set("w2", accepted(1000));
    expect(rules.score(wins, four, records, twoPairs)).toMatchObject({ outcome: "draw", values: { blue: 1, white: 1 } });
    expect(rules.score(total, four, records).outcome).toBe("white");
  });

  it("does not break tied totals with the number of wins or valid records", () => {
    const records = new Map<string, ExchangeRecord>([
      ["b1", accepted(15)], ["b2", accepted(15)], ["w3", accepted(30)],
    ]);
    expect(rules.score(sixConfig, sixPlayers, records)).toMatchObject({ outcome: "draw", values: { blue: 30, white: 30 } });
    expect(rules.score({ ...sixConfig, mode: "wins" }, sixPlayers, records, sixDraw).outcome).toBe("blue");
  });

  it("projects only public fields and counts records solely by the frozen member IDs", () => {
    const entries = four.map(p => ({ ...p, tab: "private" }));
    const pairs = twoPairs.map(pair => ({ ...pair, ticket: "private" }));
    const records = new Map<string, ExchangeRecord>([["visitor", accepted(9000)]]);
    const acceptedRecord = { ...accepted(10), tab: "private" };
    records.set("b2", acceptedRecord);
    const result = rules.score(wins, entries, records, pairs);
    expect(JSON.stringify(result)).not.toMatch(/private|memberId|b1|b2|w1|w2|visitor/);
    expect(result.pairs?.map(p => p.outcome)).toEqual(["void", "blue"]);
    expect(rules.score(total, entries, records).values).toEqual({ blue: 10, white: 0 });
  });

  it("rejects malformed accepted points", () => {
    const max = computeScoreMetrics(LIVE_MAX_KEYS, 0).score;
    expect(rules.score(total, four, new Map([["w2", accepted(max)]])).values.white).toBe(max);
    for (const score of [-1, 1.5, Infinity, NaN, max + 1]) {
      expect(() => rules.score(total, four, new Map([["b2", accepted(score)]]))).toThrow();
    }
    const invalid = { status: "unknown" } as unknown as ExchangeRecord;
    expect(() => rules.score(total, four, new Map([["b2", invalid]]))).toThrow();
  });
});

describe("exchange draw", () => {
  it("ignores seat order and names but distinguishes team changes, even after returning to an old roster", () => {
    const first = rules.rosterKey(sixPlayers);
    const swapped = sixPlayers.map((p, i) => i === 0 ? { ...p, team: "white" as const } :
      i === 3 ? { ...p, team: "blue" as const } : p);
    const restored = [...sixPlayers].reverse().map(p => ({ ...p, name: p.name + "さん" }));
    expect(rules.rosterKey(swapped)).not.toBe(first);
    expect(rules.rosterKey(restored)).toBe(first);
    expect(rules.draw(restored, [0, 1, 2])).toEqual(sixDraw);
    expect(rules.displayPairs(restored, sixDraw)[0]).toEqual({ blue: "青1さん", white: "白1さん" });
    const withIds = (a: string, b: string) => [{ ...four[0], memberId: a }, { ...four[1], memberId: b }, ...four.slice(2)];
    expect(rules.rosterKey(withIds("a,b", "c"))).not.toBe(rules.rosterKey(withIds("a", "b,c")));
  });

  it("uses the supplied permutation for the opponents and retains it when scoring", () => {
    const pairs = rules.draw([...sixPlayers].reverse(), [2, 0, 1]);
    expect(pairs).toEqual([{ blue: "b1", white: "w3" }, { blue: "b2", white: "w1" }, { blue: "b3", white: "w2" }]);
    const result = rules.score({ ...sixConfig, mode: "wins" }, sixPlayers, sixRecords, pairs);
    expect(result).toMatchObject({ outcome: "white", values: { blue: 0, white: 3 } });
    expect(result.pairs?.map(p => p.white)).toEqual(["白3", "白1", "白2"]);
  });

  it("rejects an incomplete or invalid permutation, or a stale draw that no longer matches the roster", () => {
    for (const order of [[], [1], [1, 0, 2], [1, 1], [-1, 0], [0, 2], [0, 0.5], [0, NaN]]) {
      expect(() => rules.draw(four, order)).toThrow();
    }
    expect(() => rules.score(wins, four, sixRecords)).toThrow();
    for (const pairs of [
      [], [twoPairs[0]], [twoPairs[0], twoPairs[0]],
      [twoPairs[0], { blue: "b2", white: "w1" }], [twoPairs[0], { blue: "w2", white: "b2" }],
      [twoPairs[0], { blue: "b2", white: "w3" }],
    ]) {
      expect(() => rules.displayPairs(four, pairs)).toThrow();
      expect(() => rules.score(wins, four, sixRecords, pairs)).toThrow();
    }
  });
});
