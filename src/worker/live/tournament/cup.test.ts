import { TOURNAMENT_NOTICE_VERSION } from "../../../shared/tournament";
import { expect, it, vi } from "vitest";
import type { CupSize } from "../../../shared/cup";
import { matchExample, scopeExample as scope } from "../../../shared/tournament/examples";
import { target } from "./lobby";
import { cupResult } from "../../tournament/cup-result";
import { readOwned } from "../../tournament/queries";
import { advance, database, delayAnnouncement, id, keysClose, offset, setup, time } from "./testing";

async function cup(size: CupSize = 4, dual = true, required = true, openingDelay = 0) {
  const ctx = await setup(dual, required, undefined, {
    ...matchExample,
    config: { mode: "cup", size, replySeconds: 30, signupMinutes: 60 },
  }, openingDelay);
  const { room, direct, control, view, seats, logins, start, make, submit } = ctx;
  const { lobby } = room;
  for (const a of lobby.actors()) a.seenUntil = time + 3_700_000;
  lobby.holder.confirmed = false;
  expect(view().cup).toBeUndefined();
  expect(view().roster[0]).not.toHaveProperty("team");
  expect(await direct({ ...control, action: "confirm", revision: lobby.revision })).toEqual({ status: "ok" });
  const slots = view().cup!.current!.slots;
  expect(new Set(slots).size).toBe(size);
  expect(view(1).cup?.current?.slots).toEqual(slots);
  const reply = (i: number, yes = true, revision = lobby.revision) => {
    const seat = seats[i];
    if (!lobby.players[i].confirmed && yes) seat.inputProof = id();
    return room.run({
      identity: logins[i],
      command: yes
        ? { ...seat, action: "confirm", revision, inputProof: seat.inputProof! }
        : { ...seat, action: "decline", revision, confirmed: true },
    });
  };
  const ready = async () => {
    for (const [i, p] of lobby.players.entries()) {
      if (view().cup!.current!.slots.includes(p.name)) expect(await reply(i)).toEqual({ status: "ok" });
    }
  };
  const play = async (scores = (_i: number) => 2) => {
    const requests = lobby.players.flatMap((_, i) => (view(i).game?.words ? [make(i, scores(i))] : []));
    if (requests.length) {
      await advance(keysClose);
      const final = view().cup!.current!.number === Math.log2(size);
      expect(view().phase).toBe(final ? "saving" : "playing");
      expect(view().result).toBeUndefined();
      for (const request of requests) {
        expect((await submit(request, lobby.players[request.seatNumber - 1].login)).status).toBe("scores");
      }
      await advance(5001);
    } else await advance(5);
  };
  const reload = async (i: number, dropFirst = true) => {
    const p = lobby.players[i];
    if (dropFirst) room.sockets.drop(p);
    const command = { ...scope, action: "return" as const, operationId: id(), returnProof: p.returnProof,
      screenProof: id(), nextReturnProof: id() };
    expect(await room.run({ command, identity: logins[i] })).toMatchObject({ status: "seated" });
    Object.assign(seats[i], {
      seatVersion: p.version, screenProof: p.screenProof, returnProof: p.returnProof, inputProof: undefined,
    });
    p.socket = { send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
    p.connectedAt = Date.now();
    p.seenUntil = Date.now() + 100_000;
  };
  const resume = () => ({ ...start, operationId: id(), revision: lobby.revision });
  return { ...ctx, slots, reply, ready, play, resume, reload };
}

// A return samples D1 twice. Model transit for both reads so an instant
// registration cannot collapse the uncertainty under test before authorization.
function delayRegistration(records: Awaited<ReturnType<typeof cup>>["records"], inbound: number, outbound: number) {
  const { register } = records;
  vi.spyOn(records, "register").mockImplementationOnce(async request => {
    vi.setSystemTime(Date.now() + inbound);
    const result = await register(request);
    vi.setSystemTime(Date.now() + outbound);
    return result;
  });
}

it.each([4, 8, 16] as const)(
  "finishes the entire %i-person bracket with joint champions and immutable tie picks",
  async (size) => {
    const { room, db, owner, view, direct, control, start, ready, resume, play, state, slots, result } =
      await cup(size);
    const count = Math.log2(size);
    let signal = start;
    for (let n = 1; n <= count; n++) {
      expect(await direct(signal)).toEqual({ status: "ok" });
      const game = view(0).game!;
      expect(game.words).toBeDefined();
      expect(view().game?.words).toBeUndefined();
      expect(await direct(signal)).toEqual({ status: "ok" });
      expect(view(0).game!.roundId).toBe(game.roundId);
      await play();
      if (n === count) break;
      expect(view().phase).toBe("break");
      expect(view().cup!.rounds[n - 1].outcomes.every((o) => o.startsWith("draw-"))).toBe(true);
      expect(view().cup?.players).toEqual([]);
      expect(view(0).cup?.players).toHaveLength(n * size);
      const next = view().cup?.current?.slots;
      expect((await state()).roundNumber).toBe(n);
      expect(result().result_json).toBeNull();
      expect(await direct(resume())).toMatchObject({ status: "denied" });
      await ready();
      expect(view().canStart).toBe(true);
      expect(view().cup?.current?.slots).toEqual(next);
      signal = resume();
    }
    expect(view().phase).toBe("published");
    const parsed = cupResult.parse(JSON.parse(String(result().result_json)));
    expect(parsed.rounds[0].slots).toEqual(slots);
    expect(parsed.rounds).toHaveLength(count);
    expect(parsed.ranks[0]).toHaveLength(2);
    expect(parsed.ranks[1]).toEqual([]);
    expect(new Set(parsed.ranks.flat()).size).toBe(size);
    expect(parsed.players).toHaveLength(count * size);
    expect(view().result).not.toHaveProperty("players");
    expect(view(1).result).toEqual(parsed);
    const stored = async () => {
      const response = await readOwned(db, owner, scope.tournamentId);
      if (!("tournament" in response)) throw new Error(response.code);
      return response.tournament.matches[0].result;
    };
    expect(await stored()).toEqual(view().result);
    expect(await direct({ ...control, action: "close", phase: "published", operationId: id() })).toEqual({
      status: "closed",
    });
    expect(await stored()).toEqual(parsed);
    expect(result().result_json).not.toMatch(/private|login|Proof|wordId|account:|correctKeys/);
    for (const bad of [
      { ranks: [] },
      { rounds: parsed.rounds.slice(1) },
      { players: parsed.players.slice(1) },
      { players: parsed.players.map((p) => ({ ...p, team: "blue" })) },
      { players: parsed.players.map((p) => ({ ...p, number: 1 })) },
      { rounds: parsed.rounds.map((r) => ({ ...r, outcomes: r.outcomes.map(() => "draw") })) },
    ]) {
      expect(cupResult.safeParse({ ...parsed, ...bad }).success).toBe(false);
    }
    room.stop();
  },
);

it("ends an all-empty first round as completed, even after a lost publication response", async () => {
  const { room, records, direct, start, result, view } = await cup(4, false, false);
  const publish = records.publish;
  records.publish = vi.fn(async (request) => {
    await publish(request);
    return { status: "unknown" as const };
  });
  await direct(start);
  await advance(keysClose + 6001);
  expect(result().outcome).toBe("completed");
  expect(view(0).result).toMatchObject({
    mode: "cup",
    ranks: [[], [], [], []],
    rounds: [{ outcomes: ["void", "void"] }],
  });
  expect(records.publish).toHaveBeenCalledOnce();
  room.stop();
});

it.each(["resume", "collecting", "publish"] as const)("saves a no-game final once after handoff during %s", async action => {
  const { room, records, view, direct, start, reply, resume, play, result, owner, control } = await cup(4, false, false);
  await direct(start);
  await play();
  for (let i = 0; i < 4; i++) expect(await reply(i, i === 0)).toEqual({ status: "ok" });
  const handoff = async () => {
    await records.takeover({ ...scope, ...owner, operationId: id(), controlGeneration: 1, proofHash: id() });
    await room.grant([target(room.lobby.players[0])]);
  };
  const original = { resume: records.resume, collecting: records.collecting, publish: records.publish };
  const collect = vi.spyOn(records, "collecting");
  const publish = vi.spyOn(records, "publish");
  if (action === "resume") records.resume = async request => {
    const response = await original.resume(request);
    await handoff();
    return response;
  };
  if (action === "collecting") collect.mockImplementationOnce(async request => {
    const response = await original.collecting(request);
    await handoff();
    return response;
  });
  if (action === "publish") publish.mockImplementationOnce(async request => {
    const response = await original.publish(request);
    await handoff();
    return response;
  });
  const sequence = room.snapshot.progressSeq;
  await direct(resume());
  expect(view(0).result).toBeUndefined();
  await advance(10001);
  expect(room.snapshot.controlGeneration).toBe(2);
  expect(await direct({ ...control, action: "ticket" })).toMatchObject({ status: "denied" });
  expect(collect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sequence: sequence + 2 }));
  expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ attempt: 1, sequence: sequence + 3 }));
  const full = cupResult.parse(JSON.parse(String(result().result_json)));
  expect(full.rounds[1].outcomes.sort()).toEqual(["bye", "empty"]);
  expect(view(0).result).toMatchObject({ ranks: full.ranks });
  room.stop();
});

it("keeps the reply cutoff on D1 time, starts a no-game final once and does not leak a bye table", async () => {
  const { room, records, view, direct, start, reply, resume, play, result } = await cup();
  const original = records.intermission;
  records.intermission = vi.fn(async (request) => {
    await original(request);
    return { status: "unknown" as const };
  });
  await direct(start);
  await play();
  await advance(1500);
  const deadline = view().cup!.current!.replyBy!;
  expect(deadline).toBe(Number(database.prepare("SELECT break_at FROM tournament_rooms").get()!.break_at) + 30_000);
  expect(records.intermission).toHaveBeenCalledOnce();
  const revision = room.lobby.revision;
  expect(await reply(1, false)).toEqual({ status: "ok" });
  expect(await reply(1)).toMatchObject({ status: "denied" });
  expect(await reply(2, true, revision - 1)).toMatchObject({ status: "denied" });
  await advance(deadline - offset - Date.now() - 1);
  expect(await reply(0)).toEqual({ status: "ok" });
  await advance(1);
  expect(await reply(2)).toMatchObject({ status: "denied" });
  expect(await reply(3, false)).toMatchObject({ status: "denied" });
  expect(view().canStart).toBe(true);
  const request = resume();
  expect(await direct(request)).toEqual({ status: "ok" });
  expect(view(0).game).toBeUndefined();
  expect(await direct(request)).toEqual({ status: "ok" });
  await advance(10);
  const full = cupResult.parse(JSON.parse(String(result().result_json)));
  expect(full.rounds[1].outcomes.sort()).toEqual(["bye", "empty"]);
  expect(full.ranks.flat()).toEqual(["参加者0"]);
  expect(full.players.filter((p) => p.round === 2 && p.status === "declined")).toHaveLength(3);
  expect(view(0).result).toMatchObject({ players: full.players.filter((p) => p.round === 1) });
  room.stop();
});

it("shows the draw after restoring the same roster without reassigning retained accounts", async () => {
  const { room, view, control, direct, connected, slots, logins } = await cup();
  const { lobby } = room;
  const former = lobby.players[1];
  lobby.remove(former);
  expect(view().cup).toBeUndefined();
  const apply = {
    ...scope,
    action: "apply" as const,
    name: "改名",
    receipt: id(),
    accepted: true as const,
    operationId: id(),
    screenProof: id(),
    returnProof: id(),
    noticeVersion: TOURNAMENT_NOTICE_VERSION,
  };
  expect(lobby.add({ ...apply, team: "blue" }, logins[1])).toMatchObject({ status: "denied" });
  expect(lobby.add({ ...apply, leg: 1 }, logins[1])).toMatchObject({ status: "denied" });
  expect(lobby.add(apply, logins[1])).toMatchObject({ kind: "player" });
  lobby.players.forEach((p) => {
    connected(p);
    p.inputProof = id();
  });
  expect(await direct({ ...control, action: "confirm", revision: lobby.revision })).toEqual({ status: "ok" });
  expect(view().cup?.current?.slots).toEqual(slots.map((name) => (name === former.name ? "改名" : name)));
  room.stop();
});

it("invalidates stale starts and resolves an accepted second start after losing the reply", async () => {
  const { room, direct, records, view, play, ready, start, resume, control, state } = await cup(8);
  await direct(start);
  await play();
  await ready();
  const original = records.resume;
  records.resume = vi.fn(async (req) => {
    await original(req);
    return { status: "unknown" as const };
  });
  expect(await direct({ ...start, operationId: id() })).toMatchObject({ status: "denied" });
  const second = resume();
  expect(await direct(second)).toEqual({ status: "ok" });
  const originalSignal = view(1).game!.roundId;
  expect(
    await direct({ ...control, action: "operation-status", operation: "start", operationId: second.operationId }),
  ).toEqual({ status: "ok" });
  expect(view(1).game?.roundId).toBe(originalSignal);
  expect(
    await direct({ ...control, action: "close", operationId: id(), phase: "playing", revision: start.revision }),
  ).toMatchObject({ status: "denied" });
  expect(records.resume).toHaveBeenCalledOnce();
  expect(await state()).toMatchObject({ phase: "playing", roundNumber: 2, absentAt: null, breakAt: null });
  room.stop();
});

it("skips a bye in the same round as another pair, and preserves the final candidate through retry", async () => {
  const { room, direct, view, records, start, control, play, resume, reply, result } = await cup();
  await direct(start);
  await play();
  const { slots } = view(0).cup!.current!;
  const without = Number(slots[slots.indexOf("参加者0") ^ 1]!.slice(-1));
  for (let i = 0; i < 4; i++) expect(await reply(i, i !== without)).toEqual({ status: "ok" });
  expect(await direct(resume())).toEqual({ status: "ok" });
  expect(view(0).game).toBeUndefined();
  expect(view(without).game).toBeUndefined();
  expect(room.lobby.players.filter((_, i) => view(i).game?.words)).toHaveLength(2);
  const original = records.publish;
  const candidates: unknown[] = [];
  records.publish = async (req) => {
    candidates.push(req.result);
    return candidates.length === 1 ? { status: "unknown" } : original(req);
  };
  await play();
  await advance(10001);
  expect(view().phase).toBe("failed");
  expect(view(0).result).toBeUndefined();
  expect(view(0).cup?.rounds).toHaveLength(1);
  expect(result().result_json).toBeNull();
  expect(
    await direct({ ...control, action: "retry", operationId: id(), choice: view().choice!, confirmed: true }),
  ).toEqual({ status: "ok" });
  await advance(10);
  expect(candidates).toHaveLength(2);
  expect(candidates[1]).toEqual(candidates[0]);
  const full = cupResult.parse(JSON.parse(String(result().result_json)));
  expect(view(0).result).toMatchObject({ players: full.players.slice(0, 4) });
  expect(view(without).result).toMatchObject({ players: full.players.slice(0, 4) });
  expect(view(without === 1 ? 2 : 1).result).toEqual(full);
  room.stop();
});

it.each(["manual", "absence", "timeout"])("keeps no partial records after %s during the break", async (reason) => {
  const { room, direct, start, control, result, view, state, play } = await cup();
  await direct(start);
  await play();
  if (reason === "manual") {
    expect(
      await direct({ ...control, action: "close", operationId: id(), phase: "break", revision: view().revision }),
    ).toEqual({ status: "closed" });
  } else {
    if (reason === "timeout") database.exec("UPDATE tournament_rooms SET absent_at=room_deadline+1");
    const details = await state();
    vi.setSystemTime((reason === "timeout" ? details.roomDeadline! : details.absentAt!) - offset);
    await room.check();
  }
  expect(result()).toMatchObject({ outcome: "cancelled", reason, result_json: null });
  room.stop();
});

it.each(["before", "after", "lost"] as const)("uses the committed cup deadline with delay %s", async (delay) => {
  const { room, records, direct, start, play, view, state, reply } = await cup(4, true, true, 700);
  delayAnnouncement(records, delay);
  await direct(start);
  await play();
  await advance(2500);
  const deadline = (await state()).breakAt! + 30_000;
  expect(records.intermission).toHaveBeenCalledOnce();
  expect(view().cup?.current?.replyBy).toBe(deadline);
  expect(view().breakTransition! - room.now()).toBe(deadline - offset - Date.now());
  await advance(deadline - offset - Date.now() - 1);
  expect(await reply(0)).toEqual({ status: "ok" });
  await advance(1);
  expect(view().cup?.current?.replyClosed).toBe(true);
  expect(await reply(1)).toMatchObject({ status: "denied" });
  await advance(1);
  expect(await reply(2)).toMatchObject({ status: "denied" });
  room.stop();
});

it("allows only a seat ready and present at cutoff to prepare again before the signal", async () => {
  const { room, direct, start, play, view, reply, resume, reload } = await cup(8);
  await direct(start);
  await play();
  const players = room.lobby.players;
  const until = view().cup!.current!.replyBy! - offset;
  for (const i of [0, 1, 2, 3, 4, 5, 6]) expect(await reply(i, i !== 4)).toEqual({ status: "ok" });
  await advance(until - Date.now() - 1);
  room.sockets.drop(players[1]);
  players[2].seenUntil = until;
  await reload(3);
  // No timer has run yet when the first socket is lost at the boundary.
  vi.setSystemTime(until);
  await reload(0);
  const current = view(0).cup!.current!;
  expect(current.replyClosed).toBe(true);
  expect(await reply(0, false)).toMatchObject({ status: "denied" });
  expect(current.answers?.[current.slots.indexOf("参加者0")]).toBe("preparing");
  await advance(1);
  expect(await reply(0)).toEqual({ status: "ok" });
  for (const i of [1, 2, 3, 4, 7]) {
    await reload(i);
    expect(await reply(i)).toMatchObject({ status: "denied" });
  }
  await reload(5);
  room.sockets.drop(players[6]);
  expect(await direct(resume())).toEqual({ status: "ok" });
  expect(view().cup?.current?.slots.filter(Boolean)).toEqual(["参加者0"]);
  expect(await reply(5)).toMatchObject({ status: "denied" });
  room.stop();
});

it.each([
  // Drop and heartbeat expiry relative to T. The latest possible cutoff narrows to T+1.
  [-1, 100, false],
  [0, 100, false],
  [1, 1, false],
  [1, 2, true],
  [1, 100, true],
  [2, 100, true],
  [4, 0, false],
  [4, 1, false],
  [4, 2, true],
  [4, 100, true],
] as const)("checks a dropped cup socket at T%ims with expiry T%ims after D1 narrows the cutoff", async (drop, expiry, eligible) => {
  const { room, records, direct, start, play, view, reply, reload } = await cup();
  await direct(start);
  await play();
  expect(await reply(0)).toEqual({ status: "ok" });
  const deadline = view().cup!.current!.replyBy!;
  const t = deadline - offset;
  // Model prior D1 reads with up to 10 ms of return latency.
  room["earliestOffset"] = offset - 10;
  const player = room.lobby.players[0];
  player.seenUntil = t + expiry;
  vi.setSystemTime(t + drop);
  room.sockets.drop(player);
  expect(view().cup!.current!.replyClosed).toBeUndefined();
  expect(view().canStart).toBe(false);

  const authorize = records.authorize;
  vi.setSystemTime(t + 5);
  delayRegistration(records, 0, 1);
  records.authorize = async request => {
    const result = await authorize(request);
    vi.setSystemTime(t + 7);
    return result;
  };
  await reload(0);
  records.authorize = authorize;
  expect(room.localDeadline(deadline)).toBe(t + 1);
  const current = view().cup!.current!;
  expect(current.replyClosed).toBe(true);
  expect(current.answers![current.slots.indexOf(player.name)]).toBe(eligible ? "preparing" : "declined");
  expect(await reply(0, false)).toMatchObject({ status: "denied" });
  expect(await reply(0)).toMatchObject({ status: eligible ? "ok" : "denied" });
  expect(await reply(1)).toMatchObject({ status: "denied" });
  room.stop();
});

it.each([false, true])("checks the original login after a reload during clock uncertainty (denied %s)", async denied => {
  const { room, records, direct, start, play, view, reply, reload, resume, logins } = await cup(4, !denied);
  await direct(start);
  await play();
  expect(await reply(0)).toEqual({ status: "ok" });
  expect(await reply(1, false)).toEqual({ status: "ok" });
  const deadline = view().cup!.current!.replyBy!;
  const t = deadline - offset;
  room["earliestOffset"] = offset - 10;
  const player = room.lobby.players[0];
  const authorize = records.authorize;
  vi.setSystemTime(t - 16);
  delayRegistration(records, 0, 10);
  records.authorize = async request => {
    const result = await authorize(request);
    vi.setSystemTime(t + 4);
    room.sockets.drop(player);
    return result;
  };
  const original = logins[0].session.key;
  if (denied) logins[0] = { ...logins[0], session: { ...logins[0].session, key: id() } };
  await reload(0, false);
  records.authorize = authorize;
  if (denied) room.revoke(original, deadline);
  expect(player.socket).toBeDefined();
  expect(player.inputProof).toBeUndefined();
  expect(room.localDeadline(deadline)).toBe(t + 10);
  expect(view().cup!.current!.replyClosed).toBeUndefined();
  expect(view().canStart).toBe(false);
  // Losing the replacement socket cannot erase the original interval.
  room.sockets.drop(player);
  await reload(0);
  expect(await reply(0)).toMatchObject({ status: denied ? "denied" : "ok" });
  expect(await reply(1)).toMatchObject({ status: "denied" });
  expect(await direct(resume())).toEqual({ status: "ok" });
  expect(view().cup!.current!.slots.filter(Boolean)).toEqual(denied ? [] : [player.name]);
  room.stop();
});

it("does not let another screen prepare or receive words after the cup signal", async () => {
  const { room, direct, start, play, ready, resume, reload, view, reply } = await cup();
  await direct(start);
  await play();
  await ready();
  expect(await direct(resume())).toEqual({ status: "ok" });
  expect(view(0).game?.words).toBeDefined();
  await reload(0);
  expect(await reply(0)).toMatchObject({ status: "denied" });
  expect(view(0).game?.words).toBeUndefined();
  room.stop();
});

it("keeps the announcement private until D1 confirms the lost reply and refuses unverified answers", async () => {
  const { room, records, direct, start, play, view, reply, state } = await cup();
  const { intermission, fence, authorize } = records;
  records.intermission = async (request) => {
    await intermission(request);
    return { status: "unknown" };
  };
  records.fence = async () => ({ status: "unknown" });
  await direct(start);
  await play();
  await advance(2000);
  const deadline = (await state()).breakAt! + 30_000;
  expect(view().cup?.rounds).toEqual([]);
  expect(await reply(0)).toMatchObject({ status: "denied" });
  records.fence = fence;
  await advance(1100);
  expect(view().cup?.current?.replyBy).toBe(deadline);
  records.authorize = async () => ({ status: "unknown" });
  expect(await reply(0)).toMatchObject({ status: "pending" });
  records.authorize = authorize;
  await advance(deadline - Date.now() - offset);
  expect(await reply(0)).toMatchObject({ status: "denied" });
  room.stop();
});

it.each([0, 1, 2])("checks the director and selected guests for a cup resume with %i present", async count => {
  const { room, direct, start, play, reply, resume, records, state } = await cup(4, false, false);
  await direct(start);
  await play();
  for (let i = 0; i < 4; i++) await reply(i, i < count);
  await advance(30_000);
  const actor = count ? room.lobby.players[0] : room.lobby.holder;
  actor.seenUntil = Date.now() + 1;
  const write = records.resume;
  records.resume = request => {
    expect(request.readyCount).toBe(count);
    vi.setSystemTime(actor.seenUntil);
    return write(request);
  };
  await direct(resume());
  expect(await state()).toMatchObject({ phase: "break", roundNumber: 1 });
  room.stop();
});

it("keeps same-screen cup preparation across post-cutoff reconnects before and during start", async () => {
  const { room, direct, start, play, view, reply, records, resume } = await cup();
  await direct(start);
  await play();
  const { slots, replyBy } = view().cup!.current!;
  const players = room.lobby.players;
  const [before, during, absent, declined] = slots.map(name => players.findIndex(p => p.name === name));
  for (const i of [before, during, absent, declined]) {
    expect(await reply(i, i !== declined)).toEqual({ status: "ok" });
  }
  const proofs = players.map(p => p.inputProof);
  const reconnect = (i: number) => {
    const p = players[i];
    vi.setSystemTime(Date.now() + 1);
    p.socket = { send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
    p.connectedAt = Date.now();
    p.seenUntil = Date.now() + 100_000;
  };
  const t = replyBy! - offset;
  vi.setSystemTime(t - 1);
  room.sockets.drop(players[absent]);
  vi.setSystemTime(t + 1);
  room.progress.cutoff();
  room.sockets.drop(players[before]);
  room.sockets.drop(players[declined]);
  for (const i of [before, absent, declined]) reconnect(i);
  expect(view().cup!.current!.answers).toEqual(["ready", "ready", "declined", "declined"]);

  const write = records.resume;
  records.resume = vi.fn(async request => {
    expect(request.readyCount).toBe(2);
    const saved = await write(request);
    room.sockets.drop(players[during]);
    reconnect(during);
    return saved;
  });
  expect(await direct(resume())).toEqual({ status: "ok" });
  expect(records.resume).toHaveBeenCalledOnce();
  expect(view().cup!.current!.slots).toEqual([slots[0], slots[1], null, null]);
  for (const i of [before, during]) {
    expect(proofs[i]).toBeDefined();
    expect(players[i].inputProof).toBe(proofs[i]);
    expect(view(i).game?.words).toBeDefined();
  }
  for (const i of [absent, declined]) expect(view(i).game).toBeUndefined();
  room.stop();
});

it.each(["before-write", "after-write", "fence", "early", "expiry", "session", "restored", "reload", "uncertain"] as const)(
  "seals only the original cup candidates still eligible at the signal (%s)", async path => {
    const { room, direct, start, play, ready, view, records, resume, control, result, reload } = await cup();
    await direct(start);
    await play();
    await ready();
    const { slots, replyBy } = view().cup!.current!;
    const t = replyBy! - offset;
    const crosses = path === "before-write" || path === "restored" || path === "uncertain";
    const early = crosses || path === "early";
    vi.setSystemTime(t + (early ? -3 : 1));
    const players = room.lobby.players;
    const absent = players[1];
    const reconnect = (p: typeof absent) => {
      p.socket = { send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
      p.connectedAt = Date.now();
      p.seenUntil = Date.now() + 100_000;
    };
    // Hold the disconnect write behind the winning resume, including its fence.
    const disconnect = records.disconnected;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    records.disconnected = async req => {
      await gate;
      return disconnect(req);
    };
    if (!early) room.sockets.drop(players[2]);
    if (path === "expiry") absent.seenUntil = Date.now() + 1;
    if (path === "session") absent.login!.session.expires = Date.now() + offset + 1;
    const write = records.resume;
    records.resume = vi.fn(async req => {
      expect(req.readyCount).toBe(early ? 4 : 3);
      if (crosses) {
        if (path === "uncertain") room["earliestOffset"] = offset - 10;
        vi.setSystemTime(t - 2);
        room.sockets.drop(absent);
        if (path === "restored") {
          vi.setSystemTime(t - 1);
          reconnect(absent);
        }
        vi.setSystemTime(path === "uncertain" ? t - 1 : t + 1);
      }
      const saved = await write(req);
      expect(saved.status).toBe("ok");
      if (path === "before-write" || path === "uncertain") {
        vi.setSystemTime(t + 1);
        reconnect(absent);
      }
      if (!early) reconnect(players[2]); // Not in the request.
      if (path === "fence") return { status: "unknown" as const };
      if (path === "reload") await reload(1);
      vi.setSystemTime(Date.now() + 1);
      if (path === "early" || path === "after-write") room.sockets.drop(absent);
      return saved;
    });
    const fence = records.fence;
    records.fence = async req => {
      const saved = await fence(req);
      for (const p of players) room.sockets.drop(p);
      return saved;
    };
    const request = resume();
    expect(await direct(request)).toEqual({ status: "ok" });
    release();
    const expected = slots.map(name => path === "fence" || (path !== "restored" && name === absent.name) ||
      (!early && name === players[2].name) ? null : name);
    expect(view().cup!.current!.slots).toEqual(expected);
    if (path === "restored") expect(view(1).game?.words).toBeDefined();
    else expect(view(1).game).toBeUndefined();
    room.sockets.drop(players[0]);
    if (!absent.socket) reconnect(absent);
    expect(await direct({ ...control, action: "operation-status", operation: "start",
      operationId: request.operationId })).toEqual({ status: "ok" });
    expect(view().cup!.current!.slots).toEqual(expected);
    expect(records.resume).toHaveBeenCalledOnce();
    if (path === "fence") {
      await advance(10);
      const full = cupResult.parse(JSON.parse(String(result().result_json)));
      expect(full.rounds[1].outcomes).toEqual(["empty", "empty"]);
      expect(full.ranks.flat()).toEqual([]);
    }
    room.stop();
  },
);

it.each([0, 1])("checks the original session at cutoff before a reload (expires T+%i)", async delta => {
  const { room, direct, start, play, reply, view, reload } = await cup();
  await direct(start);
  await play();
  expect(await reply(1)).toEqual({ status: "ok" });
  const deadline = view().cup!.current!.replyBy!;
  const p = room.lobby.players[1];
  p.login = { ...p.login!, session: { key: id(), expires: deadline + delta } };
  vi.setSystemTime(deadline - offset);
  await reload(1);
  expect(await reply(1)).toMatchObject({ status: delta ? "ok" : "denied" });
  room.stop();
});

async function preparedFinalists() {
  const ctx = await cup(4, false);
  const { direct, start, play, reply, view, logins, reload } = ctx;
  expect(await direct(start)).toEqual({ status: "ok" });
  await play();
  for (const i of [0, 1]) expect(await reply(i)).toEqual({ status: "ok" });
  const deadline = view().cup!.current!.replyBy!;
  const renew = async (i: number) => {
    logins[i] = { ...logins[i], session: { ...logins[i].session, key: id() } };
    await reload(i, false);
    return reply(i);
  };
  return { ...ctx, deadline, t: deadline - offset, renew };
}

it.each(["ready", "unprepared", "expired", "unresolved"] as const)(
  "preserves only cutoff eligibility after a drop at T and rechecks preparation at the signal (%s)",
  async path => {
    const { room, t, deadline, reload, reply, view, direct, resume } = await preparedFinalists();
    const player = room.lobby.players[0];
    room["earliestOffset"] = offset - 10;
    player.login = { ...player.login!, session: { key: id(), expires: deadline + (path === "expired" ? 0 : 1) } };
    vi.setSystemTime(t);
    room.sockets.drop(player);
    expect(view().cup!.current!.replyClosed).toBeUndefined();

    // Without a better clock reading, seal attendance at the original upper limit.
    if (path === "unresolved") {
      vi.setSystemTime(t + 10);
      room.progress.cutoff();
      expect(view().cup!.current!.replyClosed).toBe(true);
    } else vi.setSystemTime(t + 1);
    await reload(0, false);
    expect(room.localDeadline(deadline)).toBe(t);
    const current = view().cup!.current!;
    const eligible = path === "ready" || path === "unprepared";
    expect(current.replyClosed).toBe(true);
    expect(current.answers![current.slots.indexOf(player.name)]).toBe(eligible ? "preparing" : "declined");
    if (path !== "unprepared") expect(await reply(0)).toMatchObject({ status: eligible ? "ok" : "denied" });
    expect(await direct(resume())).toEqual({ status: "ok" });
    expect(view().cup!.current!.slots.includes(player.name)).toBe(path === "ready");
    expect(await reply(0)).toMatchObject({ status: "denied" });
    room.stop();
  },
);

it.each(["ping", "broadcast"].flatMap(path =>
  [[-1, 0], [0, 0], [-1, 2], [0, 2], [1, 2]].map(([delta, delay]) => ({ path, delta, delay })),
))(
  "checks every $path denial at D1 offset $delta ms received $delay ms after cutoff",
  async ({ path, delta, delay }) => {
    const { room, records, t, deadline, renew, view } = await preparedFinalists();
    const players = room.lobby.players.slice(0, path === "ping" ? 1 : 2);
    const authorize = records.authorize;
    vi.setSystemTime(t - 2);
    records.authorize = async request => {
      vi.setSystemTime(t + delta);
      const result = await authorize(request);
      if (result.status !== "ok") throw new Error("missing authorization");
      const denied = request.targets.filter(who => players.some(p => p.login!.session.key === who.session?.key));
      vi.setSystemTime(t + delay);
      return { ...result, allowed: result.allowed.filter(id => !denied.some(who => who.id === id)) };
    };
    if (path === "ping") {
      room.ping(players[0], players[0].socket!, Date.now(), Date.now());
      await vi.advanceTimersByTimeAsync(0);
    } else await room.sockets["broadcast"](room.sockets["revision"]);
    records.authorize = authorize;
    expect(view().cup!.current!.replyClosed).toBe(true);
    for (const [i, p] of players.entries()) {
      expect(room.revocation(p.login!.session.key)?.checkedAt).toBe(deadline + delta);
      expect(p.socket).toBeUndefined();
      expect(await renew(i)).toMatchObject({ status: delta > 0 ? "ok" : "denied" });
    }
    room.stop();
  },
);

it.each([undefined, -1, 0, 1])("rechecks a dropped login when clock bounds narrow (D1 delta %s)", async delta => {
  const { room, t, deadline, renew, logins } = await preparedFinalists();
  room["earliestOffset"] = offset - 10;
  vi.setSystemTime(t + 3);
  const key = logins[0].session.key;
  room.revoke(key);
  if (delta !== undefined) room.revoke(key, deadline + delta);
  vi.setSystemTime(t + 5);
  expect(await renew(0)).toMatchObject({ status: delta === undefined || delta > 0 ? "ok" : "denied" });
  room.stop();
});

it("keeps new preparation and sealed attendance when old denials arrive", async () => {
  const { room, t, deadline, renew, logins, view, reply } = await preparedFinalists();
  vi.setSystemTime(t - 3);
  const key = logins[0].session.key;
  room.sockets.drop(room.lobby.players[0]);
  expect(await renew(0)).toEqual({ status: "ok" });
  vi.setSystemTime(t);
  room.revoke(key, deadline - 2);
  expect(view().cup!.current!.replyClosed).toBe(true);
  room.revoke(logins[1].session.key, deadline);
  expect(await reply(0)).toEqual({ status: "ok" });
  expect(await renew(1)).toEqual({ status: "ok" });
  room.stop();
});

it.each([
  // Times relative to T. A later read bounds the local cutoff by [T-1, T+1].
  { start: -6, end: 6, eligible: true },
  { start: -2, end: 1, eligible: true },
  { start: -1, end: 1, eligible: false },
  { start: 0, end: 1, eligible: false },
  { start: -6, end: 0, eligible: false },
  { start: -6, end: 2, eligible: true },
  { start: -6, end: 6, prepared: -2, eligible: true },
  { start: -6, end: 6, prepared: -1, eligible: false },
  { start: -6, end: 6, prepared: 0, eligible: false },
  { start: -6, end: 6, missingInput: true, eligible: false },
  { start: -6, end: 6, silence: 0, eligible: false },
  { start: -6, end: 6, silence: 1, eligible: false },
  { start: -6, end: 6, silence: 2, eligible: true },
  { start: -6, end: 6, expires: -1, eligible: false },
  { start: -6, end: 6, expires: 0, eligible: false },
  { start: -6, end: 6, expires: 1, eligible: true },
  { start: -6, end: 6, revoked: -1, eligible: false },
  { start: -6, end: 6, revoked: 0, eligible: false },
  { start: -6, end: 6, revoked: 1, eligible: true },
])("checks each prepared cup connection separately after D1 refinement %o", async ({
  start, end, prepared, missingInput, silence, expires, revoked, eligible,
}) => {
  const { room, records, t, deadline, reload, reply, logins, view, direct, resume } = await preparedFinalists();
  room["earliestOffset"] = offset - 10;
  room["latestOffset"] = offset + 10;
  expect(room.d1UpperBound(t)).toBe(deadline + 10);
  const p = room.lobby.players[0];
  const reconnect = (at: number) => {
    vi.setSystemTime(t + at);
    p.socket = { send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
    p.connectedAt = Date.now();
    p.seenUntil = Date.now() + 100_000;
  };
  vi.setSystemTime(t - 12);
  room.sockets.drop(p);
  reconnect(start);
  if (prepared !== undefined) p.preparedAt = t + prepared;
  if (missingInput) p.inputProof = undefined;
  if (silence !== undefined) p.seenUntil = t + silence;
  if (expires !== undefined) p.login = { ...p.login!, session: { ...p.login!.session, expires: deadline + expires } };
  vi.setSystemTime(t + end);
  room.sockets.drop(p);
  reconnect(7);
  vi.setSystemTime(t + 8);
  room.sockets.drop(p);
  if (revoked !== undefined) room.revoke(p.login!.session.key, deadline + revoked);
  expect(view().cup!.current!.replyClosed).toBeUndefined();

  const authorize = records.authorize;
  delayRegistration(records, 1, 1);
  records.authorize = async request => {
    vi.setSystemTime(t + 11);
    const result = await authorize(request);
    vi.setSystemTime(t + 12);
    return result;
  };
  logins[0] = { ...logins[0], session: { ...logins[0].session, key: id() } };
  await reload(0, false);
  records.authorize = authorize;
  expect(room.localDeadline(deadline)).toBe(t + 1);
  expect(room.d1UpperBound(t)).toBe(deadline + 1);
  const current = view().cup!.current!;
  expect(current.replyClosed).toBe(true);
  expect(current.answers![current.slots.indexOf(p.name)]).toBe(eligible ? "preparing" : "declined");
  expect((await reply(0)).status).toBe(eligible ? "ok" : "denied");
  expect(await direct(resume())).toEqual({ status: "ok" });
  expect(view().cup!.current!.slots.includes(p.name)).toBe(eligible);
  room.stop();
});

it.each([
  { grant: -1, expiry: -100, eligible: true },
  { grant: 0, expiry: -100, eligible: false },
  { grant: 1, expiry: -100, eligible: false },
  { grant: 1, expiry: -100, refine: true, eligible: false },
  { grant: 1, expiry: 0, refine: true, eligible: false },
  { grant: 1, expiry: 1, refine: true, eligible: true },
  { grant: 1, expiry: 0, eligible: false },
  { grant: 1, expiry: 1, eligible: false },
  { grant: 1, expiry: 2, eligible: true },
  { grant: 1, expiry: 21, eligible: true },
  { grant: 0, expiry: 1, drop: true, refine: true, eligible: true },
  { grant: 0, expiry: -100, drop: true, refine: true, eligible: false },
  { grant: -1, expiry: -100, upper: 1, eligible: false },
  { grant: -1, expiry: -100, upper: 1, refine: true, eligible: true },
  { grant: -2, expiry: -100, upper: 3, replace: true, eligible: true },
  { grant: 1, expiry: -100, replace: true, eligible: false },
])("dates cup ping approval at the room under clock uncertainty %o", async ({
  grant, expiry, refine, drop, replace, upper = 0, eligible,
}) => {
  const { room, records, t, deadline, view, reload, reply } = await preparedFinalists();
  const p = room.lobby.players[0];
  room["earliestOffset"] = offset - 20;
  room["latestOffset"] = offset + upper;
  p.seenUntil = t + expiry;
  const authorize = records.authorize;
  records.authorize = async request => {
    records.authorize = authorize;
    vi.setSystemTime(t - 190);
    const result = await authorize(request);
    vi.setSystemTime(t + grant);
    return result;
  };
  vi.setSystemTime(t - 200);
  // Wait only for this ping. Running pending timers would sample D1 again.
  const pong = room.sockets.pong.bind(room.sockets);
  await new Promise<void>(resolve => {
    vi.spyOn(room.sockets, "pong").mockImplementationOnce((...args) => {
      pong(...args);
      resolve();
    });
    room.ping(p, p.socket!, Date.now(), Date.now());
  });
  expect(p.seenUntil).toBe(t + 9800);
  expect(room.d1UpperBound(t)).toBe(deadline + upper);
  expect(room.localDeadline(deadline)).toBe(t + 20);
  expect(view().cup!.current!.replyClosed).toBeUndefined();
  expect(Date.now()).toBe(t + grant);
  const socket = p.socket!;
  if (replace) {
    vi.setSystemTime(t + grant + 1);
    await reload(0);
    expect((await reply(0)).status).toBe(eligible ? "ok" : "denied");
  } else if (drop) room.sockets.drop(p);
  vi.setSystemTime(t + 2);
  // A subsequent ordinary pong and a stale one cannot change the evidence.
  room.sockets.pong(p, socket, 0, t + 2, room.now());
  room.sockets.pong(p, socket, 0, t - 201, room.now());
  if (!drop && !replace) expect(p.seenUntil).toBe(t + 10002);
  if (refine) {
    await room.check();
    expect(room.localDeadline(deadline)).toBe(t);
  } else vi.setSystemTime(t + 20);
  room.progress.cutoff();
  const current = view().cup!.current!;
  expect(current.replyClosed).toBe(true);
  expect(current.answers![current.slots.indexOf(p.name)]).toBe(eligible ? drop ? "preparing" : "ready" : "declined");
  room.stop();
});

it.each([
  { second: 4, third: 8, eligible: true },
  { second: 5, third: 8, eligible: false },
  { second: 6, third: 8, eligible: false },
  { second: 6, third: 8, latest: 4, eligible: true },
  { second: 6, third: 8, latest: 5, eligible: false },
  { second: 6, third: 8, earliest: 6, eligible: false },
  { second: 6, third: 8, earliest: 7, eligible: true },
  { second: 4, third: 9, eligible: false },
  { second: 4, third: 8, drop: 10, latest: 10, eligible: true },
  { second: 4, third: 8, drop: 10, latest: 11, eligible: false },
])("checks successive cup renewals against every remaining cutoff %o", async ({
  second, third, earliest = 0, latest = 20, drop, eligible,
}) => {
  const { room, t, view } = await preparedFinalists();
  const p = room.lobby.players[0];
  room["earliestOffset"] = offset - 20;
  p.seenUntil = t + 2;
  for (const [at, until] of [[1, 5], [second, 9], [third, 21]]) {
    vi.setSystemTime(t + at);
    room.progress.extendPresence(p, p.socket!, t + until);
  }
  if (drop !== undefined) {
    vi.setSystemTime(t + drop);
    room.sockets.drop(p);
  }
  room["earliestOffset"] = offset - latest;
  room["latestOffset"] = offset - earliest;
  vi.setSystemTime(t + 20);
  room.progress.cutoff();
  const current = view().cup!.current!;
  expect(current.answers![current.slots.indexOf(p.name)]).toBe(eligible ? drop ? "preparing" : "ready" : "declined");
  room.stop();
});

it.each([
  { delta: -50, confirm: false }, { delta: 0, confirm: false }, { delta: 1, confirm: false },
  { delta: -50, confirm: true }, { delta: 0, confirm: true },
])("checks a late D1 read for cup attendance %o", async ({ delta, confirm }) => {
  const { room, records, t, deadline, view, reload, reply } = await preparedFinalists();
  if (confirm) await reload(0);
  const p = room.lobby.players[0];
  vi.setSystemTime(t - 2000);
  if (!confirm) p.seenUntil = t - 100;
  const { session } = p.login!;
  session.expires = deadline + 1000;
  database.prepare("UPDATE room_live_logins SET expires_at=? WHERE login_key=?").run(session.expires, session.key);
  const { authorize } = records;
  records.authorize = async request => {
    vi.setSystemTime(t - 200);
    const result = await authorize(request);
    vi.setSystemTime(t + delta);
    return result;
  };
  if (confirm) expect((await reply(0)).status).toBe(delta < 0 ? "ok" : "denied");
  else room.ping(p, p.socket!, Date.now(), Date.now());
  records.authorize = authorize;
  await advance(0);
  vi.setSystemTime(t + 2);
  room.progress.cutoff();
  const current = view().cup!.current!;
  expect(current.answers![current.slots.indexOf(p.name)]).toBe(delta < 0 ? "ready" : "declined");
  room.stop();
});

it.each([
  { sealed: false, expiry: 0, eligible: true },
  { sealed: true, expiry: 0, eligible: true },
  // Approval at T-25 ties expiry. Only the later poll excludes that instant.
  { sealed: false, expiry: -25, eligible: true },
  { sealed: true, expiry: -25, eligible: false },
])("uses a superseded poll to date cup presence %o", async ({ sealed, expiry, eligible }) => {
  const { room, records, t, deadline, view } = await preparedFinalists();
  const { holder, players: [p] } = room.lobby;
  room["earliestOffset"] = offset - 40;
  room["latestOffset"] = offset + 40;
  p.seenUntil = t + expiry;
  const { authorize, inspect, heartbeat } = records;
  let processHeartbeat!: () => void;
  const gate = new Promise<void>(resolve => { processHeartbeat = resolve; });
  records.heartbeat = async request => {
    await gate;
    vi.setSystemTime(t - 5);
    const result = await heartbeat(request);
    vi.setSystemTime(t + 20);
    return result;
  };
  let ping!: Promise<void>;
  vi.spyOn(records, "authorize").mockImplementationOnce(async request => {
    vi.setSystemTime(t - 100);
    ping = room["heartbeat"](holder, holder.socket!, Date.now(), Date.now(),
      ++holder.pingSequence, room.snapshot.progressSeq, true);
    vi.setSystemTime(t - 75);
    const result = await authorize(request);
    vi.setSystemTime(t - 25);
    return result;
  });
  vi.setSystemTime(t - 150);
  await new Promise<void>(resolve => {
    const pong = room.sockets.pong.bind(room.sockets);
    vi.spyOn(room.sockets, "pong").mockImplementationOnce((...args) => {
      pong(...args);
      resolve();
    });
    room.ping(p, p.socket!, Date.now(), Date.now());
  });
  expect(p.seenUntil).toBeGreaterThan(t);
  vi.spyOn(records, "inspect").mockImplementationOnce(async request => {
    vi.setSystemTime(t - 10);
    const info = await inspect(request);
    processHeartbeat();
    await ping;
    if (sealed) {
      vi.setSystemTime(t + 25);
      room.progress.cutoff();
    }
    vi.setSystemTime(t + (sealed ? 26 : 22));
    return info;
  });
  vi.setSystemTime(t - 20);
  await room.check();
  expect(room.snapshot.presenceSeq).toBe(holder.pingSequence);
  expect(room.localDeadline(deadline)).toBe(t + 25);
  vi.setSystemTime(t + (sealed ? 26 : 25));
  room.progress.cutoff();
  const current = view().cup!.current!;
  expect(current.answers![current.slots.indexOf(p.name)]).toBe(eligible ? "ready" : "declined");
  expect(room.d1UpperBound(t)).toBe(deadline + 10);
  room.stop();
});

it.each([
  { path: "poll" }, { path: "inspect" }, { path: "heartbeat" }, { path: "replaced" }, { path: "resume" },
  { path: "denied", upper: 30 }, { path: "generation", upper: 30 }, { path: "match", upper: 30 },
  { path: "undated", upper: 30 }, { path: "poll", at: -5 }, { path: "poll", at: 0 }, { path: "poll", at: 1 },
])("dates a same-screen cup reconnect using only the clock from %o", async ({ path, upper = 5, at = -20 }) => {
  const { room, records, t, deadline, view, ready, resume } = await preparedFinalists();
  if (path === "resume") await ready();
  const { holder, players: [p] } = room.lobby;
  room["earliestOffset"] = offset - 30;
  room["latestOffset"] = offset + 30;
  vi.setSystemTime(t - 120);
  const old = { ...room.snapshot, status: "ok" as const, now: deadline - 115,
    presenceSeq: ++holder.pingSequence, remainingMs: 60_000 };
  if (path === "generation") old.generation++;
  if (path === "match") old.matchId = id();
  if (path === "undated") old.now = NaN;
  const newer = { ...room.snapshot, now: deadline - 40, presenceSeq: old.presenceSeq + 1 };
  const reply = async () => {
    vi.setSystemTime(t - 30);
    room.update(newer, t - 80);
    room.sockets.drop(p);
    vi.setSystemTime(t + at);
    p.socket = { send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
    p.connectedAt = Date.now();
    p.seenUntil = t + 10_000;
    if (path === "replaced" || path === "denied") {
      holder.socket = { send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
    }
    vi.setSystemTime(t + Math.max(at, -5));
    return old;
  };
  const seen = holder.seenUntil;
  const socket = holder.socket!;
  const sentBeforePing = vi.mocked(socket.send).mock.calls.length;
  const pong = vi.spyOn(room.sockets, "pong");
  if (path === "resume") {
    records.fence = async () => {
      vi.setSystemTime(t - 30);
      return { ...newer, status: "ok" };
    };
    records.resume = async () => {
      vi.setSystemTime(t - 80);
      await room.progress.resolve();
      return reply();
    };
    const result = await room.progress.manual(resume(), holder);
    expect(result).toEqual({ status: "denied", reason: "changed" });
  } else if (path === "inspect") {
    records.inspect = reply;
    expect(await room.inspect(() => ({ status: "ok" }))).toMatchObject({ status: "closed" });
  } else if (["poll", "generation", "match", "undated"].includes(path)) {
    records.inspect = reply;
    await room.check();
  } else {
    records.heartbeat = async () => {
      const info = await reply();
      return path === "denied" ? { status: "denied" } : info;
    };
    await room["heartbeat"](holder, socket, Date.now(), Date.now(), old.presenceSeq, old.progressSeq, true);
  }
  expect(room.snapshot).toBe(newer);
  expect(holder.seenUntil).toBe(seen);
  if (path === "heartbeat") {
    const sent = t - 120;
    expect(Date.now() - sent).toBe(115);
    expect(Date.now() - sent).toBeLessThan(2200);
    expect(Date.now()).toBeLessThan(seen);
    expect(room.lobby.holder).toBe(holder);
    expect(holder.socket).toBe(socket);
    expect(newer.progressSeq).toBe(old.progressSeq);
    expect(newer.presenceSeq).toBeGreaterThan(old.presenceSeq);
    expect(pong).toHaveBeenCalledExactlyOnceWith(holder, socket, sent, sent, deadline - 5);
    expect(pong.mock.calls[0][0]).toBe(holder);
    expect(pong.mock.calls[0][1]).toBe(socket);
    const frames = vi.mocked(socket.send).mock.calls.slice(sentBeforePing).map(([data]) => JSON.parse(String(data)));
    expect(frames.filter(frame => frame.type === "pong")).toEqual([{ type: "pong", sent, now: deadline - 5 }]);
  } else expect(pong).not.toHaveBeenCalled();
  vi.setSystemTime(t + 10);
  room.progress.cutoff();
  const current = view().cup!.current!;
  expect(current.replyClosed).toBe(true);
  expect(current.answers![current.slots.indexOf(p.name)]).toBe(at + upper < 0 ? "ready" : "declined");
  expect(room.d1UpperBound(t)).toBe(deadline + upper);
  room.stop();
});

it.each([3100, 3300])("applies a timed-out broadcast denial after %i ms without reopening cup attendance", async delay => {
  const { room, records, t, view, renew, logins, reply } = await preparedFinalists();
  await advance(t - 3200 - Date.now());
  const { authorize } = records;
  vi.spyOn(records, "authorize").mockImplementationOnce(async request => {
    const result = await authorize(request);
    await new Promise(resolve => setTimeout(resolve, delay));
    return result.status === "ok" ? { ...result, allowed: result.allowed.filter(id => id !== "1") } : result;
  });
  const broadcast = room.sockets["broadcast"](room.sockets["revision"]);
  await advance(3000);
  await broadcast;
  expect(room.revocation(logins[0].session.key)).toBeUndefined();
  await advance(400);
  expect(view().cup!.current!.replyClosed).toBe(true);
  expect(room.revocation(logins[0].session.key)?.observedAt).toBe(t - 3200 + delay);
  expect(await renew(0)).toMatchObject({ status: delay < 3200 ? "denied" : "ok" });
  expect(await reply(1)).toMatchObject({ status: "ok" });
  room.stop();
});

it.each(["expired", "timeout", "sealed", "generation", "undated", "invalid", "lost"] as const)(
  "uses a registration denial before cup attendance seals (%s)", async path => {
    const { room, records, t, deadline, view } = await preparedFinalists();
    const player = room.lobby.players[0];
    const login = player.login!;
    login.session.expires = deadline + 10;
    room["earliestOffset"] = offset - 20;
    vi.clearAllTimers();
    const { register } = records;
    type Reply = Awaited<ReturnType<typeof register>>;
    let resolve!: (reply: Reply) => void, reject!: (error: Error) => void;
    const promise = new Promise<Reply>((ok, fail) => { resolve = ok; reject = fail; });
    const read = vi.spyOn(records, "register").mockReturnValueOnce(promise);
    vi.setSystemTime(t - 5000);
    const late = path === "timeout";
    const response = late ? room.register(login) : undefined;
    if (late) {
      await vi.advanceTimersByTimeAsync(5000);
      expect(await response).toMatchObject({ status: "pending" });
    }
    vi.setSystemTime(t + 5);
    room.sockets.drop(player);
    const pending = response ?? room.register(login);
    if (path === "sealed") {
      vi.setSystemTime(t + 20);
      room.progress.cutoff();
    }
    const checked = path === "sealed" ? 21 : 10;
    vi.setSystemTime(t + checked);
    const [request] = read.mock.calls[0];
    if (path === "lost") reject(new Error("lost reply"));
    else if (path === "undated") resolve({ status: "denied" });
    else if (path === "invalid") resolve({ status: "denied", loginInvalidAt: NaN });
    else {
      if (path === "generation") request.generation++;
      const result = await register(request);
      vi.setSystemTime(t + checked + 2);
      resolve(result);
    }
    expect(await pending).toMatchObject({ status: late || path === "lost" ? "pending" : "denied" });
    const dated = late || path === "expired" || path === "sealed";
    expect(room.revocation(login.session.key)?.checkedAt).toBe(dated ? deadline + checked : undefined);
    vi.setSystemTime(t + 24);
    room.progress.cutoff();
    const current = view().cup!.current!;
    expect(current.answers![current.slots.indexOf(player.name)]).toBe(late || path === "expired" ? "preparing" : "declined");
    expect(room.localDeadline(deadline)).toBe(t + (dated ? 2 : 20));
    room.stop();
  },
);

it.each(["inspect", "poll", "heartbeat", "sealed", "generation", "denied", "undated", "stopped", "transfer",
  "takeover", "takeover-status", "rejection"])(
  "uses a timed-out snapshot only as evidence before cup attendance seals (%s)", async path => {
    const { room, records, t, deadline, view } = await preparedFinalists();
    const { holder, players: [player] } = room.lobby;
    const snapshot = room.snapshot;
    const seen = holder.seenUntil = t + 1000;
    const pong = vi.spyOn(room.sockets, "pong");
    const work = vi.fn(() => ({ status: "ok" as const }));
    room["earliestOffset"] = offset - 20;
    // Isolate the actual request timeout from unrelated maintenance samples.
    vi.clearAllTimers();
    const heartbeat = path === "heartbeat" || path === "transfer";
    const takeover = path === "takeover" || path === "takeover-status";
    const transferred = takeover || path === "transfer";
    const wait = heartbeat ? 2200 : 5000;
    vi.setSystemTime(t - wait);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const read = async () => {
      await gate;
      if (path === "rejection") throw new Error("late read failure");
      if (path === "denied") return { status: "denied" as const };
      return { ...snapshot, status: "ok" as const, presenceSeq: snapshot.presenceSeq + 1,
        generation: snapshot.generation + Number(path === "generation"),
        controlGeneration: snapshot.controlGeneration + Number(transferred),
        heldControlGeneration: transferred ? snapshot.controlGeneration + 1 : snapshot.heldControlGeneration,
        now: path === "undated" ? NaN : deadline + 8 };
    };
    records.inspect = records.heartbeat = records.takeover = records.fenceTakeover = read;
    const inspect = vi.spyOn(records, "inspect");
    const response = heartbeat ? room["heartbeat"](holder, holder.socket!, Date.now(), Date.now(),
      ++holder.pingSequence, snapshot.progressSeq, false)
      : takeover ? room.run({ identity: holder, command: { ...scope, action: path,
        operationId: id(), controlGeneration: snapshot.controlGeneration, controlProof: id() } })
      : path === "poll" ? room.check() : room.inspect(work);
    await vi.advanceTimersByTimeAsync(wait);
    expect(await response).toEqual(heartbeat || path === "poll" ? undefined : expect.objectContaining({ status: "pending" }));
    if (path === "denied") {
      expect(inspect).toHaveBeenCalledExactlyOnceWith(scope);
      expect(room.stopped).toBe(false);
      expect(holder.seenUntil).toBe(seen);
    }
    vi.setSystemTime(t + 5);
    room.sockets.drop(player);
    expect(room.localDeadline(deadline)).toBe(t + 20);
    if (path === "sealed") {
      vi.setSystemTime(t + 20);
      room.progress.cutoff();
    }
    if (path === "stopped") room.stop();
    vi.setSystemTime(t + (path === "sealed" ? 21 : 10));
    release();
    await gate;
    await Promise.resolve();
    const usable = !["generation", "denied", "undated", "stopped", "rejection"].includes(path);
    expect(room.localDeadline(deadline)).toBe(t + (usable ? path === "sealed" ? 13 : 2 : 20));
    expect(room.snapshot).toBe(snapshot);
    expect(work).not.toHaveBeenCalled();
    expect(pong).not.toHaveBeenCalled();
    if (path === "stopped") return;
    expect(room.lobby.holder).toBe(holder);
    if (path === "denied") {
      expect(room.stopped).toBe(true);
      expect(room.available).toBe(false);
      expect(holder.seenUntil).toBe(0);
      expect(holder.socket).toBeUndefined();
      const current = view().cup!.current!;
      expect(current.replyBy).toBe(deadline);
      expect(current.replyClosed).toBeUndefined();
      expect(current.answers![current.slots.indexOf(player.name)]).toBe("preparing");
      vi.setSystemTime(t + 22);
      expect(await room.grant([target(holder)])).toBeUndefined();
      return;
    }
    if (transferred) expect(holder.socket).toBeUndefined();
    else expect(holder.seenUntil).toBe(seen);
    vi.setSystemTime(t + 22);
    room.progress.cutoff();
    const current = view().cup!.current!;
    expect(current.answers![current.slots.indexOf(player.name)]).toBe(usable && path !== "sealed" ? "preparing" : "declined");
    room.stop();
  },
);

it.each(["late", "sealed", "transfer", "generation", "match", "undated", "unknown", "stopped", "next-round"] as const)(
  "uses the timed-out announcement fence only for clock and control evidence (%s)", async path => {
    const { room, records, direct, start, play, ready, view, resume } = await cup(4, false);
    const { intermission, fence } = records;
    records.intermission = vi.fn(async request => {
      await intermission(request);
      return { status: "unknown" as const };
    });
    let read!: () => void;
    const gate = new Promise<void>(resolve => { read = resolve; });
    let sampled!: () => void;
    const sample = new Promise<void>(resolve => { sampled = resolve; });
    let release!: () => void;
    const delivery = new Promise<void>(resolve => { release = resolve; });
    const checks = vi.spyOn(records, "fence").mockImplementationOnce(async request => {
      await gate;
      const info = await fence(request);
      sampled();
      await delivery;
      if (info.status !== "ok" || path === "unknown") return { status: "unknown" };
      if (path === "transfer") return { ...info, controlGeneration: info.controlGeneration + 1,
        heldControlGeneration: info.controlGeneration + 1 };
      if (path === "generation") return { ...info, generation: info.generation + 1 };
      if (path === "match") return { ...info, matchId: id() };
      if (path === "undated") return { ...info, now: NaN };
      return info;
    });
    const observed = vi.spyOn(room, "observeSnapshot");
    await direct(start);
    await play();
    await advance(7500);
    expect(checks).toHaveBeenCalledTimes(2);
    expect(checks.mock.calls[0]).toEqual(checks.mock.calls[1]);
    const winner = await checks.mock.results[1].value;
    expect(observed.mock.calls.filter(([info]) => info === winner)).toHaveLength(1);
    expect(view().phase).toBe("break");
    await ready();
    const deadline = view().cup!.current!.replyBy!;
    const t = deadline - offset;
    // Isolate a 20 ms uncertainty interval from periodic maintenance reads.
    vi.clearAllTimers();
    room["earliestOffset"] = offset - 20;
    const [early, late] = room.lobby.players;
    if (path !== "next-round") {
      vi.setSystemTime(t + 1);
      room.sockets.drop(early);
      vi.setSystemTime(t + 5);
      room.sockets.drop(late);
    }
    vi.setSystemTime(t + 8);
    read();
    await sample;
    expect(room.localDeadline(deadline)).toBe(t + 20);
    if (path === "sealed") {
      vi.setSystemTime(t + 20);
      room.progress.cutoff();
    }
    if (path === "stopped") room.stop();
    if (path === "next-round") {
      expect(await direct(resume())).toEqual({ status: "ok" });
      expect(view().phase).toBe("playing");
    }
    const snapshot = room.snapshot;
    const revision = room.lobby.revision;
    vi.setSystemTime(t + (path === "sealed" ? 21 : 10));
    observed.mockClear();
    release();
    const result = await checks.mock.results[0].value;
    expect(observed).toHaveBeenCalledTimes(path === "unknown" ? 0 : 1);
    if (["late", "sealed", "next-round"].includes(path)) {
      expect(result).toMatchObject({ status: "ok", phase: "break", roundNumber: 1, now: deadline + 8,
        progressOperation: checks.mock.calls[0][0].operationId });
    }
    expect(room.snapshot).toBe(snapshot);
    expect(room.lobby.revision).toBe(revision);
    expect(records.intermission).toHaveBeenCalledTimes(1);
    if (path === "next-round") {
      expect(view().phase).toBe("playing");
      expect(view().cup!.current!.number).toBe(2);
    } else {
      if (path === "stopped") {
        expect(room.localDeadline(deadline)).toBe(t + 20);
        return;
      }
      if (path === "transfer") expect(room.lobby.holder.socket).toBeUndefined();
      const eligible = path === "late" || path === "transfer";
      vi.setSystemTime(t + 22);
      room.progress.cutoff();
      const current = view().cup!.current!;
      expect(current.answers![current.slots.indexOf(early.name)]).toBe("declined");
      expect(current.answers![current.slots.indexOf(late.name)]).toBe(eligible ? "preparing" : "declined");
      expect(room.localDeadline(deadline)).toBe(t + (eligible ? 2 : path === "sealed" ? 13 : 20));
    }
    room.stop();
  },
);
