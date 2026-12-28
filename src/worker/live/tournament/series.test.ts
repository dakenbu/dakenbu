import { expect, it, vi } from "vitest";
import { SERIES_REST } from "../../../shared/series";
import { seriesDeadline } from "../../../shared/series-rules";
import { matchExample, scopeExample as scope } from "../../../shared/tournament/examples";
import { readOwned } from "../../tournament/queries";
import { seriesResult } from "../../tournament/series-result";
import { directorOf } from "./lobby";
import { advance, database, id, keysClose, offset, setup, time } from "./testing";

async function series(dual = true, required = true, size = 2) {
  const ctx = await setup(dual, required, undefined, {
    ...matchExample,
    config: { mode: "series", teamSize: size, signupMinutes: 60 },
  });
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
