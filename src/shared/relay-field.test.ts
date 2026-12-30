import { describe, expect, it } from "vitest";
import { exchangeTeams, mapTeams, type ExchangeTeam } from "./exchange";
import { exchangeRules } from "./exchange-rules";
import type { RelayLegResult } from "./relay";
import {
  newRelayProgress, relayBoard, relayLegResult, relayOrder, relayProgress, relaySchedule,
  type RelayFrame, type RelayProgress,
} from "./relay-rules";

type Leg = { progress: RelayProgress; result?: RelayLegResult };
const race = (count = 4, size = 2): Leg[] => relaySchedule(-10_000, size).map(t => ({ progress: newRelayProgress(t, count) }));
const pair = (frame: RelayFrame, a: ExchangeTeam, b: ExchangeTeam) => frame.focus?.[a]?.pairs.find(p => p.opponent === b);

function sample(leg: Leg, team: ExchangeTeam, second: number, at: number, correctKeys = second, missKeys = 0) {
  leg.progress = relayProgress(leg.progress, at, { team, second, correctKeys, missKeys });
}

function group(leg: Leg, second: number, at: number, counts: (number | undefined)[] = []) {
  for (const [i, team] of leg.progress.teams.entries()) {
    if (!counts.length || counts[i] !== undefined) sample(leg, team, second, at, counts[i]);
  }
}

function publish(leg: Leg, revealedAt: number, points: (number | undefined)[]) {
  const { teams } = leg.progress;
  leg.result = relayLegResult(leg.progress, revealedAt, mapTeams(teams, team => {
    const score = points[teams.indexOf(team)];
    return score === undefined ? { status: "missing" } : { status: "accepted", score };
  }));
}

describe("multi-team entry", () => {
  it("accepts exactly the 18 multi-team fields and fixes every runner by slot", () => {
    const accepted = [];
    for (let teamCount = 3; teamCount <= 11; ++teamCount) for (let teamSize = 1; teamSize <= 10; ++teamSize) {
      const config = { mode: "relay", teamSize, teamCount, signupMinutes: 15 } as const;
      const valid = teamSize >= 2 && teamSize * teamCount <= 20;
      expect(exchangeRules.validConfig(config)).toBe(valid);
      for (const mode of ["total", "wins"] as const) expect(exchangeRules.validConfig({ ...config, mode })).toBe(false);
      if (!valid) continue;
      accepted.push([teamCount, teamSize]);
      const teams = exchangeTeams(teamCount);
      const entries = teams.flatMap(team => Array.from({ length: teamSize }, (_, i) => ({
        name: "同名", memberId: team + i, team, leg: i + 1,
      }))).reverse();
      const order = relayOrder(entries, teamSize, teamCount)!;
      expect(order).toHaveLength(teamSize);
      for (const [i, slot] of order.entries()) {
        expect(Object.keys(slot)).toEqual(teams);
        for (const team of teams) expect(slot[team].memberId).toBe(team + i);
      }
      for (const invalid of [{ leg: 1 }, { team: "white" as const }, { memberId: entries[1].memberId }]) {
        expect(relayOrder([{ ...entries[0], ...invalid }, ...entries.slice(1)], teamSize, teamCount)).toBeUndefined();
      }
    }
    expect(accepted).toHaveLength(18);
    for (const teamCount of [-1, 0, 1, 3.5, NaN, Infinity]) {
      expect(exchangeRules.validConfig({ mode: "relay", teamSize: 2, teamCount, signupMinutes: 1 })).toBe(false);
    }
  });
});

describe("public rows and spectator-specific gaps", () => {
  it("waits for a common second and sends no update for unrelated individual packets", () => {
    const legs = race(), first = legs[0];
    const initial = relayBoard(legs, 0);
    sample(first, "blue", 1, 1000);
    sample(first, "white", 1, 1010);
    sample(first, "red", 2, 2020);
    sample(first, "green", 1, 2030);
    const pending = relayBoard(legs, 2999, initial);
    expect(pending.board).toBe(initial.board);
    expect(pending.focus).toBe(initial.focus);
    expect(pending.board.multi?.ranks).toBeUndefined();
    expect(pending.focus?.white).toEqual({ output: "screen", team: "white", pairs: [] });
    sample(first, "red", 1, 2999);
    const live = relayBoard(legs, 2999, pending);
    expect(live.board.multi?.seconds).toEqual({ white: 1, blue: 1, red: 1, green: 1 });
    expect(pair(live, "blue", "red")).toEqual({ opponent: "red", second: 1, base: 10, other: 10, leader: "draw", gap: 0 });
    expect(live.board.focus).toBeUndefined();
    expect(JSON.stringify(live)).not.toMatch(/samples|correctKeys|missKeys/);
  });

  it("shows the nearest higher score, including a tied target, without reordering the rows", () => {
    const legs = race(), first = legs[0];
    group(first, 32, 32_100, [325, 318, 317, 298]);
    const frame = relayBoard(legs, 32_100);
    expect(frame.board.multi?.ranks).toEqual({
      white: { rank: 1, gap: 0 }, blue: { rank: 2, gap: 70 }, red: { rank: 3, gap: 80 }, green: { rank: 4, gap: 270 },
    });
    expect(frame.focus?.red?.target).toEqual({ kind: "catch", rank: 2, teams: ["blue"], gap: 10 });
    expect(frame.focus?.white?.target).toEqual({ kind: "ahead", rank: 2, teams: ["blue"], gap: 70 });
    group(first, 33, 33_100, [325, 318, 318, 298]);
    const tied = relayBoard(legs, 33_100, frame);
    expect(tied.focus?.green?.target).toEqual({ kind: "catch", rank: 2, teams: ["blue", "red"], gap: 200 });
    expect(tied.focus?.red?.target).toEqual({ kind: "catch", rank: 1, teams: ["white"], gap: 70 });
    expect(tied.board.multi?.ranks?.green?.rank).toBe(4);
    expect(tied.cues[0]).toBe(frame.cues[0]);
    expect(Object.keys(tied.board.values)).toEqual(["white", "blue", "red", "green"]);
  });

  it("recomputes ranks and replaces a common lead cue after a miss, never announcing a private gap", () => {
    const legs = race(), first = legs[0];
    group(first, 2, 2000, [20, 19, 19, 18]);
    const lead = relayBoard(legs, 2000);
    expect(lead.cues[0].leaders).toEqual(["white"]);
    group(first, 3, 3000, [undefined, 19, 19, 18]);
    sample(first, "white", 3, 3000, 20, 1);
    const reversal = relayBoard(legs, 3000, lead);
    expect(reversal.board.values.white).toBe(181);
    expect(reversal.board.multi?.ranks).toEqual({
      white: { rank: 3, gap: 9 }, blue: { rank: 1, gap: 0 }, red: { rank: 1, gap: 0 }, green: { rank: 4, gap: 10 },
    });
    expect(reversal.focus?.blue?.target).toEqual({ kind: "tied", rank: 1, teams: ["blue", "red"], gap: 0 });
    expect(reversal.cues).toEqual([{ kind: "lead", at: 3000, expiresAt: 6000, leg: 1, second: 3, leaders: ["blue", "red"] }]);
    expect(relayBoard(legs, 6000, reversal).cues[0].kind).toBe("pause");
  });
});

describe("independent clocks and bounded recovery", () => {
  it.each([false, true])("includes a same-millisecond arrival at the global and pair timeouts (timer first: %s)", timerFirst => {
    for (const whole of [false, true]) for (const delta of [-1, 0, 1]) {
      const legs = race(), first = legs[0];
      group(first, 30, 30_000, [30, 30, 30, whole ? 30 : undefined]);
      group(first, 31, 31_000, [31, 31, undefined, whole ? 31 : undefined]);
      group(first, 32, 32_000, [32, 32, undefined, whole ? 32 : undefined]);
      const at = 33_000 + delta;
      if (timerFirst) first.progress = relayProgress(first.progress, at);
      const before = first.progress.seconds.blue;
      sample(first, "red", 31, at);
      const latest = relayBoard(legs, at);
      expect(latest.board.phase).toBe(whole && delta <= 0 ? "live" : "stale");
      expect(pair(latest, "blue", "red")?.second).toBe(delta <= 0 ? 31 : undefined);
      expect(latest.board.multi!.seconds.blue).toBeGreaterThanOrEqual(before);
      if (delta === 1) {
        sample(first, "red", 32, at);
        expect(pair(relayBoard(legs, at), "blue", "red")?.second).toBe(32);
      }
    }
  });

  it.each([37_200, 37_999, 38_000, undefined])("waits at 36 s, then restores or releases the rows at %s", arrival => {
    const legs = race(), first = legs[0];
    group(first, 30, 30_000);
    const live = relayBoard(legs, 30_000);
    for (let s = 31; s <= 36; s++) group(first, s, s * 1000 + 100, [s, 280 + s, 278 + s]);
    const stale = relayBoard(legs, 36_100, live);
    expect(stale.board).toMatchObject({ phase: "stale", staleSince: 33_000, multi: { seconds: { blue: 36, green: 30 } } });
    expect(stale.board.multi?.ranks).toBeUndefined();
    expect(stale.board.multi?.leaders).toBeUndefined();
    expect(stale.focus?.blue?.target).toBeUndefined();
    expect(pair(stale, "blue", "green")).toBeUndefined();
    sample(first, "green", 35, 36_200);
    const holding = relayBoard(legs, 36_200, stale);
    expect(holding.nextAt).toBe(38_000);
    group(first, 37, 37_100, [37, 320, 318]);
    const held = relayBoard(legs, 37_100, holding);
    expect(held.board).toBe(holding.board);
    expect(held.focus).toBe(holding.focus);
    expect(held.board.multi?.seconds).toEqual({ white: 36, blue: 36, red: 36, green: 35 });
    expect(pair(held, "blue", "red")?.second).toBe(36);
    if (arrival !== undefined) sample(first, "green", 36, arrival);
    const after = relayBoard(legs, arrival ?? held.nextAt, held);
    if (arrival && arrival < 38_000) {
      expect(after.board).toMatchObject({ phase: "live", second: 36, multi: { leaders: ["blue"] } });
      expect(after.cues[0]).toMatchObject({ kind: "resume", second: 36, leaders: ["blue"] });
      expect(pair(after, "blue", "green")?.second).toBe(36);
    } else {
      expect(after.board.phase).toBe("stale");
      expect(after.board.multi?.seconds.blue).toBe(37);
      expect(after.focus?.blue?.output).toBe("screen");
      expect(pair(after, "blue", "red")).toEqual({ opponent: "red", base: 3200, other: 3180, gap: 20, second: 37, leader: "blue" });
      expect(pair(after, "red", "blue")).toMatchObject({ gap: 20, base: 3180, other: 3200, second: 37, leader: "blue" });
      expect(JSON.stringify(after.cues)).not.toMatch(/leader|gap/);
    }
  });

  it("keeps waiting for the same second when another runner at that second withdraws", () => {
    const legs = race(), first = legs[0];
    group(first, 30, 30_000);
    group(first, 35, 35_100, [35, 35, 35]);
    group(first, 36, 36_100, [36, 36, 36]);
    sample(first, "green", 35, 36_200);
    group(first, 37, 37_100, [37, 37, 37]);
    first.progress = relayProgress(first.progress, 37_500, { team: "red", status: "withdrawn" });
    const held = relayBoard(legs, 37_500);
    expect(held.board.multi?.seconds).toEqual({ white: 36, blue: 36, red: 0, green: 35 });
    expect(held.nextAt).toBe(38_000);
    sample(first, "green", 36, 37_600);
    expect(relayBoard(legs, 37_600, held).board).toMatchObject({ phase: "live", second: 36, values: { red: 0 } });
  });

  it.each([36_500, 37_500])("drops the hold when the only runner ahead withdraws at %i", at => {
    const legs = race(), first = legs[0];
    group(first, 30, 30_000);
    group(first, 35, 35_100, [35, 35, 35]);
    sample(first, "white", 36, 36_100);
    sample(first, "green", 35, 36_200);
    if (at > 37_000) group(first, 37, 37_100, [37, 37, 37]);
    expect(first.progress.hold).toBe(36);
    first.progress = relayProgress(first.progress, at, { team: "white", status: "withdrawn" });
    expect(first.progress.hold).toBeUndefined();
    const { board } = relayBoard(legs, at);
    if (at < 37_000) expect(board).toMatchObject({ phase: "live", second: 35 });
    else expect(board).toMatchObject({ phase: "stale", multi: { seconds: { blue: 37, red: 37 } } });
  });

  it("uses the pair's last shared instant, and pushes fills and expiries even when no public row changes", () => {
    const legs = race(), first = legs[0];
    group(first, 30, 30_000);
    sample(first, "blue", 35, 35_100, 318);
    sample(first, "red", 36, 36_100, 319);
    const rows = relayBoard(legs, 36_100);
    expect(pair(rows, "blue", "red")).toBeUndefined();
    sample(first, "red", 35, 36_200, 317);
    const comparison = relayBoard(legs, 36_200, rows);
    expect(comparison.board).toBe(rows.board);
    expect(comparison.focus).not.toBe(rows.focus);
    expect(pair(comparison, "blue", "red")).toEqual({ opponent: "red", second: 35, base: 3180, other: 3170, leader: "blue", gap: 10 });
    expect(comparison.board.values.red).toBe(3190);
    expect(comparison.nextAt).toBe(38_000);
    const expired = relayBoard(legs, comparison.nextAt, comparison);
    expect(expired.board).toBe(comparison.board);
    expect(pair(expired, "blue", "red")).toBeUndefined();
    sample(first, "blue", 36, 38_001, 319);
    expect(pair(relayBoard(legs, 38_001), "blue", "red")).toBeUndefined();
    group(first, 37, 38_002, [undefined, 320, 320]);
    expect(pair(relayBoard(legs, 38_002), "blue", "red")).toMatchObject({ leader: "draw", gap: 0, second: 37 });
  });
});

describe("exclusions, collection and final rankings", () => {
  it("matches a fixed total against an active row and compares two fixed totals without a clock", () => {
    const legs = race(5), [first, second] = legs;
    publish(first, 62_000, [2800, 2900, 2600, 2700, 2600]);
    for (const team of ["white", "blue"] as const) {
      second.progress = relayProgress(second.progress, 60_000, { team, status: "absent" });
    }
    group(second, 30, 93_000, [undefined, undefined, 30, 30, 30]);
    sample(second, "red", 35, 98_100, 35);
    const split = relayBoard(legs, 98_100);
    expect(split.board.phase).toBe("stale");
    expect(pair(split, "blue", "red")).toEqual({ opponent: "red", base: 2900, other: 2950, leader: "red", gap: 50, second: 35 });
    expect(pair(split, "blue", "green")).toBeUndefined();
    second.progress = relayProgress(second.progress, 98_500, { team: "green", status: "withdrawn" });
    const oneMissing = relayBoard(legs, 98_500);
    expect(oneMissing.board.phase).toBe("stale");
    expect(oneMissing.board.values.green).toBe(2700);
    expect(pair(oneMissing, "blue", "green")).toMatchObject({ second: 0, gap: 200 });
    second.progress = relayProgress(second.progress, 98_600, { team: "orange", status: "failed" });
    const oneActive = relayBoard(legs, 98_600);
    expect(oneActive.board.phase).toBe("live");
    expect(oneActive.board.multi?.excluded).toEqual({ white: "absent", blue: "absent", green: "withdrawn", orange: "failed" });
    expect(pair(oneActive, "blue", "red")?.second).toBe(35);
    const expired = relayBoard(legs, 101_100);
    expect(pair(expired, "blue", "red")).toBeUndefined();
    expect(pair(expired, "blue", "green")?.second).toBe(0);
    second.progress = relayProgress(second.progress, 101_200, { team: "red", status: "withdrawn" });
    const none = relayBoard(legs, 101_200);
    expect(none.board).toMatchObject({ phase: "no-record", values: first.result!.values });
    expect(none.focus?.white?.pairs).toEqual([]);
    expect(none.board.multi?.leaders).toBeUndefined();
  });

  it("reconsiders a hold immediately on withdrawal and freezes the displayed values on collection", () => {
    const legs = race(), first = legs[0];
    group(first, 53, 53_100);
    group(first, 57, 57_100, [57, 57, 57]);
    group(first, 58, 58_100, [58, 58, 58]);
    sample(first, "green", 57, 58_200);
    group(first, 59, 59_100, [59, 59, 59]);
    const snapshot = relayBoard(legs, 59_100);
    expect(snapshot.board.multi?.seconds).toEqual({ white: 58, blue: 58, red: 58, green: 57 });
    const collected = relayBoard(legs, 60_000, snapshot);
    expect(collected.board.phase).toBe("collecting");
    expect(collected.board.multi?.seconds).toEqual(snapshot.board.multi?.seconds);
    expect(collected.board.values).toEqual(snapshot.board.values);
    expect(collected.focus?.blue?.pairs).toEqual([]);
    expect(collected.board.multi?.ranks).toBeUndefined();
    // Branch from the same pre-collection snapshot, now with a withdrawal.
    first.progress = relayProgress(first.progress, 59_200, { team: "green", status: "withdrawn" });
    const resumed = relayBoard(legs, 59_200, snapshot);
    expect(resumed.board).toMatchObject({ phase: "live", second: 59, values: { blue: 590, green: 0 } });
    expect(resumed.board.multi?.seconds.green).toBe(0);
    expect(pair(resumed, "green", "blue")?.second).toBe(59);
  });

  it("does not reintroduce a lead when all of the incoming players are absent", () => {
    const legs = race(3, 3), [first, second] = legs;
    for (const team of second.progress.teams) {
      second.progress = relayProgress(second.progress, 60_000, { team, status: "absent" });
    }
    publish(first, 62_000, [200, 100, 50]);
    publish(second, 125_000, [500, 500, 500]);
    expect(second.result?.values).toEqual({ white: 0, blue: 0, red: 0 });
    for (const at of [62_000, 63_000, 122_999, 123_000, 124_999]) {
      const frame = relayBoard(legs, at);
      expect(frame.board.phase).toBe(at < 123_000 ? "no-record" : "collecting");
      expect(frame.board.multi?.ranks).toBeUndefined();
      expect(frame.focus?.white?.pairs).toEqual([]);
      expect(frame.focus?.white?.target).toBeUndefined();
    }
    const next = relayBoard(legs, 125_000);
    expect(next.board).toMatchObject({ phase: "confirmed", leg: 2, multi: { leaders: ["white"] } });
    expect(pair(next, "white", "blue")?.second).toBe(0);
    expect(next.focus?.white?.target).toMatchObject({ kind: "ahead", rank: 2, gap: 100 });
  });

  it("replaces the prior provisional 200 by 181 and adds 10 exactly once even after the next start", () => {
    const legs = race(3), [first, second] = legs;
    group(first, 59, 59_100, [10, 20, 15]);
    publish(first, 65_000, [100, 181, 150]);
    group(second, 1, 64_100, [1, 1, 2]);
    const pending = relayBoard(legs, 64_999);
    expect(pending.board).toMatchObject({ phase: "collecting", leg: 1, values: { blue: 200 } });
    const frame = relayBoard(legs, 65_000, pending);
    expect(frame.board).toMatchObject({ phase: "live", leg: 2, values: { blue: 191 }, multi: { leaders: ["blue"] } });
    expect(pair(frame, "blue", "red")).toMatchObject({ base: 191, other: 170, second: 1, gap: 21 });
    expect(relayBoard(legs, 65_001, frame).board).toBe(frame.board);
    expect(relayBoard(legs, 66_999).board.values.blue).toBe(191);
    expect(relayBoard(legs, 123_000).board.phase).toBe("finalizing");
  });

  it("distinguishes a final tie, a valid zero, no record and a void match", () => {
    const legs = race(), [first, second] = legs;
    publish(first, 62_000, [100, 100, undefined, undefined]);
    const mid = relayBoard(legs, 62_000);
    expect(mid.board.multi?.ranks?.green).toEqual({ rank: 3, gap: 100 });
    publish(second, 128_000, [undefined, undefined, 0, undefined]);
    const joint = relayBoard(legs, 128_000);
    expect(joint.board.multi?.leaders).toEqual(["white", "blue"]);
    expect(joint.board.multi?.ranks).toEqual({ white: { rank: 1, gap: 0 }, blue: { rank: 1, gap: 0 }, red: { rank: 3, gap: 100 } });
    expect(joint.board.noRecord).toEqual(["green"]);
    expect(joint.focus?.white?.target).toBeUndefined();
    expect(joint.focus?.green?.pairs).toEqual([]);
    expect(pair(joint, "blue", "green")).toBeUndefined();
    expect(pair(joint, "blue", "red")?.gap).toBe(100);
    expect(joint.cues[0]).toMatchObject({ kind: "result", leaders: ["white", "blue"] });
    publish(first, 65_000, []);
    const only = relayBoard(legs, 128_000);
    expect(only.board.multi?.leaders).toEqual(["red"]);
    expect(only.board.multi?.ranks).toEqual({ red: { rank: 1, gap: 0 } });
    expect(only.focus?.red?.pairs).toEqual([]);
    publish(second, 128_000, []);
    const empty = relayBoard(legs, 128_000);
    expect(empty.board.multi).toMatchObject({ leaders: [], ranks: {} });
    expect(empty.board.noRecord).toEqual(["white", "blue", "red", "green"]);
    expect(empty.cues[0]).toMatchObject({ kind: "result", leaders: [] });
  });
});
