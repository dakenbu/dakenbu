import { describe, expect, it } from "vitest";
import type { ExchangeRecord, ExchangeTeam } from "./exchange";
import { sixPlayers } from "./exchange.test-helper";
import type { RelayLegResult } from "./relay";
import {
  newRelayProgress, relayBoard, relayClose, relayDeadline, relayLegResult, relayOrder, relayProgress, relaySchedule,
  type RelayProgress,
} from "./relay-rules";

type Leg = { progress: RelayProgress; result?: RelayLegResult };
const race = (size = 2): Leg[] => relaySchedule(-10_000, size).map(t => ({ progress: newRelayProgress(t) }));
const accepted = (score: number): ExchangeRecord => ({ status: "accepted", score });
const missing = { status: "missing" } as const;

function update(leg: Leg, team: ExchangeTeam, second: number, correctKeys: number, missKeys = 0,
  now = leg.progress.timing.startsAt + second * 1000) {
  leg.progress = relayProgress(leg.progress, now, { team, second, correctKeys, missKeys });
}

function both(leg: Leg, second: number, blue: number, white: number, now?: number) {
  update(leg, "blue", second, blue, 0, now);
  update(leg, "white", second, white, 0, now);
}

function publish(leg: Leg, revealedAt: number, blue: number | ExchangeRecord, white: number | ExchangeRecord) {
  leg.result = relayLegResult(leg.progress, revealedAt, {
    blue: typeof blue === "number" ? accepted(blue) : blue, white: typeof white === "number" ? accepted(white) : white,
  });
}

describe("relay lineup and clocks", () => {
  it("uses the chosen slots, not nickname, team join order or array order", () => {
    const entries = sixPlayers.map((p, i) => ({ ...p, name: "同名", leg: i % 3 + 1 })).reverse();
    expect(relayOrder(entries, 3)?.map(({ blue, white }) => [blue.memberId, white.memberId]))
      .toEqual([["b1", "w1"], ["b2", "w2"], ["b3", "w3"]]);
    expect(relayOrder(entries, 2)).toBeUndefined();
    for (const leg of [0, 1, 1.5, 4, undefined]) {
      expect(relayOrder([{ ...entries[0], leg }, ...entries.slice(1)], 3)).toBeUndefined();
    }
    expect(relayOrder([{ ...entries[0], memberId: "b1" }, ...entries.slice(1)], 3)).toBeUndefined();
  });

  it("never serialises the next start behind the previous submission deadline", () => {
    expect(relaySchedule(-10_000, 3)).toEqual([
      { leg: 1, countdownAt: -10_000, startsAt: 0, endsAt: 60_000, deadline: 64_000 },
      { leg: 2, countdownAt: 60_000, startsAt: 63_000, endsAt: 123_000, deadline: 127_000 },
      { leg: 3, countdownAt: 123_000, startsAt: 126_000, endsAt: 186_000, deadline: 190_000 },
    ]);
    expect(relaySchedule(-10_000, 4).at(-1)!.endsAt).toBe(249_000);
    expect(relayDeadline(0, 2)).toBe(3_527_000);
    expect(relayDeadline(0, 3)).toBe(3_464_000);
    for (let size = 2; size <= 10; ++size) {
      const createdAt = 7981, acceptedAt = relayDeadline(createdAt, size);
      const anchor = relaySchedule(acceptedAt, size).at(-1)!;
      expect(anchor.startsAt).toBe(createdAt + 3_600_000);
      expect(relaySchedule(acceptedAt + 1, size).at(-1)!.startsAt).toBe(createdAt + 3_600_001);
      expect(relayClose(createdAt, anchor.startsAt)).toBe(createdAt + 3_720_000);
      expect(relayClose(createdAt, relaySchedule(createdAt, size).at(-1)!.startsAt)).toBe(createdAt + 3_600_000);
    }
  });
});

describe("team progress", () => {
  it("locks attendance at the countdown, without letting an absence become a withdrawal or vice versa", () => {
    const before = race()[1].progress;
    const absence = { team: "blue", status: "absent" } as const;
    const withdrawal = { team: "blue", status: "withdrawn" } as const;
    expect(relayProgress(before, 59_999, absence)).toBe(before);
    expect(relayProgress(before, 60_001, absence)).toBe(before);
    const absent = relayProgress(before, 60_000, absence);
    expect(relayProgress(absent, 60_001, withdrawal)).toBe(absent);
    const withdrawn = relayProgress(before, 60_000, withdrawal);
    expect(relayProgress(withdrawn, 60_000, absence)).toBe(withdrawn);
    expect(absent.excluded).toEqual({ blue: "absent" });
    expect(withdrawn.excluded).toEqual({ blue: "withdrawn" });
  });

  it("reports paired seconds only, retaining late packets without revising a second", () => {
    const legs = race(), first = legs[0];
    const start = relayBoard(legs, 0);
    expect(start).toMatchObject({ board: { phase: "waiting", second: 0 }, nextAt: 3000 });
    expect(start.board.gap).toBeUndefined();
    update(first, "white", 1, 1);
    update(first, "blue", 2, 5);
    expect(relayBoard(legs, 2000, start).board).toBe(start.board);
    update(first, "blue", 1, 4, 0, 2050);
    const latest = relayBoard(legs, 2050, start);
    expect(latest.board).toEqual({
      phase: "live", leg: 1, second: 1, values: { blue: 40, white: 10 }, gap: 30, leader: "blue",
    });
    expect(latest.nextAt).toBe(4000);
    update(first, "blue", 1, 2, 0, 2051);
    expect(relayBoard(legs, 2051, latest).board).toBe(latest.board);
    update(first, "white", 2, 1, 0, 2060);
    expect(relayBoard(legs, 2060).board).toMatchObject({ second: 2, gap: 40 });
  });

  it("rejects malformed, early, post-leg and non-monotone counters", () => {
    const first = race()[0];
    update(first, "white", 1, 2, 4);
    const valid = first.progress;
    for (const [second, correct, miss, at] of [[0, 0, 0, 1000], [1.5, 2, 5, 2000], [2, 2, 5, 1999],
      [2, -1, 5], [2, 1081, 4], [2, 3, 3001], [2, 2, -1], [2, 2, NaN], [2, 3.5, 5], [2, 1, 6], [2, 3, 3]]) {
      update(first, "white", second, correct, miss, at);
      expect(first.progress).toBe(valid);
    }
    update(first, "white", 3, 10, 6);
    const before = first.progress;
    update(first, "white", 2, 11, 6, 3050);
    update(first, "white", 2, 10, 7, 3050);
    update(first, "white", 59, 1080, 3000, 60_000);
    expect(first.progress).toBe(before);
  });

  it("allows a provisional zero and changes the leader immediately after a miss", () => {
    const legs = race(), first = legs[0];
    both(first, 1, 0, 0);
    expect(relayBoard(legs, 1000).board).toMatchObject({ phase: "live", leader: "draw", gap: 0 });
    both(first, 2, 20, 19);
    const blue = relayBoard(legs, 2000);
    expect(blue.board).toMatchObject({ values: { blue: 200, white: 190 }, gap: 10, leader: "blue" });
    update(first, "blue", 3, 20, 1);
    update(first, "white", 3, 19);
    const white = relayBoard(legs, 3000, blue);
    expect(white.board).toMatchObject({ values: { blue: 181, white: 190 }, gap: 9, leader: "white" });
    expect(white.cues).toEqual([{ kind: "lead", at: 3000, leg: 1, expiresAt: 6000, second: 3, leader: "white", gap: 9 }]);
    publish(first, 62_000, 200, 190);
    expect(first.result?.recalculated).toEqual(["blue"]);
  });

  it("hides the gap at 3 s, keeps updating stale values and resumes strictly below 2 s", () => {
    const legs = race(), first = legs[0];
    const waiting = relayBoard(legs, 2999);
    expect(waiting.board.phase).toBe("waiting");
    expect(relayBoard(legs, 3000, waiting).board.phase).toBe("stale");
    both(first, 30, 10, 5);
    const live = relayBoard(legs, 32_999);
    expect(live.board.gap).toBe(50);
    const paused = relayBoard(legs, 33_000, live);
    expect(paused).toMatchObject({ board: { phase: "stale", second: 30 }, cues: [{ kind: "pause" }] });
    both(first, 31, 11, 5, 35_000);
    expect(relayBoard(legs, 35_000).board).toEqual({
      phase: "stale", staleSince: 33_000, leg: 1, second: 31, values: { blue: 110, white: 50 },
    });
    both(first, 33, 13, 6, 35_000);
    expect(relayBoard(legs, 35_000).board).toEqual({
      phase: "stale", staleSince: 33_000, leg: 1, second: 33, values: { blue: 130, white: 60 },
    });
    both(first, 34, 13, 10, 35_001);
    expect(relayBoard(legs, 35_001, paused)).toMatchObject({
      board: { phase: "live", second: 34, gap: 30 }, cues: [{ kind: "resume", leader: "blue", gap: 30 }], nextAt: 37_000,
    });
  });

  it.each([true, false])("evaluates all samples at the 3s boundary before stalling (timer first: %s)", timerFirst => {
    for (const delta of [-1, 0, 1]) {
      const legs = race(), first = legs[0];
      both(first, 30, 11, 9);
      const at = 33_000 + delta;
      if (timerFirst) first.progress = relayProgress(first.progress, at);
      both(first, 31, 11, 10, at);
      expect(relayBoard(legs, at).board.phase).toBe(delta <= 0 ? "live" : "stale");
    }
  });

  it.each(["withdrawn", "failed"] as const)("keeps both samples until %s is confirmed, then follows only the active batter", status => {
    const legs = race(), first = legs[0];
    both(first, 27, 20, 19);
    update(first, "white", 31, 25);
    expect(relayBoard(legs, 31_000).board).toMatchObject({ phase: "stale", second: 27, values: { blue: 200, white: 190 } });
    first.progress = relayProgress(first.progress, 31_000, { team: "blue", status });
    expect(relayBoard(legs, 31_000).board).toEqual({
      phase: "live", leg: 1, second: 31, values: { blue: 0, white: 250 }, noRecord: ["blue"], leader: "white", gap: 250,
    });
    update(first, "blue", 59, 50);
    update(first, "white", 59, 40);
    first.progress = relayProgress(first.progress, 60_000, { team: "white", status: "withdrawn" });
    expect(relayBoard(legs, 60_000).board).toEqual({
      phase: "collecting", leg: 1, second: 59, values: { blue: 0, white: 400 }, noRecord: ["blue"],
    });
    publish(first, 62_000, 500, 400);
    expect(first.result).toMatchObject({ status: { blue: status, white: "accepted" }, values: { blue: 0, white: 400 } });
  });
});

describe("handoff, collection and final standings", () => {
  it("never relies on a provisional score when validating a final record", () => {
    const first = race()[0];
    update(first, "blue", 58, 100, 10);
    update(first, "white", 58, 100);
    expect(first.progress.values.blue).toBe(826);
    publish(first, 62_000, 1000, { status: "empty" });
    expect(first.result).toMatchObject({
      status: { blue: "accepted", white: "empty" }, values: { blue: 1000, white: 0 }, recalculated: ["blue"],
    });
    for (const invalid of [-1, 0.5, 10_801, NaN, Infinity]) {
      expect(() => publish(first, 62_000, invalid, 0)).toThrow("Invalid relay score");
    }
  });

  it("removes a withdrawal immediately, including the displaced lead and commentary", () => {
    const legs = race(), [first, second] = legs;
    publish(first, 62_000, 1000, 1000);
    both(second, 16, 20, 15);
    const lead = relayBoard(legs, 79_000);
    expect(lead.cues[0]).toMatchObject({ leader: "blue", gap: 50 });
    update(second, "white", 17, 15);
    second.progress = relayProgress(second.progress, 80_000, { team: "blue", status: "withdrawn" });
    const after = relayBoard(legs, 80_000, lead);
    expect(after.board).toMatchObject({ second: 17, values: { blue: 1000, white: 1150 }, noRecord: ["blue"] });
    expect(after.cues[0]).toMatchObject({ leader: "white", gap: 150, expiresAt: 83_000 });
    publish(second, 125_000, missing, 150);
    expect(relayBoard(legs, 123_000).board.gap).toBeUndefined();
    expect(relayBoard(legs, 125_000).board).toMatchObject({ phase: "final", outcome: "white", gap: 150 });
  });

  it("freezes the compared instant, then replaces 200 by 181 and adds the next 10 exactly once", () => {
    const legs = race(), [first, second] = legs;
    both(first, 58, 20, 10);
    update(first, "blue", 59, 21);
    const { endsAt } = first.progress.timing;
    const packet = { team: "white", second: 59, correctKeys: 15, missKeys: 0 } as const;
    expect(relayProgress(first.progress, endsAt - 1, packet)).toMatchObject({
      second: 59, values: { blue: 210, white: 150 },
    });
    const atEnd = relayBoard(legs, endsAt);
    expect(atEnd.board).toEqual({ phase: "collecting", leg: 1, second: 58, values: { blue: 200, white: 100 } });
    first.progress = relayProgress(first.progress, endsAt, packet);
    expect(first.progress.samples.white[59]).toBeUndefined();
    expect(first.progress.second).toBe(58);
    both(second, 1, 1, 2);
    publish(first, 65_000, 181, missing);
    expect(relayBoard(legs, 64_999, atEnd).board).toBe(atEnd.board);
    const next = relayBoard(legs, 65_000, atEnd);
    expect(next.board).toEqual({
      leg: 2, phase: "live", second: 1, values: { blue: 191, white: 20 }, gap: 171, leader: "blue",
    });
    expect(next.confirmed).toBe(1);
    expect(first.result?.recalculated).toEqual(["blue"]);
    expect(first.result?.status.white).toBe("missing");
    expect(relayBoard(legs, 65_001, next).board).toBe(next.board);
    expect(relayBoard(legs, 65_002).board).toEqual(next.board);
  });

  it("evaluates current lag even while a previous leg is awaiting validation", () => {
    const legs = race(), [first, second] = legs;
    both(second, 1, 1, 2);
    publish(first, 67_000, 0, 0);
    const prior = relayBoard(legs, 66_999);
    expect(prior.board.phase).toBe("collecting");
    expect(prior.nextAt).toBe(67_000);
    expect(relayBoard(legs, 67_000, prior).board).toEqual({
      phase: "stale", staleSince: 67_000, leg: 2, second: 1, values: { blue: 10, white: 20 },
    });
    both(second, 2, 2, 2, 67_000);
    expect(relayBoard(legs, 67_000).board.phase).toBe("live");
  });

  it("preserves an unseen pause if the next leg catches up to exactly two seconds behind", () => {
    const legs = race(), [first, second] = legs;
    both(second, 1, 1, 2);
    const hidden = relayBoard(legs, 66_999);
    expect(hidden.nextAt).toBe(67_000);
    second.progress = relayProgress(second.progress, hidden.nextAt);
    both(second, 4, 3, 3, 69_000);
    expect(relayBoard(legs, 69_000, hidden).board).toBe(hidden.board);
    publish(first, 69_000, 0, 0);
    const visible = relayBoard(legs, 69_000, hidden);
    expect(visible.board).toEqual({ phase: "stale", staleSince: 67_000, leg: 2, second: 4, values: { blue: 30, white: 30 } });
    both(second, 5, 4, 3, 69_001);
    expect(relayBoard(legs, 69_001, visible).board).toMatchObject({ phase: "live", second: 5, gap: 10 });
  });

  it("suppresses the gap through a double absence, including the prior announcement", () => {
    const legs = race(3), [first, second, third] = legs;
    for (const team of ["blue", "white"] as const) {
      second.progress = relayProgress(second.progress, 60_000, { team, status: "absent" });
    }
    publish(first, 62_000, 200, 180);
    publish(second, 125_000, missing, missing);
    expect(second.result!.status).toEqual({ blue: "absent", white: "absent" });
    expect(relayBoard(legs, 60_000).board.phase).toBe("collecting");
    for (const now of [62_000, 63_000, 122_999, 123_000, 124_999]) {
      expect(relayBoard(legs, now).board).toEqual({
        phase: now >= 123_000 ? "collecting" : "no-record",
        leg: 2, second: 0, values: { blue: 200, white: 180 }, noRecord: ["blue", "white"],
      });
    }
    expect(relayBoard(legs, 125_000).board).toEqual({
      phase: "confirmed", leg: 2, second: 0, values: { blue: 200, white: 180 }, leader: "blue", gap: 20,
    });
    expect(third.progress.timing.startsAt).toBe(126_000);
    expect(relayBoard(legs, 126_000).board).toEqual({
      phase: "waiting", leg: 3, second: 0, values: { blue: 200, white: 180 },
    });
  });

  it("never adds later legs across a gap in the confirmed sequence", () => {
    const legs = race(3), [first, second, third] = legs;
    both(first, 58, 1, 2);
    publish(second, 125_000, 800, 750);
    publish(third, 188_000, 500, 1000);
    const last = relayBoard(legs, 190_000);
    expect(last).toMatchObject({
      confirmed: 0, board: { phase: "finalizing", leg: 1, second: 58, values: { blue: 10, white: 20 } },
    });
    expect(last.board.outcome).toBeUndefined();
    expect(last.cues).toEqual([]);
    publish(first, 191_000, 900, 850);
    expect(relayBoard(legs, 191_000, last)).toMatchObject({
      confirmed: 3, board: { phase: "final", outcome: "white", values: { blue: 2200, white: 2600 } },
      cues: [{ kind: "result", outcome: "white", at: 191_000 }],
    });
  });

  it.each([true, false])("shows the tie, lead change and only then the validated result (anchor submitted: %s)", submitted => {
    const legs = race(3), [first, second, third] = legs;
    publish(first, 62_000, 900, 850);
    publish(second, 125_000, 800, 750);
    const handoff = relayBoard(legs, 125_000);
    expect(handoff.board).toMatchObject({ phase: "confirmed", leader: "blue", gap: 100 });
    both(third, 30, 28, 35);
    const close = relayBoard(legs, 156_000, handoff);
    expect(close.board).toMatchObject({ values: { blue: 1980, white: 1950 }, leader: "blue", gap: 30 });
    both(third, 32, 30, 40);
    const tie = relayBoard(legs, 158_000, close);
    expect(tie.board).toMatchObject({ values: { blue: 2000, white: 2000 }, leader: "draw", gap: 0 });
    both(third, 33, 30, 41);
    const ahead = relayBoard(legs, 159_000, tie);
    expect(ahead.board).toMatchObject({ values: { blue: 2000, white: 2010 }, leader: "white", gap: 10 });
    expect(ahead.cues).toEqual([{
      kind: "lead", leg: 3, second: 33, leader: "white", gap: 10, at: 159_000, expiresAt: 162_000,
    }]);
    const waiting = relayBoard(legs, 186_000, ahead);
    expect(waiting.board).toEqual({ phase: "finalizing", leg: 3, second: 33, values: { blue: 2000, white: 2010 } });
    expect(waiting.cues).toEqual([]);
    publish(third, submitted ? 188_000 : 191_000, 500, submitted ? 1000 : missing);
    const final = relayBoard(legs, 191_000, waiting);
    expect(final.board).toMatchObject({
      phase: "final", leg: 3, values: { blue: 2200, white: submitted ? 2600 : 1600 },
      gap: submitted ? 400 : 600, outcome: submitted ? "white" : "blue",
    });
    expect(third.result!.status.white).toBe(submitted ? "accepted" : "missing");
    expect(third.result!.recalculated).toEqual(submitted ? ["blue", "white"] : ["blue"]);
  });

  it("separates a valid zero from no record for every two-leg result", () => {
    const totals = { blue: 0, white: 0, draw: 0, void: 0 };
    const choices = [missing, 0, 10, 100];
    for (const a of choices) for (const b of choices) for (const c of choices) for (const d of choices) {
      const legs = race();
      publish(legs[0], 65_000, a, b);
      publish(legs[1], 128_000, c, d);
      const { board } = relayBoard(legs, 128_000);
      totals[board.outcome!]++;
      if (a === missing && c === missing || b === missing && d === missing) {
        expect(board.gap).toBeUndefined();
        expect(board.leader).toBeUndefined();
        expect(board.noRecord?.length).toBe(board.outcome === "void" ? 2 : 1);
      } else {
        expect(board.noRecord).toBeUndefined();
        expect(board.leader).toBe(board.outcome);
      }
    }
    expect(totals).toEqual({ blue: 104, white: 104, draw: 47, void: 1 });
  });
});

describe("spectator cues and timers", () => {
  it("does not extend or resurrect an old call after a reversal or a change of gap", () => {
    const legs = race(4), first = legs[0];
    both(first, 1, 5, 4);
    const initial = relayBoard(legs, 1200);
    expect(initial.cues[0]).toMatchObject({ at: 1200, leader: "blue", gap: 10, expiresAt: 4000 });
    both(first, 2, 6, 5);
    const same = relayBoard(legs, 2000, initial);
    expect(same.cues[0]).toBe(initial.cues[0]);
    both(first, 3, 7, 8);
    const white = relayBoard(legs, 3000, same);
    expect(white.cues[0]).toMatchObject({ leader: "white", gap: 10, at: 3000 });
    both(first, 4, 9, 8);
    const back = relayBoard(legs, 4000, white);
    expect(back.cues[0]).toMatchObject({ leader: "blue", gap: 10, at: 4000 });
    expect(back.cues[0]).not.toBe(initial.cues[0]);
    both(first, 5, 10, 8);
    expect(relayBoard(legs, 5000, back).cues).toEqual([]);
  });

  it("wakes up without traffic, expires the warning at the handoff, and never predicts a winner", () => {
    const legs = race(4);
    for (const leg of legs) publish(leg, leg.progress.timing.endsAt + 2000, 100, 200);
    let at = -10_000;
    let frame = relayBoard(legs, at);
    const cues: string[] = [];
    for (let i = 0; i < 100; ++i) {
      const cue = frame.cues[0];
      if (cue) {
        expect(cue.at).toBeLessThanOrEqual(at);
        expect(cue.expiresAt).toBeGreaterThan(at);
        if (cue.kind === "next") expect(cue.expiresAt).toBe(legs[cue.leg - 1].progress.timing.endsAt);
        if (at < 251_000) expect(cue.outcome).toBeUndefined();
        cues.push(cue.kind + "@" + at);
      }
      expect(frame.nextAt).toBeGreaterThan(at);
      if (!Number.isFinite(frame.nextAt)) break;
      at = frame.nextAt;
      frame = relayBoard(legs, at, frame);
    }
    expect(cues).toEqual([
      "start@-10000", "pause@3000", "next@55000", "handoff@60000", "confirmed@62000",
      "pause@66000", "next@118000", "handoff@123000", "confirmed@125000",
      "pause@129000", "next@181000", "handoff@186000", "confirmed@188000",
      "pause@192000", "result@251000",
    ]);
    expect(frame).toMatchObject({ cues: [], board: { outcome: "white" }, nextAt: Infinity });
  });
});
