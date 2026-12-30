import { expect, it, vi } from "vitest";
import { retireLiveLogin } from "../logins";
import type { Command } from "./protocol";
import { matchExample } from "../../../shared/tournament/examples";
import { connected, RECONNECT_MS, target } from "./lobby";
import { advance, database, id, keysClose, relayKeysClose, offset, setup, time } from "./testing";

const relay = { ...matchExample, config: { mode: "relay", teamCount: 2, teamSize: 2, signupMinutes: 60 } } as const;
const handoff = time + relayKeysClose;

async function waitingRunner(gap = 500, lead = 100) {
  const fixture = await setup(false, true, undefined, relay);
  const { room, direct, start, records } = fixture;
  expect(await direct(start)).toEqual({ status: "ok" });
  const runner = room.lobby.players[2];
  const socket = runner.socket!;
  const expiry = handoff - gap;
  runner.seenUntil = expiry;
  room.schedule();
  await advance(expiry - lead - Date.now());
  const received = Date.now();
  const authorize = records.authorize;
  function ping(mode: "allowed" | "unknown" | "late" = "allowed") {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    records.authorize = async request => {
      if (mode === "late") await gate;
      const result = await authorize(request);
      await gate;
      return mode === "unknown" ? { status: "unknown" } : result;
    };
    room.ping(runner, socket, Date.now(), Date.now());
    records.authorize = authorize;
    return async () => {
      release();
      await advance(0);
    };
  }
  return { ...fixture, runner, socket, expiry, received, ping };
}

it.each(["timer", "other operation", "reply"])("keeps a timely relay ping across expiry by %s", async path => {
  const { room, runner, socket, expiry, received, ping, view, seats, logins } = await waitingRunner();
  const prepared = runner.preparedAt;
  const release = ping();
  if (path === "timer") await advance(101);
  else vi.setSystemTime(expiry + 1);
  if (path === "other operation") {
    room.sockets.expire();
    expect(await room.run({ identity: logins[2], command: { ...seats[2], action: "confirm",
      revision: room.lobby.revision, inputProof: seats[2].inputProof! } })).toMatchObject({ status: "pending" });
  }
  expect(connected(runner)).toBe(false);
  expect(view().roster[2]).toMatchObject({ connected: false, confirmed: false });
  await release();
  expect(runner.socket).toBe(socket);
  expect(runner.seenUntil).toBe(received + RECONNECT_MS);
  expect(runner.preparedAt).toBe(prepared);
  vi.setSystemTime(handoff);
  room.progress.cutoff();
  expect(view(2).game?.words).toBeDefined();
  room.stop();
});

it.each([-1, 0, 1])("checks permission %i ms from handoff even before a delayed cutoff", async delta => {
  const { room, runner, ping, view } = await waitingRunner();
  const release = ping();
  vi.setSystemTime(handoff + delta);
  await release();
  vi.setSystemTime(handoff + 2);
  room.progress.cutoff();
  expect(connected(runner)).toBe(delta < 0);
  expect(!!view(2).game?.words).toBe(delta < 0);
  expect(!!view(2).race?.absent).toBe(delta >= 0);
  room.stop();
});

it.each(["close", "replace", "revoke", "unknown", "timeout"])("does not undo %s during a ping", async path => {
  const { room, runner, socket, ping, view, connected: attach, logins } = await waitingRunner(4000);
  const release = ping(path === "unknown" ? "unknown" : "allowed");
  await advance(101);
  if (path === "close") room.sockets.drop(runner);
  if (path === "replace") {
    expect(room.sockets.ticket(runner).status).toBe("ticket");
    attach(runner);
    runner.confirmed = false;
  }
  if (path === "revoke") room.revoke(logins[2].session.key);
  if (path === "timeout") {
    const expire = vi.spyOn(room.sockets, "expire");
    await advance(3000);
    expect(expire.mock.calls.length).toBeLessThan(20);
    expect(runner.socket).toBeUndefined();
  }
  const replacement = path === "replace" ? runner.socket : undefined;
  await release();
  expect(runner.socket).toBe(replacement);
  expect(socket.close).toHaveBeenCalled();
  await advance(handoff - Date.now());
  expect(view(2).race?.absent).toBe(true);
  room.stop();
});

it.each([0, 1])("rejects a new ping %i ms past expiry while an earlier read is pending", async delta => {
  const { room, runner, expiry, ping, view } = await waitingRunner();
  const first = ping("unknown");
  vi.setSystemTime(expiry + delta);
  await ping()();
  await first();
  expect(connected(runner)).toBe(false);
  vi.setSystemTime(handoff);
  room.progress.cutoff();
  expect(view(2).race?.absent).toBe(true);
  room.stop();
});

it("does not extend presence when D1 checks at the old deadline", async () => {
  const { room, runner, ping } = await waitingRunner();
  const release = ping("late");
  await advance(100);
  await release();
  expect(runner.socket).toBeUndefined();
  room.stop();
});

it("keeps independent checks without sending state or inventing preparation", async () => {
  const { room, runner, socket, ping, view, received } = await waitingRunner();
  runner.confirmed = false;
  runner.preparedAt = undefined;
  const first = ping();
  await advance(20);
  const second = ping("unknown");
  await advance(81);
  vi.mocked(socket.send).mockClear();
  room.changed();
  await advance(1);
  expect(socket.send).not.toHaveBeenCalled();
  await second();
  expect(connected(runner)).toBe(false);
  await first();
  expect(runner.seenUntil).toBe(received + RECONNECT_MS);
  expect(runner.confirmed).toBe(false);
  await advance(handoff - Date.now());
  expect(view(2).race?.absent).toBe(true);
  room.stop();
});

async function delayedAuth(role: "director" | "player" | "runner", beforeHandoff = 10_000, readDelay = 0) {
  const fixture = await setup(false, true, undefined, relay);
  const { room, direct, start, records, owner, logins } = fixture;
  if (role === "runner") {
    expect(await direct(start)).toEqual({ status: "ok" });
    await advance(relayKeysClose - beforeHandoff - 1);
  }
  const actor = role === "director" ? room.lobby.holder : room.lobby.players[2];
  const identity = role === "director" ? owner : logins[2];
  room.sockets.drop(actor);
  const ticket = room.sockets.ticket(actor);
  if (ticket.status !== "ticket") throw new Error("missing ticket");
  let receive!: (event: { data: string }) => void;
  const socket = {
    accept() {}, send: vi.fn(), close: vi.fn(),
    addEventListener(type: string, callback: typeof receive) {
      if (type === "message") receive = callback;
    },
  };
  vi.stubGlobal("WebSocketPair", class { 0 = {}; 1 = socket; });
  vi.stubGlobal("Response", class {});
  try {
    room.sockets.accept(identity);
  } finally {
    vi.unstubAllGlobals();
  }
  await advance(1);
  const authorize = records.authorize;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  records.authorize = async request => {
    if (readDelay) vi.setSystemTime(Date.now() + readDelay);
    const result = await authorize(request);
    await gate;
    return readDelay && result.status === "ok" ? { ...result, remainingMs: 500 } : result;
  };
  const send = (message: unknown) => receive({ data: JSON.stringify(message) });
  const received = Date.now();
  send({ type: "auth", ticket: ticket.ticket });
  records.authorize = authorize;
  await advance(100);
  expect(actor.socket).toBeUndefined();
  const approve = async () => {
    release();
    await advance(0);
  };
  return { ...fixture, actor, identity, received, socket, send, approve };
}

it.each([-1, 0, 1])("checks relay auth silence with expiry %i ms from handoff", async delta => {
  const { room, view, approve, actor, socket } = await delayedAuth("runner", 10_000 - delta);
  await approve();
  expect(actor.socket).toBe(socket);
  expect(room.lobby.players[2].connectedAt).toBe(Date.now());
  await advance(handoff - Date.now());
  if (delta > 0) expect(view(2).game?.words).toBeDefined();
  else expect(view(2).race?.absent).toBe(true);
  room.stop();
});

it.each(["director", "player"] as const)("expires %s from auth receipt despite a pending check", async role => {
  const { room, actor, received, send, approve } = await delayedAuth(role);
  send({ type: "ping", sent: Date.now() });
  await approve();
  await advance(received + 9999 - Date.now());
  expect(connected(actor)).toBe(true);
  await advance(1);
  expect(connected(actor)).toBe(false);
  await advance(1);
  expect(actor.socket).toBeUndefined();
  room.stop();
});

it("does not backdate relay attendance across the first grant", async () => {
  const { room, view, approve, actor, socket } = await delayedAuth("runner", 100);
  expect(Date.now()).toBe(handoff);
  await approve();
  expect(actor.socket).toBe(socket);
  expect(view(2).race?.absent).toBe(true);
  room.stop();
});

it("ignores a revoked login during auth", async () => {
  const { room, identity, actor, approve, socket } = await delayedAuth("player");
  room.revoke(identity.session.key);
  await approve();
  expect(actor.socket).toBeUndefined();
  expect(socket.close).toHaveBeenCalled();
  room.stop();
});

it("extends relay attendance only with a later authorized ping", async () => {
  const { room, actor, view, approve, send } = await delayedAuth("runner", 10_000);
  await approve();
  const now = Date.now();
  send({ type: "ping", sent: now });
  await advance(handoff - now);
  expect(actor.seenUntil).toBe(now + 10_000);
  expect(view(2).game?.words).toBeDefined();
  room.stop();
});

it("ignores an old socket's ping after reconnecting the same seat", async () => {
  const { room, actor, send, approve, connected: attach } = await delayedAuth("player");
  await approve();
  room.sockets.drop(actor);
  attach(actor);
  actor.seenUntil = Date.now() + 1;
  send({ type: "ping", sent: Date.now() });
  await advance(1);
  expect(connected(actor)).toBe(false);
  room.stop();
});

it("does not accept a first grant after the waiting socket expires", async () => {
  const { room, actor, socket, approve } = await delayedAuth("director");
  await advance(5000);
  await approve();
  expect(socket.close).toHaveBeenCalled();
  expect(actor.socket).toBeUndefined();
  room.stop();
});

const cup = { ...matchExample, config: { mode: "cup", size: 4, signupMinutes: 5, replySeconds: 30 } } as const;
const wins = { ...matchExample, config: { mode: "wins", teamSize: 2, signupMinutes: 5 } } as const;

// Exercise the normal SQLite authorization with separate receipt, read and reply clocks.
async function delayedPing({ room, records }: Awaited<ReturnType<typeof setup>>,
  actor: Parameters<typeof connected>[0], delay = 80, outcome: "allowed" | "denied" | "unknown" = "allowed",
  readDelay = 10) {
  const { authorize } = records;
  records.authorize = async request => {
    await new Promise(resolve => setTimeout(resolve, readDelay));
    const result = await authorize(request);
    await new Promise(resolve => setTimeout(resolve, delay - readDelay));
    if (outcome === "unknown") return { status: "unknown" };
    return outcome === "denied" ? { ...result, allowed: [] } : result;
  };
  room.ping(actor, actor.socket!, Date.now(), Date.now());
  records.authorize = authorize;
  await advance(0);
}

it.each(["player", "director"] as const)("orders reversed %s grants across silence", async role => {
  const ctx = await waitingRunner(8500, 2000);
  const { room, runner, expiry, view } = ctx;
  const actor = role === "player" ? runner : room.lobby.holder;
  actor.seenUntil = expiry;
  const socket = actor.socket!;
  expect(room.snapshot.absentAt).toBeNull();
  await delayedPing(ctx, actor, 2500, "allowed", 100);
  await advance(1500);
  await delayedPing(ctx, actor, 700, "allowed", 600);
  await advance(700);
  expect(connected(actor)).toBe(false);
  await advance(300);
  expect(actor.seenUntil).toBe(expiry - 500 + RECONNECT_MS);
  expect(socket.send).toHaveBeenCalledWith(expect.stringContaining(`"sent":${expiry - 2000}`));
  expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining(`"sent":${expiry - 500}`));
  await advance(handoff - Date.now());
  expect(actor.socket).toBe(socket);
  if (role === "player") expect(view(2).game?.words).toBeDefined();
  room.stop();
});

it.each([
  [-1, "allowed", 2999, true],
  [0, "allowed", 2500, false],
  [1, "allowed", 2500, false],
  [-1, "denied", 2500, false],
  [-1, "unknown", 2500, false],
  [-1, "allowed", 3000, false],
] as const)("checks the first read at expiry %i ms (%s, delay %i)", async (delta, outcome, delay, renewed) => {
  const ctx = await waitingRunner(8500, 2000);
  const { room, runner, expiry } = ctx;
  await delayedPing(ctx, runner, delay, outcome, 2000 + delta);
  await advance(1200);
  await delayedPing(ctx, runner, 1100, "allowed", 900);
  await advance(300);
  await delayedPing(ctx, runner, 700, "allowed", 600);
  await delayedPing(ctx, runner, 600, "allowed", 550);
  await advance(1501);
  expect(runner.seenUntil).toBe(renewed ? expiry - 500 + RECONNECT_MS : 0);
  room.stop();
});

it.each([0, 1, NaN])("requires proof before the earliest possible expiry (uncertainty %i ms)", async uncertainty => {
  const ctx = await waitingRunner(8500, 2000);
  const { room, runner, expiry } = ctx;
  const lower = room.d1LowerBound.bind(room);
  vi.spyOn(room, "d1LowerBound").mockImplementation(at => at === expiry ? lower(at) - uncertainty : lower(at));
  await delayedPing(ctx, runner, 2500, "allowed", 1999);
  await advance(1500);
  await delayedPing(ctx, runner, 700, "allowed", 600);
  await advance(1000);
  expect(runner.seenUntil).toBe(uncertainty === 0 ? expiry - 500 + RECONNECT_MS : 0);
  room.stop();
});

it("discards only the director's playing grant after the series enters a break", async () => {
  const ctx = await setup(false, true, undefined,
    { ...matchExample, config: { mode: "series", teamSize: 2, signupMinutes: 5 } });
  const { room, direct, start } = ctx;
  expect(await direct(start)).toEqual({ status: "ok" });
  await advance(keysClose + 3500);
  const { holder, players } = room.lobby;
  const received = Date.now();
  const expiry = received + 3000;
  expect(room.snapshot.absentAt).toBeNull();
  for (const actor of [holder, players[0]]) {
    actor.seenUntil = expiry;
    await delayedPing(ctx, actor, 2000);
  }
  await advance(1500);
  expect(room.snapshot.phase).toBe("break");
  await advance(500);
  expect(players[0].seenUntil).toBe(received + RECONNECT_MS);
  expect(holder.seenUntil).toBe(expiry);
  room.stop();
});

it.each([
  // Silence relative to handoff, D1 and reply delays from receipt at handoff - 100.
  [50, 10, 200, true],
  [50, 150, 200, false],
  [50, 10, 2999, true],
  [50, 10, 3000, false],
  [0, 10, 100, false],
  [0, 10, 200, false],
] as const)("checks relay silence at handoff + %i ms with read %i and reply %i", async (gap, read, delay, renewed) => {
  const ctx = await waitingRunner(-gap, 100 + gap);
  const { room, runner, socket, received, view } = ctx;
  await delayedPing(ctx, runner, delay, "allowed", read);
  await advance(delay);
  expect(runner.socket).toBe(renewed ? socket : undefined);
  expect(runner.seenUntil).toBe(renewed ? received + RECONNECT_MS : 0);
  expect(!!view(2).race?.absent).toBe(gap === 0);
  if (renewed) expect(view(2).game?.words).toBeDefined();
  room.stop();
});

it.each([
  ["update", "sync", false, false],
  ["update", "sync", true, false],
  ["update", "sync", false, true],
  ["update", "sync", true, true],
  ["sync", "sync", false, false],
  ["sync", "sync", true, false],
  ["sync", "sync", false, true],
  ["sync", "sync", true, true],
  ["sync", "update", false, true],
  ["sync", "update", true, true],
  ["update", "update", false, true],
  ["update", "update", true, true],
] as const)("checks %s then %s separately for the requesting socket (reversed: %s, allowed: %s)",
  async (first, second, reversed, allowed) => {
    const { room, records, actor, socket, send, approve } = await delayedAuth("player");
    await approve();
    await advance(2);
    const other = room.lobby.players[0].socket!;
    socket.send.mockClear();
    vi.mocked(other.send).mockClear();
    const { authorize } = records;
    let reads = 0;
    records.authorize = async request => {
      const read = ++reads;
      const result = await authorize(request);
      if (read <= 2) await waitForReply((read === 2) === reversed ? 20 : 60);
      if (read > 1 && !allowed && result.status === "ok") {
        return { ...result, allowed: result.allowed.filter(id => id !== target(actor).id) };
      }
      return result;
    };
    const request = (kind: string) => kind === "sync" ? send({ type: "sync" }) : room.changed();
    request(first);
    await advance(5);
    expect(reads).toBe(1);
    request(second);
    await advance(25);
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(other.send).toHaveBeenCalledTimes(1);
    const states = () => socket.send.mock.calls.filter(([data]) => JSON.parse(data).type === "state");
    expect(states()).toHaveLength(allowed && (reversed || second === "update") ? 1 : 0);
    await advance(50);
    expect(states()).toHaveLength(allowed ? 1 : 0);
    if (allowed) expect(other.send).toHaveBeenCalledTimes(1);
    else expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: "signed-out" }));
    room.stop();
  });

it.each(["steady", "updates", "revoke", "drop"])("authorizes a renewed runner separately (%s)", async path => {
  const ctx = await waitingRunner(-50, 150);
  const { room, runner, socket, records } = ctx;
  const other = room.lobby.players[0].socket!;
  await delayedPing(ctx, runner, 200);
  await advance(160);
  expect(connected(runner)).toBe(false);
  const states = (ws: WebSocket) => vi.mocked(ws.send).mock.calls.filter(([data]) =>
    typeof data === "string" && JSON.parse(data).type === "state");
  vi.mocked(socket.send).mockClear();
  vi.mocked(other.send).mockClear();
  const { authorize } = records;
  const audiences: string[][] = [];
  records.authorize = async request => {
    audiences.push(request.targets.map(t => t.id));
    const result = await authorize(request);
    await waitForReply(60);
    return result;
  };
  room.changed();
  await advance(45);
  expect(runner.socket).toBe(socket);
  expect(connected(runner)).toBe(true);
  expect(audiences).toHaveLength(2);
  expect(audiences[0]).not.toContain(target(runner).id);
  expect(audiences[1]).toContain(target(runner).id);
  await advance(20);
  expect(states(other)).toHaveLength(1);
  expect(states(socket)).toHaveLength(0);
  if (path === "revoke") room.revoke(ctx.logins[2].session.key);
  if (path === "drop") room.sockets.drop(runner);
  if (path === "updates") {
    for (let i = 0; i < 4; i++) {
      room.changed();
      await advance(10);
    }
  } else await advance(40);
  // Even under continuous updates the first eligible reply can send.
  const eligible = path === "steady" || path === "updates";
  expect(states(socket)).toHaveLength(eligible ? 1 : 0);
  if (eligible) expect(states(socket)[0][0]).toContain('"words":');
  await advance(100);
  expect(states(socket)).toHaveLength(eligible ? 1 : 0);
  expect(states(other)).toHaveLength(path === "steady" ? 1 : 2);
  expect(audiences).toHaveLength(path === "steady" ? 2 : path === "updates" ? 6 : 3);
  room.stop();
});

it("sends countdown words after renewal only to the runner present through handoff", async () => {
  const ctx = await waitingRunner(-50, 150);
  const { room, runner, socket, view } = ctx;
  const other = room.lobby.players[3];
  other.seenUntil = handoff;
  room.schedule();
  await delayedPing(ctx, runner, 200);
  await delayedPing(ctx, other, 200);
  await advance(160);
  expect(connected(runner)).toBe(false);
  vi.mocked(socket.send).mockClear();
  await advance(50);
  expect(socket.send).toHaveBeenCalledWith(expect.stringContaining('"words":'));
  expect(view(3).race?.absent).toBe(true);
  expect(other.socket).toBeUndefined();
  room.stop();
});

it.each([true, false])("keeps the latest receipt across handoff (later ping returns first: %s)", async reversed => {
  const { room, runner, socket, ping, view, received } = await waitingRunner(20);
  const first = ping();
  await advance(20);
  const second = ping();
  await advance(90);
  await (reversed ? second : first)();
  await advance(110);
  await (reversed ? first : second)();
  expect(runner.socket).toBe(socket);
  expect(runner.seenUntil).toBe(received + 20 + RECONNECT_MS);
  expect(view(2).game?.words).toBeDefined();
  room.stop();
});

it.each(["retry", "committed-status", "status", "conflict", "rotate", "cutoff"])(
  "distinguishes relay seat rotation from a lookup during ping authorization (%s)", async path => {
    const context = await setup(false, true, undefined, relay);
    const { room, direct, start, logins, connected: attach, view } = context;
    expect(await direct(start)).toEqual({ status: "ok" });
    const runner = room.lobby.players[2], identity = logins[2];
    const first = { ...room.scope, action: "return" as const, operationId: id(),
      returnProof: runner.returnProof, nextReturnProof: id(), screenProof: runner.screenProof,
      inputProof: runner.inputProof };
    room.sockets.drop(runner);
    expect(await room.run({ identity, command: first })).toMatchObject({ status: "seated", seatVersion: 2 });
    attach(runner);
    const socket = runner.socket!;
    const expiry = handoff - (path === "cutoff" ? 50 : 500);
    runner.seenUntil = expiry;
    room.schedule();
    await advance(expiry - 200 - Date.now());
    await delayedPing(context, runner, 300, "allowed", 100);
    await advance(210);
    const next = { ...room.scope, action: "return" as const, returnProof: runner.returnProof,
      operationId: path === "conflict" ? first.operationId : id(), nextReturnProof: id(), screenProof: id() };
    const lookup = path === "status" || path === "cutoff";
    const replay = path === "retry" || path === "committed-status";
    const request = replay ? first : next;
    const command = lookup || path === "committed-status" ? { ...request, action: "return-status" as const } : request;
    const reply = await room.run({ identity, command });
    expect(connected(runner)).toBe(false);
    if (path === "rotate") {
      expect(reply).toMatchObject({ status: "seated", seatVersion: 3 });
      expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: "replaced" }));
      expect(socket.close).toHaveBeenCalledOnce();
      expect(runner.inputProof).toBeUndefined();
    } else {
      expect(reply).toMatchObject(replay ? { status: "seated", seatVersion: 2 } :
        { status: "denied", reason: lookup ? "uncommitted" : "conflict" });
      if (lookup) expect(await room.run({ identity, command: next })).toMatchObject({ reason: "uncommitted" });
      expect(socket.close).not.toHaveBeenCalled();
      expect(runner.socket).toBe(socket);
      expect(runner.version).toBe(2);
      expect(runner.inputProof).toBe(first.inputProof);
    }
    await advance(90);
    if (path !== "rotate") expect(socket.send).not.toHaveBeenCalledWith(JSON.stringify({ type: "replaced" }));
    if (path === "rotate" || path === "cutoff") {
      expect(runner.socket).toBeUndefined();
    } else {
      expect(runner.socket).toBe(socket);
      expect(runner.seenUntil).toBe(expiry - 200 + RECONNECT_MS);
    }
    await advance(Math.max(0, handoff - Date.now()));
    room.progress.cutoff();
    if (path === "rotate" || path === "cutoff") expect(view(2).race?.absent).toBe(true);
    else expect(view(2).game?.words).toBeDefined();
    room.stop();
  },
);

it.each([cup, wins])("draws once when the last confirmation overlaps a pending $config.mode ping", async match => {
  const context = await setup(false, true, undefined, match);
  const { room, direct, start, control, view } = context;
  const player = room.lobby.players[0], socket = player.socket;
  player.seenUntil = time + RECONNECT_MS;
  room.lobby.holder.confirmed = false;
  room.schedule();
  await advance(9950);
  await delayedPing(context, player);
  await advance(60);
  expect(await direct({ ...control, action: "confirm", revision: start.revision })).toEqual({ status: "ok" });
  expect(view().canStart).toBe(false);
  expect(view().roster[0].connected).toBe(false);
  expect(room.lobby.slots ?? room.lobby.pairs).toBeUndefined();
  await advance(20);
  expect(player.socket).toBe(socket);
  expect(player.seenUntil).toBe(time + 19950);
  const draw = room.lobby.slots ?? room.lobby.pairs;
  expect(draw).toBeDefined();
  expect(view().canStart).toBe(true);
  expect(await direct(start)).toEqual({ status: "ok" });
  expect(room.lobby.slots ?? room.lobby.pairs).toBe(draw);
  room.stop();
});

it.each([true, false])("checks the first relay runner at the signal (ping returned first: %s)", async early => {
  const context = await setup(false, true, undefined, relay);
  const { room, records, direct, start, view } = context;
  const player = room.lobby.players[0];
  player.seenUntil = time + RECONNECT_MS;
  room.schedule();
  await advance(9950);
  await delayedPing(context, player, early ? 80 : 260);
  const write = records.start;
  records.start = async request => {
    const result = await write(request);
    await new Promise(resolve => setTimeout(resolve, 250));
    return result;
  };
  const response = direct(start);
  await advance(270);
  expect(await response).toEqual({ status: "ok" });
  expect(!!view(0).game?.words).toBe(early);
  expect(!!view(0).race?.absent).toBe(!early);
  room.stop();
});

async function cupBreak() {
  const context = await setup(false, true, undefined, cup);
  const { direct, start, control, make, submit, seats } = context;
  expect(await direct({ ...control, action: "confirm", revision: start.revision })).toEqual({ status: "ok" });
  expect(await direct(start)).toEqual({ status: "ok" });
  const scores = seats.map((_, i) => make(i, i + 1));
  await advance(keysClose);
  for (const score of scores) expect(await submit(score)).toMatchObject({ receipt: "accepted" });
  await advance(5000);
  return context;
}

it("keeps reversed approvals for future presence without reopening cup attendance", async () => {
  const ctx = await cupBreak();
  const { room, view, seats, logins } = ctx;
  const cutoff = room.localDeadline(view().cup!.current!.replyBy!);
  const i = view().roster.findIndex(p => p.name === view().cup!.current!.slots[0]);
  const player = room.lobby.players[i];
  expect(await room.run({ identity: logins[i], command: { ...seats[i], action: "confirm",
    revision: room.lobby.revision, inputProof: seats[i].inputProof! } })).toEqual({ status: "ok" });
  player.seenUntil = cutoff - 300;
  room.schedule();
  await advance(cutoff - 2300 - Date.now());
  await delayedPing(ctx, player, 2500, "allowed", 100);
  await advance(1500);
  await delayedPing(ctx, player, 700, "allowed", 600);
  await advance(1000);
  expect(view().cup?.current?.answers?.[0]).toBe("declined");
  expect(player.seenUntil).toBe(cutoff - 800 + RECONNECT_MS);
  room.stop();
});

it.each([-1, 0, 1])("seals prepared cup attendance with the ping reply at cutoff %i ms", async delta => {
  const context = await cupBreak();
  const { room, view, seats, logins } = context;
  const cutoff = room.localDeadline(view().cup!.current!.replyBy!);
  const i = view().roster.findIndex(p => p.name === view().cup!.current!.slots[0]);
  const player = room.lobby.players[i];
  expect(await room.run({ identity: logins[i], command: { ...seats[i], action: "confirm",
    revision: room.lobby.revision, inputProof: seats[i].inputProof! } })).toEqual({ status: "ok" });
  player.seenUntil = cutoff - 200;
  room.schedule();
  await advance(cutoff - 250 - Date.now());
  await delayedPing(context, player, 250 + delta);
  await advance(251);
  expect(view().cup?.current?.answers?.[0]).toBe(delta < 0 ? "ready" : "declined");
  room.stop();
});

it.each(["denied", "unknown", "timeout", "boundary"] as const)(
  "releases the lobby seat ten seconds after original silence on %s", async mode => {
    const context = await setup(false);
    const { room, logins } = context;
    const player = room.lobby.players[0];
    player.seenUntil = time + RECONNECT_MS;
    room.schedule();
    await advance(9950);
    const expire = vi.spyOn(room.sockets, "expire");
    await delayedPing(context, player, mode === "timeout" ? 3100 : 80,
      mode === "denied" || mode === "unknown" ? mode : "allowed", mode === "boundary" ? 50 : 10);
    await advance(51);
    expect(connected(player)).toBe(false);
    expect(player.socket).toBeDefined();
    room.ping(player, player.socket!, Date.now(), Date.now());
    await advance(2949);
    expect(expire.mock.calls.length).toBeLessThan(20);
    expect(player.socket).toBeUndefined();
    expect(player.releaseAt).toBe(time + 20000);
    expect(!!room.revocation(logins[0].session.key)).toBe(mode === "denied");
    await advance(7049);
    expect(room.lobby.players).toContain(player);
    await advance(1);
    expect(room.lobby.players).not.toContain(player);
    room.stop();
  },
);

it("keeps the latest approved receipt and honors a slower denial", async () => {
  const context = await setup(false);
  const { room } = context;
  const player = room.lobby.players[0];
  player.seenUntil = time + RECONNECT_MS;
  room.schedule();
  await advance(9900);
  await delayedPing(context, player, 300, "denied");
  await delayedPing(context, player, 200);
  await advance(50);
  await delayedPing(context, player);
  await advance(150);
  expect(player.seenUntil).toBe(time + 19950);
  await advance(100);
  expect(player.socket).toBeUndefined();
  expect(room.revocation(player.login!.session.key)).toBeDefined();
  room.stop();
});

it("does not credit the previous socket's approval to a returning player", async () => {
  const context = await setup(false);
  const { room, seats, logins, connected: attach } = context;
  const player = room.lobby.players[0], previous = player.socket;
  player.seenUntil = time + RECONNECT_MS;
  room.schedule();
  await advance(9950);
  await delayedPing(context, player);
  await advance(60);
  expect(await room.run({ identity: logins[0], command: { ...room.scope, action: "return",
    returnProof: seats[0].returnProof, operationId: crypto.randomUUID(), nextReturnProof: crypto.randomUUID(),
    screenProof: crypto.randomUUID() } })).toMatchObject({ status: "seated" });
  expect(previous!.close).toHaveBeenCalledOnce();
  attach(player);
  player.seenUntil = Date.now() + 10;
  room.schedule();
  await advance(30);
  expect(player.socket).toBeUndefined();
  room.stop();
});

it.each(["allowed", "unknown"] as const)("blocks the director until the playing ping returns %s", async outcome => {
  const context = await setup(false);
  const { room, start, direct, state } = context;
  expect(await direct(start)).toEqual({ status: "ok" });
  const holder = room.lobby.holder;
  holder.seenUntil = time + RECONNECT_MS;
  room.schedule();
  await advance(9950);
  expect(room.snapshot.absentAt).toBeNull();
  await delayedPing(context, holder, 80, outcome);
  await advance(60);
  expect(await direct(start)).toMatchObject({ status: "pending" });
  expect((await state()).phase).toBe("playing");
  await advance(20);
  expect((await direct(start)).status).toBe(outcome === "allowed" ? "ok" : "pending");
  expect(!!holder.socket).toBe(outcome === "allowed");
  room.stop();
});

it("keeps a prepared player through a delayed ping during the series break", async () => {
  const context = await seriesBreak();
  const { room, seats, logins } = context;
  const player = room.lobby.players[0];
  expect(await room.run({ identity: logins[0], command: { ...seats[0], action: "confirm",
    revision: room.lobby.revision, inputProof: seats[0].inputProof! } })).toEqual({ status: "ok" });
  const expiry = Date.now() + RECONNECT_MS;
  player.seenUntil = expiry;
  room.schedule();
  await advance(9950);
  await delayedPing(context, player);
  await advance(60);
  expect(connected(player)).toBe(false);
  await advance(20);
  expect(player.seenUntil).toBe(expiry + 9950);
  expect(player.inputProof).toBe(seats[0].inputProof);
  expect(player.confirmed).toBe(true);
  room.stop();
});

it("keeps a pending ping when D1 rejects the start at the silence boundary", async () => {
  const context = await setup(false, true, undefined, relay);
  const { room, records, direct, start, view } = context;
  const player = room.lobby.players[0];
  player.seenUntil = time + RECONNECT_MS;
  room.schedule();
  await advance(9950);
  await delayedPing(context, player);
  const write = records.start;
  records.start = async request => {
    await new Promise(resolve => setTimeout(resolve, 50));
    return write(request);
  };
  const response = direct(start);
  await advance(51);
  expect(await response).toMatchObject({ status: "denied" });
  expect(view().canStart).toBe(false);
  records.start = write;
  await advance(29);
  expect(view().canStart).toBe(true);
  expect(await direct({ ...start, operationId: crypto.randomUUID() })).toEqual({ status: "ok" });
  expect(view(0).game?.words).toBeDefined();
  room.stop();
});

const waitForReply = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function seriesBreak() {
  const context = await setup(false, true, undefined,
    { ...matchExample, config: { mode: "series", teamSize: 2, signupMinutes: 5 } });
  const { direct, start, view } = context;
  expect(await direct(start)).toEqual({ status: "ok" });
  await advance(keysClose + 5000);
  expect(view().phase).toBe("break");
  return context;
}

const heartbeatPhases = ["series", "cup", "lobby", "failed", "published"] as const;
type HeartbeatPhase = typeof heartbeatPhases[number];

async function directorContext(phase: HeartbeatPhase) {
  if (phase === "series") return seriesBreak();
  if (phase === "cup") return cupBreak();
  const context = await setup(false);
  if (phase !== "lobby") {
    const { direct, start, make, submit, records } = context;
    if (phase === "failed") records.publish = async () => ({ status: "unknown" });
    expect(await direct(start)).toEqual({ status: "ok" });
    const score = make(0, 1);
    await advance(keysClose);
    expect(await submit(score)).toMatchObject({ receipt: "accepted" });
    await advance(phase === "failed" ? 30_000 : 5000);
  }
  return context;
}

async function waitingDirector(remaining = 50, mode: HeartbeatPhase = "series") {
  const context = await directorContext(mode);
  expect(context.room.snapshot.phase).toBe(mode === "series" || mode === "cup" ? "break" : mode);
  const { room } = context;
  expect(room.snapshot.absentAt).not.toBeNull();
  const holder = room.lobby.holder;
  const socket = holder.socket!;
  const expiry = Date.now() + RECONNECT_MS;
  holder.seenUntil = expiry;
  room.schedule();
  await advance(RECONNECT_MS - remaining);
  return { ...context, holder, socket, expiry, received: Date.now() };
}

it.each(["write", "reply", "unknown"] as const)(
  "discards a saving heartbeat across a second failure (delayed %s)", async path => {
    const { room, records, direct, start, control, state } = await setup();
    records.publish = async () => ({ status: "unknown" });
    await direct(start);
    await advance(keysClose + 10_001);
    expect(await direct({ ...control, action: "retry", confirmed: true, choice: 1, operationId: id() }))
      .toEqual({ status: "ok" });
    await advance(4990);
    const { progressSeq, absentAt } = room.snapshot;
    expect(room.snapshot).toMatchObject({ phase: "saving", choice: 1 });
    const { holder } = room.lobby;
    const socket = holder.socket!;
    const received = Date.now();
    holder.seenUntil = received + 100;
    const { heartbeat } = records;
    let calls = 0;
    records.heartbeat = async request => {
      calls++;
      if (path === "write") await waitForReply(20);
      const result = path === "unknown" ? { status: "unknown" as const } : await heartbeat(request);
      if (path !== "write") await waitForReply(20);
      return result;
    };
    room.ping(holder, socket, received, received);
    await advance(25);
    expect(room.snapshot).toMatchObject({ phase: "failed", choice: 2, progressSeq });
    expect(calls).toBe(1);
    expect(holder.seenUntil).toBe(received + 100);
    expect(holder.socket).toBe(socket);
    if (path !== "reply") expect((await state()).absentAt).toBe(absentAt);
    records.heartbeat = heartbeat;
    room.ping(holder, socket, Date.now(), Date.now());
    await advance(1);
    expect(holder.seenUntil).toBe(received + 25 + RECONNECT_MS);
    expect((await state()).absentAt).toBe(received + 25 + offset + 120_000);
    room.stop();
  },
);

it.each(heartbeatPhases.flatMap(mode => [-1, 0, 1].map(delta => ({ mode, delta }))))(
  "checks the $mode director heartbeat at silence expiry $delta ms", async ({ mode, delta }) => {
    const { room, records, holder, socket, expiry, received, state } = await waitingDirector(50, mode);
    const { heartbeat } = records;
    const progressSeq = room.snapshot.progressSeq;
    let confirmation: unknown;
    records.heartbeat = async request => {
      await waitForReply(50 + delta);
      const info = await heartbeat(request);
      confirmation = info;
      await waitForReply(40);
      return info;
    };
    room.ping(holder, socket, received, received);
    await advance(55);
    expect(connected(holder)).toBe(false);
    expect(confirmation).toMatchObject({ status: "ok", now: expiry + delta + offset, progressSeq,
      heartbeatUpdated: true, absentAt: expiry + delta + offset + 120_000 });
    const checked = await state();
    expect(checked).toMatchObject({ progressSeq, presenceSeq: holder.pingSequence });
    await advance(45);
    expect(holder.socket).toBe(delta < 0 ? socket : undefined);
    expect(holder.seenUntil).toBe(delta < 0 ? received + RECONNECT_MS : 0);
    expect((await state()).absentAt).toBe(checked.absentAt);
    expect(room.snapshot.absentAt).toBe(checked.absentAt);
    room.stop();
  },
);

it.each(heartbeatPhases.flatMap(mode => [0, 1].map(delta => ({ mode, delta }))))(
  "keeps the $mode director when the heartbeat read crosses silence expiry by $delta ms", async ({ mode, delta }) => {
    const { room, records, holder, socket, expiry, received, state } = await waitingDirector(50, mode);
    const { heartbeat } = records;
    const apply = vi.spyOn(room, "applySnapshot");
    records.heartbeat = async request => {
      await waitForReply(49);
      const result = await heartbeat(request);
      await waitForReply(40);
      const elapsed = 1 + delta;
      return result.status === "ok" ? { ...result, now: result.now + elapsed,
        remainingMs: result.remainingMs - elapsed } : result;
    };
    room.ping(holder, socket, received, received);
    await advance(90);
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ now: expiry + offset + delta,
      heartbeatUpdated: true, presenceSeq: holder.pingSequence }), received);
    expect(room.snapshot.absentAt).toBe(expiry + offset - 1 + 120_000);
    expect((await state()).absentAt).toBe(room.snapshot.absentAt);
    expect(holder.socket).toBe(socket);
    expect(holder.seenUntil).toBe(received + RECONNECT_MS);
    room.stop();
  },
);

it.each([true, false].flatMap(reversed => [-1, 0, 1].map(delta => ({ reversed, delta }))))(
  "reconciles overlapping director heartbeats (reversed=$reversed, second check offset $delta ms)", async ({ reversed, delta }) => {
    const { room, records, holder, socket, expiry, received, state } = await waitingDirector(100, "lobby");
    const { heartbeat } = records;
    const first = holder.pingSequence + 1;
    const writes: number[] = [];
    records.heartbeat = async request => {
      const isFirst = request.sequence === first;
      await waitForReply(isFirst ? 20 : 50 + delta);
      const result = await heartbeat(request);
      if (result.status === "ok" && result.heartbeatUpdated) writes.push(result.now);
      await waitForReply(expiry + (isFirst === reversed ? 20 : 10) - Date.now());
      return result;
    };
    room.ping(holder, socket, received, received);
    await advance(50);
    const second = Date.now();
    room.ping(holder, socket, second, second);
    await advance(60);
    expect(writes).toEqual([expiry + offset - 80, expiry + offset + delta]);
    expect(connected(holder)).toBe(!reversed || delta < 0);
    await advance(10);
    const latest = { presenceSeq: first + 1, absentAt: expiry + offset + delta + 120_000 };
    expect(await state()).toMatchObject(latest);
    expect(room.snapshot).toMatchObject(latest);
    expect(holder.socket).toBe(socket);
    expect(holder.seenUntil).toBe(second + RECONNECT_MS);
    room.stop();
  },
);

it.each(["progress", "logout", "takeover", "replace", "timeout", "retry", "duplicate"] as const)(
  "cannot bridge director silence with a superseded check after %s", async path => {
    const { room, records, holder, socket, received, connected: attach } = await waitingDirector(100, "lobby");
    const { heartbeat } = records;
    const first = holder.pingSequence + 1;
    let attempts = 0;
    records.heartbeat = async request => {
      if (request.sequence !== first) {
        await waitForReply(50);
        const result = await heartbeat(request);
        await waitForReply(10);
        return result;
      }
      if (++attempts === 1 && path === "retry") return { status: "unknown" };
      await waitForReply(20);
      if (path === "duplicate") await heartbeat(request);
      const result = await heartbeat(request);
      await waitForReply(path === "timeout" ? 2181 : 100);
      // A retry or duplicate only proves the time of the read, here exactly E.
      return result.status === "ok" && (path === "retry" || path === "duplicate")
        ? { ...result, now: result.now + 80, remainingMs: result.remainingMs - 80 } : result;
    };
    room.ping(holder, socket, received, received);
    await advance(50);
    room.ping(holder, socket, Date.now(), Date.now());
    await advance(60);
    expect(connected(holder)).toBe(false);
    expect(room.snapshot.presenceSeq).toBe(first + 1);
    if (path === "progress") room.update({ ...room.snapshot, progressSeq: room.snapshot.progressSeq + 1 }, Date.now());
    if (path === "logout") room.revoke(holder.session.key);
    if (path === "takeover") room.update({ ...room.snapshot, controlGeneration: 2, heldControlGeneration: 2 }, Date.now());
    if (path === "replace") {
      room.sockets.drop(holder);
      attach(holder);
      holder.seenUntil = Date.now() + 500;
    }
    const replacement = path === "replace" ? holder.socket : undefined;
    const until = replacement ? holder.seenUntil : 0;
    await advance(path === "timeout" ? 2092 : 11);
    expect(holder.socket).toBe(replacement);
    expect(holder.seenUntil).toBe(until);
    expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining('"type":"pong"'));
    room.stop();
  },
);

it("uses the read time even when a retry updates presence just before silence expiry", async () => {
  const { room, records, holder, socket, expiry, received, state } = await waitingDirector(50, "lobby");
  const { heartbeat } = records;
  let calls = 0;
  records.heartbeat = async request => {
    if (++calls === 1) return { status: "unknown" };
    await waitForReply(49);
    const result = await heartbeat(request);
    await waitForReply(40);
    return result.status === "ok" ? { ...result, now: result.now + 1, remainingMs: result.remainingMs - 1 } : result;
  };
  room.ping(holder, socket, received, received);
  await advance(90);
  expect(calls).toBe(2);
  expect((await state()).absentAt).toBe(expiry + offset - 1 + 120_000);
  expect(holder.socket).toBeUndefined();
  room.stop();
});

it("does not treat a reissued sequence as a new heartbeat write", async () => {
  const { room, records, holder, socket, received, state } = await waitingDirector();
  const { heartbeat } = records;
  records.heartbeat = async request => {
    await heartbeat(request);
    await waitForReply(50);
    return heartbeat(request);
  };
  room.ping(holder, socket, received, received);
  await advance(60);
  expect((await state()).absentAt).toBe(received + offset + 120_000);
  expect(holder.socket).toBeUndefined();
  room.stop();
});

it("does not use the original heartbeat write to rescue a retry read at silence expiry", async () => {
  const { room, records, holder, socket, received, state } = await waitingDirector(2250);
  const { heartbeat } = records;
  let calls = 0;
  records.heartbeat = async request => {
    if (++calls === 1) {
      const result = await heartbeat(request);
      await waitForReply(2400);
      return result;
    }
    await waitForReply(50);
    return heartbeat(request);
  };
  room.ping(holder, socket, received, received);
  await advance(2401);
  expect(calls).toBe(2);
  expect(holder.seenUntil).toBe(0);
  expect((await state()).absentAt).toBe(received + offset + 120_000);
  expect(holder.socket).toBeUndefined();
  room.stop();
});

it.each(["denied", "timeout", "logout", "replace", "takeover", "progress", "closed"] as const)(
  "discards a delayed director heartbeat after %s", async path => {
    const { room, records, holder, socket, received, connected: attach } = await waitingDirector();
    const { heartbeat } = records;
    let calls = 0;
    records.heartbeat = async request => {
      calls++;
      const result = path === "denied" ? { status: "denied" as const } : await heartbeat(request);
      await waitForReply(path === "timeout" ? 2201 : 80);
      return result;
    };
    room.ping(holder, socket, received, received);
    await advance(55);
    expect(holder.socket).toBe(socket);
    expect(connected(holder)).toBe(false);
    room.ping(holder, socket, Date.now(), Date.now());
    if (path === "logout") room.revoke(holder.session.key);
    if (path === "closed") room.update({ ...room.snapshot, phase: "closed" }, Date.now());
    if (path === "takeover") room.update({ ...room.snapshot, controlGeneration: 2, heldControlGeneration: 2 }, Date.now());
    if (path === "progress") room.update({ ...room.snapshot, progressSeq: room.snapshot.progressSeq + 1 }, Date.now());
    if (path === "replace") {
      room.sockets.drop(holder);
      attach(holder);
      holder.seenUntil = Date.now() + 500;
    }
    const replacement = holder.socket, until = holder.seenUntil;
    await advance(path === "timeout" ? 2145 : 30);
    expect(holder.socket).toBe(path === "replace" ? replacement : undefined);
    expect(holder.seenUntil).toBe(path === "replace" ? until : 0);
    await advance(5);
    expect(calls).toBe(1);
    expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining('"type":"pong"'));
    room.stop();
  },
);

it("bounds each heartbeat attempt separately and counts silence from the original ping", async () => {
  const { room, records, holder, socket, received } = await waitingDirector(2250);
  const { heartbeat } = records;
  const attempts: number[] = [];
  records.heartbeat = async request => {
    attempts.push(Date.now() - received);
    if (attempts.length === 1) {
      await waitForReply(2300);
      return { status: "unknown" };
    }
    const result = await heartbeat(request);
    await waitForReply(2199);
    return result;
  };
  room.ping(holder, socket, received, received);
  await advance(4398);
  expect(attempts).toEqual([0, 2200]);
  expect(connected(holder)).toBe(false);
  await advance(1);
  expect(holder.socket).toBe(socket);
  expect(holder.seenUntil).toBe(received + RECONNECT_MS);
  room.stop();
});

it.each([
  { sent: 1, upper: 2, absent: false },
  { sent: 0, upper: 3, absent: true },
  { sent: 1, upper: 2, absent: true, sealed: true },
])("dates relay handoff before dropping a denied registration %o", async ({ sent, upper, absent, sealed }) => {
  const { room, records, direct, start, view } = await setup(false, true, undefined, relay);
  expect(await direct(start)).toEqual({ status: "ok" });
  const runner = room.lobby.players[2];
  const login = runner.login!;
  login.session.expires = handoff + offset + 3;
  room["latestOffset"] = offset + 3;
  vi.setSystemTime(handoff + sent);
  if (sealed) room.progress.cutoff();
  const { register } = records;
  records.register = request => {
    vi.setSystemTime(handoff + 3);
    return register(request);
  };
  expect(await room.register(login)).toMatchObject({ status: "denied" });
  expect(room.revocation(login.session.key)?.checkedAt).toBe(login.session.expires);
  expect(runner.socket).toBeUndefined();
  expect(view(2).race?.absent).toBe(absent ? true : undefined);
  expect(view(2).game?.startsAt).toBe(absent ? undefined : handoff + offset + 3000);
  expect(room.d1UpperBound(handoff)).toBe(handoff + offset + upper);
  room.stop();
});

it.each([
  { read: 2800, delay: 2801, expires: 300, upper: 100, accepted: true },
  { read: 2800, delay: 2801, expires: -2199, accepted: false },
  { read: 2800, delay: 3000, expires: 300, accepted: false },
  { read: 100, delay: 2801, expires: -2300, accepted: false },
  { read: 2800, delay: 2801, expires: 300, denied: true, accepted: false },
  { read: 2800, delay: 2801, expires: 300, upper: Infinity, accepted: false },
])("bounds relay presence at receipt of the D1 reply %o", async ({ read, delay, expires, denied, upper = 0, accepted }) => {
  const ctx = await setup(false, true, undefined, relay);
  const { room, direct, start, view } = ctx;
  expect(await direct(start)).toEqual({ status: "ok" });
  const runner = room.lobby.players[2];
  runner.seenUntil = handoff;
  await advance(handoff - 5000 - Date.now());
  const { session } = runner.login!;
  session.expires = handoff + offset + expires;
  database.prepare("UPDATE room_live_logins SET expires_at=? WHERE login_key=?").run(session.expires, session.key);
  // Avoid maintenance reads narrowing the chosen interval mid-flight.
  room["latestOffset"] = offset + upper;
  const { authorize } = ctx.records;
  vi.spyOn(ctx.records, "authorize").mockImplementationOnce(async request => {
    vi.setSystemTime(handoff - 5000 + read);
    const result = await authorize(request);
    expect(result).toMatchObject({ status: "ok", allowed: ["3"] });
    vi.setSystemTime(handoff - 5000 + delay);
    return denied ? { ...result, allowed: [] } : result;
  });
  room.ping(runner, runner.socket!, Date.now(), Date.now());
  await advance(0);
  expect(Date.now()).toBe(handoff - 5000 + delay);
  expect(runner.seenUntil > handoff).toBe(accepted);
  vi.setSystemTime(handoff);
  room.progress.cutoff();
  expect(!!view(2).game?.words).toBe(accepted);
  room.stop();
});

it.each(["director", "player", "runner"] as const)("accepts a late D1 check during %s reconnect", async role => {
  const { room, actor, socket, received, approve } = await delayedAuth(role, 2500, 1800);
  await approve();
  expect(actor.socket).toBe(socket);
  expect(actor.seenUntil).toBe(received + RECONNECT_MS);
  room.stop();
});

it("bounds the break director's heartbeat at approval", async () => {
  const { room, records, holder, received, socket } = await waitingDirector(1900);
  const { heartbeat } = records;
  records.heartbeat = async request => {
    await waitForReply(1800);
    const result = await heartbeat(request);
    await waitForReply(150);
    return result.status === "ok" ? { ...result, remainingMs: 400 } : result;
  };
  room.ping(holder, socket, received, received);
  await advance(1950);
  expect(holder.seenUntil).toBe(received + RECONNECT_MS);
  room.stop();
});

it("keeps the earlier broadcast expiry when presence is still provable", async () => {
  const { room, records } = await setup(false, true, undefined, wins);
  const who = target(room.lobby.players[0]);
  await room.grant([who]);
  const { authorize } = records;
  vi.spyOn(records, "authorize").mockImplementationOnce(async request => {
    vi.setSystemTime(Date.now() + 1800);
    const result = await authorize(request);
    return result.status === "ok" ? { ...result, remainingMs: 500 } : result;
  });
  const grant = await room.grant([who]);
  expect(grant?.allowed(who)).toBe(true);
  expect(grant?.freshForPresence(who)).toBe(true);
  expect(grant?.fresh(who)).toBe(false);
  expect(grant?.closesAt).toBe(room.now() - 1300);
  vi.setSystemTime(Date.now() + 500);
  expect(grant?.freshForPresence(who)).toBe(false);
  room.stop();
});

it.each([
  [2999, "denied"], [3000, "denied"], [3100, "denied"], [3100, "allowed"], [3100, "unknown"],
] as const)("handles a relay ping after %i ms (%s) across the grant timeout", async (delay, outcome) => {
  const ctx = await setup(false, true, undefined, relay);
  const { room, direct, start, view } = ctx;
  expect(await direct(start)).toEqual({ status: "ok" });
  const runner = room.lobby.players[2];
  runner.seenUntil = handoff + 500;
  await advance(handoff - 3200 - Date.now());
  await delayedPing(ctx, runner, delay, outcome);
  await advance(3100);
  if (outcome !== "denied") expect(runner.seenUntil).toBe(handoff + 500);
  await advance(100);
  expect(!!view(2).game?.words).toBe(outcome !== "denied");
  expect(!!view(2).race?.absent).toBe(outcome === "denied");
  room.stop();
});

it.each([2999, 3000, 3100])("bounds an approval at %i ms even when the timeout callback is delayed", async delay => {
  const { room, records } = await setup(false);
  const who = target(room.lobby.players[0]);
  const { authorize } = records;
  vi.spyOn(records, "authorize").mockImplementationOnce(async request => {
    const result = await authorize(request);
    vi.setSystemTime(Date.now() + delay);
    return result;
  });
  const work = vi.fn(() => ({ status: "ok" as const }));
  expect(await room.authorize(who, work)).toMatchObject({ status: delay < 3000 ? "ok" : "pending" });
  expect(work).toHaveBeenCalledTimes(Number(delay < 3000));
  room.stop();
});

it.each(["heartbeat", "start"] as const)(
  "observes expiry after a waiter times out and honors a competing %s in either order", async extension => {
    const { room, state } = await setup();
    await advance(1);
    vi.setSystemTime(room.snapshot.absentAt! - offset - 3);
    const who = target(room.lobby.players[0]);
    const prior = await room.grant([who]);
    const lobby = await state();
    const sent = Date.now();
    const late = new Promise<void>(resolve => setTimeout(resolve, 3))
      .then(async () => ({ ...await state(), status: "ok" as const }));
    const wait = room.waitSnapshot(late, sent, 1);
    await advance(2);
    expect(await wait).toBeUndefined();
    expect(prior?.fresh(who)).toBe(true);
    await advance(1);
    const expired = await late;
    expect(expired.remainingMs).toBe(0);
    expect(room.stopped).toBe(false);
    expect(prior?.allowed(who)).toBe(false);
    expect(room.available).toBe(false);
    room.observeSnapshot(lobby, sent);
    expect(room.available).toBe(false);

    // Model replies from a competing extension without applying either
    // transition to the room's roster or installing a new game.
    const extended = extension === "heartbeat"
      ? { ...lobby, presenceSeq: lobby.presenceSeq + 1, absentAt: expired.now + 1000 }
      : { ...lobby, progressSeq: lobby.progressSeq + 1, phase: "playing" as const, absentAt: null };
    room.observeSnapshot({ ...extended, now: expired.now, remainingMs: 1000 }, sent);
    expect(room.available).toBe(true);
    room.observeSnapshot(expired, sent);
    expect(room.available).toBe(true);
    room.stop();
  });

it.each(["closed", "other room", "other generation", "old lobby", "denied", "unknown", "timeout"] as const)(
  "invalidates grants only when unconditional Room.inspect confirms closure or absence of this room generation (%s)", async path => {
    const { room, records } = await setup();
    await advance(1);
    const who = target(room.lobby.players[0]);
    const prior = await room.grant([who]);
    expect(prior?.allowed(who)).toBe(true);
    expect(prior?.fresh(who)).toBe(true);
    const snapshot = { ...room.snapshot, status: "ok" as const, phase: "closed" as const,
      controlGeneration: 0, heldControlGeneration: null, remainingMs: 0 };
    if (path === "other room") snapshot.matchId = id();
    if (path === "other generation") snapshot.generation++;
    vi.spyOn(records, "inspect").mockImplementationOnce(async () => {
      if (path === "old lobby") return { ...snapshot, phase: "lobby" };
      if (path === "timeout") return new Promise<never>(() => {});
      if (path === "denied" || path === "unknown") return { status: path };
      return snapshot;
    });
    const work = vi.fn(() => ({ status: "ok" as const }));
    const check = room.inspect(work);
    if (path === "timeout") await advance(5001);
    const invalidated = path === "closed" || path === "denied";
    const refused = invalidated || path === "old lobby";
    expect(await check).toMatchObject({ status: refused ? "closed" : "pending" });
    expect(work).not.toHaveBeenCalled();
    expect(prior?.allowed(who)).toBe(!invalidated);
    expect(prior?.fresh(who)).toBe(!invalidated);
    const next = await room.grant([who]);
    if (invalidated) expect(next).toBeUndefined();
    else expect(next?.allowed(who)).toBe(true);
    room.stop();
  });

it("reports a director refusal during socket authentication before the next ticket request", async () => {
  const {room, records, socket, approve} = await delayedAuth("director");
  database.prepare("UPDATE tournament_organizers SET status='revoked'").run();
  const info = await records.inspect(room.scope);
  if (info.status !== "ok") throw new Error("missing room");
  room.update(info, Date.now());
  await approve();
  expect(socket.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({type:"signed-out"}));
  expect(socket.close).toHaveBeenCalledOnce();
  room.stop();
});

async function delayedLoginCheck(context: Awaited<ReturnType<typeof setup>>, registration: boolean, info = false) {
  const { room, records, db, logins } = context;
  const identity = { ...logins[0], session: { ...logins[0].session, key: id() } };
  const invite = { action: "invite" as const, invite: room.lobby.invite, screenProof: id() };
  const { register, authorize } = records;
  let read!: () => void, release!: () => void;
  const beforeRead = new Promise<void>(resolve => { read = resolve; });
  const beforeDelivery = new Promise<void>(resolve => { release = resolve; });
  const lookup = vi.spyOn(records, "authorize");
  const issue = async () => {
    const entry = await room.run({ command: invite, identity });
    if (entry.status !== "admitted") throw new Error("missing receipt");
    return { ...room.scope, screenProof: invite.screenProof, receipt: entry.receipt, action: "info" as const };
  };
  const notice = info ? await issue() : undefined;
  if (registration) vi.spyOn(records, "register").mockImplementationOnce(async request => {
    await beforeRead;
    return register(request);
  });
  else lookup.mockImplementationOnce(async request => {
    await beforeRead;
    return authorize(request);
  });
  const first = room.run({ command: notice ?? invite, identity });
  await advance(registration ? 5001 : 3001);
  expect(await first).toMatchObject({ status: "pending" });
  expect(room.revocation(identity.session.key)).toBeUndefined();
  const hold = () => {
    let approved = false;
    lookup.mockImplementationOnce(async request => {
      const result = await authorize(request);
      approved = result.status === "ok" && result.allowed.includes(request.targets[0].id) &&
        request.targets[0].session?.key === identity.session.key;
      await beforeDelivery;
      return result;
    });
    return async () => {
      await advance(1);
      expect(approved).toBe(true);
      await retireLiveLogin(db, identity.session);
      read();
      await advance(0);
      release();
    };
  };
  return { identity, invite, notice, issue, hold };
}

it.each(["info", "invite", "apply", "return"] as const)(
  "blocks a stale %s approval after a late login refusal before seating", async path => {
    const context = await setup(false);
    const { room, seats } = context;
    const player = room.lobby.players[0];
    room.sockets.drop(player);
    if (path !== "return") room.lobby.remove(player);
    const check = await delayedLoginCheck(context, path === "apply" || path === "invite", path === "info");
    const { identity, invite, hold } = check;
    const notice = check.notice ?? await check.issue();
    if (path === "apply") expect((await room.run({ command: notice, identity })).status).toBe("info");
    const command: Command = path === "return" ? { ...room.scope, action: "return", operationId: id(),
      returnProof: seats[0].returnProof, nextReturnProof: id(), screenProof: id() } :
      path === "apply" ? { ...notice, action: "apply", operationId: id(), returnProof: id(),
        team: "blue", name: "参加者", accepted: true, noticeVersion: room.lobby.info.noticeVersion } :
      path === "info" ? notice : invite;
    const deliver = hold();
    const retry = room.run({ command, identity });
    await deliver();
    expect((await retry).status).toBe(path === "invite" ? "login" : "denied");
    expect(room.lobby.players.some(p => p.login?.session.key === identity.session.key)).toBe(false);
    expect(await room.run({ command: notice, identity })).toMatchObject({ reason: "expired" });
    expect(room.revocation(identity.session.key)).toBeUndefined();
    const next = { ...identity, session: { ...identity.session, key: id() } };
    expect((await room.run({ command: invite, identity: next })).status).toBe("admitted");
    room.stop();
  });

it.each(["scores", "withdraw", "replaced", "settled"] as const)(
  "checks a late login refusal from before the seat binding (%s)", async path => {
    const action = path === "withdraw" ? "withdraw" : "scores";
    const context = await setup(false);
    const { room, seats, direct, start, make, submit, view } = context;
    const { identity, hold } = await delayedLoginCheck(context, action === "scores");
    expect(await direct(start)).toEqual({ status: "ok" });
    const score = make(0);
    await advance(keysClose - Number(action === "withdraw") * 500);
    room.sockets.drop(room.lobby.players[0]);
    const returnProof = id();
    expect(await room.run({ identity, command: { ...room.scope, action: "return", operationId: id(),
      screenProof: score.screenProof, inputProof: score.inputProof, returnProof: seats[0].returnProof,
      nextReturnProof: returnProof } })).toMatchObject({ status: "seated" });
    await advance(1);
    const current = { ...score, returnProof, seatVersion: score.seatVersion + 1 };
    if (path === "settled") expect(await submit(current, identity)).toMatchObject({ receipt: "accepted" });
    const deliver = hold();
    const reply = submit(action === "scores" ? current : { ...current, action }, identity);
    if (path === "replaced") {
      const next = { ...identity, session: { ...identity.session, key: id() } };
      expect(await room.run({ identity: next, command: { ...room.scope, action: "return", operationId: id(),
        screenProof: score.screenProof, inputProof: score.inputProof, returnProof, nextReturnProof: id() } }))
        .toMatchObject({ status: "seated" });
    }
    await deliver();
    expect(await reply).toMatchObject({ reason: "login-required" });
    expect(view(0).game?.receipt).toBe(path === "settled" ? "accepted" : undefined);
    expect(room.pendingSubmissions.size).toBe(0);
    expect(room.revocation(identity.session.key)).toBeDefined();
    room.stop();
  });

it.each(["closed", "deadline", "logout", "unknown", "timeout"])(
  "distinguishes room and login rejection on return before local shutdown (%s)", async path => {
    const { room, records, seats, logins, db } = await setup(false);
    const identity = logins[0];
    room.sockets.drop(room.lobby.players[0]);
    if (path === "closed" || path === "logout") {
      expect(await records.close({ ...room.scope, reason: "lost" })).toMatchObject({ phase: "closed" });
      if (path === "logout") await retireLiveLogin(db, identity.session);
    } else if (path === "deadline") {
      database.prepare("UPDATE tournament_rooms SET absent_at=?").run(Date.now() + offset);
    } else if (path === "unknown") vi.spyOn(records, "register").mockResolvedValueOnce({ status: "unknown" });
    else vi.spyOn(records, "register").mockReturnValueOnce(new Promise(() => {}));
    const lookup = vi.spyOn(records, "authorize");
    const reply = room.run({ identity, command: { ...room.scope, action: "return", operationId: id(),
      returnProof: seats[0].returnProof, nextReturnProof: id(), screenProof: id() } });
    if (path === "timeout") await advance(5001);
    expect(await reply).toMatchObject(path === "logout" ? { status: "denied", reason: "login-required" } :
      { status: path === "unknown" || path === "timeout" ? "pending" : "closed" });
    expect(!!room.revocation(identity.session.key)).toBe(path === "logout");
    expect(lookup.mock.calls.some(([request]) => request.targets.some(t => t.id === "1"))).toBe(false);
    room.stop();
  });

it("dates a revoked login only for the matching room generation even after closure", async () => {
  const { room, records, logins, db } = await setup(false);
  const request = { ...room.scope, ...logins[0] };
  const other = { ...request, generation: request.generation + 1 };
  expect(await records.register(other)).toEqual({ status: "denied", roomUnavailable: true });
  expect(await records.close({ ...room.scope, reason: "lost" })).toMatchObject({ phase: "closed" });
  await retireLiveLogin(db, request.session);
  expect(await records.register(other)).toEqual({ status: "denied" });
  expect(await records.register(request)).toEqual({ status: "denied", loginInvalidAt: Date.now() + offset, roomUnavailable: true });
  room.stop();
});

it("does not restart admission or report logout after D1 closes the room", async () => {
  const { room, records, logins } = await setup(false);
  const identity = logins[0];
  const invite = { action: "invite" as const, invite: room.lobby.invite, screenProof: id() };
  const prompt = await room.run({ command: invite, identity: null });
  if (prompt.status !== "login") throw new Error("missing exchange");
  expect(await records.close({ ...room.scope, reason: "lost" })).toMatchObject({ phase: "closed" });
  const inspect = vi.spyOn(room, "inspect");
  const authorize = vi.spyOn(room, "authorize");
  const command = { action: "exchange-status" as const, exchange: prompt.exchange,
    screenProof: invite.screenProof, operationId: id() };
  expect(await room.run({ command, identity })).toMatchObject({ status: "closed" });
  expect(await room.run({ command: invite, identity })).toMatchObject({ status: "closed" });
  expect(inspect).not.toHaveBeenCalled();
  expect(authorize).not.toHaveBeenCalled();
  expect(room.revocation(identity.session.key)).toBeUndefined();
  room.stop();
});

it.each(["closed", "deadline", "logout", "late", "late logout"])(
  "blocks another player's earlier grant and delayed score after registration confirms room loss (%s)", async path => {
    const { room, records, db, logins, direct, start, make, submit, view } = await setup(false);
    expect(await direct(start)).toEqual({ status: "ok" });
    const score = make(0);
    const late = path.startsWith("late");
    const logout = path.endsWith("logout");
    const login = logins[1];
    await advance(keysClose - (late ? 5001 : 0));
    let read!: () => void;
    const wait = new Promise<void>(resolve => { read = resolve; });
    const { register, authorize } = records;
    const registration = vi.spyOn(records, "register").mockImplementationOnce(async request => {
      await wait;
      return register(request);
    });
    const check = room.register(login);
    if (late) {
      await advance(5001);
      expect(await check).toMatchObject({ status: "pending" });
    }
    const who = target(room.lobby.players[0]);
    const prior = await room.grant([who]);
    expect(prior?.allowed(who)).toBe(true);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(records, "authorize").mockImplementationOnce(async request => {
      const result = await authorize(request);
      expect(result).toMatchObject({ status: "ok", allowed: ["1"] });
      await gate;
      return result;
    });
    const pending = submit(score);
    await advance(1);
    expect(room.pendingSubmissions.size).toBe(1);
    const socket = room.lobby.players[0].socket!;
    vi.mocked(socket.send).mockClear();
    let approved = false;
    vi.mocked(records.authorize).mockImplementationOnce(async request => {
      const result = await authorize(request);
      approved = result.status === "ok" && result.allowed.includes(who.id);
      await gate;
      return result;
    });
    const broadcast = room.sockets["broadcast"](room.sockets["revision"]);
    await advance(1);
    expect(approved).toBe(true);
    if (path === "deadline") database.prepare("UPDATE tournament_rooms SET absent_at=?").run(Date.now() + offset);
    else expect(await records.close({ ...room.scope, reason: "lost" })).toMatchObject({ phase: "closed" });
    if (logout) await retireLiveLogin(db, login.session);
    read();
    await registration.mock.results[0].value;
    if (!late) expect(await check).toMatchObject(logout ? { reason: "login-required" } : { status: "closed" });
    release();
    await Promise.all([pending, broadcast]);
    expect(socket.send).not.toHaveBeenCalled();
    expect.soft(view(0).game?.receipt).toBeUndefined();
    expect.soft(prior?.fresh(who)).toBe(false);
    expect.soft(prior?.freshForSubmission(who)).toBe(false);
    expect.soft(prior?.allowed(who)).toBe(false);
    expect(room.revocation(login.session.key)?.checkedAt).toBe(logout ? Date.now() + offset : undefined);
    expect(room.stopped).toBe(false);
    await room.check();
    expect(room.stopped).toBe(true);
  });

it.each(["tournamentId", "matchId", "generation"] as const)(
  "ignores both registration denials from a different %s", async field => {
    const { room, logins } = await setup(false);
    const who = target(room.lobby.players[0]);
    const prior = await room.grant([who]);
    const sent = Date.now();
    const lower = room.d1LowerBound(sent);
    const scope = { ...room.scope };
    if (field === "generation") scope.generation++;
    else scope[field] = id();
    const login = logins[0];
    const reply = await room.waitSnapshot(Promise.resolve({
      status: "denied", roomUnavailable: true, loginInvalidAt: lower + 1000,
    }), sent, undefined, { login, bound: true, scope });
    expect(reply).toBeUndefined();
    expect(room.d1LowerBound(sent)).toBe(lower);
    expect(room.revocation(login.session.key)).toBeUndefined();
    expect(prior?.allowed(who)).toBe(true);
    room.stop();
  });
