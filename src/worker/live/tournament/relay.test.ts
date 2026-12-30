import { TOURNAMENT_NOTICE_VERSION } from "../../../shared/tournament";
import { expect, it, vi } from "vitest";
import { exchangeTeams } from "../../../shared/exchange";
import { RELAY_LEAD, RELAY_HANDOFF } from "../../../shared/relay";
import { newRelayProgress, relayBoard, relayProgress, relaySchedule } from "../../../shared/relay-rules";
import { LIVE_DURATION, LIVE_GRACE } from "../../../shared/room-live";
import { matchExample, scopeExample as scope } from "../../../shared/tournament/examples";
import { readOwned } from "../../tournament/queries";
import { raceResult } from "../../tournament/relay-result";
import { arrivalOf } from "./protocol";
import { advance, database, id, relayKeysClose, offset, setup, time } from "./testing";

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
    expect(when).toBe(time + offset + 10_000);
    await advance(relayKeysClose - 1);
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

it.each([600, 416, 415, 412, 410, 409, 400])(
  "checks the first leg at final authorization with login expiry E+%i",
  async expires => {
    const { room, records, direct, start, view, make, submit } = await setup(false, true, undefined, relay());
    await direct(start);
    const score = make(0);
    await advance(relayKeysClose + 100);
    const end = time + relayKeysClose;
    // Prior reads have narrowed D1 time to [local + offset, local + offset + 5].
    room["latestOffset"] = offset + 5;
    const login = room.lobby.players[0].login!;
    login.session.expires = end + offset + expires;
    database.prepare("UPDATE room_live_logins SET expires_at=? WHERE login_key=?").run(login.session.expires, login.session.key);
    const authorize = records.authorize;
    let checked;
    vi.spyOn(records, "authorize").mockImplementationOnce(async request => {
      vi.setSystemTime(end + 400);
      const grant = await authorize(request);
      if (grant.status === "ok") checked = { now: grant.now, allowed: grant.allowed };
      vi.setSystemTime(end + 410);
      return grant;
    });
    const reply = await submit(score);
    expect(checked).toEqual({ now: end + offset + 400, allowed: expires > 400 ? ["1"] : [] });
    expect(view(0).game?.receipt).toBe(expires > 415 ? "accepted" : undefined);
    expect(reply.status).toBe(expires > 415 ? "scores" : expires === 400 ? "denied" : "pending");
    room.stop();
  },
);

it.each([[800, 0], [999, 0], [999, 1], [1000, 0], [1001, 0]])(
  "checks withdrawal after %i ms with %i ms of clock uncertainty",
  async (delay, uncertainty) => {
    const { room, records, direct, start, view, make, seats, submit } = await setup(false, true, undefined, relay());
    await direct(start);
    const score = make(0);
    const withdraw = { ...seats[0], inputProof: seats[0].inputProof!, action: "withdraw" as const, roundId: score.roundId };
    await advance(relayKeysClose - 500);
    const sent = Date.now();
    room["latestOffset"] = offset + uncertainty;
    const { session } = room.lobby.players[0].login!;
    session.expires = sent + offset + 1000;
    database.prepare("UPDATE room_live_logins SET expires_at=? WHERE login_key=?").run(session.expires, session.key);
    const authorize = records.authorize;
    let checked;
    vi.spyOn(records, "authorize").mockImplementationOnce(async request => {
      vi.setSystemTime(sent + 700);
      const grant = await authorize(request);
      if (grant.status === "ok") checked = { now: grant.now, allowed: grant.allowed };
      vi.setSystemTime(sent + delay);
      return grant;
    });
    const reply = await submit(withdraw);
    expect(checked).toEqual({ now: sent + offset + 700, allowed: ["1"] });
    const valid = delay + uncertainty < 1000;
    expect(view(0).game?.receipt).toBe(valid ? "withdrawn" : undefined);
    expect(reply.status).toBe(valid ? "ok" : "pending");
    if (valid) {
      expect(await submit(withdraw)).toEqual({ status: "ok" });
      expect(await submit(score)).toEqual({ status: "scores", receipt: "withdrawn" });
    }
    room.stop();
  },
);

it("keeps an accepted first leg when only the receipt authorization crosses expiry", async () => {
  const { room, records, direct, start, view, make, submit } = await setup(false, true, undefined, relay());
  await direct(start);
  const score = make(0);
  await advance(relayKeysClose + 100);
  const authorize = records.authorize;
  vi.spyOn(records, "authorize").mockImplementationOnce(authorize).mockImplementationOnce(async request => {
    const grant = await authorize(request);
    vi.setSystemTime(Date.now() + 10);
    return grant.status === "ok" ? { ...grant, remainingMs: 10 } : grant;
  });
  expect(await submit(score)).toMatchObject({ status: "pending" });
  expect(view(0).game?.receipt).toBe("accepted");
  room.stop();
});

it("keeps the first guest score across handoff when every authorization takes 600 ms", async () => {
  const { room, records, direct, start, view, make, submit, result } = await setup(false, false, undefined, relay());
  await direct(start);
  const first = make(0, 1), later = make(0, 6);
  const startsAt = view(0).game!.startsAt;
  await advance(relayKeysClose + RELAY_HANDOFF - 1);
  const authorize = records.authorize;
  records.authorize = async request => {
    const grant = await authorize(request);
    await new Promise(resolve => setTimeout(resolve, 600));
    return grant;
  };
  const reply = submit(first, null);
  await advance(1);
  expect(view(2).game?.startsAt).toBe(startsAt + legDuration);
  expect(view(2).game?.words).toBeDefined();
  expect(view(2).race?.watch).toBeUndefined();
  const retry = submit(later, null);
  await advance(599);
  expect(view(0).game?.receipt).toBe("accepted");
  expect(result().result_json).toBeNull();
  await advance(600);
  for (const response of await Promise.all([reply, retry])) expect(response).toMatchObject({ receipt: "accepted" });
  await advance(LIVE_DURATION + reveal);
  expect(view().result).toMatchObject({ values: { blue: 10, white: 0 } });
  room.stop();
});

it("takes a pinned E+3999 arrival after the next runner starts, excludes E+4000 and keeps true zeros", async () => {
  const { room, direct, start, view, make, submit, logins, result } = await setup(false, true, undefined, relay(3));
  await direct(start);
  const late = make(0, 1, 30),
    missed = make(2, 1);
  const round = room.progress.inputRound(late.roundId)!;
  await advance(relayKeysClose + 3999);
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
    noticeVersion: TOURNAMENT_NOTICE_VERSION,
    receipt: id(),
  };
  for (const bad of [{}, { leg: 0 }, { leg: 3 }, { leg: 1, team: "red" as const }]) {
    expect(lobby.add({ ...apply, ...bad }, null)).toMatchObject({ status: "denied" });
  }
  expect(lobby.add({ ...apply, leg: 1 }, null)).toMatchObject({ reason: "occupied" });
  await direct(start);
  lobby.players[2].preparedAt = time + relayKeysClose;
  lobby.players[3].socket = undefined;
  await advance(relayKeysClose);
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
  await advance(relayKeysClose - 1);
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

async function startRelay(count: number, dual = false) {
  const fixture = await setup(dual, true, undefined, relay(count));
  const { room, direct, start, view } = fixture;
  expect(await direct(start)).toEqual({ status: "ok" });
  const race = room.progress.race!;
  const { startsAt, id: roundId } = race.first;
  const at = (elapsed: number) => advance(startsAt + elapsed - Date.now());
  const board = () => view().race!.watch!.board;
  function sample(index: number, second: number, elapsed = second * 1000) {
    race.update(room.lobby.players[index], {
      type: "sample", roundId, second, correctKeys: second, missKeys: 0,
    }, startsAt + elapsed);
  }
  return { ...fixture, race, at, board, sample, roundId };
}

async function liveRelay(count: number, dual = false) {
  const fixture = await startRelay(count, dual);
  const { at, sample } = fixture;
  await at(1000);
  for (let i = 0; i < count; i++) sample(i, 1);
  await at(2000);
  for (let i = 1; i < count; i++) sample(i, 2);
  return fixture;
}

it.each([4400, 4999, 5000, 5001])("keeps the published recovery hold until the third sample at %i ms", async third => {
  const { room, race, at, board, sample } = await startRelay(3);
  const start = race.first.startsAt + offset;
  const timing = relaySchedule(start - RELAY_LEAD, 2)[0];
  const event = (index: number, second: number) => ({
    team: exchangeTeams(3)[index], second, correctKeys: second, missKeys: 0,
  });
  let reference = newRelayProgress(timing, 3);
  for (const second of [1, 2, 3]) {
    const elapsed = second * 1000 + 100;
    await at(elapsed);
    for (const index of [0, 1]) {
      sample(index, second, elapsed);
      reference = relayProgress(reference, start + elapsed, event(index, second));
    }
    await advance(0);
  }
  expect(board()).toMatchObject({ phase: "stale", second: 0, multi: { seconds: { blue: 3, white: 3, red: 0 } } });
  await at(3200);
  sample(2, 1, 2900);
  // The first approved backfill restores continuity, but rows already at
  // second three must wait there. Start the shared clock at that public hold.
  reference = relayProgress(reference, start + 3200, event(2, 1));
  reference = { ...reference, hold: 3, nextAt: start + 5000 };
  async function check(elapsed: number, progress = reference) {
    await at(elapsed);
    const expected = relayBoard([{ progress }], start + elapsed).board;
    const { focus: _focus, ...shown } = board();
    expect(shown).toEqual(expected);
  }
  await check(3200);
  await at(4100);
  function fourth(progress: typeof reference) {
    for (const index of [0, 1]) progress = relayProgress(progress, start + 4100, event(index, 4));
    return progress;
  }
  for (const index of [0, 1]) sample(index, 4, 4100);
  await check(4100, fourth(reference));
  await at(4200);
  sample(2, 2, 3900);
  reference = fourth(relayProgress(reference, start + 3900, event(2, 2)));
  await check(4200);
  await at(third);
  sample(2, 3, third);
  reference = relayProgress(reference, start + third, event(2, 3));
  await check(third);
  await check(6000);
  await check(6001);
  room.stop();
});

it.each(
  [
    { arrival: 3150, approval: 3300, replayAgain: false },
    { arrival: 3150, approval: 3300, replayAgain: true },
    { arrival: 3200, approval: 3300, replayAgain: false },
    { arrival: 3800, approval: 3900, replayAgain: false },
  ].flatMap(timing =>
    [4999, 5000, 5001].flatMap(third =>
      ["none", "earlier", "before", "after"].map(fourth => ({ ...timing, third, fourth })),
    ),
  ),
)(
  "keeps the original hold after backfill $arrival/$approval, replayAgain=$replayAgain, third $third, fourth $fourth",
  async ({ arrival, approval, replayAgain, third, fourth }) => {
    const { room, race, at, board, sample } = await startRelay(3);
    const leaders = (second: number, elapsed: number) => {
      for (const index of [0, 1]) sample(index, second, elapsed);
    };
    await at(1100);
    leaders(1, 1100);
    await at(2100);
    if (!replayAgain) leaders(2, 2100);
    await at(3100);
    leaders(3, 3100);
    const held = (red: number) => ({
      phase: "stale", staleSince: race.first.startsAt + offset + 3000,
      multi: { seconds: { blue: 3, white: 3, red } },
    });
    expect(board()).toMatchObject(held(0));
    await at(3200);
    sample(2, 1, 2900);
    expect(board()).toMatchObject(held(1));
    await at(approval);
    sample(2, 2, arrival);
    if (replayAgain) {
      // Each approval inserts another sample before the same published hold.
      for (const index of [1, 0]) {
        expect(board()).toMatchObject(held(2));
        await advance(100);
        sample(index, 2, 2100);
      }
    }
    expect(board()).toMatchObject(held(2));
    if (fourth === "earlier") {
      await at(4100);
      leaders(4, 4100);
      expect(board()).toMatchObject(held(2));
    }
    await at(third);
    if (fourth === "before") leaders(4, third);
    sample(2, 3, third);
    if (fourth === "after") leaders(4, third);
    const row = third < 5000 || fourth === "none" ? 3 : 4;
    const shown = board();
    if (third < 5000) expect(shown.multi?.ranks?.red?.rank).toBe(1);
    else expect(shown.multi?.ranks).toBeUndefined();
    expect(shown).toMatchObject({
      phase: third < 5000 ? "live" : "stale", second: 3,
      multi: { seconds: { blue: row, white: row, red: 3 } },
    });
    room.stop();
  },
);

it("replays earlier approvals across successive holds without advancing the displayed rows", async () => {
  const { room, race, at, board, sample } = await startRelay(3);
  for (const base of [0, 3]) {
    const tick = (ms: number) => at(base * 1000 + ms);
    await tick(1500);
    sample(0, base + 1);
    if (base === 0) sample(1, 1); // White already sent second four in the first pass.
    await tick(3100);
    for (const index of [0, 1]) sample(index, base + 3);
    await tick(3200);
    sample(2, base + 1, base * 1000 + 2900);
    await tick(4100);
    // The packet arrived before the hold, so approval forces a replay through it.
    sample(0, base + 2, base * 1000 + 2100);
    sample(1, base + 4, base * 1000 + 4100);
    await advance(0);
    expect(board()).toMatchObject({
      phase: "stale", staleSince: race.first.startsAt + offset + (base + 3) * 1000,
      multi: { seconds: { blue: base + 3, white: base + 3, red: base + 1 } },
    });
    await tick(4400);
    sample(2, base + 3, base * 1000 + 4400);
    await advance(0);
    expect(board()).toMatchObject({ phase: "live", second: base + 3 });
  }
  room.stop();
});

it.each([2, 3, 10].flatMap(count => [3999, 4000, 4001].map(arrival => ({ count, arrival }))))(
  "keeps arrival order for $count teams at $arrival ms when only the timer crossed the deadline",
  async ({ count, arrival }) => {
    const { room, race, at, sample, board, view } = await liveRelay(count);
    await at(3900);
    vi.setSystemTime(race.first.startsAt + 4200);
    race.advance(Date.now());
    expect(view(0).race?.watch).toBeUndefined();
    sample(0, 2, arrival);
    expect(board()).toMatchObject({ phase: arrival <= 4000 ? "live" : "stale", second: 2 });
    room.stop();
  },
);

it.each([2, 3, 10])("keeps the exact timeout tick comparable for %i teams", async count => {
  const { room, at, sample, board } = await liveRelay(count);
  await at(4000);
  expect(board().phase).toBe("stale");
  sample(0, 2, 4000);
  expect(board()).toMatchObject({ phase: "live", second: 2 });
  room.stop();
});

it.each([4999, 5000, 5001])("checks the published hold before resuming red at %i ms", async third => {
  const { room, at, sample, board } = await startRelay(3);
  await at(1000);
  for (const i of [0, 1, 2]) sample(i, 1);
  await at(2000);
  for (const i of [0, 1]) sample(i, 2);
  await at(3000);
  for (const i of [0, 1]) sample(i, 3);
  await at(4001);
  expect(board()).toMatchObject({ phase: "stale", multi: { seconds: { white: 3, blue: 3, red: 1 } } });
  await at(4200);
  sample(2, 2, 3900);
  expect(board()).toMatchObject({ phase: "stale", multi: { seconds: { white: 3, blue: 3, red: 2 } } });
  await at(third);
  sample(2, 3, third);
  const shown = board();
  expect(shown).toMatchObject({ phase: third < 5000 ? "live" : "stale", second: 3 });
  expect(shown.focus?.pairs.map(pair => pair.opponent)).toEqual(third < 5000 ? ["blue", "red"] : ["blue"]);
  expect(!!shown.multi?.ranks).toBe(third < 5000);
  room.stop();
});

it.each([2, 3, 10].flatMap(count => [3999, 4000, 4001].map(arrival => ({ count, arrival }))))(
  "compares $count teams at arrival $arrival ms after the timeout tick",
  async ({ count, arrival }) => {
    const { room, at, sample, board } = await liveRelay(count);
    await at(4001);
    expect(board()).toMatchObject({ phase: "stale", second: 1 });
    await at(4200);
    sample(0, 2, arrival);
    await advance(0);
    const shown = board();
    expect(shown).toMatchObject({ phase: "stale", second: 2 });
    expect(shown.gap).toBeUndefined();
    expect(shown.multi?.ranks).toBeUndefined();
    if (count > 2) expect(shown.focus?.pairs).toEqual([]);
    await at(5000);
    expect(board().phase).toBe("stale");
    room.stop();
  },
);

it.each([2, 3, 10])("rechecks recovery at projection and clears only the published hold for %i teams", async count => {
  const { room, race, at, sample, board, roundId } = await liveRelay(count);
  const setTime = (ms: number) => vi.setSystemTime(race.first.startsAt + ms);
  await at(3900);
  setTime(4001);
  expect(board().phase).toBe("stale");
  setTime(4200);
  sample(0, 2, 3999);
  for (let i = count - 1; i >= 0; --i) sample(i, 3, 4100);
  race.advance(Date.now()); // Fresh internally, but no spectator saw it.
  setTime(5000);
  const held = board();
  expect(held).toMatchObject({ phase: "stale", second: 3 });
  expect(held.gap).toBeUndefined();
  expect(held.multi?.ranks).toBeUndefined();
  setTime(5100);
  for (let i = 1; i < count; i++) sample(i, 4, 5100);
  race.update(room.lobby.players[0], {
    type: "sample", roundId, second: 4, correctKeys: 5, missKeys: 0,
  }, Date.now());
  const recovered = board();
  expect(recovered).toMatchObject({ phase: "live", second: 4 });
  if (count === 2) expect(recovered).toMatchObject({ gap: 10, leader: "blue" });
  else expect(recovered.focus?.pairs[0]).toMatchObject({ opponent: "blue", second: 4, gap: 10 });
  setTime(7200);
  race.advance(Date.now());
  for (let i = 0; i < count; i++) sample(i, 5, 7000);
  expect(board()).toMatchObject({ phase: "live", second: 5 });
  setTime(8001);
  expect(board().phase).toBe("stale");
  for (let i = 0; i < count; i++) sample(i, 6, 7999);
  expect(board()).toMatchObject({ phase: "stale", second: 6 });
  room.stop();
});

it.each([2, 3, 10])("requires fresh records even when no row had advanced for %i teams", async count => {
  const { room, at, sample, board } = await startRelay(count);
  await at(1000);
  for (let i = 0; i < count; i++) sample(i, 1);
  await at(4001);
  expect(board()).toMatchObject({ phase: "stale", second: 1 });
  await at(4200);
  for (let i = count - 1; i >= 0; --i) sample(i, 2, 3999 - i);
  const shown = board();
  expect(shown).toMatchObject({ phase: "stale", second: 2 });
  if (count > 2) expect(shown.focus?.pairs).toEqual([]);
  else expect(shown.gap).toBeUndefined();
  room.stop();
});

it("keeps comparing the leading pair while a delayed sample cannot restore the other pairs", async () => {
  const { room, at, sample, board } = await startRelay(3);
  await at(1000);
  for (const i of [0, 1, 2]) sample(i, 1);
  await at(3000);
  sample(0, 2);
  sample(0, 3);
  sample(1, 3);
  await at(4001);
  const blue = { opponent: "blue", second: 3, base: 30, other: 30, gap: 0 };
  expect(board().focus?.pairs).toMatchObject([blue]);
  await at(4200);
  sample(2, 2, 3999);
  expect(board().focus?.pairs).toMatchObject([blue]);
  sample(2, 3, 4100);
  expect(board().focus?.pairs).toMatchObject([blue, { opponent: "red", second: 3 }]);
  room.stop();
});

it.each([
  { shown: 0, arrival: 4001, approval: 4001 },
  { shown: 0, arrival: 4100, approval: 4100 },
  { shown: 0, arrival: 4100, approval: 5000 },
  { shown: 4000, arrival: 4100, approval: 4200 },
  { shown: 4000, arrival: 4100, approval: 4999 },
  { shown: 4000, arrival: 4100, approval: 5000 },
  { shown: 4001, arrival: 4100, approval: 4200 },
  { shown: 4001, arrival: 4001, approval: 4200 },
  { shown: 4001, arrival: 4000, approval: 4200 },
])("uses only rows sent at $shown for red arriving at $arrival and approved at $approval", async ({
  shown, arrival, approval,
}) => {
  const { room, race, at, sample, board } = await startRelay(3);
  await at(1000);
  for (const i of [0, 1, 2]) sample(i, 1);
  await at(3000);
  for (const i of [0, 1]) {
    sample(i, 2);
    sample(i, 3);
  }
  await at(3900);
  const clock = (ms: number) => vi.setSystemTime(race.first.startsAt + ms);
  clock(4000);
  const redFirst = approval === 4001;
  if (!redFirst) sample(1, 4);
  if (shown === 4000) expect(board().multi?.seconds.blue).toBe(2);
  clock(4001);
  race.advance(Date.now());
  if (shown === 4001) expect(board().multi?.seconds.blue).toBe(4);
  clock(approval);
  sample(2, 3, arrival);
  if (redFirst) sample(1, 4, arrival);
  // A duplicate with different counts must not replace the accepted sample.
  race.update(room.lobby.players[2], {
    type: "sample", roundId: race.first.id, second: 3, correctKeys: 4, missKeys: 0,
  }, Date.now());
  const result = board();
  expect(result.values.red).toBe(30);
  const held = shown === 4001 || (shown === 4000 && approval >= 5000);
  expect(result).toMatchObject({
    phase: held ? "stale" : "live", second: 3,
    multi: { seconds: { blue: held ? 4 : 3, white: 3, red: 3 } },
  });
  expect(!!result.multi?.ranks).toBe(!held);
  room.stop();
});

it.each([
  { arrival: 4000, approval: 4100 },
  { arrival: 4001, approval: 4001 },
  { arrival: 4001, approval: 4999 },
  { arrival: 4002, approval: 4100 },
])("discards unsent previews across two timeouts for arrival $arrival and approval $approval", async ({
  arrival, approval,
}) => {
  const { room, race, at, sample, board } = await startRelay(3);
  await at(1000);
  for (const i of [0, 1, 2]) sample(i, 1);
  await at(1900);
  for (const base of [0, 2]) {
    const clock = (elapsed: number) => vi.setSystemTime(race.first.startsAt + base * 1000 + elapsed);
    clock(3999);
    for (const i of [0, 1]) sample(i, base + 3);
    clock(4001);
    expect(board()).toMatchObject({ phase: "stale", multi: { seconds: { blue: base + 3 } } });
    sample(1, base + 4, base * 1000 + 4001);
    race.advance(Date.now());
    const preview = room.view(room.lobby.holder, 0, {}).race!.watch!.board;
    expect(preview.multi?.seconds.blue).toBe(base + 4);
    clock(approval);
    sample(2, base + 3, base * 1000 + arrival);
    const sent = board();
    expect(sent).toMatchObject({ phase: "live", second: base + 3 });
    expect(sent.focus?.pairs.map(pair => pair.second)).toEqual([base + 3, base + 3]);
    clock(5999);
    expect(board().phase).toBe("live");
  }
  expect(board().second).toBe(5);
  vi.setSystemTime(race.first.startsAt + 8000);
  expect(board().phase).toBe("stale");
  room.stop();
});

it("does not freeze rows advanced by the timer alone", async () => {
  const { room, race, at, sample, board } = await liveRelay(3);
  await at(3100);
  sample(1, 3);
  sample(2, 3);
  await at(3900);
  vi.setSystemTime(race.first.startsAt + 4200);
  race.advance(Date.now());
  sample(0, 2, 3999);
  expect(board()).toMatchObject({
    phase: "live", second: 2, multi: { seconds: { white: 2, blue: 2, red: 2 } },
  });
  room.stop();
});

it.each([2, 3])("replays reverse approvals through the current tick for %i teams", async count => {
  const { room, at, sample, board, race } = await liveRelay(count);
  await at(4800);
  sample(1, 3, 4700);
  await advance(0);
  expect(board().multi?.seconds.blue).toBe(count === 2 ? undefined : 3);
  await at(4900);
  sample(0, 2, 4000);
  await advance(0);
  expect(board().second).toBe(2);
  if (count === 2) expect(board().phase).toBe("stale");
  else expect(board().multi?.seconds.blue).toBe(3);
  await at(5001);
  for (let i = 0; i < count; i++) if (i !== 1) sample(i, 3, 5000);
  await advance(0);
  expect(board()).toMatchObject({ phase: "stale", second: 3 });
  await at(6100);
  sample(0, 4, 4500);
  await advance(0);
  expect(board()).toMatchObject({ phase: "stale", second: 3, staleSince: race.first.startsAt + offset + 6000 });
  room.stop();
});

it.each([
  { accepted: 32999, beforeTimer: true },
  { accepted: 32999, beforeTimer: false },
  { accepted: 33000, beforeTimer: false },
  { accepted: 33001, beforeTimer: false },
])("compares at withdrawal acceptance at $accepted ms (before timer: $beforeTimer)", async ({ accepted, beforeTimer }) => {
  const { room, race, at, sample, board, roundId, seats, submit, view } = await startRelay(3);
  for (let second = 1; second <= 31; second++) {
    await at(second * 1000);
    for (const i of second === 31 ? [0, 1] : [0, 1, 2]) sample(i, second);
  }
  await at(32998);
  expect(board()).toMatchObject({ phase: "live", second: 30 });
  const grant = room.grant.bind(room);
  vi.spyOn(room, "grant").mockImplementationOnce(async targets => {
    const result = await grant(targets);
    expect(view(2).game?.receipt).toBeUndefined();
    expect(board().noRecord ?? []).toEqual([]);
    vi.setSystemTime(race.first.startsAt + accepted);
    return result;
  });
  expect(await submit({ ...seats[2], inputProof: seats[2].inputProof!, action: "withdraw", roundId }))
    .toEqual({ status: "ok" });
  expect(view(2).game?.receipt).toBe("withdrawn");
  vi.setSystemTime(race.first.startsAt + 33002);
  if (!beforeTimer) await advance(0);
  const shown = board();
  expect(shown).toMatchObject({ phase: accepted <= 33000 ? "live" : "stale", second: 31, noRecord: ["red"] });
  expect(!!shown.multi?.ranks).toBe(accepted <= 33000);
  vi.setSystemTime(race.first.startsAt + 34000);
  expect(board().phase).toBe("stale");
  room.stop();
});

it("keeps withdrawals and ignores approvals after handoff and settlement", async () => {
  const { room, at, sample, board, roundId, seats, submit, view } = await liveRelay(3);
  await at(4100);
  expect(await submit({ ...seats[2], inputProof: seats[2].inputProof!, action: "withdraw", roundId }))
    .toEqual({ status: "ok" });
  await advance(0);
  sample(2, 3);
  sample(0, 2, 4000);
  await advance(0);
  expect(board()).toMatchObject({ phase: "stale", second: 2, noRecord: ["red"], multi: { seconds: { red: 0 } } });
  await at(LIVE_DURATION);
  expect(view(3).game).toBeDefined();
  sample(0, 59);
  sample(1, 59);
  await advance(0);
  expect(board()).toMatchObject({ phase: "collecting", second: 2 });
  await advance(reveal);
  const watch = view().race!.watch;
  expect(watch?.results[0].status.red).toBe("withdrawn");
  sample(0, 59);
  await advance(0);
  expect(view().race!.watch).toEqual(watch);
  room.stop();
});

it("does not rewind a split row when approval coincides with the next timeout", async () => {
  const { room, at, sample, board } = await liveRelay(3);
  await at(4100);
  sample(1, 4, 4100);
  await at(5000);
  expect(board().multi?.seconds.blue).toBe(4);
  sample(0, 2, 4000);
  await advance(0);
  expect(board().multi?.seconds.blue).toBe(4);
  room.stop();
});

it.each(["allowed", "unpublished", "unknown", "revoked", "replaced", "expired"])(
  "uses socket arrival only after a current grant (%s)",
  async mode => {
    const { room, records, logins, roundId, board, at, connected } = await liveRelay(2);
    const player = room.lobby.players[0];
    room.sockets.drop(player);
    const ticket = room.sockets.ticket(player);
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
      room.sockets.accept(logins[0]);
    } finally {
      vi.unstubAllGlobals();
    }
    receive({ data: JSON.stringify({ type: "auth", ticket: ticket.ticket }) });
    await advance(0);
    expect(player.socket).toBe(socket);
    const race = room.progress.race!;
    if (mode === "unpublished") {
      await at(3900);
      vi.setSystemTime(race.first.startsAt + 4000);
    } else await at(4000);
    const authorize = records.authorize;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    records.authorize = async request => {
      const result = await authorize(request);
      await gate;
      return mode === "unknown" ? { status: "unknown" } : result;
    };
    receive({ data: JSON.stringify({ type: "sample", roundId, second: 2, correctKeys: 2, missKeys: 0 }) });
    records.authorize = authorize;
    if (mode === "unpublished") {
      vi.setSystemTime(race.first.startsAt + 4001);
      race.advance(Date.now());
    } else {
      await at(4001);
      expect(board()).toMatchObject({ phase: "stale", second: 1 });
    }
    if (mode === "revoked") room.revoke(logins[0].session.key);
    if (mode === "replaced") connected(player);
    if (mode === "expired") player.seenUntil = Date.now();
    release();
    await advance(1);
    if (mode === "unpublished") expect(board()).toMatchObject({ phase: "live", second: 2, gap: 0 });
    else expect(board()).toMatchObject({ phase: "stale", second: mode === "allowed" ? 2 : 1 });
    room.stop();
  },
);

it.each([2, 3])("crosses later timeouts after a long approval delay for %i teams", async count => {
  const { room, at, sample, board, race } = await liveRelay(count);
  await at(6800);
  sample(1, 3, 5000);
  await advance(0);
  sample(0, 2, 4000);
  await advance(0);
  expect(board()).toMatchObject({ phase: "stale", second: 2, staleSince: race.first.startsAt + offset + 5000 });
  room.stop();
});

it.each([2, 3])("does not grant continuity to late arrivals approved in reverse for %i teams", async count => {
  const { room, at, sample, board, race } = await liveRelay(count);
  await at(5001);
  for (let i = 1; i < count; i++) sample(i, 3, 5000);
  sample(0, 2, 4001);
  sample(0, 3, 5000);
  await advance(0);
  expect(board()).toMatchObject({ phase: "stale", second: 3, staleSince: race.first.startsAt + offset + 4000 });
  room.stop();
});

it("delivers the next runner's game during continuous updates with 600 ms authorizations", async () => {
  const { room, records, direct, start, view } = await setup(false, true, undefined, relay());
  await direct(start);
  await advance(relayKeysClose - 300);
  const send = vi.mocked(room.lobby.players[2].socket!.send);
  send.mockClear();
  const authorize = records.authorize;
  records.authorize = async request => {
    const result = await authorize(request);
    await new Promise(resolve => setTimeout(resolve, 600));
    return result;
  };
  for (let i = 0; i < 19; i++) {
    room.changed();
    await advance(100);
    if (i < 8) expect(send).not.toHaveBeenCalled();
  }
  const frames = send.mock.calls.map(([raw]) => JSON.parse(String(raw)));
  expect(frames.length).toBeGreaterThan(1);
  for (const [i, frame] of frames.entries()) {
    expect(frame.type).toBe("state");
    expect(frame.view.game.words).toEqual(view(2).game!.words);
    expect(frame.view.race.watch).toBeUndefined();
    expect(frame.view.result).toBeUndefined();
    if (i) expect(frame.sequence).toBeGreaterThan(frames[i - 1].sequence);
  }
  room.stop();
});

it("projects the latest live comparison while a broadcast grant is pending", async () => {
  const { room, records, sample, at } = await liveRelay(2);
  await at(3000);
  const send = vi.mocked(room.lobby.holder.socket!.send);
  send.mockClear();
  const authorize = records.authorize;
  records.authorize = async request => {
    const result = await authorize(request);
    await new Promise(resolve => setTimeout(resolve, 600));
    return result;
  };
  room.changed();
  await at(3200);
  sample(0, 2, 3200);
  await at(3400);
  sample(0, 3, 3400);
  sample(1, 3, 3400);
  await at(3650);
  expect(send).toHaveBeenCalled();
  expect(JSON.parse(String(send.mock.calls[0][0])).view.race.watch.board.second).toBe(3);
  room.stop();
});

it("preserves split rows shown before the timer when a delayed approval restores comparison", async () => {
  const { room, race, at, sample, board } = await liveRelay(3);
  await at(3100);
  for (const index of [1, 2]) sample(index, 3);
  await at(3900);
  vi.setSystemTime(race.first.startsAt + 4100);
  const seconds = { white: 1, blue: 3, red: 3 };
  expect(board()).toMatchObject({ phase: "stale", multi: { seconds } });
  sample(0, 2, 3900);
  expect(board()).toMatchObject({ phase: "stale", multi: { seconds: { ...seconds, white: 2 } } });
  race.update(room.lobby.players[0], {
    type: "sample", roundId: race.first.id, second: 3, correctKeys: 4, missKeys: 0,
  }, Date.now());
  expect(board()).toMatchObject({
    phase: "live", second: 3,
    multi: { leaders: ["white"], ranks: { white: { rank: 1 }, blue: { rank: 2 }, red: { rank: 2 } } },
  });
  room.stop();
});

it.each([3999, 4000, 4001])("projects the comparison at send time before the timer runs at %i ms", async elapsed => {
  const { room, records, race, at, board, sample } = await liveRelay(3);
  await at(3900);
  expect(board()).toMatchObject({ phase: "live", second: 1 });
  const send = vi.mocked(room.lobby.holder.socket!.send);
  const playing = vi.mocked(room.lobby.players[0].socket!.send);
  send.mockClear();
  playing.mockClear();
  const authorize = records.authorize;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  records.authorize = async request => {
    const response = await authorize(request);
    await gate;
    return response;
  };
  room.changed();
  await advance(1);
  expect(send).not.toHaveBeenCalled();
  const start = race.first.startsAt + offset;
  vi.setSystemTime(race.first.startsAt + elapsed);
  release();
  await advance(0);
  expect(send).toHaveBeenCalledOnce();
  const { watch } = JSON.parse(String(send.mock.calls[0][0])).view.race;
  expect(JSON.parse(String(playing.mock.calls[0][0])).view.race.watch).toBeUndefined();
  expect(watch.results).toEqual([]);
  expect(watch.rows).toEqual([]);
  let progress = newRelayProgress(relaySchedule(start - RELAY_LEAD, 2)[0], 3);
  for (const second of [1, 2]) {
    for (const team of exchangeTeams(3).slice(second - 1)) {
      progress = relayProgress(progress, start + second * 1000, { team, second, correctKeys: second, missKeys: 0 });
    }
  }
  const { focus: _focus, ...shown } = watch.board;
  expect(shown).toEqual(relayBoard([{ progress }], start + elapsed).board);
  sample(0, 2, 3999);
  expect(board()).toMatchObject({ phase: elapsed <= 4000 ? "live" : "stale", second: 2 });
  room.stop();
});

it.each(["timeout", "seat", "socket", "stop", "newer frame"])(
  "discards a pending state grant after %s", async cause => {
    const { room, records, direct, start, connected } = await setup(false, true, undefined, relay());
    await direct(start);
    await advance(20);
    const player = room.lobby.players[0];
    const send = vi.mocked(player.socket!.send);
    send.mockClear();
    const authorize = records.authorize;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    records.authorize = async request => {
      const response = await authorize(request);
      await waiting;
      return response;
    };
    room.changed();
    await advance(1);
    records.authorize = authorize;
    if (cause === "timeout") await advance(3100);
    if (cause === "seat" || cause === "socket") records.authorize = async () => ({ status: "unknown" });
    if (cause === "seat") player.version++;
    if (cause === "socket") connected(player);
    if (cause === "stop") room.stop();
    if (cause === "newer frame") {
      room.changed();
      await advance(1);
      expect(send).toHaveBeenCalledOnce();
    }
    if (cause === "stop" || cause === "newer frame") send.mockClear();
    release();
    await advance(0);
    expect(send).not.toHaveBeenCalled();
    if (cause === "socket") expect(player.socket!.send).not.toHaveBeenCalled();
    if (cause === "timeout") {
      await advance(500);
      expect(send).toHaveBeenCalledOnce();
    }
    room.stop();
  },
);

it("requires a fresh broadcast grant to reveal the final result", async () => {
  const { room, records, direct, start, view } = await setup(false, true, undefined, relay());
  await direct(start);
  await advance(relayKeysClose + legDuration + LIVE_GRACE - 100);
  const send = vi.mocked(room.lobby.players[2].socket!.send);
  send.mockClear();
  const authorize = records.authorize;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  records.authorize = async request => {
    const response = await authorize(request);
    if (request.targets.length > 1) await waiting;
    return response;
  };
  room.changed();
  await advance(1);
  records.authorize = request => request.targets.length > 1 ?
    Promise.resolve({ status: "unknown" }) : authorize(request);
  await advance(1200);
  expect(view(2).result).toBeDefined();
  release();
  await advance(1);
  expect(send.mock.calls).toHaveLength(0);
  records.authorize = authorize;
  await advance(501);
  expect(JSON.parse(String(send.mock.calls.at(-1)?.[0])).view.result).toEqual(view(2).result);
  room.stop();
});

async function broadcastRelay(count: number, dual = false) {
  const fixture = await liveRelay(count, dual);
  const { room, race, at } = fixture;
  await at(3900);
  const clock = (ms: number) => vi.setSystemTime(race.first.startsAt + ms);
  const sends = [room.lobby.holder, ...room.lobby.players].map(actor => vi.mocked(actor.socket!.send));
  const grant = room.grant.bind(room);
  async function broadcast(ms: number, pending?: () => void) {
    clock(ms);
    for (const send of sends) send.mockClear();
    const check = vi.spyOn(room, "grant").mockImplementationOnce(async targets => {
      const approval = await grant(targets);
      pending?.();
      return approval;
    });
    room.changed();
    await advance(ms === 4000 ? 0 : 1);
    expect(check).toHaveBeenCalled();
    check.mockRestore();
    return sends.map(send => send.mock.calls.map(([data]) => JSON.parse(String(data)).view));
  }
  return { ...fixture, clock, sends, broadcast };
}

for (const count of [2, 3, 10]) {
  it.each([3990, 4000])(`does not publish a pending hold for ${count} teams with arrival at %i`, async arrival => {
    const { room, clock, sample, broadcast } = await broadcastRelay(count);
    const frames = await broadcast(4000, () => {
      clock(4030);
      sample(0, 2, arrival);
    });
    for (const [view] of frames.slice(1, count + 1)) expect(view.race.watch).toBeUndefined();
    for (const [view] of [frames[0], ...frames.slice(count + 1)]) {
      expect(view.race.watch.board).toMatchObject({ phase: "live", second: 2 });
    }
    room.stop();
  });

  it.each([4999, 5000, 5001])(`checks recovery when sending to ${count} teams at %i`, async ms => {
    const { room, clock, sample, broadcast } = await broadcastRelay(count);
    const held = await broadcast(4000);
    expect(held[0][0].race.watch.board.phase).toBe("stale");
    clock(4030);
    sample(0, 2, 3990);
    clock(4100);
    for (let i = 0; i < count; i++) sample(i, 3, 4100);
    const frames = await broadcast(4100, () => clock(ms));
    for (const [view] of [frames[0], ...frames.slice(count + 1)]) {
      expect(view.race.watch.board).toMatchObject({ phase: ms < 5000 ? "live" : "stale", second: 3 });
    }
    room.stop();
  });
}

it.each(["failed", "expired", "visibility", "runners only"])(
  "does not count an unseen timeout (%s)", async mode => {
    const { room, records, clock, sends, sample, broadcast } = await broadcastRelay(3, mode === "runners only");
    if (mode === "failed") sends[0].mockImplementationOnce(() => { throw new Error("closed"); });
    if (mode === "runners only") {
      for (const player of room.lobby.players.slice(3)) room.sockets.drop(player);
    }
    if (mode === "expired") {
      const authorize = records.authorize;
      vi.spyOn(records, "authorize").mockImplementationOnce(async request => {
        const result = await authorize(request);
        return result.status === "ok" ? { ...result, remainingMs: 10 } : result;
      });
    }
    const view = room.view.bind(room);
    const projection = vi.spyOn(room, "view").mockImplementation((actor, closesAt, delivery) => {
      const state = view(actor, closesAt, delivery);
      if (mode === "visibility" && !closesAt) state.phase = "saving";
      return state;
    });
    const frames = await broadcast(4000, () => {
      if (mode === "expired") clock(4010);
    });
    projection.mockRestore();
    if (mode === "failed") expect(frames[0]).toHaveLength(1);
    if (mode === "runners only") {
      expect(frames.flat()).toHaveLength(4);
      for (const state of frames.flat()) expect(state.race.watch).toBeUndefined();
    } else expect(frames.slice(mode === "failed" ? 1 : 0).flat()).toEqual([]);
    clock(4030);
    sample(0, 2, 3990);
    const board = mode === "runners only"
      ? room.view(room.lobby.players[3], 0).race!.watch!.board
      : (await broadcast(4040))[4][0].race.watch.board;
    expect(board).toMatchObject({ phase: "live", second: 2 });
    room.stop();
  },
);

it("keeps the sent hold across a failed recovery and releases it on the next fresh update", async () => {
  const { room, clock, sends, sample, broadcast } = await broadcastRelay(3);
  expect((await broadcast(4000))[0][0].race.watch.board.phase).toBe("stale");
  clock(4100);
  sample(0, 2, 3990);
  for (let i = 0; i < 3; i++) sample(i, 3, 4100);
  sends[0].mockImplementationOnce(() => { throw new Error("closed"); });
  const failed = await broadcast(4100);
  expect(failed[0][0].race.watch.board.phase).toBe("live");
  expect(failed.slice(1).flat()).toEqual([]);
  const retry = await broadcast(5000);
  expect(retry[4][0].race.watch.board).toMatchObject({ phase: "stale", second: 3 });
  clock(5100);
  for (let i = 0; i < 3; i++) sample(i, 4, 5100);
  const fresh = await broadcast(5100);
  expect(fresh[4][0].race.watch.board).toMatchObject({ phase: "live", second: 4 });
  room.stop();
});

it.each([2, 3].flatMap(count => [-700, 700].flatMap(delta =>
  [3000, 3001, 3999].map(elapsed => ({ count, delta, elapsed })),
)))(
  "publishes the hold on the D1 clock for $count teams with offset $delta and update at $elapsed ms",
  async ({ count, delta, elapsed }) => {
    const { room, race, at, board, sample, view } = await startRelay(count);
    race["epochOffset"] = delta;
    await at(3000);
    const start = race.first.startsAt + delta;
    expect(view().race!.firstStartsAt).toBe(start);
    const held = board();
    await at(elapsed);
    for (let i = 0; i < count; i++) sample(i, 1, elapsed);
    const updated = board();
    expect(held).toMatchObject({ leg: 1, phase: "stale", second: 0, staleSince: start + 3000 });
    const tied = elapsed === 3000;
    expect(updated).toMatchObject({ leg: 1, second: 1, phase: tied ? "live" : "stale" });
    expect(updated.staleSince).toBe(tied ? undefined : start + 3000);
    expect(board()).toEqual(updated);
    expect(view(0).race!.watch).toBeUndefined();
    if (count === 2) {
      expect(updated.leader).toBe(tied ? "draw" : undefined);
    } else {
      expect(updated.multi?.seconds).toEqual({ white: 1, blue: 1, red: 1 });
      expect(updated.multi?.ranks?.red?.rank).toBe(tied ? 1 : undefined);
      expect(updated.focus?.pairs.map(pair => pair.second)).toEqual(tied ? [1, 1] : []);
    }
    room.stop();
  },
);

it.each([2, 3, 10].flatMap(size => [-1, 0, 1, 2000, 5999, 6000, 6001].map(delta => ({ size, delta }))))(
  "caps legacy relay signup for $size runners at the inclusive cutoff ($delta ms)", async ({ size, delta }) => {
    const limit = 3_600_000 - 10_000 - (size - 1) * 63_000;
    const { room, db, owner, direct, start, view, records, result } =
      await setup(true, true, undefined, relay(2, size), 0, limit + 6000);
    database.exec("UPDATE tournament_rooms SET absent_at=NULL");
    const cutoff = time + offset + limit;
    const detail = await readOwned(db, owner, scope.tournamentId);
    if (!("tournament" in detail)) throw new Error(detail.code);
    expect.soft(detail.tournament.matches[0].startDeadline).toBe(cutoff);
    expect.soft(view(0).startBy).toBe(cutoff);
    expect.soft(view().startBy).toBe(cutoff);
    vi.setSystemTime(time + limit + delta);
    for (const actor of room.lobby.actors()) actor.seenUntil = Date.now() + 50_000;
    const reply = await direct(start);
    const row = database.prepare("SELECT started_at FROM tournament_rooms").get();
    if (delta <= 0) {
      expect(reply.status).toBe("ok");
      expect(row?.started_at).toBe(cutoff + delta);
      expect(view().phase).toBe("playing");
    } else {
      expect(row?.started_at ?? null).toBeNull();
      expect(reply.status).not.toBe("ok");
      await records.close({ ...scope, reason: "deadline" });
      expect(result()).toMatchObject({ outcome: "expired", reason: "signup" });
      const closed = await readOwned(db, owner, scope.tournamentId);
      if (!("tournament" in closed)) throw new Error(closed.code);
      expect(closed.tournament.matches[0].startDeadline).toBe(cutoff);
    }
    room.stop();
  },
);

it.each(["short", "fixed", "started", "total"])("preserves %s signup deadlines", async kind => {
  const match = kind === "total" ? matchExample : relay();
  const saved = kind === "short" ? 60_000 : 3_533_000;
  const { room, state, direct, start } = await setup(true, true, undefined, match, 0, saved);
  if (kind === "fixed") database.exec(`UPDATE tournament_matches SET settings_json=json_set(settings_json,'$.config.wordsPerLeg',10)`);
  if (kind === "started") expect((await direct(start)).status).toBe("ok");
  expect((await state()).startDeadline).toBe(time + offset + saved);
  room.stop();
});
