// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { matchExample, scopeExample, tournamentExample } from "../../shared/tournament/examples";
import type { TournamentView } from "../../shared/tournament/live";
import { exchangeTeams, mapTeams } from "../../shared/exchange";
import { RoomClock } from "../live/clock";
import { RunningRelay } from "./Relay";
import { attachWatch, boardTiming, SeatWatch } from "./relay-watch";

const start = 1_900_000_000_000;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function observe(teamCount: number, teamSize: number, organizerLeg?: number) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const time = vi.spyOn(performance, "now").mockReturnValue(61000);
  const teams = exchangeTeams(teamCount);
  const clock = new RoomClock();
  for (let n = 0; n < 3; n++) clock.measure(n, start + n, n);
  const view: TournamentView = {
    ...scopeExample, role: "director", tournament: tournamentExample,
    match: { ...matchExample, config: { mode: "relay", teamSize, teamCount, signupMinutes: 5 } },
    revision: 1, noticeVersion: 1, startBy: start, viewUntil: start + 3600000,
    eraseBy: start + 86400000, closesAt: start + 600000, hostConfirmed: true,
    canStart: false, phase: "playing",
    roster: organizerLeg ? [{
      seatNumber: 1, name: "葵", team: "blue", leg: organizerLeg,
      confirmed: true, connected: true, self: false, organizer: true,
    }] : [],
    race: {
      firstStartsAt: start, leg: 2,
      watch: {
        results: [{
          leg: 1, revealedAt: start + 60000, recalculated: [],
          status: mapTeams(teams, () => "accepted" as const),
        }],
        rows: organizerLeg ? [] : [
          { number: 1, name: "葵", team: "blue", leg: 1, status: "accepted", score: 120 },
        ],
        board: {
          phase: "confirmed", leg: 1, second: 60,
          values: mapTeams(teams, team => team === "blue" ? 120 : 100),
          ...(teamCount > 2
            ? { multi: { seconds: mapTeams(teams, () => 60), excluded: {} } }
            : { leader: "blue" as const, gap: 20 }),
        },
      },
    },
  };
  const div = document.createElement("div");
  const root = createRoot(div);
  const render = () => act(() => root.render(createElement(RunningRelay, {
    link: { view, clock, reconnecting: false },
  })));
  render();
  return { div, time, view, render, unmount: () => act(() => root.unmount()) };
}

it.each([
  [2, 2, 123000],
  [3, 2, 123001],
  [2, 4, 186001],
  [3, 4, 250000],
])("keeps only announced scores after sleep (%i teams, %i legs, %i ms)", (teams, size, at) => {
  const { div, time, unmount } = observe(teams, size);
  try {
    expect(div.textContent).toContain("第1区まで確定");
    time.mockReturnValue(at);
    act(() => { window.dispatchEvent(new Event("pageshow")); });
    expect(div.textContent).not.toMatch(/第[2-4]区まで確定/);
    expect(div.textContent).toContain("速報待ち");
    expect(div.textContent).toContain("第2区開始時点");
    expect(div.textContent).toContain("120点");
    expect(div.textContent).toContain("第1区の個人得点表");
    expect(div.textContent).not.toMatch(/リード|\d位|第[2-4]区の個人得点表|集計中|優勝/);
    if (teams > 2) expect(div.textContent).toContain("赤");
  } finally {
    unmount();
  }
});

it("keeps the handoff until the next start and rechecks on a clock-only frame", () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  const { div, time, unmount } = observe(2, 2);
  try {
    const frame = (at: number) => {
      time.mockReturnValue(at);
      act(() => { vi.advanceTimersToNextFrame(); });
    };
    frame(62999);
    expect(div.textContent).toContain("第1区まで確定");
    expect(div.textContent).toContain("青が20点リード");
    frame(63000);
    expect(div.textContent).toContain("速報待ち");
    frame(123000);
    expect(div.textContent).not.toContain("第2区まで確定");
    expect(div.textContent).toContain("速報待ち");
  } finally {
    unmount();
    vi.useRealTimers();
  }
});

it("hides the director's board during their own leg", () => {
  const { div, time, unmount } = observe(3, 2, 2);
  try {
    time.mockReturnValue(64000);
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(div.textContent).toBe("");
  } finally {
    unmount();
  }
});

it("keeps the room's collection announcement after a delayed handoff", () => {
  const { div, time, view, render, unmount } = observe(2, 3, 1);
  try {
    time.mockReturnValue(123001);
    act(() => { window.dispatchEvent(new Event("pageshow")); });
    expect(div.textContent).toContain("速報待ち");
    expect(div.textContent).not.toContain("第2区まで確定");
    const watch = view.race!.watch!;
    watch.board = { phase: "collecting", leg: 2, second: 60, values: watch.board.values };
    render();
    expect(div.textContent).toContain("集計中");
    expect(div.textContent).not.toContain("個人得点表");
  } finally {
    unmount();
  }
});

it.each([13000, 13010])("keeps local comparisons paused across a clock correction from %i ms", stopped => {
  const { view, unmount } = observe(3, 2);
  try {
    const timing = boardTiming(new RoomClock(), view);
    const context = { firstStartsAt: start, teamCount: 3, teamSize: 2 };
    const show = (at: number, second = 10) => timing.update("director", context, {
      phase: "live", leg: 1, second, values: { blue: 120, white: 100, red: 90 },
      multi: { seconds: { blue: second, white: second, red: second }, excluded: {}, leaders: ["blue"] },
      focus: { team: "blue", output: "screen", pairs: [
        { opponent: "white", second, base: 120, other: 100, leader: "blue", gap: 20 },
      ] },
    }, start + at).board;
    expect(show(10000).multi?.leaders).toEqual(["blue"]);
    expect(show(stopped).phase).toBe("stale");
    expect(show(12800).multi?.leaders).toBeUndefined();
    expect(show(12000).phase).toBe("stale");
    expect(show(13000, 11).phase).toBe("stale");
    expect(show(12999, 11).phase).toBe("live");
    expect(show(14000, 11).phase).toBe("stale");
    expect(show(14000.5, 12).phase).toBe("live");
    expect(show(60000, 59).phase).toBe("collecting");
  } finally {
    unmount();
  }
});

it.each([13000, 13001, 13200, 14000])("remembers blue versus red after switching to white until %i ms", at => {
  const { view, unmount } = observe(3, 2);
  try {
    const timing = boardTiming(new RoomClock(), view);
    const context = { firstStartsAt: start, teamCount: 3, teamSize: 2 };
    const values = { blue: 120, white: 100, red: 90 };
    const ranked = (team: "blue" | "white", second: number, ms: number) => timing.update("director", context, {
      phase: "live", leg: 1, second, values,
      multi: { seconds: { blue: second, white: second, red: second }, excluded: {}, leaders: ["blue"] },
      focus: { team, output: "screen", pairs: [
        { opponent: "red", second, base: values[team], other: 90, leader: team, gap: values[team] - 90 },
        { opponent: team === "blue" ? "white" : "blue", second, base: values[team],
          other: team === "blue" ? 100 : 120, leader: "blue", gap: 20 },
      ] },
    }, start + ms).board;
    const delayed = (ms: number, second: number, observer = timing, leg = 1, common = 10) => observer.update("director", context, {
      phase: "stale", leg, second: common, staleSince: start + (leg - 1) * 63000 + common * 1000 + 3000,
      values, multi: { seconds: { blue: second, white: common, red: second }, excluded: {} },
      focus: { team: "blue", output: "screen", pairs: [
        { opponent: "red", second, base: 120, other: 90, leader: "blue", gap: 30 },
      ] },
    }, start + (leg - 1) * 63000 + ms).board;

    expect(ranked("blue", 10, 10000).focus?.pairs).toHaveLength(2);
    expect(ranked("white", 10, 10500).phase).toBe("live");
    const returned = delayed(at, 11);
    expect(returned.phase).toBe("stale");
    expect(returned.focus?.pairs).toHaveLength(at === 13000 ? 1 : 0);
    if (at === 13200) {
      expect(delayed(at, 11, boardTiming(new RoomClock(), view)).focus?.pairs).toHaveLength(1);
      expect(delayed(14000, 12).focus?.pairs).toEqual([]);
      expect(delayed(14999, 13).focus?.pairs).toHaveLength(1);
      expect(ranked("white", 14, 15000).phase).toBe("live");
      expect(ranked("blue", 14, 16500).focus?.pairs).toHaveLength(2);
      expect(delayed(17200, 15, timing, 1, 14).focus?.pairs).toEqual([]);
      // The first timeout tick of leg two can still accept its own sample.
      expect(delayed(3000, 1, timing, 2, 0).focus?.pairs).toHaveLength(1);
    } else if (at === 14000) {
      // The ranking recovers while following white. Blue-red now shares
      // the new deadline even though the director hasn't switched back yet.
      expect(ranked("white", 14, 15000).phase).toBe("live");
      expect(delayed(17000, 15, timing, 1, 14).focus?.pairs).toHaveLength(1);
    }
  } finally {
    unmount();
  }
});

it("keeps a pair paused independently while the room withholds the ranking", () => {
  const { view, unmount } = observe(3, 2);
  try {
    const timing = boardTiming(new RoomClock(), view);
    const context = { firstStartsAt: start, teamCount: 3, teamSize: 2 };
    const pairs = (at: number, second = 10) => timing.update("director", context, {
      phase: "stale", leg: 1, second: 7, staleSince: start + 10000,
      values: { blue: 120, white: 100, red: 90 },
      multi: { seconds: { blue: second, white: second, red: 7 }, excluded: {} },
      focus: { team: "blue", output: "screen", pairs: [
        { opponent: "white", second, base: 120, other: 100, leader: "blue", gap: 20 },
      ] },
    }, start + at).board.focus?.pairs;
    expect(pairs(12800)).toHaveLength(1);
    expect(pairs(13010)).toEqual([]);
    expect(pairs(12800)).toEqual([]);
    expect(pairs(13000, 11)).toEqual([]);
    expect(pairs(12999, 11)).toHaveLength(1);
    expect(pairs(60000, 59)).toEqual([]);
  } finally {
    unmount();
  }
});

it("does not restore a hidden two-team lead on a corrected estimate", () => {
  const { div, view, time, render, unmount } = observe(2, 2);
  try {
    const watch = view.race!.watch!;
    watch.board = { phase: "live", leg: 2, second: 10, values: { blue: 150, white: 110 }, leader: "blue", gap: 40 };
    const lead = (at: number) => {
      time.mockReturnValue(63000 + at);
      render();
      return div.textContent?.includes("40点リード");
    };
    expect(lead(10000)).toBe(true);
    expect(lead(13010)).toBe(false);
    expect(lead(12800)).toBe(false);
    expect(lead(12000)).toBe(false);
    expect(lead(11999)).toBe(true);
  } finally {
    unmount();
  }
});

function fieldWatch(view: TournamentView) {
  const timing = boardTiming(new RoomClock(), view);
  const context = { firstStartsAt: start, teamCount: 3, teamSize: 2 };
  return (ms: number, common: number, pair?: number, team: "blue" | "red" = "blue", live = false) =>
    timing.update("director", context, {
      phase: live ? "live" : "stale", leg: 1, second: common,
      staleSince: live ? undefined : start + common * 1000 + 3000,
      values: { blue: 120, white: 100, red: 90 },
      multi: { seconds: { blue: pair ?? common, white: pair ?? common, red: common }, excluded: {} },
      focus: { team, output: "screen", pairs: pair === undefined ? [] : team === "red" ? [
        { opponent: "blue", second: common, base: 90, other: 120, leader: "blue", gap: 30 },
        { opponent: "white", second: common, base: 90, other: 100, leader: "white", gap: 10 },
      ] : [
        { opponent: "white", second: pair, base: 120, other: 100, leader: "blue", gap: 20 },
      ] },
    }, start + ms).board;
}

it.each(["common", "unfocused", "missing"])("retains the %s pair timeout after rollback", path => {
  const { view, unmount } = observe(3, 2);
  try {
    const show = fieldWatch(view);
    if (path === "common") show(10000, 10, 10, "red", true);
    else show(11000, 7, 10);
    const common = path === "common" ? 10 : 7;
    show(13001, common, undefined, path === "missing" ? "blue" : "red");
    expect(show(12500, common, 10).focus?.pairs).toEqual([]);
    expect(show(13000, common, 11).focus?.pairs).toEqual([]);
    expect(show(12999, common, 11).focus?.pairs).toHaveLength(1);
  } finally {
    unmount();
  }
});

it.each([3000.5, 4200])("distinguishes a first missing pair from a timeout tie at %i", ms => {
  const { view, unmount } = observe(3, 2);
  try {
    const show = fieldWatch(view);
    show(ms, 0);
    expect(show(ms, 0, ms < 4000 ? 1 : 2).focus?.pairs).toHaveLength(ms < 4000 ? 1 : 0);
    expect(show(ms, 0, 3).focus?.pairs).toHaveLength(1);
    const ranked = fieldWatch(view);
    ranked(ms, 0);
    const second = ms < 4000 ? 1 : 2;
    const next = ranked(ms, second, second, "blue", true);
    expect(next.phase).toBe(ms < 4000 ? "live" : "stale");
    expect(next.focus?.pairs).toHaveLength(ms < 4000 ? 1 : 0);
  } finally {
    unmount();
  }
});

it("allows a first look at a continuing pair until its own deadline", () => {
  const { view, unmount } = observe(3, 2);
  try {
    const show = fieldWatch(view);
    show(3100, 0, undefined, "red");
    expect(show(3200, 0, 1).focus?.pairs).toHaveLength(1);
    expect(show(3999, 0, 1).focus?.pairs).toHaveLength(1);
    expect(show(4000, 0, 1).focus?.pairs).toEqual([]);
    const ranked = show(4100, 3, 3, "blue", true);
    expect(ranked.phase).toBe("live");
    expect(ranked.focus?.pairs.map(p => p.second)).toEqual([ranked.second]);
  } finally {
    unmount();
  }
});

it.each(["same", "match", "generation", "seat", "account", "leg", "expired", "forgotten"])(
  "limits a returning player's pair history to the original seat and leg (%s)", path => {
    const { view, time, unmount } = observe(3, 3, 3);
    unmount();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const seat = new SeatWatch();
    const other = new SeatWatch();
    try {
      view.role = "player";
      view.roster = [{ ...view.roster[0], organizer:false, self:true }];
      view.race!.leg = 1;
      const show = (owner: SeatWatch, ms: number, second: number) => {
        time.mockReturnValue(ms);
        const clock = new RoomClock();
        clock.reset({ sentMs:ms, serverMs:start+ms });
        clock.estimate(start+ms, ms);
        const controller = new AbortController();
        attachWatch(clock, controller.signal, owner)(view);
        const context = { firstStartsAt:start, teamCount:3, teamSize:3 };
        const board = boardTiming(clock, view).update("player", context, {
          phase:"stale", leg:1, second:7, staleSince:start+10000,
          values:{ blue:120, white:100, red:90 },
          multi:{ seconds:{ blue:second, white:second, red:7 }, excluded:{} },
          focus:{ team:"blue", output:"screen", pairs:[
            { opponent:"white", second, base:120, other:100, leader:"blue", gap:20 },
          ] },
        }, start+ms).board;
        controller.abort();
        return board.focus?.pairs;
      };
      expect(show(seat,10000,10)).toHaveLength(1);
      if (path === "match") view.matchId = crypto.randomUUID();
      if (path === "generation") view.generation++;
      if (path === "seat") view.roster[0].seatNumber++;
      if (path === "leg") view.race!.leg++;
      if (path === "expired") vi.advanceTimersByTime(50000);
      if (path === "forgotten") seat.clear();
      expect(show(path === "account" ? other : seat,30400,28)).toHaveLength(path === "same" ? 0 : 1);
    } finally {
      seat.clear();
      other.clear();
      vi.useRealTimers();
    }
  });
