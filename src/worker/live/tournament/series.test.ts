import { expect, it, vi } from "vitest";
import { SERIES_REST } from "../../../shared/series";
import { seriesDeadline } from "../../../shared/series-rules";
import { matchExample, scopeExample as scope } from "../../../shared/tournament/examples";
import { readOwned } from "../../tournament/queries";
import { seriesResult } from "../../tournament/series-result";
import { retireLiveLogin } from "../logins";
import { directorOf, target } from "./lobby";
import { advance, database, delayAnnouncement, id, keysClose, offset, setup, time } from "./testing";

async function series(dual = true, required = true, size = 2, openingDelay = 0, signupMinutes = 60) {
  const ctx = await setup(dual, required, undefined, {
    ...matchExample,
    config: { mode: "series", teamSize: size, signupMinutes },
  }, openingDelay);
  const { room, view, state, start, make, submit, logins, seats, db, owner } = ctx;
  const { lobby } = room;
  for (const actor of lobby.actors()) actor.seenUntil = time + 3_800_000;
  setInterval(() => {
    const h = lobby.holder;
    if (h.socket && room.snapshot.absentAt !== null) room.ping(h, h.socket, Date.now(), Date.now());
  }, 5000);
  const stored = async () => {
    const response = await readOwned(db, owner, scope.tournamentId);
    if (!("tournament" in response)) throw new Error(response.code);
    return response.tournament.matches[0].result;
  };
  const next = () => ({ ...start, revision: lobby.revision, operationId: id() });
  const prepare = async (i: number) => {
    const seat = seats[i];
    seat.inputProof = id();
    expect(
      await room.run({
        identity: logins[i],
        command: { ...seat, action: "confirm", revision: lobby.revision, inputProof: seat.inputProof },
      }),
    ).toEqual({ status: "ok" });
  };
  const ready = async () => {
    for (let i = 0; i < seats.length; i++) await prepare(i);
  };
  const play = async (keys: number[]) => {
    const cmds = keys.map((k, i) => (k === -1 ? make(i, 1, 30) : make(i, k)));
    await advance(keysClose);
    const last = (await state()).roundNumber === 3;
    expect(view().phase).toBe(last ? "saving" : "playing");
    expect((await state()).phase).toBe(last ? "saving" : "playing");
    expect(view(0).result).toBeUndefined();
    for (const [i, cmd] of cmds.entries()) expect((await submit(cmd, lobby.players[i].login)).status).toBe("scores");
    await advance(5001);
  };
  const rest = async (n: number) => {
    const snap = await state();
    expect(snap).toMatchObject({
      phase: "break",
      roundNumber: n,
      roomDeadline: seriesDeadline(time + offset, n + 1) + 1,
    });
    const at = snap.breakAt! + SERIES_REST;
    expect(view().series?.resumeAt).toEqual(at);
    expect(view().breakTransition! - room.now()).toBe(at - Date.now() - offset);
    expect(view().series?.awards).toBeUndefined();
    expect(view(0).game).toBeUndefined();
    expect(view().series?.rounds).toHaveLength(n);
    expect(view().series?.players).toHaveLength(dual ? 0 : seats.length * n);
    expect(view(0).series?.players).toHaveLength(seats.length * n);
    expect(await stored()).toBeNull();
    await ready();
    await advance(at - Date.now() - offset - 1);
    expect(view().canStart).toBe(false);
    expect(await ctx.direct(next())).toMatchObject({ status: "denied" });
    await advance(1);
    expect(view().canStart).toBe(true);
  };
  return { ...ctx, stored, next, prepare, ready, play, rest };
}

it("keeps the original break after logout overtakes the announcement", async () => {
  const { room, direct, start, play, records, owner, db, view, state, result } = await series(false, false);
  const { intermission } = records;
  records.intermission = vi.fn(async request => {
    const response = await intermission(request);
    await retireLiveLogin(db, owner.session);
    await room.grant([target(room.lobby.players[0])]);
    return response;
  });
  await direct(start);
  await play([3, 3, 2, 2]);
  await advance(2001);
  expect(records.intermission).toHaveBeenCalledOnce();
  expect(room.snapshot).toMatchObject({ phase: "break", controlGeneration: 2 });
  expect(view(0).series?.resumeAt).toBe((await state()).breakAt! + SERIES_REST);
  expect(view(0).series?.rounds).toHaveLength(1);
  expect(result().result_json).toBeNull();
  room.stop();
});

it("keeps one three-game result across handoff at failure and logout during retry", async () => {
  const { room, direct, start, play, rest, next, records, control, owner, db, connected, view, result } = await series(false, false);
  await direct(start);
  for (let n = 1; n <= 2; n++) {
    await play([3, 3, 2, 2]);
    await rest(n);
    expect(await direct(next())).toEqual({ status: "ok" });
  }
  const publish = vi.spyOn(records, "publish").mockResolvedValueOnce({ status: "unknown" });
  const handoff = { ...scope, operationId: id(), controlGeneration: 1, controlProof: id() };
  const { fail, retry } = records;
  records.fail = vi.fn(async request => {
    const response = await fail(request);
    await records.takeover({ ...scope, ...owner, operationId: handoff.operationId,
      controlGeneration: 1, proofHash: handoff.controlProof });
    await room.grant([target(room.lobby.players[0])]);
    return response;
  });
  await play([1, 1, 5, 5]);
  await advance(10001);
  expect(records.fail).toHaveBeenCalledOnce();
  expect(room.snapshot).toMatchObject({ phase: "failed", controlGeneration: 2, choice: 1 });
  expect(view(0).result).toBeUndefined();
  expect(result().result_json).toBeNull();
  expect(await direct({ ...handoff, action: "takeover-status" })).toMatchObject({ status: "opened" });
  connected(room.lobby.holder);
  room.lobby.holder.seenUntil = Date.now() + 30000;
  expect(view().choice).toBe(1);
  records.retry = async request => {
    const response = await retry(request);
    await retireLiveLogin(db, owner.session);
    await room.grant([target(room.lobby.players[0])]);
    return response;
  };
  expect(await direct({ ...control, action: "retry", controlGeneration: 2, controlProof: handoff.controlProof,
    operationId: id(), choice: view().choice!, confirmed: true })).toMatchObject({ status: "pending" });
  await advance(10001);
  expect(publish.mock.calls.map(([request]) => request.attempt)).toEqual([1, 2]);
  expect(publish.mock.calls[1][0].result).toEqual(publish.mock.calls[0][0].result);
  expect(room.snapshot).toMatchObject({ phase: "published", controlGeneration: 3 });
  const full = seriesResult.parse(JSON.parse(String(result().result_json)));
  expect(full.rounds).toHaveLength(3);
  expect(view(0).result).toEqual(full);
  room.stop();
});

it("reports the end of rest to both roles before the last confirmation", async () => {
  const { direct, start, next, play, view, prepare, state } = await series();
  await direct(start);
  await play([2, 2, 2, 2]);
  for (const i of [1, 2, 3]) await prepare(i);
  await advance((await state()).breakAt! + SERIES_REST - offset - Date.now() - 1);
  for (const frame of [view(), view(0)]) {
    expect(frame.series?.restElapsed).toBeUndefined();
    expect(frame.canStart).toBe(false);
  }
  await advance(1);
  for (const frame of [view(0), view()]) {
    expect(frame.series?.restElapsed).toBe(true);
    expect(frame.canStart).toBe(false);
  }
  expect(await direct(next())).toMatchObject({ status: "denied" });
  await prepare(0);
  expect(view().canStart).toBe(true);
  expect(view(0).canStart).toBe(false);
});

it.each([true, false])("awards a shared MVP and two improvement prizes after two defeats (dual %s)", async (dual) => {
  const { room, view, direct, start, next, play, rest, result, stored, control, state } = await series(dual, dual);
  expect(view().startBy).toBe(seriesDeadline(time + offset, 1));
  expect(await direct(start)).toEqual({ status: "ok" });
  for (let n = 1; n <= 2; n++) {
    await play([3, 3, 2, 2]);
    await rest(n);
    expect(view().series?.chase).toEqual({ team: "white", needed: 20 * n + 1 });
    expect(await direct(next())).toEqual({ status: "ok" });
    expect((await state()).absentAt).toBeNull();
  }
  await play([1, 1, 5, 5]);
  expect(view().phase).toBe("published");
  const full = seriesResult.parse(JSON.parse(String(result().result_json)));
  expect(full.rounds.map((r) => r.outcome)).toEqual(["blue", "blue", "white"]);
  expect(full.outcome).toBe("white");
  expect(full.values).toEqual({ blue: 140, white: 180 });
  expect(full.players).toHaveLength(12);
  expect(full.awards.mvps.map((p) => p.total)).toEqual([90, 90]);
  expect(full.awards.comebacks.map((p) => p.improvement)).toEqual([30, 30]);
  expect(view(1).result).toEqual(full);
  expect(await stored()).toEqual(view().result);
  expect(view().result).toMatchObject({ awards: full.awards });
  if (dual) {
    expect(view().result).not.toHaveProperty("players");
    database.exec("UPDATE tournament_rooms SET owner_awards=0");
    expect(await stored()).not.toHaveProperty("awards");
    expect(await stored()).not.toHaveProperty("players");
  } else expect(view().result).toEqual(full);
  expect(await direct({ ...control, action: "close", operationId: id(), phase: "published" })).toEqual({
    status: "closed",
  });
  expect(await stored()).toEqual(full);
  expect(result().result_json).not.toMatch(/private|login|Proof|correctKeys|wordId/);
  for (const bad of [
    { outcome: "blue" },
    { values: { blue: 150, white: 180 } },
    { awards: { ...full.awards, comebacks: [] } },
    { players: full.players.slice(1) },
    { players: full.players.map((p) => ({ ...p, affiliation: "private" })) },
    { players: full.players.map((p) => ({ ...p, round: 1 })) },
  ])
    expect(seriesResult.safeParse({ ...full, ...bad }).success).toBe(false);
  room.stop();
});

it.each(["empty", "zero", "partial"])(
  "distinguishes no scores, real zeros and no qualifying finisher (%s)",
  async (variant) => {
    const { room, view, direct, next, play, rest, result } = await series();
    for (let n = 1; n <= 3; n++) {
      expect(await direct(next())).toEqual({ status: "ok" });
      await play([variant === "empty" || (variant === "partial" && n === 1) ? 0 : -1, 0, 0, 0]);
      if (n < 3) await rest(n);
    }
    if (variant === "empty") {
      expect(result()).toMatchObject({ outcome: "void", result_json: null });
      expect(view(0).result).toEqual({ outcome: "void" });
    } else {
      expect(view(0).result).toMatchObject({
        mode: "series",
        values: { blue: 0, white: 0 },
        noRecord: ["white"],
        outcome: "blue",
      });
      const full = seriesResult.parse(JSON.parse(String(result().result_json)));
      expect(full.awards.mvps).toHaveLength(variant === "partial" ? 0 : 1);
      expect(full.awards.comebacks).toEqual([]);
    }
    room.stop();
  },
);

it("verifies all three game boundaries in D1 and cancels without records after game two", async () => {
  const { room, control, records, logins, view, direct, start, next, ready, play, result, state } = await series();
  await direct(start);
  await play([2, 2, 2, 2]);
  await ready();
  const snapshot = await state(),
    { lobby } = room;
  const request = {
    ...scope,
    ...directorOf(lobby.holder),
    roundNumber: 2,
    rosterVersion: lobby.revision,
    sequence: snapshot.progressSeq + 1,
    operationId: id(),
    connectionVersion: lobby.connectionVersion,
    connectedUntil: snapshot.breakAt! + SERIES_REST + 10_000,
    readyCount: 4,
    ownerPresent: true,
    playerKeys: logins.map((l) => l.session.key),
  };
  const resumeAt = snapshot.breakAt! + SERIES_REST;
  await advance(resumeAt - offset - Date.now() - 1);
  expect(await records.resume(request)).toEqual({ status: "denied" });
  await advance(1);
  for (const bad of [
    { roundNumber: 3 },
    { rosterVersion: lobby.revision - 1 },
    { readyCount: 3, playerKeys: request.playerKeys.slice(0, 3) },
    { ownerPresent: false },
    { playerKeys: [...request.playerKeys.slice(0, 3), request.playerKeys[2]] },
  ]) {
    expect(await records.resume({ ...request, ...bad })).toEqual({ status: "denied" });
  }
  lobby.players[1].confirmed = false;
  expect(await direct(next())).toMatchObject({ status: "denied" });
  lobby.players[1].confirmed = true;
  expect(await direct(next())).toEqual({ status: "ok" });
  await play([1, 1, 2, 2]);
  expect(view().series?.rounds).toHaveLength(2);
  expect(
    await direct({ ...control, action: "close", phase: "break", revision: lobby.revision, operationId: id() }),
  ).toEqual({ status: "closed" });
  expect(result()).toMatchObject({ outcome: "cancelled", reason: "manual", result_json: null });
});

for (const game of [1, 2, 3]) {
  it.each([
    { delay: 0, lost: false, writeOffset: 1 },
    { delay: 3001, lost: false, writeOffset: -1 },
    { delay: 1, lost: false },
    { delay: 2999, lost: false },
    { delay: 3000, lost: false },
    { delay: 3001, lost: false },
    { delay: 3000, lost: true },
    { delay: 3001, lost: true },
    { delay: 0, lost: false, screen: "new" },
    { delay: 1, lost: false, screen: "new" },
    { delay: 3000, lost: true, screen: "new" },
    { delay: 0, lost: false, screen: "new", upperExtra: 1 },
    { delay: 3000, lost: false, screen: "disconnected" },
    { delay: 3000, lost: false, screen: "original" },
  ])(`checks game ${game} timing %j`, async ({ delay, lost, writeOffset = 0, screen, upperExtra = 0 }) => {
    const { room, records, direct, next, play, rest, view, result, state, finish, stored, logins } = await series();
    for (let n = 1; n < game; n++) {
      expect(await direct(next())).toEqual({ status: "ok" });
      await play([2, 2, 1, 1]);
      await rest(n);
    }
    vi.setSystemTime(seriesDeadline(time, game) + Math.min(0, writeOffset));
    database.exec("UPDATE tournament_rooms SET absent_at=room_deadline");
    const command = next();
    const previous = room.progress.round;
    const method = game === 1 ? "start" : "resume";
    const { start, resume, fence } = records;
    // The disconnect write may also confirm the start. Hold its reply until after the signal decision.
    let releaseDisconnect!: () => void;
    const disconnectReply = new Promise<void>(resolve => { releaseDisconnect = resolve; });
    if (screen) {
      const disconnected = records.disconnected;
      records.disconnected = async request => {
        const response = await disconnected(request);
        await disconnectReply;
        return response;
      };
    }
    const write = async (run: () => ReturnType<typeof start>) => {
      if (writeOffset > 0) vi.setSystemTime(Date.now() + writeOffset);
      const committed = await run();
      if (writeOffset > 0) {
        expect(committed).not.toMatchObject({ phase: "playing" });
        return committed;
      }
      expect(committed).toMatchObject({ status: "ok", phase: "playing", roundNumber: game });
      if (screen) {
        const player = room.lobby.players[1];
        const proof = player.inputProof;
        expect(proof).toBeTruthy();
        room.sockets.drop(player);
        if (screen !== "disconnected") {
          const command = {
            ...scope, action: "return" as const, operationId: id(),
            returnProof: player.returnProof, nextReturnProof: id(),
            screenProof: screen === "new" ? id() : player.screenProof,
            inputProof: proof,
          };
          expect(await room.run({ command, identity: logins[1] })).toMatchObject({ status: "seated", seatVersion: 2 });
        }
        expect(player.inputProof).toBe(screen === "new" ? undefined : proof);
      }
      if (upperExtra) vi.spyOn(room, "d1UpperBound").mockImplementation(at => at + offset + upperExtra);
      if (lost) return { status: "unknown" as const };
      vi.setSystemTime(Date.now() + delay);
      return committed;
    };
    records.start = vi.fn(request => write(() => start(request)));
    records.resume = vi.fn(request => write(() => resume(request)));
    records.fence = vi.fn(async request => {
      vi.setSystemTime(Date.now() + delay);
      return fence(request);
    });
    const reply = await direct(command);
    releaseDisconnect();
    expect(records.fence).toHaveBeenCalledTimes(lost ? 1 : 0);
    if (writeOffset > 0) {
      expect(reply.status).not.toBe("ok");
      expect(room.progress.round).toBe(previous);
    } else if (game < 3 && delay + writeOffset + upperExtra > (screen === "new" ? 0 : 3000)) {
      expect(reply).toEqual({ status: "closed" });
      expect(room.progress.round).toBe(previous);
      expect(finish).toHaveBeenCalledExactlyOnceWith("lost");
      expect(result().result_json).toBeNull();
      expect(await stored()).toBeNull();
    } else {
      expect(reply).toEqual({ status: "ok" });
      const round = view(0).game!;
      expect(round.words).toBeDefined();
      if (screen === "new") {
        expect(room.lobby.players[1].inputProof).toBeUndefined();
        expect(room.lobby.players[1].confirmed).toBe(false);
        expect(view(1).game?.words).toBeUndefined();
      }
      expect(await direct(command)).toEqual(reply);
      expect(view(0).game?.roundId).toBe(round.roundId);
      expect(await state()).toMatchObject({ phase: "playing", roundNumber: game });
    }
    expect(records[method]).toHaveBeenCalledOnce();
    room.stop();
  });
}

it.each([0, 1])("keeps the shorter first D1 cutoff (write delay %i ms)", async delay => {
  const { room, records, view, direct, start, result } = await series(true, true, 2, 0, 10);
  const first = time + 600_000;
  expect(view().startBy).toBe(first + offset);
  vi.setSystemTime(first);
  database.exec("UPDATE tournament_rooms SET absent_at=room_deadline");
  const write = records.start;
  records.start = async request => {
    vi.setSystemTime(Date.now() + delay);
    const response = await write(request);
    vi.setSystemTime(Date.now() + 3001);
    return response;
  };
  const reply = await direct(start);
  if (delay) {
    expect(reply.status).not.toBe("ok");
    expect(room.progress.round).toBeUndefined();
    expect(result().result_json).toBeNull();
  } else expect(reply).toEqual({ status: "ok" });
  room.stop();
});

it.each([[0, false], [1, false], [1, true]] as const)(
  "checks a delayed score receipt across the last possible series break (+%i ms, lost %s)", async (late, lost) => {
    const { room, records, direct, start, make, submit, state, result, lease } = await series();
    vi.setSystemTime(seriesDeadline(time, 1));
    database.exec("UPDATE tournament_rooms SET absent_at=room_deadline");
    expect(await direct(start)).toEqual({ status: "ok" });
    const score = make(0);
    await advance(keysClose);
    const accepted = { status: "scores", receipt: "accepted" };
    expect(await submit(score)).toEqual(accepted);

    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const { intermission, authorize, close } = records;
    // Hold a real state broadcast too. A lost announcement reply leaves the
    // installed progress sequence unchanged while poll discovers the cutoff.
    await advance(4900);
    const who = target(room.lobby.players[0]);
    const prior = await room.grant([who]);
    expect(prior?.fresh(who)).toBe(true);
    const send = vi.mocked(room.lobby.players[0].socket!.send);
    send.mockClear();
    let broadcasting = false;
    records.authorize = async query => {
      const grant = await authorize(query);
      if (query.targets.length > 1) {
        broadcasting = grant.status === "ok";
        await held;
      }
      return grant;
    };
    room.changed();
    await advance(1);
    expect(broadcasting).toBe(true);
    let retry!: ReturnType<typeof submit>;
    let permitted = false;
    records.intermission = async request => {
      vi.setSystemTime(seriesDeadline(time, 2) - SERIES_REST + late);
      vi.spyOn(records, "authorize").mockImplementationOnce(async query => {
        const grant = await authorize(query);
        permitted = grant.status === "ok" && grant.allowed.includes(String(score.seatNumber)) && grant.remainingMs > 0;
        await held;
        return grant;
      });
      retry = submit(score);
      const reply = await intermission(request);
      return lost ? { status: "unknown" } : reply;
    };
    let finish!: () => void;
    const closing = new Promise<void>(resolve => { finish = resolve; });
    records.close = vi.fn(async request => {
      await closing;
      return close(request);
    });
    await advance(100);
    if (lost) {
      void room.check();
      await advance(1);
      expect(room.snapshot.phase).toBe("playing");
    }
    const snap = await state();
    expect(snap.phase).toBe("break");
    expect(snap.breakAt).toBe(seriesDeadline(time + offset, 2) - SERIES_REST + late);
    expect(snap.remainingMs === 0).toBe(!!late);
    expect(records.close).toHaveBeenCalledTimes(late);
    expect(lease.available).toBe(true);
    expect(permitted).toBe(true);
    expect(room.stopped).toBe(false);
    expect(prior?.fresh(who)).toBe(!late);
    expect(prior?.freshForPresence(who)).toBe(!late);
    expect(prior?.freshForSubmission(who)).toBe(!late);
    release();
    expect(await retry).toMatchObject(late ? { status: "pending" } : accepted);
    await advance(1);
    if (late) expect(send).not.toHaveBeenCalled();
    else expect(send).toHaveBeenCalledWith(expect.stringContaining('"phase":"break"'));
    finish();
    if (late) {
      await room.check();
      expect(result()).toMatchObject({ outcome: "cancelled", reason: "timeout", result_json: null });
      expect(room.stopped).toBe(true);
    }
    room.stop();
  },
);

it("does not shorten the five-minute rest to fit a late intermediate announcement", async () => {
  const { room, direct, start, records, state, result } = await series();
  const first = seriesDeadline(time, 1);
  vi.setSystemTime(first);
  database.exec("UPDATE tournament_rooms SET absent_at=room_deadline");
  expect(await direct(start)).toEqual({ status: "ok" });
  const original = records.intermission;
  records.intermission = async (request) => {
    vi.setSystemTime(seriesDeadline(time, 2) - SERIES_REST + 1);
    return original(request);
  };
  await advance(keysClose + 6000);
  if ((await state()).phase !== "closed") await room.check();
  expect(result()).toMatchObject({ outcome: "cancelled", reason: "timeout", result_json: null });
  room.stop();
});

it.each([false, true])(
  "keeps a single second game when a player reloads during resume (committed %s)",
  async (committed) => {
    const { room, records, start, control, play, rest, next, direct, seats, logins, view, state, prepare } =
      await series();
    await direct(start);
    await play([2, 2, 1, 1]);
    await rest(1);
    const resume = records.resume,
      fence = records.fence;
    const second = next();
    let held!: Parameters<typeof resume>[0];
    records.resume = async (request) => {
      held = request;
      if (committed) expect((await resume(request)).status).toBe("ok");
      return { status: "unknown" };
    };
    records.fence = async () => ({ status: "unknown" });
    expect((await direct(second)).status).toBe("pending");
    const player = room.lobby.players[1];
    room.sockets.drop(player);
    const command = {
      ...scope,
      action: "return" as const,
      operationId: id(),
      returnProof: player.returnProof,
      screenProof: id(),
      nextReturnProof: id(),
    };
    expect(await room.run({ command, identity: logins[1] })).toMatchObject({ status: "seated", seatVersion: 2 });
    Object.assign(seats[1], {
      screenProof: command.screenProof,
      returnProof: command.nextReturnProof,
      seatVersion: 2,
      inputProof: undefined,
    });
    player.socket = { send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
    player.seenUntil = Date.now() + 200_000;
    records.resume = resume;
    records.fence = fence;
    const decision = await direct({
      ...control,
      action: "operation-status",
      operation: "start",
      operationId: second.operationId,
    });
    if (committed) {
      expect(decision).toEqual({ status: "ok" });
      expect(view(1).game?.words).toBeUndefined();
      expect(
        await room.run({
          identity: logins[1],
          command: { ...seats[1], action: "confirm", revision: room.lobby.revision, inputProof: id() },
        }),
      ).toMatchObject({ status: "denied" });
    } else {
      expect(decision).toMatchObject({ status: "denied" });
      expect(view().phase).toBe("break");
      expect(view().canStart).toBe(false);
      expect((await resume(held)).status).toBe("denied");
      await prepare(1);
      expect(await direct(next())).toEqual({ status: "ok" });
      expect(view(1).game?.words).toBeDefined();
    }
    const round = view(0).game!.roundId;
    expect((await direct(second)).status).toBe(decision.status);
    expect(view(0).game?.roundId).toBe(round);
    expect(view().series?.rounds).toHaveLength(1);
    expect(await state()).toMatchObject({ phase: "playing", roundNumber: 2 });
    room.stop();
  },
);

it.each(["before", "after", "lost"] as const)("keeps five minutes from the D1 announcement with delay %s", async (delay) => {
  const { room, records, direct, start, play, rest, next } = await series(true, true, 2, 700);
  delayAnnouncement(records, delay);
  await direct(start);
  await play([2, 2, 1, 1]);
  await advance(2500);
  await rest(1);
  expect(records.intermission).toHaveBeenCalledOnce();
  expect(await direct(next())).toEqual({ status: "ok" });
  room.stop();
});

it("rejects a second game if a guest expires during the D1 write", async () => {
  const { room, direct, start, next, play, rest, records, state } = await series(false, false);
  await direct(start);
  await play([1, 1, 1, 1]);
  await rest(1);
  const player = room.lobby.players[2];
  player.seenUntil = Date.now() + 1;
  const resume = records.resume;
  records.resume = request => {
    vi.setSystemTime(player.seenUntil);
    return resume(request);
  };
  expect((await direct(next())).status).toBe("denied");
  expect(await state()).toMatchObject({ phase: "break", roundNumber: 1 });
  room.stop();
});

it("replays an already committed second start after its connection bound", async () => {
  const { room, direct, start, next, play, rest, records, state, view } = await series(false, false);
  await direct(start);
  await play([1, 1, 1, 1]);
  await rest(1);
  room.lobby.players[0].seenUntil = Date.now() + 1;
  const resume = records.resume;
  records.resume = async request => {
    expect(await resume(request)).toMatchObject({ phase: "playing", roundNumber: 2 });
    vi.setSystemTime(Date.now() + 1);
    expect(await resume(request)).toMatchObject({ phase: "playing", roundNumber: 2 });
    return { status: "unknown" };
  };
  const command = next();
  expect(await direct(command)).toEqual({ status: "ok" });
  const game = view(0).game!;
  expect(game.words).toBeDefined();
  expect(await direct(command)).toEqual({ status: "ok" });
  expect(view(0).game?.roundId).toBe(game.roundId);
  expect((await state()).roundNumber).toBe(2);
  room.stop();
});
