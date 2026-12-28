import { describe, expect, it } from "vitest";
import type { ExchangeRecord } from "./exchange";
import { exchangeRules } from "./exchange-rules";
import { sixConfig, sixPlayers, sixRecords } from "./exchange.test-helper";
import { LIVE_MAX_KEYS } from "./room-live";
import { SERIES_REST } from "./series";
import { scoreSeries, seriesDeadline } from "./series-rules";

const config = { ...sixConfig, mode: "series" } as const;
const accepted = (score: number): ExchangeRecord => ({ status: "accepted", score });
const game = (...scores: number[]) => new Map(scores.map((n, i) => [sixPlayers[i].memberId, accepted(n)]));
const second = game(1000, 800, 600, 750, 700, 1050);
const last = game(1000, 900, 1100, 750, 700, 950);

describe("three-game team registration and timing", () => {
  it("accepts two equal teams of 2–10 and the usual signup limits", () => {
    for (const teamSize of [2, 3, 4, 5, 6, 7, 8, 9, 10]) {
      const entries = Array.from({ length: teamSize * 2 }, (_, i) => ({
        memberId: String(i), name: "同名", team: i % 2 ? "blue" as const : "white" as const,
      }));
      for (const signupMinutes of [1, 60]) {
        expect(exchangeRules.complete({ ...config, teamCount: 2, teamSize, signupMinutes }, entries)).toBe(true);
      }
      const max = LIVE_MAX_KEYS * 10;
      const all = new Map(entries.map(p => [p.memberId, accepted(max)]));
      const final = scoreSeries(entries, [all, all, all]);
      expect(final.outcome).toBe("draw");
      expect(final.values).toEqual({ blue: 3 * max * teamSize, white: 3 * max * teamSize });
      expect(final.awards?.mvps).toHaveLength(entries.length);
    }
    for (const bad of [{ teamCount: 3 }, { teamSize: 1 }, { teamSize: 11 }, { signupMinutes: 0 }, { signupMinutes: 61 }]) {
      expect(exchangeRules.validConfig({ ...config, ...bad })).toBe(false);
    }
  });

  it("reserves up to 69 seconds of play and collection plus 5 minutes per remaining break", () => {
    const start = 9781;
    expect(SERIES_REST).toBe(300_000);
    expect(seriesDeadline(start, 1)).toBe(start + 2_862_000);
    expect(seriesDeadline(start, 2)).toBe(start + 3_231_000);
    expect(seriesDeadline(start, 3)).toBe(start + 3_600_000);
    for (const game of [0, 1.5, 4, NaN]) expect(() => seriesDeadline(start, game)).toThrow();
  });

  it("rejects duplicate, unbalanced or invalid data even on the last game", () => {
    expect(() => scoreSeries([sixPlayers[1], ...sixPlayers.slice(1)], [])).toThrow();
    expect(() => scoreSeries(sixPlayers.slice(1), [sixRecords])).toThrow();
    expect(() => scoreSeries(sixPlayers, [sixRecords, second, last, last])).toThrow();
    for (const n of [NaN, -1, 0.5, LIVE_MAX_KEYS * 10 + 1]) {
      expect(() => scoreSeries(sixPlayers, [sixRecords, second, game(n)])).toThrow();
    }
  });
});

describe("cumulative points and awards", () => {
  it("shows the required margin after each reveal, withholding the final result even after two wins", () => {
    expect(scoreSeries(sixPlayers, [])).toEqual({ rounds: [], values: { blue: 0, white: 0 }, noRecord: ["blue", "white"] });
    expect(exchangeRules.score(config, sixPlayers, sixRecords)).toEqual(exchangeRules.score(sixConfig, sixPlayers, sixRecords));
    expect(scoreSeries(sixPlayers, [sixRecords]).chase).toEqual({ team: "blue", needed: 401 });
    expect(scoreSeries(sixPlayers, [sixRecords, second])).toEqual({
      rounds: [
        { values: { blue: 2200, white: 2600 }, outcome: "white", noRecord: [] },
        { values: { blue: 2400, white: 2500 }, outcome: "white", noRecord: [] },
      ],
      values: { blue: 4600, white: 5100 }, noRecord: [], chase: { team: "blue", needed: 501 },
    });
  });

  it("awards the losing side's MVP and the winner's personal best without bonus points", () => {
    const result = scoreSeries(sixPlayers, [sixRecords, second, last]);
    expect(result.rounds[2]).toEqual({ values: { blue: 3000, white: 2400 }, outcome: "blue", noRecord: [] });
    expect(result.values).toEqual({ blue: 7600, white: 7500 });
    expect(result.outcome).toBe("blue");
    expect(result).not.toHaveProperty("chase");
    expect(result.awards).toEqual({
      mvps: [{ name: "白3", team: "white", scores: [1000, 1050, 950], total: 3000 }],
      comebacks: [{ name: "青3", team: "blue", scores: [500, 600, 1100], total: 2200, improvement: 500 }],
    });
    const tie = scoreSeries(sixPlayers, [sixRecords, second, new Map(last).set("b1", accepted(1100))]);
    expect(tie.awards?.mvps.map(p => p.name)).toEqual(["青1", "白3"]);
    expect(tie.awards?.comebacks).toEqual(result.awards?.comebacks);
  });

  it("requires a strict lead change at the final game and a positive improvement over both games", () => {
    for (const [points, outcome] of [[900, "white"], [1000, "draw"]] as const) {
      const final = scoreSeries(sixPlayers, [sixRecords, second, new Map(last).set("b3", accepted(points))]);
      expect(final.outcome).toBe(outcome);
      expect(final.awards?.comebacks).toEqual([]);
    }
    const tied = game(1, 0, 0, 1, 0, 0);
    expect(scoreSeries(sixPlayers, [tied, tied]).chase).toBeUndefined();
    expect(scoreSeries(sixPlayers, [tied, tied, last]).awards?.comebacks).toEqual([]);
    const opening = game(6, 0, 0, 7, 0, 0);
    const held = scoreSeries(sixPlayers, [opening, tied, game(6, 0, 0, 0, 0, 0)]);
    expect(held.outcome).toBe("blue");
    expect(held.awards?.comebacks).toEqual([]);
  });

  it("allows a joint comeback on either side and one player to win both awards", () => {
    const opening = game(10, 0, 0, 5, 4, 0);
    expect(scoreSeries(sixPlayers, [opening]).chase).toEqual({ team: "white", needed: 2 });
    const closing = game(0, 0, 0, 15, 14, 1);
    const final = scoreSeries(sixPlayers, [opening, opening, closing]);
    expect(final.awards?.mvps.map(p => p.name)).toEqual(["白1"]);
    expect(final.awards?.comebacks.map(p => [p.name, p.improvement])).toEqual([["白1", 10], ["白2", 10]]);
  });

  it("replaces the first chase when the lead changes or disappears in game two", () => {
    const opening = game(2, 0, 0, 1, 0, 0);
    const closing = game(4, 0, 0, 0, 0, 0);
    const level = [opening, game(1, 0, 0, 2, 0, 0)];
    expect(scoreSeries(sixPlayers, level)).not.toHaveProperty("chase");
    expect(scoreSeries(sixPlayers, [...level, closing]).awards?.comebacks).toEqual([]);
    const behind = [opening, game(1, 0, 0, 3, 0, 0)];
    expect(scoreSeries(sixPlayers, behind).chase).toEqual({ team: "blue", needed: 2 });
    const final = scoreSeries(sixPlayers, [...behind, closing]);
    expect(final.awards?.comebacks).toMatchObject([{ name: "青1", improvement: 2 }]);
  });

  it("counts every accepted result toward team totals but only three valid games qualify for awards", () => {
    const opening = game(0, 0, 0, 1, 0, 0);
    const middle = new Map<string, ExchangeRecord>([["b2", { status: "empty" }], ["b3", { status: "withdrawn" }]]);
    const final = scoreSeries(sixPlayers, [opening, middle, last]);
    expect(final.rounds[1]).toEqual({ values: { blue: 0, white: 0 }, noRecord: ["blue", "white"], outcome: "void" });
    expect(final.values).toEqual({ blue: 3000, white: 2401 });
    expect(final.outcome).toBe("blue");
    expect(final.awards).toEqual({ mvps: [], comebacks: [] });
    const withZero = scoreSeries(sixPlayers, [opening, middle.set("b1", accepted(0)), last]);
    expect(withZero.awards?.mvps.map(p => p.name)).toEqual(["青1"]);
    expect(withZero.awards?.comebacks.map(p => p.name)).toEqual(["青1"]);
  });

  it("can award MVP to a lower total when the top scorer misses the last game", () => {
    const games = [game(1500, 900), game(1500, 900), new Map([["b2", accepted(900)]])];
    const result = scoreSeries(sixPlayers, games);
    expect(result.values.blue).toBe(5700);
    expect(result.awards?.mvps).toEqual([{ team: "blue", name: "青2", scores: [900, 900, 900], total: 2700 }]);
  });

  it("distinguishes a valid zero, a scoreless tie and no records across all three games", () => {
    const none = game();
    const zero = game(0);
    expect(scoreSeries(sixPlayers, [none, none, none])).toMatchObject({ outcome: "void", noRecord: ["blue", "white"] });
    const only = scoreSeries(sixPlayers, [zero, none, none]);
    expect(only).toMatchObject({ outcome: "blue", noRecord: ["white"] });
    const white = new Map([["w2", accepted(0)]]);
    expect(scoreSeries(sixPlayers, [zero, none, white])).toMatchObject({ outcome: "draw", noRecord: [] });
    expect(scoreSeries(sixPlayers, [zero, zero, zero]).awards?.mvps[0].total).toBe(0);
  });

  it("uses only frozen member IDs and keeps names and individual scores out of team facts", () => {
    const entries = sixPlayers.map(p => ({ ...p, tab: "private" })).reverse();
    const closing = new Map(last).set("visitor", accepted(9000));
    const { awards, ...teamFacts } = scoreSeries(entries, [sixRecords, second, closing]);
    expect(JSON.stringify(teamFacts)).not.toMatch(/青|白|name|score|player/);
    expect(JSON.stringify(awards)).not.toMatch(/private|memberId|b3|w3|visitor/);
    expect(awards?.mvps[0].name).toBe("白3");
    expect(awards?.comebacks[0].name).toBe("青3");
  });
});
