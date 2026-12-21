import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEMP_LIFETIME, TEMP_PACKS } from "../../shared/room-live";
import { action, advance, openLobby, startRound, viewFor, type RoomState, type Viewer } from "./round";
import { closeAt, dayAt, LiveMeter, midnight, observeHttp, type LiveMeasure, type ObserveLive } from "./metrics";
import { TemporaryPractice } from "./temporary-practice";

const base = Date.parse("2026-12-21T23:59:00+09:00");
const pack = { id: "pack", title: "private", words: ["a", "b"].map(id => ({ id, reading: id, display: id })) };
const viewer = (key: string, owner = false): Viewer => ({
  owner, member: { id: "member-" + key, nickname: "private-" + key }, tab: "tab-" + key,
});
function setup(observer?: ObserveLive, kind: "regular" | "temporary" = "regular") {
  const events: LiveMeasure[] = [];
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (promise: Promise<unknown>) => pending.push(promise) };
  const meter = new LiveMeter(kind, ctx, observer ?? (async (_, batch) => { events.push(...batch); }));
  const state: RoomState = { version: 0 };
  openLobby(state, pack, base);
  meter.open(state, base);
  const id = state.round!.id;
  const flush = async (now: number, end = false) => {
    meter.flush(now, end);
    await Promise.all(pending);
  };
  return { meter, state, id, flush, events };
}

beforeEach(() => vi.useFakeTimers({ now: base }));
afterEach(() => { vi.useRealTimers(); });

describe("optional live measurements", () => {
  it("uses the game predicate, records readiness through later changes, never projects it or the identities", async () => {
    const { state, meter, id, flush, events } = setup();
    const host = viewer("0", true);
    const guests = [viewer("1"), viewer("2")];
    for (const v of [...guests, host]) action(state, id, v, "join", base);
    for (const v of guests) action(state, id, v, "ready", base + 1);
    meter.checkReady(state, base + 1);
    expect(state.series?.firstReady).toBeUndefined();
    action(state, id, host, "ready", base + 2);
    meter.checkReady(state, base + 2);
    action(state, id, host, "away", base + 3);
    meter.checkReady(state, base + 3);
    expect(state.series?.firstReady).toBe(base + 2);
    expect(JSON.stringify(viewFor(state, host))).not.toMatch(/series|firstReady/);
    meter.close(state, base + 61_000);
    meter.close(state, base + 62_000);
    await flush(base + 62_000);
    expect(events).toEqual([{ type: "open", day: dayAt(base), save: false },
      { type: "close", games: 0, ready: true, day: dayAt(base) + 1 }]);
  });

  it.each([0, 29_999, 30_000, 60_000, 180_000, 300_000, 600_000, 1_800_000])("uses half-open wait bins for %i ms", async ms => {
    const { state, meter, id, flush, events } = setup();
    const t = base + ms;
    for (const guest of [viewer("1"), viewer("2")]) {
      action(state, id, guest, "join", t);
      action(state, id, guest, "ready", t);
    }
    meter.checkReady(state, t);
    startRound(state, id, pack, t);
    meter.start(state, t);
    await flush(t);
    expect(events[1]).toMatchObject({ type: "start", seats: 2, readyWait: 0,
      wait: [30, 60, 180, 300, 600, 1800].filter(n => ms >= n * 1000).length });
  });

  it("uses acceptance day at midnight, includes every receipt and discounts only withdrawals in a sample", async () => {
    const { state, meter, id, flush, events } = setup();
    const t = base + 58000;
    for (const v of ["1", "2", "3", "4"].map(k => viewer(k))) {
      action(state, id, v, "join", t);
      action(state, id, v, "ready", t);
    }
    meter.checkReady(state, t);
    startRound(state, id, pack, t);
    meter.start(state, t);
    if (state.round?.kind !== "game") throw new Error("expected game");
    const [a, b, c] = state.round.players;
    c.receipt = "withdrawn";
    meter.sample(state, t + 2000);
    meter.sample(state, t + 3000);
    a.receipt = "accepted";
    b.receipt = "empty";
    advance(state, t + 69000, (_, game) => meter.reveal(game));
    meter.close(state, t + 69000);
    await flush(t + 69000);
    const day = dayAt(t);
    expect(events).toMatchObject([
      { type: "open" }, { type: "start", day, wait: 1, readyWait: 0 },
      { type: "sample", at: t + 2000, phase: "game", players: 3 },
      { type: "reveal", day, seats: 4, accepted: 1, empty: 1, withdrawn: 1, missing: 1 },
      { type: "close", day: day + 1, games: 1 },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/nickname|member-|tab-|private|pack|score/i);
  });

  it("skips new and restarted instances, late frames, and never schedules extra timers", async () => {
    const { meter, state, events, flush } = setup();
    meter.sample(state, base);
    meter.sample(state, base + 40_000);
    meter.sample(state, base + 69_999);
    meter.sample(state, base + 69_999);
    vi.setSystemTime(base + 61_000);
    const second = setup();
    second.meter.sample(state, base + 62_000);
    await second.flush(base + 62_000);
    await flush(base + 70_000);
    expect(events.filter(e => e.type === "sample")).toEqual([{ type: "sample", at: base + 60_000, phase: "lobby", players: 0 }]);
    expect(second.events.filter(e => e.type === "sample")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([0, 1, 9999, 10_000])("includes a newly opened lobby in a pre-existing regular room at +%i ms", async ms => {
    const at = base + 30_000;
    for (const kind of ["regular", "temporary"] as const) {
      const events: LiveMeasure[] = [];
      const meter = new LiveMeter(kind, { waitUntil() {} }, async (_, batch) => { events.push(...batch); });
      const state: RoomState = { version: 0 };
      openLobby(state, pack, at + ms);
      meter.open(state, at + ms);
      meter.sample(state, at + ms);
      meter.sample(state, at + ms);
      meter.flush(at + ms);
      await Promise.resolve();
      expect(events.filter(e => e.type === "sample")).toHaveLength(kind === "regular" && ms < 10_000 ? 1 : 0);
    }
  });

  it("erases idle reconnect markers after 30 seconds, on a match, or on room closure", async () => {
    const { meter, flush, events } = setup();
    meter.cut({} as WebSocket, viewer("first"), base);
    await flush(base);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(meter["pending"]).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(meter["pending"]).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(events.map(e => e.type)).toEqual(["open", "quality"]);
    for (const ending of ["match", "shutdown"]) {
      meter.cut({} as WebSocket, viewer("other"), Date.now());
      if (ending === "match") meter.connected(viewer("other"), Date.now());
      else await flush(Date.now(), true);
      expect(vi.getTimerCount()).toBe(0);
      expect(meter["pending"]).toEqual([]);
    }
  });

  it("preserves the first ready time when an unready host leaves and a participant moves tabs", async () => {
    const { state, meter, id, events, flush } = setup();
    const host = viewer("0", true);
    const guests = [viewer("1"), viewer("2")];
    for (const v of [host, ...guests]) action(state, id, v, "join", base);
    for (const v of guests) action(state, id, v, "ready", base + 1);
    meter.checkReady(state, base + 1);
    expect(state.series?.firstReady).toBeUndefined();
    const version = state.round?.kind === "lobby" ? state.round.seats[0].seatVersion : undefined;
    action(state, id, host, "leave", base + 2, version);
    meter.checkReady(state, base + 2);
    const other = { ...guests[0], tab: "replacement" };
    action(state, id, other, "transfer", base + 3);
    meter.checkReady(state, base + 3);
    action(state, id, other, "ready", base + 4);
    meter.checkReady(state, base + 4);
    expect(state.series?.firstReady).toBe(base + 2);
    expect(startRound(state, id, pack, base + 30_002)).toBeUndefined();
    meter.start(state, base + 30_002);
    await flush(base + 30_002);
    expect(events[1]).toMatchObject({ type: "start", seats: 2, readyWait: 1 });
  });

  it("counts one cut per socket and matches only the same authenticated tab up to 30 seconds later", async () => {
    const { meter, events, flush, state } = setup();
    const v = viewer("x");
    const ws = {} as WebSocket;
    meter.cut(ws, v, base + 58_000);
    meter.cut(ws, v, base + 58_001);
    meter.connected({ ...v, tab: "other" }, base + 59_000);
    meter.connected({ ...v, owner: true }, base + 59_000);
    meter.connected(v, base + 88_000);
    meter.connected(v, base + 88_000);
    meter.cut({} as WebSocket, v, base + 90_000);
    meter.connected(v, base + 120_001);
    meter.cut({} as WebSocket, v, base + 121_000);
    meter.close(state, base + 121_001);
    await flush(base + 121_001, true);
    meter.connected(v, base + 121_002);
    await flush(base + 121_002);
    const quality = events.filter(e => e.type === "quality");
    expect(quality.filter(e => e.reason === "back")).toEqual([{ type: "quality", reason: "back", count: 1, day: dayAt(base) + 1 }]);
    expect(quality.filter(e => e.reason === "cut").map(e => e.count)).toEqual([1, 2]);
  });

  it("keeps connection state across recruitment ends and drains only at room closure", async () => {
    const { meter, events, flush, state } = setup();
    const v = viewer("x");
    meter.cut({} as WebSocket, v, base);
    await flush(base);
    meter.cut({} as WebSocket, viewer("other"), base + 1);
    meter.close(state, base + 2);
    meter.open(state, base + 3);
    meter.close(state, base + 4);
    meter.connected(v, base + 5);
    await flush(base + 5);
    const cuts = () => events.filter(e => e.type === "quality" && e.reason === "cut");
    expect(cuts()).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "quality", reason: "back", count: 1 });
    await flush(base + 6, true);
    expect(cuts()).toHaveLength(2);
  });

  it.each([30, 120, 180])("uses the window in force when a refusal was observed (%i min)", async minutes => {
    const sent: LiveMeasure[] = [];
    const observer: ObserveLive = async (_, batch) => { sent.push(...batch); };
    observer.minutesForDay = () => minutes;
    const { meter, flush } = setup(observer);
    const end = closeAt(dayAt(base), minutes);
    for (const key of ["tabs", "network"] as const) meter.count(key, base);
    await flush(base);
    meter.count("tabs", base + 1);
    observer.minutesForDay = () => 120;
    await flush(end - 1);
    meter.count("network", base + 1);
    await flush(end);
    expect(sent.filter(e => e.type === "quality").map(e => e.reason)).toEqual(["tabs", "network", "tabs"]);
  });

  it.each([[120, 30], [30, 120]])("uses the previous day for late timeouts after %i to %i minute cutover", async (old, current) => {
    const sent: LiveMeasure[] = [];
    const oldDay = dayAt(base), discovery = midnight(oldDay + 1) + 90 * 60_000;
    vi.setSystemTime(discovery);
    const observer: ObserveLive = async (_, batch) => { sent.push(...batch); };
    observer.minutesForDay = day => day === oldDay ? old : current;
    const { meter, flush } = setup(observer);
    meter.cut({} as WebSocket, viewer("a"), discovery, base);
    meter.cut({} as WebSocket, viewer("b"), discovery, discovery);
    await flush(discovery);
    expect(sent.filter(e => e.type === "quality").map(e => e.day)).toEqual(
      old === 120 ? [oldDay, oldDay + 1] : [oldDay + 1]);
  });

  it("anchors confirmed temporary creation and the first wait to one instant across midnight", async () => {
    const events: LiveMeasure[] = [];
    const observe: ObserveLive = async (_, batch) => { events.push(...batch); };
    const opened = midnight(dayAt(base) + 1) + 1000;
    observeHttp({ waitUntil: () => {} }, observe, "temporary", "open", opened);
    const { meter, state, id, flush } = setup(observe, "temporary");
    meter.confirm(state, opened);
    meter.confirm(state, opened + 2_000);
    const start = opened + 31_000;
    for (const v of [viewer("A"), viewer("B")]) {
      action(state, id, v, "join", start);
      action(state, id, v, "ready", start);
    }
    meter.checkReady(state, start);
    startRound(state, id, pack, start);
    meter.start(state, start);
    await flush(start);
    expect(events[0]).toMatchObject({ type: "open", day: dayAt(opened) });
    expect(events.at(-1)).toMatchObject({ type: "start", day: dayAt(start), wait: 1 });
  });

  it("coalesces bursts per reason without moving counts across midnight, and discards expired remainders", async () => {
    const { meter, events, flush } = setup();
    const t = midnight(dayAt(base) + 1) - 5_000;
    meter.count("ticket", t);
    await flush(t);
    for (let i = 0; i < 20; i++) meter.count("ticket", t + i);
    meter.count("tabs", t + 1);
    await flush(t + 2);
    meter.count("ticket", t + 5000);
    await flush(t + 5000);
    await flush(t + 9999);
    expect(events.filter(e => e.type === "quality")).toHaveLength(3);
    await flush(t + 10000);
    expect(events.at(-1)).toEqual({ type: "quality", day: dayAt(t), reason: "ticket", count: 20 });
    meter.count("full", t + 10001);
    await flush(t + 10001);
    meter.count("full", t + 10002);
    await flush(closeAt(dayAt(t) + 1), true);
    expect(events.filter(e => e.type === "quality" && e.reason === "full")).toHaveLength(1);
  });

  it("keeps temporary names local, including a retry or later change of host", async () => {
    const { meter, events, flush } = setup();
    const room = new TemporaryPractice(TEMP_PACKS[0].id, base, base + TEMP_LIFETIME, meter);
    const id = room.state.round!.id;
    const guest = room.viewer("private", "secret", false);
    expect(room.join(guest, id, undefined, base)).toBeTruthy();
    expect(room.join(guest, id, "甲", base)).toBeUndefined();
    expect(room.join(guest, id, "甲", base)).toBeUndefined();
    expect(room.join(room.viewer("host", "other", true), id, "乙", base)).toBeUndefined();
    expect(room.join(room.viewer("host", "other", false), id, "乙", base)).toBeUndefined();
    await flush(base);
    expect(events.filter(e => e.type === "invite")).toEqual([{ type: "invite", day: dayAt(base) }]);
  });

  it("does not block or retry after either an exception or an ambiguous delivery", async () => {
    for (const send of [vi.fn(() => { throw new Error("stopped"); }), vi.fn(async () => { throw new Error("uncertain"); })]) {
      const { flush, state } = setup(send);
      await flush(base);
      await flush(base + 1);
      expect(state.round?.kind).toBe("lobby");
      expect(send).toHaveBeenCalledTimes(1);
    }
  });
});
