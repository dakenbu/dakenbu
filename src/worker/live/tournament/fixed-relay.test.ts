import { expect, it, vi } from "vitest";
import { fixedRelayLog, type FixedRelayInput } from "../../../shared/fixed-relay-live";
import { matchExample } from "../../../shared/tournament/examples";
import type { FixedStanding } from "../../../shared/tournament/fixed-relay";
import { wordKeystrokeRanges } from "../../../shared/word-typing";
import { readOwned } from "../../tournament/queries";
import { retireLiveLogin } from "../logins";
import { arrivalBounds } from "./fixed-arrival";
import { target } from "./lobby";
import { Room } from "./room";
import { advance, database, id, offset, setup, time } from "./testing";

const startTime = time + offset;
const config = { mode: "relay", teamSize: 2, signupMinutes: 60, wordsPerLeg: 1 } as const;
async function prepare(dual = true, wordsPerLeg = 1, required = true, openingDelay = 0, ownerLifetime = 7200000, teamCount = 2) {
  const f = await setup(dual, required, ownerLifetime, { ...matchExample, config: { ...config, wordsPerLeg, teamCount } }, openingDelay);
  const { room, view, direct, start } = f;
  const players = room.lobby.players;
  const fixed = (i = -1) => view(i).fixedRelay!;
  const send = (i: number, input: FixedRelayInput) => room.progress.fixed!.receive(players[i], input, Date.now());
  const submit = (i: number, submission = id()) => {
    const { id: race, me, config } = fixed(i);
    const logs = me!.turn!.words.map(word => fixedRelayLog(config.packId, {
      wordId: word.id, completed: true, correctKeys: wordKeystrokeRanges(word)[0].min,
    }));
    return { type: "fixed-submit" as const, id: race, leg: me!.leg, submission, logs };
  };
  const withdraw = (i: number) => send(i, { id: fixed(i).id, leg: players[i].leg!, type: "fixed-withdraw", reason: "unable" });
  const begin = async () => {
    expect(await direct(start)).toEqual({ status: "ok" });
    await advance(3);
  };
  const result = () => JSON.parse(String(f.result().result_json)) as FixedStanding | null;
  const detail = async () => {
    const response = await readOwned(f.db, f.owner, room.scope.tournamentId);
    if ("code" in response) return response.code;
    return response.tournament.matches[0].result;
  };
  return { ...f, players, fixed, send, submit, withdraw, begin, result, detail };
}

it("freezes one balanced draw, admits only the selected screen and publishes a millisecond tie once", async () => {
  const { room, fixed, send, submit, direct, start, view, players, begin, result, detail, control, records, owner } = await prepare(true, 20);
  const draw = room.lobby.fixedDraw!;
  expect(draw.legs.flat().length).toBe(40);
  expect(new Set(draw.legs.flat().map(w => w.id)).size).toBe(40);
  const publish = vi.spyOn(records, "publish");
  await begin();
  expect(await direct(start)).toEqual({ status: "ok" });
  expect(fixed(0).me!.turn!.words).toEqual(draw.legs[0]);
  expect(fixed(0).me!.turn).toEqual(fixed(1).me!.turn);
  expect(fixed().watch).toBeUndefined();
  expect(fixed(0).watch).toBeUndefined();
  expect(fixed(2).me!.turn).toBeUndefined();
  expect(fixed(2).watch?.rows[0].phase).toBe("countdown");
  expect(view().race ?? view().game).toBeUndefined();
  await advance(4000);
  const sample = { type: "fixed-progress", id: fixed().id, leg: 1, seq: 3, completed: 20 } as const;
  send(0, sample);
  await advance(1);
  send(0, { ...sample, seq: 2, completed: 0 });
  send(0, { ...sample, seq: 4, completed: 1 });
  await advance(3000);
  expect(fixed(2).watch?.rows[0]).toMatchObject({ completed: 19, stale: true });
  const input = submit(0);
  expect(JSON.stringify(input).length).toBeLessThanOrEqual(512);
  send(0, { ...input, logs: input.logs.slice(1), submission: id() });
  await advance(1);
  expect(fixed(2).watch?.rows[0].phase).toBe("awaiting");
  send(0, input);
  send(1, submit(1));
  await advance(3);
  const turn = fixed(2).me!.turn!;
  expect(turn.words).toEqual(draw.legs[1]);
  expect(fixed().watch?.rows[0].passages).toHaveLength(1);
  send(0, input);
  await advance(3000);
  expect(fixed(2).me!.turn!.startsAt).toBe(turn.startsAt);
  send(2, submit(2));
  send(3, submit(3));
  await advance(10);
  expect(result()).toMatchObject({ mode: "fixed-relay", outcome: "draw", winners: [],
    standings: [{ rank: 1 }, { rank: 1 }] });
  expect(result()!.players).toHaveLength(4);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(view().result).not.toHaveProperty("players");
  expect(await detail()).not.toHaveProperty("players");
  expect(view(0).result).toMatchObject({ players: [{ number: 1 }] });
  expect(view(2).result).toMatchObject({ players: [{ number: 3 }] });
  expect(players[0].socket!.send).toHaveBeenCalledWith(expect.stringContaining(input.submission));
  await direct({ ...control, action: "close", operationId: id(), phase: "published" });
  expect(await detail()).toEqual(result());
  database.exec("UPDATE tournament_organizers SET status='revoked'");
  expect(await detail()).toBe("approval-required");
  database.exec("UPDATE tournament_organizers SET status='approved'");
  owner.session = { key: id(), expires: startTime + 32 * 86400000 };
  vi.setSystemTime(time + 31 * 86400000 - 1);
  expect(await detail()).toEqual(result());
  vi.setSystemTime(time + 31 * 86400000);
  expect(await detail()).toBe("not-found");
});

it("preserves the first missed leg, even when a later team finishes and the publication reply disappears", async () => {
  const { room, begin, send, submit, records, view, players, result, fixed } = await prepare(false, 1, false);
  const publish = records.publish;
  records.publish = vi.fn(async request => {
    await publish(request);
    return { status: "unknown" as const };
  });
  await begin();
  room.sockets.drop(players[2]);
  await advance(4100);
  send(0, submit(0));
  send(1, submit(1));
  await advance(3100);
  expect(fixed().watch?.rows[0]).toMatchObject({ phase: "dnf", leg: 2, outcome: { reason: "absent" } });
  send(3, submit(3));
  await advance(10);
  expect(result()?.standings).toMatchObject([{ status: "dnf", leg: 2, reason: "absent" }, { rank: 1 }]);
  expect(view().result).toEqual(result());
  expect(view(2).result).not.toHaveProperty("players");
  expect(records.publish).toHaveBeenCalledTimes(1);
});

it("retains an in-room void verdict only, with each first unpassed leg", async () => {
  const { begin, fixed, view, withdraw, result, state } = await prepare();
  await begin();
  withdraw(0);
  withdraw(1);
  await advance(10);
  expect(view().result).toEqual({ outcome: "void" });
  expect(fixed().result?.standings.map(r => r.status === "dnf" && [r.leg, r.reason])).toEqual([[1, "unable"], [1, "unable"]]);
  expect(result()).toBeNull();
  expect((await state()).outcome).toBe("void");
  expect(database.prepare("SELECT reason FROM tournament_matches").get()?.reason).toBe("no-finisher");
});

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

it("fences an uncertain start before checking the entire first field, then grants four full seconds", async () => {
  const { direct, start, records, players, view, fixed, state, room } = await prepare(true, 1, true, 200);
  const write = records.start, fence = records.fence, authorize = records.authorize;
  const startGate = gate(), first = gate();
  records.start = async r => { await write(r); return { status: "unknown" }; };
  records.fence = async r => { await startGate.wait; return fence(r); };
  records.authorize = async r => {
    const answer = await authorize(r);
    if (r.targets.length === 2 && r.targets.every(t => t.role === "player")) await first.wait;
    return answer;
  };
  const starting = direct(start);
  await advance(100);
  expect((await state()).phase).toBe("playing");
  expect(view(0).fixedRelay).toBeUndefined();
  startGate.release();
  expect(await starting).toEqual({ status: "ok" });
  await advance(5000);
  expect(view(1).fixedRelay).toBeUndefined();
  room.sockets.drop(players[0]);
  first.release();
  await advance(2);
  expect(fixed(1).startsAt).toBe(startTime + 5100 + 4000);
  expect(fixed(0).watch!.rows[0].outcome).toEqual({ status: "dnf", leg: 1, reason: "absent" });
  expect(fixed(0).me!.turn).toBeUndefined();
});

it("does not start on an uncommitted operation and never re-draws when it loses to disconnection", async () => {
  const { direct, start, records, room, players, state } = await prepare();
  const write = records.start, before = gate();
  const draw = room.lobby.fixedDraw;
  records.start = async r => { await before.wait; return write(r); };
  const starting = direct(start);
  await advance(1);
  room.sockets.drop(players[1]);
  await advance(5);
  before.release();
  expect((await starting).status).toBe("denied");
  expect((await state()).phase).toBe("lobby");
  expect(room.progress.fixed).toBeUndefined();
  expect(room.lobby.fixedDraw).toBe(draw);
});

it("seals all absences at the same instant without issuing a cue", async () => {
  const { begin, room, players, records, view, result } = await prepare();
  const first = gate(), authorize = records.authorize;
  records.authorize = async r => {
    const response = await authorize(r);
    if (r.targets.length === 2) await first.wait;
    return response;
  };
  await begin();
  room.sockets.drop(players[1]);
  room.sockets.drop(players[0]);
  first.release();
  await advance(10);
  expect(view().phase).toBe("published");
  expect(view().fixedRelay).toBeUndefined();
  expect(view().fixedVoid?.standings).toMatchObject([{ leg: 1, reason: "absent" }, { leg: 1, reason: "absent" }]);
  expect(result()).toBeNull();
});

it("orders an unresolved submission ahead of a same-ms withdrawal and a later valid claim", async () => {
  const { begin, send, submit, withdraw, records, fixed } = await prepare();
  await begin();
  await advance(5000);
  const first = gate(), authorize = records.authorize;
  const at = startTime + 5003;
  // Delay all matching grants, including broadcasts and the later
  // claims, so none can independently establish the first receipt.
  records.authorize = async r => {
    const answer = await authorize(r);
    if (r.targets.some(t => t.id === "1")) await first.wait;
    return answer;
  };
  const input = submit(0);
  send(0, input);
  withdraw(0);
  send(0, input);
  send(0, submit(0));
  await advance(500);
  expect(fixed(2).watch?.rows[0]).toMatchObject({ phase: "confirming", passages: [] });
  first.release();
  await advance(5);
  expect(fixed(0).watch?.rows[0].passages).toEqual([at - startTime - 4000]);
  expect(fixed(2).me?.turn?.startsAt).toBeGreaterThanOrEqual(at + 3500);
  expect(fixed(2).watch).toBeUndefined();
});

it("keeps a refused number refused after the same player recovers on the same screen", async () => {
  const { room, begin, send, submit, players, records, connected, fixed, seats, logins } = await prepare();
  await begin();
  await advance(5000);
  const authorize = records.authorize;
  records.authorize = async r => {
    const answer = await authorize(r);
    return r.arrivalAt && answer.status === "ok" ? { ...answer, allowed: [] } : answer;
  };
  const input = submit(0);
  send(0, input);
  await advance(2);
  expect(players[0].socket).toBeUndefined();
  records.authorize = authorize;
  const login = { ...logins[0], session: { key: id(), expires: startTime + 7200000 } };
  const { screenProof, inputProof, returnProof } = seats[0];
  expect((await room.run({ command: { ...room.scope, action: "return", screenProof, inputProof, returnProof,
    operationId: id(), nextReturnProof: id() }, identity: login })).status).toBe("seated");
  connected(players[0]);
  send(0, input);
  await advance(1000);
  expect(fixed(0).me!.turn).toBeDefined();
  expect(players[0].socket!.send).toHaveBeenCalledWith(expect.stringContaining('"accepted":false'));
  const at = room.now();
  send(0, { ...input, submission: id() });
  await advance(5);
  expect(fixed(0).watch!.rows[0].passages).toEqual([at - startTime - 4000]);
});

it.each([0, 40])("hands off without waiting for a start read at D-3 (limit %i)", async limit => {
  const f = await prepare();
  const latency = f.room.sockets.latency(f.players[0].socket!);
  for (let i = 0; i < 3; i++) latency.echo(latency.probe(0), limit);
  await f.begin();
  const {id, startsAt, deadline} = f.fixed();
  const authorize = f.records.authorize, marker = gate();
  let first = true;
  f.records.authorize = async r => {
    if (first && r.arrivalAt !== undefined) {
      first = false;
      const result = await authorize(r);
      await marker.wait;
      return result;
    }
    return authorize(r);
  };
  vi.setSystemTime(deadline - offset - 3600);
  f.send(0, { id, leg:1, type:"fixed-start" });
  await advance(100);
  f.send(0, f.submit(0));
  await advance(600);
  marker.release();
  await advance(1);
  expect(f.fixed(2).me?.turn?.startsAt).toBeLessThan(deadline);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([deadline - startsAt - 3500 - limit]);
});

it("seals the preceding passage at D-3 even while next attendance is unavailable", async () => {
  const { begin, send, submit, records, fixed } = await prepare();
  await begin();
  const deadline = fixed().deadline;
  vi.setSystemTime(deadline - offset - 4000);
  const authorize = records.authorize, next = gate();
  records.authorize = async r => {
    if (r.targets.length === 1 && r.targets[0].id === "3") await next.wait;
    return authorize(r);
  };
  send(0, submit(0));
  await advance(999);
  expect(fixed(2).watch!.rows[0].phase).toBe("confirming");
  await advance(1);
  expect(fixed().watch!.rows[0]).toMatchObject({
    outcome: { leg: 2, reason: "timeout" }, passages: [deadline - fixed().startsAt - 4000],
  });
  next.release();
  await advance(1);
  expect(fixed(2).me?.turn).toBeUndefined();
});

it("waits past D for earlier arrivals, rejects D exactly and uses the anchor arrival for the official time", async () => {
  const { begin, send, submit, records, fixed, result, view } = await prepare(false);
  await begin();
  const { startsAt, deadline } = fixed();
  await advance(4010);
  send(0, submit(0));
  send(1, submit(1));
  await advance(3010);
  const authorize = records.authorize, anchor = gate();
  records.authorize = async r => {
    if (r.targets.some(t => t.id === "3")) await anchor.wait;
    return authorize(r);
  };
  const late = submit(3);
  vi.setSystemTime(deadline - offset - 1);
  send(2, submit(2));
  await advance(1);
  send(3, late);
  await advance(500);
  expect(view().result).toBeUndefined();
  anchor.release();
  await advance(10);
  expect(result()?.standings).toMatchObject([
    { rank: 1, timeMs: deadline - startsAt - 1 }, { leg: 2, reason: "timeout" },
  ]);
});

it.each([0, 1])("honors the inclusive last cue with opening skew and %i ms extra delay", async delay => {
  const { room, records, direct, start, view, finish, state } = await prepare(false, 20, true, 700);
  const last = room.lobby.fixedDraw!.lastCueAt - offset;
  for (const actor of room.lobby.actors()) actor.seenUntil = last + 10000;
  database.prepare("UPDATE tournament_rooms SET absent_at=?").run(last + offset + 10000);
  vi.setSystemTime(last);
  const write = records.start;
  records.start = async request => {
    const response = await write(request);
    vi.setSystemTime(last + delay);
    return response;
  };
  expect((await direct(start)).status).toBe("ok");
  await advance(4);
  expect((await state()).startedAt).toBe(last + offset);
  if (delay) {
    expect(finish).toHaveBeenCalledWith("lost");
    expect(view(0).fixedRelay).toBeUndefined();
  } else {
    expect(view(0).fixedRelay?.deadline).toBe(startTime + 3600000 - 700);
    expect((await state()).roomDeadline).toBe(startTime + 3720000);
  }
});

it("uses the delayed cue for the D1 deadline, resolving an extension with a lost reply", async () => {
  const { room, records, direct, start, fixed, state } = await prepare();
  const last = room.lobby.fixedDraw!.lastCueAt - offset;
  for (const actor of room.lobby.actors()) actor.seenUntil = last + 10000;
  database.prepare("UPDATE tournament_rooms SET absent_at=?").run(last + offset + 10000);
  vi.setSystemTime(last - 5000);
  const authorize = records.authorize, first = gate(), extend = records.fixedDeadline;
  records.authorize = async r => {
    if (r.targets.length === 2) await first.wait;
    return authorize(r);
  };
  records.fixedDeadline = async r => { await extend(r); return { status: "unknown" }; };
  expect(await direct(start)).toEqual({ status: "ok" });
  await advance(3000);
  expect((await state()).roomDeadline).toBe(startTime + 3600000);
  first.release();
  await advance(5);
  expect(fixed().deadline).toBe(startTime + 3598000);
  expect((await state()).roomDeadline).toBe(fixed().deadline + 120000);
});

it("does not grant a personal turn to a reload or leak the active player's watch on a takeover", async () => {
  const { room, begin, seats, players, owner, connected, send, submit, fixed } = await prepare();
  await begin();
  const takeover = { ...room.scope, action: "takeover" as const, operationId: id(), controlGeneration: 1, controlProof: id() };
  expect((await room.run({ command: takeover, identity: owner })).status).toBe("opened");
  connected(room.lobby.holder);
  expect(room.view(room.lobby.holder, startTime + 3600000).fixedRelay?.watch).toBeUndefined();
  expect(fixed(0).me!.turn).toBeDefined();
  const old = submit(0);
  room.sockets.drop(players[0]);
  expect((await room.run({ command: { ...room.scope, action: "return", screenProof: id(),
    returnProof: seats[0].returnProof, operationId: id(), nextReturnProof: id() }, identity: owner })).status).toBe("seated");
  connected(players[0]);
  expect(fixed(0).me).toMatchObject({ seat: "elsewhere", phase: "active" });
  expect(fixed(0).me?.turn ?? fixed(0).watch).toBeUndefined();
  await advance(5000);
  send(0, old);
  await advance(5);
  expect(fixed(2).watch?.rows[0].passages).toEqual([]);
});

it("lets the competing player finish after loss of approval, and recovers the receipt after a failed send", async () => {
  const { room, begin, players, fixed, send, submit, withdraw, connected, detail, result } = await prepare();
  await begin();
  database.exec("UPDATE tournament_organizers SET status='revoked'");
  room.changed();
  await advance(4100);
  expect(room.lobby.holder.socket).toBeUndefined();
  const input = submit(0);
  vi.mocked(players[0].socket!.send).mockImplementationOnce(() => { throw new Error("disconnected"); });
  send(0, input);
  withdraw(1);
  await advance(3005);
  expect(players[0].socket).toBeUndefined();
  connected(players[0]);
  send(0, input);
  send(2, submit(2));
  await advance(10);
  expect(players[0].socket!.send).toHaveBeenCalledWith(expect.stringContaining('"accepted":true'));
  expect(result()?.winners).toEqual(["blue"]);
  expect(fixed(0).result?.winners).toEqual(["blue"]);
  expect(await detail()).toBe("approval-required");
});

async function saving() {
  const f = await prepare();
  await f.begin();
  f.withdraw(1);
  await advance(4000);
  f.send(0, f.submit(0));
  await advance(3010);
  const anchor = f.submit(2);
  return { ...f, end: () => f.send(2, anchor) };
}

it("fences a failed save and requires approval to retry exactly the original candidate", async () => {
  const { records, direct, control, view, result, end, room, connected } = await saving();
  const publish = records.publish;
  records.publish = vi.fn(async () => ({ status: "unknown" as const }));
  end();
  await advance(15000);
  expect(view().phase).toBe("failed");
  expect(view().result).toBeUndefined();
  expect(result()).toBeNull();
  const candidate = vi.mocked(records.publish).mock.calls[0][0].result;
  const retry = { ...control, action: "retry" as const, choice: view().choice!, operationId: id(), confirmed: true as const };
  database.exec("UPDATE tournament_organizers SET status='revoked'");
  expect((await direct(retry)).status).toBe("denied");
  database.exec("UPDATE tournament_organizers SET status='approved'");
  expect((await direct(retry)).status).toBe("denied");
  expect(result()).toBeNull();
  records.publish = vi.fn(publish);
  const takeover = { tournamentId: control.tournamentId, matchId: control.matchId, generation: control.generation,
    action: "takeover" as const, operationId: id(), controlGeneration: 2, controlProof: id() };
  expect((await direct(takeover)).status).toBe("opened");
  connected(room.lobby.holder);
  expect((await direct({ ...retry, controlProof: takeover.controlProof, controlGeneration: 3 })).status).toBe("ok");
  await advance(10);
  expect(result()).toEqual(candidate);
  expect(records.publish).toHaveBeenCalledTimes(1);
});

it.each(["save", "close"])("preserves D1's verdict when %s wins the race with a lost room", async winner => {
  const { room, records, end, view, result, state } = await saving();
  const send = vi.mocked(room.lobby.holder.socket!.send);
  const publish = records.publish, hold = gate();
  records.publish = async r => {
    if (winner === "close") await hold.wait;
    const info = await publish(r);
    await hold.wait;
    return info;
  };
  end();
  await advance(10);
  expect(view().result).toBeUndefined();
  expect(view().fixedRelay?.result).toBeUndefined();
  expect(view().fixedRelay?.watch).toBeUndefined();
  expect((await records.close({ ...room.scope, reason: "lost" })).status).toBe("ok");
  hold.release();
  await advance(20);
  expect((await state()).outcome).toBe(winner === "save" ? "completed" : "cancelled");
  expect(result()?.winners ?? null).toEqual(winner === "save" ? ["blue"] : null);
  expect(room.stopped).toBe(true);
  expect(send).not.toHaveBeenCalledWith(expect.stringContaining('"phase":"published"'));
});

it("rechecks exact expiry at the common cue even after a positive first read", async () => {
  const { begin, records, fixed } = await prepare(true, 1, true, 0, 5000);
  const authorize = records.authorize, first = gate();
  records.authorize = async r => {
    const response = await authorize(r);
    if (r.targets.length === 2) await first.wait;
    return response;
  };
  await begin();
  await advance(4997);
  first.release();
  await advance(2);
  expect(fixed(1).startsAt).toBe(startTime + 9000);
  expect(fixed(2).watch?.rows[0].outcome).toEqual({ status: "dnf", reason: "absent", leg: 1 });
});

it("checks a submission against the original session at arrival even if the D1 query runs after expiry", async () => {
  const { begin, records, send, submit, fixed } = await prepare(true, 1, true, 0, 5000);
  await begin();
  await advance(4996);
  const authorize = records.authorize, first = gate();
  records.authorize = async r => {
    if (r.targets.some(t => t.id === "1")) await first.wait;
    return authorize(r);
  };
  send(0, submit(0));
  await advance(1000);
  first.release();
  await advance(5);
  expect(fixed(3).watch?.rows[0].passages).toEqual([999]);
  expect(fixed(2).me!.turn!.startsAt).toBeGreaterThanOrEqual(startTime + 8999);
});

it.each([
  ["submit", 5000], ["unable", 5000], ["withdrawn", 5000],
  ["submit", 7000], ["unable", 7000], ["withdrawn", 7000],
] as const)("checks %s with a %i ms login when D1 gains 1 ms during the arrival read", async (action, lifetime) => {
  const { begin, room, records, submit, send, fixed } = await prepare(true, 1, true, 0, lifetime);
  await begin();
  await advance(4996);
  const valid = lifetime === 7000;
  const authorize = records.authorize;
  const check = vi.spyOn(room, "checkArrival");
  records.authorize = async request => {
    if (request.arrivalAt === undefined) return authorize(request);
    expect(request.arrivalAt).toBe(startTime + 4999);
    vi.setSystemTime(time + 5000);
    database.prepare("SELECT advance_one_ms()").get();
    const answer = await authorize(request);
    expect(answer).toMatchObject({ now: startTime + 5001,
      ...(valid ? { allowed: [request.targets[0].id] } : { allowed: [], expiredAt: startTime + 5000 }) });
    return answer;
  };
  send(0, action === "submit" ? submit(0) : { type: "fixed-withdraw", id: fixed().id, leg: 1, reason: action });
  await advance(5);
  expect(room.d1LowerBound(time + 4999)).toBe(startTime + 5000);
  expect(room.d1UpperBound(time + 4999)).toBe(startTime + 4999);
  const row = fixed(3).watch!.rows[0];
  expect(row.passages).toEqual(valid && action === "submit" ? [999] : []);
  expect(row.phase === "dnf").toBe(valid && action !== "submit");
  expect(await check.mock.results[0].value).toBe(valid ? true : undefined);
  expect(room.pendingSubmissions.size).toBe(valid ? 0 : 1);
});

it("keeps the first missing leg when a disconnect settles a pending handoff", async () => {
  const { room, begin, records, players, send, submit, fixed, connected } = await prepare();
  await begin();
  await advance(4010);
  const authorize = records.authorize, next = gate();
  records.authorize = async r => {
    const response = await authorize(r);
    if (r.targets.length === 1 && r.targets[0].id === "3") await next.wait;
    return response;
  };
  send(0, submit(0));
  await advance(10);
  expect(fixed(2).watch?.rows[0].checking).toBe("next");
  room.sockets.drop(players[2]);
  connected(players[2]);
  next.release();
  await advance(5);
  expect(fixed(2).watch?.rows[0].outcome).toEqual({ status: "dnf", reason: "absent", leg: 2 });
});

it("ranks three teams by arrival, keeping joint winners despite reversed checks and rejecting altered candidates", async () => {
  const { begin, submit, send, result, records, view } = await prepare(false, 1, true, 0, 7200000, 3);
  await begin();
  await advance(4100);
  for (let i = 0; i < 3; i++) send(i, submit(i));
  await advance(3010);
  const first = gate(), authorize = records.authorize, publish = records.publish;
  records.authorize = async r => {
    const answer = await authorize(r);
    if (r.targets.some(t => t.id === "4")) await first.wait;
    return answer;
  };
  const refused: string[] = [];
  records.publish = async r => {
    const saved = r.result as FixedStanding;
    for (const altered of [
      { ...saved, config: { ...saved.config, wordsPerLeg: 2 } },
      { ...saved, config: { ...saved.config, packId: "preset-ja-academic" as const } },
      { ...saved, players: saved.players!.map(p => ({ ...p, arrivedAt: 1 })) },
      { ...saved, winners: [] },
      { ...saved, players: saved.players!.map(p => ({ ...p, affiliation: "private" })) },
    ]) refused.push((await publish({ ...r, result: altered })).status);
    return publish(r);
  };
  send(3, submit(3));
  send(4, submit(4));
  await advance(1);
  send(5, submit(5));
  await advance(100);
  expect(view().result).toBeUndefined();
  first.release();
  await advance(10);
  expect(refused).toEqual(Array(5).fill("denied"));
  expect(result()).toMatchObject({ winners: ["white", "blue"], standings: [{ rank: 1 }, { rank: 1 }, { rank: 3 }] });
  expect(result()!.players).toHaveLength(6);
});

it.each([4999, 5000])("uses the tightened arrival bound at %i ms for a 5000 ms login", async elapsed => {
  const { begin, room, records, submit, send, fixed } = await prepare(true, 1, true, 0, 5000);
  await begin();
  await advance(4996);
  // Deliver at expiry before the scheduled disconnect can run.
  vi.setSystemTime(time + elapsed);
  room["latestOffset"] = offset + 1;
  const authorize = vi.spyOn(records, "authorize");
  send(0, submit(0));
  await advance(5);
  const check = authorize.mock.calls.findIndex(([r]) => r.arrivalAt === startTime + elapsed + 1);
  expect(check).toBeGreaterThanOrEqual(0);
  expect(await authorize.mock.results[check].value).toMatchObject({
    now: startTime + elapsed, allowed: elapsed < 5000 ? [authorize.mock.calls[check][0].targets[0].id] : [],
  });
  expect(fixed(3).watch!.rows[0].passages).toEqual(elapsed < 5000 ? [elapsed - 4000] : []);
});

it.each(["recover", "repeat", "expire", "close"] as const)("rechecks a duplicate receipt after one unknown read (%s)", async mode => {
  const { begin, room, records, submit, send, fixed, players } = await prepare(true, 1, true, 0, mode === "expire" ? 4500 : 7200000);
  await begin();
  await advance(4100);
  const input = submit(0), at = room.now();
  const socket = vi.mocked(players[0].socket!.send);
  send(0, input);
  await advance(10);
  const replies = () => socket.mock.calls.filter(([data]) => String(data).includes('"type":"fixed-receipt"'));
  const original = replies();
  expect(original).toHaveLength(1);
  expect(original[0][0]).toContain('"accepted":true');
  const nextStart = fixed(2).me!.turn!.startsAt;
  socket.mockClear();
  const auth = vi.spyOn(records, "authorize").mockResolvedValueOnce({ status: "unknown" });
  send(0, input);
  if (mode !== "recover") send(0, input);
  await advance(10);
  expect(replies()).toEqual([]);
  if (mode === "repeat") {
    const timers = vi.getTimerCount();
    send(0, input);
    expect(vi.getTimerCount()).toBe(timers);
  }
  if (mode === "close") {
    room.stop();
    expect(vi.getTimerCount()).toBe(0);
  }
  await advance(2500);
  const recovered = mode === "recover" || mode === "repeat";
  expect(replies()).toEqual(recovered ? original : []);
  if (recovered) {
    const reads = auth.mock.calls.filter(([r]) => r.targets.length === 1 && r.targets[0].id === String(players[0].number));
    expect(reads).toHaveLength(2);
  }
  expect(auth.mock.calls.some(([r]) => r.arrivalAt !== undefined)).toBe(false);
  if (mode !== "close") {
    expect(fixed(3).watch!.rows[0].passages).toEqual([at - startTime - 4000]);
    expect(fixed(2).me!.turn!.startsAt).toBe(nextStart);
  }
});

it("recognizes only the called screen and input after intervening return rotations", async () => {
  const { room, begin, seats, players, owner, connected, send, submit, fixed, records } = await prepare();
  await begin();
  await advance(4100);
  const input = submit(0), at = room.now();
  send(0, input);
  await advance(10);
  const nextStart = fixed(2).me!.turn!.startsAt;
  const { screenProof, inputProof } = seats[0];
  let returnProof = seats[0].returnProof;
  vi.spyOn(records, "authorize").mockResolvedValueOnce({ status: "unknown" });
  send(0, input);
  await advance(10);
  const restore = async (screen: string, proof: string | undefined, original: boolean) => {
    room.sockets.drop(players[0]);
    const nextReturnProof = id();
    expect((await room.run({ command: { ...room.scope, action: "return", screenProof: screen, inputProof: proof,
      returnProof, operationId: id(), nextReturnProof }, identity: owner })).status).toBe("seated");
    returnProof = nextReturnProof;
    const ticket = { ...seats[0], action: "ticket" as const, screenProof: screen, inputProof: proof,
      returnProof, seatVersion: players[0].version };
    expect((await room.run({ command: ticket, identity: owner })).status).toBe("ticket");
    expect(players[0].confirmed).toBe(false);
    connected(players[0]);
    players[0].confirmed = false;
    send(0, { type: "fixed-receipt", id: input.id, leg: input.leg, submission: input.submission });
    await advance(1100);
    const replies = vi.mocked(players[0].socket!.send).mock.calls.filter(([data]) => String(data).includes('"type":"fixed-receipt"'));
    expect(replies).toHaveLength(original ? 1 : 0);
    if (original) expect(JSON.parse(String(replies[0][0])).receipt).toMatchObject({ id: input.submission, accepted: true, arrivedAt: at });
    expect(fixed(0).me).toMatchObject({ seat: original ? "here" : "elsewhere", phase: "done" });
    expect(fixed(0).me!.turn).toBeUndefined();
    expect(fixed(3).watch!.rows[0].passages).toEqual([at - startTime - 4000]);
    expect(fixed(2).me!.turn!.startsAt).toBe(nextStart);
  };
  await restore(id(), inputProof, false);
  await restore(screenProof, id(), false);
  await restore(screenProof, inputProof, true);
});

it.each([4999, 5000])("judges arrival at %i from one delayed read and a tighter independent clock sample", async elapsed => {
  const { begin, room, records, submit, send, fixed, players } = await prepare(true, 1, true, 0, 5000);
  await begin();
  await advance(4996);
  vi.setSystemTime(time + elapsed);
  room["latestOffset"] = offset + 1;
  const query = gate(), reply = gate(), authorize = records.authorize;
  let reads = 0;
  records.authorize = async r => {
    if (r.arrivalAt === undefined) return authorize(r);
    reads++;
    await query.wait;
    const answer = await authorize(r);
    await reply.wait;
    return answer;
  };
  const input = submit(0), socket = players[0].socket!;
  send(0, input);
  vi.setSystemTime(time + 5002);
  query.release();
  await advance(0);
  await room.grant([]);
  expect(room.d1UpperBound(time + elapsed)).toBe(startTime + elapsed);
  reply.release();
  await advance(5);
  expect(reads).toBe(1);
  expect(fixed(3).watch!.rows[0].passages).toEqual(elapsed < 5000 ? [elapsed - 4000] : []);
  expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining(input.submission));
});

it.each([[3400000, 0], [3400000, 700], [3300000, 700]])(
  "fixes the D1 close from the room deadline at cue +%i with %i ms opening delay", async (elapsed, delay) => {
    const { room, direct, start, fixed, state } = await prepare(false, 1, true, delay);
    const cue = time + elapsed;
    for (const actor of room.lobby.actors()) actor.seenUntil = cue + 10000;
    database.prepare("UPDATE tournament_rooms SET absent_at=?").run(cue + offset + 10000);
    vi.setSystemTime(cue);
    const upper = vi.spyOn(room, "d1UpperBound").mockImplementation(at => at + offset + 1);
    expect((await direct(start)).status).toBe("ok");
    await advance(4);
    upper.mockRestore();
    expect(fixed().deadline).toBe(startTime + elapsed + 127000 - delay);
    expect((await state()).roomDeadline).toBe(startTime + (elapsed === 3400000 ? 3647000 : 3600000));
  });

it("keeps a missing registration refused when restored between the arrival read and its reply", async () => {
  const { begin, room, records, submit, send, fixed, players, logins, seats, connected } = await prepare();
  await begin();
  await advance(5000);
  const input = submit(0), key = logins[0].session.key;
  const reply = gate(), authorize = records.authorize;
  let reads = 0;
  records.authorize = async r => {
    // Restoring the row must not independently prove the original
    // registration through a redraw while the missing reply is held.
    if (r.arrivalAt === undefined) return r.targets.some(t => t.session?.key === key)
      ? { status: "unknown" } : authorize(r);
    reads++;
    database.prepare("DELETE FROM tournament_connections WHERE login_key=?").run(key);
    const answer = await authorize(r);
    database.prepare("INSERT INTO tournament_connections(tournament_id,generation,login_key,expires_at) VALUES(?,?,?,?)")
      .run(room.scope.tournamentId, room.scope.generation, key, logins[0].session.expires);
    await reply.wait;
    return answer;
  };
  send(0, input);
  await advance(1);
  reply.release();
  await advance(5);
  expect(reads).toBe(1);
  expect(players[0].socket).toBeUndefined();
  const login = { ...logins[0], session: { key: id(), expires: startTime + 7200000 } };
  const { screenProof, inputProof, returnProof } = seats[0];
  expect((await room.run({ command: { ...room.scope, action: "return", screenProof, inputProof, returnProof,
    operationId: id(), nextReturnProof: id() }, identity: login })).status).toBe("seated");
  connected(players[0]);
  send(0, input);
  await advance(5);
  expect(reads).toBe(1);
  expect(players[0].socket!.send).toHaveBeenCalledWith(expect.stringContaining('"accepted":false'));
  expect(fixed(3).watch!.rows[0].passages).toEqual([]);
});

it.each([1, -1])("keeps the common four-second countdown when D1 shifts by %i ms after start", async delta => {
  const { records, begin, room, fixed, state } = await prepare();
  const authorize = records.authorize;
  let observed: number | undefined;
  records.authorize = async request => {
    if (observed !== undefined || request.targets.length !== 2) return authorize(request);
    database.function("test_now", () => Date.now() + offset + delta);
    const answer = await authorize(request);
    if (answer.status === "ok") observed = answer.now;
    return answer;
  };
  await begin();
  expect(observed).toBe((await state()).startedAt! + delta);
  expect(room.stopped).toBe(false);
  expect(fixed(0).startsAt).toBe(startTime + 4000);
  expect(fixed(1).startsAt).toBe(fixed(0).startsAt);
  expect(fixed(2).watch!.rows.map(row => row.phase)).toEqual(["countdown", "countdown"]);
});

it.each([1, 2, 3])("uses the handoff read after a backward D1 shift and %i ms transit", async delay => {
  const { records, begin, send, submit, fixed, logins } = await prepare();
  await begin();
  await advance(4097);
  const session = logins[2].session;
  session.expires = Date.now() + offset + 1;
  database.prepare("UPDATE room_live_logins SET expires_at=? WHERE login_key=?").run(session.expires, session.key);
  database.prepare("UPDATE tournament_connections SET expires_at=? WHERE login_key=?").run(session.expires, session.key);
  const authorize = records.authorize;
  const observed: number[] = [];
  records.authorize = async request => {
    if (observed.length || request.targets.length !== 1 || request.targets[0].id !== "3") return authorize(request);
    database.function("test_now", () => Date.now() + offset - 1);
    const answer = await authorize(request);
    if (answer.status === "ok" && answer.allowed.includes("3")) observed.push(answer.now - session.expires);
    vi.setSystemTime(time + 4100 + delay);
    return answer;
  };
  send(0, submit(0));
  await advance(0);
  expect(observed).toEqual([-2]);
  const row = () => fixed(3).watch!.rows[0];
  if (delay === 1) {
    expect(row().phase).toBe("countdown");
    expect(fixed(2).me!.turn!.startsAt).toBe(startTime + 4101 + 3000);
  } else {
    expect(row().phase).toBe("confirming");
    await advance(500);
    expect(row().outcome).toEqual({ status: "dnf", leg: 2, reason: "absent" });
  }
  expect(row().passages).toEqual([100]);
});

it.each([-1, 0, 1])("judges first attendance at expiry offset %i ms on the shifted D1 clock", async delta => {
  const { begin, records, fixed, room } = await prepare(true, 1, true, 0, 5000);
  const authorize = records.authorize;
  records.authorize = request => {
    if (request.targets.length === 2) database.function("test_now", () => Date.now() + offset + 5000 + delta);
    return authorize(request);
  };
  await begin();
  expect(room.stopped).toBe(false);
  expect(fixed(1).startsAt).toBe(startTime + 4000);
  const row = fixed(2).watch!.rows[0];
  if (delta < 0) expect(row.phase).toBe("countdown");
  else expect(row.outcome).toEqual({ status: "dnf", leg: 1, reason: "absent" });
});

it.each(["retry", "late", "closed", "absent"] as const)(
  "uses shifted D1 time while waiting for the last cue (%s)", async mode => {
    const { room, records, direct, start, state, players, view, finish } = await prepare(false);
    const last = room.lobby.fixedDraw!.lastCueAt - offset;
    for (const actor of room.lobby.actors()) actor.seenUntil = last + 10000;
    database.prepare("UPDATE tournament_rooms SET absent_at=?").run(last + offset + 10000);
    vi.setSystemTime(last - 501);
    const authorize = records.authorize, first = gate();
    let reads = 0;
    records.authorize = async request => {
      if (request.targets.length === 2 && ++reads === 1) {
        if (mode === "retry") return { status: "unknown" };
        await first.wait;
      }
      return authorize(request);
    };
    expect(await direct(start)).toEqual({ status: "ok" });
    await advance(1);
    expect(reads).toBe(1);
    database.function("test_now", () => Date.now() + offset + 1);
    room.observeSnapshot(await state(), Date.now());
    if (mode === "closed") room.stop();
    if (mode === "absent") {
      room.sockets.drop(players[0]);
      room.sockets.drop(players[1]);
    }
    await advance(499);
    if (mode === "retry") {
      expect(reads).toBe(2);
      expect(view(0).fixedRelay?.startsAt).toBe(last + offset - 1 + 4000);
      expect((await state()).roomDeadline).toBe(startTime + 3720000);
    } else if (mode === "absent") {
      expect(view().fixedVoid?.standings).toMatchObject([{ leg: 1, reason: "absent" }, { leg: 1, reason: "absent" }]);
    } else {
      expect(view(0).fixedRelay).toBeUndefined();
      if (mode === "late") {
        expect(room.stopped).toBe(false);
        await advance(1);
        expect(finish).toHaveBeenCalledWith("lost");
      }
    }
    first.release();
    await advance(5);
    if (mode !== "retry") expect(view(0).fixedRelay).toBeUndefined();
  });

type Fixture = Awaited<ReturnType<typeof prepare>>;

function shiftD1(ms: number) {
  database.function("test_now", () => Date.now() + offset + ms);
}

async function lateOpening({ room, state }: Fixture, delay: number) {
  database.prepare("UPDATE tournament_rooms SET absent_at=?").run(startTime + delay + 120000);
  vi.setSystemTime(time + delay);
  for (const actor of room.lobby.actors()) actor.seenUntil = Date.now() + 30000;
  room.update(await state(), Date.now());
}

it("converts the closing deadline with the D1 correction immediately after the start write", async () => {
  const f = await prepare();
  await lateOpening(f, 3400000);
  const authorize = f.records.authorize;
  f.records.authorize = request => {
    if (request.targets.length === 2) shiftD1(-1);
    return authorize(request);
  };
  await f.begin();
  await advance(100);
  expect(f.room.stopped).toBe(false);
  expect(f.fixed(0).deadline).toBe(startTime + 3527000);
  expect((await f.state()).roomDeadline).toBe(startTime + 3646999);
});

it.each([-1, 0, 1])("checks the last cue against an overlapping observation at L plus %i ms", async delta => {
  const f = await prepare();
  const delay = f.room.lobby.fixedDraw!.lastCueAt - startTime - 1;
  await lateOpening(f, delay);
  const authorize = f.records.authorize;
  let observed: number | undefined;
  f.records.authorize = async request => {
    const answer = await authorize(request);
    if (request.targets.length === 2 && observed === undefined) {
      vi.setSystemTime(time + delay + 1);
      shiftD1(delta);
      const info = await f.state();
      observed = info.now;
      f.room.observeSnapshot(info, Date.now());
    }
    return answer;
  };
  await f.begin();
  await advance(600);
  expect(observed).toBe(startTime + delay + 1 + delta);
  expect(f.room.stopped).toBe(delta > 0);
  if (delta > 0) expect(f.fixed(0)).toBeUndefined();
  else expect(f.fixed(0).startsAt).toBe(startTime + delay + 4001);
});

it.each([
  ["player", "submit"], ["player", "unable"], ["player", "withdrawn"], ["arrival", "submit"],
] as const)("keeps a delayed E-1 allowance after observing E in the same local millisecond (%s, %s)", async (source, action) => {
  const f = await prepare(true, 1, true, 0, 5000);
  await f.begin();
  await advance(4996);
  if (source === "player") {
    const who = target(f.players[0]);
    const grant = await f.room.grant([who]);
    expect(grant?.allowed(who)).toBe(true);
    expect(grant?.checkedAt).toBe(startTime + 4999);
  }
  const authorize = f.records.authorize;
  let observed = false;
  f.records.authorize = async request => {
    const answer = await authorize(request);
    if (request.arrivalAt !== undefined && !observed) {
      expect(answer).toMatchObject({ status: "ok", now: startTime + 4999, allowed: ["1"] });
      shiftD1(1);
      const info = await f.state();
      expect(info.now).toBe(startTime + 5000);
      f.room.observeSnapshot(info, Date.now());
      observed = true;
    }
    return answer;
  };
  const send = vi.mocked(f.players[0].socket!.send);
  send.mockClear();
  f.send(0, action === "submit" ? f.submit(0) : { type: "fixed-withdraw", reason: action, id: f.fixed(0).id, leg: 1 });
  await advance(15);
  expect(observed).toBe(true);
  expect(f.players[0].socket).toBeUndefined();
  expect(send.mock.calls.some(([data]) => String(data).includes('"type":"fixed-receipt"'))).toBe(false);
  const row = f.fixed(3).watch!.rows[0];
  if (action === "submit") expect(row.passages).toEqual([999]);
  else expect(row.outcome).toEqual({ status: "dnf", leg: 1, reason: action });
});

it.each(["before-arrival", "before-read", "non-expiry"] as const)(
  "separates known revocation from a late same-tick read (%s)", async mode => {
    const { room, players, begin } = await prepare(true, 1, true, 0, 5000);
    await begin();
    await advance(4996);
    const who = target(players[0]);
    const { key, expires } = who.session!;
    if (mode === "before-arrival") room.revoke(key, expires);
    const pin = room.pinArrival(who, Date.now());
    room.pendingSubmissions.add({ seatNumber: players[0].number, login: players[0].login, pin });
    if (mode === "before-read") room.revoke(key, expires);
    const check = room.checkArrival(who, pin);
    if (mode === "non-expiry") room.revoke(key, expires - 1);
    // Only the last case dispatched a matching read before revocation.
    expect(await check).toBe(mode === "before-read" ? undefined : mode === "non-expiry");
  });

it("keeps simultaneous player proof at E-1 after a shift even when the submission read sees E", async () => {
  const f = await prepare(true, 1, true, 0, 5000);
  await f.begin();
  await advance(4995);
  shiftD1(1);
  const who = target(f.players[0]);
  const grant = await f.room.grant([who]);
  expect(grant?.checkedAt).toBe(startTime + 4999);
  expect(grant?.allowed(who)).toBe(true);
  const authorize = f.records.authorize;
  let reads = 0;
  f.records.authorize = request => {
    if (request.arrivalAt && !reads++) vi.setSystemTime(time + 4999);
    return authorize(request);
  };
  f.send(0, f.submit(0));
  await advance(20);
  expect(reads).toBe(1);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([998]);
});

it.each([
  ["handoff", -1], ["handoff", 0], ["handoff", 1],
  ["broadcast", -1], ["broadcast", 0], ["broadcast", 1],
] as const)("checks expiry during %s with an overlapping observation at E plus %i ms", async (mode, delta) => {
  const f = await prepare();
  await f.begin();
  await advance(4097);
  const session = f.logins[2].session;
  session.expires = startTime + 4102;
  database.prepare("UPDATE room_live_logins SET expires_at=? WHERE login_key=?").run(session.expires, session.key);
  database.prepare("UPDATE tournament_connections SET expires_at=? WHERE login_key=?").run(session.expires, session.key);
  const send = vi.mocked(f.players[2].socket!.send);
  send.mockClear();
  const authorize = f.records.authorize;
  let observed: number | undefined;
  f.records.authorize = async request => {
    const answer = await authorize(request);
    const selected = mode === "handoff" ? request.targets.length === 1 && request.targets[0].id === "3" : request.targets.length > 2;
    if (selected && observed === undefined && answer.status === "ok" && answer.allowed.includes("3")) {
      vi.setSystemTime(time + 4101);
      shiftD1(1 + delta);
      const info = await f.state();
      observed = info.now;
      f.room.observeSnapshot(info, Date.now());
    }
    return answer;
  };
  if (mode === "handoff") f.send(0, f.submit(0));
  else f.room.changed();
  await advance(mode === "handoff" ? 600 : 50);
  expect(observed).toBe(session.expires + delta);
  if (mode === "handoff") {
    const row = f.fixed(3).watch!.rows[0];
    expect(row.passages).toEqual([100]);
    if (delta < 0) expect(row.phase).toBe("countdown");
    else expect(row.outcome).toEqual({ status: "dnf", reason: "absent", leg: 2 });
  } else {
    expect(send.mock.calls.some(([raw]) => JSON.parse(String(raw)).view?.fixedRelay?.watch)).toBe(delta < 0);
  }
});

it.each([true, false])("orders overlapping replies before an ordered same-ms correction (older first %s)", async olderFirst => {
  const { room, records } = await prepare();
  const first = gate(), second = gate(), authorize = records.authorize;
  let calls = 0;
  records.authorize = async request => {
    const block = calls++ === 0 ? first : second;
    const answer = await authorize(request);
    await block.wait;
    return answer;
  };
  const older = room.grant([]);
  shiftD1(1);
  const newer = room.grant([]);
  if (olderFirst) {
    first.release();
    await older;
    second.release();
    await newer;
  } else {
    second.release();
    await newer;
    first.release();
    await older;
  }
  const at = Date.now(), now = at + offset;
  expect(room.attendanceBounds(at)).toEqual({ lower: now + 1, upper: now + 1 });
  shiftD1(-1);
  await room.grant([]);
  expect(room.attendanceBounds(at)).toEqual({ lower: now - 1, upper: now - 1 });
  shiftD1(0);
  await room.grant([]);
  expect(room.attendanceBounds(at)).toEqual({ lower: now, upper: now });
});

it.each(["player", "other", "earlier"] as const)("pins only simultaneous player evidence across another clock jump (%s)", async source => {
  const f = await prepare(true, 1, true, 0, 5000);
  await f.begin();
  await advance(4994);
  shiftD1(1);
  if (source === "earlier") await f.room.grant([target(f.players[0])]);
  vi.setSystemTime(time + 4998);
  if (source !== "earlier") await f.room.grant([target(f.players[source === "player" ? 0 : 1])]);
  const authorize = f.records.authorize;
  let checkedAt: number | undefined;
  f.records.authorize = async request => {
    if (request.arrivalAt === undefined) return authorize(request);
    shiftD1(2);
    const answer = await authorize(request);
    if (answer.status === "ok") checkedAt = answer.now;
    return answer;
  };
  f.send(0, f.submit(0));
  await advance(20);
  expect(checkedAt).toBe(startTime + 5000);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual(source === "player" ? [998] : []);
});

it("projects socket lifetime at the start write from the corrected clock", async () => {
  const { begin, room, records } = await prepare();
  await advance(5);
  shiftD1(-1);
  const start = vi.spyOn(records, "start");
  const firstExpiry = Math.min(...room.lobby.actors().map(actor => actor.seenUntil));
  await begin();
  expect(start.mock.calls[0][0].connectedUntil).toBe(firstExpiry + offset - 1);
});

it("expires a pending first check at corrected L+1 before its original wake", async () => {
  const f = await prepare();
  const last = f.room.lobby.fixedDraw!.lastCueAt;
  await lateOpening(f, last - startTime - 10);
  const first = gate(), authorize = f.records.authorize;
  f.records.authorize = async request => {
    const answer = await authorize(request);
    if (request.targets.length === 2) await first.wait;
    return answer;
  };
  await f.begin();
  shiftD1(1);
  f.room.observeSnapshot(await f.state(), Date.now());
  await advance(6);
  expect((await f.state()).now).toBe(last);
  expect(f.room.stopped).toBe(false);
  await advance(1);
  expect(f.finish).toHaveBeenCalledWith("lost");
  first.release();
  await advance(1);
  expect(f.fixed(0)).toBeUndefined();
});

it("keeps the E-1 SQL allowance received after timeout but before the expiry retry", async () => {
  const f = await prepare(true, 1, true, 0, 5000);
  await f.begin();
  await advance(4996);
  const authorize = f.records.authorize, sql = gate();
  const answers: Awaited<ReturnType<typeof authorize>>[] = [];
  f.records.authorize = async request => {
    const answer = await authorize(request);
    if (request.arrivalAt === undefined) return answer;
    answers.push(answer);
    if (answers.length === 1) {
      sql.release();
      await new Promise(resolve => setTimeout(resolve, 3100));
    }
    return answer;
  };
  f.send(0, f.submit(0));
  await sql.wait;
  shiftD1(1);
  f.room.observeSnapshot(await f.state(), Date.now());
  await advance(3510);
  // A grant before the retry cancels the redundant read.
  expect(answers).toMatchObject([{ now: startTime + 4999, allowed: ["1"] }]);
  expect(f.players[0].socket).toBeUndefined();
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([999]);
});

it("keeps the submission proven by a later withdrawal before logout without delivering a receipt", async () => {
  const f = await prepare();
  await f.begin();
  await advance(4100);
  const authorize = f.records.authorize, first = gate();
  let reads = 0, withdrawal;
  f.records.authorize = async request => {
    if (request.arrivalAt === undefined) return authorize(request);
    if (++reads === 1) {
      await first.wait;
      return authorize(request);
    }
    withdrawal = await authorize(request);
    return withdrawal;
  };
  f.send(0, f.submit(0));
  f.withdraw(0);
  await advance(0);
  expect(withdrawal).toMatchObject({ allowed: ["1"] });
  const send = vi.mocked(f.players[0].socket!.send);
  await retireLiveLogin(f.db, f.logins[0].session);
  send.mockClear();
  first.release();
  await advance(10);
  expect(send.mock.calls).toEqual([[JSON.stringify({ type: "signed-out" })]]);
  expect(f.players[0].socket).toBeUndefined();
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([103]);
});

// Cover both response orders, equal vs distinct receipt ticks and SQL at E vs E+1.
// The two actions share the queue but lead to different race decisions.
it.each([
  { action: "submit", arrival: 4999, shift: 0, delayed: false },
  { action: "submit", arrival: 4999, shift: 1, delayed: true },
  { action: "submit", arrival: 4998, shift: 0, delayed: true },
  { action: "withdrawn", arrival: 4998, shift: 1, delayed: false },
] as const)(
  "keeps the first $action at $arrival ms across overlapping checks (shift $shift, delayed $delayed)",
  async ({ action, shift, delayed, arrival }) => {
    const f = await prepare(true, 1, true, 0, 5000);
    await f.begin();
    await advance(arrival - 3);
    const query = gate(), reply = gate(), authorize = f.records.authorize;
    let reads = 0;
    f.records.authorize = async request => {
      if (request.arrivalAt === undefined) return authorize(request);
      const first = ++reads === 1;
      if (first) await query.wait;
      const answer = await authorize(request);
      expect(answer).toMatchObject(first
        ? { now: startTime + 5000 + shift, expiredAt: startTime + 5000 }
        : { now: startTime + 4999, allowed: ["1"] });
      if (!first && delayed) await reply.wait;
      return answer;
    };
    const submit = f.submit(0);
    const withdraw = { type: "fixed-withdraw", reason: "withdrawn", id: submit.id, leg: 1 } as const;
    f.send(0, action === "submit" ? submit : withdraw);
    vi.setSystemTime(time + 4999);
    f.send(0, action === "submit" ? withdraw : submit);
    await advance(0);
    expect(reads).toBe(2);
    vi.setSystemTime(time + 5000);
    shiftD1(shift);
    query.release();
    await advance(0);
    reply.release();
    await advance(10);
    const row = f.fixed(3).watch!.rows[0];
    if (action === "submit") expect(row.passages).toEqual([arrival - 4000]);
    else expect(row.outcome).toEqual({ status: "dnf", leg: 1, reason: action });
  });

it("starts the handoff without waiting for a later withdrawal check", async () => {
  const f = await prepare();
  await f.begin();
  await advance(4100);
  const later = gate(), authorize = f.records.authorize;
  let reads = 0;
  f.records.authorize = async request => {
    if (request.arrivalAt !== undefined && ++reads === 2) await later.wait;
    return authorize(request);
  };
  f.send(0, f.submit(0));
  f.withdraw(0);
  await advance(5);
  expect(reads).toBe(2);
  const turn = f.fixed(2).me!.turn!;
  expect(turn.startsAt).toBe(startTime + 7103);
  later.release();
  await advance(5);
  expect(f.fixed(2).me!.turn).toEqual(turn);
});

it.each(["login", "screen", "cancel", "different tick"] as const)(
  "shares a later allowance only within the original registration and screen (%s)", async mode => {
    const f = await prepare(true, 1, true, 0, 5000);
    await f.begin();
    await advance(4995);
    const first = gate(), authorize = f.records.authorize;
    let reads = 0;
    f.records.authorize = async request => {
      if (request.arrivalAt !== undefined && ++reads === 1) await first.wait;
      return authorize(request);
    };
    const input = f.submit(0);
    f.send(0, input);
    if (mode === "login") {
      f.room.sockets.drop(f.players[0]);
      const identity = { ...f.logins[0], session: { key: id(), expires: startTime + 5000 } };
      const { screenProof, inputProof, returnProof } = f.seats[0];
      expect((await f.room.run({ command: { ...f.room.scope, action: "return", screenProof, inputProof,
        returnProof, operationId: id(), nextReturnProof: id() }, identity })).status).toBe("seated");
      f.connected(f.players[0]);
      const replacement = target(f.players[0]);
      expect(replacement.session?.key).toBe(identity.session.key);
      expect((await f.room.grant([replacement]))?.allowed(replacement)).toBe(true);
    }
    if (mode === "screen") f.players[0].screenProof = id();
    if (mode === "different tick") vi.setSystemTime(time + 4999);
    f.send(0, { type: "fixed-withdraw", reason: "unable", id: input.id, leg: 1 });
    await advance(0);
    expect(reads).toBe(mode === "screen" ? 1 : 2);
    if (mode === "cancel") {
      database.prepare("DELETE FROM tournament_connections WHERE login_key=?").run(f.logins[0].session.key);
    }
    vi.setSystemTime(time + 5000);
    shiftD1(1);
    first.release();
    await advance(10);
    if (mode === "login") {
      // The shifted clock cannot prove the old registration. The new
      // login cannot settle it either, so the withdrawal must wait.
      expect(f.room.pendingSubmissions.size).toBe(2);
      expect(f.fixed(3).watch!.rows[0].outcome).toBeUndefined();
      f.room.revoke(f.logins[0].session.key);
      await advance(510);
    }
    const row = f.fixed(3).watch!.rows[0];
    expect(row.passages).toEqual(mode === "different tick" || mode === "cancel" ? [998] : []);
    if (mode === "login") {
      // The expiry proof straddled E. The later logout cannot resolve it
      // and the new login's withdrawal must not jump the queue.
      expect(f.room.pendingSubmissions.size).toBe(2);
      expect(row.outcome).toBeUndefined();
    }
  });

it.each([5000, 5001])("rejects both simultaneous arrivals at %i for a 5000 ms login", async elapsed => {
  const f = await prepare(true, 1, true, 0, 5000);
  await f.begin();
  await advance(4996);
  const submit = f.submit(0);
  vi.setSystemTime(time + elapsed);
  f.send(0, submit);
  f.withdraw(0);
  await advance(10);
  expect(f.room.pendingSubmissions.size).toBe(0);
  expect(f.players[0].socket).toBeUndefined();
  const row = f.fixed(3).watch!.rows[0];
  expect(row.passages).toEqual([]);
  expect(row.outcome).toBeUndefined();
});

it.each(["retry", "logout", "rollback", "late-proof"] as const)("uses only timely grant evidence across %s", async mode => {
  const rollback = mode === "rollback" || mode === "late-proof";
  const f = await prepare(true, 1, true, 0, rollback ? 5000 : 7200000);
  await f.begin();
  await advance(4995);
  const hold = gate(), authorize = f.records.authorize, session = f.logins[0].session;
  const who = target(f.players[0]);
  let reads = 0;
  f.records.authorize = async request => {
    // Hold redraws and the withdrawal until the retry has checked the login.
    if (request.arrivalAt !== undefined) reads++;
    if (request.arrivalAt === undefined || (mode === "retry" && reads === 2)) {
      if (rollback && !request.targets.includes(who) && request.targets.some(t => t.id === who.id)) {
        return { status: "unknown" };
      }
      await hold.wait;
      return authorize(request);
    }
    if (reads === 1 && mode !== "logout") return { status: "unknown" };
    if (rollback) shiftD1(-504); // Retry at E-6.
    const answer = await authorize(request);
    expect(answer).toMatchObject({ allowed: ["1"] });
    if (mode === "logout") await hold.wait;
    return answer;
  };
  const submit = f.submit(0);
  if (mode === "retry") submit.logs[0][1] = false;
  if (rollback) shiftD1(2);
  f.send(0, submit);
  const prior = mode === "late-proof" ? f.room.grant([who]) : undefined;
  await advance(rollback ? 1 : 0);
  if (rollback) {
    f.room.observeSnapshot(await f.state(), Date.now());
    expect(f.room.revocation(session.key)?.checkedAt).toBe(session.expires + 1);
    await advance(499);
    // A retry issued after seeing expiry proves neither admission nor logout.
    expect(f.room.pendingSubmissions.size).toBe(1);
    expect(f.fixed(3).watch!.rows[0].passages).toEqual([]);
  } else {
    if (mode === "retry") {
      await advance(10);
      f.withdraw(0);
      await advance(490);
    }
    await retireLiveLogin(f.db, session);
    if (mode === "logout") f.room.revoke(session.key);
  }
  expect(reads).toBe(mode === "retry" ? 3 : mode === "logout" ? 1 : 2);
  hold.release();
  await advance(10);
  if (prior) expect((await prior)?.allowed(who)).toBe(false);
  expect(f.room.pendingSubmissions.size).toBe(mode === "rollback" ? 1 : 0);
  const row = f.fixed(3).watch!.rows[0];
  expect(row.passages).toEqual(mode === "logout" || mode === "late-proof" ? [998] : []);
  expect(row.outcome).toEqual(mode === "retry" ? { status: "dnf", leg: 1, reason: "unable" } : undefined);
});

// A read dispatched before receipt is excluded even in the same tick.
it.each([
  { source: "earlier", arrival: 4999 },
  { source: "simultaneous", arrival: 4999 },
  { source: "other", arrival: 4999 },
  { source: "after", arrival: 4998 },
  { source: "in flight", arrival: 4999 },
  { source: "late", arrival: 4999 },
] as const)(
  "uses only timely grant evidence for the original arrival ($source, $arrival ms)", async ({ source, arrival }) => {
    const f = await prepare(true, 1, true, 0, 5000);
    await f.begin();
    await advance(4994);
    const query = gate(), reply = gate(), authorize = f.records.authorize;
    const who = target(f.players[source === "other" ? 1 : 0]);
    let expiry;
    f.records.authorize = async request => {
      if (request.arrivalAt !== undefined) {
        await query.wait;
        expiry = await authorize(request);
        return expiry;
      }
      const answer = await authorize(request);
      if (request.targets.includes(who)) await reply.wait;
      return answer;
    };
    if (source !== "in flight" && source !== "late") reply.release();
    if (source === "earlier") await f.room.grant([who]);
    vi.setSystemTime(time + arrival);
    if (source === "simultaneous") await f.room.grant([who]);
    const before = source === "in flight" ? f.room.grant([who]) : undefined;
    f.send(0, f.submit(0));
    vi.setSystemTime(time + 4999);
    const grant = before ?? (source !== "earlier" && source !== "simultaneous" ? f.room.grant([who]) : undefined);
    if (source === "in flight") reply.release();
    if (grant && source !== "late") {
      const proof = await grant;
      expect(proof?.allowed(who)).toBe(true);
      expect(proof?.checkedAt).toBe(startTime + (before ? arrival : 4999));
    }
    // Keep the automatic redraw queued until expiry so it cannot
    // independently prove the same login before the controlled grant.
    vi.setSystemTime(time + 5000);
    shiftD1(1);
    query.release();
    await advance(10);
    expect(expiry).toMatchObject({ now: startTime + 5001, expiredAt: startTime + 5000 });
    const known = source === "after" || source === "simultaneous";
    expect(f.room.pendingSubmissions.size).toBe(known ? 0 : 1);
    reply.release();
    await grant;
    await advance(510);
    const accepted = known || source === "late";
    expect(f.room.pendingSubmissions.size).toBe(accepted ? 0 : 1);
    expect(f.fixed(3).watch!.rows[0].passages).toEqual(accepted ? [arrival - 4000] : []);
    expect(f.players[0].socket).toBeUndefined();
  });

it.each(["seat", "user", "expires", "deleted", "revoked"] as const)(
  "uses a matching grant across later revocation but never a different registration (%s)", async mode => {
    const f = await prepare(true, 1, true, 0, 5000);
    await f.begin();
    await advance(4996);
    const query = gate(), authorize = f.records.authorize;
    f.records.authorize = async request => {
      if (request.arrivalAt !== undefined) await query.wait;
      return authorize(request);
    };
    f.send(0, f.submit(0));
    const { userId, session } = f.logins[0];
    const who = target(f.players[0]);
    if (mode === "seat") who.id = String(f.players[1].number);
    if (mode === "user") who.userId = f.logins[1].userId;
    if (mode === "expires") who.session = { ...session, expires: session.expires + 1 };
    // Isolate each identity field while keeping a real positive SQL response.
    const update = database.prepare("UPDATE room_live_logins SET user_id=?, expires_at=? WHERE login_key=?");
    update.run(who.userId!, who.session!.expires, session.key);
    expect((await f.room.grant([who]))?.allowed(who)).toBe(true);
    update.run(userId, session.expires, session.key);
    if (mode === "deleted") database.prepare("DELETE FROM tournament_connections WHERE login_key=?").run(session.key);
    if (mode === "revoked") f.room.revoke(session.key, startTime + 4999);
    vi.setSystemTime(time + 5000);
    shiftD1(1);
    query.release();
    await advance(10);
    const accepted = mode === "revoked" || mode === "deleted";
    await advance(510);
    expect(f.room.pendingSubmissions.size).toBe(accepted ? 0 : 1);
    expect(f.fixed(3).watch!.rows[0].passages).toEqual(accepted ? [999] : []);
  });

// Vary reply timing and retry on the positive path. Each independent
// refusal has one row, including both timed and untimed local revocations.
it.each([
  { action: "submit", source: "same", retry: false, early: false, shift: 1 },
  { action: "withdrawn", source: "same", retry: false, early: false, shift: 2 },
  { action: "submit", source: "same", retry: true, early: false, shift: 1 },
  { action: "submit", source: "same", retry: true, early: true, shift: 1 },
  { action: "submit", source: "other", retry: false, early: false, shift: 1 },
  { action: "withdrawn", source: "cancel", retry: false, early: false, shift: 1 },
  { action: "submit", source: "logout", retry: true, early: false, shift: 1 },
  { action: "submit", source: "deleted", retry: true, early: false, shift: 1 },
] as const)(
  "retains only matching expiry evidence for $action ($source, retry $retry, early $early, shift $shift)",
  async ({ retry, action, source, early, shift }) => {
    const f = await prepare(true, 1, true, 0, 5000);
    await f.begin();
    await advance(4994);
    const query = gate(), sql = gate(), reply = gate(), authorize = f.records.authorize;
    const who = target(f.players[source === "other" ? 1 : 0]);
    let reads = 0, expiry;
    f.records.authorize = async request => {
      if (request.arrivalAt !== undefined) {
        reads++;
        if (retry && reads === 1) return { status: "unknown" };
        await query.wait;
        expiry = await authorize(request);
        return expiry;
      }
      const answer = await authorize(request);
      if (request.targets.includes(who)) {
        sql.release();
        await reply.wait;
      }
      return answer;
    };
    vi.setSystemTime(time + 4998);
    f.send(0, action === "submit" ? f.submit(0) :
      { type: "fixed-withdraw", reason: action, id: f.fixed(0).id, leg: 1 });
    vi.setSystemTime(time + 4999);
    const grant = f.room.grant([who]);
    await sql.wait;
    if (early) {
      reply.release();
      expect((await grant)?.allowed(who)).toBe(true);
    }
    const key = f.logins[0].session.key;
    if (source === "cancel") f.room.revoke(key, startTime + 4999);
    if (source === "logout") f.room.revoke(key);
    if (source === "deleted") database.prepare("DELETE FROM tournament_connections WHERE login_key=?").run(key);
    shiftD1(shift);
    const info = await f.state();
    expect(info.now).toBe(startTime + 4999 + shift);
    f.room.observeSnapshot(info, Date.now());
    reply.release();
    const proof = await grant;
    expect(proof?.checkedAt).toBe(startTime + 4999);
    if (source !== "other") expect(proof?.allowed(who)).toBe(false);
    query.release();
    await advance(retry ? 510 : 10);
    expect(reads).toBe(1);
    // A matching grant cancels the scheduled retry, even if the
    // registration is later removed. Already issued reads still finish.
    if (retry) expect(expiry).toBeUndefined();
    else expect(expiry).toMatchObject({ status: "ok", allowed: [], expiredAt: startTime + 5000 });
    // Even without the other seat's grant, the player's own expiry read
    // puts both possible arrival times (4998 and 4999) before expiry.
    expect(f.room.pendingSubmissions.size).toBe(0);
    expect(f.players[0].socket).toBeUndefined();
    const row = f.fixed(3).watch!.rows[0];
    expect(row.passages).toEqual(action === "submit" ? [998] : []);
    expect(row.outcome).toEqual(action === "withdrawn"
      ? { status: "dnf", leg: 1, reason: action } : undefined);
  });

it.each([[0, 0], [0, -1], [1, 0], [1, -1]])(
  "pins expiry at arrival with %i ms startup latency and %i ms subsequent correction", async (delay, shift) => {
    const prototype = Room.prototype as unknown as { observeTime(now: number, sent: number, after: number): unknown };
    const observe = prototype.observeTime;
    const spy = vi.spyOn(prototype, "observeTime").mockImplementation(function (this: Room, ...args) {
      vi.setSystemTime(Date.now() + delay);
      return Reflect.apply(observe, this, args);
    });
    const f = await prepare(true, 1, true, 0, 5000);
    await f.begin();
    spy.mockRestore();
    const query = gate(), authorize = f.records.authorize;
    let expiry;
    f.records.authorize = async request => {
      if (request.arrivalAt === undefined) return authorize(request);
      await query.wait;
      expiry = await authorize(request);
      return expiry;
    };
    vi.setSystemTime(time + 5000);
    expect(f.room.attendanceBounds(Date.now())).toEqual({ lower: startTime + 5000, upper: startTime + 5000 });
    f.send(0, f.submit(0));
    shiftD1(shift);
    f.room.observeSnapshot(await f.state(), Date.now());
    vi.setSystemTime(time + 5002);
    query.release();
    await advance(10);
    expect(expiry).toMatchObject({ now: startTime + 5002 + shift, expiredAt: startTime + 5000 });
    expect(f.room.pendingSubmissions.size).toBe(0);
    expect(f.fixed(3).watch!.rows[0].passages).toEqual([]);
  });

it("invalidates readiness and the old seat after a roster change without redrawing", async () => {
  const f = await prepare();
  const draw = f.room.lobby.fixedDraw;
  expect(f.view().canStart).toBe(true);
  expect(await f.direct({ ...f.control, action: "remove", revision: f.start.revision,
    seatNumber: f.seats[2].seatNumber })).toEqual({ status: "ok" });
  expect(f.room.lobby.actors().every(a => !a.confirmed)).toBe(true);
  expect((await f.room.run({ identity: f.logins[2], command: { ...f.seats[2], action: "confirm",
    revision: f.room.lobby.revision, inputProof: f.seats[2].inputProof! } })).status).toBe("denied");
  expect((await f.direct(f.start)).status).toBe("denied");
  expect(f.room.lobby.fixedDraw).toBe(draw);
});

it("matches all completed proofs in the receipt millisecond against the final upper bound", async () => {
  const f = await prepare();
  await f.begin();
  await advance(4098);
  const who = target(f.players[0]), sql = gate(), reply = gate();
  const authorize = f.records.authorize;
  f.room["relayClock"]!.lower = f.room["earliestOffset"] = offset - 1;
  f.room["relayClock"]!.upper = f.room["latestOffset"] = offset + 1;
  f.records.authorize = async r => {
    if (r.arrivalAt !== undefined) await retireLiveLogin(f.db, f.logins[0].session);
    if (!r.targets.includes(who)) return authorize(r);
    if (r.targets.length === 2) await sql.wait;
    const answer = await authorize(r);
    if (r.targets.length === 1) await reply.wait;
    return answer;
  };
  const first = f.room.grant([who, target(f.players[1])]);
  vi.setSystemTime(time + 4102);
  const second = f.room.grant([who]);
  vi.setSystemTime(time + 4103);
  sql.release();
  expect((await first)?.allowed(who)).toBe(true);
  expect(f.room.attendanceBounds(Date.now()).upper).toBe(startTime + 4104);
  reply.release();
  expect((await second)?.allowed(who)).toBe(true);
  expect(f.room.attendanceBounds(Date.now()).upper).toBe(startTime + 4103);
  const input = f.submit(0), socket = f.players[0].socket!;
  f.send(0, input);
  await advance(10);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([103]);
  expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining(input.submission));
});

async function replaceClockAfterProof(correction = 0) {
  const f = await prepare(false);
  await f.begin();
  await advance(4096);
  const who = target(f.players[0]), other = target(f.players[1]);
  shiftD1(1);
  await f.room.grant([other]);
  // The player's read spans one millisecond. Its D1 time will match
  // the corrected upper bound, but not the current one.
  const authorize = f.records.authorize, sql = gate(), reply = gate();
  f.records.authorize = async r => {
    const result = await authorize(r);
    sql.release();
    await reply.wait;
    return result;
  };
  const grant = f.room.grant([who]);
  await sql.wait;
  vi.setSystemTime(time + 4100);
  reply.release();
  const proof = await grant;
  expect(proof?.allowed(who)).toBe(true);
  expect(proof?.checkedAt).toBe(startTime + 4100);
  expect(f.room.attendanceBounds(Date.now()).upper).toBe(startTime + 4101);
  f.records.authorize = authorize;
  shiftD1(correction);
  await f.room.grant([other]);
  expect(f.room.attendanceBounds(Date.now()).upper).toBe(startTime + 4100 + correction);
  return { f, who };
}

it.each(["submit", "withdrawn", "unable", "start"] as const)(
  "keeps proof for %s across a clock replacement in the receipt millisecond", async action => {
    const { f } = await replaceClockAfterProof();
    const authorize = f.records.authorize, retired = gate();
    f.records.authorize = async r => {
      if (r.arrivalAt !== undefined) {
        await retireLiveLogin(f.db, f.logins[0].session);
        retired.release();
      }
      await retired.wait;
      return authorize(r);
    };
    const socket = f.players[0].socket!, turn = { id: f.fixed().id, leg: 1 };
    f.send(0, action === "submit" ? f.submit(0) : action === "start"
      ? { ...turn, type: "fixed-start" } : { ...turn, type: "fixed-withdraw", reason: action });
    await advance(10);
    expect(f.players[0].socket).toBeUndefined();
    expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining("fixed-receipt"));
    const row = f.fixed(3).watch!.rows[0];
    if (action === "start") {
      const [marker] = f.room.pendingSubmissions;
      expect(f.room.arrivalVerdict(marker.pin!)).toBe(true);
    } else if (action === "submit") expect(row.passages).toEqual([100]);
    else expect(row.outcome).toEqual({ status: "dnf", leg: 1, reason: action });
  });

it.each(["different upper bound", "next millisecond", "revoked"] as const)(
  "does not use a completed proof after a clock replacement with %s", async mode => {
    const { f, who } = await replaceClockAfterProof(mode === "different upper bound" ? -1 : 0);
    if (mode === "next millisecond") vi.setSystemTime(time + 4101);
    if (mode === "revoked") f.room.revoke(who.session!.key);
    const pin = f.room.pinArrival(who, Date.now());
    expect(f.room.arrivalVerdict(pin)).toBe(mode === "revoked" ? false : undefined);
  });

it("uses the delivery clock before the matching expiry reply without granting delivery", async () => {
  const f = await prepare(true, 1, true, 0, 5000);
  await f.begin();
  await advance(4995);
  const who = target(f.players[0]), query = gate(), reply = gate(), delivery = gate(), returned = gate();
  const authorize = f.records.authorize;
  f.room["relayClock"]!.lower = f.room["earliestOffset"] = offset - 2;
  f.room["relayClock"]!.upper = f.room["latestOffset"] = offset + 3;
  f.records.authorize = async r => {
    if (r.arrivalAt !== undefined) {
      await query.wait;
      const answer = await authorize(r);
      expect(answer).toMatchObject({ now: startTime + 5002, expiredAt: startTime + 5000 });
      await reply.wait;
      return answer;
    }
    if (!r.targets.includes(who)) return {status:"unknown"};
    await delivery.wait;
    const answer = await authorize(r);
    expect(answer).toMatchObject({ now: startTime + 5001, allowed: [] });
    await returned.wait;
    return answer;
  };
  const input = f.submit(0), socket = f.players[0].socket!;
  f.send(0, input);
  const pin = [...f.room.pendingSubmissions][0].pin!;
  expect([pin.lower, pin.upper]).toEqual([startTime + 4996, startTime + 5001]);
  vi.setSystemTime(time + 5000);
  const grant = f.room.grant([who]);
  vi.setSystemTime(time + 5001);
  delivery.release();
  await advance(0);
  vi.setSystemTime(time + 5002);
  returned.release();
  expect((await grant)?.allowed(who)).toBe(false);
  expect(f.room.arrivalVerdict(pin)).toBeUndefined();
  query.release();
  await advance(0);
  vi.setSystemTime(time + 5004);
  // The next runner still needs an ordinary attendance check.
  f.records.authorize = authorize;
  reply.release();
  await advance(5);
  expect(f.room.arrivalVerdict(pin)).toBe(true);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([998]);
  expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining(input.submission));
});

it.each(["same", "previous", "in-flight"] as const)(
  "uses only completed upper-bound evidence when the arrival read sees retirement (%s)", async mode => {
    const f = await prepare();
    await f.begin();
    await advance(4100);
    const who = target(f.players[0]), hold = gate(), sql = gate();
    const authorize = f.records.authorize;
    f.records.authorize = async request => {
      if (request.arrivalAt !== undefined) {
        await retireLiveLogin(f.db, f.logins[0].session);
        hold.release();
      }
      const answer = await authorize(request);
      if (request.targets.includes(who) && mode === "in-flight") {
        sql.release();
        await hold.wait;
      }
      return answer;
    };
    const proof = f.room.grant([who]);
    if (mode === "in-flight") await sql.wait;
    else expect((await proof)?.allowed(who)).toBe(true);
    if (mode === "previous") vi.setSystemTime(Date.now() + 1);
    const input = f.submit(0), socket = f.players[0].socket!;
    f.send(0, input);
    await advance(10);
    await proof;
    expect(f.fixed(3).watch!.rows[0].passages).toEqual(mode === "same" ? [103] : []);
    expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining(input.submission));
  });

it.each(["withdraw", "grant"] as const)(
  "keeps an in-flight positive SQL observation when logout overtakes its reply via %s", async mode => {
    const f = await prepare();
    await f.begin();
    await advance(4100);
    const hold = gate(), sql = gate(), authorize = f.records.authorize;
    let first = true;
    f.records.authorize = async request => {
      const answer = await authorize(request);
      if (first && request.arrivalAt !== undefined) {
        first = false;
        expect(answer).toMatchObject({ allowed: ["1"] });
        sql.release();
        await hold.wait;
      }
      return answer;
    };
    const socket = f.players[0].socket!, input = f.submit(0);
    f.send(0, input);
    await sql.wait;
    await retireLiveLogin(f.db, f.logins[0].session);
    if (mode === "withdraw") f.withdraw(0);
    else await f.room.grant([target(f.players[0])]);
    await advance(1);
    expect(f.players[0].socket).toBeUndefined();
    hold.release();
    await advance(10);
    expect(f.fixed(3).watch!.rows[0].passages).toEqual([103]);
    expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining(input.submission));
  });

async function missingSubmission() {
  const f = await prepare(false);
  await f.begin();
  await advance(4100);
  const input = f.submit(0), socket = f.players[0].socket!;
  const query = { type: "fixed-receipt", id: input.id, leg: 1, submission: input.submission } as const;
  f.send(0, query);
  await advance(0);
  expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ ...query, type: "fixed-missing" }));
  f.send(0, { ...query, query: 3 });
  await advance(0);
  expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ ...query, type: "fixed-missing", query: 3 }));
  // The missing reply must not prove a later arrival in the same millisecond.
  await advance(1);
  const sent = vi.mocked(socket.send).mockClear();
  const publish = vi.spyOn(f.records, "publish");
  const who = target(f.players[0]), at = f.room.now();
  const authorize = f.records.authorize;
  const auth = vi.spyOn(f.records, "authorize");
  const resend = () => f.send(0, input);
  const lookup = () => f.send(0, query);
  const team = () => f.room.progress.fixed!["match"]!.race.teams[f.players[0].team];
  const receipt = { id: input.submission, leg: input.leg, arrivedAt: at };
  const checkArrival = (count: number) => {
    const reads = auth.mock.calls.filter(([r]) => r.arrivalAt !== undefined);
    expect(reads).toHaveLength(count);
    for (const [r] of reads) expect(r).toMatchObject({ targets: [who], arrivalAt: at });
  };
  const checkDelivery = (from = 0) => expect(auth.mock.calls.slice(from)
    .filter(([r]) => r.arrivalAt === undefined).map(([r]) => r.targets)).toContainEqual([who]);
  const acceptedReplies = (count: number) => {
    const replies = sent.mock.calls.map(([data]) => JSON.parse(String(data)))
      .filter(message => message.type === "fixed-receipt");
    expect(replies).toHaveLength(count);
    expect(replies[0]).toMatchObject({ id: input.id, receipt: { ...receipt, accepted: true } });
    expect(replies).toEqual(Array(count).fill(replies[0]));
  };
  const noProtectedData = () => {
    for (const [data] of sent.mock.calls) expect(data).toBe(JSON.stringify({ type: "signed-out" }));
  };
  const noPassage = (pending: boolean) => {
    expect(f.room.pendingSubmissions.size).toBe(pending ? 1 : 0);
    if (pending) expect([...f.room.pendingSubmissions]).toMatchObject([{
      seatNumber: f.players[0].number, login: f.logins[0], input,
    }]);
    expect(team().receipts).toEqual(pending ? [] : [{ ...receipt, accepted: false }]);
    expect(team().pending).toBeUndefined();
    expect(f.fixed(3).watch!.rows[0].passages).toEqual([]);
    expect(f.fixed(2).me!.turn).toBeUndefined();
    expect(publish).not.toHaveBeenCalled();
    expect(f.result()).toBeNull();
    noProtectedData();
  };
  const passed = () => {
    expect(f.room.pendingSubmissions.size).toBe(0);
    expect(team().receipts).toMatchObject([{ ...receipt, accepted: true }]);
    expect(f.fixed(3).watch!.rows[0].passages).toEqual([104]);
    return f.fixed(2).me!.turn!.startsAt;
  };
  return { f, who, sent, authorize, auth, resend, lookup, checkArrival, checkDelivery,
    acceptedReplies, noProtectedData, noPassage, passed };
}

it("distinguishes missing, pending and accepted on the original number and bounds automatic reads", async () => {
  const { sent, authorize, auth, resend, lookup, checkArrival, checkDelivery, noPassage, passed } = await missingSubmission();
  // No positive broadcast may independently resolve this pending input.
  auth.mockResolvedValue({ status: "unknown" });
  resend();
  await advance(2500);
  checkArrival(2);
  noPassage(true);
  auth.mockImplementation(authorize);
  // A lookup on the original screen is itself sufficient evidence.
  const before = auth.mock.calls.length;
  lookup();
  await advance(5);
  checkDelivery(before);
  expect(sent).toHaveBeenCalledWith(expect.stringContaining('"accepted":true'));
  passed();
  checkArrival(2);
});

it.each(["valid", "unknown", "denied"] as const)(
  "keeps one authorized passage after missing with %s delivery rights", async mode => {
    const { f, who, authorize, auth, resend, lookup, checkArrival, checkDelivery,
      acceptedReplies, noProtectedData, passed } = await missingSubmission();
    auth.mockImplementation(async r => {
      if (r.arrivalAt !== undefined || !r.targets.some(t => t.id === who.id) || mode === "valid") return authorize(r);
      if (mode === "unknown") return { status: "unknown" };
      const answer = await authorize(r);
      return answer.status === "ok" ? { ...answer, allowed: answer.allowed.filter(id => id !== who.id) } : answer;
    });
    const delivery = mode === "unknown" ? vi.spyOn(f.room, "authorize") : undefined;
    const resentAt = Date.now();
    resend();
    await advance(5);
    checkArrival(1);
    checkDelivery();
    const next = passed();
    if (mode === "denied") expect(f.players[0].socket).toBeUndefined();
    else {
      for (const repeat of [resend, lookup]) {
        const before = auth.mock.calls.length;
        repeat();
        await advance(5);
        if (mode === "valid") checkDelivery(before);
      }
      checkArrival(1);
      expect(passed()).toBe(next);
    }
    if (mode === "valid") acceptedReplies(3);
    else noProtectedData();
    if (delivery) {
      const pending = { status: "pending", retryMs: 1000 };
      const checkPending = (count: number) => {
        expect(delivery).toHaveBeenCalledTimes(count);
        expect(delivery).toHaveBeenNthCalledWith(count, who, expect.any(Function));
        expect(delivery).toHaveNthResolvedWith(count, pending);
        noProtectedData();
        checkArrival(1);
        expect(passed()).toBe(next);
      };
      await advance(resentAt + pending.retryMs - Date.now() - 1);
      checkPending(1);
      await advance(1);
      checkPending(2);
    }
  });

it.each([false, true])("refuses a resend after missing on arrival denial (initially unknown %s)", async pending => {
  const { authorize, auth, resend, lookup, checkArrival, checkDelivery, noPassage } = await missingSubmission();
  let unknown = pending;
  auth.mockImplementation(async r => {
    if (unknown || r.arrivalAt === undefined) return { status: "unknown" };
    const answer = await authorize(r);
    return answer.status === "ok" ? { ...answer, allowed: [] } : answer;
  });
  resend();
  if (pending) {
    await advance(5);
    resend();
    lookup();
    await advance(5);
    checkArrival(1);
    checkDelivery();
    noPassage(true);
    unknown = false;
  }
  await advance(510);
  checkArrival(pending ? 2 : 1);
  noPassage(false);
});

it("keeps an unresolved first team past D while the other finishes, and cancels at closure", async () => {
  const f = await prepare(false);
  await f.begin();
  await advance(4100);
  const authorize = f.records.authorize;
  f.records.authorize = async r => r.targets.some(t => t.id === "1") ? { status: "unknown" } : authorize(r);
  f.send(0, f.submit(0));
  f.send(1, f.submit(1));
  await advance(3100);
  f.send(3, f.submit(3));
  await advance(10);
  vi.setSystemTime(f.fixed().deadline - offset);
  await advance(1001);
  expect(f.fixed().watch?.rows.map(row => row.phase)).toEqual(["confirming", "finished"]);
  expect(f.view().result).toBeUndefined();
  vi.setSystemTime(time + 3600000);
  await f.room.check();
  await advance(1100);
  expect(f.room.stopped).toBe(true);
  expect(f.result()).toBeNull();
  expect((await f.state()).outcome).toBe("cancelled");
});

it.each([2, 3] as const)("freezes the median at the cue with %i samples and saves corrected cumulative times", async samples => {
  const f = await prepare(false);
  const latency = f.room.sockets.latency(f.players[1].socket!);
  for (const ms of [90, 70, 80].slice(0, samples)) latency.echo(latency.probe(Date.now() - ms), Date.now());
  await f.begin();
  for (let i = 0; i < 5; i++) latency.echo(latency.probe(Date.now()), Date.now());
  await advance(4100);
  f.send(1, { type: "fixed-start", id: f.fixed().id, leg: 1 });
  await advance(100);
  f.send(0, f.submit(0));
  await advance(40);
  f.send(1, f.submit(1));
  await advance(3100);
  f.send(2, f.submit(2));
  await advance(40);
  f.send(3, f.submit(3));
  await advance(20);
  const result = f.result()!;
  expect(result.players![1]).toMatchObject({ correctionMs: samples === 3 ? 80 : 0,
    elapsedMs: samples === 3 ? 163 : 243 });
  expect(result.players![0]).toMatchObject({ correctionMs: 0, elapsedMs: 203 });
  expect(result.players![3]).toMatchObject({ cumulativeMs: samples === 3 ? 3303 : 3383 });
  expect(result.winners).toEqual([samples === 3 ? "white" : "blue"]);
  expect(JSON.stringify(result)).not.toContain("arrivedAt");
});

it("closes the marker window on progress arrival before permission replies", async () => {
  const f = await prepare();
  const latency = f.room.sockets.latency(f.players[0].socket!);
  for (let i = 0; i < 3; i++) latency.echo(latency.probe(Date.now() - 150), Date.now());
  await f.begin();
  await advance(4200);
  const id = f.fixed().id;
  f.send(0, { id, leg: 1, type: "fixed-progress", seq: 1, completed: 0 });
  f.send(0, { id, leg: 1, type: "fixed-start" });
  f.send(0, f.submit(0));
  await advance(5);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([203]);
});

it("holds publication if the final standing no longer matches the official passages", async () => {
  const f = await prepare(false);
  await f.begin();
  await advance(4100);
  f.send(0, f.submit(0));
  f.withdraw(1);
  await advance(3100);
  const publish = vi.spyOn(f.records, "publish");
  const race = f.room.progress.fixed!;
  const original = race.result.bind(race);
  vi.spyOn(race, "result").mockImplementationOnce(() => {
    const first = race["match"]!.result!.standings[0];
    if (first.status !== "finished") throw new Error("expected anchor finish");
    first.rank++;
    return original();
  });
  f.send(2, f.submit(2));
  await advance(5000);
  expect(publish).not.toHaveBeenCalled();
  expect(f.view().phase).toBe("checking");
  expect(f.view().result).toBeUndefined();
  expect(f.result()).toBeNull();
});

it.each([[true, false], [true, true], [false, false], [false, true]])(
  "resumes the original withdrawal (login %s, past deadline %s)", async (login, late) => {
    const f = await prepare(false, 1, login);
    await f.begin();
    const authorize = f.records.authorize;
    let reads = 0;
    f.records.authorize = async r => {
      if (r.arrivalAt !== undefined) reads++;
      return { status: "unknown" };
    };
    f.withdraw(0);
    await advance(600);
    expect(reads).toBe(2);
    expect(f.room.pendingSubmissions.size).toBe(1);
    if (late) vi.setSystemTime(f.fixed().deadline - offset);
    f.records.authorize = authorize;
    f.withdraw(0);
    await advance(10);
    const projection = f.fixed(3);
    expect(late ? projection.result?.standings[0] : projection.watch?.rows[0].outcome)
      .toMatchObject({ status: "dnf", leg: 1, reason: "unable" });
    expect(f.room.pendingSubmissions.size).toBe(0);
  });

it.each([true, false])("resumes from late SQL without a third check (login %s)", async login => {
  const f = await prepare(false, 1, login);
  await f.begin();
  await advance(4100);
  const authorize = f.records.authorize;
  let reads = 0;
  f.records.authorize = async r => {
    if (!r.arrivalAt) return r.targets.some(t => t.id === "1") ? { status: "unknown" } : authorize(r);
    reads++;
    const result = await authorize(r);
    await new Promise(resolve => setTimeout(resolve, 3600));
    return result;
  };
  f.send(0, f.submit(0));
  await advance(6700);
  expect(reads).toBe(2);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([103]);
});

it.each([true, false])("distinguishes expiry cleanup from pre-expiry absence (proof %s)", async proof => {
  const f = await prepare(true, 1, true, 0, 5000);
  await f.begin();
  await advance(4700);
  const authorize = f.records.authorize, who = target(f.players[0]);
  let reads = 0;
  f.records.authorize = async r => {
    if ((r.arrivalAt !== undefined && ++reads > 1) || r.targets.includes(who) || !r.targets.some(t => t.id === "1")) return authorize(r);
    return { status: "unknown" };
  };
  f.send(0, f.submit(0));
  if (proof) await f.room.grant([who]);
  await advance(300);
  database.prepare("DELETE FROM tournament_connections WHERE login_key=?").run(f.logins[0].session.key);
  await advance(300);
  expect(f.room.pendingSubmissions.size).toBe(proof ? 0 : 1);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual(proof ? [703] : []);
});

it.each(["unknown", "logout", "guest"] as const)("preserves the first notification across %s", async mode => {
  const f = await prepare(false, 1, mode !== "guest");
  const socket = f.players[0].socket!;
  const latency = f.room.sockets.latency(socket);
  for (let i = 0; i < 3; i++) latency.echo(latency.probe(0), 40);
  await f.begin();
  await advance(4037);
  const authorize = f.records.authorize, marker = gate();
  let first = true;
  f.records.authorize = async r => {
    if (!r.arrivalAt) return r.targets.some(t => t.id === "1") ? { status: "unknown" } : authorize(r);
    if (first) {
      first = false;
      if (mode !== "logout") return { status: "unknown" };
      const result = await authorize(r);
      await marker.wait;
      return result;
    }
    return authorize(r);
  };
  f.send(0, { type: "fixed-start", id: f.fixed().id, leg: 1 });
  await advance(900);
  f.send(0, f.submit(0));
  await advance(1);
  if (mode === "logout") f.room.revoke(f.logins[0].session.key);
  marker.release();
  await advance(10);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([900]);
});

it("refuses S-1 immediately, closes the marker window and accepts S", async () => {
  const f = await prepare();
  const latency = f.room.sockets.latency(f.players[0].socket!);
  for (let i = 0; i < 3; i++) latency.echo(latency.probe(0), 40);
  await f.begin();
  await advance(3996);
  const early = f.submit(0), authorize = f.records.authorize;
  f.records.authorize = async r => r.arrivalAt === f.fixed().startsAt - 1 ? { status: "unknown" } : authorize(r);
  f.send(0, early);
  await advance(1);
  expect(f.room.pendingSubmissions.size).toBe(0);
  expect(f.players[0].socket!.send).toHaveBeenCalledWith(expect.stringContaining('"accepted":false'));
  f.send(1, f.submit(1));
  await advance(40);
  f.send(0, { type: "fixed-start", id: early.id, leg: 1 });
  f.send(0, f.submit(0));
  await advance(5);
  expect(f.fixed().watch!.rows.map(r => r.passages)).toEqual([[40], [0]]);
});

it.each(["return", "ticket", "missing", "before"] as const)(
  "excludes unrelated screen proof (%s) and resumes only on the original receipt", async mode => {
    const f = await prepare();
    await f.begin();
    await advance(4100);
    const authorize = f.records.authorize, input = f.submit(0), seat = f.seats[0];
    let permit = false;
    f.records.authorize = async r => permit && !r.arrivalAt ? authorize(r) : { status: "unknown" };
    const unrelated = async () => {
      permit = true;
      const command = mode === "return"
        ? { ...f.room.scope, action: "return" as const, operationId: id(), screenProof: id(),
          returnProof: seat.returnProof, nextReturnProof: id() }
        : { ...seat, action: "ticket" as const, inputProof: mode === "missing" ? undefined : id() };
      expect((await f.room.run({ command, identity: f.logins[0] })).status).toBe(mode === "return" ? "pending" : "denied");
      permit = false;
    };
    if (mode === "before") await unrelated();
    f.send(0, input);
    if (mode !== "before") await unrelated();
    const pin = [...f.room.pendingSubmissions][0].pin!;
    expect(pin.confirmed ?? f.room.arrivalVerdict(pin)).toBeUndefined();
    await advance(600);
    expect(f.room.pendingSubmissions.size).toBe(1);
    permit = true;
    f.send(0, { type: "fixed-receipt", id: input.id, leg: 1, submission: input.submission });
    await advance(5);
    expect(f.fixed(3).watch!.rows[0].passages).toEqual([103]);
  });

it.each(["next", "attendance", "unknown", "replaced", "denied"] as const)(
  "measures the third echo at receipt across %s", async mode => {
    const f = await prepare();
    const player = f.players[0], sockets = f.room.sockets;
    sockets.drop(player);
    const ticket = await f.room.run({ command: { ...f.seats[0], action: "ticket" }, identity: f.logins[0] });
    if (ticket.status !== "ticket") throw Error("ticket unavailable");
    let receive!: (event: { data: string }) => void;
    const socket = {
      accept() {}, send: vi.fn(), close() {},
      addEventListener(type: string, callback: typeof receive) {
        if (type === "message") receive = callback;
      },
    };
    vi.stubGlobal("WebSocketPair", class { 0 = {}; 1 = socket; });
    vi.stubGlobal("Response", class {});
    try { sockets.accept(f.logins[0]); } finally { vi.unstubAllGlobals(); }
    receive({ data: JSON.stringify({ type: "auth", ticket: ticket.ticket }) });
    await advance(1);
    player.confirmed = true;
    player.inputProof = f.seats[0].inputProof;
    const ws = player.socket!, latency = sockets.latency(ws);
    for (const ms of [20, 50]) latency.echo(latency.probe(0), ms);
    const ping = () => sockets.pong(player, ws, 1, Date.now(), f.room.now());
    ping();
    const probe = JSON.parse(socket.send.mock.calls.at(-1)![0]).fixedProbe;
    await advance(40);
    const hold = gate(), authorize = f.records.authorize;
    f.records.authorize = async request => {
      const answer = await authorize(request);
      if (request.targets.length === 1 && request.targets[0].id === "1") {
        if (mode === "unknown") return { status: "unknown" };
        await hold.wait;
        if (mode === "denied" && answer.status === "ok") return { ...answer, allowed: [] };
      }
      return answer;
    };
    const echo = () => receive({ data: JSON.stringify({ type: "fixed-echo", probe }) });
    echo();
    echo();
    if (mode === "next") ping();
    if (mode === "replaced") sockets.drop(player);
    if (mode === "attendance" || mode === "unknown") {
      await advance(1);
      await f.begin();
      expect(latency.limitMs).toBe(40);
    }
    hold.release();
    await advance(5);
    expect(latency.limitMs).toBe(mode === "denied" || mode === "replaced" ? 0 : 40);
  });

it.each([false, true])("reports pending during an active read and respects shutdown (%s)", async stop => {
  const f = await prepare();
  await f.begin();
  await advance(4100);
  const input = f.submit(0), hold = gate();
  const authorize = f.records.authorize;
  f.records.authorize = async request => {
    const result = await authorize(request);
    if (request.arrivalAt !== undefined) await hold.wait;
    return result;
  };
  f.send(0, input);
  // A lookup with the original login would itself authorize the pending
  // input. Return on the same screen under a renewed login instead.
  f.room.sockets.drop(f.players[0]);
  const { screenProof, inputProof, returnProof } = f.seats[0];
  const identity = { ...f.logins[0], session: { key: id(), expires: startTime + 7200000 } };
  expect((await f.room.run({ command: { ...f.room.scope, action: "return", screenProof, inputProof,
    returnProof, operationId: id(), nextReturnProof: id() }, identity })).status).toBe("seated");
  f.connected(f.players[0]);
  const socket = f.players[0].socket!;
  const query = { type: "fixed-receipt", id: input.id, leg: 1, submission: input.submission, query: 2 } as const;
  f.send(0, { ...query, query: 1 });
  f.send(0, query);
  await advance(5);
  expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ ...query, type: "fixed-pending" }));
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([]);
  if (stop) f.room.stop();
  hold.release();
  await advance(5);
  expect(f.room.pendingSubmissions.size).toBe(0);
  if (stop) expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining('"accepted":true'));
  else expect(f.fixed(3).watch!.rows[0].passages).toEqual([103]);
});

it("keeps an early refusal in the personal record through timeout", async () => {
  const f = await prepare();
  await f.begin();
  f.send(0, f.submit(0));
  await advance(4100);
  f.send(1, f.submit(1));
  await advance(3100);
  f.send(3, f.submit(3));
  await advance(5);
  vi.setSystemTime(f.fixed().deadline - offset);
  await advance(1100);
  expect(f.result()?.players?.[0].status).toBe("rejected");
});

it("proves a prior marker when the same login is confirmed at submission by its exact expiry", async () => {
  const f = await prepare(true, 1, true, 0, 5000);
  const latency = f.room.sockets.latency(f.players[0].socket!);
  for (let i = 0; i < 3; i++) latency.echo(latency.probe(0), 40);
  await f.begin();
  await advance(4037);
  const authorize = f.records.authorize;
  f.records.authorize = async request => {
    if (request.targets[0]?.id === "1" && request.arrivalAt === startTime + 4940) {
      vi.setSystemTime(time + 5000);
      return authorize(request);
    }
    if (request.targets.some(t => t.id === "1")) return { status: "unknown" };
    return authorize(request);
  };
  f.send(0, { type: "fixed-start", id: f.fixed().id, leg: 1 });
  await advance(900);
  f.send(0, f.submit(0));
  await advance(5);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([900]);
});

it.each((["submit", "withdrawn", "unable", "start"] as const).flatMap(action =>
  [true, false].map(expiryFirst => ({action, expiryFirst}))))(
  "combines the expiry registration with an eligible clock for $action (expiry first $expiryFirst)",
  async ({action, expiryFirst}) => {
    const f = await prepare(true, 1, true, 0, 5000);
    await f.begin();
    await advance(4994);
    // At receipt the interval relative to now is [-2, 4] and E is +3.
    // SQL runs at +4. A ping dispatched at +2 can narrow the upper
    // bound to +2, even if it returns after the registration read.
    const local = Date.now(), origin = startTime + 4997;
    f.room["relayClock"]!.lower = f.room["earliestOffset"] = offset - 2;
    f.room["relayClock"]!.upper = f.room["latestOffset"] = offset + 4;
    const authorize = f.records.authorize, who = target(f.players[0]);
    const sql = gate(), arrival = gate(), ping = gate(), both = gate();
    let count = 0;
    f.records.authorize = async r => {
      const own = r.arrivalAt !== undefined;
      if (!own && !r.targets.includes(who)) {
        // Leave unrelated samples out of this interval, but still
        // authorize the next runner once the submission is decided.
        return r.targets.length === 1 && r.targets[0].id === "3" ? authorize(r) : {status:"unknown"};
      }
      await sql.wait;
      const result = await authorize(r);
      expect(result).toMatchObject({status:"ok", now:origin+4, allowed:[]});
      if (own) expect(result).toHaveProperty("expiredAt",origin+3);
      else expect(result).not.toHaveProperty("expiredAt");
      if (++count === 2) both.release();
      await (own ? arrival : ping).wait;
      return result;
    };
    const id = f.fixed().id;
    f.send(0, action === "submit" ? f.submit(0) : action === "start"
      ? { type:"fixed-start", id, leg:1 } : { type:"fixed-withdraw", reason:action, id, leg:1 });
    const pin = [...f.room.pendingSubmissions][0].pin!;
    expect([pin.lower,pin.upper]).toEqual([origin-2,origin+4]);
    vi.setSystemTime(local + 2);
    const grant = f.room.grant([who]);
    vi.setSystemTime(local + 4);
    sql.release();
    await both.wait;
    vi.setSystemTime(local + 5);
    (expiryFirst ? arrival : ping).release();
    await advance(0);
    expect(f.room.arrivalVerdict(pin)).toBeUndefined();
    vi.setSystemTime(local + 6);
    (expiryFirst ? ping : arrival).release();
    expect((await grant)?.allowed(who)).toBe(false);
    await advance(1);
    expect(f.room.arrivalVerdict(pin)).toBe(true);
    expect(arrivalBounds(pin.evidence.clock).upper).toBe(origin+2);
    expect(f.players[0].socket).toBeUndefined();
    const row = f.fixed(3).watch!.rows[0];
    if (action === "submit") expect(row.passages).toEqual([997]);
    else if (action !== "start") expect(row.outcome).toEqual({status:"dnf", leg:1, reason:action});
  });

it.each(["marker", "withdrawal"] as const)(
  "keeps the first %s through a second claim's retry window and logout", async kind => {
    const f = await prepare(false);
    const socket = f.players[0].socket!, latency = f.room.sockets.latency(socket);
    for (let i=0; i<3; i++) latency.echo(latency.probe(0),40);
    await f.begin();
    await advance(4037);
    const authorize = f.records.authorize, delayed = gate(), later = gate();
    let count = 0;
    f.records.authorize = async r => {
      if (!r.arrivalAt) return r.targets.some(t => t.id === "1") ? {status:"unknown"} : authorize(r);
      const order = ++count;
      if (order > 2) return {status:"unknown"};
      const result = await authorize(r);
      expect(result).toMatchObject({status:"ok",allowed:["1"]});
      await (order === 1 ? delayed : later).wait;
      return result;
    };
    if (kind === "marker") f.send(0, { type:"fixed-start", id:f.fixed().id, leg:1 });
    else f.withdraw(0);
    await advance(900);
    f.send(0, f.submit(0));
    await advance(2800);
    await retireLiveLogin(f.db, f.logins[0].session);
    f.room.revoke(f.logins[0].session.key);
    await advance(300);
    later.release();
    await advance(5);
    const row = f.fixed(3).watch!.rows[0];
    if (kind === "marker") expect(row.passages).toEqual([900]);
    else expect(row.outcome).toEqual({status:"dnf",leg:1,reason:"unable"});
    delayed.release();
    await advance(510);
    expect(f.fixed(3).watch!.rows[0]).toMatchObject({passages:row.passages});
    expect(f.room.pendingSubmissions.size).toBe(0);
    expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining("fixed-receipt"));
  });

it("settles a stalled receipt when logout is established after both reads failed", async () => {
  const f = await prepare();
  await f.begin();
  await advance(4100);
  const socket = f.players[0].socket!;
  f.records.authorize = async () => ({ status: "unknown" });
  f.send(0, f.submit(0));
  await advance(600);
  expect(f.room.pendingSubmissions.size).toBe(1);
  await retireLiveLogin(f.db, f.logins[0].session);
  f.room.revoke(f.logins[0].session.key, f.room.now());
  await advance(1);
  expect(f.room.pendingSubmissions.size).toBe(0);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([]);
  expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining("fixed-receipt"));
});

it.each(["submit", "withdrawn", "unable"] as const)(
  "keeps E-1 evidence despite untimed logout before the expiry reply (%s)", async action => {
    const f = await prepare(true, 1, true, 0, 5000);
    await f.begin();
    await advance(4996);
    const authorize = f.records.authorize, reply = gate();
    const socket = f.players[0].socket!;
    f.records.authorize = async r => {
      if (!r.arrivalAt) return r.targets.some(t => t.id === "1") ? { status: "unknown" } : authorize(r);
      vi.setSystemTime(time + 5000);
      const result = await authorize(r);
      expect(result).toMatchObject({ expiredAt: startTime + 5000 });
      await reply.wait;
      return result;
    };
    f.send(0, action === "submit" ? f.submit(0) :
      { type: "fixed-withdraw", reason: action, id: f.fixed().id, leg: 1 });
    await advance(0);
    f.room.revoke(f.logins[0].session.key);
    reply.release();
    await advance(5);
    expect(f.room.pendingSubmissions.size).toBe(0);
    const row = f.fixed(3).watch!.rows[0];
    if (action === "submit") expect(row.passages).toEqual([999]);
    else expect(row.outcome).toEqual({ status: "dnf", leg: 1, reason: action });
    expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining("fixed-receipt"));
  });

it.each((["proof", "logout", "logout before reply", "close"] as const).flatMap(mode => [
  { mode, margin: 5, shift: 0 }, { mode, margin: 1, shift: 2 },
]))("holds a straddling expiry until $mode (margin $margin, shift $shift)", async ({ mode, margin, shift }) => {
  const f = await prepare(true, 1, true, 0, 5000);
  await f.begin();
  await advance(4997 - margin);
  const who = target(f.players[0]), input = f.submit(0);
  const authorize = f.records.authorize, query = gate(), proof = gate();
  f.records.authorize = async r => {
    if (r.targets.includes(who)) {
      const answer = await authorize(r);
      await proof.wait;
      return answer;
    }
    if (!r.arrivalAt) return r.targets.some(t => t.id === "1") ? { status: "unknown" } : authorize(r);
    await query.wait;
    return authorize(r);
  };
  f.room["latestOffset"] = offset + (shift ? 1 : 10);
  f.send(0, input);
  const grant = mode === "proof" ? f.room.grant([who]) : undefined;
  const pin = [...f.room.pendingSubmissions][0].pin!;
  expect([pin.lower, pin.upper]).toEqual([startTime + 5000 - margin, startTime + (shift ? 5000 : 5005)]);
  vi.setSystemTime(time + (shift ? 5000 : 5005));
  shiftD1(shift);
  if (mode === "logout before reply") f.room.revoke(who.session!.key);
  query.release();
  await advance(1);
  expect(f.room.pendingSubmissions.size).toBe(1);
  expect(f.room.arrivalVerdict(pin)).toBeUndefined();
  if (mode === "logout") f.room.revoke(who.session!.key);
  proof.release();
  if (grant) expect((await grant)?.allowed(who)).toBe(false);
  await advance(510);
  if (mode !== "proof") {
    // An expiry response proves the registration survived until E.
    // A later logout cannot resolve which side of E this input was on.
    expect(f.room.pendingSubmissions.size).toBe(1);
    vi.setSystemTime(time + 3600000);
    await f.room.check();
    await advance(1100);
    expect((await f.state()).outcome).toBe("cancelled");
    expect(f.result()).toBeNull();
  } else {
    expect(f.room.pendingSubmissions.size).toBe(0);
    expect(f.fixed(3).watch!.rows[0].passages).toEqual([1000 - margin]);
  }
});

it.each(["positive", "expiry"] as const)(
  "preserves the delayed %s read when an overlapping room sample crosses expiry", async mode => {
    const f = await prepare(true, 1, true, 0, 5000);
    await f.begin();
    await advance(4992);
    const arrived = Date.now(), origin = arrived + offset;
    const authorize = f.records.authorize, query = gate(), read = gate(), reply = gate();
    let first = true;
    f.records.authorize = async r => {
      if (!r.arrivalAt) return r.targets.some(t => t.id === "1") ? { status: "unknown" } : authorize(r);
      if (!first) return { status: "unknown" };
      first = false;
      await query.wait;
      const result = await authorize(r);
      read.release();
      await reply.wait;
      return result;
    };
    // Arrival is in [0, 10], relative to the earliest estimate. E is 5.
    f.room["relayClock"]!.upper = f.room["latestOffset"] = offset + 10;
    f.send(0, f.submit(0));
    const pin = [...f.room.pendingSubmissions][0].pin!;
    expect([pin.lower, pin.upper, pin.evidence.expires]).toEqual([origin, origin + 10, origin + 5]);
    vi.setSystemTime(arrived + 1);
    if (mode === "expiry") shiftD1(4);
    query.release();
    await read.wait;
    vi.setSystemTime(arrived + 2);
    shiftD1(8);
    const snapshot = await f.state();
    vi.setSystemTime(arrived + 3);
    f.room.observeSnapshot(snapshot, arrived + 2);
    expect(f.room.pendingSubmissions.size).toBe(1);
    vi.setSystemTime(arrived + 8);
    reply.release();
    await advance(1);
    // The old response at 1 or 5 matters for the receipt, but current
    // attendance still uses the newer offset [7, 8].
    const current = f.room.attendanceBounds(arrived);
    expect(current.lower).toBeGreaterThanOrEqual(origin + 7);
    expect(current.upper).toBe(origin + 8);
    expect(f.room.arrivalVerdict(pin)).toBe(mode === "positive" ? true : undefined);
    await advance(510);
    expect(f.room.pendingSubmissions.size).toBe(mode === "positive" ? 0 : 1);
    expect(f.fixed(3).watch!.rows[0].passages).toEqual(mode === "positive" ? [995] : []);
    expect(f.players[0].socket).toBeUndefined();
  });

it("does not use a pre-arrival denial to decide a later submission", async () => {
  const f = await prepare(false);
  await f.begin();
  await advance(4100);
  const who = target(f.players[0]), reply = gate(), authorize = f.records.authorize;
  f.records.authorize = async r => {
    if (!r.targets.includes(who)) return { status: "unknown" };
    await reply.wait;
    return authorize(r);
  };
  const lookup = f.room.grant([who]);
  f.send(0, f.submit(0));
  await retireLiveLogin(f.db, who.session!);
  reply.release();
  expect((await lookup)?.allowed(who)).toBe(false);
  await advance(510);
  expect(f.players[0].socket).toBeUndefined();
  expect(f.room.pendingSubmissions.size).toBe(1);
  f.room.revoke(who.session!.key);
  await advance(1);
  expect(f.room.pendingSubmissions.size).toBe(0);
});

it.each((["withdrawn","unable"] as const).flatMap(reason =>
  (["denial first","grant first","both denied","timeout"] as const).map(order => ({reason,order}))))(
  "keeps an earlier $reason through the later start check ($order)", async ({reason,order}) => {
    const f = await prepare(false);
    await f.begin();
    await advance(4100);
    const authorize = f.records.authorize, read = gate(), reply = gate(), ready = gate();
    let calls = 0;
    f.records.authorize = async r => {
      if (!r.arrivalAt) return r.targets.some(t => t.id === "1") ? {status:"unknown"} : authorize(r);
      if (++calls === 1) {
        await read.wait;
        const result = await authorize(r);
        expect(result).toMatchObject({retired:true});
        return result;
      }
      if (order === "both denied") {
        ready.release();
        await reply.wait;
        return authorize(r);
      }
      const result = await authorize(r);
      expect(result).toMatchObject({allowed:["1"]});
      ready.release();
      await reply.wait;
      return result;
    };
    const leg = {id:f.fixed().id,leg:1};
    f.send(0, {...leg,type:"fixed-withdraw",reason});
    const first = [...f.room.pendingSubmissions][0];
    f.send(0, {...leg,type:"fixed-start"});
    await ready.wait;
    await retireLiveLogin(f.db,f.logins[0].session);
    if (order === "grant first") {
      reply.release();
      await advance(1);
    }
    read.release();
    await advance(5);
    if (order !== "grant first") expect(f.room.pendingSubmissions.has(first)).toBe(true);
    if (order === "timeout") await advance(3000);
    reply.release();
    await advance(10);
    expect(f.room.pendingSubmissions.has(first)).toBe(false);
    const row = f.fixed(3).watch!.rows[0];
    if (order === "both denied" || order === "timeout") expect(row.outcome).toBeUndefined();
    else expect(row.outcome).toEqual({status:"dnf",leg:1,reason});
    expect(f.players[0].socket).toBeUndefined();
  });

it.each((["submit","withdrawn","unable","start"] as const).flatMap(action =>
  (["xy","yx","overtaken","estimated"] as const).map(mode => ({action,mode}))))(
  "uses the original and observed clock bounds for $action ($mode)", async ({action,mode}) => {
    const f = await prepare(true,1,true,0,5000);
    await f.begin();
    await advance(4994);
    const local = Date.now(), origin = local + offset; // E = origin + 3
    const x = target(f.players[1]), y = target(f.players[mode === "overtaken" ? 0 : 2]);
    const ranges = mode === "estimated" ? [4,6] : mode === "overtaken" ? [-2,8] : [-2,4];
    f.room["relayClock"]!.lower = f.room["earliestOffset"] = offset + ranges[0];
    f.room["relayClock"]!.upper = f.room["latestOffset"] = offset + ranges[1];
    // Dispatch and return each read independently. Use the real registration
    // and query; all times below are relative to the receipt.
    const own = gate(), a = gate(), b = gate(), authorize = f.records.authorize;
    const late = mode === "overtaken";
    f.records.authorize = async r => {
      const sample = r.arrivalAt !== undefined ? {now:mode === "estimated" ? 1 : late ? 6 : 3, reply:own}
        : r.targets.includes(x) ? {now:late ? 1 : 0, reply:a}
        : r.targets.includes(y) ? {now:late ? 10 : 4, reply:b} : undefined;
      if (!sample) return {status:"unknown"};
      shiftD1(sample.now - (Date.now()-local));
      const result = await authorize(r);
      expect(result).toMatchObject({status:"ok", now:origin+sample.now});
      if (r.arrivalAt !== undefined) expect(result).toMatchObject(mode === "estimated" ? {allowed:["1"]} : {expiredAt:origin+3});
      await sample.reply.wait;
      return result;
    };
    const id = f.fixed().id;
    f.send(0, action === "submit" ? f.submit(0) : action === "start"
      ? {type:"fixed-start",id,leg:1} : {type:"fixed-withdraw",reason:action,id,leg:1});
    const pin = [...f.room.pendingSubmissions][0].pin!;
    expect([pin.lower-origin,pin.upper-origin]).toEqual(ranges);
    await advance(0);
    if (mode !== "estimated") {
      vi.setSystemTime(local + (late ? 1 : 3));
      const left = f.room.grant([x]);
      await advance(0);
      vi.setSystemTime(local + (late ? 2 : 4));
      const right = f.room.grant([y]);
      await advance(0);
      if (late) {
        vi.setSystemTime(local+5);
        own.release();
        await advance(0);
        expect(f.room.arrivalVerdict(pin)).toBeUndefined();
        vi.setSystemTime(local+6);
        a.release();
        await left;
        vi.setSystemTime(local+7);
        b.release();
      } else {
        vi.setSystemTime(local+7);
        if (mode === "xy") { a.release(); await left; b.release(); }
        else { b.release(); await right; a.release(); }
      }
      await Promise.all([left,right]);
    }
    vi.setSystemTime(local + (mode === "estimated" ? 2 : 8));
    own.release();
    await advance(1);
    expect(f.room.arrivalVerdict(pin)).toBe(mode === "estimated" ? true : undefined);
    if (mode !== "estimated") expect(f.room.pendingSubmissions.size).toBe(1);
  });

it("uses a later eligible start read proving retirement for the earlier withdrawal too", async () => {
  const f = await prepare(true, 1, true, 0, 5000);
  await f.begin();
  await advance(4100);
  const authorize = f.records.authorize, sql = gate();
  let reads = 0;
  f.records.authorize = async r => {
    if (r.arrivalAt === undefined || ++reads !== 2) return {status:"unknown"};
    await sql.wait;
    const result = await authorize(r);
    expect(result).toMatchObject({retired:true});
    return result;
  };
  f.withdraw(0);
  const withdrawal = [...f.room.pendingSubmissions][0];
  f.send(0, {id:f.fixed().id,leg:1,type:"fixed-start"});
  await retireLiveLogin(f.db, f.logins[0].session);
  vi.setSystemTime(time + 5001);
  sql.release();
  await advance(510);
  expect(f.room.pendingSubmissions.has(withdrawal)).toBe(false);
  expect(f.room.arrivalVerdict(withdrawal.pin!)).toBe(false);
  expect(f.fixed(3).watch!.rows[0].outcome).toBeUndefined();
  // Only the start marker remains until the leg ends.
  expect(f.room.pendingSubmissions.size).toBe(1);
  vi.setSystemTime(f.fixed().deadline - offset);
  f.room.progress.fixed!.advance();
  expect(f.room.pendingSubmissions.size).toBe(0);
});

it.each(["waiting", "in flight"] as const)("settles on an eligible grant before D-3 while %s", async mode => {
  const f = await prepare();
  await f.begin();
  const {deadline, startsAt} = f.fixed();
  vi.setSystemTime(deadline - offset - 3400);
  const authorize = f.records.authorize, original = gate(), who = target(f.players[0]);
  let reads = 0;
  f.records.authorize = async r => {
    if (r.arrivalAt !== undefined) {
      reads++;
      if (mode === "in flight") await original.wait;
      return {status:"unknown"};
    }
    if (!r.targets.includes(who) && r.targets.some(t => t.id === who.id)) return {status:"unknown"};
    return authorize(r);
  };
  const input = f.submit(0);
  f.send(0,input);
  await advance(100);
  expect(f.room.pendingSubmissions.size).toBe(1);
  expect((await f.room.grant([who]))?.allowed(who)).toBe(true);
  await advance(10);
  expect(f.fixed(2).me?.turn?.startsAt).toBeLessThan(deadline);
  original.release();
  await advance(510);
  expect(reads).toBe(1);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([deadline - startsAt - 3400]);
});

it("keeps an overtaken clock reading from another seat until the receipt is settled", async () => {
  const f = await prepare(true, 1, true, 0, 5000);
  await f.begin();
  await advance(4995);
  const authorize = f.records.authorize, query = gate(), proof = gate(), early = gate(), late = gate();
  const self = target(f.players[0]), a = target(f.players[1]), b = target(f.players[2]);
  f.room["relayClock"]!.lower = f.room["earliestOffset"] = offset - 2;
  f.room["relayClock"]!.upper = f.room["latestOffset"] = offset + 2;
  f.records.authorize = async r => {
    if (r.arrivalAt !== undefined) {
      await query.wait;
      return authorize(r);
    }
    const who = r.targets[0];
    if (who !== self && who !== a && who !== b) return {status:"unknown"};
    const result = await authorize(r);
    await (who === self ? proof : who === a ? early : late).wait;
    return result;
  };
  // Times relative to E-2: (sent, SQL, received) = (1,4,2),
  // (1,1,3), then the original arrival read (0,6,4).
  f.send(0, f.submit(0));
  const pin = [...f.room.pendingSubmissions][0].pin!;
  const witness = f.room.grant([self]);
  vi.setSystemTime(time + 4999);
  shiftD1(3);
  const first = f.room.grant([a]);
  shiftD1(0);
  const second = f.room.grant([b]);
  vi.setSystemTime(time + 5000);
  early.release();
  expect((await first)?.checkedAt).toBe(startTime + 5002);
  vi.setSystemTime(time + 5001);
  late.release();
  expect((await second)?.checkedAt).toBe(startTime + 4999);
  vi.setSystemTime(time + 5002);
  shiftD1(2);
  query.release();
  await advance(0);
  expect(pin.evidence.expired).toBe(true);
  expect(f.room.arrivalVerdict(pin)).toBeUndefined();
  f.records.authorize = authorize;
  proof.release();
  expect((await witness)?.allowed(self)).toBe(false);
  await advance(510);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([998]);
});

it.each(["submit", "withdrawn", "unable", "start"] as const)(
  "resumes a stalled %s from the clock alone once the entire interval is expired", async action => {
    const f = await prepare(true, 1, true, 0, 5000);
    await f.begin();
    await advance(4995);
    const authorize = f.records.authorize;
    f.records.authorize = async () => ({ status: "unknown" });
    f.records.inspect = async () => ({ status: "unknown" });
    f.room["relayClock"]!.upper = f.room["latestOffset"] = offset + 2;
    const turn = { id:f.fixed().id, leg:1 };
    f.send(0, action === "submit" ? f.submit(0) : action === "start" ? { ...turn, type:"fixed-start" } :
      { ...turn, type:"fixed-withdraw", reason:action });
    f.room.revoke(f.logins[0].session.key, startTime + 5000);
    await advance(510);
    const pin = [...f.room.pendingSubmissions][0].pin!;
    expect(f.room.arrivalVerdict(pin)).toBeUndefined();
    f.records.authorize = authorize;
    shiftD1(2);
    await f.room.grant([target(f.players[1])]);
    await advance(1);
    expect(f.room.arrivalVerdict(pin)).toBe(false);
    expect(f.room.pendingSubmissions.size).toBe(action === "start" ? 1 : 0);
    expect(f.fixed(3).watch!.rows[0].passages).toEqual([]);
    expect(f.fixed(3).watch!.rows[0].outcome).toBeUndefined();
  });

it.each(["retired", "missing", "new login"] as const)(
  "does not judge a pending login from a read issued after expiry (%s)", async mode => {
    const f = await prepare(false);
    await f.begin();
    await advance(4996);
    const login = f.logins[0], {key} = login.session;
    login.session.expires = startTime + 5000;
    database.prepare("UPDATE room_live_logins SET expires_at=? WHERE login_key=?").run(login.session.expires, key);
    database.prepare("UPDATE tournament_connections SET expires_at=? WHERE login_key=?").run(login.session.expires, key);
    let reads = 0;
    const authorize = f.records.authorize;
    f.records.authorize = async r => {
      if (r.arrivalAt !== undefined) {
        if (++reads === 1) return { status: "unknown" };
        const result = await authorize(r);
        if (mode === "retired") expect(result).toMatchObject({ retired:true });
        if (mode === "new login") expect(result).toMatchObject({ expiredAt:startTime + 5000 });
        return result;
      }
      if (r.targets.some(w => w.session?.key === key)) return {status:"unknown"};
      return authorize(r);
    };
    f.send(0, f.submit(0));
    if (mode === "new login") {
      f.room.sockets.drop(f.players[0]);
      const { screenProof, inputProof, returnProof } = f.seats[0];
      const identity = { ...login, session: { key:id(), expires:startTime + 7200000 } };
      expect((await f.room.run({command:{ ...f.room.scope, action:"return", screenProof, inputProof,
        returnProof, operationId:id(), nextReturnProof:id() }, identity})).status).toBe("seated");
      f.connected(f.players[0]);
    }
    await advance(1);
    f.room.observeSnapshot(await f.state(), Date.now());
    if (mode === "retired") await retireLiveLogin(f.db, login.session);
    if (mode === "missing") {
      database.prepare("DELETE FROM tournament_connections WHERE login_key=?").run(key);
      shiftD1(-504);
    }
    await advance(510);
    expect(reads).toBe(2);
    expect(f.room.pendingSubmissions.size).toBe(1);
    expect(f.fixed(3).watch!.rows[0].passages).toEqual([]);
    f.room.revoke(key);
    await advance(1);
    expect(f.room.pendingSubmissions.size).toBe(0);
    expect(f.fixed(3).watch!.rows[0].passages).toEqual([]);
  });

it("does not prove E-1 with an expiry read issued after observing E", async () => {
  const f = await prepare(true, 1, true, 0, 5000);
  await f.begin();
  await advance(4996);
  const authorize = f.records.authorize;
  let reads = 0;
  f.records.authorize = async r => {
    if (!r.arrivalAt || !reads++) return { status: "unknown" };
    const answer = await authorize(r);
    expect(answer).toMatchObject({ expiredAt: startTime + 5000 });
    return answer;
  };
  f.send(0, f.submit(0));
  await advance(1);
  f.room.observeSnapshot(await f.state(), Date.now());
  expect(f.room.revocation(f.logins[0].session.key)).toBeDefined();
  await advance(510);
  expect(reads).toBe(2);
  expect(f.room.pendingSubmissions.size).toBe(1);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([]);
});

it.each(["withdrawn", "unable", "accepted"] as const)(
  "records the marker during a pending withdrawal (%s)", async mode => {
    const f = await prepare();
    const latency = f.room.sockets.latency(f.players[0].socket!);
    for (const ms of [30, 35, 40]) latency.echo(latency.probe(0), ms);
    await f.begin();
    await advance(4017);
    const authorize = f.records.authorize, reply = gate();
    let first = true;
    f.records.authorize = async r => {
      if (mode === "accepted" && !r.arrivalAt && r.targets.some(t => t.id === "1")) await reply.wait;
      if (r.arrivalAt && first) {
        first = false;
        const answer = await authorize(r);
        await reply.wait;
        return answer;
      }
      return authorize(r);
    };
    if (mode !== "accepted") await retireLiveLogin(f.db, f.logins[0].session);
    f.send(0, { type: "fixed-withdraw", reason: mode === "accepted" ? "withdrawn" : mode, id: f.fixed().id, leg: 1 });
    if (mode !== "accepted") {
      f.room.sockets.drop(f.players[0]);
      const identity = { ...f.logins[0], session: { key: id(), expires: startTime + 7200000 } };
      const { screenProof, inputProof, returnProof } = f.seats[0];
      expect((await f.room.run({ command: { ...f.room.scope, action: "return", screenProof, inputProof,
        returnProof, operationId: id(), nextReturnProof: id() }, identity })).status).toBe("seated");
      f.connected(f.players[0]);
    }
    await advance(20);
    expect(f.room.pendingSubmissions.size).toBe(1);
    const input = f.submit(0);
    f.send(0, { type: "fixed-start", id: f.fixed().id, leg: 1 });
    await advance(900);
    if (mode === "accepted") {
      // The marker's grant also establishes the preceding withdrawal.
      expect(f.fixed(3).watch!.rows[0].outcome).toEqual({ status: "dnf", leg: 1, reason: "withdrawn" });
    }
    f.send(0, input);
    reply.release();
    await advance(10);
    const row = f.fixed(3).watch!.rows[0];
    if (mode === "accepted") expect(row.outcome).toEqual({ status: "dnf", leg: 1, reason: "withdrawn" });
    else expect(row.passages).toEqual([905]);
  });

it("shares an expiry proof across a malformed and a valid submission before logout", async () => {
  const f = await prepare(true, 1, true, 0, 5000);
  await f.begin();
  await advance(4995);
  const first = gate(), authorize = f.records.authorize;
  let reads = 0;
  f.records.authorize = async r => {
    if (!r.arrivalAt) return r.targets.some(t => t.id === "1") ? { status: "unknown" } : authorize(r);
    if (++reads === 1) await first.wait;
    else vi.setSystemTime(time + 5000);
    const result = await authorize(r);
    expect(result).toMatchObject({ expiredAt: startTime + 5000 });
    return result;
  };
  const malformed = f.submit(0);
  malformed.logs[0][1] = false;
  f.send(0, malformed);
  vi.setSystemTime(time + 4999);
  const input = f.submit(0);
  f.send(0, input);
  await advance(0);
  expect(reads).toBe(2);
  // The second expiry read proves both arrivals. Resolve the malformed
  // one first and accept the valid submission before the delayed reply.
  expect(f.room.pendingSubmissions.size).toBe(0);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([999]);
  f.room.revoke(f.logins[0].session.key);
  first.release();
  await advance(10);
  expect(f.room.pendingSubmissions.size).toBe(0);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([999]);
});

it("uses an original screen ticket check overtaken by logout only for the prior arrival", async () => {
  const f = await prepare();
  await f.begin();
  await advance(4100);
  const authorize = f.records.authorize, checked = gate(), reply = gate();
  const arrival = gate();
  let ticket = false;
  f.records.authorize = async r => {
    if (!r.targets.some(t => t.id === "1")) return authorize(r);
    if (r.arrivalAt) await arrival.wait;
    if (!ticket || r.arrivalAt) return { status: "unknown" };
    ticket = false;
    const result = await authorize(r);
    checked.release();
    await reply.wait;
    return result;
  };
  const socket = f.players[0].socket!, input = f.submit(0);
  f.send(0, input);
  await advance(1);
  expect(f.room.pendingSubmissions.size).toBe(1);
  ticket = true;
  const response = f.room.run({ command: { ...f.seats[0], action: "ticket" }, identity: f.logins[0] });
  await checked.wait;
  f.room.revoke(f.logins[0].session.key);
  reply.release();
  expect((await response).status).toBe("denied");
  arrival.release();
  await advance(510);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([103]);
  expect(socket.send).not.toHaveBeenCalledWith(expect.stringContaining(input.submission));
});

it("uses expiry after a correction from E-10 to [E-9,E-8]", async () => {
  const f = await prepare(true, 1, true, 0, 5000);
  await f.begin();
  await advance(4987);
  const query = gate(), authorize = f.records.authorize;
  f.records.authorize = async r => {
    if (!r.arrivalAt) return r.targets.some(t => t.id === "1") ? { status: "unknown" } : authorize(r);
    await query.wait;
    return authorize(r);
  };
  f.send(0, f.submit(0));
  const sent = Date.now();
  shiftD1(2);
  const snapshot = await f.state();
  vi.setSystemTime(sent + 1);
  f.room.observeSnapshot(snapshot, sent);
  expect(f.room.attendanceBounds(sent)).toEqual({ lower: startTime + 4991, upper: startTime + 4992 });
  vi.setSystemTime(time + 5000);
  query.release();
  await advance(510);
  expect(f.room.pendingSubmissions.size).toBe(0);
  expect(f.fixed(3).watch!.rows[0].passages).toEqual([990]);
});

it.each(["before", "queued", "none"] as const)(
  "separates account removal from receipt evidence (%s)", async mode => {
    const f = await prepare(false);
    await f.begin();
    await advance(4100);
    const who = target(f.players[0]), authorize = f.records.authorize;
    const first = gate(), query = gate(), proof = gate(), read = gate();
    let count = 0;
    f.records.authorize = async r => {
      if (r.arrivalAt !== undefined) {
        if (++count === 1 && mode === "queued") await first.wait;
        await query.wait;
        return authorize(r);
      }
      if (r.targets.includes(who)) {
        const result = await authorize(r);
        read.release();
        await proof.wait;
        return result;
      }
      return r.targets.some(t => t.id === who.id) ? { status: "unknown" } : authorize(r);
    };
    if (mode === "queued") {
      const bad = f.submit(0);
      bad.logs[0][1] = false;
      f.send(0, bad);
    }
    f.send(0, f.submit(0));
    const grant = mode === "none" ? undefined : f.room.grant([who]);
    if (grant) await read.wait;
    else proof.release();
    if (mode === "before") {
      proof.release();
      expect((await grant)?.allowed(who)).toBe(true);
    }
    database.prepare("DELETE FROM tournament_connections WHERE login_key=?").run(who.session!.key);
    database.prepare("DELETE FROM users WHERE id=?").run(who.userId!);
    query.release();
    await advance(5);
    expect(f.players[0].socket).toBeUndefined();
    if (mode === "queued") {
      expect(f.room.pendingSubmissions.size).toBe(2);
      proof.release();
      expect((await grant)?.allowed(who)).toBe(false);
      first.release();
      await advance(5);
    }
    expect((await f.room.grant([who]))?.allowed(who)).toBe(false);
    expect(f.room.pendingSubmissions.size).toBe(0);
    expect(f.fixed(3).watch!.rows[0].passages).toEqual(mode === "none" ? [] : [103]);
  });
