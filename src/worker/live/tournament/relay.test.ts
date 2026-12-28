import { expect, it } from "vitest";
import { exchangeTeams } from "../../../shared/exchange";
import { RELAY_HANDOFF } from "../../../shared/relay";
import { LIVE_DURATION, LIVE_GRACE } from "../../../shared/room-live";
import { matchExample, scopeExample as scope } from "../../../shared/tournament/examples";
import { readOwned } from "../../tournament/queries";
import { raceResult } from "../../tournament/relay-result";
import { arrivalOf } from "./protocol";
import { advance, id, keysClose, setup, time } from "./testing";

const relay = (teamCount = 2, teamSize = 2) =>
  ({ ...matchExample, config: { mode: "relay", teamCount, teamSize, signupMinutes: 60 } }) as const;
const legDuration = RELAY_HANDOFF + LIVE_DURATION;
const reveal = LIVE_GRACE + 1001;

it.each([2, 3, 10])(
  "publishes one result across both legs for %i teams and restricts personal scores",
  async (count) => {
    const { room, db, owner, direct, start, view, make, submit, result, control } = await setup(
      true,
      true,
      undefined,
      relay(count),
    );
    const teams = exchangeTeams(count);
    expect(await direct(start)).toEqual({ status: "ok" });
    expect(view().race?.watch).toBeUndefined();
    expect(view(0).race?.watch).toBeUndefined();
    expect(view(count).race?.watch?.board).toBeDefined();
    expect(view(count).game).toBeUndefined();
    const first = teams.map((_, i) => make(i, 1));
    const when = view(0).game!.startsAt;
    await advance(keysClose - 1);
    expect(view(count).game).toBeUndefined();
    await advance(1);
    expect(view(count).game?.startsAt).toBe(when + legDuration);
    expect(view(count).race?.watch).toBeUndefined();
    expect(view().race?.watch).toBeDefined();
    const second = teams.map((_, i) => make(count + i, 1));
    for (const cmd of first) expect((await submit(cmd)).status).toEqual("scores");
    await advance(reveal);
    expect(view(0).race!.watch?.rows).toHaveLength(count);
    expect(view().race!.watch?.rows).toEqual([]);
    expect(view(count).race!.watch).toBeUndefined();
    expect(result().result_json).toBeNull();
    await advance(legDuration - reveal);
    for (const cmd of second) expect((await submit(cmd)).status).toEqual("scores");
    await advance(reveal);
    const full = JSON.parse(String(result().result_json));
    expect(full).toMatchObject({ mode: "relay", outcome: count === 2 ? "draw" : "ranked", noRecord: [] });
    expect(raceResult.safeParse(full).success).toBe(true);
    expect(full.players).toHaveLength(2 * count);
    for (const team of teams) {
      expect(full.values[team]).toBe(20);
      if (count > 2) expect(full.ranks[team]).toBe(1);
    }
    expect(JSON.stringify(full)).not.toMatch(/private|login|Proof|second|wordId|correctKeys|sample/);
    expect(view().result).not.toHaveProperty("players");
    expect(view(0).result).toMatchObject({ players: full.players.slice(0, count) });
    expect(view(count).result).toMatchObject({ players: full.players.slice(count) });
    const stored = async () => {
      const response = await readOwned(db, owner, scope.tournamentId);
      if (!("tournament" in response)) throw new Error(response.code);
      return response.tournament.matches[0].result;
    };
    expect(await stored()).toEqual(view().result);
    expect(await direct({ ...control, action: "close", phase: "published", operationId: id() })).toEqual({
      status: "closed",
    });
    expect(await stored()).toEqual(full);
    for (const bad of [
      { ...full, values: { ...full.values, blue: 21 } },
      { ...full, noRecord: ["white"] },
      { ...full, players: [full.players[1], ...full.players.slice(1)] },
      { ...full, players: full.players.map((p: object) => ({ ...p, leg: 1 })) },
      { ...full, players: full.players.map((p: object) => ({ ...p, affiliation: "private" })) },
    ])
      expect(raceResult.safeParse(bad).success).toBe(false);
    room.stop();
  },
);

it("takes a pinned E+3999 arrival after the next runner starts, excludes E+4000 and keeps true zeros", async () => {
  const { room, direct, start, view, make, submit, logins, result } = await setup(false, true, undefined, relay(3));
  await direct(start);
  const late = make(0, 1, 30),
    missed = make(2, 1);
  const round = room.progress.inputRound(late.roundId)!;
  await advance(keysClose + 3999);
  const at = Date.now(),
    pinned = round.pin(arrivalOf(late), at)!;
  expect(pinned).toBeDefined();
  await advance(1);
  expect(await submit(missed)).toMatchObject({ reason: "expired" });
  const anchor = make(4, 2);
  expect(view(4).game!.startsAt - view(0).game!.startsAt).toBe(legDuration);
  await advance(5000);
  expect(view(0).race?.watch?.rows).toEqual([]);
  expect(await round.submit(late, logins[0], at, pinned)).toEqual({ status: "scores", receipt: "accepted" });
  await advance(legDuration - 9000);
  expect(await submit(anchor)).toMatchObject({ receipt: "accepted" });
  await advance(reveal);
  expect(view().result).toMatchObject({
    mode: "relay",
    values: { white: 0, blue: 20, red: 0 },
    noRecord: ["red"],
    ranks: { white: 2, blue: 1 },
  });
  expect(JSON.parse(String(result().result_json)).players[0]).toMatchObject({ status: "accepted", score: 0 });
  room.stop();
});

it("guards the slot, limits and readiness at the scheduled handoff and publishes no rows when void", async () => {
  const { room, direct, start, view, result } = await setup(false, true, undefined, relay());
  const { lobby } = room;
  const apply = {
    ...scope,
    action: "apply" as const,
    name: "別の選手",
    team: "blue" as const,
    accepted: true as const,
    operationId: id(),
    screenProof: id(),
    returnProof: id(),
    noticeVersion: 1,
    receipt: id(),
  };
  for (const bad of [{}, { leg: 0 }, { leg: 3 }, { leg: 1, team: "red" as const }]) {
    expect(lobby.add({ ...apply, ...bad }, null)).toMatchObject({ status: "denied" });
  }
  expect(lobby.add({ ...apply, leg: 1 }, null)).toMatchObject({ reason: "occupied" });
  await direct(start);
  lobby.players[2].preparedAt = time + keysClose;
  lobby.players[3].socket = undefined;
  await advance(keysClose);
  expect(view(2).race?.absent).toBe(true);
  expect(view(3).race?.absent).toBe(true);
  expect(view(2).game).toBeUndefined();
  await advance(legDuration + reveal);
  expect(view(0).result).toEqual({ outcome: "void" });
  expect(result().outcome).toBe("void");
  expect(result().result_json).toBeNull();
  room.stop();
});

it.each([true, false])("only prepares a restored relay seat before its countdown (login %s)", async (required) => {
  const { room, start, direct, view, seats, logins, submit, make } = await setup(false, required, undefined, relay());
  expect(await direct(start)).toEqual({ status: "ok" });
  const runner = room.lobby.players[2];
  const identity = required ? logins[2] : null;
  const returnAndPrepare = async () => {
    room.sockets.drop(runner);
    const request = {
      ...scope,
      action: "return" as const,
      operationId: id(),
      screenProof: id(),
      returnProof: runner.returnProof,
      nextReturnProof: id(),
    };
    const reply = await room.run({ command: request, identity });
    if (reply.status !== "seated") throw new Error("runner could not return");
    expect(reply.seatNumber).toBe(seats[2].seatNumber);
    Object.assign(seats[2], {
      screenProof: request.screenProof,
      returnProof: request.nextReturnProof,
      seatVersion: reply.seatVersion,
      inputProof: id(),
    });
    expect(runner.confirmed).toBe(false);
    runner.socket = { send: () => {}, close: () => {} } as unknown as WebSocket;
    runner.seenUntil = Date.now() + 100_000;
    runner.connectedAt = Date.now();
    return room.run({
      identity,
      command: { ...seats[2], action: "confirm", revision: room.lobby.revision, inputProof: seats[2].inputProof! },
    });
  };
  await advance(keysClose - 1);
  expect(await returnAndPrepare()).toEqual({ status: "ok" });
  expect(view(2).game).toBeUndefined();
  await advance(1);
  expect(view(2).game?.words).toBeDefined();
  const previous = make(2);
  expect(await returnAndPrepare()).toMatchObject({ status: "denied" });
  expect(view(2).race?.watch).toBeUndefined();
  expect(view(2).game?.roundId).toBe(previous.roundId);
  expect(view(2).game?.words).toBeUndefined();
  await advance(legDuration);
  expect((await submit(previous, identity)).status).toBe("denied");
  expect((await submit({ ...previous, ...seats[2], inputProof: seats[2].inputProof! }, identity)).status).toBe(
    "denied",
  );
  room.stop();
});
