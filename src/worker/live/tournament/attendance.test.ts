import { expect, it, vi } from "vitest";
import { matchExample, scopeExample } from "../../../shared/tournament/examples";
import { target } from "./lobby";
import { advance, database, id, keysClose, relayKeysClose, offset, setup, time } from "./testing";

const relay = { ...matchExample, config: { mode: "relay", teamCount: 2, teamSize: 2, signupMinutes: 60 } } as const;

it.each(["guest", "director"])("checks %s silence in the start write before the disconnect reaches D1", async role => {
  const { room, records, direct, start, state } = await setup(false, false, undefined, matchExample, 700);
  const actor = role === "guest" ? room.lobby.players[3] : room.lobby.holder;
  actor.seenUntil = Date.now() + 10_000;
  const write = records.start;
  records.start = request => {
    vi.setSystemTime(actor.seenUntil);
    return write(request);
  };
  expect((await direct(start)).status).toBe("denied");
  expect(await state()).toMatchObject({ phase: "lobby", startedAt: null });
  room.stop();
});

it("recovers a start committed one ms before expiry after losing the reply", async () => {
  const { room, records, direct, start, state, view } = await setup(false, false, undefined, matchExample, 700);
  const player = room.lobby.players[1];
  const until = Date.now() + 10_000;
  player.seenUntil = until;
  const write = records.start;
  records.start = async request => {
    vi.setSystemTime(until - 1);
    expect(await write(request)).toMatchObject({ phase: "playing" });
    vi.setSystemTime(until + 1);
    expect(await write(request)).toMatchObject({ startedAt: until - 1 + offset });
    return { status: "unknown" };
  };
  expect(await direct(start)).toEqual({ status: "ok" });
  const game = view(1).game!;
  expect(game.words).toBeDefined();
  expect(await direct(start)).toEqual({ status: "ok" });
  expect(view(1).game?.roundId).toBe(game.roundId);
  expect((await state()).progressSeq).toBe(1);
  room.stop();
});

it("keeps the relay running when both first runners disconnect between commit and signal", async () => {
  const { room, records, direct, start, view, state } = await setup(false, false, undefined, relay);
  const write = records.start;
  records.start = async request => {
    const result = await write(request);
    expect(result).toMatchObject({ phase: "playing" });
    for (const player of room.lobby.players.slice(0, 2)) room.sockets.drop(player);
    return result;
  };
  expect(await direct(start)).toEqual({ status: "ok" });
  for (const i of [0, 1]) {
    expect(view(i).race?.absent).toBe(true);
    expect(view(i).game).toBeUndefined();
  }
  await advance(relayKeysClose);
  expect((await state()).phase).toBe("playing");
  expect(view(2).game?.startsAt).toBe(time + offset + relayKeysClose + 3000);
  room.stop();
});

it("seals attendance before late expiry and reload without giving the new screen the input", async () => {
  const { room, direct, start, view } = await setup(false, false, undefined, relay);
  const [runner, absent] = room.lobby.players.slice(2);
  runner.seenUntil = time + relayKeysClose + 1;
  absent.seenUntil = time + relayKeysClose;
  await direct(start);
  vi.setSystemTime(time + relayKeysClose + 2);
  room.sockets.expire();
  const game = view(2).game!;
  expect(game?.words).toBeDefined();
  expect(view(3).race?.absent).toBe(true);
  expect(await room.run({ identity: null, command: { ...scopeExample, action: "return", operationId: id(),
    returnProof: runner.returnProof, screenProof: id(), nextReturnProof: id() } })).toMatchObject({ status: "seated" });
  expect(view(2).game?.roundId).toBe(game.roundId);
  expect(view(2).game?.words).toBeUndefined();
  await advance(1);
  expect(view(2).race?.absent).toBeUndefined();
  room.stop();
});

it.each([0, 1, 1000])("bounds the anchor by the real signal with %i ms of extra delay", async delay => {
  const { room, records, direct, start, view, finish, state, result } = await setup(false, false, undefined, relay, 700);
  const limit = time + 3_527_000;

  for (const actor of room.lobby.actors()) actor.seenUntil = limit + 9000;
  const holder = room.lobby.holder;
  const timer = setInterval(() => room.ping(holder, holder.socket!, Date.now(), Date.now()), 100_000);
  await advance(limit - Date.now() - (delay === 1000 ? 0 : 1000));
  clearInterval(timer);
  const sent = Date.now();
  const write = records.start;
  records.start = async request => {
    const response = await write(request);
    expect(response).toMatchObject({ phase: "playing" });
    vi.setSystemTime(limit + delay);
    return delay === 1 ? { status: "unknown" } : response;
  };
  const reply = await direct(start);
  expect((await state()).startedAt).toBe(sent + offset);
  if (delay) {
    expect(reply.status).toBe("closed");
    expect(finish).toHaveBeenCalledWith("lost");
    expect(result().result_json).toBeNull();
  } else {
    expect(reply.status).toBe("ok");
    expect(view(0).game).toBeDefined();
  }
  room.stop();
});

it("checks silence after the roster update in the same D1 batch", async () => {
  const { room, direct, start, state } = await setup(false, false);
  room.lobby.players[0].seenUntil = Date.now() + 1;
  database.exec(`CREATE TEMP TRIGGER tick_before_start AFTER UPDATE OF roster_version ON tournament_rooms
    BEGIN SELECT advance_one_ms(); END;`);
  expect((await direct(start)).status).toBe("denied");
  expect(await state()).toMatchObject({ phase: "lobby", now: time + offset + 1 });
  room.stop();
});

it("accepts same-ms first preparation and freezes the next screen before a late close", async () => {
  const { room, direct, start, view, seats } = await setup(false, false, undefined, relay);
  const first = room.lobby.players[0];
  first.confirmed = false;
  expect(await room.run({ identity: null, command: { ...seats[0], action: "confirm",
    revision: room.lobby.revision, inputProof: seats[0].inputProof! } })).toEqual({ status: "ok" });
  expect(await direct(start)).toEqual({ status: "ok" });
  expect(view(0).game?.words).toBeDefined();
  await advance(1);
  vi.setSystemTime(time + relayKeysClose + 1);
  room.sockets.drop(room.lobby.players[2]);
  const game = view(2).game!;
  expect(game?.words).toBeDefined();
  expect(game.startsAt).toBe(time + offset + relayKeysClose + 3000);
  await advance(5);
  expect(view(2).game?.roundId).toBe(game.roundId);
  room.stop();
});

async function pendingFirstStart(match: typeof matchExample, committed = true) {
  const context = await setup(false, true, undefined, match);
  const { records, direct, start, state, room, control, seats, logins } = context;
  const { start: write, fence, disconnected } = records;
  expect(await direct({ ...control, action: "confirm", revision: start.revision })).toEqual({ status: "ok" });
  records.start = async request => {
    if (committed) expect(await write(request)).toMatchObject({ phase: "playing" });
    return { status: "unknown" };
  };
  records.fence = async () => ({ status: "unknown" });
  records.disconnected = vi.fn(async request => {
    await disconnected(request);
    return { status: "unknown" as const };
  });
  expect(await direct(start)).toMatchObject({ status: "pending" });
  expect((await state()).phase).toBe(committed ? "playing" : "lobby");
  const player = room.lobby.players[0];
  room.sockets.drop(player);
  await advance(1);
  expect(records.disconnected).toHaveBeenCalledOnce();
  expect(player.confirmed).toBe(false);
  expect(player.inputProof).toBe(seats[0].inputProof);
  const resolve = async () => {
    records.fence = fence;
    return direct({ ...control, action: "operation-status", operation: "start", operationId: start.operationId });
  };
  const reconnect = async (index = 0) => {
    const ticket = await room.run({ command: { ...seats[index], action: "ticket" }, identity: logins[index] });
    if (ticket.status !== "ticket") throw new Error("missing ticket");
    let receive!: (event: { data: string }) => void;
    const socket = {
      accept() {}, send() {}, close() {},
      addEventListener(type: string, callback: typeof receive) {
        if (type === "message") receive = callback;
      },
    };
    vi.stubGlobal("WebSocketPair", class { 0 = {}; 1 = socket; });
    vi.stubGlobal("Response", class {});
    try {
      room.sockets.accept(logins[index]);
    } finally {
      vi.unstubAllGlobals();
    }
    receive({ data: JSON.stringify({ type: "auth", ticket: ticket.ticket }) });
    await advance(0);
    expect(room.lobby.players[index].socket).toBe(socket);
  };
  return { ...context, resolve, reconnect };
}

const firstStarts = [
  matchExample,
  { ...matchExample, config: { mode: "wins", teamSize: 2, signupMinutes: 5 } },
  relay,
  { ...matchExample, config: { mode: "relay", teamSize: 2, teamCount: 3, signupMinutes: 5 } },
  { ...matchExample, config: { mode: "cup", size: 4, replySeconds: 60, signupMinutes: 5 } },
  { ...matchExample, config: { mode: "series", teamSize: 2, signupMinutes: 5 } },
] as const;

it.each(firstStarts.flatMap(match => [true, false].map(early => ({ match, early }))))(
  "retains original preparation at first signal ($match.config.mode, reconnect before signal $early)",
  async ({ match, early }) => {
    const { room, resolve, reconnect, view, make, submit, seats, logins, start } = await pendingFirstStart(match);
    if (early) {
      await reconnect();
      expect(await room.run({ identity: logins[0], command: { ...seats[0], action: "decline", confirmed: true,
        revision: start.revision } })).toMatchObject({ status: "denied" });
    }
    expect(await resolve()).toEqual({ status: "ok" });
    if (!early) await reconnect();
    if (!early && match.config.mode === "relay") {
      expect(view(0).roster.find(p => p.self)?.confirmed).toBe(false);
      expect(view(0).race?.absent).toBe(true);
      expect(view(0).game).toBeUndefined();
    } else {
      expect(view(0).game?.words).toBeDefined();
      expect(view(0).roster.find(p => p.self)?.confirmed).toBe(true);
      const score = make(0);
      await advance(match.config.mode === "relay" ? relayKeysClose : keysClose);
      expect(await submit(score)).toMatchObject({ receipt: "accepted" });
      expect(await submit({ ...score, operationId: id(), wordLogs: [] })).toMatchObject({ receipt: "accepted" });
      if (match.config.mode === "series" || match.config.mode === "cup") {
        await advance(5001);
        expect(view().phase).toBe("break");
        expect(view(0).roster.find(p => p.self)?.confirmed).toBe(false);
      } else if (match.config.mode === "total") {
        await advance(5001);
        expect(view(0).result).toMatchObject({ values: { blue: 30, white: 0 } });
      }
    }
    room.stop();
  },
);

it("requires fresh preparation after an uncommitted first start", async () => {
  const { room, reconnect, resolve, view, direct, start } = await pendingFirstStart(matchExample, false);
  await reconnect();
  expect(await resolve()).toMatchObject({ status: "denied" });
  expect(view()).toMatchObject({ phase: "lobby", canStart: false });
  expect(view(0).roster.find(p => p.self)?.confirmed).toBe(false);
  expect(await direct({ ...start, operationId: id() })).toMatchObject({ status: "denied" });
  room.stop();
});

it("does not admit a first runner whose login is revoked before the signal", async () => {
  const { room, reconnect, resolve, view, seats, logins } = await pendingFirstStart(relay);
  await reconnect();
  room.revoke(logins[0].session.key);
  expect(await resolve()).toEqual({ status: "ok" });
  expect(view(0).race?.absent).toBe(true);
  expect(view(0).game).toBeUndefined();
  expect(await room.run({ command: { ...seats[0], action: "ticket" }, identity: logins[0] }))
    .toMatchObject({ status: "denied" });
  room.stop();
});

it("leaves a disconnected second runner to prepare before handoff", async () => {
  const { room, resolve, reconnect, view, seats, logins } = await pendingFirstStart(relay);
  const next = room.lobby.players[2];
  room.sockets.drop(next);
  await advance(1);
  expect(await resolve()).toEqual({ status: "ok" });
  expect(next.confirmed).toBe(false);
  await advance(relayKeysClose - 1);
  await reconnect(2);
  expect(next.confirmed).toBe(false);
  expect(await room.run({ identity: logins[2], command: { ...seats[2], action: "confirm",
    revision: room.lobby.revision, inputProof: seats[2].inputProof! } })).toEqual({ status: "ok" });
  await advance(1);
  expect(view(2).game?.words).toBeDefined();
  room.stop();
});

it("does not transfer first-leg preparation to a reloaded screen before the signal", async () => {
  const { room, reconnect, resolve, view, seats, logins } = await pendingFirstStart(relay);
  const command = { ...scopeExample, action: "return" as const, operationId: id(),
    returnProof: seats[0].returnProof, screenProof: id(), nextReturnProof: id() };
  expect(await room.run({ command, identity: logins[0] })).toMatchObject({ status: "seated", seatVersion: 2 });
  seats[0] = { ...seats[0], seatVersion: 2, screenProof: command.screenProof,
    returnProof: command.nextReturnProof, inputProof: undefined };
  await reconnect();
  expect(await resolve()).toEqual({ status: "ok" });
  expect(view(0).roster.find(p => p.self)?.confirmed).toBe(false);
  expect(view(0).race?.absent).toBe(true);
  expect(view(0).game).toBeUndefined();
  room.stop();
});

it.each([
  { checked: -1, received: 0, absent: true },
  { checked: -1, received: 2, absent: true },
  { checked: 0, received: 2, absent: true },
  { checked: 1, received: 2, absent: false },
  { checked: 1, received: 2, uncertainty: 1, absent: true },
])("seals both relay seats on a D1 denial at $checked ms received at $received ms (case $#)", async ({
  checked, received, absent, uncertainty = 0,
}) => {
  const { room, records, direct, start, view, make, submit, seats, logins } = await setup(false, true, undefined, relay);
  expect(await direct(start)).toEqual({ status: "ok" });
  const score = make(0);
  const handoff = time + relayKeysClose;
  const runners = room.lobby.players.slice(2);
  if (uncertainty) vi.spyOn(room, "d1UpperBound").mockImplementation(at => at + offset + uncertainty);
  vi.setSystemTime(handoff + checked);
  const authorize = records.authorize;
  records.authorize = async request => {
    const result = await authorize(request);
    vi.setSystemTime(handoff + received);
    return { ...result, allowed: [] };
  };
  await room.grant(runners.map(player => target(player)));
  records.authorize = authorize;
  for (const i of [2, 3]) {
    expect(room.revocation(logins[i].session.key)).toEqual({
      observedAt: handoff + received, checkedAt: handoff + offset + checked,
    });
    expect(view(i).race?.absent).toBe(absent ? true : undefined);
    if (absent) expect(view(i).game).toBeUndefined();
    expect(view(i).game?.startsAt).toBe(absent ? undefined : handoff + offset + 3000);
  }
  expect(await submit(score)).toMatchObject({ receipt: "accepted" });
  const identity = { ...logins[2], session: { ...logins[2].session, key: id() } };
  expect(await room.run({ identity, command: { ...scopeExample, action: "return", operationId: id(),
    returnProof: seats[2].returnProof, screenProof: id(), nextReturnProof: id() } })).toMatchObject({ status: "seated" });
  expect(view(2).game?.words).toBeUndefined();
  await advance(70_000);
  expect(view().result).toMatchObject({ mode: "relay", ...(absent && { players: [
    {}, {}, { leg: 2, status: "absent" }, { leg: 2, status: "absent" },
  ] }) });
  const result = view(2).result;
  if (!result || !("mode" in result) || result.mode !== "relay") throw new Error("missing relay result");
  if (absent) expect(result.players).toBeUndefined();
  else expect(result.players?.map(row => row.leg)).toEqual([2, 2]);
  room.stop();
});

it.each([0, 1])("uses local receipt for an untimed relay revocation at handoff + %i ms", async delay => {
  const { room, direct, start, view, logins } = await setup(false, true, undefined, relay);
  expect(await direct(start)).toEqual({ status: "ok" });
  vi.setSystemTime(time + relayKeysClose + delay);
  room.revoke(logins[2].session.key);
  expect(view(2).race?.absent).toBe(delay ? undefined : true);
  room.revoke(logins[3].session.key, time + relayKeysClose + offset - 1);
  expect(view(3).game?.words).toBeDefined();
  room.stop();
});

it("counts a prepared relay runner before a plain disconnect at handoff", async () => {
  const { room, direct, start, view } = await setup(false, true, undefined, relay);
  expect(await direct(start)).toEqual({ status: "ok" });
  vi.setSystemTime(time + relayKeysClose);
  room.sockets.drop(room.lobby.players[2]);
  expect(view(2).game?.words).toBeDefined();
  room.stop();
});

it("keeps preparation under a new login when the old login is denied at handoff", async () => {
  const { room, direct, start, view, seats, logins, connected } = await setup(false, true, undefined, relay);
  expect(await direct(start)).toEqual({ status: "ok" });
  const identity = { ...logins[2], session: { ...logins[2].session, key: id() } };
  const command = { ...scopeExample, action: "return" as const, operationId: id(),
    returnProof: seats[2].returnProof, screenProof: id(), nextReturnProof: id() };
  room.sockets.drop(room.lobby.players[2]);
  expect(await room.run({ identity, command })).toMatchObject({ status: "seated", seatVersion: 2 });
  const runner = room.lobby.players[2];
  connected(runner);
  runner.confirmed = false;
  expect(await room.run({ identity, command: { ...seats[2], seatVersion: 2, screenProof: command.screenProof,
    returnProof: command.nextReturnProof, action: "confirm", revision: room.lobby.revision, inputProof: id() } }))
    .toEqual({ status: "ok" });
  vi.setSystemTime(time + relayKeysClose);
  room.revoke(logins[2].session.key, time + offset + relayKeysClose - 1);
  room.sockets.drop(runner);
  expect(view(2).game?.words).toBeDefined();
  room.stop();
});
