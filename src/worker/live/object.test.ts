import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveHistory, LivePack, LiveServerMessage } from "../../shared/room-live";
import { connectionLimit, makeHandshakeSpace, type Connection } from "./connections";
import { dayAt, midnight, type LiveMeasure, type ObserveLive } from "./metrics";
import { RoomLive, type LiveCommand } from "./object";
import { action, openLobby, startRound, type RoomState, type Viewer } from "./round";
import { saveRound, readHistory } from "./history";
import { sqliteFixture } from "./storage.test-helper";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; }
  },
}));

const base = Date.UTC(2026, 11, 20, 12);
const session = { key: "first-session", expires: base + 60000 };
const owner: Viewer = { tab: "host", owner: true, session };
const member = (id: string): Viewer => ({ owner: false, tab: "tab-" + id, member: { id, nickname: "部員" + id } });
const pack: LivePack = { id: "P", title: "アルファベット",
  words: ["a", "b"].map(id => ({ id, display: id, reading: id })) };

function fakeSocket(viewer?: Viewer, since = base) {
  let data: Connection = { since, viewer, expires: since + 8000, messages: 0, pings: 0 };
  const messages: LiveServerMessage[] = [];
  const ws = {
    readyState: 1,
    send(text: string) { messages.push(JSON.parse(text)); },
    serializeAttachment(value: Connection) { data = structuredClone(value); },
    deserializeAttachment() { return structuredClone(data); },
    close: vi.fn((_code: number) => { ws.readyState = 3; }),
  };
  return { ws: ws as unknown as WebSocket, messages, close: ws.close };
}

function fixture(initial: RoomState = { version: 0 }, sql?: SqlStorage, observeLive?: ObserveLive) {
  const values = new Map<string, unknown>([["state", initial], ["room", "R"]]);
  const kv = {
    get: (key: string) => structuredClone(values.get(key)),
    put: (key: string, value: unknown) => values.set(key, structuredClone(value)),
    delete: (key: string) => values.delete(key),
  };
  const state = () => kv.get("state") as RoomState;
  const pending: Promise<unknown>[] = [];
  const sockets: WebSocket[] = [];
  const add = (viewer?: Viewer) => {
    const peer = fakeSocket(viewer, Date.now());
    sockets.push(peer.ws);
    return peer;
  };
  const storage = { kv, sql, setAlarm: vi.fn(async (_at: number) => {}), deleteAlarm: vi.fn(async () => {}) };
  const ctx = {
    storage, getWebSockets: () => sockets, acceptWebSocket: (ws: WebSocket) => sockets.push(ws),
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    waitUntil: (p: Promise<unknown>) => pending.push(p),
  } as unknown as DurableObjectState;
  const all = vi.fn(async () => ({ results: pack.words.map(w => ({ ...w, title: pack.title })) }));
  const first = vi.fn(async (): Promise<{ id: string } | null> => ({ id: "R" }));
  const DB = { prepare: () => ({ bind: () => ({ all, first }) }) };
  const load = (paused = false) => new RoomLive(ctx, { DB, liveMeasuresPaused: paused, observeLive: paused ? undefined : observeLive } as never);
  let object = load();
  const reload = (paused = false) => { object = load(paused); };
  const upgrade = () => object.fetch(new Request("https://live.internal/", { headers: { Upgrade: "websocket" } }));
  const flush = async () => { while (pending.length) await pending.shift(); };
  const command = async (body: LiveCommand, readMs = 0) => {
    const request = new Request("https://live.internal/command", { method: "POST", body: JSON.stringify(body) });
    if (readMs) vi.spyOn(request, "json").mockImplementation(async () => {
      vi.setSystemTime(Date.now() + readMs);
      return body;
    });
    return object.fetch(request);
  };
  const issue = async (viewer: Viewer) => {
    const response = await command({ op: "ticket", viewer });
    expect(response.status).toBe(200);
    return (await response.json<{ ticket: string }>()).ticket;
  };
  const message = (ws: WebSocket, input: object) => object.webSocketMessage(ws, JSON.stringify(input));
  const socketError = (ws: WebSocket) => object.webSocketError(ws);
  const wake = async (time: number) => {
    vi.setSystemTime(time);
    await object.alarm();
    await flush();
  };
  const disconnect = (ws: WebSocket, code = 1000, clean = true) => {
    ws.close();
    object.webSocketClose(ws, code, "", clean);
  };
  const serialize = () => {
    let tail = Promise.resolve();
    ctx.blockConcurrencyWhile = callback => {
      const next = tail.then(callback);
      tail = next.then(() => {}, () => {});
      return next;
    };
  };
  return { state, storage, kv, all, first, add, command, issue, message, reload, wake, flush, disconnect, socketError, serialize, upgrade };
}

beforeEach(() => {
  vi.useFakeTimers({ now: base });
  vi.stubGlobal("WebSocket", { OPEN: 1 });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function readyHost() {
  const f = fixture();
  const viewer = { ...owner, member: member("A").member };
  await f.command({ op: "create", viewer, roomId: "R", version: 0, pack });
  const id = f.state().round!.id;
  const host = f.add();
  const ping = (sent: number) => f.message(host.ws, { type: "ping", sent });
  await f.message(host.ws, { type: "auth", ticket: await f.issue(viewer) });
  expect(f.first).toHaveBeenCalledTimes(1);
  await f.message(host.ws, { type: "join", id });
  expect(f.first).toHaveBeenCalledTimes(2); // The seat has its own authorization.
  for (let n = 0; n < 3; n++) await ping(n);
  await f.message(host.ws, { type: "ready", id });
  expect(host.messages.at(-1)).toMatchObject({ view: { round: { ready: true } } });
  return { f, host, ping };
}

describe("normal room history", () => {
  function pending(saveHistory: boolean) {
    const initial: RoomState = { version: 0 };
    openLobby(initial, pack, base, { saveHistory });
    const id = initial.round!.id;
    for (const person of [member("A"), member("B")]) {
      action(initial, id, person, "join", base);
      action(initial, id, person, "ready", base);
    }
    startRound(initial, id, pack, base);
    if (initial.round?.kind !== "game") throw new Error("start failed");
    initial.round.players[0].receipt = "accepted";
    initial.round.players[0].score = { score: 10, correctKeys: 1, accuracy: 100 };
    initial.round.players[1].receipt = "withdrawn";
    return initial;
  }

  it("keeps the default off, including after rematch", async () => {
    const f = fixture(pending(false));
    await f.wake(base + 69000);
    expect(f.state().round?.saveHistory).toBe(false);
    expect(f.kv.get("hasHistory")).toBeUndefined();
    expect(await (await f.command({ op: "history", viewer: member("A") })).json()).toEqual({ results: [] });
    const admin = { ...owner, session: { ...session, expires: base + 9_000_000 } };
    expect(await (await f.command({ op: "history", viewer: admin })).json()).toEqual({ results: [] });
    expect((await f.command({ op: "history", viewer: owner })).status).toBe(401); // Expired login.
  });

  it("commits at reveal, carries an opt-in through rematches and never sends member IDs or tab secrets", async () => {
    const { sql, database } = sqliteFixture();
    const f = fixture(pending(true), sql);
    const admin = { ...owner, session: { ...session, expires: base + 9_000_000 } };
    const read = async (viewer: Viewer) => (await f.command({ op: "history", viewer })).json<LiveHistory>();
    try {
      await f.wake(base + 65000);
      expect((await read(admin)).results).toHaveLength(0);
      await f.wake(base + 69000);
      expect(f.state().round?.saveHistory).toBe(true);
      expect((await read(admin)).results).toHaveLength(1);
      const first = (await read(member("A"))).results[0];
      expect(first.rows).toEqual([{ name: "部員A", me: true, rank: 1, score: 10, correctKeys: 1, accuracy: 100 }]);
      expect((await read(member("B"))).results[0].receipt).toBe("withdrawn");
      expect((await read(member("C"))).results).toEqual([]);
      expect(JSON.stringify(first)).not.toMatch(/memberId|seatVersion|tab-|部員B/);
      expect(sql.exec("SELECT data FROM live_results").one().data).not.toMatch(/tab-|seatVersion|reopen|wordLogs/);
      await f.command({ op: "close", id: f.state().round!.id, viewer: admin });
      f.reload();
      await f.wake(base + 700000);
      expect(f.state().result).toBeUndefined();
      expect((await read(member("A"))).results[0]).toEqual(first);
      await f.command({ op: "create", viewer: admin, version: f.state().version, roomId: "R", pack });
      expect(f.state().round?.saveHistory).toBe(false);
      await f.command({ op: "delete" });
      expect(sql.exec("SELECT name FROM sqlite_master WHERE name LIKE 'live_%'").toArray()).toEqual([]);
      expect((await f.command({ op: "history", viewer: admin })).status).toBe(410);
    } finally { database.close(); }
  });

  it("archives exactly once even when a late wake crosses both reveal and expiry", async () => {
    const { sql, database } = sqliteFixture();
    const f = fixture(pending(true), sql);
    try {
      await f.wake(base + 900000);
      f.reload();
      await f.wake(base + 950000);
      expect(f.state().result).toBeUndefined();
      expect(sql.exec("SELECT count(*) AS n FROM live_results").one().n).toBe(1);
    } finally { database.close(); }
  });

  it("paginates only visible rounds, newest first, without double counting a replay", () => {
    const { sql, database } = sqliteFixture();
    const f = fixture({ version: 0 }, sql);
    const storage = f.storage as unknown as DurableObjectStorage;
    try {
      for (let n = 0; n < 25; n++) {
        const result = { id: "r" + n, number: n, packId: "preset", title: "title", revealedAt: base + n,
          saveHistory: true, players: [{ name: "x", memberId: n % 2 ? "B" : "A" }] };
        saveRound(storage, result);
        saveRound(storage, result);
      }
      const first = readHistory(storage, member("A"));
      const second = readHistory(storage, member("A"), first.before);
      expect(first.results.map(r => r.number)).toEqual([24, 22, 20, 18, 16, 14, 12, 10, 8, 6]);
      expect(second.results.map(r => r.number)).toEqual([4, 2, 0]);
      expect(second.before).toBeUndefined();
    } finally { database.close(); }
  });
});

describe("normal live observation from committed transitions", () => {
  const admin = { ...owner, session: { ...session, expires: base + 9_000_000 } };
  function observed() {
    const events: LiveMeasure[] = [];
    const f = fixture(undefined, undefined, async (scope, batch) => {
      expect(scope).toBe("regular");
      events.push(...batch);
    });
    const create = async (saveHistory = false) => {
      const response = await f.command({ op: "create", viewer: admin, roomId: "R", version: f.state().version, pack, saveHistory });
      expect(response.status).toBe(200);
      expect(await response.text()).not.toMatch(/series|firstReady/);
    };
    const begin = async (readMs = 0) => {
      const id = f.state().round!.id;
      for (const person of ["A", "B"]) {
        const peer = f.add();
        await f.message(peer.ws, { type: "auth", ticket: await f.issue(member(person)) });
        await f.message(peer.ws, { type: "join", id });
        for (let i = 0; i < 3; i++) await f.message(peer.ws, { type: "ping", sent: i });
        await f.message(peer.ws, { type: "ready", id });
      }
      expect((await f.command({ op: "start", viewer: admin, id }, readMs)).status).toBe(200);
      expect((await f.command({ op: "start", viewer: admin, id })).status).toBe(409);
    };
    return { ...f, events, create, begin };
  }

  it.each([true, false])("marks a paused series once on the day it ends after recovery (opened before pause=%s)", async before => {
    const day = dayAt(base), at = midnight(day);
    vi.setSystemTime(at - 45_000);
    const f = observed();
    if (before) await f.create();
    f.reload(true);
    if (!before) await f.create();
    const peer = f.add(member("visitor"));
    await f.message(peer.ws, { type: "join", id: f.state().round!.id });
    await f.flush();
    expect(f.state().interruptedSeries).toBe("waiting");
    expect(f.state().series).toBeUndefined();
    expect(f.events.filter(e => e.type === "open")).toHaveLength(Number(before));
    f.events.length = 0;
    f.reload();
    vi.setSystemTime(at + 1_000);
    await f.begin();
    f.reload();
    await f.wake(at + 70_000);
    await f.command({ op: "close", id: f.state().round!.id, viewer: admin });
    f.reload();
    await f.wake(at + 75_000);
    expect(f.state().interruptedSeries).toBeUndefined();
    const counted = f.events.filter(e => !["sample", "quality"].includes(e.type));
    expect(counted).toMatchObject([
      { type: "start", day, first: true, seats: 2 }, { type: "reveal", day, seats: 2 }, { type: "untrackedClose", day },
    ]);
    expect(counted[0]).not.toHaveProperty("wait");
    expect(counted[0]).not.toHaveProperty("readyWait");
  });

  it.each(["lobby", "game"])("observes only new rounds when enabled during an existing %s", async phase => {
    const f = observed();
    await f.create();
    if (phase === "game") await f.begin();
    await f.flush();
    f.events.length = 0;
    const existing = f.state();
    delete existing.series;
    if (existing.round?.kind === "game") delete existing.round.measuredStart;
    f.kv.put("state", existing);
    f.reload();
    await f.wake(base + 30_000);
    expect(f.events.filter(e => e.type === "sample")).toMatchObject([{ phase }]);
    if (phase === "game") await f.wake(base + 69_000);
    await f.begin();
    f.reload();
    await f.wake(Date.now() + 69_000);
    await f.command({ op: "close", id: f.state().round!.id, viewer: admin });
    await f.flush();
    const counted = f.events.filter(e => !["sample", "quality"].includes(e.type));
    expect(counted).toMatchObject([{ type: "start", seats: 2 }, { type: "reveal", missing: 2 }]);
    expect(counted[0]).not.toHaveProperty("wait");
  });

  it.each([120_000, 600_000])("closes a never-started series once at the %i ms deadline", async elapsed => {
    const f = observed();
    await f.create();
    if (elapsed === 600_000) {
      const host = f.add(admin);
      for (let t = 5000; t < elapsed; t += 5000) {
        vi.setSystemTime(base + t);
        await f.message(host.ws, { type: "ping", sent: t });
      }
    }
    await f.wake(base + elapsed - 1);
    expect(f.state().series).toBeDefined();
    expect(f.events.some(e => e.type === "close")).toBe(false);
    await f.wake(base + elapsed);
    f.reload();
    await f.wake(base + elapsed + 9999);
    expect(f.state().series).toBeUndefined();
    expect(f.events.filter(e => e.type === "close")).toMatchObject([{ games: 0, ready: false }]);
  });

  it("confirms both the reveal and the end of recruitment on one delayed alarm", async () => {
    const f = observed();
    await f.create();
    await f.begin();
    f.reload();
    await f.wake(base + 900_000);
    f.reload();
    await f.wake(base + 950_000);
    expect(f.state().round).toBeUndefined();
    expect(f.state().result).toBeUndefined();
    expect(f.events.filter(e => e.type === "reveal" || e.type === "close")).toMatchObject([
      { type: "reveal", seats: 2, missing: 2 },
      { type: "close", games: 1, ready: true },
    ]);
  });

  it("gives everyone four seconds after reading a delayed start command", async () => {
    const f = observed();
    await f.create();
    await f.begin(850);
    expect(f.state().round).toMatchObject({ kind: "game", startsAt: base + 4850 });
  });

  it("returns the start command without waiting for its observation or the opening observation", async () => {
    const observed: LiveMeasure[] = [];
    let release!: () => void;
    const delivery = new Promise<void>(resolve => { release = resolve; });
    const f = fixture(undefined, undefined, async (_, batch) => {
      await delivery;
      observed.push(...batch);
    });
    expect((await f.command({ op: "create", viewer: admin, roomId: "R", version: 0, pack })).status).toBe(200);
    const id = f.state().round!.id;
    for (const person of ["A", "B"]) {
      const peer = f.add();
      await f.message(peer.ws, { type: "auth", ticket: await f.issue(member(person)) });
      await f.message(peer.ws, { type: "join", id });
      for (let i = 0; i < 3; i++) await f.message(peer.ws, { type: "ping", sent: i });
      await f.message(peer.ws, { type: "ready", id });
    }
    expect((await f.command({ op: "start", viewer: admin, id })).status).toBe(200);
    expect(f.state().round).toMatchObject({ kind: "game", startsAt: base + 4000 });
    expect(observed).toEqual([]);
    release();
    await f.flush();
    expect(observed.map(e => e.type)).toEqual(["open", "start"]);
  });

  it("does not sample a lobby while the next pack is still loading", async () => {
    const f = observed();
    await f.create();
    await f.begin();
    f.all.mockRejectedValueOnce(new Error("delayed read"));
    // The first request after the reveal deadline lands at a sample boundary.
    await f.wake(base + 90_000);
    expect(f.state().result?.reopen).toBe(true);
    expect(f.state().round).toBeUndefined();
    expect(f.events.some(e => e.type === "sample" && e.at === base + 90_000)).toBe(false);
    await f.wake(base + 91_000);
    await f.wake(base + 120_000);
    expect(f.events.filter(e => e.type === "sample")).toMatchObject([
      { phase: "lobby", at: base + 120_000, players: 0 },
    ]);
    expect(f.events.filter(e => e.type === "open")).toHaveLength(1);
  });

  it("preserves one series across retries, repeated alarms, restarts and a rematch", async () => {
    const f = observed();
    await f.create();
    await f.begin();
    expect(f.state().series?.games).toBe(1);
    f.reload();
    await f.wake(base + 69000);
    await f.wake(base + 69000);
    expect(f.state().series?.games).toBe(1);
    await f.begin();
    f.reload();
    await f.wake(base + 138000);
    await f.command({ op: "close", id: f.state().round!.id, viewer: admin });
    f.reload();
    await f.wake(base + 140000);
    const events = f.events.filter(e => !["quality", "sample"].includes(e.type));
    expect(events).toMatchObject([
      { type: "open", save: false }, { type: "start", wait: 0, readyWait: 0 },
      { type: "reveal", seats: 2, missing: 2 }, { type: "start", seats: 2 },
      { type: "reveal", seats: 2, missing: 2 }, { type: "close", games: 2, ready: true },
    ]);
    expect(events[3]).not.toHaveProperty("wait");
    expect(f.state().series).toBeUndefined();
    expect(JSON.stringify(events)).not.toMatch(/teacher|部員|tab-|session|pack/);
  });

  it("does not close during a deletion pause and counts opt-in even before any start", async () => {
    const f = observed();
    await f.create(true);
    await f.command({ op: "pause", roomId: "R", operation: "test", deadline: base + 3000 });
    await f.command({ op: "reconcile", operation: "test" });
    await f.flush();
    expect(f.events).toEqual([{ type: "open", day: dayAt(base), save: true }]);
    await f.command({ op: "delete" });
    await f.command({ op: "delete" });
    await f.flush();
    expect(f.events.slice(1)).toEqual([{ type: "close", day: dayAt(base), games: 0, ready: false }]);
  });

  it.each(["no pack", "expired"])("ends a failed automatic reopen once (%s)", async cause => {
    const f = observed();
    await f.create();
    await f.begin();
    if (cause === "no pack") f.all.mockResolvedValueOnce({ results: [] });
    else f.all.mockRejectedValueOnce(new Error("unavailable"));
    await f.wake(base + 69000);
    expect(f.events.filter(e => e.type === "close")).toHaveLength(cause === "expired" ? 0 : 1);
    await f.wake(base + 700000);
    f.reload();
    await f.wake(base + 800000);
    expect(f.events.filter(e => e.type === "close")).toMatchObject([{ games: 1 }]);
  });

  it("does not classify a pending reopen as a terminal failure and closes on permanent failure", async () => {
    const f = observed();
    await f.create();
    await f.begin();
    f.all.mockRejectedValue(new Error("temporary"));
    for (let i = 0; i < 3; i++) {
      await f.wake(base + 69000 + i * 10000);
      expect(f.events.filter(e => e.type === "close")).toHaveLength(0);
    }
    await f.wake(base + 99000);
    await f.wake(base + 900000);
    expect(f.events.filter(e => e.type === "close")).toMatchObject([{ games: 1 }]);
  });

  it("closes the previous series when a new explicit recruitment is confirmed before automatic reopen", async () => {
    const f = observed();
    await f.create();
    await f.begin();
    f.all.mockRejectedValueOnce(new Error("deferred"));
    await f.wake(base + 69000);
    await f.create();
    await f.wake(base + 189000);
    expect(f.events.filter(e => e.type === "close" || e.type === "open")).toMatchObject([
      { type: "open" }, { type: "close", games: 1 }, { type: "open" }, { type: "close", games: 0 },
    ]);
  });

  it.each([[1005, false, 0], [1000, true, 8000]] as const)(
    "counts an interrupted or already expired close before the alarm (%i, %s, %i)", async (code, clean, ms) => {
      const f = observed();
      await f.create();
      const old = f.add(member("A"));
      vi.setSystemTime(base + ms);
      f.disconnect(old.ws, code, clean);
      await f.command({ op: "close", id: f.state().round!.id, viewer: admin });
      const next = f.add();
      await f.message(next.ws, { type: "auth", ticket: await f.issue(member("A")) });
      await f.flush();
      expect(f.events.filter(e => e.type === "quality")).toMatchObject([
        { reason: "cut", count: 1 }, { reason: "back", count: 1 },
      ]);
    });

  it.each([["alarm", 30_000], ["alarm", 30_001], ["close", 30_000], ["close", 30_001]] as const)(
    "uses the original missed heartbeat for a late %s and a reconnect %i ms later", async (path, delta) => {
      const expiry = Date.parse("2026-12-20T23:59:59.900+09:00");
      vi.setSystemTime(expiry - 8_000);
      const f = observed();
      const old = f.add(member("A"));
      if (path === "alarm") await f.wake(expiry + 200);
      else {
        vi.setSystemTime(expiry + 200);
        f.disconnect(old.ws);
      }
      vi.setSystemTime(expiry + delta);
      const next = f.add();
      await f.message(next.ws, { type: "auth", ticket: await f.issue(member("A")) });
      await f.flush();
      expect(f.events.filter(e => e.type === "quality")).toMatchObject([
        { day: dayAt(expiry), reason: "cut", count: 1 },
        ...(delta <= 30_000 ? [{ day: dayAt(expiry + delta), reason: "back", count: 1 }] : []),
      ]);
    });

  it("does not count a second close for a failed socket after hibernation", async () => {
    const f = observed();
    await f.create();
    const peer = f.add(member("A"));
    f.socketError(peer.ws);
    await f.flush();
    f.reload();
    f.disconnect(peer.ws, 1006, false);
    await f.flush();
    expect(f.events.filter(e => e.type === "quality")).toMatchObject([{ reason: "cut", count: 1 }]);
  });

  it("distinguishes ordinary tab replacement, ticket, socket and tab limits at the object", async () => {
    const f = observed();
    await f.create();
    const peer = f.add(member("A"));
    const next = f.add();
    await f.message(next.ws, { type: "auth", ticket: await f.issue(member("A")) });
    expect(peer.close).toHaveBeenCalledWith(4002, "reconnected");
    f.disconnect(peer.ws, 4002);
    for (const tab of ["2", "3", "4"]) f.add({ ...member("A"), tab });
    const extra = f.add();
    await f.message(extra.ws, { type: "auth", ticket: await f.issue({ ...member("A"), tab: "5" }) });
    expect(extra.close).toHaveBeenCalledWith(4005, "tabs");
    for (let i = 0; i < 55; i++) f.add(member(String(i)));
    const spectator = f.add();
    await f.message(spectator.ws, { type: "auth", ticket: await f.issue(member("next")) });
    expect(spectator.close).toHaveBeenCalledWith(4005, "busy");
    for (let i = 0; i < 79; i++) await f.issue(member(String(i)));
    expect((await f.command({ op: "ticket", viewer: member("last") })).status).toBe(429);
    await f.flush();
    expect(f.events.filter(e => e.type === "quality")).toMatchObject([
      { reason: "tabs", count: 1 }, { reason: "socket", count: 1 }, { reason: "ticket", count: 1 },
    ]);
  });

  it("separates a full roster from a queue of 32 pending handshakes", async () => {
    const f = observed();
    await f.create();
    const id = f.state().round!.id;
    for (let i = 0; i < 21; i++) {
      const peer = f.add();
      await f.message(peer.ws, { type: "auth", ticket: await f.issue(member(String(i))) });
      await f.message(peer.ws, { type: "join", id });
    }
    expect(f.state().round).toMatchObject({ kind: "lobby", seats: { length: 20 } });
    // Node does not accept the Workers-specific 101 response.
    vi.stubGlobal("Response", class extends Response {
      constructor() { super(null, { status: 200 }); }
    });
    vi.stubGlobal("WebSocketPair", class { 0 = fakeSocket().ws; 1 = fakeSocket().ws; });
    const waiting = f.add();
    for (let i = 0; i < 31; i++) await f.upgrade();
    expect(waiting.close).not.toHaveBeenCalled();
    await f.upgrade();
    expect(waiting.close).toHaveBeenCalledWith(4005, "busy");
    await f.flush();
    expect(f.events.filter(e => e.type === "quality")).toMatchObject([
      { reason: "full", count: 1 }, { reason: "socket", count: 1 },
    ]);
  });

  it("excludes duplicate authentication from disconnects and returns", async () => {
    const f = observed();
    await f.create();
    const viewer = member("A");
    const peer = f.add(viewer);
    const ticket = await f.issue(viewer);
    await f.message(peer.ws, { type: "auth", ticket });
    expect(peer.close).toHaveBeenCalledWith(4001, "unauthorized");
    f.disconnect(peer.ws, 4001);
    await f.message(f.add().ws, { type: "auth", ticket });
    await f.flush();
    expect(f.events.filter(e => e.type === "quality")).toEqual([]);
  });

  it("excludes invalid messages, logout, deletion, retries, session expiry and paused sockets", async () => {
    const f = observed();
    await f.create();
    for (const code of [1008, 4003, 4004, 4006]) f.disconnect(f.add(member(String(code))).ws, code, false);
    const expired = f.add({ ...member("expired"), session: { ...session, expires: Date.now() } });
    f.disconnect(expired.ws, 1006, false);
    const peer = f.add(member("pause"));
    expect((await f.command({ op: "pause", roomId: "R", operation: "remove", deadline: base + 5000 })).ok).toBe(true);
    f.disconnect(peer.ws, 1006, false);
    await f.flush();
    expect(f.events.filter(e => e.type === "quality")).toEqual([]);
  });

  it.each(["error", "close"])("counts one cut for an abnormal %s followed by a close and one return", async first => {
    const f = observed();
    await f.create();
    const quality = () => f.events.filter(e => e.type === "quality");
    const regular = f.add(member("A"));
    f.disconnect(regular.ws, 1000);
    await f.flush();
    expect(quality()).toEqual([]);
    const broken = f.add(member("B"));
    if (first === "error") f.socketError(broken.ws);
    else f.disconnect(broken.ws, 1006);
    await f.flush();
    expect(quality()).toMatchObject([{ reason: "cut", count: 1 }]);

    f.disconnect(broken.ws, 1006);
    await f.wake(base + 10_000); // Flush any duplicate buffered in the same reporting window.
    expect(quality()).toMatchObject([{ reason: "cut", count: 1 }]);
    const replacement = f.add();
    await f.message(replacement.ws, { type: "auth", ticket: await f.issue(member("B")) });
    await f.flush();
    expect(quality()).toMatchObject([
      { reason: "cut", count: 1 }, { reason: "back", count: 1 },
    ]);
  });
});

describe("room connection lifecycle", () => {
  it.each(["expiry", "delayed expiry", "revocation"])("does not treat %s as contact with a silent host", async why => {
    const f = fixture();
    const login = { ...session, expires: base + 40000 };
    const viewer = { ...owner, session: login };
    await f.command({ op: "create", viewer, roomId: "R", version: 0, pack });
    const host = f.add();
    await f.message(host.ws, { type: "auth", ticket: await f.issue(viewer) });
    const last = base + 5000;
    vi.setSystemTime(last);
    await f.message(host.ws, { type: "ping", sent: 1 });
    f.reload();
    if (why === "revocation") {
      vi.setSystemTime(base + 30000);
      await f.command({ op: "revoke", session: login });
    } else await f.wake(why === "expiry" ? login.expires : base + 100000);
    expect(host.close).toHaveBeenCalledWith(4003, "signed out");
    await f.wake(last + 119999);
    expect(f.state().round?.kind).toBe("lobby");
    await f.wake(last + 120000);
    expect(f.state().round).toBeUndefined();
  });
  it("does not reset the host timeout when an abnormal socket close precedes idle expiry", async () => {
    const f = fixture();
    const host = f.add(owner);
    await f.command({ op: "create", viewer: owner, version: 0, pack, roomId: "R" });
    await f.message(host.ws, { type: "ping", sent: 0 });
    vi.setSystemTime(base + 3500);
    f.disconnect(host.ws, 1006);
    await f.wake(base + 120000);
    expect(f.state().round).toBeUndefined();
  });
  it("does not displace an authenticated connection to make room for a pending handshake", () => {
    const host = fakeSocket(owner);
    const waiting = Array.from({ length: 32 }, (_, i) => fakeSocket(undefined, base + i));
    makeHandshakeSpace([host, ...waiting].map(p => p.ws), base + 100);
    expect(host.close).not.toHaveBeenCalled();
    expect(waiting[0].close).toHaveBeenCalledWith(4005, "busy");
    expect(waiting[0].ws.deserializeAttachment().expires).toBe(0);
    expect(waiting.slice(1).some(s => s.close.mock.calls.length)).toBe(false);
  });

  it("limits unredeemed tickets per member, permits a same-tab replacement and reclaims expired tickets", async () => {
    const f = fixture();
    const guest = member("A");
    const old = await f.issue(guest);
    for (const tab of ["2", "3", "4"]) await f.issue({ ...guest, tab });
    const denied = await f.command({ op: "ticket", viewer: { ...guest, tab: "5" } });
    expect(denied.status).toBe(429);
    expect(await denied.json()).toMatchObject({ code: "tabs" });
    const fresh = await f.issue(guest);
    expect(fresh).not.toBe(old);
    const stale = f.add();
    f.message(stale.ws, { type: "auth", ticket: old });
    expect(stale.close).toHaveBeenCalledWith(4001, "expired");
    expect(stale.messages).toEqual([]);
    for (let i = 0; i < 20; i++) await f.issue(member(String(i)));
    await f.issue(owner);
    await f.wake(base + 15000);
    expect(f.kv.get("tickets")).toEqual([]);
  });

  it("reserves space for the roster when there are many spectators", () => {
    const state: RoomState = { version: 0 };
    openLobby(state, pack, base);
    const active = member("playing");
    action(state, state.round!.id, active, "join", base);
    const others = Array.from({ length: 59 }, (_, i) => member(String(i)));
    expect(connectionLimit(state, member("watching"), others, 80)).toBe("busy");
    expect(connectionLimit(state, active, others, 80)).toBeNull();
    expect(connectionLimit(state, owner, others, 80)).toBeNull();
  });

  it("reports the room limit independently of the tab limit on both transports", async () => {
    const f = fixture();
    for (let i = 0; i < 59; i++) f.add(member(String(i)));
    const peer = f.add();
    await f.message(peer.ws, { type: "auth", ticket: await f.issue(member("next")) });
    expect(peer.close).toHaveBeenCalledWith(4005, "busy");
    for (let i = 0; i < 79; i++) await f.issue(member(String(i)));
    const denied = await f.command({ op: "ticket", viewer: member("last") });
    expect(denied.status).toBe(429);
    expect(await denied.json()).toMatchObject({ code: "busy" });
  });

  it("reports the fifth tab, then allows it to return when a slot is free", async () => {
    const f = fixture();
    const user = member("A");
    const other = Array.from({ length: 4 }, (_, i) => f.add({ ...user, tab: String(i) }));
    const fifth = f.add();
    await f.message(fifth.ws, { type: "auth", ticket: await f.issue(user) });
    expect(fifth.close).toHaveBeenCalledWith(4005, "tabs");
    expect(fifth.messages).toHaveLength(0);
    other[0].ws.close();
    const retry = f.add();
    await f.message(retry.ws, { type: "auth", ticket: await f.issue(user) });
    expect(retry.messages[0].type).toBe("state");
  });

  it("expires unused handshakes after eight seconds and authenticated idle sockets after 45 seconds", async () => {
    const f = fixture();
    const waiting = f.add();
    const peer = f.add();
    f.message(peer.ws, { type: "auth", ticket: await f.issue(member("A")) });
    await f.wake(base + 8000);
    expect(waiting.close).toHaveBeenCalledWith(4001, "expired");
    expect(waiting.messages).toEqual([]);
    expect(peer.close).not.toHaveBeenCalled();
    await f.wake(base + 45000);
    expect(peer.close).toHaveBeenCalledWith(4001, "expired");
  });

  it("closes the lobby two minutes after the last host heartbeat when the host silently disappears", async () => {
    const f = fixture();
    const viewer = { ...owner, session: { ...session, expires: base + 300000 } };
    await f.command({ op: "create", viewer, roomId: "R", version: 0, pack });
    const host = f.add();
    await f.message(host.ws, { type: "auth", ticket: await f.issue(viewer) });
    const last = base + 5000;
    vi.setSystemTime(last);
    await f.message(host.ws, { type: "ping", sent: 1 });
    f.reload();
    await f.wake(last + 45000);
    expect(host.close).toHaveBeenCalledWith(4001, "expired");
    await f.wake(last + 119999);
    expect(f.state().round?.kind).toBe("lobby");
    await f.wake(last + 120000);
    expect(f.state().round).toBeUndefined();
  });

  it.each(["missing", "stale"])("rejects ready after three pings with a %s pack until the current pack is sent", async previous => {
    const f = fixture();
    await f.command({ op: "create", viewer: owner, roomId: "R", version: 0, pack });
    const id = f.state().round!.id;
    const viewer = member("A");
    const original = f.add(viewer);
    await f.message(original.ws, { type: "join", id });
    f.disconnect(original.ws);

    // Restore the seated page before its new transport has received this round's pack.
    const peer = f.add(viewer);
    const priorPack = previous === "stale" ? crypto.randomUUID() : undefined;
    if (priorPack) peer.ws.serializeAttachment({ ...peer.ws.deserializeAttachment(), pack: priorPack });
    for (let sent = 0; sent < 3; sent++) await f.message(peer.ws, { type: "ping", sent });
    expect(peer.messages.map(m => m.type)).toEqual(["pong", "pong", "pong"]);
    expect(peer.ws.deserializeAttachment().pack).toBe(priorPack);
    await f.message(peer.ws, { type: "ready", id });
    expect(peer.messages.slice(-3)).toMatchObject([
      { type: "error", op: "ready", id, phase: "lobby" },
      { type: "pack", id },
      { type: "state", view: { round: { seat: "here", ready: false } } },
    ]);
    await f.message(peer.ws, { type: "ready", id });
    expect(peer.messages.at(-1)).toMatchObject({ type: "state", view: { round: { ready: true } } });
  });

  it("requires three pings before ready with the current pack, and bounds messages per socket", async () => {
    const f = fixture();
    await f.command({ op: "create", viewer: owner, roomId: "R", version: 0, pack });
    const peer = f.add();
    const id = f.state().round!.id;
    await f.message(peer.ws, { type: "auth", ticket: await f.issue(member("A")) });
    await f.message(peer.ws, { type: "join", id });
    expect(peer.messages.some(m => m.type === "pack" && m.id === id)).toBe(true);
    for (let i = 0; i < 2; i++) await f.message(peer.ws, { type: "ping", sent: i });
    await f.message(peer.ws, { type: "ready", id });
    expect(peer.messages.at(-2)).toMatchObject({ type: "error", op: "ready", id, phase: "lobby" });
    expect(peer.messages.at(-1)).toMatchObject({ view: { round: { ready: false } } });
    await f.message(peer.ws, { type: "ping", sent: 2 });
    await f.message(peer.ws, { type: "ready", id });
    expect(peer.messages.at(-1)).toMatchObject({ view: { round: { ready: true } } });
    vi.setSystemTime(base + 1000);
    for (let i = 0; i < 15; i++) await f.message(peer.ws, { type: "ping", sent: i });
    expect(peer.close).not.toHaveBeenCalled();
    await f.message(peer.ws, { type: "ping", sent: 16 });
    expect(peer.close).toHaveBeenCalledWith(1008, "busy");
  });

  it("revokes all tabs and tickets from the signed-out session without revoking a different login", async () => {
    const f = fixture();
    const other = { ...owner, tab: "elsewhere", session: { ...session, key: "other-session" } };
    const playing = f.add(owner);
    const projector = f.add({ ...owner, tab: "projector" });
    const keep = f.add(other);
    const ticket = await f.issue(owner);
    await f.command({ op: "revoke", session });
    f.reload();
    for (const old of [playing, projector]) {
      expect(old.close).toHaveBeenCalledWith(4003, "signed out");
      expect(old.messages).toEqual([{ type: "signed-out" }]);
    }
    expect((await f.command({ op: "status", viewer: owner })).status).toBe(401);
    const late = f.add();
    f.message(late.ws, { type: "auth", ticket });
    expect(late.messages).toEqual([]);
    expect(late.close).toHaveBeenCalledOnce();
    await f.command({ op: "create", viewer: other, roomId: "R", version: 0, pack });
    expect(keep.close).not.toHaveBeenCalled();
    expect(keep.messages.at(-1)).toMatchObject({ type: "state", view: { owner: true } });
    expect(JSON.stringify(keep.messages)).not.toContain(other.session.key);
    expect(projector.messages).toHaveLength(1);
    await f.wake(session.expires);
    expect(f.kv.get("revoked")).toBeUndefined();
  });

  it("expires the login at its own deadline despite pings and before the next broadcast", async () => {
    const f = fixture();
    const peer = f.add();
    const viewer = { ...owner, session: { ...session, expires: base + 3000 } };
    await f.message(peer.ws, { type: "auth", ticket: await f.issue(viewer) });
    vi.setSystemTime(base + 2000);
    f.message(peer.ws, { type: "ping", sent: 1 });
    expect(f.storage.setAlarm).toHaveBeenLastCalledWith(base + 3000);
    vi.setSystemTime(base + 3000);
    await f.command({ op: "create", viewer: owner, roomId: "R", version: 0, pack });
    expect(peer.messages.map(m => m.type)).toEqual(["state", "pong", "signed-out"]);
    expect(peer.close).toHaveBeenCalledOnce();
  });

  it("ends all logins of a deleted account while keeping other members and independent tokens connected", async () => {
    const f = fixture();
    const user = { ...member("A"), session };
    const otherDevice = { ...user, tab: "B", session: { ...session, key: "other-device" } };
    const active = [f.add(user), f.add(otherDevice)];
    const unaffected = [f.add(member("A")), f.add({ ...member("B"),
      session: { ...session, key: "unrelated" } })];
    const ticket = await f.issue(otherDevice);
    for (const login of [session, otherDevice.session]) await f.command({ op: "revoke", session: login });
    for (const p of active) expect(p.close).toHaveBeenCalledWith(4003, "signed out");
    for (const p of unaffected) expect(p.close).not.toHaveBeenCalled();
    f.reload();
    expect((await f.command({ op: "status", viewer: otherDevice })).status).toBe(401);
    const pending = f.add();
    f.message(pending.ws, { type: "auth", ticket });
    expect(pending.messages).toEqual([]);
    expect(pending.close).toHaveBeenCalledWith(4001, "expired");
  });

  it("checks unused tickets and active logins even if a logout notice was lost", async () => {
    const f = fixture();
    const peer = f.add();
    const pending = f.add();
    await f.message(peer.ws, { type: "auth", ticket: await f.issue(owner) });
    const other = { ...owner, tab: "projector", session: { ...session, key: "other" } };
    f.first.mockResolvedValueOnce(null);
    await f.message(pending.ws, { type: "auth", ticket: await f.issue(other) });
    expect(pending.messages).toEqual([]);
    expect(pending.close).toHaveBeenCalledWith(4001, "expired");
    vi.setSystemTime(base + 5000);
    await f.message(peer.ws, { type: "ping", sent: 1 });
    expect(f.first).toHaveBeenCalledTimes(2);
    f.reload();
    vi.setSystemTime(base + 15000);
    f.first.mockResolvedValueOnce(null);
    await f.message(peer.ws, { type: "ping", sent: 2 });
    expect(peer.messages.map(m => m.type)).toEqual(["state", "pong", "signed-out"]);
    expect(peer.close).toHaveBeenCalledWith(4003, "signed out");
  });

  it("immediately closes other tabs when the one checking a revoked login disconnects", async () => {
    const f = fixture();
    const peer = f.add();
    const other = f.add();
    await f.message(peer.ws, { type: "auth", ticket: await f.issue(owner) });
    await f.message(other.ws, { type: "auth", ticket: await f.issue({ ...owner, tab: "other" }) });
    vi.setSystemTime(base + 15000);
    f.first.mockImplementationOnce(async () => {
      f.disconnect(peer.ws);
      return null;
    });
    await f.message(peer.ws, { type: "ping", sent: 15000 });
    expect(other.messages.at(-1)?.type).toBe("signed-out");
    expect(other.close).toHaveBeenCalledWith(4003, "signed out");
  });

  it.each(["success", "repeated failure", "revoked", "silent", "logout", "expiry"])(
    "keeps a signed-in host ready across one failed periodic check and handles %s", async outcome => {
      const f = fixture();
      const viewer = { ...owner, member: member("A").member,
        session: { ...session, expires: base + (outcome === "expiry" ? 18000 : 60000) } };
      await f.command({ op: "create", viewer, roomId: "R", version: 0, pack });
      const id = f.state().round!.id;
      const host = f.add();
      const second = f.add();
      for (const [peer, who] of [[host, viewer], [second, member("B")]] as const) {
        await f.message(peer.ws, { type: "auth", ticket: await f.issue(who) });
        await f.message(peer.ws, { type: "join", id });
        for (let sent = 0; sent < 3; sent++) await f.message(peer.ws, { type: "ping", sent });
        await f.message(peer.ws, { type: "ready", id });
      }
      expect(host.messages.at(-1)).toMatchObject({ view: { round: { readyCount: 2, canStart: true } } });
      f.first.mockRejectedValueOnce(new Error("temporary D1 failure"));
      for (const sent of [5000, 10000, 15000]) {
        vi.setSystemTime(base + sent);
        for (const peer of [host, second]) await f.message(peer.ws, { type: "ping", sent });
      }
      expect(f.first).toHaveBeenCalledTimes(3); // Initial login, seat, first periodic check.
      expect(host.close).not.toHaveBeenCalled();
      expect(host.ws.deserializeAttachment().checkedAt).toBe(base);
      expect(host.messages.at(-1)).toMatchObject({ type: "pong", sent: 15000 });
      expect(await (await f.command({ op: "status", viewer })).json()).toMatchObject({
        view: { round: { readyCount: 2, ready: true, canStart: true } },
      });
      f.reload();
      if (outcome === "silent") {
        await f.wake(base + 25000);
        expect(host.close).toHaveBeenCalledOnce();
        return;
      }
      if (outcome === "expiry") await f.wake(base + 18000);
      else if (outcome === "logout") await f.command({ op: "revoke", session: viewer.session });
      else {
        if (outcome === "repeated failure") f.first.mockRejectedValueOnce(new Error("D1 still unavailable"));
        if (outcome === "revoked") f.first.mockResolvedValueOnce(null);
        vi.setSystemTime(base + 20000);
        await f.message(host.ws, { type: "ping", sent: 20000 });
        expect(f.first).toHaveBeenCalledTimes(4);
      }
      if (outcome === "success") {
        expect(host.close).not.toHaveBeenCalled();
        expect(host.ws.deserializeAttachment().checkedAt).toBe(base + 20000);
        expect(host.messages.at(-1)).toMatchObject({ type: "pong", sent: 20000 });
        await f.message(second.ws, { type: "ping", sent: 20000 });
        expect((await f.command({ op: "start", viewer, id })).status).toBe(200);
      } else if (outcome === "repeated failure") {
        expect(host.close).toHaveBeenCalledWith(4006, "retry");
        expect(host.messages.at(-1)).toMatchObject({ type: "pong", sent: 15000 });
        expect(second.messages.at(-1)).toMatchObject({ type: "state", view: { round: { readyCount: 1 } } });
      } else {
        expect(host.close).toHaveBeenCalledWith(4003, "signed out");
        expect(host.messages.at(-1)).toMatchObject({ type: "signed-out" });
      }
    });

  it.each([-20, -15, -10, -5, -1, 1, 3, 8, 14, 20])(
    "keeps a ready seat through 3 ms lookups and %i ms heartbeat jitter", async jitter => {
      vi.setSystemTime(base + 5000);
      const { f, host, ping } = await readyHost();
      f.first.mockImplementation(async () => {
        vi.setSystemTime(Date.now() + 3);
        return { id: "R" };
      });
      for (const at of [10000, 15000, 20000, 25001, 30001]) {
        vi.setSystemTime(base + at);
        await ping(at);
      }
      f.first.mockRejectedValueOnce(new Error("transient"));
      const retry = jitter === 1 ? 40001 : 40001 - jitter;
      for (const at of [35000 + jitter, retry, 45004]) {
        vi.setSystemTime(base + at);
        await ping(at);
      }
      expect(host.close).not.toHaveBeenCalled();
      expect(f.first).toHaveBeenCalledTimes(5);
      expect(host.ws.deserializeAttachment().checkedAt).toBe(base + retry);
      expect(f.state().round).toMatchObject({ seats: [{ unreadySince: null }] });
    });

  it("bounds a stalled read, answers intervening pings and ignores a late result after a successful retry", async () => {
    const { f, host, ping } = await readyHost();
    await vi.advanceTimersByTimeAsync(5000);
    await ping(5000);
    await vi.advanceTimersByTimeAsync(5000);
    await ping(10000);
    f.first.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(null), 7000)));
    await vi.advanceTimersByTimeAsync(5000);
    const check = ping(15000);
    await vi.advanceTimersByTimeAsync(1000);
    await ping(16000);
    expect(host.messages.at(-1)).toMatchObject({ type: "pong", sent: 16000 });
    expect(f.first).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(2000);
    await check;
    expect(host.ws.deserializeAttachment().retryLogin).toBe(true);
    expect(f.state().round).toMatchObject({ seats: [{ lastSeen: base + 16000, unreadySince: null }] });
    await vi.advanceTimersByTimeAsync(2000);
    await ping(20000);
    expect(f.first).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(2000);
    expect(host.close).not.toHaveBeenCalled();
    expect(host.ws.deserializeAttachment().checkedAt).toBe(base + 20000);
    expect(f.state().round).toMatchObject({ seats: [{ unreadySince: null }] });
  });

  it("closes after two stalled periodic reads without sending another snapshot", async () => {
    const { f, host, ping } = await readyHost();
    for (const at of [5000, 10000]) {
      await vi.advanceTimersByTimeAsync(5000);
      await ping(at);
    }
    f.first.mockImplementation(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(5000);
    const first = ping(15000);
    await vi.advanceTimersByTimeAsync(3000);
    await first;
    expect(host.close).not.toHaveBeenCalled();
    expect(host.messages.at(-1)).toMatchObject({ type: "pong", sent: 15000 });
    const count = host.messages.length;
    await vi.advanceTimersByTimeAsync(2000);
    const retry = ping(20000);
    await vi.advanceTimersByTimeAsync(3000);
    await retry;
    expect(f.first).toHaveBeenCalledTimes(4);
    expect(host.close).toHaveBeenCalledWith(4006, "retry");
    expect(host.messages).toHaveLength(count);
  });

  it("recovers a pending periodic check after restart without extending its deadline", async () => {
    const { f, host, ping } = await readyHost();
    for (const at of [5000, 10000]) {
      vi.setSystemTime(base + at);
      await ping(at);
    }
    vi.setSystemTime(base + 15000);
    let stale!: () => void;
    f.first.mockImplementationOnce(() => new Promise(resolve => { stale = () => resolve(null); }));
    const abandoned = ping(15000);
    f.reload();
    vi.setSystemTime(base + 20000);
    await ping(20000);
    stale();
    await abandoned;
    expect(f.first).toHaveBeenCalledTimes(4);
    expect(host.close).not.toHaveBeenCalled();
    expect(host.ws.deserializeAttachment().checkedAt).toBe(base + 20000);
    expect(f.state().round).toMatchObject({ seats: [{ unreadySince: null }] });
  });

  it("never grants a first snapshot on an initial login timeout", async () => {
    const f = fixture();
    const peer = f.add();
    f.first.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve({ id: "R" }), 7000)));
    const request = f.message(peer.ws, { type: "auth", ticket: await f.issue(owner) });
    await vi.advanceTimersByTimeAsync(3000);
    expect(peer.close).toHaveBeenCalledWith(4006, "retry");
    await vi.advanceTimersByTimeAsync(4000);
    await request;
    expect(peer.messages).toEqual([]);
  });

  it("never extends the retry window for a failed login check that started late", async () => {
    const f = fixture();
    const peer = f.add();
    await f.message(peer.ws, { type: "auth", ticket: await f.issue({ ...member("C"), session }) });
    vi.setSystemTime(base + 26000);
    f.first.mockRejectedValueOnce(new Error("unavailable"));
    await f.message(peer.ws, { type: "ping", sent: 26000 });
    expect(peer.close).toHaveBeenCalledWith(4006, "retry");
    expect(peer.messages.map(m => m.type)).toEqual(["state"]);
  });

  it("ends delivery 25 seconds after receipt even if the successful check took time and the alarm was late", async () => {
    const f = fixture();
    const peer = f.add();
    const guest = f.add();
    await f.message(peer.ws, { type: "auth", ticket: await f.issue(owner) });
    await f.message(guest.ws, { type: "auth", ticket: await f.issue(member("B")) });
    vi.setSystemTime(base + 15000);
    f.first.mockImplementationOnce(async () => {
      vi.setSystemTime(base + 17000);
      return { id: "R" };
    });
    await f.message(peer.ws, { type: "ping", sent: 15000 });
    expect(f.storage.setAlarm).toHaveBeenLastCalledWith(base + 40000);
    f.reload();
    vi.setSystemTime(base + 39999);
    await f.command({ op: "create", viewer: owner, version: 0, roomId: "R", pack }, 1);
    expect(peer.messages.map(m => m.type)).toEqual(["state", "pong"]);
    expect(guest.messages.at(-1)).toMatchObject({ type: "state", view: { round: { kind: "lobby" } } });
    await f.message(peer.ws, { type: "ping", sent: 40000 });
    expect(peer.close).toHaveBeenCalledWith(4006, "retry");
    expect(guest.close).not.toHaveBeenCalled();
  });

  it("does not let a recheck started just before the deadline extend the previous permission", async () => {
    const f = fixture();
    const peer = f.add();
    await f.message(peer.ws, { type: "auth", ticket: await f.issue(owner) });
    vi.setSystemTime(base + 24999);
    let release!: () => void;
    f.first.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve({ id: "R" }); }));
    const check = f.message(peer.ws, { type: "ping", sent: 24999 });
    vi.setSystemTime(base + 25000);
    release();
    await check;
    expect(peer.close).toHaveBeenCalledWith(4006, "retry");
    expect(peer.messages.map(m => m.type)).toEqual(["state"]);
  });

  it.each(["revoked", "disconnected", "moved"] as const)("rejects stale seat acquisition when %s during the read", async cause => {
    const f = fixture();
    await f.command({ op: "create", viewer: owner, roomId: "R", version: 0, pack });
    const id = f.state().round!.id;
    const person = member("A");
    const peer = f.add();
    await f.message(peer.ws, { type: "auth", ticket: await f.issue({ ...person, session }) });
    if (cause === "moved") await f.message(f.add({ ...person, tab: "first" }).ws, { type: "join", id });
    let finish!: () => void;
    f.first.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve(cause === "revoked" ? null : { id: "R" });
    }));
    const acquiring = f.message(peer.ws, { type: cause === "moved" ? "transfer" : "join", id });
    if (cause === "disconnected") f.disconnect(peer.ws);
    if (cause === "moved") await f.message(f.add({ ...person, tab: "latest" }).ws, { type: "transfer", id });
    finish();
    await acquiring;
    if (cause === "revoked") expect(peer.close).toHaveBeenCalledWith(4003, "signed out");
    expect(f.state().round).toMatchObject({ seats: cause === "moved" ? [{ tab: "latest" }] : [] });
    expect(peer.messages.some(m => m.type === "pack")).toBe(false);
  });

  it("retries a failed login check without logging out and never reopens a superseded socket", async () => {
    const f = fixture();
    const peer = f.add();
    f.first.mockRejectedValueOnce(new Error("D1 unavailable"));
    await f.message(peer.ws, { type: "auth", ticket: await f.issue(owner) });
    expect(peer.close).toHaveBeenCalledWith(4006, "retry");
    expect(peer.messages).toEqual([]);
    const next = f.add();
    await f.message(next.ws, { type: "auth", ticket: await f.issue(owner) });
    vi.setSystemTime(base + 15000);
    let finish!: () => void;
    f.first.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ id: "R" }); }));
    const pending = f.message(next.ws, { type: "ping", sent: 2 });
    const current = f.add();
    await f.message(current.ws, { type: "auth", ticket: await f.issue(owner) });
    finish();
    await pending;
    expect(next.close).toHaveBeenCalledWith(4002, "reconnected");
    expect(next.messages.map(m => m.type)).toEqual(["state"]);
    expect(current.messages.map(m => m.type)).toEqual(["state"]);
  });
});

describe("recoverable room deletion", () => {
  const pause = { op: "pause", roomId: "R", operation: "delete-1", deadline: base + 5000 } as const;
  it.each([false, true])("rechecks the pause after an alarm queues behind D1 (deleted %s)", async deleted => {
    const f = fixture();
    await f.issue(member("A"));
    await f.command(pause);
    f.storage.setAlarm.mockClear();
    f.serialize();
    let release!: (room: { id: string } | null) => void;
    const reading = new Promise<void>(started => {
      f.first.mockImplementationOnce(() => new Promise(resolve => { release = resolve; started(); }));
    });
    const reconcile = f.command({ op: "reconcile", operation: pause.operation });
    await reading;
    const alarm = f.wake(base + 1000);
    release(deleted ? null : { id: "R" });
    await Promise.all([reconcile, alarm]);
    if (deleted) {
      expect(f.storage.deleteAlarm).toHaveBeenCalled();
      expect(f.storage.setAlarm).not.toHaveBeenCalled();
    } else {
      expect(f.storage.setAlarm).toHaveBeenLastCalledWith(base + 15000);
      expect(f.storage.setAlarm).not.toHaveBeenCalledWith(base + 60000);
    }
  });

  it("ignores a pause delivered after its timeout and attempted recovery", async () => {
    const f = fixture();
    await f.command({ op: "reconcile", operation: pause.operation });
    vi.setSystemTime(pause.deadline);
    expect((await f.command(pause)).status).toBe(503);
    expect((await f.command({ op: "status", viewer: owner })).status).toBe(200);
    expect(f.kv.get("pause")).toBeUndefined();
  });

  it("recovers a game on a failed deletion across hibernation, preserving the original submission and reveal deadlines", async () => {
    const f = fixture();
    await f.command({ op: "create", viewer: owner, roomId: "R", version: 0, pack });
    const id = f.state().round!.id;
    const players = [member("A"), member("B")];
    for (const viewer of players) {
      const { ws } = f.add();
      await f.message(ws, { type: "auth", ticket: await f.issue(viewer) });
      await f.message(ws, { type: "join", id });
      for (let i = 0; i < 3; i++) await f.message(ws, { type: "ping", sent: i });
      await f.message(ws, { type: "ready", id });
    }
    expect((await f.command({ op: "start", viewer: owner, id })).status).toBe(200);
    const end = base + 64000;
    vi.setSystemTime(end - 100);
    await f.command({ ...pause, deadline: end + 4900 });
    f.reload();
    vi.setSystemTime(end);
    const wordId = (f.kv.get("pack") as LivePack).words[0].id;
    const submit = (viewer: Viewer) => f.command({ op: "scores", viewer, id, wordLogs: [
      { wordId, completedAtMs: 60000, correctKeys: 2, missKeys: 0, completed: false },
    ] });
    expect((await submit(players[0])).status).toBe(503);
    vi.setSystemTime(end + 900);
    await f.command({ op: "reconcile", operation: pause.operation });
    for (const player of players) expect(await (await submit(player)).json()).toEqual({ receipt: "accepted" });
    f.reload();
    await f.wake(end + 1999);
    expect(f.state().result).toBeUndefined();
    await f.wake(end + 2000);
    expect(f.state().result).toMatchObject({ id, revealedAt: end + 2000, players: [
      { receipt: "accepted" }, { receipt: "accepted" },
    ] });
  });
  it("pauses and restores the same room after a D1 failure, including after a restart", async () => {
    const f = fixture();
    await f.command({ op: "create", roomId: "R", viewer: owner, pack, version: 0 });
    const id = f.state().round!.id;
    await f.command(pause);
    f.reload();
    expect((await f.command({ op: "status", viewer: owner })).status).toBe(503);
    expect((await f.command({ ...pause, operation: "delete-2" })).status).toBe(409);
    await f.command({ op: "reconcile", operation: "delete-2" });
    expect(f.first).not.toHaveBeenCalled();
    await f.command({ op: "reconcile", operation: pause.operation });
    f.reload();
    expect((await f.command({ op: "status", viewer: owner })).status).toBe(200);
    expect(f.state().round?.id).toBe(id);
    expect(f.kv.get("pack")).toBeDefined();
  });

  it("withholds delivery while D1 is unavailable and finishes cleanup even when the commit message is lost", async () => {
    const f = fixture();
    const peer = f.add(owner);
    await f.issue(owner);
    await f.command(pause);
    f.first.mockRejectedValueOnce(new Error("temporary")).mockResolvedValueOnce(null);
    f.reload();
    await f.wake(base + 60000);
    expect(peer.messages).toEqual([]);
    expect(f.storage.setAlarm).toHaveBeenLastCalledWith(base + 70000);
    await f.wake(base + 70000);
    expect(peer.messages).toEqual([{ type: "deleted" }]);
    for (const key of ["state", "room", "tickets", "pack", "pause", "progress"]) expect(f.kv.get(key)).toBeUndefined();
    f.reload();
    expect((await f.command({ op: "ticket", viewer: owner })).status).toBe(410);
  });
});

describe("rematches after a delayed reveal", () => {
  function afterThirdRound(saveHistory = false) {
    return fixture({ version: 12, result: {
      id: crypto.randomUUID(), title: pack.title, packId: pack.id, number: 3, players: [], revealedAt: base, reopen: true, saveHistory,
    } });
  }
  it("does not count the end of a slow pack load as fresh contact with a silent host", async () => {
    const f = afterThirdRound();
    f.add(owner);
    await f.wake(base + 6000);
    expect(f.state().round).toMatchObject({ number: 4, ownerUntil: base + 120000 });
    await f.wake(base + 120000);
    expect(f.state().round).toBeUndefined();
  });

  it.each([false, true])("credits the host's actual heartbeat between attempts to reopen a lobby (left %s)", async left => {
    const f = afterThirdRound();
    const host = f.add(owner);
    f.all.mockRejectedValueOnce(new Error("temporary"));
    await f.wake(base + 5000);
    vi.setSystemTime(base + 5500);
    await f.message(host.ws, { type: "ping", sent: 1 });
    if (left) {
      vi.setSystemTime(base + 5700);
      f.disconnect(host.ws);
    }
    f.reload();
    await f.wake(base + 6000);
    expect(f.state().round).toMatchObject({ number: 4, ownerUntil: base + 125500 });
  });

  it("backs off on a transient read failure, restores the retry and times owner absence from the reveal", async () => {
    const f = afterThirdRound();
    f.all.mockRejectedValueOnce(new Error("temporary"));
    await f.wake(base + 5000);
    expect(f.state().result?.reopen).toBe(true);
    expect(f.storage.setAlarm).toHaveBeenLastCalledWith(base + 6000);
    f.reload();
    await f.wake(base + 5999);
    expect(f.all).toHaveBeenCalledOnce();
    await f.wake(base + 6000);
    expect(f.all).toHaveBeenCalledTimes(2);
    expect(f.state().round).toMatchObject({ number: 4, ownerUntil: base + 120000, expiresAt: base + 606000 });
    await f.wake(base + 120000);
    expect(f.state().round).toBeUndefined();
  });

  it("keeps the result and does not retry an inactive or deleted pack", async () => {
    const f = afterThirdRound();
    f.all.mockResolvedValue({ results: [] });
    await f.wake(base);
    await f.wake(base + 5000);
    expect(f.all).toHaveBeenCalledOnce();
    expect(f.state().result).toMatchObject({ number: 3, reopen: false });
    expect(f.state().round).toBeUndefined();
  });

  it("bounds retries and keeps numbering but resets saving for a manual same-pack rematch", async () => {
    const f = afterThirdRound(true);
    f.all.mockRejectedValue(new Error("temporary"));
    for (const t of [0, 1000, 3000, 7000, 10000]) await f.wake(base + t);
    expect(f.all).toHaveBeenCalledTimes(4);
    expect(f.state().result?.reopen).toBe(false);
    expect((await f.command({ op: "create", viewer: owner, version: f.state().version, pack, roomId: "R" })).ok).toBe(true);
    expect(f.state().round).toMatchObject({ number: 4, saveHistory: false });
  });
});
