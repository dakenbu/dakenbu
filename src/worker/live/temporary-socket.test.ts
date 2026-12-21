import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LIVE_BUSY, TEMP_LIFETIME, TEMP_PACKS, type LiveServerMessage } from "../../shared/room-live";
import { TemporaryLive } from "./temporary";
import { TEMP_LEASE_TTL } from "./protocol";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    ctx: unknown;
    constructor(ctx: unknown) { this.ctx = ctx; }
  },
}));

const base = Date.UTC(2026, 11, 21);

class FakeSocket {
  static OPEN = 1;
  peer!: FakeSocket;
  readyState = 1;
  out: LiveServerMessage[] = [];
  code?: number;
  reason?: string;
  events = new Map<string, (event: { data: string }) => void>();
  closeDelay = 0;
  closeEvents = 0;
  send(data: string) { this.peer.out.push(JSON.parse(data)); }
  accept() {}
  addEventListener(type: string, fn: (event: { data: string }) => void) { this.events.set(type, fn); }
  close(code: number, reason: string) {
    if (this.readyState === 3) return;
    const ends = [this, this.peer];
    for (const end of ends) {
      end.code = code;
      end.reason = reason;
      end.readyState = 3;
    }
    const notify = () => {
      for (const end of ends) {
        end.closeEvents++;
        end.events.get("close")?.({ data: "" });
      }
    };
    const delay = Math.max(this.closeDelay, this.peer.closeDelay);
    if (delay) setTimeout(notify, delay);
    else queueMicrotask(notify);
  }
  receive(data: object) { this.peer.events.get("message")!({ data: JSON.stringify(data) }); }
  ping() { this.receive({ type: "ping", sent: 0 }); }
  get view() {
    const state = this.out.filter(m => m.type === "state").at(-1);
    if (!state) throw new Error("expected a snapshot");
    return state.view;
  }
}

// Node's Response rejects 101. Drive the server's event listeners from
// the client end returned by an upgrade.
class Upgrade extends Response {
  simulated?: FakeSocket;
  constructor(body?: BodyInit, init?: ResponseInit & { webSocket: FakeSocket }) {
    super(body, init?.status === 101 ? { status: 200 } : init);
    this.simulated = init?.webSocket;
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: base });
  vi.stubGlobal("Response", Upgrade);
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("WebSocketPair", class {
    0 = new FakeSocket();
    1 = new FakeSocket();
    constructor() {
      this[0].peer = this[1];
      this[1].peer = this[0];
    }
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function who(i: number) {
  return { tab: (200 + i).toString(16).padStart(32, "0"), guest: i.toString(16).padStart(32, "0") };
}

async function setup(expiresAt = base + TEMP_LIFETIME) {
  const release = vi.fn(async () => Response.json({ ok: true, validUntil: Date.now() + TEMP_LEASE_TTL }));
  const ctx = {
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => fn(),
    waitUntil: () => {},
    exports: { TemporaryQuota: { getByName: () => ({ fetch: release }) } },
  } as unknown as DurableObjectState;
  const room = new TemporaryLive(ctx, {} as never);
  const url = "https://temporary.internal/";
  const post = (data: object) => room.fetch(new Request(url, { method: "POST", body: JSON.stringify(data) }));
  const create = await post({ op: "create", packId: TEMP_PACKS[0].id, expiresAt, lease: "local" });
  expect(create.ok).toBe(true);
  expect(release).toHaveBeenCalledExactlyOnceWith("https://quota.internal/", {
    method: "POST", body: JSON.stringify({ id: "local", confirm: true }),
  });
  release.mockClear();
  const { host } = await create.json<{ host: string }>();
  const ticket = async (body: object) => {
    const res = await post({ op: "ticket", ...body });
    expect(res.status).toBe(200);
    return res.json<{ ticket: string; nextHost?: string; usedPending?: boolean; expiresAt: number; now: number }>();
  };
  const auth = async (ticket: string) => {
    const upgrade = await room.fetch(new Request(url, { headers: { Upgrade: "websocket" } })) as unknown as Upgrade;
    const peer = upgrade.simulated!;
    peer.receive({ type: "auth", ticket });
    return peer;
  };
  const connect = async (body: object) => auth((await ticket(body)).ticket);
  return { host, post, connect, ticket, auth, release };
}

it("reports the guest tab limit for unclaimed tickets without counting a same-page retry twice", async () => {
  const { post, ticket } = await setup();
  for (let i = 1; i <= 4; i++) await ticket({ ...who(1), tab: who(i).tab });
  await ticket(who(1));
  const fifth = await post({ op: "ticket", ...who(1), tab: who(5).tab });
  expect(fifth.status).toBe(429);
  expect(await fifth.json()).toMatchObject({ code: "tabs" });
  await ticket(who(2));
});

it("reports a stale join against the new lobby without applying the draft name", async () => {
  const { post, host, connect, ticket, auth } = await setup();
  const key = await ticket({ ...who(0), host });
  const director = await auth(key.ticket);
  const player = await connect(who(1));
  const old = player.view.round!.id;
  expect((await post({ ...who(0), host: key.nextHost, op: "pack", id: old, packId: TEMP_PACKS[1].id })).ok).toBe(true);
  const id = director.view.round!.id;
  expect(id).not.toBe(old);
  player.receive({ type: "join", id: old, nickname: "部員" });
  expect(player.out.at(-2)).toMatchObject({ type: "state", view: { round: { id, count: 0 } } });
  expect(player.view.nickname).toBeUndefined();
  expect(player.out.at(-1)).toMatchObject({ type: "error", id, version: player.view.version,
    op: "join", phase: "lobby", message: expect.stringContaining("もう一度参加") });
  player.receive({ type: "join", id, nickname: "部員" });
  expect(player.view.round).toMatchObject({ id, seat: "here" });
});

it("renews only a live room, retries a transient failure and stops on close", async () => {
  const { post, host, ticket, auth, release } = await setup();
  const key = await ticket({ ...who(0), host });
  const director = await auth(key.ticket);
  release.mockRejectedValueOnce(new Error("offline"));
  for (let i = 1; i <= 65; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    director.ping();
    if (i === 23) expect(release).not.toHaveBeenCalled();
    if (i === 24) expect(release).toHaveBeenCalledOnce();
    if (i === 27) expect(release).toHaveBeenCalledTimes(2);
  }
  expect(director.readyState).toBe(1);
  expect(release).toHaveBeenCalledTimes(3);
  expect(release).toHaveBeenLastCalledWith("https://quota.internal/", {
    method: "POST", body: JSON.stringify({ id: "local", renew: true }),
  });
  expect((await post({ ...who(0), host: key.nextHost, op: "close", id: director.view.round!.id })).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(300000);
  expect(release).toHaveBeenCalledTimes(4);
  expect(release).toHaveBeenLastCalledWith("https://quota.internal/", {
    method: "POST", body: JSON.stringify({ id: "local" }),
  });
  expect(vi.getTimerCount()).toBe(0);
});

it("uses the shorter quota deadline and consumes renewal and release bodies", async () => {
  const { host, connect, release } = await setup();
  const director = await connect({ ...who(0), host });
  const grant = Response.json({ ok: true, validUntil: base + 170000 });
  const returned = Response.json({ ok: true });
  release.mockResolvedValueOnce(grant).mockResolvedValueOnce(returned);
  for (let i = 1; i < 34; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    director.ping();
  }
  expect(grant.bodyUsed).toBe(true);
  await vi.advanceTimersByTimeAsync(4999);
  expect(director.readyState).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(director.code).toBe(4004);
  expect(release).toHaveBeenCalledTimes(2);
  expect(returned.bodyUsed).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("ignores an older, delayed grant and retries malformed or incomplete renewal replies", async () => {
  const { host, connect, release } = await setup();
  const director = await connect({ ...who(0), host });
  let deliver!: (result: Response) => void;
  release.mockImplementationOnce(() => new Promise<Response>(resolve => { deliver = resolve; }))
    .mockResolvedValueOnce(new Response("not json"))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: false, validUntil: base + 240000 }))
    .mockResolvedValueOnce(Response.json({ ok: true, validUntil: base + 285000 }));
  const delayed = Response.json({ ok: true, validUntil: base + 230000 });
  for (let i = 1; i < 57; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    director.ping();
    if (i === 37) deliver(delayed);
  }
  expect(delayed.bodyUsed).toBe(true);
  expect(release).toHaveBeenCalledTimes(5);
  expect(director.readyState).toBe(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect(director.code).toBe(4004);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([409, 503])("never serves a room after its slot is lost (renewal %i)", async status => {
  const { post, host, connect, release } = await setup();
  const director = await connect({ ...who(0), host });
  const replies: Response[] = [];
  release.mockImplementation(async () => {
    const response = Response.json({ ok: false }, { status });
    replies.push(response);
    return response;
  });
  const stop = status === 409 ? 120000 : 300000;
  for (let t = 5000; t < stop; t += 5000) {
    await vi.advanceTimersByTimeAsync(5000);
    director.ping();
  }
  await vi.advanceTimersByTimeAsync(4999);
  expect(director.readyState).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(director.code).toBe(4004);
  expect((await post({ op: "status", ...who(1) })).status).toBe(410);
  if (status === 409) expect(release).toHaveBeenCalledOnce();
  expect(replies.length).toBeGreaterThan(0);
  expect(replies.every(response => response.bodyUsed)).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("replaces the same spectator at capacity without admitting an extra spectator", async () => {
  const { host, connect } = await setup();
  const first = await connect(who(1));
  for (let i = 2; i <= 59; i++) expect((await connect(who(i))).readyState).toBe(1);
  const director = await connect({ ...who(0), host });
  expect(director.view.owner).toBe(true);
  expect((await connect(who(60))).code).toBe(LIVE_BUSY);
  expect(first.readyState).toBe(1);
  const replacement = await connect(who(1));
  expect(first.code).toBe(4002);
  expect(replacement.view.owner).toBe(false);
  expect(replacement.readyState).toBe(1);
  expect((await connect(who(60))).reason).toBe("busy");
  expect(director.readyState).toBe(1);
});

it("rotates on authentication, rejects stale and copied host tickets and recovers pending credentials", async () => {
  const { host, auth, ticket, post } = await setup();
  const token = await ticket({ ...who(0), host });
  const other = await ticket({ ...who(1), host });
  const director = await auth(token.ticket);
  expect(director.view.owner).toBe(true);
  expect((await auth(token.ticket)).code).toBe(4001);
  expect((await auth(other.ticket)).code).toBe(4001);
  const credentials = { ...who(0), host: token.nextHost };
  const copy = await post({ op: "ticket", ...credentials, tab: who(3).tab });
  expect(copy.status).toBe(429);
  expect(await copy.json()).toMatchObject({ code: "tabs" });
  expect(director.readyState).toBe(1);
  expect(await (await post({ op: "history", ...credentials })).json()).toEqual({ results: [] });
  expect((await post({ op: "history", ...credentials, tab: who(3).tab })).status).toBe(403);
  await vi.advanceTimersByTimeAsync(10000);
  expect(director.code).toBe(4001);
  expect(await (await post({ op: "status", ...credentials })).json()).toMatchObject({ view: { owner: false } });
  const expired = await post({ op: "history", ...credentials });
  expect(expired.status).toBe(403);
  expect(await expired.json()).toMatchObject({ code: "host-recheck" });
  expect(await (await post({ op: "history", ...who(0) })).json()).toEqual({ results: [] });
  expect((await post({ op: "close", ...credentials, id: director.view.round!.id })).status).toBe(403);
  const retry = await ticket({ ...who(0), host, pending: token.nextHost });
  expect(retry.usedPending).toBe(true);
  expect((await auth(retry.ticket)).view.owner).toBe(true);
  expect((await post({ op: "history", ...credentials })).status).toBe(403);
  expect((await post({ op: "history", ...credentials, pending: retry.nextHost })).status).toBe(200);
});

it.each(["direct", "remove", "transfer", "transfer back"] as const)("separates hosting and playing after a tab takeover (%s)", async mode => {
  const { host, connect, ticket, auth, post } = await setup();
  const first = await ticket({ ...who(0), host });
  const director = await auth(first.ticket);
  const id = director.view.round!.id;
  const players = [director, await connect(who(1)), await connect(who(2))];
  for (const [index, player] of players.entries()) {
    for (let i = 0; i < 3; i++) player.ping();
    player.receive({ type: "join", id, nickname: "部員" + index });
    player.receive({ type: "ready", id });
  }
  expect(director.view.round).toMatchObject({ canStart: true, readyCount: 3 });
  const next = { ...who(0), tab: who(3).tab };
  expect((await post({ ...next, op: "ticket", host: first.nextHost })).status).toBe(429);
  for (let i = 0; i < 2; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    for (const player of players.slice(1)) player.ping();
  }
  expect(director.code).toBe(4001);
  const second = await ticket({ ...next, host: first.nextHost });
  const replacement = await auth(second.ticket);
  const start = () => post({ ...next, op: "start", host: second.nextHost, id });
  expect(replacement.view).toMatchObject({ owner: true, nickname: "部員0", round: {
    count: 3, readyCount: 2, seat: "elsewhere", canStart: true,
  } });
  const former = await connect({ ...who(0), host: first.nextHost });
  former.ping();
  expect(former.view).toMatchObject({ owner: false, round: { seat: "here", ready: false } });
  expect(replacement.view.round).toMatchObject({ readyCount: 2, canStart: true });
  if (mode === "remove") {
    const seatVersion = former.view.round!.seatVersion;
    expect((await post({ ...next, op: "remove", host: second.nextHost, id, seatVersion })).status).toBe(200);
    expect(replacement.view.round).toMatchObject({ seat: null, count: 2, canStart: true });
  }
  if (mode === "direct" || mode === "remove") {
    expect((await start()).status).toBe(200);
    expect(replacement.view.round).toMatchObject({ kind: "game", canPlay: false, participant: false, count: 2 });
    return;
  }
  replacement.receive({ type: "transfer", id });
  expect(replacement.view.round).toMatchObject({ seat: "here", ready: false, canStart: false });
  expect((await start()).status).toBe(409);
  if (mode === "transfer back") {
    former.receive({ type: "transfer", id });
    expect(replacement.view.round).toMatchObject({ seat: "elsewhere", ready: false, canStart: true });
    expect((await start()).status).toBe(200);
    expect(replacement.view.round).toMatchObject({ kind: "game", canPlay: false, count: 2 });
    return;
  }
  for (let i = 0; i < 3; i++) replacement.ping();
  replacement.receive({ type: "ready", id });
  expect(replacement.view.round).toMatchObject({ count: 3, readyCount: 3, canStart: true });
  expect((await start()).status).toBe(200);
  expect(replacement.view.round).toMatchObject({ kind: "game", canPlay: true, count: 3 });
});

it("counts host absence from the last ping when the client closes before the heartbeat timeout", async () => {
  const { host, ticket, auth, post, release } = await setup();
  const key = await ticket({ ...who(0), host });
  const director = await auth(key.ticket);
  await vi.advanceTimersByTimeAsync(4000);
  director.ping();
  await vi.advanceTimersByTimeAsync(3000);
  director.close(1000, "left");
  expect(director.peer.closeEvents).toBe(0);
  await vi.advanceTimersByTimeAsync(0);
  expect(director.peer.closeEvents).toBe(1);
  const status = () => post({ op: "status", ...who(0), host: key.nextHost });
  expect(await (await status()).json()).toMatchObject({ view: { owner: false } });
  await vi.advanceTimersByTimeAsync(116999);
  expect((await status()).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect((await status()).status).toBe(410);
  expect(release).toHaveBeenLastCalledWith("https://quota.internal/", {
    method: "POST", body: JSON.stringify({ id: "local" }),
  });
  expect(vi.getTimerCount()).toBe(0);
});

it("updates an already connected copy, replaces a seat without a delayed eviction and releases it after silence", async () => {
  const { host, connect } = await setup();
  const director = await connect({ ...who(0), host });
  const player = await connect(who(1));
  const copy = await connect({ ...who(1), tab: who(2).tab });
  const id = director.view.round!.id;
  player.receive({ type: "join", id, nickname: "太郎" });
  expect(copy.view).toMatchObject({ nickname: "太郎", round: { seat: "elsewhere" } });
  player.closeDelay = 100;
  const replacement = await connect(who(1));
  expect(player.code).toBe(4002);
  for (let i = 0; i < 3; i++) replacement.ping();
  replacement.receive({ type: "ready", id });
  expect(director.view.round).toMatchObject({ readyCount: 1 });
  expect(player.peer.closeEvents).toBe(0);
  await vi.advanceTimersByTimeAsync(100);
  expect(player.peer.closeEvents).toBe(1);
  expect(director.view.round).toMatchObject({ count: 1, readyCount: 1 });
  expect(replacement.view.round).toMatchObject({ seat: "here", ready: true });
  for (let i = 0; i < 2; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    director.ping();
    replacement.ping();
  }
  expect(replacement.view.round).toMatchObject({ count: 1, seat: "here", ready: true });
  replacement.receive({ type: "leave", id, seatVersion: replacement.view.round!.seatVersion });
  expect(director.view.round?.count).toBe(0);
  replacement.receive({ type: "join", id });
  replacement.receive({ type: "ready", id });
  expect(director.view.round).toMatchObject({ readyCount: 1 });
  for (let i = 0; i < 3; i++) {
    await vi.advanceTimersByTimeAsync(5000);
    director.ping();
  }
  expect(replacement.code).toBe(4001);
  expect(director.view.round).toMatchObject({ count: 1, readyCount: 0 });
  await vi.advanceTimersByTimeAsync(4999);
  expect(director.view.round?.count).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(director.view.round?.count).toBe(0);
});

it.each([2, 3])("shows progress only to the host and roster at three or more players (count %i)", async count => {
  const { host, connect, auth, ticket, post } = await setup();
  const key = await ticket({ ...who(0), host });
  const admin = await auth(key.ticket);
  const viewer = await connect(who(10));
  const id = admin.view.round!.id;
  const players = await Promise.all(Array.from({ length: count }, (_, n) => connect(who(n + 1))));
  for (const [n, player] of players.entries()) {
    for (let i = 0; i < 3; i++) player.ping();
    player.receive({ type: "join", id, nickname: "部員" + n });
    player.receive({ type: "ready", id });
  }
  expect((await post({ op: "start", id, ...who(0), host: key.nextHost })).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(5000);
  players[0].receive({ type: "progress", id, seq: 1, correctKeys: 15 });
  for (const peer of [admin, ...players]) {
    expect(peer.out.filter(m => m.type === "total").map(m => m.total)).toEqual(count === 3 ? [10] : []);
  }
  expect(viewer.out.some(m => m.type === "total")).toBe(false);
});

it.each(["manual", "expiry", "shortened", "after reveal"] as const)("keeps the last reveal and closes all sockets on time (%s)", async mode => {
  const expiresAt = base + 360000;
  const cutoff = expiresAt - 120000;
  const closesAt = mode === "after reveal" ? cutoff + 5000 : mode === "shortened" ? cutoff + 60000 : expiresAt;
  const { host, connect, auth, ticket, post, release } = await setup(expiresAt);
  const key = await ticket({ ...who(0), host });
  const admin = await auth(key.ticket);
  const id = admin.view.round!.id;
  expect(admin.view.temporary).toMatchObject({ expiresAt, closesAt: cutoff });
  while (Date.now() < closesAt - 120000) {
    await vi.advanceTimersByTimeAsync(5000);
    admin.ping();
  }
  // One renewal now covers the remainder of the invite.
  expect(release).toHaveBeenCalledExactlyOnceWith("https://quota.internal/", {
    method: "POST", body: JSON.stringify({ id: "local", renew: true }),
  });
  release.mockClear();
  const players = await Promise.all([1, 2].map(n => connect(who(n))));
  const waiting = await connect(who(3));
  waiting.receive({ type: "join", id, nickname: "準備中" });
  const everyone = [admin, ...players, waiting];
  for (const [n, player] of players.entries()) {
    for (let i = 0; i < 3; i++) player.ping();
    player.receive({ type: "join", id, nickname: "部員" + n });
    player.receive({ type: "ready", id });
  }
  const credentials = { ...who(0), host: key.nextHost };
  expect(Date.now()).toBe(closesAt - 120000);
  expect((await post({ op: "start", id, ...credentials })).status).toBe(200);
  const credentialLimit = mode === "after reveal" ? expiresAt : closesAt;
  for (const peer of everyone) expect(peer.view.temporary).toMatchObject({ expiresAt: credentialLimit, closesAt });
  expect((await post({ op: "close", id, ...credentials })).status).toBe(409);
  const waitUntil = async (at: number) => {
    while (Date.now() < at) {
      await vi.advanceTimersByTimeAsync(Math.min(5000, at - Date.now()));
      for (const peer of everyone) peer.ping();
    }
  };
  await waitUntil(Date.now() + 70000);
  if (mode === "after reveal") {
    // A rematch could still change the close time until this exact tick.
    await waitUntil(cutoff);
    expect(admin.view.round).toMatchObject({ kind: "lobby", expiresAt: cutoff });
    expect(admin.view.temporary).toMatchObject({ expiresAt, closesAt });
    await vi.advanceTimersByTimeAsync(1);
  }
  for (const peer of everyone) expect(peer.view.temporary).toMatchObject({ expiresAt: closesAt, closesAt });
  expect(admin.view.round).toBeNull();
  expect(admin.view.result?.id).toBe(id);
  expect(admin.view.temporary?.hasHistory).toBe(true);
  for (const player of players) {
    expect(player.view.temporary?.hasHistory).toBe(true);
    expect(player.view.temporary?.best).toBeUndefined();
  }
  expect(waiting.view).toMatchObject({ nickname: "準備中", round: null, temporary: { hasHistory: false } });
  expect(await (await post({ op: "history", ...who(3) })).json()).toEqual({ results: [] });
  expect(await (await post({ op: "history", ...who(1) })).json()).toMatchObject({ results: [{ id }] });
  expect(await ticket(who(5))).toMatchObject({ now: Date.now(), expiresAt: closesAt });
  if (mode === "manual") {
    expect((await post({ op: "close", ...credentials })).status).toBe(200);
  } else {
    await waitUntil(closesAt - 1);
    expect(Date.now()).toBe(closesAt - 1);
    expect(await (await post({ op: "history", ...who(1) })).json()).toMatchObject({ results: [{ id }] });
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
  }
  for (const peer of everyone) {
    expect(peer.out.at(-1)).toEqual({ type: "deleted" });
    expect(peer.code).toBe(4004);
  }
  expect(release).toHaveBeenCalledExactlyOnceWith("https://quota.internal/", {
    method: "POST", body: JSON.stringify({ id: "local" }),
  });
  expect(vi.getTimerCount()).toBe(0);
  expect((await post({ op: "history", ...credentials })).status).toBe(410);
  expect((await post({ op: "history", ...who(1) })).status).toBe(410);
});
