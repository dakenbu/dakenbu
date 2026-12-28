import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LIVE_AFTER_COLLECTION, LIVE_DURATION, LIVE_GRACE, LIVE_LEAD } from "../../../shared/room-live";
import { matchExample, scopeExample as scope, tournamentExample } from "../../../shared/tournament/examples";
import type { Control, Seat } from "../../../shared/tournament/live";
import { readOwned } from "../../tournament/queries";
import { tournamentRecords } from "../../tournament";
import type { Identity, Snapshot } from "../../tournament/ports";
import { NOW } from "../../tournament/sql";
import { sweepTournaments } from "../../tournament/maintenance";
import { retireLiveLogin } from "../logins";
import type { Lease } from "./lease";
import { type Actor, type Holder } from "./lobby";
import { arrivalOf, type Command, type Submission } from "./protocol";
import { Room } from "./room";

const time = Date.UTC(2026, 11, 27, 1);
const offset = 90_000;
const keysClose = LIVE_LEAD + LIVE_DURATION;
const id = () => crypto.randomUUID();
const advance = (duration: number) => vi.advanceTimersByTimeAsync(duration);
let database: DatabaseSync;

// Use the production D1 statements with an in-memory SQLite clock 90s ahead
// of the room. Only the binding adapter and the two clocks are simulated.
function localDB() {
  database = new DatabaseSync(":memory:");
  for (const file of readdirSync("drizzle").filter(f => f.endsWith(".sql")).sort()) {
    database.exec(readFileSync("drizzle/" + file, "utf8"));
  }
  let d1Elapsed = 0;
  database.function("test_now", () => Date.now() + offset + d1Elapsed);
  database.function("advance_one_ms", () => ++d1Elapsed);
  const db = {
    prepare(text: string) {
      const statement = database.prepare(text.replaceAll(NOW, "test_now()"));
      let values: (string | number | null)[] = [];
      return {
        bind(...args: typeof values) { values = args; return this; },
        query: () => statement.all(...values),
        first: async () => statement.get(...values),
      };
    },
    async batch(queries: Array<{ query(): unknown[] }>) {
      database.exec("BEGIN");
      try {
        const results = queries.map(item => ({ results: item.query() }));
        database.exec("COMMIT");
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
  return db;
}

beforeEach(() => { vi.useFakeTimers({ now: time }); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); database.close(); });

async function setup(dual = true, required = true, ownerLifetime = 7_200_000, match = matchExample) {
  const db = localDB();
  const records = tournamentRecords(db);
  const account = (userId: string): Identity => ({ userId, session: { key: id(), expires: time + offset + 7_200_000 } });
  const owner = account("owner");
  owner.session.expires = time + offset + ownerLifetime;
  const logins = [dual ? owner : account("first"), account("second"), account("third"), account("fourth")];
  for (const user of [owner, ...logins]) {
    database.prepare("INSERT OR IGNORE INTO users(id,email,name,created_at) VALUES(?,?,?,?)")
      .run(user.userId, user.userId + "@example.invalid", user.userId, time + offset);
  }
  database.prepare(`INSERT INTO tournament_organizers(user_id,application_id,status,requested_at,decided_at)
    VALUES(?,?,'approved',0,0)`).run(owner.userId, id());
  database.prepare("INSERT INTO tournaments(id,owner_id,recovery_key,name,organizer_name,login_required,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)")
    .run(scope.tournamentId, owner.userId, id(), tournamentExample.name, tournamentExample.organizerName, Number(required),
      time + offset, time + offset + 86400000);
  database.prepare("INSERT INTO tournament_matches(id,tournament_id,position,settings_json,signup_ms,player_count) VALUES(?,?,1,?,3600000,4)")
    .run(scope.matchId, scope.tournamentId, JSON.stringify(match));
  const command = { ...scope, ...owner, proofHash: id(), operationId: id() };
  expect((await records.reserve({ ...command, previousGeneration: 0, version: 1, matchVersion: 1 })).status).toBe("ok");
  const info = await records.confirm({ ...command, quotaConfirmed: true });
  if (info.status !== "ok") throw new Error("opening not confirmed");
  const holder: Holder = { ...owner, kind: "director", source: "open", proofHash: command.proofHash, controlGeneration: 1,
    operationId: command.operationId, pingSequence: 0, confirmed: true, seenUntil: 0 };
  const control: Control = { ...scope, controlProof: holder.proofHash, controlGeneration: 1, role: "director" };
  const finish = vi.fn();
  const lease = { available: true, expired: false, check: async () => {} };
  const room = new Room(scope, records, lease as unknown as Lease, info, holder, "invite", undefined, finish);
  const connected = (actor: Actor) => {
    actor.socket = { send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
    if (actor.kind === "player") actor.releaseAt = undefined;
    actor.seenUntil = time + 200_000;
    actor.confirmed = true;
  };
  const seats: Seat[] = [];
  for (const [i, login] of logins.entries()) {
    const known = required || login === owner;
    if (known) expect(await room.register(login)).toBeUndefined();
    const entry = room.lobby.add({ ...scope, action: "apply", name: "参加者" + i, team: i < 2 ? "blue" : "white",
      affiliation: "private", accepted: true, operationId: id(), screenProof: id(), returnProof: id(),
      noticeVersion: 1, receipt: id() }, known ? login : null);
    if ("status" in entry) throw new Error("seating failed");
    seats.push({ ...scope, role: "player", screenProof: entry.screenProof, seatNumber: entry.number,
      seatVersion: entry.version, returnProof: entry.returnProof, inputProof: id() });
  }
  connected(holder);
  room.lobby.players.forEach((player, i) => { connected(player); player.inputProof = seats[i].inputProof; });
  const direct = (command: Command) => room.run({ command, identity: owner });
  const start = { ...control, action: "start" as const, revision: room.lobby.revision, operationId: id() };
  const view = (index = -1) => room.view(index < 0 ? holder : room.lobby.players[index], time + 3600000);
  const state = () => records.inspect(scope) as Promise<Snapshot>;
  const result = () => database.prepare("SELECT outcome,reason,result_json FROM tournament_matches").get()!;
  const make = (index: number, keys = 3, missKeys = 0): Extract<Submission, { action: "scores" }> => {
    const game = view(index).game!;
    return { ...seats[index], action: "scores", inputProof: seats[index].inputProof!, roundId: game.roundId, operationId: id(),
      wordLogs: !keys && !missKeys ? [] : [{ wordId: game.words![game.order![0]].id, correctKeys: keys,
        missKeys, completedAtMs: LIVE_DURATION, completed: false }] };
  };
  const submit = (cmd: Submission, login: Identity | null = logins[cmd.seatNumber - 1]) => {
    const round = room.progress.round!;
    const now = Date.now();
    return round.submit(cmd, login, now, round.pin(arrivalOf(cmd), now));
  };
  return { db, room, records, lease, owner, logins, finish, control, direct, start, view, seats, submit, make, state, result, connected };
}

const wins = { ...matchExample, config: { mode: "wins", teamSize: 2, signupMinutes: 60 } } as const;

it.each([true, false])("keeps the draw across reconfirmation and reinstating a roster (login %s)", async required => {
  const { room, control, direct, view, connected, start } = await setup(true, required, undefined, wins);
  const { lobby } = room;
  const confirm = () => direct({ ...control, action: "confirm", revision: lobby.revision });
  lobby.holder.confirmed = false;
  expect(view().pairs).toBeUndefined();
  expect(await confirm()).toEqual({ status: "ok" });
  const initial = view().pairs!;
  expect(initial).toHaveLength(2);
  expect(view(2).pairs).toEqual(initial);
  expect(initial.map(pair => pair.blue).sort()).toEqual(["参加者0", "参加者1"]);
  expect(initial.map(pair => pair.white).sort()).toEqual(["参加者2", "参加者3"]);
  const former = lobby.players[2];
  lobby.remove(former);
  expect(view().pairs).toBeUndefined();
  expect(lobby.pairs).toBeUndefined();
  const player = lobby.add({ ...scope, action: "apply", name: former.name, team: former.team,
    accepted: true, operationId: id(), screenProof: id(), returnProof: id(), noticeVersion: 1, receipt: id() }, former.login);
  if ("status" in player) throw new Error("seat");
  expect(view().pairs).toBeUndefined();
  expect(await direct(start)).toMatchObject({ status: "denied" });
  lobby.players.forEach(p => { connected(p); p.inputProof = id(); });
  expect(await confirm()).toEqual({ status: "ok" });
  expect(view(1).pairs).toEqual(initial);
  expect(await confirm()).toEqual({ status: "ok" });
  expect(view().pairs).toEqual(initial);
  room.stop();
});

it("uses the actual pairings, keeps a draw despite a different points winner, and restricts a dual director until closure", async () => {
  const { db, owner, direct, control, view, start, submit, make, result } = await setup(true, true, undefined, wins);
  await direct({ ...control, action: "confirm", revision: start.revision });
  const draw = view().pairs!;
  expect(await direct(start)).toEqual({ status: "ok" });
  const commands = draw.flatMap(({ blue, white }, i) =>
    [make(Number(blue.slice(-1)), i ? 1 : 3), make(Number(white.slice(-1)), i ? 5 : 2)]);
  await advance(keysClose);
  for (const cmd of commands) expect((await submit(cmd)).status).toBe("scores");
  expect((await submit(commands[0])).status).toBe("scores");
  expect(view(0).result).toBeUndefined();
  await advance(5001);
  const summary = { outcome:"draw", values:{blue:1,white:1},
    pairs:draw.map((pair, i) => ({...pair, outcome: i ? "white" : "blue"})) };
  expect(view().result).toEqual(summary);
  expect(view(0).result).toMatchObject(summary);
  expect(JSON.parse(String(result().result_json))).toEqual(view(0).result);
  expect(String(result().result_json)).not.toMatch(/private|login|Proof|wordId|correctKeys|account:/);
  const stored = async () => {
    const res = await readOwned(db, owner, scope.tournamentId);
    if (!("tournament" in res)) throw new Error(res.code);
    return res.tournament.matches[0].result;
  };
  expect(await stored()).toEqual(summary);
  const full = view(0).result;
  expect(await direct({ ...control, action: "close", phase: "published", operationId: id() })).toEqual({status:"closed"});
  expect(await stored()).toEqual(full);
});

it.each([true, false])("separates a zero-point win from a void contest (submitted %s)", async valid => {
  const { room, direct, control, view, start, submit, make, result } = await setup(false, false, undefined, wins);
  await direct({ ...control, action: "confirm", revision: start.revision });
  const draw = view().pairs!;
  await direct(start);
  const zero = make(0, 1, 30);
  await advance(keysClose);
  if (valid) await submit(zero, null);
  await advance(5001);
  if (valid) {
    expect(view().result).toMatchObject({ outcome:"blue", values:{blue:1,white:0},
      pairs:draw.map(pair => ({...pair, outcome:pair.blue==="参加者0" ? "blue" : "void"})) });
    expect(result().outcome).toBe("completed");
  } else {
    expect(result().result_json).toBeNull();
    expect(view(1).result).toEqual({outcome:"void"});
    expect(result().outcome).toBe("void");
  }
  room.stop();
});

async function restoreSeat(room: Room, seat: Seat, identity: Identity) {
  const { returnProof, screenProof, inputProof } = seat;
  const command = { ...scope, action: "return" as const, operationId: id(), returnProof, nextReturnProof: id(),
    screenProof, ...(inputProof && { inputProof }) };
  const reply = await room.run({ command, identity });
  if (reply.status !== "seated") throw new Error("seat return failed: " + reply.status);
  expect(reply).toMatchObject({ seatNumber: seat.seatNumber, seatVersion: seat.seatVersion + 1 });
  return { ...scope, role: "player" as const, seatNumber: reply.seatNumber, seatVersion: reply.seatVersion,
    screenProof, returnProof: command.nextReturnProof };
}

it("issues a signal only after D1 accepts the whole ready roster and recovers the original start once", async () => {
  const { room, records, direct, start, view, result, logins } = await setup(true, false);
  const original = records.start;
  records.start = vi.fn(async request => {
    expect(request.playerKeys).toEqual([logins[0].session.key]);
    expect(view(0).game).toBeUndefined();
    await original(request);
    return { status: "unknown" as const };
  });
  expect(await direct(start)).toEqual({ status: "ok" });
  const game = view(0).game!;
  expect(game.startsAt).toBe(time + offset + LIVE_LEAD);
  expect(view().game?.words).toBeUndefined();
  expect(view().game?.order).toBeUndefined();
  expect(view(1).game?.order).toEqual(game.order);
  expect(view().invite).toBeUndefined();
  expect(result().result_json).toBeNull();
  await advance(2000);
  expect(await direct(start)).toEqual({ status: "ok" });
  expect(records.start).toHaveBeenCalledOnce();
  expect(view(0).game?.startsAt).toBe(game.startsAt);
  room.stop();
});

it("keeps an authenticated disconnected seat distinct from one that has been replaced", async () => {
  const { room, seats, logins } = await setup();
  const seat = seats[2];
  const player = room.lobby.players[2];
  const run = (command: Command) => room.run({ command, identity: logins[2] });
  const socket = player.socket;
  player.socket = undefined;
  const revision = room.lobby.revision;
  const prepare = { ...seat, action: "confirm" as const, revision, inputProof: seat.inputProof! };
  const leave = { ...seat, action: "leave" as const };
  expect(await run(prepare)).toMatchObject({ status: "pending" });
  expect(await run(leave)).toMatchObject({ status: "pending" });
  expect(room.lobby.revision).toBe(revision);
  expect(room.lobby.players[2]).toBe(player);
  player.socket = socket;
  expect(await run(prepare)).toEqual({ status: "ok" });
  expect(await run(leave)).toEqual({ status: "ok" });
  expect(await run(prepare)).toEqual({ status: "denied", reason: "replaced" });
  room.stop();
});

it("rejects a required login revoked without notification and never starts with a disconnected seat", async () => {
  const { room, direct, start, view, logins, state } = await setup();
  room.lobby.players[2].seenUntil = time;
  expect(await direct(start)).toMatchObject({ status: "denied" });
  expect(view().game).toBeUndefined();
  room.lobby.players[2].socket = { send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
  room.lobby.players[2].seenUntil = time + 10000;
  room.lobby.players[2].confirmed = true;
  room.lobby.players[2].inputProof = id();
  database.prepare("UPDATE room_live_logins SET user_id=NULL WHERE login_key=?").run(logins[2].session.key);
  expect(await direct({ ...start, operationId: id() })).toMatchObject({ status: "denied" });
  expect((await state()).phase).toBe("lobby");
  room.stop();
});

it("distinguishes zero from no record, validates before acceptance and releases standings only after publication", async () => {
  const { direct, start, view, result, make, submit, seats, control, state } = await setup();
  expect(await direct(start)).toEqual({ status: "ok" });
  const zero = make(0, 1, 30), empty = make(1, 0);
  const withdraw: Submission = { ...seats[2], inputProof: seats[2].inputProof!, action: "withdraw", roundId: zero.roundId };
  expect(await submit(withdraw)).toEqual({ status: "ok" });
  expect(await submit(zero)).toMatchObject({ reason: "early" });
  await advance(keysClose);
  expect((await state()).phase).toBe("saving");
  expect(await direct({ ...control, action: "close", phase: "playing", operationId: id() })).toMatchObject({ status: "denied" });
  expect(await submit({ ...zero, inputProof: id() })).toMatchObject({ status: "denied" });
  expect(await submit({ ...zero, wordLogs: [{ ...zero.wordLogs[0], wordId: "other" }] })).toMatchObject({ status: "denied" });
  expect(await submit(zero)).toEqual({ status: "scores", receipt: "accepted" });
  expect(await submit(zero)).toEqual({ status: "scores", receipt: "accepted" });
  expect(await submit(empty)).toEqual({ status: "scores", receipt: "empty" });
  await advance(LIVE_GRACE + 999);
  expect(view(0).result).toBeUndefined();
  expect(result().result_json).toBeNull();
  await advance(2);
  expect(view().result).toEqual({ outcome: "blue", values: { blue: 0, white: 0 }, noRecord: ["white"] });
  expect(view(0).result).toMatchObject({ outcome: "blue", players: [
    { status: "accepted", score: 0 }, { status: "empty" }, { status: "withdrawn" }, { status: "missing" },
  ] });
  expect(JSON.parse(String(result().result_json))).toEqual(view(1).result);
  expect(result().result_json).not.toMatch(/private|login|Proof|wordId|correctKeys/);
  expect(await direct({ ...control, action: "close", phase: "published", operationId: id() })).toEqual({ status: "closed" });
  expect(result().outcome).toBe("completed");
});

it("accepts an arrival at E+3999 after a failed authority read, ignores later claims and rejects E+4000", async () => {
  const { room, direct, start, make, submit, view, records, result } = await setup(false);
  await direct(start);
  const blue = make(0), second = make(0, 6), white = make(3);
  await advance(keysClose + 3999);
  const authorize = records.authorize;
  let ready = false;
  records.authorize = async request => ready ? authorize(request) : { status: "unknown" };
  expect(await submit(blue)).toMatchObject({ status: "pending" });
  expect(await submit(second)).toMatchObject({ status: "pending" });
  await advance(1);
  expect(await submit(white)).toMatchObject({ reason: "expired" });
  await advance(6000);
  expect(result().outcome).toBeNull();
  ready = true;
  await advance(1000);
  expect(view().result).toMatchObject({ outcome: "blue", values: { blue: 30, white: 0 } });
  expect(await submit(blue)).toEqual({ status: "scores", receipt: "accepted" });
  room.stop();
});

async function revokePendingScore() {
  const context = await setup(false);
  const { direct, start, make, submit, records, logins } = context;
  expect(await direct(start)).toEqual({ status: "ok" });
  const blue = make(0);
  await advance(keysClose);
  const authorize = records.authorize;
  records.authorize = async () => ({ status: "unknown" });
  try { expect(await submit(blue)).toMatchObject({ status: "pending" }); }
  finally { records.authorize = authorize; }
  database.prepare("UPDATE room_live_logins SET user_id=NULL WHERE login_key=?").run(logins[0].session.key);
  return { ...context, blue };
}

it("publishes void without player records when the only pending claim is revoked", async () => {
  const { room, view, result } = await revokePendingScore();
  await advance(5002);
  expect(view().result).toEqual({ outcome: "void" });
  expect(result().result_json).toBeNull();
  expect(result().outcome).toBe("void");
  room.stop();
});

it("rejects a revoked operation after reauthentication but accepts a fresh operation before cutoff", async () => {
  const { room, blue, seats, logins, submit, view } = await revokePendingScore();
  await advance(1000); // Let the pending claim retry against the revoked login.
  expect(await room.run({ command: { ...seats[0], action: "ticket" }, identity: logins[0] }))
    .toEqual({ status: "denied", reason: "login-required" });
  const login = { ...logins[0], session: { ...logins[0].session, key: id() } };
  const current = await restoreSeat(room, seats[0], login);
  const retry = { ...blue, ...current };
  expect(await submit(retry, login)).toEqual({ status: "denied", reason: "expired" });
  expect(view(0).game?.receipt).toBeUndefined();
  expect(await submit({ ...retry, operationId: id() }, login)).toEqual({ status: "scores", receipt: "accepted" });
  await advance(4002);
  expect(view(0).result).toMatchObject({ outcome: "blue", values: { blue: 30, white: 0 } });
  room.stop();
});

it("publishes a draw no earlier than E+2s, and recovers a committed publication without repeating it", async () => {
  const { room, direct, start, make, submit, view, records, result } = await setup(false, false);
  const publish = records.publish;
  records.publish = vi.fn(async request => {
    expect(view().result).toBeUndefined();
    await publish(request);
    expect(view(0).result).toBeUndefined();
    return { status: "unknown" as const };
  });
  await direct(start);
  const submissions = [make(0), make(1, 0), make(2), make(3, 0)];
  await advance(keysClose);
  for (const cmd of submissions) await submit(cmd, null);
  await advance(1999);
  expect(result().outcome).toBeNull();
  await advance(2);
  expect(view().result).toMatchObject({ outcome: "draw", values: { blue: 30, white: 30 } });
  expect(result().outcome).toBe("completed");
  await advance(11000);
  expect(records.publish).toHaveBeenCalledOnce();
  room.stop();
});

it("keeps the original candidate private on a failed write and allows only one retry/abort choice", async () => {
  const { room, direct, start, make, submit, view, records, result, control, state } = await setup(false);
  await direct(start);
  const blue = make(0, 6);
  const publish = records.publish;
  const stalled = vi.fn(async (_request: Parameters<typeof publish>[0]) => ({ status: "unknown" as const }));
  records.publish = stalled;
  await advance(keysClose);
  await submit(blue);
  await advance(5001);
  expect(view().phase).toBe("checking");
  expect(view().result).toBeUndefined();
  expect(view().choice).toBeUndefined();
  expect(await direct({ ...control, action: "close", phase: "playing", operationId: id() })).toMatchObject({ status: "denied" });
  expect(result().result_json).toBeNull();
  await advance(5000);
  expect(view().phase).toBe("failed");
  expect(view(0).choice).toBeUndefined();
  const choice = view().choice!;
  const absent = (await state()).absentAt;
  expect(absent).toBe(time + offset + keysClose + 10000 + 120000);
  expect(stalled).toHaveBeenCalledOnce();
  const first = stalled.mock.calls[0][0];
  expect((await publish(first)).status).toBe("denied");
  expect(result().result_json).toBeNull();
  const retry = { ...control, action: "retry" as const, operationId: id(), choice, confirmed: true as const };
  expect(await direct(retry)).toEqual({ status: "ok" });
  expect(await direct({ ...retry, action: "abort", operationId: id() })).toMatchObject({ status: "denied" });
  expect((await state()).absentAt).toBe(absent);
  await advance(5002);
  expect(view().phase).toBe("failed");
  expect(view().choice).toBe(choice + 1);
  expect((await state()).absentAt).toBe(absent);
  expect(stalled.mock.calls[1][0].result).toEqual(first.result);
  records.publish = publish;
  expect(await direct({ ...retry, operationId: id(), choice: choice + 1 })).toEqual({ status: "ok" });
  await advance(2);
  expect(view().phase).toBe("published");
  expect(view().result).toEqual(first.result);
  room.stop();
});

it("fences a lost abort before allowing a new choice and never stores an aborted candidate", async () => {
  const { direct, start, view, records, result, control } = await setup();
  records.publish = async () => ({ status: "unknown" });
  await direct(start);
  await advance(keysClose + 10001);
  const choice = view().choice!;
  const abort = { ...control, action: "abort" as const, choice, operationId: id(), confirmed: true as const };
  const close = records.close;
  const lost = vi.fn(async (_cmd: Parameters<typeof close>[0]) => ({ status: "unknown" as const }));
  records.close = lost;
  expect(await direct(abort)).toMatchObject({ status: "denied" });
  expect(view().choice).toBe(choice + 1);
  expect((await close(lost.mock.calls[0][0])).status).toBe("denied");
  records.close = async command => {
    await close(command);
    return { status: "unknown" };
  };
  expect(await direct({ ...abort, operationId: id(), choice: choice + 1 })).toEqual({ status: "closed" });
  expect(result()).toEqual({ outcome: "cancelled", reason: "abort", result_json: null });
});

it("keeps an on-time claim across a seat return, but a reloaded page cannot fetch prompts or submit anew", async () => {
  const { room, direct, start, make, view, seats, logins, submit } = await setup();
  expect(await direct(start)).toEqual({ status: "ok" });
  const blue = make(0), other = make(1);
  const recover = (i: number) => restoreSeat(room, { ...seats[i], screenProof: id(), inputProof: undefined }, logins[i]);
  room.sockets.drop(room.lobby.players[1]);
  const reloaded = await recover(1);
  expect(await room.run({ identity: logins[1], command: { ...reloaded, action: "ticket" } }))
    .toMatchObject({ status: "ticket" });
  expect(view(1).game?.roundId).toBe(other.roundId);
  expect(view(1).game?.words).toBeUndefined();
  expect(view(1).game?.order).toBeUndefined();
  await advance(keysClose + 3999);
  expect(await submit(other)).toEqual({ status: "denied", reason: "replaced" });
  const round = room.progress.round!;
  const arrived = Date.now();
  const fresh = { ...other, ...reloaded, operationId: id() };
  const reloadedClaim = round.pin(arrivalOf(fresh), arrived);
  expect(await round.submit(fresh, logins[1], arrived, reloadedClaim)).toEqual({ status: "denied", reason: "replaced" });
  expect(reloadedClaim).toBeUndefined();
  const claim = round.pin(arrivalOf(blue), arrived);
  expect(claim).toBeDefined();
  room.sockets.drop(room.lobby.players[0]);
  await recover(0);
  await advance(2000);
  expect(view().phase).toBe("saving");
  expect(await round.submit(blue, logins[0], arrived, claim)).toMatchObject({ receipt: "accepted" });
  await advance(2);
  expect(view(0).result).toMatchObject({ values: { blue: 30, white: 0 }, players: [
    { status: "accepted", score: 30 }, { status: "missing" }, { status: "missing" }, { status: "missing" },
  ] });
  room.stop();
});

it.each(["missing", "changed", "matching"])("restores same-page typing only with the original input proof (%s)", async proof => {
  const { room, direct, start, make, view, seats, logins, submit } = await setup(false);
  expect(await direct(start)).toEqual({ status: "ok" });
  // Blue trails 40–60 unless the returning player's 30 points count.
  const score = make(0, 3);
  const others = [make(1, 4), make(2, 1), make(3, 5)];
  const before = view(0).game!;
  room.sockets.drop(room.lobby.players[0]);
  const matching = proof === "matching";
  const inputProof = matching ? score.inputProof : proof === "changed" ? id() : undefined;
  const current = await restoreSeat(room, { ...seats[0], inputProof }, logins[0]);
  const restored = view(0).game!;
  expect(restored.roundId).toBe(before.roundId);
  if (matching) {
    expect(restored.words).toEqual(before.words);
    expect(restored.order).toEqual(before.order);
  } else {
    expect(restored.words).toBeUndefined();
    expect(restored.order).toBeUndefined();
  }
  await advance(keysClose);
  // A valid score body cannot restore the input right lost during the return.
  expect(await submit({ ...score, ...current })).toEqual(matching
    ? { status: "scores", receipt: "accepted" } : { status: "denied", reason: "expired" });
  const submitted = view(0).game!;
  expect(submitted).toBeDefined();
  expect(submitted.roundId).toBe(before.roundId);
  expect(submitted.receipt).toBe(matching ? "accepted" : undefined);

  for (const other of others) expect(await submit(other)).toEqual({ status: "scores", receipt: "accepted" });
  await advance(LIVE_GRACE + LIVE_AFTER_COLLECTION);
  const published = view(0);
  expect(published.phase).toBe("published");
  expect(published.result).toEqual({
    outcome: matching ? "blue" : "white", values: { blue: matching ? 70 : 40, white: 60 },
    players: [
      { number: 1, name: "参加者0", team: "blue", ...(matching ? { status: "accepted", score: 30 } : { status: "missing" }) },
      { number: 2, name: "参加者1", team: "blue", status: "accepted", score: 40 },
      { number: 3, name: "参加者2", team: "white", status: "accepted", score: 10 },
      { number: 4, name: "参加者3", team: "white", status: "accepted", score: 50 },
    ],
  });
  expect(view().result).toEqual(published.result);
  room.stop();
});

it("allows same-page reauthentication with the original input proof only and rejects a different login", async () => {
  const { room, direct, start, make, view, seats, logins, submit } = await setup(false);
  await direct(start);
  const blue = make(0);
  const original = seats[0];
  const command = { ...scope, action: "return" as const, screenProof: original.screenProof,
    returnProof: original.returnProof, nextReturnProof: id(), inputProof: original.inputProof, operationId: id() };
  const login = { ...logins[0], session: { ...logins[0].session, key: id() } };
  room.revoke(logins[0].session.key);
  expect(await room.run({ command, identity: logins[1] })).toMatchObject({ reason: "wrong-user" });
  expect(await room.run({ command, identity: login })).toMatchObject({ seatVersion: 2 });
  expect(view(0).game?.words).toBeDefined();
  await advance(keysClose);
  expect(await submit(blue)).toMatchObject({ status: "denied" });
  expect(await submit({ ...blue, returnProof: command.nextReturnProof, seatVersion: 2 }, login))
    .toMatchObject({ receipt: "accepted" });
  room.stop();
});

it("stops an unresolved submission at the D1 cutoff rather than completing an incomplete match", async () => {
  const { room, direct, start, make, submit, records, result } = await setup(false);
  await direct(start);
  const blue = make(0);
  await advance(keysClose);
  records.authorize = async () => ({ status: "unknown" });
  records.publish = vi.fn(records.publish);
  expect(await submit(blue)).toMatchObject({ status: "pending" });
  database.prepare("UPDATE tournament_rooms SET room_deadline=?").run(Date.now() + offset + 11_000);
  await advance(11_001);
  expect(room.stopped).toBe(true);
  expect(records.publish).not.toHaveBeenCalled();
  expect(result()).toEqual({ outcome: "cancelled", reason: "timeout", result_json: null });
});

it("does not let a slow manual close overtake a committed transition into collection", async () => {
  const { room, direct, start, records, control, view, result } = await setup();
  await direct(start);
  await advance(keysClose - 1);
  const close = records.close;
  const calls = vi.fn(async (_cmd: Parameters<typeof close>[0]) => new Promise<never>(() => {}));
  records.close = calls;
  const waiting = direct({ ...control, action: "close", phase: "playing", operationId: id() });
  await advance(1000);
  expect(calls).toHaveBeenCalledOnce();
  expect(view().phase).toBe("saving");
  expect((await close(calls.mock.calls[0][0])).status).toBe("denied");
  await advance(4001);
  expect(await waiting).toMatchObject({ status: "denied" });
  expect(result().outcome).toBe("void");
  room.stop();
});

it("renews presence beyond two minutes, retries the lost update once, and closes at the exact final D1 deadline", async () => {
  const { room, records, state, result } = await setup();
  const holder = room.lobby.holder;
  holder.seenUntil = time + 10000;
  const heartbeat = records.heartbeat;
  let lost = true;
  const ping = vi.fn(async (data: Parameters<typeof heartbeat>[0]) => {
    const reply = await heartbeat(data);
    if (lost) {
      lost = false;
      return { status: "unknown" as const };
    }
    return reply;
  });
  records.heartbeat = ping;
  for (let i = 1; i <= 25; i++) {
    await advance(5000);
    room.ping(holder, holder.socket!, i, Date.now());
    await advance(0);
    expect((await state()).absentAt).toBe(time + offset + i * 5000 + 120000);
  }
  expect(ping.mock.calls[0]).toEqual(ping.mock.calls[1]);
  expect((await heartbeat(ping.mock.calls[0][0])).status).toBe("denied");
  await advance(119999);
  expect(result().outcome).toBeNull();
  await advance(1);
  expect(result()).toEqual({ outcome: "cancelled", reason: "absence", result_json: null });
  expect(room.stopped).toBe(true);
});

it("discards grants that arrive after revocation or beyond the remaining TTL, with no stale state sent", async () => {
  const { room, records, logins } = await setup(false);
  const actor = room.lobby.players[0];
  const old = actor.socket!;
  const authorize = records.authorize;
  let revoke = true;
  records.authorize = async request => {
    const response = await authorize(request);
    if (revoke) { room.revoke(logins[0].session.key); revoke = false; }
    return response;
  };
  room.changed();
  await advance(10);
  expect(old.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "signed-out" }));
  const second = room.lobby.players[1].socket!;
  vi.mocked(second.send).mockClear();
  records.authorize = async request => {
    const response = await authorize(request);
    await new Promise(resolve => setTimeout(resolve, 10));
    return response.status === "ok" ? { ...response, remainingMs: 10 } : response;
  };
  room.changed();
  await advance(20);
  expect(second.send).not.toHaveBeenCalled();
  records.authorize = authorize;
  await advance(501);
  expect(second.send).toHaveBeenCalledOnce();
  room.stop();
});

it("continues automatic publication after an owner logout", async () => {
  const { room, direct, start, make, submit, view, owner, result } = await setup(false);
  await direct(start);
  const blue = make(0);
  await advance(keysClose);
  await submit(blue);
  database.prepare("UPDATE room_live_logins SET user_id=NULL WHERE login_key=?").run(owner.session.key);
  database.exec("UPDATE tournament_rooms SET login_key=NULL,proof_hash=NULL,control_generation=control_generation+1");
  room.revoke(owner.session.key);
  await advance(5002);
  expect(view(0).result).toMatchObject({ outcome: "blue" });
  expect(result().outcome).toBe("completed");
  room.stop();
});

it("discards an unpublished candidate on deletion and never publishes it after the room disappears", async () => {
  const { room, direct, start, make, submit, records, result } = await setup(false);
  await direct(start);
  const white = make(2);
  await advance(keysClose);
  await submit(white);
  records.publish = vi.fn(records.publish);
  database.prepare("DELETE FROM tournaments WHERE id=?").run(scope.tournamentId);
  await advance(5002);
  expect(room.stopped).toBe(true);
  expect(result()).toBeUndefined();
  expect(records.publish).not.toHaveBeenCalled();
});

it("stops at quota loss and refuses to send a save while renewal status is unknown", async () => {
  const { room, direct, start, make, submit, records, lease, finish, result } = await setup(false);
  await direct(start);
  const blue = make(0);
  await advance(keysClose);
  await submit(blue);
  records.publish = vi.fn(records.publish);
  lease.available = false;
  await advance(10000);
  expect(records.publish).not.toHaveBeenCalled();
  expect(result().outcome).toBeNull();
  lease.expired = true;
  await room.check();
  expect(room.stopped).toBe(true);
  expect(finish).toHaveBeenCalledExactlyOnceWith("quota");
});

it("uses the same presentation clock across a delayed start acknowledgement", async () => {
  const { room, records, direct, start, view } = await setup();
  const original = records.start;
  records.start = async request => {
    const result = await original(request);
    await new Promise(resolve => setTimeout(resolve, 3200));
    return result;
  };
  const startRequest = direct(start);
  await advance(3199);
  expect(view(0).game).toBeUndefined();
  await advance(1);
  expect(await startRequest).toEqual({ status: "ok" });
  expect(view(0).game!.startsAt - room.now()).toBe(LIVE_LEAD);
  await advance(1000);
  expect(view(0).game!.endsAt - room.now()).toBe(LIVE_LEAD + LIVE_DURATION - 1000);
  room.stop();
});

it("does not signal a confirmed start when recovery has used up the remaining playing window", async () => {
  const { room, records, direct, start, view, finish } = await setup();
  const original = records.start;
  records.start = async request => {
    const result = await original(request);
    return result.status === "ok" ? { ...result, remainingMs: LIVE_LEAD + LIVE_DURATION + LIVE_GRACE + 1000 } : result;
  };
  expect(await direct(start)).toEqual({ status: "closed" });
  expect(finish).toHaveBeenCalledExactlyOnceWith("lost");
  expect(view(0).game).toBeUndefined();
  expect(room.stopped).toBe(true);
});

it("reconciles a lost transition into collection instead of starting a second save", async () => {
  const { room, records, direct, start, result, view } = await setup();
  const original = records.collecting;
  records.collecting = vi.fn(async request => {
    await original(request);
    return { status: "unknown" as const };
  });
  records.publish = vi.fn(records.publish);
  await direct(start);
  await advance(keysClose + 10001);
  expect(view().phase).toBe("published");
  expect(records.collecting).toHaveBeenCalledOnce();
  expect(records.publish).toHaveBeenCalledOnce();
  expect(result().outcome).toBe("void");
  room.stop();
});

it("does not misclassify an ambiguous login TTL as a definitive refusal or hold up another screen", async () => {
  const { room, records, view } = await setup(false);
  await advance(10);
  const player = room.lobby.players[0], other = room.lobby.players[1];
  const near = player.socket!, sound = other.socket!;
  vi.mocked(near.send).mockClear();
  vi.mocked(sound.send).mockClear();
  const authorize = records.authorize;
  records.authorize = async request => {
    const result = await authorize(request);
    if (result.status !== "ok") return result;
    // Simulate a valid decision made right before the recipient's cutoff.
    const actor = request.targets.find(x => x.id === "1");
    if (actor?.session) actor.session = { key: actor.session.key, expires: result.now + 1 };
    await new Promise(resolve => setTimeout(resolve, 2));
    return result;
  };
  room.changed();
  await advance(5);
  expect(near.send).not.toHaveBeenCalled();
  expect(sound.send).toHaveBeenCalledOnce();
  expect(view().roster[0].connected).toBe(true);
  records.authorize = authorize;
  await advance(501);
  expect(near.send).toHaveBeenCalledOnce();
  expect(view().roster[0].connected).toBe(true);
  room.stop();
});

it("preserves first arrival when duplicate request bodies finish parsing in reverse order", async () => {
  const { room, direct, start, make, view, logins, control } = await setup(false);
  await direct(start);
  expect(await direct({ ...control, action: "close", phase: "playing", operationId: start.operationId })).toMatchObject({ reason: "conflict" });
  const first = make(0, 2);
  const later = { ...make(0, 6), operationId: first.operationId };
  await advance(keysClose);
  const round = room.progress.round!;
  const firstClaim = round.pin(arrivalOf(first), Date.now());
  const laterClaim = round.pin(arrivalOf(later), Date.now() + 1);
  expect(await round.submit(later, logins[0], Date.now() + 1, laterClaim)).toMatchObject({ status: "pending" });
  expect(await round.submit(first, logins[0], Date.now(), firstClaim)).toMatchObject({ receipt: "accepted" });
  await advance(5001);
  expect(view().result).toMatchObject({ outcome: "blue", values: { blue: 20, white: 0 } });
  room.stop();
});

it("rejects a playing-phase close after delayed authorization and after late delivery past publication", async () => {
  const { room, direct, start, records, control, view, result, make, submit } = await setup();
  await direct(start);
  const submissions = [make(0), make(1, 0), make(2), make(3, 0)];
  await advance(keysClose - 100);
  const authorize = records.authorize;
  let delay = true;
  records.authorize = async request => {
    const grant = await authorize(request);
    if (delay && request.targets.length === 1 && request.targets[0].role === "director") {
      delay = false;
      await new Promise(resolve => setTimeout(resolve, 2500));
    }
    return grant;
  };
  const command = { ...control, action: "close" as const, phase: "playing" as const, operationId: id() };
  const delayed = direct(command);
  await advance(100);
  for (const cmd of submissions) await submit(cmd);
  await advance(2401);
  expect(delay).toBe(false);
  expect(view().phase).toBe("published");
  expect(await delayed).toMatchObject({ status: "denied" });
  expect(await direct({ ...command, operationId: id() })).toMatchObject({ status: "denied" });
  expect(room.stopped).toBe(false);
  expect(await direct({ ...command, phase: "published", operationId: id() })).toEqual({ status: "closed" });
  expect(result().outcome).toBe("completed");
});

it("fences missing start and close IDs without executing the operation or disclosing another operation", async () => {
  const { room, direct, start, control, state } = await setup();
  const early = { ...control, action: "operation-status" as const, operation: "start" as const,
    operationId: start.operationId };
  expect(await direct(early)).toMatchObject({ status: "denied", reason: "changed" });
  expect(await direct(start)).toMatchObject({ status: "denied" });
  const close = { ...control, action: "close" as const, phase: "lobby" as const, operationId: id() };
  expect(await direct({ ...close, action: "operation-status", operation: "close" })).toMatchObject({ status: "denied" });
  expect(await direct(close)).toMatchObject({ status: "denied" });
  expect((await state()).phase).toBe("lobby");
  const fresh = id();
  expect(await direct({ ...early, operationId: fresh, controlProof: id() })).toMatchObject({ status: "denied" });
  expect(await direct({ ...start, operationId: fresh })).toEqual({ status: "ok" });
  expect(await direct({ ...early, operationId: fresh })).toEqual({ status: "ok" });
  expect(await direct({ ...early, operationId: fresh, operation: "close", phase: "playing" }))
    .toMatchObject({ status: "denied", reason: "conflict" });
  room.stop();
});

it.each(["abort", "retry"] as const)("fences an early %s status and the competing choice exactly once", async operation => {
  const { room, direct, start, view, records, result, control, state } = await setup();
  records.publish = async () => ({ status: "unknown" });
  await direct(start);
  await advance(keysClose + 10001);
  const choice = view().choice!;
  const request = { ...control, operationId: id(), choice };
  const status = { ...request, action: "operation-status" as const, operation };
  const fence = records.fence;
  records.fence = async step => { await fence(step); return { status: "unknown" }; };
  expect(await direct(status)).toMatchObject({ status: "pending" });
  expect((await state()).choice).toBe(choice + 1);
  records.fence = fence;
  expect(await direct(status)).toMatchObject({ status: "denied", reason: "changed" });
  expect(await direct(status)).toMatchObject({ status: "denied" });
  expect(view().choice).toBe(choice + 1);
  expect(await direct({ ...request, action: operation, confirmed: true })).toMatchObject({ status: "denied" });
  expect(await direct({ ...request, operationId: id(), action: operation === "abort" ? "retry" : "abort", confirmed: true }))
    .toMatchObject({ status: "denied" });
  expect(result().outcome).toBeNull();
  room.stop();
});

it.each(["player", "director", "silence", "revoked"] as const)(
  "fences an in-flight start when a %s disconnect commits first", async cause => {
    const { room, records, direct, start, state, view, logins } = await setup();
    const actor = cause === "director" ? room.lobby.holder : room.lobby.players[1];
    if (cause === "silence") {
      actor.seenUntil = time + 10_000;
      await advance(9999);
      expect(view().canStart).toBe(true);
    }
    const original = records.start;
    let resume!: () => void;
    const blocked = new Promise<void>(resolve => { resume = resolve; });
    records.start = vi.fn(async step => { await blocked; return original(step); });
    const disconnect = records.disconnected;
    records.disconnected = vi.fn(disconnect);
    const pending = direct(start);
    await advance(0);
    expect(records.start).toHaveBeenCalledOnce();
    if (cause === "silence") await advance(1);
    else if (cause === "revoked") room.revoke(logins[1].session.key);
    else room.sockets.drop(actor);
    await advance(0);
    expect(records.disconnected).toHaveBeenCalledOnce();
    resume();
    expect(await pending).toMatchObject({ status: "denied" });
    expect((await state()).phase).toBe("lobby");
    expect(view().game).toBeUndefined();
    expect(actor.confirmed).toBe(false);
    if (actor.kind === "player") expect(actor.inputProof).toBeUndefined();
    room.stop();
  });

it("keeps a committed start and its original input proof if the player disconnects before its reply", async () => {
  const { room, records, direct, start, state, view, seats } = await setup();
  const original = records.start;
  let resume!: () => void;
  const blocked = new Promise<void>(resolve => { resume = resolve; });
  records.start = async step => { const result = await original(step); await blocked; return result; };
  const pending = direct(start);
  await advance(0);
  expect((await state()).phase).toBe("playing");
  const player = room.lobby.players[1];
  room.sockets.drop(player);
  await advance(1);
  const game = view(1).game!;
  expect(game.roundId).toBeDefined();
  resume();
  expect(await pending).toEqual({ status: "ok" });
  await advance(20_000);
  expect(view(1).game?.roundId).toBe(game.roundId);
  expect(room.lobby.players).toHaveLength(4);
  expect(player.inputProof).toBe(seats[1].inputProof);
  room.stop();
});

it.each(["disconnect", "revocation", "silence"] as const)(
  "keeps a lobby seat for exactly 10s from %s and resets every confirmation on removal", async cause => {
    const { room, logins, view, seats } = await setup();
    const player = room.lobby.players[1];
    const revision = view().revision;
    if (cause === "revocation") room.revoke(logins[1].session.key);
    else if (cause === "silence") {
      player.seenUntil = time + 10_000;
      await advance(9999);
      expect(view().canStart).toBe(true);
      await advance(1);
    } else room.sockets.drop(player);
    expect(view().canStart).toBe(false);
    await advance(9999);
    expect(room.lobby.resolve(seats[1])).toBe(player);
    expect(view().revision).toBe(revision);
    expect(view().hostConfirmed).toBe(true);
    expect(view().roster.filter(p => p.confirmed)).toHaveLength(3);
    if (cause === "revocation") room.revoke(logins[1].session.key);
    await advance(1);
    expect(room.lobby.resolve(seats[1])).toBeUndefined();
    expect(view().revision).toBe(revision + 1);
    expect(view().roster).toHaveLength(3);
    expect(room.lobby.actors().every(actor => !actor.confirmed)).toBe(true);
    expect(room.lobby.players.every(actor => !actor.inputProof)).toBe(true);
    room.stop();
  });

it("reserves a new seat for 30s before its first connection", async () => {
  const { room, view } = await setup(false, false);
  room.lobby.remove(room.lobby.players[1]);
  const added = room.lobby.add({ ...scope, action: "apply", name: "新規", team: "blue",
    accepted: true, operationId: id(), screenProof: id(), returnProof: id(), noticeVersion: 1, receipt: id() }, null);
  if ("status" in added) throw new Error("missing player");
  room.changed();
  await advance(29_999);
  expect(view().roster).toHaveLength(4);
  await advance(1);
  expect(view().roster).toHaveLength(3);
  expect(room.lobby.accepts(added)).toBe(false);
  room.stop();
});

it("never changes an already confirmed input proof on duplicate readiness", async () => {
  const { room, direct, start, seats, make, submit } = await setup();
  const confirm = { ...seats[0], inputProof: seats[0].inputProof!, action: "confirm" as const, revision: start.revision };
  expect(await direct(confirm)).toEqual({ status: "ok" });
  expect(await direct({ ...confirm, inputProof: id() })).toMatchObject({ status: "denied" });
  expect(await direct(start)).toEqual({ status: "ok" });
  const score = make(0);
  await advance(keysClose);
  expect(await submit(score)).toMatchObject({ receipt: "accepted" });
  room.stop();
});

it("enforces socket and seat cutoffs while an unrelated D1 maintenance read is outstanding", async () => {
  const { room, records } = await setup();
  const player = room.lobby.players[1];
  player.seenUntil = time + 7000;
  const inspect = records.inspect;
  records.inspect = async request => {
    if (Date.now() === time + 5000 || Date.now() === time + 15_000) {
      await new Promise(resolve => setTimeout(resolve, 4000));
    }
    return inspect(request);
  };
  await advance(6999);
  expect(player.socket).toBeDefined();
  await advance(1);
  expect(player.socket).toBeUndefined();
  await advance(9999);
  expect(room.lobby.accepts(player)).toBe(true);
  await advance(1);
  expect(room.lobby.accepts(player)).toBe(false);
  room.stop();
});

it.each([true, false])("restores a new page while the start result is unknown (committed = %s)", async committed => {
  const { direct, start, records, room, control, seats, logins, view, submit, make } = await setup(false);
  const original = records.start;
  const fence = records.fence;
  const disconnected = records.disconnected;
  let release!: () => void;
  const delay = new Promise<void>(resolve => { release = resolve; });
  records.start = async request => {
    if (committed) expect((await original(request)).status).toBe("ok");
    return { status: "unknown" };
  };
  records.fence = async () => ({ status: "unknown" });
  records.disconnected = async request => {
    const reply = await disconnected(request);
    await delay;
    return reply;
  };
  expect(await direct(start)).toMatchObject({ status: "pending" });
  const player = room.lobby.players[1];
  room.sockets.drop(player);
  const restore = { ...scope, action: "return" as const, operationId: id(), returnProof: player.returnProof,
    screenProof: id(), nextReturnProof: id() };
  const playerCommand = (command: Command) => room.run({ command, identity: logins[1] });
  expect(await playerCommand(restore)).toMatchObject({ status: "seated", seatVersion: 2 });
  const seat: Seat = { ...seats[1], screenProof: restore.screenProof, returnProof: restore.nextReturnProof,
    seatVersion: 2, inputProof: undefined };
  expect(await playerCommand({ ...seat, action: "ticket" })).toMatchObject({ status: "ticket" });
  const send = vi.fn();
  player.socket = { send, close: vi.fn() } as unknown as WebSocket;
  player.seenUntil = time + 200_000;
  player.releaseAt = undefined;
  records.fence = fence;
  records.start = original;
  const result = await direct({ ...control, action: "operation-status", operation: "start", operationId: start.operationId });
  release();
  await advance(2);
  if (committed) {
    expect(result).toEqual({ status: "ok" });
    expect(view(0).game?.words).toBeDefined();
    expect(view(1).game?.words).toBeUndefined();
    expect(view(1).game?.order).toBeUndefined();
    expect(send).toHaveBeenCalled();
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/words|order/);
    const forged = { ...make(0), ...seat, inputProof: seats[1].inputProof! };
    await advance(keysClose);
    expect(await submit(forged)).toMatchObject({ status: "denied" });
  } else {
    expect(result).toMatchObject({ status: "denied" });
    expect(view().phase).toBe("lobby");
    expect(view().canStart).toBe(false);
    expect(view(1).roster.find(p => p.self)?.confirmed).toBe(false);
    expect(await playerCommand({ ...seat, action: "confirm", revision: start.revision, inputProof: id() }))
      .toEqual({ status: "ok" });
    expect(view().canStart).toBe(true);
    expect(await direct({ ...start, operationId: id() })).toEqual({ status: "ok" });
    expect(view(1).game?.words).toBeDefined();
  }
  room.stop();
});

it.each(["write", "authorize"])("recovers the winning handoff after a lost %s reply and a competing stale takeover", async lost => {
  const { room, records, direct, state, control } = await setup();
  const takeover = records.takeover;
  const authorize = records.authorize;
  if (lost === "write") {
    records.takeover = async request => {
      expect((await takeover(request)).status).toBe("ok");
      return { status: "unknown" };
    };
  } else records.authorize = async () => ({ status: "unknown" });
  const first = { ...scope, action: "takeover" as const, controlGeneration: 1, operationId: id(), controlProof: id() };
  expect(await direct(first)).toMatchObject({ status: "pending" });
  records.takeover = takeover;
  records.authorize = authorize;
  expect((await state()).controlGeneration).toBe(2);
  expect(await direct({ ...first, operationId: id(), controlProof: id() })).toMatchObject({ status: "denied" });
  await room.check();
  expect(await direct({ ...first, action: "takeover-status", controlProof: id() })).toMatchObject({ status: "denied" });
  const recovered = await direct({ ...first, action: "takeover-status" });
  expect(recovered).toEqual({ status: "opened", ...scope, controlGeneration: 2 });
  expect(await direct({ ...first, action: "takeover-status" })).toEqual(recovered);
  expect(await direct({ ...control, action: "ticket" })).toMatchObject({ status: "denied" });
  expect(await direct({ ...control, action: "ticket", controlGeneration: 2, controlProof: first.controlProof }))
    .toMatchObject({ status: "ticket" });
  room.stop();
});

it("ignores a stale poll crossing the first and second save failures and continues director heartbeats", async () => {
  const { room, records, direct, start, control, view, state } = await setup();
  records.publish = async () => ({ status: "unknown" });
  records.heartbeat = vi.fn(records.heartbeat);
  await direct(start);
  for (const attempt of [1, 2]) {
    if (attempt === 2) {
      expect(await direct({ ...control, action: "retry", confirmed: true, choice: 1, operationId: id() }))
        .toEqual({ status: "ok" });
    }
    await advance(attempt === 1 ? keysClose + 9999 : 4999);
    expect(view().phase).toBe("checking");
    const inspect = records.inspect;
    let release!: () => void;
    const delay = new Promise<void>(resolve => { release = resolve; });
    let captured = false;
    records.inspect = async request => {
      records.inspect = inspect;
      const old = await inspect(request);
      captured = old.status === "ok" && old.phase === "saving" && old.choice === attempt - 1;
      await delay;
      return old;
    };
    const pending = room.check();
    await advance(2);
    expect(captured).toBe(true);
    expect(view().phase).toBe("failed");
    const current = await state();
    expect(current.choice).toBe(attempt);
    release();
    await pending;
    expect(view().choice).toBe(attempt);
    expect(room.snapshot.attempt).toBe(attempt);
    expect(room.snapshot.absentAt).toBe(current.absentAt);
    const { holder } = room.lobby;
    room.ping(holder, holder.socket!, attempt, Date.now());
    await advance(1);
    expect(records.heartbeat).toHaveBeenCalledTimes(attempt);
    expect(room.snapshot.absentAt!).toBeGreaterThan(current.absentAt!);
  }
  room.stop();
});

it("does not offer a replacement login while a signed invitation check is inconclusive", async () => {
  const { room, records, logins } = await setup(false);
  records.register = async () => ({ status: "unknown" });
  expect(await room.run({ command: { action: "invite", invite: room.lobby.invite, screenProof: id() }, identity: logins[1] }))
    .toMatchObject({ status: "pending" });
  room.stop();
});

it.each([
  { action: "start", dual: false }, { action: "start", dual: true },
  { action: "retry", dual: false }, { action: "retry", dual: true },
])("continues a committed $action once if the director login expires inside its D1 batch (dual=$dual)",
  async ({ action, dual }) => {
    const { room, records, owner, direct, start, control, state, view, make, submit, result } =
      await setup(dual, true, action === "start" ? 1 : keysClose + 10_002);
    const publish = records.publish;
    if (action === "retry") {
      records.publish = async () => ({ status: "unknown" });
      expect(await direct(start)).toEqual({ status: "ok" });
      const score = make(1);
      await advance(keysClose);
      expect(await submit(score)).toMatchObject({ receipt: "accepted" });
      await advance(10_001);
      expect(view().phase).toBe("failed");
    }
    // Move the D1 clock between the successful write and the batch's
    // last SELECT. The client and the room clock stay unchanged.
    expect((await state()).now).toBe(owner.session.expires - 1);
    database.exec(`CREATE TEMP TRIGGER tick_after_decision AFTER UPDATE OF phase ON tournament_rooms
      WHEN (OLD.phase='lobby' AND NEW.phase='playing') OR (OLD.phase='failed' AND NEW.phase='saving')
      BEGIN SELECT advance_one_ms(); END;`);
    records.start = vi.fn(records.start);
    records.retry = vi.fn(records.retry);
    records.publish = vi.fn(publish);
    const old = [room.lobby.holder.socket!, ...(dual ? [room.lobby.players[0].socket!] : [])];
    old.forEach(socket => vi.mocked(socket.send).mockClear());
    const request = action === "start" ? start : { ...control, action: "retry" as const, operationId: id(),
      choice: view().choice!, confirmed: true as const };
    const response = await direct(request);
    const committed = await state();
    expect(committed.now).toBe(owner.session.expires);
    expect(committed.progressOperation).toBe(request.operationId);
    expect(committed.phase).toBe(action === "start" ? "playing" : "saving");
    expect(view(1).phase).toBe(committed.phase);
    expect(response).toMatchObject({ status: "denied", reason: "login-required" });
    const round = view(1).game!.roundId;
    expect(await direct(request)).toMatchObject({ status: "denied" });
    if (action === "start") {
      const score = make(1);
      await advance(keysClose);
      expect(await submit(score)).toMatchObject({ receipt: "accepted" });
      await advance(5001);
    } else await advance(2);
    expect(view(1).game?.roundId).toBe(round);
    expect(view(1).phase).toBe("published");
    expect(view(1).result).toMatchObject({ values: { blue: 30, white: 0 } });
    expect(result().outcome).toBe("completed");
    expect(records.start).toHaveBeenCalledTimes(action === "start" ? 1 : 0);
    expect(records.retry).toHaveBeenCalledTimes(action === "retry" ? 1 : 0);
    expect(records.publish).toHaveBeenCalledOnce();
    for (const socket of old) {
      expect(socket.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "signed-out" }));
      expect(socket.close).toHaveBeenCalledOnce();
    }
    room.stop();
  });

async function reconnectDirector({ room, direct, control }: Awaited<ReturnType<typeof setup>>) {
  expect(await direct({ ...control, action: "ticket" })).toMatchObject({ status: "ticket" });
  const { holder } = room.lobby;
  holder.ticket = undefined;
  holder.socket = { send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
  holder.seenUntil = Date.now() + 10_000;
  room.lobby.connectionVersion++;
}

it("waits for the original director socket before resolving a missing start, even during a quota check", async () => {
  const context = await setup(false);
  const { room, lease, direct, control, start, records, state, view } = context;
  const { holder } = room.lobby;
  records.start = vi.fn(records.start);
  records.close = vi.fn(records.close);
  records.fence = vi.fn(records.fence);
  const lookup = { ...control, action: "operation-status" as const, operation: "start" as const,
    operationId: start.operationId };
  const waiting = { status: "pending", retryMs: 1000 };
  lease.available = false;
  expect(await room.progress.manual(start, holder)).toEqual(waiting);
  lease.available = true;
  holder.seenUntil = time + 10_000;
  await advance(10_001);
  expect(holder.socket).toBeUndefined();
  expect(await direct(lookup)).toEqual(waiting);
  expect(await direct(start)).toEqual(waiting);
  expect(await direct({ ...control, action: "close", phase: "lobby", operationId: id() })).toEqual(waiting);
  expect(await direct({ ...control, action: "confirm", revision: start.revision })).toEqual(waiting);
  expect(await direct({ ...control, action: "remove", revision: start.revision, seatNumber: 1 })).toEqual(waiting);
  expect(await direct({ ...control, action: "self", screenProof: id() })).toEqual(waiting);
  expect(await direct({ ...lookup, controlProof: id() })).toMatchObject({ reason: "replaced" });
  expect(await room.run({ command: lookup, identity: null })).toMatchObject({ reason: "login-required" });
  expect((await state()).phase).toBe("lobby");
  expect(view().hostConfirmed).toBe(false);
  expect(view().roster).toHaveLength(4);
  expect(records.start).not.toHaveBeenCalled();
  expect(records.close).not.toHaveBeenCalled();
  expect(records.fence).not.toHaveBeenCalled();
  await reconnectDirector(context);
  expect(await direct(lookup)).toMatchObject({ status: "denied", reason: "changed" });
  expect(await direct({ ...control, action: "confirm", revision: start.revision })).toEqual({ status: "ok" });
  expect(await direct(start)).toMatchObject({ status: "denied", reason: "changed" });
  expect(await direct({ ...start, operationId: id() })).toEqual({ status: "ok" });
  expect(records.start).toHaveBeenCalledOnce();
  room.stop();
});

it.each(["start", "retry"] as const)("resolves a committed %s after losing only the director socket", async operation => {
  const context = await setup(false);
  const { room, records, direct, start, view, state, control } = context;
  const { holder } = room.lobby;
  const old = holder.socket!;
  const publish = records.publish;
  if (operation === "retry") {
    records.publish = async () => ({ status: "unknown" });
    expect(await direct(start)).toEqual({ status: "ok" });
    await advance(keysClose + 10_001);
    expect(view().phase).toBe("failed");
  }
  records.publish = vi.fn(publish);
  const commitStart = records.start, commitRetry = records.retry;
  records.start = vi.fn(async command => {
    const result = await commitStart(command);
    room.sockets.drop(holder);
    return result;
  });
  records.retry = vi.fn(async command => {
    const result = await commitRetry(command);
    room.sockets.drop(holder);
    return result;
  });
  const choice = view().choice;
  const request = operation === "start" ? start :
    { ...control, action: "retry" as const, operationId: id(), choice: choice!, confirmed: true as const };
  const query = { ...control, action: "operation-status" as const, operationId: request.operationId };
  const lookup: Command = request.action === "start" ? { ...query, operation: "start" } :
    { ...query, operation: "retry", choice: request.choice };
  vi.mocked(old.send).mockClear();
  const waiting = { status: "pending", retryMs: 1000 };
  expect(await direct(request)).toEqual(waiting);
  expect((await state()).progressOperation).toBe(request.operationId);
  const { roundId, startsAt } = view(0).game!;
  expect(await direct(lookup)).toEqual(waiting);
  await advance(10_001);
  expect(await direct(lookup)).toEqual(waiting);
  expect(old.send).not.toHaveBeenCalled();
  await reconnectDirector(context);
  expect(await direct(lookup)).toEqual({ status: "ok" });
  expect(await direct(lookup)).toEqual({ status: "ok" });
  expect(view(0).game).toMatchObject({ roundId, startsAt });
  expect(view().phase).toBe(operation === "start" ? "playing" : "published");
  expect(records[operation]).toHaveBeenCalledOnce();
  expect(records.publish).toHaveBeenCalledTimes(operation === "retry" ? 1 : 0);
  room.stop();
  expect(await direct(lookup)).toEqual({ status: "closed" });
});

it.each(["revoke", "takeover"] as const)("still rejects the disconnected director after %s", async reason => {
  const { room, direct, start, owner, control } = await setup(false);
  await direct(start);
  room.sockets.drop(room.lobby.holder);
  const lookup = { ...control, action: "operation-status" as const, operation: "start" as const,
    operationId: start.operationId };
  expect(await direct(lookup)).toMatchObject({ status: "pending" });
  if (reason === "revoke") room.revoke(owner.session.key);
  else expect(await direct({ ...scope, action: "takeover", operationId: id(), controlGeneration: 1, controlProof: id() }))
    .toMatchObject({ status: "opened", controlGeneration: 2 });
  const refusal = { status: "denied", reason: reason === "takeover" ? "replaced" : "login-required" };
  expect(await direct(lookup)).toEqual(refusal);
  expect(await direct({ ...control, action: "ticket" })).toEqual(refusal);
  room.stop();
});

async function timedApplication(required: boolean | "self" = true, connected = false) {
  const context = await setup(false, required !== false);
  const { room, logins } = context;
  room.lobby.remove(room.lobby.players[0]);
  const identity = required === "self" ? context.owner : required ? logins[0] : null;
  const send = (command: Command) => room.run({ command, identity });
  const prepare = async () => {
    const screenProof = id();
    const invitation = await send(required === "self" ? { ...context.control, action: "self", screenProof } :
      { action: "invite", invite: room.lobby.invite, screenProof });
    if (invitation.status !== "admitted") throw new Error("missing receipt");
    const receipt = { ...scope, screenProof, receipt: invitation.receipt };
    const info = { ...receipt, action: "info" as const };
    expect((await send(info)).status).toBe("info");
    const proof = { ...receipt, operationId: id(), returnProof: id() };
    const apply = { ...proof, action: "apply" as const, team: "blue" as const, name: "再確認",
      noticeVersion: 1, accepted: true as const };
    return { apply, info, check: { ...proof, action: "apply-status" as const } };
  };
  const { apply, info, check } = await prepare();
  const unused = await prepare();
  const at = (ms: number) => vi.setSystemTime(time + ms);
  const enter = async () => {
    const response = await send(apply);
    if (response.status !== "seated") throw new Error("seat missing");
    return response;
  };
  const early = connected && await enter();
  if (early) {
    const player = room.lobby.players.at(-1)!;
    player.socket = { send: vi.fn(), close: vi.fn() } as unknown as WebSocket;
    player.releaseAt = undefined;
  }
  // Keep existing sockets and the director's D1 presence alive while the
  // applicant reads the notice; the new seat's deadline stays unmodified.
  for (const actor of room.lobby.actors()) actor.seenUntil = time + 400_000;
  for (const ms of [100_000, 200_000, 299_999]) {
    at(ms);
    const { holder } = room.lobby;
    room.ping(holder, holder.socket!, Date.now(), Date.now());
    await advance(0);
  }
  const seated = early || await enter();
  return { ...context, at, send, seated, check, info, apply, unused, player: room.lobby.players.at(-1)! };
}

it.each([true, false, "self"] as const)("retains only the accepted application status during its first connection window (%s)",
  async required => {
    const { room, owner, logins, send, seated, check, info, apply, unused, at, player } = await timedApplication(required);
    expect(player.releaseAt).toBe(time + 329_999);
    at(300_000);
    expect(await send(apply)).toMatchObject({ reason: "expired" });
    expect(await send(check)).toEqual(seated);
    expect((await send({ ...scope, action: "ticket", role: "player", screenProof: check.screenProof,
      returnProof: check.returnProof, seatNumber: seated.seatNumber, seatVersion: seated.seatVersion })).status).toBe("ticket");
    expect(await send(unused.apply)).toMatchObject({ reason: "expired" });
    expect(await send(info)).toMatchObject({ reason: "expired" });
    for (const wrong of [{ operationId: id() }, { returnProof: id() }, { screenProof: id() }]) {
      expect((await send({ ...check, ...wrong })).status).toBe("denied");
    }
    if (required) {
      expect(await room.run({ command: check, identity: logins[1] })).toMatchObject({ reason: "wrong-user" });
      const login = required === "self" ? owner : logins[0];
      const otherSession = { ...login, session: { ...login.session, key: id() } };
      expect(await room.run({ command: check, identity: otherSession })).toMatchObject({ reason: "login-required" });
      expect(await room.run({ command: check, identity: null })).toMatchObject({ reason: "login-required" });
    }
    at(329_998);
    expect(await send(check)).toEqual(seated);
    expect(player.releaseAt).toBe(time + 329_999);
    at(329_999);
    expect(await send(check)).toMatchObject({ reason: "expired" });
    expect(room.lobby.accepts(player)).toBe(false);
    expect(room.lobby.players).toHaveLength(3);
    room.stop();
  });

it.each(["cancelled", "revoked", "rotated"] as const)(
  "never revives a %s seat through a delayed application status", async reason => {
    const { room, send, seated, check, at, player, logins } = await timedApplication();
    at(300_001);
    expect(await send(check)).toEqual(seated);
    if (reason === "cancelled") room.lobby.remove(player);
    if (reason === "revoked") {
      database.prepare("UPDATE room_live_logins SET user_id=NULL WHERE login_key=?").run(logins[0].session.key);
    }
    if (reason === "rotated") {
      expect(await send({ ...scope, action: "return", operationId: id(), returnProof: check.returnProof,
        screenProof: id(), nextReturnProof: id() })).toMatchObject({ status: "seated", seatVersion: 2 });
    }
    expect((await send(check)).status).toBe("denied");
    at(329_998);
    expect((await send(check)).status).toBe("denied");
    room.stop();
  });

it("preserves the ordinary five-minute application status window without extending it on later disconnect", async () => {
  const { room, send, seated, check, at, player } = await timedApplication(true, true);
  expect(await send(check)).toEqual(seated);
  room.sockets.drop(player);
  at(300_000);
  expect(room.lobby.accepts(player)).toBe(true);
  expect(await send(check)).toMatchObject({ reason: "expired" });
  room.stop();
});

it("rejects a delayed application status if its final permission check crosses the first socket deadline", async () => {
  const { room, records, send, check, at, player } = await timedApplication();
  at(329_998);
  const authorize = records.authorize;
  records.authorize = async request => {
    const reply = await authorize(request);
    at(329_999);
    return reply;
  };
  expect(await send(check)).toMatchObject({ reason: "expired" });
  expect(room.lobby.accepts(player)).toBe(false);
  room.stop();
});

it.each(["write reply", "new director authorization", "older poll"])(
  "reports a handoff on a playing director ping before the %s, preserving the dual player's socket", async gap => {
    const { room, records, direct, start, make, submit, state } = await setup();
    await direct(start);
    await advance(10);
    const old = room.lobby.holder;
    const directorSocket = old.socket!;
    const player = room.lobby.players[0];
    const playerSocket = player.socket!;
    const score = make(0);
    const inspect = records.inspect;
    const read = vi.spyOn(records, "inspect");
    const grant = vi.spyOn(records, "authorize");
    room.ping(old, directorSocket, 1, Date.now());
    await advance(1);
    expect(read).not.toHaveBeenCalled();
    expect(grant).toHaveBeenCalledOnce();
    vi.mocked(directorSocket.send).mockClear();
    vi.mocked(playerSocket.send).mockClear();

    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    let resumePoll: (() => void) | undefined;
    if (gap === "older poll") {
      const stale = new Promise<void>(resolve => { resumePoll = resolve; });
      read.mockImplementationOnce(async query => {
        const before = await inspect(query);
        await stale;
        return before;
      });
      void room.check();
      await advance(0);
    }
    if (gap !== "new director authorization") {
      const write = records.takeover;
      records.takeover = async request => {
        const reply = await write(request);
        await gate;
        return reply;
      };
    } else {
      const authorize = records.authorize;
      records.authorize = async request => {
        if (request.targets[0].controlGeneration === 2) await gate;
        return authorize(request);
      };
    }
    const pending = direct({ ...scope, action: "takeover", operationId: id(), controlGeneration: 1, controlProof: id() });
    await advance(0);
    expect((await state()).controlGeneration).toBe(2);
    expect(room.lobby.holder).toBe(old);
    room.ping(old, directorSocket, 2, Date.now());
    await advance(0);
    resumePoll?.();
    await advance(2);
    expect(directorSocket.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "replaced" }));
    expect(directorSocket.close).toHaveBeenCalledOnce();
    expect(player.socket).toBe(playerSocket);
    resume();
    expect(await pending).toMatchObject({ status: "opened", controlGeneration: 2 });
    room.ping(player, playerSocket, 3, Date.now());
    await advance(2);
    expect(vi.mocked(playerSocket.send).mock.calls.some(([frame]) =>
      typeof frame === "string" && JSON.parse(frame).type === "pong")).toBe(true);
    expect(playerSocket.close).not.toHaveBeenCalled();
    await advance(keysClose);
    expect(await submit(score)).toMatchObject({ receipt: "accepted" });
    room.stop();
  });

it.each(["logout", "notice", "expiry"])("does not mistake a playing director's %s for a handoff", async cause => {
  const { db, room, owner, direct, start } = await setup(true, true, 2000);
  await direct(start);
  await advance(10);
  const director = room.lobby.holder;
  const socket = director.socket!;
  vi.mocked(socket.send).mockClear();
  if (cause === "expiry") vi.setSystemTime(time + 2000);
  if (cause === "logout") {
    // D1 retired the login, but the revocation notice has not arrived yet.
    await retireLiveLogin(db, owner.session);
  }
  room.ping(director, socket, 4, Date.now());
  if (cause === "notice") room.revoke(owner.session.key);
  await advance(10);
  expect(socket.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "signed-out" }));
  expect(socket.close).toHaveBeenCalledOnce();
  room.stop();
});

it("times out silently when neither ping authorization nor the generation can be confirmed", async () => {
  const { db, room, records, owner, direct, start } = await setup(false);
  await direct(start);
  await advance(10);
  const holder = room.lobby.holder;
  const socket = holder.socket!;
  vi.mocked(socket.send).mockClear();
  await retireLiveLogin(db, owner.session);
  records.inspect = async () => ({ status: "unknown" });
  records.authorize = async () => ({ status: "unknown" });
  holder.seenUntil = Date.now() + 10_000;
  room.ping(holder, socket, 5, Date.now());
  await advance(9999);
  expect(socket.close).not.toHaveBeenCalled();
  await advance(1);
  expect(socket.send).not.toHaveBeenCalled();
  expect(socket.close).toHaveBeenCalledOnce();
  room.stop();
});

it.each(["logout", "sweep", "handoff"].flatMap(cause =>
  ["poll", "broadcast", "ping"].map(channel => ({ cause, channel }))))(
  "reports $cause consistently on HTTP and $channel before any notification", async ({ channel, cause }) => {
    const handoff = cause === "handoff";
    const { db, room, records, owner, direct, start, state, view, control } = await setup(true, true, 2000);
    await direct(start);
    await advance(10);
    const director = room.lobby.holder;
    const socket = director.socket!;
    const dual = room.lobby.players[0].socket!;
    const other = room.lobby.players[1].socket!;
    for (const ws of [socket, dual, other]) vi.mocked(ws.send).mockClear();
    if (handoff) {
      expect((await records.takeover({ ...scope, ...owner, operationId: id(), controlGeneration: 1,
        proofHash: id() })).status).toBe("ok");
    } else if (cause === "sweep") {
      vi.setSystemTime(time + 2000);
      expect(await sweepTournaments(db, async () => "active")).toMatchObject({ checked: 1, closed: 0 });
    } else await retireLiveLogin(db, owner.session);
    expect(await state()).toMatchObject({ controlGeneration: 2, heldControlGeneration: handoff ? 2 : null });
    const read = vi.spyOn(records, "inspect");
    const expectRefusal = async () => {
      const refusal = { status: "denied", reason: handoff ? "replaced" : "login-required" };
      expect(await direct({ ...control, action: "ticket" })).toEqual(refusal);
      expect(await direct({ ...control, action: "close", phase: "playing", operationId: id() })).toEqual(refusal);
      expect(await direct({ ...control, action: "operation-status", operation: "start", operationId: start.operationId }))
        .toEqual(refusal);
    };
    await expectRefusal();
    if (channel === "poll") await room.check();
    if (channel === "broadcast") room.changed();
    if (channel === "ping") room.ping(director, socket, 6, Date.now());
    await advance(10);
    await expectRefusal();
    expect(read).toHaveBeenCalledTimes(channel === "poll" ? 1 : 0);
    expect(socket.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: handoff ? "replaced" : "signed-out" }));
    expect(socket.close).toHaveBeenCalledOnce();
    if (handoff) {
      expect(dual.close).not.toHaveBeenCalled();
      expect(room.lobby.players[0].socket).toBe(dual);
    } else {
      expect(dual.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "signed-out" }));
      expect(dual.close).toHaveBeenCalledOnce();
    }
    expect(other.close).not.toHaveBeenCalled();
    expect(view(1).phase).toBe("playing");
    expect(JSON.stringify(vi.mocked(other.send).mock.calls)).not.toContain("heldControlGeneration");
    room.stop();
  });
