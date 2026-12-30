import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { exchangeTeams } from "../../shared/exchange";
import { fixedRelayLog } from "../../shared/fixed-relay-live";
import { TEMP_LIFETIME, TEMP_PACKS, type LiveHistory, type LiveServerMessage } from "../../shared/room-live";
import { wordKeystrokeRanges } from "../../shared/word-typing";
import { TemporaryLive } from "./temporary";
import { TEMP_LEASE_TTL } from "./protocol";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class { constructor(readonly ctx: unknown) {} },
}));

const base = Date.UTC(2026, 11, 21);
class Socket {
  static OPEN = 1;
  readyState = 1;
  out: LiveServerMessage[] = [];
  events = new Map<string, (event: { data: string }) => void>();
  accept() {}
  addEventListener(type: string, fn: (event: { data: string }) => void) { this.events.set(type, fn); }
  send(data: string) { this.out.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
  raw(data: string) { this.events.get("message")!({ data }); }
  emit(data: object) { this.raw(JSON.stringify(data)); }
  ping() { this.emit({ type: "ping", sent: 0 }); }
  ready(id: string) {
    for (let i = 0; i < 3; i++) this.ping();
    this.emit({ type: "ready", id, seatVersion: this.view.round?.seatVersion ?? this.fixed.me!.seatVersion });
  }
  get view() { return this.out.filter(m => m.type === "state").at(-1)!.view; }
  get fixed() { return this.view.fixedRelay!; }
  get receipt() { return this.out.filter(m => m.type === "fixed-receipt").at(-1)?.receipt; }
  submit(submission = "1") {
    const { id, me, config } = this.fixed;
    const logs = me!.turn!.words.map(w => fixedRelayLog(config.packId, {
      wordId: w.id, completed: true, correctKeys: wordKeystrokeRanges(w)[0].min,
    }));
    return { type: "fixed-submit", id, leg: me!.leg, submission, logs };
  }
}

let socket: Socket;
beforeEach(() => {
  vi.useFakeTimers({ now: base });
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("WebSocketPair", class { 0 = {}; 1 = socket = new Socket(); });
  vi.stubGlobal("Response", class extends Response {
    constructor(body?: BodyInit, init?: ResponseInit) { super(body, init?.status === 101 ? {} : init); }
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function page(i: number, tab = i) {
  return { tab: String(tab).padStart(32, "0"), guest: String(i).padStart(32, "0") };
}

async function setup(wordsPerLeg = 1, count = 2, playingHost = false, signupMinutes = 60) {
  const ctx = {
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => fn(),
    waitUntil: () => {},
    exports: { TemporaryQuota: { getByName: () => ({
      fetch: async () => Response.json({ ok: true, validUntil: Date.now() + TEMP_LEASE_TTL }),
    }) } },
  } as unknown as DurableObjectState;
  const room = new TemporaryLive(ctx, {} as never);
  const url = "https://temporary.internal/";
  const post = (data: object) => room.fetch(new Request(url, { method: "POST", body: JSON.stringify(data) }));
  const created = await post({ op: "create", lease: "local", ...page(0), packId: TEMP_PACKS[1].id,
    expiresAt: base + TEMP_LIFETIME, exchange: { mode: "relay", teamCount: count, teamSize: 2, signupMinutes, wordsPerLeg } });
  const { host, startBy } = await created.json<{ host: string; startBy: number }>();
  const director = { ...page(0), host };
  const connect = async (proof: object) => {
    const { ticket, nextHost } = await (await post({ op: "ticket", ...proof })).json<{ ticket: string; nextHost?: string }>();
    if (nextHost) director.host = nextHost;
    await room.fetch(new Request(url, { headers: { Upgrade: "websocket" } }));
    socket.emit({ type: "auth", ticket });
    return socket;
  };
  const owner = await connect(director);
  const id = owner.view.round!.id;
  const players: Socket[] = [];
  const teams = exchangeTeams(count);
  for (let i = 0; i < count * 2; i++) {
    const runner = playingHost && !i ? owner : await connect(page(i + 1));
    players.push(runner);
    runner.emit({ type: "join", id, team: teams[i % count], leg: 1 + Math.floor(i / count), nickname: "選手" + i });
    runner.ready(id);
  }
  const lobby = owner.view.round;
  if (lobby?.kind !== "lobby") throw Error("missing lobby");
  expect(lobby.expiresAt).toBe(startBy);
  const revision = lobby.exchange!.revision;
  const start = () => post({ op: "start", id, revision, ...director });
  expect((await start()).status).toBe(409);
  for (const [i, runner] of players.entries()) {
    if (runner !== owner) expect((await post({ op: "confirm", ...page(i + 1), id, revision })).ok).toBe(true);
  }
  expect((await post({ op: "confirm", ...director, id, revision })).ok).toBe(true);
  const history = async (proof: object) => (await (await post({ op: "history", ...proof })).json<LiveHistory>()).fixedRelay;
  const until = async (time: number) => {
    while (Date.now() < time) {
      await vi.advanceTimersByTimeAsync(Math.min(5000, time - Date.now()));
      for (const p of new Set([owner, ...players])) if (p.readyState === 1) p.ping();
    }
  };
  return { post, id, startBy, owner, director, players, start, connect, until, history };
}

it("uses the inclusive shortened start, runs through the extended close and erases the room", async () => {
  const { owner, startBy, until, start, post, director, players } = await setup();
  expect(startBy).toBe(base + 3473000);
  await until(startBy);
  expect((await start()).ok).toBe(true);
  expect(owner.view.temporary?.closesAt).toBe(base + TEMP_LIFETIME);
  const deadline = owner.fixed.deadline;
  for (const p of players.slice(0, 2)) p.emit({ type: "fixed-withdraw", id: owner.fixed.id, leg: 1, reason: "unable" });
  expect(owner.fixed.result).toMatchObject({ status: "void", winners: [] });
  expect(await (await post({ op: "history", ...director })).json()).toEqual({ results: [] });
  await until(deadline + 119999);
  expect(owner.readyState).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(owner.out.at(-1)).toEqual({ type: "deleted" });
  expect((await post({ op: "history", ...director })).status).toBe(410);
});

it("expires one millisecond after signup", async () => {
  const { startBy, until, start } = await setup(1, 2, false, 1);
  await until(startBy + 1);
  expect((await start()).status).toBe(410);
});

it("checks live sockets before the cue, preserves an absence and cancels an unfinished match", async () => {
  const { start, players, connect, owner, id, post, director } = await setup();
  players[0].close(); // close event still queued
  expect((await start()).status).toBe(409);
  players[0] = await connect(page(1));
  expect((await start()).status).toBe(409);
  players[0].ready(id);
  expect((await start()).ok).toBe(true);
  players[2].close();
  await vi.advanceTimersByTimeAsync(4000);
  players[0].emit(players[0].submit());
  const back = await connect(page(3));
  back.ready(id);
  expect(back.fixed.me?.turn).toBeUndefined();
  expect(owner.fixed.watch?.rows[0]).toMatchObject({
    total: 1, outcome: { status: "dnf", reason: "absent", leg: 2 }, passages: [0],
  });
  expect((await post({ op: "close", id, ...director })).ok).toBe(true);
  expect(owner.out.at(-1)).toEqual({ type: "deleted", cancelled: true });
  expect((await post({ op: "status", ...director })).status).toBe(410);
});

it("scopes the draw, retries and personal records to the designated page, including a playing host", async () => {
  const { owner, start, id, players, director, post, connect, history } = await setup(10, 2, true);
  const other = await connect(page(0, 8));
  const visitor = await connect(page(9));
  expect((await start()).ok).toBe(true);
  expect(visitor.view.fixedRelay).toBeUndefined();
  expect(owner.fixed.me?.turn?.words).toHaveLength(10);
  expect(players[1].fixed.me?.turn).toEqual(owner.fixed.me?.turn);
  for (const p of [owner, other]) expect(p.fixed.watch).toBeUndefined();
  expect(other.fixed.me?.turn).toBeUndefined();
  expect(await history(page(0, 8))).toBeUndefined();
  expect(await history(director)).toBeUndefined();
  expect((await post({ op: "scores", id, ...director, wordLogs: [] })).status).toBe(400);
  expect(JSON.stringify(players[2].out)).not.toMatch(/reading|correctKeys|missKeys|"words"|"order"/);
  await vi.advanceTimersByTimeAsync(4000);
  const submission = owner.submit("good");
  other.emit(submission);
  other.emit({ type: "fixed-withdraw", id, leg: 1, reason: "withdrawn" });
  other.emit({ type: "transfer", id, seatVersion: owner.fixed.me!.seatVersion });
  expect(other.receipt).toBeUndefined();
  owner.emit({ ...submission, submission: "bad", logs: submission.logs.slice(1) });
  const rejection = owner.receipt;
  expect(rejection?.accepted).toBe(false);
  expect(players[2].fixed.watch?.rows[0].phase).toBe("awaiting");
  await vi.advanceTimersByTimeAsync(50);
  owner.emit({ ...submission, submission: "bad" });
  expect(owner.receipt).toEqual(rejection);
  vi.spyOn(owner, "send").mockImplementation(() => { throw Error("lost"); });
  owner.emit(submission);
  const turn = players[2].fixed.me!.turn!;
  expect(turn.startsAt).toBe(base + 7050);
  owner.close();
  await vi.advanceTimersByTimeAsync(100);
  const back = await connect(director);
  back.emit({ ...submission, logs: [] });
  expect(back.receipt).toMatchObject({ accepted: true, arrivedAt: base + 4050 });
  expect(players[2].fixed.me!.turn).toEqual(turn);
  players[1].emit({ type: "fixed-withdraw", id, leg: 1, reason: "withdrawn" });
  await vi.advanceTimersByTimeAsync(2900);
  players[2].emit(players[2].submit());
  expect(back.fixed.result?.winners).toEqual(["blue"]);
  expect((await history(director))?.rows).toEqual([
    { team: "blue", leg: 1, name: "選手0", status: "accepted", elapsedMs: 50, cumulativeMs: 50, correctionMs: 0 },
  ]);
  expect(await history(page(0, 8))).toBeUndefined();
  expect(await history(page(4))).toBeUndefined();
  expect(visitor.view.fixedRelay).toBeUndefined();
});

it("refreshes the spectator lease during the four-second opening cue", async () => {
  const { start, owner, players } = await setup();
  await start();
  const first = owner.fixed.watch!;
  expect(first.expiresAt).toBe(base + 3000);
  await vi.advanceTimersByTimeAsync(2500);
  expect(owner.fixed.watch!.issuedAt).toBeGreaterThan(first.issuedAt);
  expect(owner.fixed.watch!.rows[0].phase).toBe("countdown");
  expect(players[0].fixed.watch).toBeUndefined();
});

it("publishes only current monotone samples each second and marks a three-second gap", async () => {
  const { owner, start, id, players } = await setup(10);
  await start();
  await vi.advanceTimersByTimeAsync(4000);
  const progress = { type: "fixed-progress", id, leg: 1, seq: 1, completed: 10 };
  players[0].emit(progress);
  await vi.advanceTimersByTimeAsync(1000);
  expect(owner.fixed.watch!.rows[0]).toMatchObject({ completed: 9, total: 9, at: base + 4000, stale: false });
  for (const change of [{ seq: 1 }, { seq: 2, completed: 7 }, { seq: 3, id: crypto.randomUUID() }, { seq: 4, leg: 2 }]) {
    players[0].emit({ ...progress, ...change });
  }
  await vi.advanceTimersByTimeAsync(2000);
  expect(owner.fixed.watch!.rows[0]).toMatchObject({ completed: 9, at: base + 4000, stale: true });
  players[0].emit(players[0].submit());
  players[0].emit({ ...progress, seq: 10 });
  expect(owner.fixed.watch!.rows[0]).toMatchObject({ phase: "countdown", leg: 2, completed: 0, total: 10 });
});

it("accepts 20 records, keeps 512 characters and announces tied winners and third place", async () => {
  const { owner, start, players, connect, history, director } = await setup(20, 3);
  await start();
  const visitor = await connect(page(9));
  visitor.raw(JSON.stringify({ type: "ping", sent: 1 }).padEnd(513));
  expect(visitor.readyState).toBe(3);
  await vi.advanceTimersByTimeAsync(4000);
  for (const p of players.slice(0, 3)) p.emit(p.submit(crypto.randomUUID()));
  await vi.advanceTimersByTimeAsync(3000);
  for (const p of players.slice(3, 5)) p.emit(p.submit());
  await vi.advanceTimersByTimeAsync(1);
  players[5].emit(players[5].submit());
  expect(owner.fixed.result?.winners).toEqual(["white", "blue"]);
  expect(owner.fixed.result?.standings.map(r => r.status === "finished" && r.rank)).toEqual([1, 1, 3]);
  expect((await history(director))?.rows).toHaveLength(6);
});

it.each([119999, 120000])("preserves the first passage at %i and only starts a possible handoff", async elapsed => {
  const { start, owner, players, until } = await setup();
  await start();
  const a = base + 4000 + elapsed;
  await until(a);
  players[0].emit(players[0].submit());
  const row = owner.fixed.watch!.rows[0];
  expect(row.passages).toEqual([elapsed]);
  if (elapsed === 119999) {
    expect(players[2].fixed.me?.turn?.startsAt).toBe(a + 3000);
  } else {
    expect(row.outcome).toEqual({ status: "dnf", leg: 2, reason: "timeout" });
    expect(players[2].fixed.me?.turn).toBeUndefined();
  }
});

it.each([-1, 0])("judges the anchor at D plus %i by arrival despite a late timer and absent host", async offset => {
  const { start, owner, players, until, director, connect } = await setup();
  await start();
  const { deadline } = owner.fixed;
  owner.close();
  await until(base + 4000);
  players[0].emit(players[0].submit());
  await until(deadline - 1000);
  const submit = players[2].submit();
  vi.setSystemTime(deadline + offset);
  players[2].emit(submit);
  vi.setSystemTime(deadline + 1);
  const back = await connect(director);
  const result = back.fixed.result!;
  expect(result.standings[0]).toMatchObject(offset === -1 ?
    { status: "finished", timeMs: 122999 } : { status: "dnf", leg: 2, reason: "timeout" });
  expect(result.standings[1]).toMatchObject({ status: "dnf", leg: 1, reason: "timeout" });
  players[2].emit({ type: "fixed-receipt", id: submit.id, submission: "1", leg: 2 });
  expect(players[2].receipt?.accepted).toBe(offset === -1 ? true : undefined);
});

it("permits a replacement page to prepare only before its cue", async () => {
  const { start, id, players, connect } = await setup();
  await start();
  const replacement = await connect(page(3, 33));
  const previous = replacement.fixed.me!.seatVersion;
  replacement.emit({ type: "transfer", id, seatVersion: previous });
  for (let i = 0; i < 3; i++) replacement.ping();
  replacement.emit({ type: "ready", id, seatVersion: previous });
  expect(replacement.fixed.me!.ready).toBe(false);
  replacement.emit({ type: "ready", id, seatVersion: replacement.fixed.me!.seatVersion });
  replacement.emit({ type: "away", id, seatVersion: previous });
  expect(replacement.fixed.me!.ready).toBe(true);
  await vi.advanceTimersByTimeAsync(4000);
  players[0].emit(players[0].submit());
  players[2].emit({ type: "transfer", id, seatVersion: players[2].fixed.me!.seatVersion });
  expect(players[2].fixed.me?.turn).toBeUndefined();
  expect(players[2].fixed.watch).toBeUndefined();
  expect(replacement.fixed.me?.turn?.words).toHaveLength(1);
  replacement.emit({ type: "fixed-withdraw", id, leg: 2, reason: "unable" });
  expect(players[2].fixed.watch?.rows[0].outcome).toEqual({ status: "dnf", leg: 2, reason: "unable" });
});

it("validates IDs, completion and permitted counts, keeps the first valid arrival in the same ms", async () => {
  const { start, players, id } = await setup();
  await start();
  const runner = players[0];
  const input = runner.submit();
  runner.emit(input);
  expect(runner.receipt?.accepted).toBe(false);
  await vi.advanceTimersByTimeAsync(4000);
  const [n, , keys] = input.logs[0];
  for (const [i, log] of [[n % 300 + 1, true, keys], [n, false, keys], [n, true, 0]].entries()) {
    runner.emit({ ...input, submission: "invalid" + i, logs: [log] });
    expect(runner.receipt?.accepted).toBe(false);
  }
  runner.emit({ ...input, submission: "valid" });
  runner.emit({ type: "fixed-withdraw", id, leg: 1, reason: "withdrawn" });
  expect(runner.receipt).toMatchObject({ id: "valid", accepted: true });
  expect(players[2].fixed.me?.turn?.startsAt).toBe(base + 7000);
  const second = players[1].submit();
  players[1].emit({ type: "fixed-withdraw", id, leg: 1, reason: "withdrawn" });
  players[1].emit(second);
  expect(runner.fixed.watch?.rows[1].outcome).toEqual({ status: "dnf", leg: 1, reason: "withdrawn" });
});

it("requires the current seat version for both preparation and absence in the fixed lobby", async () => {
  const { start, id, connect } = await setup(2);
  const next = await connect(page(3, 33));
  for (let i = 0; i < 3; i++) next.ping();
  const prior = next.view.round!.seatVersion;
  next.emit({ type: "transfer", id, seatVersion: prior });
  const fresh = next.view.round!.seatVersion;
  expect(fresh).not.toBe(prior);
  for (const seatVersion of [prior, undefined]) {
    next.emit({ type: "ready", id, seatVersion });
    expect(next.view.round).toMatchObject({ seat: "here", ready: false });
    expect((await start()).status).toBe(409);
  }
  next.emit({ type: "ready", id, seatVersion: fresh });
  next.emit({ type: "away", id, seatVersion: prior });
  expect(next.view.round).toMatchObject({ ready: true });
  next.emit({ type: "away", id, seatVersion: fresh });
  expect(next.view.round).toMatchObject({ ready: false });
  next.emit({ type: "ready", id, seatVersion: fresh });
  expect((await start()).status).toBe(200);
});

it("keeps the partial total on withdrawal without counting a passage", async () => {
  const { start, id, owner, players, until } = await setup(2);
  await start();
  await until(base + 4000);
  players[0].emit({ type: "fixed-progress", id, leg: 1, seq: 1, completed: 1 });
  await until(base + 5000);
  expect(owner.fixed.watch!.rows[0].total).toBe(1);
  players[0].emit({ type: "fixed-withdraw", id, leg: 1, reason: "withdrawn" });
  expect(owner.fixed.watch!.rows[0]).toMatchObject({ total: 1, completed: 1, passages: [],
    outcome: { status: "dnf", leg: 1, reason: "withdrawn" } });
  await until(base + 6100);
  expect(owner.fixed.watch!.rows[0].total).toBe(1);
});

async function measure(socket: Socket, samples: number[]) {
  for (const ms of samples) {
    socket.ping();
    const pong = socket.out.filter(m => m.type === "pong").at(-1)!;
    expect(pong.fixedProbe).toBeTruthy();
    await vi.advanceTimersByTimeAsync(ms);
    socket.emit({ type: "fixed-echo", probe: pong.fixedProbe });
  }
}

it("freezes each selected connection's median at its own cue and publishes the same official splits", async () => {
  const { start, id, owner, director, players, connect, history } = await setup(2);
  const [a, b, c, d] = players;
  await vi.advanceTimersByTimeAsync(1000); // Separate the initial join burst from the measured replies.
  await measure(a, [38, 40, 240, 35, 42]);
  await measure(b, [20, 20]); // Insufficient measurements.
  expect((await start()).ok).toBe(true);
  const zero = owner.fixed.startsAt;
  const other = await connect(page(1, 55));
  await measure(c, [120, 130, 140]); // Waiting runner, not yet frozen.
  const mark = { type: "fixed-start", id, leg: 1 };
  a.emit(mark); // Before S.
  await vi.advanceTimersByTimeAsync(zero - Date.now() + 10);
  other.emit(mark);
  await vi.advanceTimersByTimeAsync(60);
  a.emit(mark);
  b.emit(mark);
  await vi.advanceTimersByTimeAsync(150);
  a.emit(mark);
  const submission = a.submit();
  a.emit(submission);
  expect(a.receipt).toMatchObject({ arrivedAt: zero + 220, accepted: true, correctionMs: 40 });
  expect(c.fixed.me!.turn!.startsAt).toBe(zero + 3220);
  expect(owner.fixed.watch!.rows[0].passages).toEqual([180]);
  b.emit(b.submit());
  expect(b.receipt?.correctionMs).toBe(0);
  const replaced = await connect(page(3));
  await vi.advanceTimersByTimeAsync(3150);
  replaced.emit({ ...mark, leg: 2 });
  d.emit({ ...mark, leg: 2 });
  await vi.advanceTimersByTimeAsync(50);
  replaced.emit(replaced.submit());
  expect(replaced.receipt?.correctionMs).toBe(100);
  expect(owner.fixed.watch!.rows[0]).toMatchObject({ total: 4, passages: [180, 3280] });
  d.emit(d.submit());
  expect(owner.fixed.result?.standings).toMatchObject([{ timeMs: 3280 }, { timeMs: 3420 }]);
  const rows = (await history(director))!.rows;
  expect(rows.find(row => row.team === "blue" && row.leg === 2)).toMatchObject({
    status: "accepted", correctionMs: 100, elapsedMs: 100, cumulativeMs: 3280,
  });
  a.emit(submission);
  expect(a.receipt).toMatchObject({ arrivedAt: zero + 220, correctionMs: 40 });
  a.emit({ type: "fixed-receipt", id, leg: 1, submission: "not-sent" });
  expect(a.out.at(-1)).toMatchObject({ type: "fixed-missing", submission: "not-sent" });
  other.emit({ type: "fixed-receipt", id, leg: 1, submission: "not-sent" });
  expect(other.out.some(m => m.type === "fixed-missing")).toBe(false);
});

it("never carries an old page's samples across transfer or accepts a late start marker after progress", async () => {
  const { start, id, players, connect } = await setup();
  await measure(players[2], [95, 95, 95]);
  await measure(players[0], [60, 60, 60]);
  await start();
  const other = await connect(page(3, 33));
  other.emit({ type: "transfer", id, seatVersion: other.fixed.me!.seatVersion });
  await measure(other, [12, 10, 8]);
  other.emit({ type: "ready", id, seatVersion: other.fixed.me!.seatVersion });
  await vi.advanceTimersByTimeAsync(4050);
  players[0].emit({ type: "fixed-progress", id, leg: 1, seq: 1, completed: 0 });
  players[0].emit({ type: "fixed-start", id, leg: 1 });
  players[0].emit(players[0].submit());
  expect(players[0].receipt?.correctionMs).toBe(0);
  await vi.advanceTimersByTimeAsync(3020);
  other.emit({ type: "fixed-start", id, leg: 2 });
  await vi.advanceTimersByTimeAsync(100);
  other.emit(other.submit());
  expect(other.receipt?.correctionMs).toBe(10);
});

it("orders equally stamped status and socket observations without extra broadcasts", async () => {
  const { start, owner, players, until, post, director } = await setup(2);
  await start();
  await until(base + 5000);
  const first = owner.out.filter(p => p.type === "state").at(-1)!;
  expect(first.now).toBe(Date.now());
  expect(first.view.fixedRelay!.watch!.rows[0].total).toBe(0);
  players[0].emit({ type: "fixed-progress", id: owner.fixed.id, leg: 1, seq: 1, completed: 1 });
  expect(owner.view).toBe(first.view);
  const snapshot = await (await post({ op: "status", ...director })).json<typeof first>();
  expect(snapshot.now).toBe(first.now);
  expect(snapshot.view.fixedRelay!.watch!.rows[0].total).toBe(1);
  expect(snapshot.view.version).toBe(first.view.version);
  const version = snapshot.view.fixedRelay!.watch!.sampleVersion;
  expect(version).toBeGreaterThan(first.view.fixedRelay!.watch!.sampleVersion);
  players[0].emit({ type: "fixed-progress", id: owner.fixed.id, leg: 1, seq: 1, completed: 0 });
  const duplicate = await (await post({ op: "status", ...director })).json<typeof first>();
  expect(duplicate.view.fixedRelay!.watch!.sampleVersion).toBe(version);
  expect(duplicate.view.fixedRelay!.watch!.rows[0].total).toBe(1);
});
