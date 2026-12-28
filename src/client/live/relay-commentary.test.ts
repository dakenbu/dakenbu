import { describe, expect, it, vi } from "vitest";
import { relayTiming, type RelayNotice, type RelayScoreboard } from "../../shared/relay";
import type { LiveView } from "../../shared/room-live";
import { RelayObservation, relayWatchAllowed } from "./relay-commentary";

// Four legs, 4:09 from the first keystroke to the last. No wall-clock delays.
function frame(second: number, leg = 1, phase: RelayScoreboard["phase"] = "live"): LiveView {
  const board: RelayScoreboard = { leg, second, phase, values: { blue: 2000, white: 2010 } };
  if (phase === "live") Object.assign(board, { gap: 10, leader: "white" });
  return {
    version: (leg - 1) * 100 + second, owner: true, round: null,
    temporary: { expiresAt: 500_000, closesAt: 400_000, hasHistory: false },
    relay: {
      id: "match", leg, teamSize: 4, firstStartsAt: 0,
      lineup: { blue: ["い", "ろ", "は", "に"], white: ["一", "二", "三", "四"] },
      watch: { board, results: [] },
    },
  };
}

function announce(view: LiveView, version: number, kind: RelayNotice["kind"] = "lead") {
  const relay = view.relay!;
  const { leg, second, gap, leader } = relay.watch!.board;
  const at = relayTiming(0, leg).startsAt + second * 1000;
  return relay.watch!.notice = {
    id: "cue-" + version, version, output: "common", leg, kind, at, expiresAt: at + 5000,
    ...((kind === "lead" || kind === "resume") && { second, gap, leader }),
  };
}

describe("relay spectator clock", () => {
  it("suppresses comparisons only on the late device until lag is strictly below two seconds", () => {
    const a = new RelayObservation(), b = new RelayObservation();
    const first = frame(30);
    expect(a.update(first, 32_999)?.gap).toBe(10);
    const waiting = a.update(first, 33_000);
    expect(waiting).toMatchObject({ phase: "stale", second: 30, values: { blue: 2000, white: 2010 } });
    expect(waiting?.gap).toBeUndefined();
    expect(waiting?.leader).toBeUndefined();
    expect(a.update(first, 33_100)).toBe(waiting);
    expect(a.update(frame(31), 35_000)?.second).toBe(31);
    expect(a.update(frame(33), 35_000)?.phase).toBe("stale");
    expect(b.update(frame(33), 35_000)?.phase).toBe("live");
    expect(a.update(frame(34), 35_000)?.gap).toBe(10);
    expect(a.update(frame(35, 1, "stale"), 35_000)?.phase).toBe("stale");
    expect(a.update(frame(36), 37_999)?.phase).toBe("live");
  });

  it("includes a sample delivered on the same tick and starts a new wait each leg", () => {
    const screen = new RelayObservation();
    expect(screen.update(frame(30), 33_000)?.phase).toBe("stale");
    expect(screen.update(frame(31), 33_000)?.phase).toBe("live");
    const last = frame(59);
    expect(screen.update(last, 60_000)).toMatchObject({ phase: "collecting", gap: undefined, second: 59 });
    const confirmed = frame(60, 1, "confirmed");
    expect(screen.update(confirmed, 62_999)?.phase).toBe("confirmed");
    expect(screen.update(confirmed, 63_000)).toMatchObject({ phase: "waiting", second: 0, leg: 2 });
    expect(screen.update(confirmed, 66_000)?.phase).toBe("stale");
    expect(screen.update(frame(4, 2), 67_000)?.phase).toBe("live");
    expect(screen.update(frame(0, 3, "no-record"), 143_000)?.phase).toBe("no-record");
    const end = screen.update(frame(59, 4), 249_000);
    expect(end?.phase).toBe("finalizing");
    expect(end?.outcome).toBeUndefined();
    expect(end?.gap).toBeUndefined();
  });

  it.each([32_999, 33_000, 33_001])("checks the old deadline before replacing the board at %i ms", at => {
    for (const tickFirst of [false, true]) {
      const stop = vi.fn();
      const screen = new RelayObservation(() => stop);
      const prior = frame(30);
      announce(prior, 1);
      screen.update(prior, 32_998);
      if (tickFirst) screen.update(prior, at);
      const next = frame(31);
      announce(next, 2);
      const shown = screen.update(next, at);
      if (at <= 33_000) {
        expect(shown?.gap).toBe(10);
      } else {
        expect(shown).toMatchObject({ phase: "stale", second: 31 });
        expect(shown?.gap).toBeUndefined();
        expect(screen.notice).toBeUndefined();
        expect(stop).toHaveBeenCalledOnce();
        expect(screen.update(frame(32), 34_000)?.gap).toBeUndefined();
        expect(screen.update(frame(33), 34_999)?.gap).toBe(10);
      }
    }
  });

  it.each([33_000, 36_000])("preserves a room pause since %i when two frames arrive in one tick", since => {
    const play = vi.fn(() => vi.fn());
    const screen = new RelayObservation(play);
    const stale = frame(33, 1, "stale");
    stale.relay!.watch!.board.staleSince = since;
    expect(screen.update(stale, 36_000)?.phase).toBe("stale");
    const caughtUp = frame(34);
    announce(caughtUp, 1, since < 36_000 ? "resume" : "lead");
    const comparison = screen.update(caughtUp, 36_000);
    if (since === 36_000) {
      // Only the room timer ran first. A sample in that same tick counts.
      expect(comparison?.gap).toBe(10);
      expect(play).toHaveBeenCalledOnce();
    } else {
      // The room recovered at 35.9s, but this viewer still lags by 2s.
      expect(comparison).toMatchObject({ phase: "stale", second: 34 });
      expect(comparison?.gap).toBeUndefined();
      expect(comparison?.leader).toBeUndefined();
      expect(play).not.toHaveBeenCalled();
      expect(screen.update(frame(35), 36_000)?.gap).toBe(10);
    }
  });

  it("keeps the anchor's starting totals through finalization if no anchor frame arrives", () => {
    const confirmed = frame(0, 3, "confirmed");
    confirmed.relay!.leg = 4;
    const screen = new RelayObservation();
    expect(screen.update(confirmed, 188_000)?.phase).toBe("confirmed");
    expect(screen.update(confirmed, 189_000)).toMatchObject({ phase: "waiting", leg: 4, second: 0 });
    expect(screen.update(confirmed, 192_000)?.phase).toBe("stale");
    expect(screen.update(confirmed, 249_000)).toMatchObject({
      phase: "finalizing", leg: 4, second: 0, values: confirmed.relay!.watch!.board.values, gap: undefined, leader: undefined,
    });
  });

  it("keeps the next leg's timeout while the preceding leg is collecting", () => {
    const play = vi.fn(() => vi.fn());
    const screen = new RelayObservation(play);
    const collecting = frame(59, 1, "collecting");
    collecting.relay!.leg = 2;
    expect(screen.update(collecting, 60_000)?.phase).toBe("collecting");
    expect(screen.update(collecting, 66_000)?.phase).toBe("collecting");
    const first = frame(1, 2);
    announce(first, 1);
    const late = screen.update(first, 66_200);
    expect(late).toMatchObject({ leg: 2, second: 1, phase: "stale", values: first.relay!.watch!.board.values });
    expect(late?.gap).toBeUndefined();
    expect(late?.leader).toBeUndefined();
    const second = frame(2, 2);
    announce(second, 2);
    expect(screen.update(second, 67_000)?.phase).toBe("stale");
    expect(play).not.toHaveBeenCalled();
    const third = frame(3, 2);
    announce(third, 3, "resume");
    expect(screen.update(third, 67_100)).toMatchObject({ phase: "live", gap: 10 });
    expect(play).toHaveBeenCalledOnce();
    // A newly connected spectator has not previously waited for this leg.
    expect(new RelayObservation().update(first, 66_200)?.phase).toBe("live");
  });

  it.each([66_000, 66_001])("includes first comparisons at the leg boundary without a local tick at %i ms", at => {
    for (const phase of ["live", "collecting", "confirmed"] as const) {
      const screen = new RelayObservation();
      screen.update(frame(59, 1, phase), phase === "live" ? 59_900 : 62_000);
      expect(screen.update(frame(1, 2), at)?.phase).toBe(at === 66_000 ? "live" : "stale");
    }
  });

  it.each(["here", "elsewhere"] as const)("blocks all pages of a playing host at the cutoff (%s)", seat => {
    const screen = new RelayObservation();
    const view = frame(59);
    view.relay!.me = { seat, seatVersion: 1, ready: false, team: "blue", leg: 2 };
    expect(screen.update(view, 59_999)).toBeDefined();
    expect(screen.update(view, 60_000)).toBeUndefined();
    expect(screen.update(view, 122_999)).toBeUndefined();
    expect(relayWatchAllowed(view, 123_000)).toBe(false);
    expect(screen.update(view, 123_000)).toBeUndefined();
    expect(screen.update(frame(0, 2, "collecting"), 123_000)).toBeDefined();
    const absent = frame(0, 3, "waiting");
    absent.relay!.me = { ...view.relay!.me, leg: 3, absent: true };
    expect(screen.update(absent, 123_500)?.phase).toBe("waiting");
  });
});

describe("relay mock commentary", () => {
  it("schedules cancellation at the original sample or handoff boundary even for an overlong cue", () => {
    const screen = new RelayObservation();
    const live = frame(30);
    const cue = announce(live, 1);
    screen.update(live, 30_000);
    const updated = frame(31);
    updated.relay!.watch!.notice = cue;
    screen.update(updated, 31_000);
    expect(screen.deadline(updated.relay!)).toBe(33_000);
    const transfer = frame(59, 1, "collecting");
    transfer.relay!.leg = 2;
    transfer.relay!.watch!.notice = { ...announce(transfer, 2, "handoff"), leg: 2, at: 60_000, expiresAt: 65_000 };
    screen.update(transfer, 60_000);
    expect(screen.notice?.kind).toBe("handoff");
    expect(screen.deadline(transfer.relay!)).toBe(63_000);
  });

  it("cancels a lead on a reversal, even if the original score returns; ignores delayed duplicates", () => {
    const stop = vi.fn(), play = vi.fn(() => stop);
    const screen = new RelayObservation(play);
    const lead = frame(33);
    const cue = announce(lead, 1);
    screen.update(lead, 33_100);
    screen.update(structuredClone(lead), 33_200);
    expect(play).toHaveBeenCalledTimes(1);
    expect(play.mock.calls[0]).toEqual([cue]);
    expect(JSON.stringify(cue)).not.toMatch(/い|ろ|は|に|lineup|name|correctKeys|missKeys/);
    const reverse = frame(34);
    Object.assign(reverse.relay!.watch!.board, { leader: "blue", values: { blue: 2020, white: 2010 } });
    reverse.relay!.watch!.notice = cue;
    screen.update(reverse, 34_000);
    expect(stop).toHaveBeenCalledOnce();
    expect(screen.notice).toBeUndefined();
    const again = frame(35);
    again.relay!.watch!.notice = cue;
    screen.update(again, 35_000);
    expect(play).toHaveBeenCalledTimes(1);
    announce(again, 2);
    screen.update(again, 35_001);
    expect(play).toHaveBeenCalledTimes(2);
    screen.update(again, 38_000);
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it("stops an imminent handoff at exactly 60s and only permits a new cue for the former batter", () => {
    const playing = vi.fn(), otherTab = vi.fn();
    const first = new RelayObservation(() => playing), next = new RelayObservation(() => otherTab);
    const preview = frame(55);
    const cue = announce(preview, 1, "next");
    cue.expiresAt = 62_000; // a late transport must not extend the handoff
    preview.relay!.me = { team: "white", leg: 2, ready: true, seat: "elsewhere", seatVersion: 2 };
    next.update(preview, 55_000);
    expect(next.notice).toBe(cue);
    next.update(preview, 60_000);
    expect(otherTab).toHaveBeenCalledOnce();
    const returned = frame(1, 2);
    returned.relay!.me = { ...preview.relay!.me, leg: 1, seat: "here" };
    returned.relay!.watch!.notice = cue;
    first.update(returned, 64_000);
    expect(first.notice).toBeUndefined();
    const fresh = announce(returned, 2);
    first.update(returned, 64_001);
    expect(first.notice).toBe(fresh);
    returned.relay!.me = preview.relay!.me;
    expect(next.update(returned, 64_001)).toBeUndefined();
    expect(next.notice).toBeUndefined();
    first.clear();
    first.clear();
    expect(playing).toHaveBeenCalledOnce();
  });

  it("does not replay an old caption on reconnection, role loss or close", () => {
    const stop = vi.fn(), screen = new RelayObservation(() => stop);
    const view = frame(32);
    announce(view, 4);
    screen.update(view, 32_001);
    screen.clear();
    screen.update(view, 32_002);
    expect(screen.notice).toBeUndefined();
    expect(stop).toHaveBeenCalledOnce();
    const later = frame(33);
    announce(later, 5);
    const visitor = { ...later, version: 34, owner: false };
    expect(screen.update(visitor, 33_000)).toBeUndefined();
    expect(screen.update(later, 33_001)).toBeUndefined();
    expect(screen.update({ ...later, version: 35 }, 400_000)).toBeUndefined();
    expect(screen.notice).toBeUndefined();
  });

  it("honours a revocation that omits the relay entirely", () => {
    const play = vi.fn(() => vi.fn());
    const screen = new RelayObservation(play);
    const first = frame(32), late = frame(33);
    announce(first, 4);
    announce(late, 5);
    screen.update(first, 32_001);
    expect(screen.update({ ...late, version: 34, owner: false, relay: undefined }, 33_000)).toBeUndefined();
    expect(screen.update(late, 33_001)).toBeUndefined();
    expect(play).toHaveBeenCalledOnce();
    expect(screen.notice).toBeUndefined();
  });

  it("discards unclassified output and isolates a failed mock sink from the score", () => {
    const play = vi.fn(() => { throw new Error("offline"); });
    const screen = new RelayObservation(play);
    const view = frame(33);
    Object.assign(announce(view, 1), { output: "private" });
    screen.update(view, 33_001);
    expect(play).not.toHaveBeenCalled();
    announce(view, 2);
    expect(screen.update(view, 33_002)).toBe(view.relay!.watch!.board);
    expect(play).toHaveBeenCalledOnce();
  });
});

function delayedField(second: number): LiveView {
  const view = frame(second, 1, "stale");
  const { relay } = view;
  relay!.teamCount = 4;
  relay!.lineup = { ...relay!.lineup, red: ["赤1"], green: ["緑1"] };
  relay!.watch!.board = {
    phase: "stale", leg: 1, second: 30, staleSince: 33_000,
    values: { blue: 3200, white: 3250, red: 3170, green: 2900 },
    multi: { seconds: { white: second + 1, blue: second + 1, red: second, green: 30 }, excluded: {} },
    focus: { output: "screen", team: "blue", pairs: [
      { opponent: "white", second: second + 1, base: 3200, other: 3250, leader: "white", gap: 50 },
      { opponent: "red", second, base: 3180, other: 3170, leader: "blue", gap: 10 },
    ] },
  };
  return view;
}

function rankedField(second: number): LiveView {
  const view = delayedField(second);
  const board = view.relay!.watch!.board;
  board.phase = "live";
  board.second = second;
  board.multi!.leaders = ["white"];
  board.multi!.ranks = { white: { rank: 1, gap: 0 }, blue: { rank: 2, gap: 50 }, red: { rank: 3, gap: 70 },
    green: { rank: 4, gap: 350 } };
  board.multi!.seconds = { white: second, blue: second, red: second, green: second };
  board.focus!.target = { kind: "catch", rank: 1, gap: 50, teams: ["white"] };
  board.focus!.pairs[0].second = second;
  board.focus!.pairs[1] = { opponent: "red", second, base: 3200, other: 3170, leader: "blue", gap: 30 };
  board.focus!.pairs.push({ opponent: "green", second, base: 3200, other: 2900, leader: "blue", gap: 300 });
  delete board.staleSince;
  return view;
}

describe("multiple team relay observation", () => {
  function white(second: number) {
    const view = rankedField(second);
    const board = view.relay!.watch!.board;
    board.focus = { output: "screen", team: "white",
      pairs: (["blue", "red", "green"] as const).map(opponent => ({
        opponent, second, base: 3250, other: board.values[opponent], leader: "white", gap: 3250 - board.values[opponent],
      })),
      target: { kind: "ahead", rank: 2, teams: ["blue"], gap: 50 },
    };
    return view;
  }

  it("uses the continuing room ranking for every pair when the director switches back", () => {
    const screen = new RelayObservation();
    screen.update(white(30), 30_100);
    screen.update(rankedField(31), 31_100);
    screen.update(rankedField(32), 32_100);
    const blue = rankedField(33);
    expect(screen.update(blue, 34_100)?.phase).toBe("live");
    expect(screen.update(blue, 35_000, false, true)?.focus).toBeUndefined();
    // Nothing has expired. All teams are still comparable at second 33,
    // even though the director last followed white at second 30.
    const current = screen.update({ ...white(33), version: 34 }, 35_100);
    expect(current?.phase).toBe("live");
    expect(current?.focus?.pairs.map(p => p.second)).toEqual([33, 33, 33]);
    expect(current?.focus?.target?.gap).toBe(50);
  });

  it.each([37_000, 37_100])("does not carry older pair timeouts across a synchronized field at %i", at => {
    const screen = new RelayObservation();
    screen.update(white(30), 30_100);
    for (let second = 31; second <= 34; ++second) screen.update(rankedField(second), second * 1000 + 100);
    // After all teams reached 34, green falls behind. White and red can
    // still compare at 35. A much earlier look at white must not affect it.
    const delayed = delayedField(35);
    const board = delayed.relay!.watch!.board;
    board.second = board.multi!.seconds.green = 34;
    board.staleSince = 37_000;
    board.focus = { output: "screen", team: "white", pairs: [
      { opponent: "blue", second: 36, base: 3250, other: 3200, leader: "white", gap: 50 },
      { opponent: "red", second: 35, base: 3240, other: 3170, leader: "white", gap: 70 },
    ] };
    expect(screen.update(delayed, at)?.focus?.pairs).toEqual(board.focus.pairs);
  });

  it.each([37_000, 37_100])("updates the clock without displaying a pending switch at %i", at => {
    const screen = new RelayObservation();
    const initial = white(30);
    screen.update(initial, 30_100);
    expect(screen.update(initial, 33_000)?.phase).toBe("stale");
    expect(screen.update(initial, 35_800, false, true)?.focus).toBeUndefined();
    // While the request is in flight, a synchronized 34th second arrives
    // with the old selection. Its deadline is 37.000, not 33.000.
    const pending = screen.update(white(34), 35_900, false, true);
    expect(pending?.phase).toBe("live");
    expect(pending?.focus).toBeUndefined();
    const ack = delayedField(35);
    const board = ack.relay!.watch!.board;
    board.second = board.multi!.seconds.green = 34;
    board.staleSince = 37_000;
    board.multi!.seconds.white = 35;
    board.focus!.pairs[0] = { opponent: "white", second: 35, base: 3180, other: 3250, leader: "white", gap: 70 };
    const observed = screen.update(ack, at)?.focus;
    expect(observed?.team).toBe("blue");
    expect(observed?.pairs.some(p => p.opponent === "white")).toBe(at === 37_000);
  });

  it("remembers expired comparisons across a director's switch and return", () => {
    const screen = new RelayObservation();
    const initial = white(30);
    expect(screen.update(initial, 30_100)?.focus?.pairs).toHaveLength(3);
    expect(screen.update(initial, 33_000)?.focus?.pairs).toEqual([]);
    expect(screen.update(initial, 33_200, false, true)?.focus).toBeUndefined();
    const blue = rankedField(33);
    expect(screen.update(blue, 35_300)?.focus?.pairs.map(p => p.opponent)).not.toContain("white");
    expect(screen.update(blue, 35_400, false, true)?.focus).toBeUndefined();
    expect(screen.update(white(35), 37_500)?.focus?.pairs).toEqual([]);
    expect(screen.update(white(36), 38_000)?.focus?.pairs).toEqual([]);
    expect(screen.update(white(37), 38_999)?.focus?.pairs).toHaveLength(3);
  });

  it("expires each pair on its own deadline even when the room holds the overall ranking", () => {
    const screen = new RelayObservation();
    const late = delayedField(35);
    const full = screen.update(late, 36_600)!;
    expect(full.multi?.ranks).toBeUndefined();
    expect(full.focus?.pairs).toHaveLength(2);
    expect(screen.deadline(late.relay!)).toBe(38_000);
    expect(screen.update(late, 37_999)).toBe(full);
    const partial = screen.update(late, 38_000)!;
    expect(partial.focus?.pairs.map(pair => pair.opponent)).toEqual(["white"]);
    expect(screen.deadline(late.relay!)).toBe(39_000);
    expect(screen.update(late, 38_200)).toBe(partial);
    expect(screen.update(late, 39_000)?.focus?.pairs).toEqual([]);
    expect(screen.deadline(late.relay!)).toBe(60_000);
    // Comparing at 37s is still two seconds behind for the previously
    // hidden pair. Only the 38s comparison is fresh enough to restore it.
    const recovered = screen.update(delayedField(37), 39_000)!;
    expect(recovered.focus?.pairs.map(pair => pair.opponent)).toEqual(["white"]);
    expect(screen.update(delayedField(38), 39_100)?.focus?.pairs).toHaveLength(2);
    expect(late.relay!.watch!.board.focus?.pairs).toHaveLength(2);
  });

  it.each([false, true])("accepts pairs on the exact local tick, timer first = %s", timerFirst => {
    for (const at of [37_999, 38_000, 38_001]) {
      const screen = new RelayObservation(), old = delayedField(35);
      screen.update(old, 36_200);
      if (timerFirst) screen.update(old, at);
      const pairs = screen.update(delayedField(36), at)?.focus?.pairs;
      expect(pairs?.some(pair => pair.opponent === "red")).toBe(at <= 38_000);
    }
  });

  it("leaves comparisons of two fixed totals visible until the leg ends", () => {
    const screen = new RelayObservation(), fixed = delayedField(35);
    const board = fixed.relay!.watch!.board;
    board.multi!.excluded = { blue: "withdrawn", red: "absent" };
    board.multi!.seconds.blue = board.multi!.seconds.red = 0;
    board.focus!.pairs[1] = { opponent: "red", second: 0, base: 0, other: 0, leader: "draw", gap: 0 };
    expect(screen.update(fixed, 59_999)?.focus?.pairs).toEqual([board.focus!.pairs[1]]);
    expect(screen.deadline(fixed.relay!)).toBe(60_000);
    expect(screen.update(fixed, 60_000)).toMatchObject({ phase: "collecting", focus: { pairs: [] } });
  });

  it("stops ranks, the nearest target and the shared call on one lagging viewer only", () => {
    const stop = vi.fn(), play = vi.fn(() => stop);
    const slow = new RelayObservation(play), other = new RelayObservation();
    const old = rankedField(30);
    const cue = { ...announce(old, 1), leaders: ["white" as const] };
    old.relay!.watch!.notice = cue;
    expect(slow.update(old, 31_000)?.focus?.target?.gap).toBe(50);
    expect(play).toHaveBeenCalledWith(cue);
    const hidden = slow.update(old, 33_000)!;
    expect(hidden.phase).toBe("stale");
    expect(hidden.multi?.ranks).toBeUndefined();
    expect(hidden.multi?.leaders).toBeUndefined();
    expect(hidden.focus?.target).toBeUndefined();
    expect(hidden.focus?.pairs).toEqual([]);
    expect(stop).toHaveBeenCalledOnce();
    const newer = rankedField(32);
    expect(other.update(newer, 34_000)?.multi?.ranks?.blue?.rank).toBe(2);
    expect(slow.update(newer, 34_000)?.multi?.ranks).toBeUndefined();
    expect(slow.update(rankedField(33), 34_001)?.focus?.target?.kind).toBe("catch");
  });

  it.each(["current", "expired", "changed"] as const)("rechecks an unseen common cue after changing focus (%s)", condition => {
    const stop = vi.fn(), play = vi.fn(() => stop);
    const screen = new RelayObservation(play);
    const first = white(30);
    first.relay!.watch!.notice = { ...announce(first, 1), leaders: ["white"] };
    screen.update(first, 30_100);
    screen.update(first, 30_990, false, true);
    expect(stop).toHaveBeenCalledOnce();
    const pending = white(31);
    const cue = { ...announce(pending, 2), leaders: ["white" as const], expiresAt: 31_500 };
    pending.relay!.watch!.notice = cue;
    screen.update(pending, 31_040, false, true);
    expect(screen.notice).toBeUndefined();
    expect(play).toHaveBeenCalledOnce();
    const ack = rankedField(31);
    ack.version++;
    ack.relay!.watch!.notice = cue;
    if (condition === "changed") ack.relay!.watch!.board.multi!.leaders = ["white", "blue"];
    const at = condition === "expired" ? 31_500 : 31_080;
    screen.update(ack, at);
    screen.update(ack, at + 1);
    expect(screen.notice).toEqual(condition === "current" ? cue : undefined);
    expect(play).toHaveBeenCalledTimes(condition === "current" ? 2 : 1);
  });

  it("does not re-announce a cancelled leader group or route a private comparison to the sink", () => {
    const stop = vi.fn(), play = vi.fn(() => stop);
    const screen = new RelayObservation(play);
    const first = rankedField(30);
    const cue = { ...announce(first, 1), leaders: ["white" as const] };
    first.relay!.watch!.notice = cue;
    screen.update(first, 30_200);
    const tied = rankedField(31);
    tied.relay!.watch!.board.multi!.leaders = ["white", "blue"];
    tied.relay!.watch!.notice = cue;
    screen.update(tied, 31_100);
    expect(stop).toHaveBeenCalledOnce();
    const back = rankedField(32);
    back.relay!.watch!.notice = cue;
    screen.update(back, 32_100);
    back.relay!.watch!.notice = { ...cue, id: "personal", version: 2, gap: 50, leader: "white" };
    screen.update(back, 32_200);
    expect(play).toHaveBeenCalledOnce();
    expect(screen.notice).toBeUndefined();
  });

  it("waits independently from the first leg clock, then drops confirmed pairs at the next start", () => {
    const screen = new RelayObservation(), confirmed = rankedField(30);
    const relay = confirmed.relay!;
    relay.leg = 2;
    const board = relay.watch!.board;
    board.phase = "confirmed";
    board.second = 0;
    board.focus!.pairs.forEach(p => { p.second = 0; });
    expect(screen.update(confirmed, 62_999)?.focus?.pairs).toHaveLength(3);
    const waiting = screen.update(confirmed, 63_000)!;
    expect(waiting.phase).toBe("waiting");
    expect(waiting.leg).toBe(2);
    expect(waiting.multi?.seconds).toEqual({ white: 0, blue: 0, red: 0, green: 0 });
    expect(waiting.multi?.ranks).toBeUndefined();
    expect(waiting.focus?.target).toBeUndefined();
    expect(waiting.focus?.pairs).toEqual([]);
    const silent = screen.update(confirmed, 66_000)!;
    expect(silent.phase).toBe("stale");
    expect(silent.focus?.pairs).toEqual([]);
    const behind = rankedField(1);
    behind.version = 40;
    behind.relay!.leg = behind.relay!.watch!.board.leg = 2;
    expect(screen.update(behind, 66_010)?.focus?.pairs).toEqual([]);
    const recent = rankedField(2);
    recent.version = 41;
    recent.relay!.leg = recent.relay!.watch!.board.leg = 2;
    expect(screen.update(recent, 66_011)?.focus?.pairs).toHaveLength(3);
  });
});
