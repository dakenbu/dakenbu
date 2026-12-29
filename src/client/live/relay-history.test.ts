import { expect, it } from "vitest";
import { relayTiming, type RelayScoreboard } from "../../shared/relay";
import { newRelayProgress, relayBoard, relayProgress } from "../../shared/relay-rules";
import { emptyHistory, legSeconds, observeRelay, relayMoment, relaySample, relayTrend, signedGap } from "./relay-history";

const race = { firstStartsAt: 100_000, leg: 1, teamSize: 10 };
const moment = (ms: number) => relayMoment(race, race.firstStartsAt + ms);
function live(second: number, gap: number, leg = 1): RelayScoreboard {
  return {
    phase: "live", leg, second, values: { blue: 200 + gap, white: 200 },
    gap: Math.abs(gap), leader: gap === 0 ? "draw" : gap > 0 ? "blue" : "white",
  };
}

function feed() {
  let history = emptyHistory;
  return (board: RelayScoreboard, at = relayTiming(0, board.leg).startsAt + board.second * 1000) => {
    history = observeRelay(history, board, moment(at), race.teamSize);
    return history;
  };
}

it("counts down to the announced leg and advances by real starts through the tenth finish", () => {
  expect(moment(-4000)).toMatchObject({ leg: 1, remaining: 4, elapsed: -4 });
  expect(moment(-1)).toMatchObject({ remaining: 1, elapsed: -1 });
  expect(moment(0)).toMatchObject({ leg: 1, remaining: 60, elapsed: 0 });
  expect(moment(59_999)).toMatchObject({ leg: 1, remaining: 1 });
  expect(moment(60_000)).toMatchObject({ leg: 2, remaining: 3, elapsed: -3 });
  expect(moment(63_000)).toMatchObject({ leg: 2, remaining: 60 });
  expect(relayMoment({ ...race, leg: 4 }, race.firstStartsAt + 125_000)).toMatchObject({ leg: 4, elapsed: -3 });
  expect(moment(566_999)).toMatchObject({ leg: 10, remaining: 1, elapsed: -1 });
  expect(moment(567_000)).toMatchObject({ leg: 10, remaining: 60 });
  expect(moment(700_000)).toMatchObject({ leg: 10, remaining: 0 });
});

it("samples the shared room's observed zero and common seconds only", () => {
  const first = newRelayProgress(relayTiming(race.firstStartsAt, 1));
  const second = newRelayProgress(relayTiming(race.firstStartsAt, 2));
  const add = feed();
  const show = (at: number, progress = first) => add(
    relayBoard([{ progress }, { progress: second }], race.firstStartsAt + at).board, at);
  expect(show(-10).points).toEqual([]);
  expect(show(0).points).toMatchObject([{ kind: "start", second: 0, gap: 0, joined: false }]);
  const a = relayProgress(first, race.firstStartsAt + 1000, { team: "blue", second: 1, correctKeys: 2, missKeys: 0 });
  expect(show(1000, a).points).toHaveLength(1);
  const b = relayProgress(a, race.firstStartsAt + 1050, { team: "white", second: 1, correctKeys: 1, missKeys: 0 });
  expect(show(1050, b).points.at(-1)).toMatchObject({ kind: "live", second: 1, gap: 10, joined: true });
  expect(show(4000, b).paused).toBe(true);
  expect(show(60_000, b).split).toBeUndefined();
  expect(show(64_000, b).points).toHaveLength(2);
  expect(feed()(live(11, -1)).points).toMatchObject([{ second: 11, gap: -1, joined: false }]);
});

it("rejects ambiguous seconds, different clocks, missing and contradictory comparisons", () => {
  for (const second of [-1, 0, .5, NaN, 60, 61]) expect(signedGap(live(second, 10))).toBeUndefined();
  for (const phase of ["stale", "waiting", "collecting", "finalizing", "no-record"] as const) {
    expect(signedGap({ ...live(3, 1), phase })).toBeUndefined();
  }
  for (const patch of [
    { gap: undefined }, { leader: undefined }, { gap: -1 }, { gap: 0 }, { gap: 2 },
    { leader: "red" }, { leader: "white" }, { leader: "draw" }, { noRecord: ["blue", "white"] },
    { values: { blue: 0, white: -1 } }, { values: { blue: 1.5, white: .5 } },
  ] satisfies Partial<RelayScoreboard>[]) {
    expect(signedGap({ ...live(3, 1), ...patch })).toBeUndefined();
  }
  expect(signedGap({ ...live(3, -1), noRecord: ["blue"] })).toBe(-1);
  expect(signedGap(live(3, 0))).toBe(0);
  expect(relaySample(live(59, 10), moment(60_000), 10)).toBeUndefined();
  expect(relaySample(live(2, 10, 2), moment(62_999), 10)).toBeUndefined();
  expect(relaySample(live(1, 10, 11), moment(630_000), 10)).toBeUndefined();
});

it("retains an uninterrupted reversal through ties and keeps its time when the gap changes", () => {
  const add = feed();
  add(live(30, 30));
  add(live(31, 0));
  add(live(32, 0));
  const first = add(live(33, -1));
  expect(first.points.map(p => p.turn)).toEqual([false, false, false, true]);
  expect(add(live(33, -1))).toBe(first);
  expect(relayTrend(add(live(34, -10)).points)).toEqual({ turn: 33 });
  expect(relayTrend(add(live(35, -8)).points)).toEqual({ turn: 33 });
  expect(relayTrend(add(live(36, -7)).points)).toBeUndefined();
  add(live(37, -6));
  expect(relayTrend(add(live(38, -4)).points)).toEqual({ change: 3 });
  expect(relayTrend(add(live(39, -3)).points)).toEqual({ change: -7 });
});

it("replaces same-second corrections and never connects after a missing or paused comparison", () => {
  const add = feed();
  add(live(1, -1));
  expect(add(live(2, 1)).points[1].turn).toBe(true);
  expect(add(live(2, -5)).points).toMatchObject([{ gap: -1 }, { gap: -5, turn: false, joined: true }]);
  expect(add(live(2, 0)).points[1].turn).toBe(false);
  expect(add(live(3, 1)).points[2].turn).toBe(true);
  for (const [i, phase] of (["stale", "waiting", "collecting", "no-record"] as const).entries()) {
    add({ ...live(3 + i, 1), phase });
    expect(add(live(4 + i, i % 2 ? 1 : -1)).points.at(-1)).toMatchObject({ turn: false, joined: false });
  }
  expect(add(live(9, -1)).points.at(-1)).toMatchObject({ turn: false, joined: false });
  expect(add(live(6, 1)).points.at(-1)?.second).toBe(9);
  expect(add(live(10, 1)).points.at(-1)).toMatchObject({ turn: false, joined: false });
  expect(add(live(1, -10, 2)).points.at(-1)).toMatchObject({ turn: false, joined: false });
});

it("restarts at the same validated second after a pause without duplicating an earlier turn", () => {
  const add = feed();
  add(live(1, 1));
  add(live(2, -1));
  add({ ...live(2, -1), phase: "stale" });
  const resumed = add(live(2, -1));
  expect(resumed.points).toHaveLength(2);
  expect(resumed.points[1]).toMatchObject({ joined: false, turn: false });
  expect(add(live(3, 1)).points[2]).toMatchObject({ joined: true, turn: true });
});

it("isolates fixed totals, remembers only the preceding leg and never seeds it from waiting or stale scores", () => {
  const add = feed();
  const confirmed: RelayScoreboard = { ...live(0, 1), phase: "confirmed" };
  const waiting: RelayScoreboard = { ...live(0, 1, 2), phase: "waiting" };
  add(live(59, -1));
  const split = add(confirmed, 61_000);
  expect(split.points.at(-1)).toEqual({ leg: 1, second: legSeconds, kind: "confirmed", joined: false, gap: 1, turn: false });
  expect(add({ ...confirmed, second: 60 }, 62_000)).toBe(split);
  expect(add(waiting).split).toEqual({ leg: 1, blue: 201, white: 200, gap: 1 });
  expect(add(live(1, -1, 2)).points.at(-1)).toMatchObject({ turn: false, joined: false });
  expect(add({ ...waiting, phase: "stale" }, 67_999).split).toBe(split.split);
  expect(add(waiting, 68_000).split).toBeUndefined();
  expect(add(confirmed, 123_000).split).toBeUndefined();
  expect(feed()(waiting).split).toBeUndefined();
  expect(feed()({ ...waiting, phase: "stale" }).split).toBeUndefined();
  expect(feed()(confirmed, 68_000).split).toBeUndefined();
  expect(feed()({ ...confirmed, gap: undefined }, 62_000).split).toEqual({ leg: 1, blue: 201, white: 200 });
});

it("bounds a complete ten-leg race and treats a repeated official finish as one isolated observation", () => {
  const add = feed();
  for (let leg = 1; leg <= 10; ++leg) {
    for (let second = 1; second < legSeconds; ++second) add(live(second, second % 2 ? -1 : 1, leg));
    if (leg < 10) add({ ...live(0, 10, leg), phase: "confirmed" }, relayTiming(0, leg).endsAt);
  }
  const final: RelayScoreboard = { ...live(0, 0, 10), phase: "final", outcome: "draw" };
  const result = add(final, 627_000);
  expect(result.points).toHaveLength(600);
  expect(result.points.filter(p => p.turn)).toHaveLength(580);
  expect(result.points.at(-1)).toMatchObject({ kind: "final", second: 60, joined: false, turn: false });
  expect(add(final, 630_000)).toBe(result);
  expect(add({ ...final, second: 60 }, 640_000)).toBe(result);
});
