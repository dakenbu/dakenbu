import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TEMP_LIFETIME, TEMP_START_WINDOW } from "../../shared/room-live";
import {
  DRAFT_LIFETIME, ERASE_WITHIN, RESERVATION_MS, RESULT_LIFETIME, TOURNAMENT_LIFETIME, type TotalResult,
} from "../../shared/tournament";
import { resultExample } from "../../shared/tournament/examples";
import { deleteAccountAndRooms, pruneLiveLogins, retireLiveLogin } from "../live/logins";
import { sqliteFixture } from "../live/storage.test-helper";
import { TournamentLedger } from "../live/tournament-ledger";
import { approvedOrganizer, isolatedD1, origin } from "./d1-fixture";
import { tournamentRecords } from "./index";
import {
  acknowledgeTournamentNotice, deleteTournament, expireTournaments,
  pendingTournamentNotices,
} from "./lifecycle";
import { endTournament, sweepTournaments } from "./maintenance";
import type { Director, Recipient } from "./ports";
import { FIRST_CHECK_MS, SAVE_CHECK_MS } from "./progress";
import { establishRecoveryAnchor, recoverySnapshot, transferRecovery, verifyRecovery } from "./recovery";
import { NOW } from "./sql";
import { restoreClosedTournaments } from "./restore";
import { readOwned } from "./queries";

let fixture: Awaited<ReturnType<typeof isolatedD1>>;
let db: D1Database;
const identity = (id: string, key = id) => ({ userId: id, session: { key, expires: origin + 14 * ERASE_WITHIN } });
const owner = identity("owner");
const addUser = (id: string) => db.prepare("INSERT INTO users(id,email,name,created_at) VALUES(?1,?1,?1,?2)").bind(id, origin).run();
const addDraft = (id: string, user = "owner", required = true, gen = 0) =>
  db.prepare(`INSERT INTO tournaments(id,owner_id,recovery_key,name,organizer_name,login_required,created_at,expires_at,generation)
    VALUES(?1,?2,'key-'||?1,'大会','主催',?3,?4,?5,?6)`).bind(id, user, Number(required), origin, origin + DRAFT_LIFETIME, gen).run();
const count = (table: string) => db.prepare("SELECT count(*) n FROM " + table).first<number>("n");
beforeAll(async () => {
  fixture = await isolatedD1();
  db = fixture.db;
}, 30_000);
afterAll(async () => { await fixture?.dispose(); });
beforeEach(async () => {
  await fixture.reset();
  await addUser("owner");
  await approvedOrganizer(db, "owner");
});

describe("D1 competition records", () => {
  it("uses SQLite's server clock at millisecond precision", async () => {
    const real = fixture.real;
    const times = await Promise.all(Array.from({ length: 4 }, () => real.prepare(
      `SELECT ${NOW} AS ms, CAST(strftime('%s','now')||substr(strftime('%f','now'),4) AS INTEGER) AS exact`,
    ).first<{ ms: number; exact: number }>()));
    expect(times.every(t => t!.ms === t!.exact && t!.ms > 1_700_000_000_000)).toBe(true);
  });

  it("rolls back invalidation, notices and the recovery cursor together", async () => {
    await addDraft("one", "owner", true, 1);
    await addDraft("two", "owner", true, 2);
    await expect(deleteAccountAndRooms(faultyDatabase(), "owner", [], owner.session)).rejects.toThrow();
    expect(await count("account_withdrawal_guard")).toBe(0);
    expect(await count("tournaments")).toBe(2);
    expect(await pendingTournamentNotices(db)).toEqual([]);
    expect(await count("tournament_recovery_outbox")).toBe(0);
    await deleteAccountAndRooms(db, "owner", [], owner.session);
    expect(await count("tournaments")).toBe(0);
    expect(await count("tournament_recovery_outbox")).toBe(2);
    expect(await db.prepare("SELECT seq FROM tournament_recovery_cursor").first("seq")).toBe(2);
    const notices = await pendingTournamentNotices(db);
    expect(notices).toHaveLength(2);
    await acknowledgeTournamentNotice(db, notices[0]);
    await acknowledgeTournamentNotice(db, notices[0]);
    expect(await pendingTournamentNotices(db)).toHaveLength(1);
  });

  it("does nothing if another owned room was opened while the withdrawal was pending", async () => {
    await addDraft("t", "owner", true, 1);
    await db.prepare(`INSERT INTO rooms(id,owner_id,slug,name,passcode_hash,notify_config_json,created_at)
      VALUES ('other','owner','local','local','test','{}',0)`).run();
    expect(await deleteAccountAndRooms(db, "owner", [], owner.session)).toBeNull();
    expect(await count("tournaments")).toBe(1);
    expect(await count("tournament_recovery_outbox")).toBe(0);
    expect(await pendingTournamentNotices(db)).toEqual([]);
  });

  it("deletes only the authenticated owner's tournament and redacts an untransferred tail", async () => {
    await addUser("other");
    await addDraft("a");
    await addDraft("b", "other");
    expect(await deleteTournament(db, "b", owner)).toBe(false);
    expect(await deleteTournament(db, "a", owner)).toBe(true);
    expect(await deleteTournament(db, "a", owner)).toBe(false);
    expect(await count("tournaments")).toBe(1);
    await fixture.clock(origin + ERASE_WITHIN - 1);
    await expireTournaments(db);
    expect(await db.prepare("SELECT kind FROM tournament_recovery_outbox").first("kind")).toBe("delete");
    await fixture.clock(origin + ERASE_WITHIN);
    await expireTournaments(db);
    expect(await db.prepare("SELECT * FROM tournament_recovery_outbox").first()).toEqual({
      seq: 1, kind: "gap", recovery_key: null, at: origin + ERASE_WITHIN, expires_at: null, erase_by: null,
    });
  });
});

const room = { tournamentId: "t", matchId: "m", generation: 1 };
const director: Director = { ...owner, proofHash: "proof-1", controlGeneration: 1 };
const opening = { ...room, ...owner, proofHash: director.proofHash, operationId: "open-1", quotaConfirmed: true as const };
const reservation = { ...opening, previousGeneration: 0, version: 1, matchVersion: 1 };
const addMatch = (id: string, minutes = 10, tournamentId = room.tournamentId) =>
  db.prepare(`INSERT INTO tournament_matches(id,tournament_id,position,settings_json,signup_ms,player_count)
    VALUES(?1,?2,1,?3,?4,4)`).bind(id, tournamentId, JSON.stringify({
      name: "試合", packId: "preset-ja-daily", passcodeRequired: false,
      config: { mode: "total", teamSize: 2, signupMinutes: minutes },
    }), minutes * 60_000).run();
async function prepareRoom(required = true, minutes = 10) {
  await addDraft(room.tournamentId, "owner", required);
  await addMatch(room.matchId, minutes);
  return tournamentRecords(db);
}
async function openRoom(required = true, minutes = 10) {
  const records = await prepareRoom(required, minutes);
  expect(await records.reserve(reservation)).toMatchObject({ status: "ok", phase: "opening" });
  expect(await records.confirm(opening)).toMatchObject({ status: "ok", phase: "lobby" });
  return records;
}
const logout = (key: string) => retireLiveLogin(db, identity(key).session);

describe("reservation, connection and director guards", () => {
  it("reserves one room, commits S exactly once and answers a lost response from the primary", async () => {
    const records = await prepareRoom();
    await addMatch("m2");
    const pair = await Promise.all([records.reserve(reservation), records.reserve({
      ...reservation, matchId: "m2", operationId: "other",
    })]);
    expect(pair.map(x => x.status).sort()).toEqual(["denied", "ok"]);
    const winner = pair[0].status === "ok" ? opening : { ...opening, matchId: "m2", operationId: "other" };
    expect(await count("tournament_recovery_outbox")).toBe(0);
    const openedAt = origin + RESERVATION_MS - 1;
    await fixture.clock(openedAt);
    await records.confirm(winner); // Deliberately drop just the reply.
    await fixture.clock(openedAt + 1);
    expect(await records.confirm(winner)).toMatchObject({
      status: "ok", phase: "lobby", openedAt, expiresAt: openedAt + RESULT_LIFETIME,
      absentAt: openedAt + 120_000, generation: 1,
    });
    expect(await records.inspect({ tournamentId: room.tournamentId, generation: 1 })).toMatchObject({
      status: "ok", matchId: winner.matchId, openedAt,
    });
    expect(await count("tournament_recovery_outbox")).toBe(1);
    expect(await records.cancel(winner)).toEqual({ status: "denied" });
    expect(await count("tournament_rooms")).toBe(1);
  });

  it("never gives a stale reservation to the next operation", async () => {
    const records = await prepareRoom();
    expect(await records.reserve({ ...reservation, version: 0 })).toEqual({ status: "denied" });
    expect(await records.reserve({ ...reservation, matchVersion: 2 })).toEqual({ status: "denied" });
    expect(await records.reserve(reservation)).toMatchObject({ status: "ok" });
    await fixture.clock(origin + RESERVATION_MS);
    expect(await records.confirm(opening)).toEqual({ status: "denied" });
    expect(await records.cancel(opening)).toEqual({ status: "ok" });
    expect(await records.reserve(reservation)).toEqual({ status: "denied" });
    expect(await records.reserve({ ...reservation, operationId: "next", previousGeneration: 1 }))
      .toMatchObject({ status: "ok", generation: 2 });
    expect(await records.confirm(opening)).toEqual({ status: "denied" });
    expect(await count("tournament_recovery_outbox")).toBe(0);
  });

  it("allows a single new director and revokes only a logged-out login even when notification is lost", async () => {
    const records = await openRoom();
    await addUser("player");
    const player = identity("player");
    expect(await records.register({ ...room, ...player })).toMatchObject({ status: "ok" });
    const next = { ...room, ...identity("owner", "next"), controlGeneration: 1, operationId: "take", proofHash: "other" };
    expect(await records.takeover(next)).toMatchObject({ status: "ok", controlGeneration: 2 });
    expect(await records.takeover(next)).toMatchObject({ status: "ok", controlGeneration: 2 });
    const targets: Recipient[] = [
      { id: "old", role: "director", ...director },
      { id: "new", role: "director", ...next, controlGeneration: 2 },
      { id: "player", role: "player", ...player },
      { id: "invalid", role: "guest" },
    ];
    const auth = (sequence: number) => records.authorize({ ...room, sequence, targets });
    expect(await auth(3)).toMatchObject({ status: "ok", allowed: ["new", "player"], sequence: 3, controlGeneration: 2, controlVacant: 0, heldControlGeneration: 2 });
    expect(await records.inspect(room)).toMatchObject({ controlGeneration: 2, heldControlGeneration: 2 });
    await logout("player");
    expect(await auth(4)).toMatchObject({ status: "ok", allowed: ["new"], sequence: 4 });
    expect(await records.register({ ...room, ...player })).toEqual({ status: "denied", loginInvalidAt: origin });
    await logout(owner.session.key);
    expect(await auth(5)).toMatchObject({ status: "ok", allowed: ["new"], sequence: 5 });
    await logout("next");
    expect(await auth(6)).toMatchObject({ status: "ok", allowed: [], sequence: 6, controlGeneration: 3, controlVacant: 1, heldControlGeneration: null });
    expect(await records.inspect(room)).toMatchObject({ status: "ok", controlGeneration: 3,
      heldControlGeneration: null, absentAt: origin + 120_000 });
    const empty = await db.prepare("SELECT control_generation AS controlGeneration,login_key FROM tournament_rooms").first();
    expect(empty).toEqual({ controlGeneration: 3, login_key: null });
    for (const sequence of [7, 8]) {
      expect(await records.authorize({ ...room, sequence, targets: [targets[2]] }))
        .toMatchObject({ sequence, controlGeneration: 3, controlVacant: 1, heldControlGeneration: null });
    }
    expect(await pendingTournamentNotices(db)).toHaveLength(3);
  });
});


const progress = (sequence: number, operationId: string) => ({ ...room, sequence, operationId });
const start = {
  ...progress(1, "start"), ...director, rosterVersion: 4, connectionVersion: 8, connectedUntil: origin + 60_002,
  ownerPlays: false, playerKeys: [] as string[], closeAfterMs: 120_000,
};
const collecting = progress(2, "collect");
const result: TotalResult = {
  outcome: "blue", values: { blue: 100, white: 0 },
  players: [
    { number: 1, name: "A", team: "blue", status: "accepted", score: 100 },
    { number: 2, name: "B", team: "blue", status: "missing" },
    { number: 3, name: "C", team: "white", status: "accepted", score: 0 },
    { number: 4, name: "D", team: "white", status: "empty" },
  ],
};
const publish = { ...progress(3, "publish"), attempt: 1, result };
const automatic = { ...room, reason: "deadline" as const };
const lost = { ...room, reason: "lost" as const };

describe("organizer approval at the room boundary", () => {
  const revoke = () => db.prepare("UPDATE tournament_organizers SET status='revoked' WHERE user_id='owner'").run();

  it("blocks opening and confirmation when approval is missing or lost after reservation", async () => {
    const records = await prepareRoom(false);
    await revoke();
    expect(await records.reserve(reservation)).toEqual({ status: "denied" });
    expect(await count("tournament_rooms")).toBe(0);
    expect(await count("tournament_open_operations")).toBe(0);
    await db.prepare("UPDATE tournament_organizers SET status='approved' WHERE user_id='owner'").run();
    expect(await records.reserve(reservation)).toMatchObject({ status: "ok" });
    await revoke();
    expect(await records.confirm(opening)).toEqual({ status: "denied" });
    expect(await count("tournament_recovery_outbox")).toBe(0);
    expect(await db.prepare("SELECT opened_at FROM tournaments").first("opened_at")).toBeNull();
  });

  it("invalidates an existing director, without invalidating player sockets or the account", async () => {
    const records = await openRoom(false);
    const ping = { ...room, ...director, sequence: 1, progressSeq: 0, choice: 0 };
    const auth = () => records.authorize({ ...room, sequence: 1, targets: [
      { id: "host", role: "director", ...director },
      { id: "playing", role: "player", ...owner },
      { id: "guest", role: "guest" },
    ] });
    expect(await auth()).toMatchObject({ allowed: ["host", "playing", "guest"] });
    await revoke();
    expect(await auth()).toMatchObject({ heldControlGeneration: null, allowed: ["playing", "guest"] });
    expect(await records.start(start)).toEqual({ status: "denied" });
    expect(await records.heartbeat(ping)).toEqual({ status: "denied" });
    const transfer = { ...room, ...identity("owner","other"), controlGeneration: 2, operationId: "transfer", proofHash: "new" };
    expect(await records.takeover(transfer)).toEqual({ status: "denied" });
    await db.prepare("UPDATE tournament_organizers SET status='approved' WHERE user_id='owner'").run();
    expect(await records.heartbeat(ping)).toEqual({ status: "denied" });
    expect(await records.takeover(transfer)).toMatchObject({ status: "ok", controlGeneration: 3 });
  });

  it("still publishes an already started game once after approval is revoked", async () => {
    const records = await openRoom(false);
    expect(await records.start(start)).toMatchObject({ phase: "playing" });
    await revoke();
    await records.collecting(collecting);
    expect(await records.publish(publish)).toMatchObject({ phase: "published", outcome: "completed" });
    expect(await records.close({ ...director, ...progress(4, "close"), reason: "manual", phase: "published" }))
      .toEqual({ status: "denied" });
    expect(await readOwned(db, owner, "t")).toEqual({ code: "approval-required" });
    await fixture.clock(origin + 120_000);
    expect(await records.close(automatic)).toMatchObject({ phase: "closed", outcome: "completed" });
    expect(await count("tournament_rooms")).toBe(0);
  });
});

function faultyDatabase(afterCommit = false) {
  return {
    prepare: db.prepare,
    batch: async (statements: D1PreparedStatement[]) => {
      if (afterCommit) await db.batch(statements);
      else await db.batch([...statements, db.prepare("INSERT INTO test_clock VALUES(NULL)")]);
      throw new Error("Lost reply");
    },
  } as unknown as D1Database;
}
function faultyRecords(afterCommit = false) {
  return tournamentRecords(faultyDatabase(afterCommit));
}

async function collectingRoom() {
  const records = await openRoom(false);
  expect(await records.start(start)).toMatchObject({ status: "ok", phase: "playing" });
  expect(await records.collecting(collecting)).toMatchObject({ status: "ok", phase: "saving" });
  return records;
}

describe("authenticated start and time boundaries", () => {
  it.each([[-1, 1], [-1, 0], [1, -1], [0, 0], [1, 1]])(
    "preserves logout through cleanup at D1 offset %i ms and Worker offset %i ms",
    async (d1, worker) => {
      const records = await collectingRoom();
      expect(await records.publish(publish)).toMatchObject({ outcome: "completed" });
      expect(await records.close(lost)).toMatchObject({ phase: "closed" });
      const expires = origin + 5_000;
      const viewer = { ...owner, session: { key: "reader", expires } };
      const read = () => readOwned(db, viewer, "t");
      const prune = async () => {
        const clock = vi.spyOn(Date, "now").mockReturnValue(expires + worker);
        try {
          await pruneLiveLogins(db);
        } finally {
          clock.mockRestore();
        }
      };
      expect(await read()).toMatchObject({ tournament: { matches: [{ result }] } });
      if (d1 < 0) {
        await fixture.clock(expires + d1);
        await prune();
        expect(await read()).toMatchObject({ tournament: { matches: [{ result }] } });
      }
      await retireLiveLogin(db, viewer.session);
      expect(await read()).toHaveProperty("code");

      await fixture.clock(expires + d1);
      await prune();
      expect(await read()).toHaveProperty("code");
      const row = await db.prepare("SELECT user_id, expires_at FROM room_live_logins WHERE login_key='reader'").first();
      expect(row).toEqual(d1 < 0 || worker < 0 ? { user_id: null, expires_at: expires } : null);
    },
  );

  it.each([-1, 0, 1])("checks the first-start boundary at %+i ms", async offset => {
    const records = await openRoom(false, 1);
    await fixture.clock(origin + 60_000 + offset);
    const answer = await records.start(start);
    if (offset <= 0) {
      expect(answer).toMatchObject({ status: "ok", phase: "playing", startedAt: origin + 60_000 + offset, absentAt: null });
      expect(await records.close(automatic)).toEqual({ status: "denied" });
    } else {
      expect(answer).toEqual({ status: "denied" });
      expect(await records.close(lost)).toMatchObject({ status: "ok", phase: "closed", outcome: "expired" });
    }
  });

  it.each([false, true])("checks the director's and player's sessions independently for loginRequired=%s", async required => {
    const records = await openRoom(required);
    const playerKeys = ["owner-input"];
    const input = identity("owner", playerKeys[0]);
    expect(await records.register({ ...room, ...input })).toMatchObject({ status: "ok" });
    if (required) {
      for (const user of ["a", "b", "c"]) {
        await addUser(user);
        playerKeys.push(user);
        await records.register({ ...room, ...identity(user) });
      }
    }
    const request = { ...start, playerKeys, ownerPlays: true };
    expect(await records.start({ ...request, playerKeys: playerKeys.slice(1) })).toEqual({ status: "denied" });
    expect(await records.start({ ...request, playerKeys: [...playerKeys, "extra"] })).toEqual({ status: "denied" });
    expect(await records.start({ ...request, proofHash: "other" })).toEqual({ status: "denied" });
    if (required) {
      expect(await records.start({ ...request, playerKeys: ["owner-input", "a", "a", "c"] })).toEqual({ status: "denied" });
      await logout("b");
      expect(await records.start(request)).toEqual({ status: "denied" });
      await records.register({ ...room, ...identity("b", "new-b") });
      playerKeys[2] = "new-b";
    }
    await logout("owner-input");
    expect(await records.start(request)).toEqual({ status: "denied" });
    expect(await records.inspect(room)).toMatchObject({ startedAt: null, phase: "lobby" });
    await records.register({ ...room, ...identity("owner", "new-input") });
    playerKeys[0] = "new-input";
    expect(await records.start(request)).toMatchObject({ phase: "playing", absentAt: null });
  });

  it("recovers a lost start, fences a rolled-back start and never reuses the old operation", async () => {
    const records = await openRoom(false);
    expect(await faultyRecords().start(start)).toEqual({ status: "unknown" });
    expect(await records.fence(start)).toMatchObject({ phase: "lobby", progressSeq: 1, progressOperation: null });
    expect(await records.start(start)).toEqual({ status: "denied" });
    const fresh = { ...start, ...progress(2, "new") };
    expect(await faultyRecords(true).start(fresh)).toEqual({ status: "unknown" });
    await fixture.clock(origin + 3_000);
    expect(await records.fence(fresh)).toMatchObject({ startedAt: origin, progressSeq: 2, progressOperation: "new" });
    expect(await records.start(fresh)).toMatchObject({ startedAt: origin, absentAt: null });
  });

  it("survives 155 seconds of heartbeats including reverse order, one rollback and one lost reply", async () => {
    const records = await openRoom(false);
    const ping = (sequence: number) => ({ ...room, ...director, sequence, progressSeq: 0, choice: 0 });
    for (let i = 1; i <= 31; i++) {
      await fixture.clock(origin + i * 5_000);
      const client = i === 23 ? faultyRecords() : i === 24 ? faultyRecords(true) : records;
      await client.heartbeat(ping(i));
      expect(await records.close(automatic)).toEqual({ status: "denied" });
      expect(await records.inspect(room)).toMatchObject({ absentAt: origin + (i === 23 ? i-1 : i)*5_000 + 120_000 });
    }
    const finalDeadline = origin + 155_000 + 120_000;
    await fixture.clock(finalDeadline - 1);
    expect(await records.heartbeat(ping(30))).toEqual({ status: "denied" });
    expect(await records.heartbeat(ping(31))).toMatchObject({ absentAt: finalDeadline });
    await fixture.clock(finalDeadline);
    expect(await records.heartbeat(ping(32))).toEqual({ status: "denied" });
    expect(await records.takeover({ ...room, ...director, operationId: "take" })).toEqual({ status: "denied" });
    await fixture.clock(origin + 700_000);
    expect(await records.close(automatic)).toMatchObject({ phase: "closed", outcome: "cancelled" });
    expect(await db.prepare("SELECT reason FROM tournament_matches").first("reason")).toBe("absence");
  });
});

describe("atomic result and closure", () => {
  it("checks wins candidates against the selected mode, both rosters and every pair", async () => {
    const records = await collectingRoom();
    const candidate: TotalResult = { ...result, values:{ blue:1, white:0 }, pairs:[
      { blue:"A", white:"C", outcome:"blue" }, { blue:"B", white:"D", outcome:"void" },
    ] };
    const tryResult = (data: TotalResult) => records.publish({ ...publish, result:data });
    expect(await tryResult(candidate)).toEqual({ status:"denied" });
    await db.prepare("UPDATE tournament_matches SET settings_json=json_set(settings_json,'$.config.mode','wins')").run();
    const [one,two] = candidate.pairs!;
    for (const invalid of [result, { ...candidate, outcome:"draw" as const },
      { ...candidate, values:{ blue:100, white:0 } },
      { ...candidate, pairs:[one,one] }, { ...candidate, pairs:[one] },
      { ...candidate, pairs:[{ ...one, accountId:"secret" },two] },
      { ...candidate, pairs:[one,{ ...two, outcome:"white" as const }] },
      { ...candidate, pairs:[{ ...one, blue:"unknown" },two] }]) {
      expect(await tryResult(invalid)).toEqual({ status:"denied" });
    }
    expect(await tryResult(candidate)).toMatchObject({ status:"ok", phase:"published" });
  });

  it("never exposes a partial verdict, and automatic publication survives director logout", async () => {
    const records = await collectingRoom();
    expect(await records.close({ ...progress(2, "manual"), ...director, reason: "manual", phase: "playing" })).toEqual({ status: "denied" });
    expect(await records.publish({ ...publish, result: { ...result, secret: "x" } as TotalResult })).toEqual({ status: "denied" });
    expect(await faultyRecords().publish(publish)).toEqual({ status: "unknown" });
    const read = () => db.prepare("SELECT outcome, result_json FROM tournament_matches").first();
    expect(await read()).toEqual({ outcome: null, result_json: null });
    await logout("owner");
    expect(await faultyRecords(true).publish(publish)).toEqual({ status: "unknown" });
    await fixture.clock(origin + 1);
    expect(await records.inspect(room)).toMatchObject({ phase: "published", publishedAt: origin, absentAt: origin + 120_000 });
    expect(await records.close(lost)).toMatchObject({ phase: "closed", outcome: "completed" });
    expect(await records.publish({ ...publish, result: null })).toEqual({ status: "denied" });
    expect(await read()).toEqual({ outcome: "completed", result_json: JSON.stringify(result) });
    expect(await count("tournament_connections")).toBe(0);
    expect(await count("tournament_rooms")).toBe(0);
    expect(await count("tournament_revocations")).toBe(0);
  });

  it.each([-1, 0, 1])("settles an atomic publish at the closing cutoff %+i ms", async offset => {
    const records = await collectingRoom();
    await fixture.clock(origin + 3_600_000 + offset);
    const attempt = await records.publish(publish);
    expect(attempt.status).toBe(offset < 0 ? "ok" : "denied");
    await fixture.clock(origin + 3_600_002);
    expect(await records.close(automatic)).toMatchObject({
      phase: "closed", outcome: offset < 0 ? "completed" : "cancelled",
    });
    expect(await records.close(lost)).toMatchObject({ outcome: offset < 0 ? "completed" : "cancelled" });
  });

  it("fences both heartbeat writes and replays when saving fails again", async () => {
    const records = await collectingRoom();
    const first = origin + FIRST_CHECK_MS;
    await fixture.clock(first);
    expect(await records.fail({ ...room, attempt: 1 })).toMatchObject({ choice: 1 });
    expect(await records.retry({ ...progress(3, "retry"), ...director, choice: 1 }))
      .toMatchObject({ phase: "saving", progressSeq: 3, choice: 1 });
    const ping = { ...room, ...director, progressSeq: 3, choice: 1, sequence: 1 };
    await fixture.clock(first + 1);
    const absentAt = first + 120_001;
    expect(await records.heartbeat(ping)).toMatchObject({ heartbeatUpdated: true, absentAt });
    await fixture.clock(first + SAVE_CHECK_MS);
    expect(await records.fail({ ...room, attempt: 2 })).toMatchObject({ progressSeq: 3, choice: 2, absentAt });
    expect.soft(await records.heartbeat(ping)).toEqual({ status: "denied" });
    expect.soft(await records.heartbeat({ ...ping, sequence: 2 })).toEqual({ status: "denied" });
    expect(await records.inspect(room)).toMatchObject({ presenceSeq: 1, absentAt });
    const fresh = { ...ping, sequence: 3, choice: 2 };
    const renewed = first + SAVE_CHECK_MS + 120_000;
    expect(await records.heartbeat(fresh)).toMatchObject({ heartbeatUpdated: true, absentAt: renewed });
    await fixture.clock(first + SAVE_CHECK_MS + 1);
    const replay = await records.heartbeat(fresh);
    expect(replay).toMatchObject({ status: "ok", absentAt: renewed });
    expect(replay).not.toHaveProperty("heartbeatUpdated");
  });

  it("keeps the first failure deadline and rejects aborted or delayed retries", async () => {
    const records = await collectingRoom();
    const fail = (attempt: number) => records.fail({ ...room, attempt });
    await fixture.clock(origin + FIRST_CHECK_MS - 1);
    expect(await fail(1)).toEqual({ status: "denied" });
    await fixture.clock(origin + FIRST_CHECK_MS);
    const absentAt = origin + FIRST_CHECK_MS + 120_000;
    expect(await fail(1)).toMatchObject({ phase: "failed", absentAt, choice: 1 });
    expect(await records.publish(publish)).toEqual({ status: "denied" });
    const abort = { ...director, ...progress(3, "abort"), reason: "abort" as const, choice: 1 };
    expect(await faultyRecords().close(abort)).toEqual({ status: "unknown" });
    expect(await records.fence(abort)).toMatchObject({ choice: 2, progressSeq: 3 });
    expect(await records.close(abort)).toEqual({ status: "denied" });
    expect(await records.retry({ ...progress(4, "retry"), ...director, choice: 2 })).toMatchObject({ phase: "saving", attempt: 2, absentAt });
    await fixture.clock(origin + FIRST_CHECK_MS + SAVE_CHECK_MS);
    expect(await fail(2)).toMatchObject({ phase: "failed", absentAt, choice: 3 });
    const finalAbort = { ...abort, ...progress(5, "final-abort"), choice: 3 };
    expect(await faultyRecords(true).close(finalAbort)).toEqual({ status: "unknown" });
    expect(await records.inspect(room)).toMatchObject({ phase: "closed", progressOperation: "final-abort", outcome: "cancelled" });
    expect(await records.retry({ ...progress(5, "retry2"), ...director, choice: 3 })).toEqual({ status: "denied" });
  });
});


const sweep = () => sweepTournaments(db, async () => "active");
const second = { ...opening, matchId: "m2", operationId: "open-2", generation: 2 };
const reserveSecond = { ...second, previousGeneration: 1, version: 1, matchVersion: 1 };

describe("maintenance and account deletion", () => {
  it.each([-1, 0, 1])("rechecks the 90-day draft boundary on confirm %+i ms", async delta => {
    const records = await prepareRoom();
    const session = { key: "new-login", expires: origin + DRAFT_LIFETIME + ERASE_WITHIN };
    await fixture.clock(origin + DRAFT_LIFETIME - 10);
    expect(await records.reserve({ ...reservation, session })).toMatchObject({ status: "ok" });
    await fixture.clock(origin + DRAFT_LIFETIME + delta);
    const answer = await records.confirm({ ...opening, session });
    expect(answer.status).toBe(delta < 0 ? "ok" : "denied");
    await sweep();
    expect(await count("tournaments")).toBe(delta < 0 ? 1 : 0);
    expect(await count("tournament_recovery_outbox")).toBe(delta < 0 ? 1 : 0);
    expect(await pendingTournamentNotices(db)).toHaveLength(delta < 0 ? 0 : 1);
  });

  it.each([-1, 0, 1])("uses S at the last possible 62-minute window %+i ms", async delta => {
    const records = await openRoom(false);
    await addMatch(second.matchId);
    expect(await records.close(lost)).toMatchObject({ outcome: "cancelled" });
    const lastOpen = origin + TOURNAMENT_LIFETIME - TEMP_LIFETIME;
    await fixture.clock(lastOpen - 10);
    expect(await records.reserve(reserveSecond)).toMatchObject({ status: "ok" });
    await fixture.clock(lastOpen + delta);
    expect((await records.confirm(second)).status).toBe(delta <= 0 ? "ok" : "denied");
    expect(await count("tournament_recovery_outbox")).toBe(1);
    expect(await db.prepare("SELECT opened_at FROM tournaments").first("opened_at")).toBe(origin);
    await fixture.clock(origin + TOURNAMENT_LIFETIME - 1);
    await sweep();
    expect(await db.prepare("SELECT ended_at FROM tournaments").first("ended_at")).toBeNull();
    await fixture.clock(origin + TOURNAMENT_LIFETIME);
    await sweep();
    expect(await db.prepare("SELECT ended_at FROM tournaments").first("ended_at")).toBe(origin + TOURNAMENT_LIFETIME);
    expect(await db.prepare("SELECT outcome FROM tournament_matches WHERE id='m2'").first("outcome"))
      .toBe(delta <= 0 ? "cancelled" : "unplayed");
    await fixture.clock(origin + TOURNAMENT_LIFETIME + 1);
    expect(await records.confirm(second)).toEqual({ status: "denied" });
  });

  it("reclaims an abandoned reservation and keeps the DO in the erase scope", async () => {
    const records = await prepareRoom();
    await records.reserve(reservation);
    await fixture.clock(origin + RESERVATION_MS - 1);
    expect((await sweep()).released).toBe(0);
    await fixture.clock(origin + RESERVATION_MS);
    expect((await sweep()).released).toBe(1);
    expect(await records.confirm(opening)).toEqual({ status: "denied" });
    expect(await deleteTournament(db, room.tournamentId, owner)).toBe(true);
    expect(await pendingTournamentNotices(db)).toEqual([{
      kind: "erase", tournamentId: room.tournamentId, generation: 1, eraseBy: origin + RESERVATION_MS + ERASE_WITHIN,
    }]);
  });

  it("recovers a lost closure within the next successful probe, never on a missing response", async () => {
    const records = await openRoom(false);
    await addMatch(second.matchId);
    await fixture.clock(origin + 5_000);
    expect(await sweepTournaments(db, async () => "unknown")).toMatchObject({ closed: 0, unknown: 1 });
    expect(await records.reserve(reserveSecond)).toEqual({ status: "denied" });
    await fixture.clock(origin + 10_000);
    expect(await sweepTournaments(db, async () => "missing")).toMatchObject({ closed: 1, unknown: 0 });
    expect(await records.reserve(reserveSecond)).toMatchObject({ status: "ok" });
    expect(await records.confirm(second)).toMatchObject({ phase: "lobby" });
    expect(await records.authorize({ ...room, targets: [{ id: "old", role: "guest" }], sequence: 1 }))
      .toEqual({ status: "denied" });
    expect(await records.close(lost)).toMatchObject({ outcome: "cancelled" });
    expect(await records.inspect(second)).toMatchObject({ phase: "lobby" });
  });

  it("invalidates at 31 days, including closed rooms whose erasure acknowledgement was lost", async () => {
    const records = await collectingRoom();
    await records.publish(publish);
    await records.close(lost);
    await fixture.clock(origin + RESULT_LIFETIME - 1);
    await sweep();
    expect(await records.inspect(room)).toMatchObject({ phase: "closed", outcome: "completed" });
    await fixture.clock(origin + RESULT_LIFETIME);
    expect(await records.inspect(room)).toEqual({ status: "denied" });
    await sweep();
    expect(await count("tournament_matches")).toBe(0);
    expect(await count("tournaments")).toBe(0);
    const notices = await pendingTournamentNotices(db);
    expect(notices).toHaveLength(1);
    await fixture.clock(origin + RESULT_LIFETIME + 1);
    await sweep();
    expect(await pendingTournamentNotices(db)).toEqual(notices);
    await acknowledgeTournamentNotice(db, notices[0]);
    await fixture.clock(origin + RESULT_LIFETIME + ERASE_WITHIN);
    await sweep();
    expect(await pendingTournamentNotices(db)).toEqual([]);
    expect(await db.prepare("SELECT count(*) n FROM tournament_recovery_outbox WHERE recovery_key IS NOT NULL").first("n")).toBe(0);
  });

  it("finds both an unconnected owner's rooms and the same account's logins in another tournament", async () => {
    const records = await openRoom(false);
    await records.start(start);
    await logout("owner");
    await addDraft("reserved");
    await addMatch("r", 10, "reserved");
    expect(await records.reserve({ ...reservation, ...identity("owner", "other-device"), tournamentId: "reserved",
      matchId: "r", operationId: "res" })).toMatchObject({ status: "ok" });
    await addUser("other");
    await approvedOrganizer(db, "other");
    await addDraft("foreign", "other");
    await addMatch("f", 10, "foreign");
    const foreign = { ...opening, ...identity("other"), tournamentId: "foreign", matchId: "f", operationId: "fore" };
    await records.reserve({ ...reservation, ...foreign });
    expect(await records.confirm(foreign)).toMatchObject({ phase: "lobby" });
    const device = identity("owner", "input");
    expect(await records.register({ ...foreign, ...device })).toMatchObject({ status: "ok" });
    const request = { ...foreign, sequence: 1, targets: [{ id: "p", role: "player" as const, ...device }] };
    expect(await records.authorize(request)).toMatchObject({ allowed: ["p"] });
    await db.prepare(`INSERT INTO rooms(id,owner_id,slug,name,passcode_hash,notify_config_json,created_at)
      VALUES ('ordinary','owner','ordinary','x','x','{}',0)`).run();
    expect(await deleteAccountAndRooms(db, "owner", [], device.session)).toBeNull();
    expect(await records.authorize(request)).toMatchObject({ allowed: ["p"] });
    await deleteAccountAndRooms(db, "owner", ["ordinary"], device.session); // response dropped
    expect(await records.authorize(request)).toMatchObject({ allowed: [] });
    expect(await records.inspect(room)).toEqual({ status: "denied" });
    expect(await records.inspect(foreign)).toMatchObject({ phase: "lobby" });
    const notices = await pendingTournamentNotices(db);
    expect(notices).toHaveLength(3);
    expect(notices.filter(n => n.kind === "erase").map(n => n.tournamentId).sort()).toEqual(["reserved", "t"]);
    expect(notices.find(n => n.kind === "revoke")).toMatchObject({ tournamentId: "foreign", loginKey: "input" });
    expect(await count("tournaments")).toBe(1);
    expect(await count("tournament_connections")).toBe(1);
  });
});

// Run the actual ledger SQL with an isolated DO storage adapter. No second
// implementation of sequence, gap, anchor or retirement rules in the tests.
vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(readonly ctx: DurableObjectState) {}
  },
}));
const closeLedgers: Array<() => void> = [];
afterEach(() => { for (const close of closeLedgers.splice(0)) close(); });
function testLedger() {
  const { sql, database } = sqliteFixture();
  closeLedgers.push(() => database.close());
  const storage = {
    sql,
    transactionSync(run: () => void) {
      database.exec("BEGIN");
      try {
        run();
        database.exec("COMMIT");
      } catch (e) {
        database.exec("ROLLBACK");
        throw e;
      }
    },
  };
  return new TournamentLedger({ storage } as unknown as DurableObjectState, {} as Env);
}
const owners = new Set(["owner"]);

describe("isolated backup and recovery ledger", () => {
  it("permits only a settled ended backup, detects a missing tail, and never restores deleted data", async () => {
    const records = await prepareRoom(false);
    await addMatch(second.matchId);
    const ledger = testLedger();
    const draft = await recoverySnapshot(db, "before");
    await records.reserve(reservation);
    expect(await faultyRecords().confirm(opening)).toEqual({ status: "unknown" });
    expect(await transferRecovery(db, ledger)).toBe(0);
    await records.confirm(opening);
    await expect(transferRecovery(db, { async append(entry) {
      await ledger.append(entry);
      throw new Error("Transfer response lost");
    } })).rejects.toThrow();
    expect(await transferRecovery(db, ledger)).toBe(1);
    expect((await ledger.readPage(0)).entries).toHaveLength(1);
    await records.start(start);
    await records.collecting(collecting);
    expect(await records.publish({ ...publish, result: resultExample })).toMatchObject({ outcome: "completed" });
    expect(JSON.parse((await db.prepare("SELECT result_json FROM tournament_matches WHERE id='m'").first<string>("result_json"))!))
      .toEqual(resultExample);
    expect(await endTournament(db, "t", owner, 2, 1)).toBe(false);
    await records.close(lost);
    const between = await recoverySnapshot(db, "between");
    await fixture.clock(origin + 5_000);
    await records.reserve(reserveSecond);
    await records.confirm(second);
    await records.close({ ...lost, matchId: "m2", generation: 2 });
    await addMatch("m3");
    expect(await endTournament(db, "t", owner, 2, 1)).toBe(false);
    expect(await endTournament(db, "t", owner, 3, 0)).toBe(false);
    expect(await endTournament(db, "t", owner, 3, 1)).toBe(true);
    const ended = await recoverySnapshot(db, "ended");
    const now = origin + 6_000;
    expect(await verifyRecovery(draft, ledger, 1, owners, now)).toEqual({ ids: [], sequenceFloor: 1 });
    expect(await verifyRecovery(between, ledger, 1, owners, now)).toEqual({ ids: [], sequenceFloor: 1 });
    expect(await verifyRecovery(ended, ledger, 1, owners, now)).toEqual({ ids: ["t"], sequenceFloor: 1 });
    expect(await verifyRecovery(ended, ledger, 1, new Set(), now)).toMatchObject({ ids: [] });
    expect(await verifyRecovery(ended, ledger, 1, owners, origin + RESULT_LIFETIME)).toMatchObject({ ids: [] });
    expect(await verifyRecovery(ended, ledger, null, owners, now)).toBeNull();
    expect(await deleteTournament(db, "t", owner)).toBe(true);
    await expect(transferRecovery(db, { async append() { throw new Error("Offline"); } })).rejects.toThrow();
    expect(await verifyRecovery(ended, ledger, 2, owners, now)).toBeNull();
    await transferRecovery(db, ledger);
    expect(await verifyRecovery(ended, ledger, 2, owners, now)).toEqual({ ids: [], sequenceFloor: 2 });
  });

  it("rejects old backups spanning a redacted gap and requires a fresh independent anchor", async () => {
    const records = await openRoom(false);
    const ledger = testLedger();
    await records.close(lost);
    await endTournament(db, "t", owner, 2, 0);
    await transferRecovery(db, ledger);
    const old = await recoverySnapshot(db, "before-gap");
    await addDraft("unrelated");
    await deleteTournament(db, "unrelated", owner);
    expect(await establishRecoveryAnchor(db, "pending", ledger)).toBeNull();
    await fixture.clock(origin + ERASE_WITHIN);
    await sweep();
    await transferRecovery(db, ledger);
    expect((await ledger.readPage(0)).entries[1]).toEqual({ kind: "gap", seq: 2, at: origin + ERASE_WITHIN });
    const now = origin + ERASE_WITHIN + 1;
    expect(await verifyRecovery(old, ledger, 2, owners, now)).toBeNull();
    const unanchored = await recoverySnapshot(db, "unanchored");
    expect(await verifyRecovery(unanchored, ledger, 2, owners, now)).toBeNull();
    const fresh = await establishRecoveryAnchor(db, "after-gap", ledger);
    expect(fresh).not.toBeNull();
    expect(await verifyRecovery(fresh!, ledger, 2, owners, now)).toEqual({ ids: ["t"], sequenceFloor: 2 });
    expect(await verifyRecovery(old, ledger, 2, owners, now)).toBeNull();
    expect(await verifyRecovery(unanchored, ledger, 2, owners, now)).toBeNull();
    expect(await establishRecoveryAnchor(db, unanchored.backupId, ledger)).toBeNull();
    expect(await establishRecoveryAnchor(db, fresh!.backupId, ledger)).toEqual(fresh);
    for (const changed of [{ clean: false }, { capturedAt: now }, { backupId: "same-time" }]) {
      expect(await verifyRecovery({ ...fresh!, ...changed }, ledger, 2, owners, now)).toBeNull();
    }
  });
});

describe("competing decisions and first arrival at D1", () => {
  it("keeps optional-login guests independent of account retirement", async () => {
    const records = await openRoom(false);
    await addUser("guest");
    expect(await records.register({ ...room, ...identity("guest") })).toEqual({ status: "denied" });
    expect(await count("tournament_connections")).toBe(1);
    await deleteAccountAndRooms(db, "guest", [], identity("guest").session);
    expect(await pendingTournamentNotices(db)).toEqual([]);
    expect(await records.authorize({ ...room, sequence: 10, targets: [{ id: "guest", role: "guest" }] }))
      .toMatchObject({ status: "ok", allowed: ["guest"] });
  });

  it.each([-1, 0, 1])("rejects a naturally expired player login at the D1 cutoff %+i ms", async delta => {
    const records = await openRoom(false);
    const session = { key: "input-only", expires: origin + 5_000 };
    expect(await records.register({ ...room, ...owner, session })).toMatchObject({ status: "ok" });
    await fixture.clock(session.expires + delta);
    expect(await records.register({ ...room, ...owner, session })).toMatchObject(delta < 0
      ? { status: "ok" } : { status: "denied", loginInvalidAt: session.expires + delta });
    const answer = await records.start({ ...start, ownerPlays: true, playerKeys: [session.key] });
    expect(answer.status).toBe(delta < 0 ? "ok" : "denied");
    expect(await records.authorize({ ...room, sequence: 11, targets: [
      { id: "control", role: "director", ...director },
      { id: "input", role: "player", ...owner, session },
    ] })).toMatchObject({ allowed: delta < 0 ? ["control", "input"] : ["control"] });
  });

  it("provides a full 62 minutes from a delayed S and closes exactly at the hard deadline", async () => {
    const records = await prepareRoom(false, 60);
    await records.reserve(reservation);
    const at = origin + RESERVATION_MS - 1;
    await fixture.clock(at);
    expect(await records.confirm(opening)).toMatchObject({ openedAt: at, startDeadline: at + TEMP_START_WINDOW });
    for (let i = 1; i <= 36; i++) {
      await fixture.clock(at + i * 100_000);
      expect(await records.heartbeat({ ...room, ...director, sequence: i, progressSeq: 0, choice: 0 })).toMatchObject({ status: "ok" });
    }
    expect(await records.start({ ...start, connectedUntil: at + TEMP_START_WINDOW + 10_000 }))
      .toMatchObject({ phase: "playing", roomDeadline: at + TEMP_LIFETIME });
    await fixture.clock(at + TEMP_LIFETIME - 1);
    expect(await records.inspect(room)).toMatchObject({ remainingMs: 1 });
    await fixture.clock(at + TEMP_LIFETIME);
    expect(await records.authorize({ ...room, sequence: 12, targets: [{ id: "guest", role: "guest" }] }))
      .toEqual({ status: "denied" });
    expect(await records.close(automatic)).toMatchObject({ phase: "closed", outcome: "cancelled" });
  });

  it("prevents a stale manual close and final collection from both winning", async () => {
    const records = await openRoom(false);
    await records.start(start);
    const manual = { ...director, ...progress(2, "manual"), reason: "manual" as const, phase: "playing" as const };
    const replies = await Promise.all([records.close(manual), records.collecting(collecting)]);
    expect(replies.map(x => x.status).sort()).toEqual(["denied", "ok"]);
    expect(await records.inspect(room)).toMatchObject(replies[0].status === "ok"
      ? { phase: "closed", outcome: "cancelled" }
      : { phase: "saving", outcome: null });
  });

  it("does not mistake the same publish ID with a changed payload for success", async () => {
    const records = await collectingRoom();
    const pair = await Promise.all([records.publish(publish), records.publish({ ...publish, result: null })]);
    expect(pair.map(p => p.status).sort()).toEqual(["denied", "ok"]);
    const winner = pair[0].status === "ok" ? "completed" : "void";
    expect(await records.inspect(room)).toMatchObject({ outcome: winner });
    expect(await records.close(lost)).toMatchObject({ outcome: winner });
    const row = await db.prepare("SELECT result_json FROM tournament_matches").first("result_json");
    expect(row).toBe(winner === "completed" ? JSON.stringify(result) : null);
  });

  it.each(["lost", "quota"] as const)("serializes %s and a competing final publish without any partial result", async reason => {
    const records = await collectingRoom();
    const [closed, saved] = await Promise.all([records.close({ ...room, reason }), records.publish(publish)]);
    const expected = saved.status === "ok" ? "completed" : "cancelled";
    expect(closed).toMatchObject({ status: "ok", outcome: expected, phase: "closed" });
    expect(await db.prepare("SELECT result_json FROM tournament_matches").first("result_json")).toBe(
      expected === "completed" ? JSON.stringify(result) : null,
    );
    expect(await records.publish(publish)).toEqual({ status: "denied" });
  });

  it("never resurrects a removed tournament when a save races owner withdrawal", async () => {
    const records = await collectingRoom();
    await Promise.all([deleteAccountAndRooms(db, "owner", [], owner.session), records.publish(publish)]);
    expect(await count("tournaments")).toBe(0);
    expect(await count("tournament_matches")).toBe(0);
    expect(await count("tournament_rooms")).toBe(0);
    expect(await count("tournament_connections")).toBe(0);
    expect(await records.publish(publish)).toEqual({ status: "denied" });
    expect(await pendingTournamentNotices(db)).toHaveLength(1);
  });
});

describe("post-commit cleanup", () => {
  it("does not retire the account if its initiating browser has already signed out", async () => {
    const records = await openRoom(false);
    await retireLiveLogin(db, identity("owner", "another-browser").session);
    expect(await deleteAccountAndRooms(db, "owner", [], identity("owner", "another-browser").session)).toBeNull();
    expect(await records.inspect(room)).toMatchObject({ phase: "lobby" });
    expect(await pendingTournamentNotices(db)).toEqual([]);
    expect(await deleteAccountAndRooms(db, "owner", [], owner.session)).toEqual([]);
    expect(await count("tournaments")).toBe(0);
    expect(await pendingTournamentNotices(db)).toHaveLength(1);
    expect(await db.prepare("SELECT user_id FROM room_live_logins WHERE login_key='owner'").first("user_id")).toBeNull();
  });

  it("asks for the correct lease to be released only after a reservation or room is no longer usable", async () => {
    const records = await prepareRoom();
    await records.reserve(reservation);
    await fixture.clock(origin + RESERVATION_MS);
    const released: unknown[] = [];
    await sweepTournaments(db, async scope => {
      released.push([scope, await records.inspect(scope)]);
      return "missing";
    });
    expect(released).toEqual([[room, { status: "denied" }]]);
    const next = { ...opening, generation: 2, operationId: "again" };
    await records.reserve({ ...reservation, previousGeneration: 1, operationId: next.operationId });
    await records.confirm(next);
    await fixture.clock(origin + RESERVATION_MS + 120_000);
    await sweepTournaments(db, async scope => {
      released.push([scope, await records.inspect(scope)]);
      return "missing";
    });
    expect(released).toHaveLength(2);
    expect(released[1]).toMatchObject([{ ...room, generation: 2 }, { phase: "closed", outcome: "cancelled" }]);
  });
});

describe("offline D1 recovery", () => {
  it("restores only settled tournaments into a separate empty store and advances the sequence floor", async () => {
    const target = await isolatedD1();
    try {
      const records = await prepareRoom(false);
      const ledger = testLedger();
      const seedTarget = async () => {
        await target.reset();
        await target.clock(origin + 10_000);
        await target.db.prepare("INSERT INTO users(id,email,name,created_at) VALUES('owner','owner','owner',?1)")
          .bind(origin).run();
      };
      const targetCount = (table: string) => target.db.prepare("SELECT count(*) AS n FROM " + table).first("n");
      const restore = async (name: string, tail: number) => restoreClosedTournaments(
        db, target.db, await recoverySnapshot(db, name), ledger, tail,
      );
      await seedTarget();
      expect(await restore("before", 0)).toEqual({ ids: [], sequenceFloor: 0 });
      await records.reserve(reservation);
      await records.confirm(opening);
      await records.start(start);
      await records.collecting(collecting);
      await records.publish(publish);
      await records.close({ ...director, ...progress(4, "closed"), reason: "manual", phase: "published" });
      await transferRecovery(db, ledger);
      await addMatch("pending");
      expect(await restore("between", 1)).toEqual({ ids: [], sequenceFloor: 1 });
      expect(await targetCount("tournaments")).toBe(0);
      await seedTarget();
      await endTournament(db, "t", owner, 2, 1);
      await addDraft("unfinished");
      await addMatch("unopened", 10, "unfinished");
      const snapshot = await recoverySnapshot(db, "after");
      const replay = (tail: number) => restoreClosedTournaments(db, target.db, snapshot, ledger, tail);
      expect(await replay(2)).toBeNull(); // stale ledger
      expect(await targetCount("tournaments")).toBe(0);
      await ledger.append({ seq: 2, kind: "delete", recoveryKey: "unrelated", at: origin + 100, expiresAt: origin + RESULT_LIFETIME });
      expect(await replay(2)).toEqual({ ids: ["t"], sequenceFloor: 2 });
      expect(await targetCount("tournaments")).toBe(1);
      expect(await targetCount("tournament_matches")).toBe(2);
      for (const table of ["tournament_open_operations", "tournament_rooms", "tournament_connections", "room_live_logins",
        "tournament_revocations", "tournament_erasures", "tournament_recovery_outbox"]) {
        expect(await targetCount(table)).toBe(0);
      }
      expect(await target.db.prepare("SELECT count(*) n FROM tournament_matches WHERE close_operation IS NOT NULL").first("n")).toBe(0);
      expect(await readOwned(target.db, owner, "t")).toEqual({ code: "approval-required" });
      await approvedOrganizer(target.db, "owner");
      expect(await readOwned(target.db, owner, "t")).toMatchObject({ tournament: {
        status: "ended", matches: [{ result, outcome: "completed" }, { outcome: "unplayed" }],
      } });
      expect(await tournamentRecords(target.db).reserve({
        ...reservation, previousGeneration: 1, matchId: "pending", operationId: "another",
      })).toEqual({ status: "denied" });
      expect(await replay(2)).toBeNull(); // never merge into an active target
      expect(await deleteTournament(target.db, "t", owner)).toBe(true);
      expect(await target.db.prepare("SELECT seq FROM tournament_recovery_outbox").first("seq")).toBe(3);
      await transferRecovery(target.db, ledger);
      await seedTarget();
      expect(await replay(3)).toEqual({ ids: [], sequenceFloor: 3 });
      expect(await targetCount("tournaments")).toBe(0);
    } finally {
      await target.dispose();
    }
  }, 30_000);
});

describe("single failures and late packets during a total match", () => {
  it("rejects stale roster and connection revisions after a failed start without keeping any player keys", async () => {
    const records = await openRoom(false);
    const player = identity("owner", "owner-separate-input");
    await records.register({ ...room, ...player });
    await logout(player.session.key);
    const failed = { ...start, ownerPlays: true, playerKeys: [player.session.key] };
    expect(await records.start(failed)).toEqual({ status: "denied" });
    expect(JSON.stringify(await db.prepare("SELECT * FROM tournament_rooms").first())).not.toContain(player.session.key);
    const fresh = identity("owner", "new-input");
    await records.register({ ...room, ...fresh });
    const retry = { ...failed, operationId: "retry", playerKeys: [fresh.session.key] };
    expect(await records.start({ ...retry, rosterVersion: 3 })).toEqual({ status: "denied" });
    expect(await records.start({ ...retry, connectionVersion: 7 })).toEqual({ status: "denied" });
    expect(await records.start(retry)).toMatchObject({ status: "ok", phase: "playing" });
    expect(JSON.stringify(await db.prepare("SELECT * FROM tournament_rooms").first())).not.toContain(fresh.session.key);
  });

  it("rejects banned player fields, duplicate numbers and a result with no accepted records", async () => {
    const records = await collectingRoom();
    const [first, ...remaining] = result.players!;
    for (const patch of [
      { userId: "hidden" }, { affiliation: "hidden" }, { email: "hidden" }, { loginKey: "hidden" },
      { wordLogs: ["hidden"] }, { passcode: "hidden" }, { number: 2 }, { number: 20 }, { team: "white" },
    ]) {
      const invalid = { ...result, players: [{ ...first, ...patch }, ...remaining] } as TotalResult;
      expect(await records.publish({ ...publish, result: invalid })).toEqual({ status: "denied" });
    }
    const absent = result.players!.map(({ number, team, name }) => ({ number, team, name, status: "missing" as const }));
    expect(await records.publish({ ...publish, result: { ...result, players: absent } })).toEqual({ status: "denied" });
    expect(await records.inspect(room)).toMatchObject({ phase: "saving", outcome: null });
    expect(await db.prepare("SELECT result_json FROM tournament_matches").first("result_json")).toBeNull();
  });

  it("retains valid zero versus no record and never links a published name to its former account", async () => {
    const records = await openRoom();
    const playerKeys = ["p1", "p2", "p3", "p4"];
    for (const user of playerKeys) {
      await addUser(user);
      await records.register({ ...room, ...identity(user) });
    }
    expect(await records.start({ ...start, playerKeys })).toMatchObject({ phase: "playing" });
    await records.collecting(collecting);
    const zero: TotalResult = {
      outcome: "white", values: { blue: 0, white: 0 },
      players: result.players!.map(({ number, team, name }) => ({
        number, team, name, ...(number === 3 ? { status: "accepted" as const, score: 0 } : { status: "missing" as const }),
      })),
    };
    expect(await records.publish({ ...publish, result: zero })).toMatchObject({ phase: "published" });
    await deleteAccountAndRooms(db, "p3", [], identity("p3").session);
    const saved = await db.prepare("SELECT result_json FROM tournament_matches").first<string>("result_json");
    expect(JSON.parse(saved!)).toEqual(zero);
    expect(saved).not.toContain("p3");
    expect(await pendingTournamentNotices(db)).toMatchObject([{ kind: "revoke", loginKey: "p3" }]);
  });

  it("prevents a late save from winning after the failed-attempt fence, including after takeover", async () => {
    const records = await collectingRoom();
    await fixture.clock(origin + FIRST_CHECK_MS);
    const attempt = { ...room, attempt: 1 };
    expect(await faultyRecords(true).fail(attempt)).toEqual({ status: "unknown" });
    expect(await records.inspect(room)).toMatchObject({ phase: "failed", choice: 1, absentAt: origin + FIRST_CHECK_MS + 120_000 });
    expect(await records.publish(publish)).toEqual({ status: "denied" });
    const old = { ...progress(3, "abort"), ...director, choice: 1, reason: "abort" as const };
    expect(await faultyRecords().close(old)).toEqual({ status: "unknown" });
    const taken = { ...room, ...identity("owner", "replacement"), controlGeneration: 1, proofHash: "second", operationId: "take" };
    expect(await records.takeover(taken)).toMatchObject({ controlGeneration: 2, choice: 1 });
    expect(await records.fence(old)).toMatchObject({ choice: 2, progressSeq: 3 });
    const actor = { ...taken, controlGeneration: 2 };
    expect(await records.close(old)).toEqual({ status: "denied" });
    const retry = { ...actor, ...progress(4, "redo"), choice: 2 };
    const abort = { ...retry, reason: "abort" as const, operationId: "stop" };
    const outcomes = await Promise.all([records.retry(retry), records.close(abort)]);
    expect(outcomes.map(r => r.status).sort()).toEqual(["denied", "ok"]);
    expect(await records.inspect(room)).toMatchObject({ phase: outcomes[0].status === "ok" ? "saving" : "closed" });
    expect(await records.publish(publish)).toEqual({ status: "denied" });
  });

  it.each([-1, 0, 1])("keeps the first failure cutoff when a retry reaches it %+i ms", async delta => {
    const records = await collectingRoom();
    await fixture.clock(origin + FIRST_CHECK_MS);
    const deadline = origin + FIRST_CHECK_MS + 120_000;
    await records.fail({ ...room, attempt: 1 });
    await fixture.clock(deadline - 1000);
    expect(await records.retry({ ...director, ...progress(3, "retry"), choice: 1 }))
      .toMatchObject({ phase: "saving", absentAt: deadline, attempt: 2 });
    await fixture.clock(deadline + delta);
    const saved = await records.publish({ ...publish, ...progress(4, "second"), attempt: 2 });
    expect(saved.status).toBe(delta === -1 ? "ok" : "denied");
    await fixture.clock(deadline + 1);
    if (delta === -1) {
      expect(await records.close(automatic)).toEqual({ status: "denied" });
      expect(await records.inspect(room)).toMatchObject({ outcome: "completed", absentAt: deadline - 1 + 120_000 });
    } else {
      expect(await records.close(automatic)).toMatchObject({ outcome: "cancelled" });
      expect(await db.prepare("SELECT result_json FROM tournament_matches").first("result_json")).toBeNull();
    }
  });

  it("rechecks a lost publication before invalidating the attempt and keeps the first timestamp", async () => {
    const records = await collectingRoom();
    await fixture.clock(origin + 5_000);
    expect(await faultyRecords(true).publish(publish)).toEqual({ status: "unknown" });
    await fixture.clock(origin + FIRST_CHECK_MS + 1);
    expect(await records.fail({ ...room, attempt: 1 })).toMatchObject({
      phase: "published", publishedAt: origin + 5_000, choice: 0, absentAt: origin + 125_000,
    });
    expect(await records.retry({ ...progress(4, "retry"), ...director, choice: 1 })).toEqual({ status: "denied" });
    expect(await records.publish(publish)).toMatchObject({ phase: "published", publishedAt: origin + 5_000 });
  });
});

describe("publication and cleanup after a transport failure", () => {
  it("starts a full 20-player room with one login used separately for control and input", async () => {
    const records = await prepareRoom(true);
    await db.prepare(`UPDATE tournament_matches SET player_count=20,
      settings_json=json_set(settings_json,'$.config.teamSize',10)`).run();
    await records.reserve(reservation);
    await records.confirm(opening);
    const playerKeys = ["owner"];
    for (let i = 1; i < 20; i++) {
      const id = "member-" + i;
      await addUser(id);
      await records.register({ ...room, ...identity(id) });
      playerKeys.push(id);
    }
    expect(await records.start({ ...start, ownerPlays: false, playerKeys })).toEqual({ status: "denied" });
    expect(await records.start({ ...start, ownerPlays: true, playerKeys })).toMatchObject({ phase: "playing" });
    await records.collecting(collecting);
    const draw: TotalResult = {
      outcome: "draw", values: { blue: 0, white: 0 },
      players: playerKeys.map((_, i) => ({
        number: i + 1, name: "選手" + (i+1), team: i % 2 === 0 ? "blue" : "white", status: "accepted", score: 0,
      })),
    };
    expect(await records.publish({ ...publish, result })).toEqual({ status: "denied" });
    expect(await records.publish({ ...publish, result: draw })).toMatchObject({ outcome: "completed" });
    expect(await readOwned(db, owner, "t")).toMatchObject({ tournament: {
      matches: [{ result: { outcome: "draw", values: draw.values } }],
    } });
    await records.close(lost);
    expect(await readOwned(db, owner, "t")).toMatchObject({ tournament: { matches: [{ result: draw }] } });
  });

  it("uses the recorded deadline after a failed close and replays the original decision once", async () => {
    const records = await collectingRoom();
    await fixture.clock(origin + TEMP_START_WINDOW);
    expect(await faultyRecords().close(automatic)).toEqual({ status: "unknown" });
    expect(await records.inspect(room)).toMatchObject({ phase: "saving", remainingMs: 0, outcome: null });
    expect(await records.publish(publish)).toEqual({ status: "denied" });
    expect(await endTournament(db, "t", owner, 2, 0)).toBe(false);
    await fixture.clock(origin + TEMP_START_WINDOW + 60_000);
    expect(await sweep()).toMatchObject({ closed: 1 });
    expect(await sweep()).toMatchObject({ closed: 0 });
    const closed = await db.prepare("SELECT outcome,reason,closed_at,result_json FROM tournament_matches").first();
    expect(closed).toEqual({ outcome: "cancelled", reason: "timeout", closed_at: origin + TEMP_START_WINDOW, result_json: null });
  });

  it("rejects a stale automatic close after a heartbeat has moved the absence deadline", async () => {
    const records = await openRoom(false);
    await fixture.clock(origin + 119_999);
    expect(await faultyRecords(true).heartbeat({ ...room, ...director, sequence: 1, progressSeq: 0, choice: 0 }))
      .toEqual({ status: "unknown" });
    await fixture.clock(origin + 120_000);
    expect(await records.close(automatic)).toEqual({ status: "denied" });
    expect(await records.inspect(room)).toMatchObject({ remainingMs: 119_999, absentAt: origin + 239_999 });
    await fixture.clock(origin + 239_999);
    expect(await records.close(automatic)).toMatchObject({ phase: "closed", outcome: "cancelled" });
  });

  it("applies a manual close only on commit and refuses a logged-out replay of its operation ID", async () => {
    const records = await openRoom(false);
    const manual = { ...director, ...progress(1, "stop"), reason: "manual" as const, phase: "lobby" as const };
    expect(await faultyRecords().close(manual)).toEqual({ status: "unknown" });
    expect(await records.inspect(room)).toMatchObject({ phase: "lobby", outcome: null });
    expect(await faultyRecords(true).close(manual)).toEqual({ status: "unknown" });
    expect(await records.close(manual)).toMatchObject({ phase: "closed", progressOperation: "stop" });
    await logout(owner.session.key);
    expect(await records.close(manual)).toEqual({ status: "denied" });
    expect(await records.inspect(room)).toMatchObject({ outcome: "cancelled" });
  });
});

describe("operation ID lifetime", () => {
  const receipts = () => count("tournament_open_operations");
  it("records only successful reservations and denies ID reuse after cancellation or closure", async () => {
    const records = await prepareRoom(false);
    await addMatch("m2");
    expect(await records.reserve({ ...reservation, version: 99 })).toEqual({ status: "denied" });
    expect(await receipts()).toBe(0);
    expect(await faultyRecords().reserve(reservation)).toEqual({ status: "unknown" });
    expect(await receipts()).toBe(0);
    await records.reserve(reservation);
    expect(await records.reserve(reservation)).toMatchObject({ phase: "opening", generation: 1 });
    expect(await receipts()).toBe(1);
    await records.cancel(opening);
    expect(await records.reserve({ ...reservation, previousGeneration: 1, proofHash: "changed" })).toEqual({ status: "denied" });
    const accepted = { ...reservation, operationId: "another", previousGeneration: 1 };
    expect(await records.reserve(accepted)).toMatchObject({ phase: "opening", generation: 2 });
    expect(await records.confirm({ ...opening, generation: 2, operationId: "another" })).toMatchObject({ phase: "lobby" });
    await records.close({ ...lost, generation: 2 });
    expect(await receipts()).toBe(2);
    expect(await records.reserve({ ...reserveSecond, previousGeneration: 2, operationId: "another" })).toEqual({ status: "denied" });
    expect(await endTournament(db, "t", owner, 2, 1)).toBe(true);
    expect(await receipts()).toBe(0);
  });

  it("keeps the same claim idempotent but rejects a changed generation, login or proof", async () => {
    const records = await openRoom(false);
    const claim = { ...room, ...identity("owner", "one"), controlGeneration: 1, operationId: "take", proofHash: "a" };
    const next = { ...room, ...identity("owner", "two"), controlGeneration: 2, operationId: "take-again", proofHash: "b" };
    expect(await records.takeover(claim)).toMatchObject({ controlGeneration: 2 });
    expect(await records.takeover(claim)).toMatchObject({ controlGeneration: 2 });
    expect(await records.takeover({ ...claim, proofHash: "changed" })).toEqual({ status: "denied" });
    expect(await records.takeover({ ...claim, ...identity("owner", "forged") })).toEqual({ status: "denied" });
    expect(await records.takeover(next)).toMatchObject({ controlGeneration: 3 });
    expect(await records.takeover({ ...claim, controlGeneration: 3 })).toEqual({ status: "denied" });
    expect(await receipts()).toBe(3);
    const directorStart = { ...start, ...next, controlGeneration: 3 };
    expect(await records.start(directorStart)).toEqual({ status: "denied" }); // same ID as takeover
    expect(await records.start({ ...directorStart, operationId: start.operationId })).toMatchObject({ phase: "playing" });
    expect(await records.collecting({ ...collecting, operationId: start.operationId })).toEqual({ status: "denied" });
    expect(await records.collecting(collecting)).toMatchObject({ phase: "saving" });
    expect(await records.publish({ ...publish, operationId: collecting.operationId })).toEqual({ status: "denied" });
    expect(await records.publish(publish)).toMatchObject({ phase: "published" });
    expect(await records.publish(publish)).toMatchObject({ phase: "published" });
    expect(await receipts()).toBe(6);
    expect(await records.close(lost)).toMatchObject({ phase: "closed" });
    expect(await receipts()).toBe(1);
    expect(await deleteTournament(db, "t", owner)).toBe(true);
    expect(await receipts()).toBe(0);
  });

  it("keeps a live claim after the new-opening deadline but prunes all opening receipts", async () => {
    const records = await openRoom(false);
    await addMatch("m2");
    await records.close(lost);
    const cutoff = origin + TOURNAMENT_LIFETIME - TEMP_LIFETIME;
    await fixture.clock(cutoff);
    await records.reserve(reserveSecond);
    await records.confirm(second);
    await records.takeover({ ...second, controlGeneration: 1, operationId: "move", proofHash: "next" });
    await sweep();
    expect(await receipts()).toBe(3);
    await fixture.clock(cutoff + 1);
    await sweep();
    expect(await receipts()).toBe(1);
    await records.close({ ...lost, matchId: "m2", generation: 2 });
    expect(await receipts()).toBe(0);
  });

  it("never copies a stale draft's receipt past its retention deadline", async () => {
    const records = await prepareRoom();
    await records.reserve(reservation);
    await fixture.clock(origin + RESERVATION_MS);
    await sweep();
    expect(await receipts()).toBe(1);
    expect(await records.reserve({ ...reservation, previousGeneration: 1 })).toEqual({ status: "denied" });
    await fixture.clock(origin + DRAFT_LIFETIME);
    await sweep();
    expect(await receipts()).toBe(0);
    expect(await pendingTournamentNotices(db)).toHaveLength(1);
  });
});

describe("status before the original request", () => {
  it("fences only the next opening of an existing match for a live owner login", async () => {
    const records = await prepareRoom();
    await addUser("other");
    await logout("retired");
    for (const changed of [
      { ...identity("other") },
      { ...identity("owner", "retired") },
      { session: { key: "expired", expires: origin } },
      { generation: 0 }, { generation: 2 }, { matchId: "absent" },
    ]) {
      expect(await records.fenceOpening({ ...opening, ...changed })).toEqual({ status: "denied" });
    }
    expect(await count("tournament_open_operations")).toBe(0);
    expect(await faultyRecords().fenceOpening(opening)).toEqual({ status: "unknown" });
    expect(await count("tournament_open_operations")).toBe(0);
    expect(await faultyRecords(true).fenceOpening(opening)).toEqual({ status: "unknown" });
    expect(await records.fenceOpening(opening)).toEqual({ status: "denied" });
    expect(await records.reserve(reservation)).toEqual({ status: "denied" });
    expect(await records.confirm(opening)).toEqual({ status: "denied" });
    expect(await count("tournament_open_operations")).toBe(1);
    expect(await count("tournament_rooms")).toBe(0);
    expect(await count("tournament_recovery_outbox")).toBe(0);
    expect(await records.reserve({ ...reservation, operationId: "new" })).toMatchObject({ phase: "opening", generation: 1 });
  });

  it("finds an opening or confirmed room after reply loss without cancelling or opening it", async () => {
    const records = await prepareRoom();
    expect(await faultyRecords(true).reserve(reservation)).toEqual({ status: "unknown" });
    expect(await records.fenceOpening(opening)).toMatchObject({ phase: "opening", openedAt: null });
    expect(await records.fenceOpening({ ...opening, proofHash: "wrong" })).toEqual({ status: "denied" });
    expect(await records.fenceOpening({ ...opening, operationId: "other" })).toEqual({ status: "denied" });
    expect(await count("tournament_recovery_outbox")).toBe(0);
    expect(await faultyRecords(true).confirm(opening)).toEqual({ status: "unknown" });
    expect(await faultyRecords().fenceOpening(opening)).toEqual({ status: "unknown" });
    expect(await records.fenceOpening(opening)).toMatchObject({ phase: "lobby", openedAt: origin });
    expect(await records.fenceOpening({ ...opening, ...identity("owner", "other") })).toEqual({ status: "denied" });
    expect(await count("tournament_open_operations")).toBe(1);
    expect(await count("tournament_recovery_outbox")).toBe(1);
  });

  it("does not recover the original controller through the opening ID after takeover on the same login", async () => {
    const records = await openRoom(false);
    const move = { ...room, ...director, operationId: "move" };
    expect(await records.takeover(move)).toMatchObject({ controlGeneration: 2 });
    expect(await records.fenceOpening(opening)).toEqual({ status: "denied" });
    expect(await records.confirm(opening)).toEqual({ status: "denied" });
    expect(await records.reserve(reservation)).toEqual({ status: "denied" });
    expect(await records.fenceTakeover(move)).toMatchObject({ controlGeneration: 2 });
  });

  it("serializes opening status and reserve even when both run concurrently", async () => {
    const records = await prepareRoom();
    const [status, reserved] = await Promise.all([records.fenceOpening(opening), records.reserve(reservation)]);
    expect(["denied", "ok"]).toContain(status.status);
    expect(reserved.status).toBe(status.status);
    expect(await count("tournament_open_operations")).toBe(1);
    expect(await count("tournament_rooms")).toBe(status.status === "ok" ? 1 : 0);
  });

  it("fences an unseen takeover without changing control or granting any new connections", async () => {
    const records = await openRoom(false);
    const move = { ...room, ...identity("owner", "next"), controlGeneration: 1, proofHash: "p", operationId: "move" };
    await addUser("other");
    for (const changed of [{ ...identity("other") }, { generation: 2 }, { controlGeneration: 2 }]) {
      expect(await records.fenceTakeover({ ...move, ...changed })).toEqual({ status: "denied" });
    }
    expect(await count("tournament_open_operations")).toBe(1);
    expect(await faultyRecords().fenceTakeover(move)).toEqual({ status: "unknown" });
    expect(await faultyRecords(true).fenceTakeover(move)).toEqual({ status: "unknown" });
    expect(await records.fenceTakeover(move)).toEqual({ status: "denied" });
    expect(await records.takeover(move)).toEqual({ status: "denied" });
    expect(await records.inspect(room)).toMatchObject({ controlGeneration: 1, phase: "lobby" });
    expect(await count("tournament_connections")).toBe(1);
    const again = { ...move, operationId: "second" };
    expect(await faultyRecords(true).takeover(again)).toEqual({ status: "unknown" });
    expect(await records.fenceTakeover(again)).toMatchObject({ controlGeneration: 2 });
    expect(await records.fenceTakeover({ ...again, proofHash: "wrong" })).toEqual({ status: "denied" });
    expect(await records.fenceTakeover({ ...again, ...owner })).toEqual({ status: "denied" });
    expect(await records.inspect(room)).toMatchObject({ controlGeneration: 2, phase: "lobby" });
    expect(await count("tournament_open_operations")).toBe(3);
    await records.close(lost);
    expect(await count("tournament_open_operations")).toBe(1);
  });

  it("rejects a delayed start or close even if the room computes a new sequence on delivery", async () => {
    const records = await openRoom(false);
    expect(await records.fence(start)).toMatchObject({ phase: "lobby", progressSeq: 1 });
    expect(await records.start({ ...start, sequence: 2 })).toEqual({ status: "denied" });
    const close = { ...progress(2, "close"), ...director, phase: "lobby" as const, reason: "manual" as const };
    expect(await records.fence(close)).toMatchObject({ phase: "lobby", progressSeq: 2 });
    expect(await records.close({ ...close, sequence: 3 })).toEqual({ status: "denied" });
    expect(await records.fence({ ...close, sequence: 3 })).toMatchObject({ phase: "lobby", progressSeq: 2 });
    expect(await records.start({ ...start, ...progress(3, "fresh") })).toMatchObject({ phase: "playing" });
  });

  it("advances a failed-save choice only once for an unseen retry or abort", async () => {
    const records = await collectingRoom();
    await fixture.clock(origin + FIRST_CHECK_MS);
    await records.fail({ ...room, attempt: 1 });
    const stale = { ...progress(3, "old"), ...director, choice: 1 };
    const current = { ...stale, sequence: 4, choice: 2 };
    expect(await faultyRecords(true).fence(stale)).toEqual({ status: "unknown" });
    for (const question of [stale, current]) {
      expect(await records.fence(question)).toMatchObject({ phase: "failed", progressSeq: 3, choice: 2 });
      expect(await records.retry(question)).toEqual({ status: "denied" });
      expect(await records.close({ ...question, reason: "abort" })).toEqual({ status: "denied" });
    }
    expect(await records.retry({ ...current, operationId: "new" })).toMatchObject({ phase: "saving", attempt: 2 });
  });
});

describe("room revision and closing phase", () => {
  it("honours a disconnect committed before a delayed start, even after a lost response or reordering", async () => {
    const records = await openRoom(false);
    const disconnected = { ...room, connectionVersion: start.connectionVersion + 1 };
    expect(await faultyRecords(true).disconnected(disconnected)).toEqual({ status: "unknown" });
    expect(await records.disconnected({ ...room, connectionVersion: 2 })).toMatchObject({ phase: "lobby" });
    expect(await records.start(start)).toEqual({ status: "denied" });
    expect(await records.inspect(room)).toMatchObject({ phase: "lobby", startedAt: null, progressSeq: 0 });
    expect(await records.disconnected({ ...room, generation: 2, connectionVersion: 30 })).toEqual({ status: "denied" });
    const fresh = { ...start, operationId: "fresh", connectionVersion: start.connectionVersion + 2 };
    expect(await records.start(fresh)).toMatchObject({ phase: "playing", startedAt: origin });
    expect(await records.disconnected({ ...room, connectionVersion: 11 })).toMatchObject({
      phase: "playing", startedAt: origin, progressSeq: 1, progressOperation: "fresh",
    });
    expect(await records.start(fresh)).toMatchObject({ phase: "playing", startedAt: origin });
  });

  it("lets D1 choose precisely one winner of disconnect versus start", async () => {
    const records = await openRoom(false);
    const [started, observed] = await Promise.all([
      records.start(start), records.disconnected({ ...room, connectionVersion: start.connectionVersion + 1 }),
    ]);
    expect(["denied", "ok"]).toContain(started.status);
    const phase = started.status === "ok" ? "playing" : "lobby";
    expect(observed).toMatchObject({ phase });
    expect(await records.inspect(room)).toMatchObject({ phase });
  });

  it("never converts a stale cancellation to a post-publication closure, even at a fresh sequence", async () => {
    const records = await openRoom(false);
    const manual = { ...progress(1, "stop"), ...director, reason: "manual" as const };
    expect(await records.close({ ...manual, phase: "playing" })).toEqual({ status: "denied" });
    await records.start(start);
    expect(await records.close({ ...manual, phase: "lobby", sequence: 2 })).toEqual({ status: "denied" });
    await records.collecting(collecting);
    expect(await records.close({ ...manual, phase: "playing", sequence: 3 })).toEqual({ status: "denied" });
    await records.publish(publish);
    for (const phase of ["lobby", "playing"] as const) {
      expect(await records.close({ ...manual, phase, sequence: 4 })).toEqual({ status: "denied" });
    }
    expect(await records.inspect(room)).toMatchObject({ phase: "published", outcome: "completed" });
    const finish = { ...manual, operationId: "finish", phase: "published" as const, sequence: 4 };
    expect(await records.close(finish)).toMatchObject({ phase: "closed", outcome: "completed" });
    expect(await records.close({ ...finish, phase: "playing" })).toEqual({ status: "denied" });
    expect(await records.close(finish)).toMatchObject({ phase: "closed", outcome: "completed" });
  });
});

describe("ordinary backups after recovery resumes", () => {
  async function afterGap() {
    const records = await openRoom(false);
    const ledger = testLedger();
    await records.close(lost);
    await endTournament(db, "t", owner, 2, 0);
    await transferRecovery(db, ledger);
    await addDraft("other");
    await deleteTournament(db, "other", owner);
    await fixture.clock(origin + ERASE_WITHIN);
    await sweep();
    await transferRecovery(db, ledger);
    return { records, ledger };
  }

  async function baseline() {
    const { records, ledger } = await afterGap();
    const anchor = await establishRecoveryAnchor(db, "baseline", ledger);
    expect(anchor).toMatchObject({ seq: 2, clean: true, capturedAt: origin + ERASE_WITHIN });
    return { records, ledger, anchor: anchor! };
  }

  it.each(["delivered", "lost"])("confirms the exact capture after the clock advances and the anchor reply is %s",
    async reply => {
      const { ledger } = await afterGap();
      const expected = await recoverySnapshot(db, "baseline");
      const write = ledger.anchor.bind(ledger);
      const register = vi.spyOn(ledger, "anchor").mockImplementationOnce(async record => {
        await write(record);
        await fixture.clock(record.capturedAt + 1);
        if (reply === "lost") throw new Error("Anchor reply lost");
      });
      const snapshot = await establishRecoveryAnchor(db, "baseline", ledger);
      expect(snapshot).toEqual(expected);
      expect(register).toHaveBeenCalledExactlyOnceWith({
        backupId: "baseline", seq: 2, capturedAt: origin + ERASE_WITHIN, gap: 2, gapRevision: 1,
      });
      expect(await verifyRecovery(snapshot!, ledger, 2, owners, expected.capturedAt + 1))
        .toEqual({ ids: ["t"], sequenceFloor: 2 });
      // A new capture at the same sequence cannot adopt the earlier proof.
      expect(await establishRecoveryAnchor(db, "baseline", ledger)).toBeNull();
    });

  it("rejects a missing or unverifiable anchor after a failed registration", async () => {
    const { ledger } = await afterGap();
    const register = () => establishRecoveryAnchor(db, "baseline", ledger);
    const write = ledger.anchor.bind(ledger);
    const unavailable = new Error("Unavailable");
    const send = vi.spyOn(ledger, "anchor").mockRejectedValueOnce(unavailable);
    expect(await register()).toBeNull();
    expect(await ledger.readAnchor("baseline")).toBeNull();
    send.mockImplementationOnce(async record => {
      await write(record);
      throw unavailable;
    });
    const read = vi.spyOn(ledger, "readAnchor").mockRejectedValueOnce(unavailable);
    expect(await register()).toBeNull();
    const proof = await ledger.readBaseline();
    expect(proof).toMatchObject({ backupId: "baseline" });
    send.mockRejectedValue(unavailable);
    for (const changed of [
      { backupId: "other" }, { seq: 1 }, { capturedAt: proof!.capturedAt + 1 }, { gap: 1 }, { gapRevision: 2 },
    ]) {
      read.mockResolvedValueOnce({ ...proof!, ...changed });
      expect(await register()).toBeNull();
    }
  });

  it("rejects a lost anchor reply when a late redaction changes only the gap revision", async () => {
    const { ledger } = await afterGap();
    const write = ledger.anchor.bind(ledger);
    vi.spyOn(ledger, "anchor").mockImplementationOnce(async record => {
      await write(record);
      await ledger.append({ kind: "gap", seq: 1, at: record.capturedAt });
      throw new Error("Anchor reply lost");
    });
    expect(await establishRecoveryAnchor(db, "baseline", ledger)).toBeNull();
    expect(await ledger.readAnchor("baseline")).toMatchObject({ seq: 2, gap: 2, gapRevision: 1 });
    expect(await ledger.readPage(0)).toMatchObject({ tail: 2, gap: 2, gapRevision: 2 });
  });

  it("restores a later unanchored backup, even if its last transfer was pending at capture", async () => {
    const { records, ledger, anchor } = await baseline();
    const later = { tournamentId: "next", matchId: "n", operationId: "other-opening" };
    await addDraft(later.tournamentId, "owner", false);
    await addMatch(later.matchId, 10, later.tournamentId);
    await records.reserve({ ...reservation, ...later });
    await records.confirm({ ...opening, ...later });
    await records.close({ ...lost, ...later });
    expect(await endTournament(db, later.tournamentId, owner, 2, 0)).toBe(true);
    const now = anchor.capturedAt + 1;
    const snapshot = await recoverySnapshot(db, "ordinary");
    expect(snapshot).toMatchObject({ clean: false, seq: 3, capturedAt: anchor.capturedAt });
    expect(await verifyRecovery(snapshot, ledger, 3, owners, now)).toBeNull();
    expect(await transferRecovery(db, ledger)).toBe(1);
    const expected = { ids: ["t", "next"], sequenceFloor: 3 };
    expect(await ledger.readAnchor(snapshot.backupId)).toBeNull();
    expect(await verifyRecovery(snapshot, ledger, 3, owners, now)).toEqual(expected);
    await fixture.clock(now);
    const clean = await recoverySnapshot(db, "ordinary-clean");
    expect(clean.clean).toBe(true);
    expect(await verifyRecovery(clean, ledger, 3, owners, now)).toEqual(expected);
    for (const changed of [
      { capturedAt: anchor.capturedAt - 1 }, { backupId: anchor.backupId }, { backupId: "" }, { seq: 2 },
    ]) {
      expect(await verifyRecovery({ ...snapshot, ...changed }, ledger, 3, owners, now)).toBeNull();
    }
    const target = await isolatedD1();
    try {
      await target.reset();
      await target.clock(now);
      await target.db.prepare("INSERT INTO users(id,email,name,created_at) VALUES('owner','owner','owner',?1)")
        .bind(origin).run();
      expect(await restoreClosedTournaments(db, target.db, snapshot, ledger, 3)).toEqual(expected);
      expect(await target.db.prepare("SELECT count(*) n FROM tournaments").first("n")).toBe(2);
      expect(await target.db.prepare("SELECT seq FROM tournament_recovery_cursor").first("seq")).toBe(3);
    } finally {
      await target.dispose();
    }
    await deleteTournament(db, "next", owner);
    await transferRecovery(db, ledger);
    expect(await verifyRecovery(snapshot, ledger, 4, owners, now)).toEqual({ ids: ["t"], sequenceFloor: 4 });
  }, 30_000);

  it("invalidates a baseline on a lower late gap and requires a fresh proof after the next gap too", async () => {
    const { ledger, anchor } = await baseline();
    const late = { kind: "gap" as const, seq: 1, at: anchor.capturedAt };
    const original = await ledger.readBaseline();
    expect(original).toMatchObject({ gap: 2, gapRevision: 1 });
    await ledger.append(late);
    await ledger.append(late);
    expect(await ledger.readPage(0)).toMatchObject({ tail: 2, gap: 2, gapRevision: 2 });
    expect(await ledger.readBaseline()).toBeNull();
    expect(await verifyRecovery(anchor, ledger, 2, owners, anchor.capturedAt)).toBeNull();
    await expect(ledger.anchor({ ...original!, backupId: "stale" })).rejects.toThrow();
    await fixture.clock(anchor.capturedAt + 1);
    const replacement = await establishRecoveryAnchor(db, "after-late", ledger);
    expect(replacement).not.toBeNull();
    await ledger.append(late);
    expect(await verifyRecovery(replacement!, ledger, 2, owners, anchor.capturedAt + 1))
      .toEqual({ ids: [], sequenceFloor: 2 }); // the redacted opening cannot be reconstructed
    expect(await verifyRecovery(anchor, ledger, 2, owners, anchor.capturedAt + 1)).toBeNull();
    await addDraft("again");
    await deleteTournament(db, "again", owner);
    const now = anchor.capturedAt + ERASE_WITHIN + 1;
    await fixture.clock(now);
    await sweep();
    await transferRecovery(db, ledger);
    expect(await ledger.readPage(0)).toMatchObject({ tail: 3, gap: 3, gapRevision: 3 });
    expect(await verifyRecovery(replacement!, ledger, 3, owners, now)).toBeNull();
    const pending = await recoverySnapshot(db, "before-replacement");
    expect(await verifyRecovery(pending, ledger, 3, owners, now)).toBeNull();
    const final = await establishRecoveryAnchor(db, "replacement", ledger);
    expect(await verifyRecovery(final!, ledger, 3, owners, now)).toEqual({ ids: [], sequenceFloor: 3 });
    expect(await verifyRecovery(pending, ledger, 3, owners, now)).toBeNull();
  });

  it("detects a late redaction while reading, even when the old page, maximum gap and tail still agree", async () => {
    const { ledger, anchor } = await baseline();
    const page = ledger.readPage.bind(ledger);
    vi.spyOn(ledger, "readPage").mockImplementation(async after => {
      if (after === 2) await ledger.append({ seq: 1, kind: "gap", at: anchor.capturedAt });
      return page(after);
    });
    expect(await verifyRecovery(anchor, ledger, 2, owners, anchor.capturedAt)).toBeNull();
    expect(await page(0)).toMatchObject({ tail: 2, gap: 2, gapRevision: 2 });
  });

  it("stops when a proof or ledger metadata is missing or inconsistent", async () => {
    const { ledger, anchor } = await baseline();
    const verify = () => verifyRecovery(anchor, ledger, 2, owners, anchor.capturedAt);
    const proof = await ledger.readBaseline();
    vi.spyOn(ledger, "readAnchor").mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...proof!, capturedAt: anchor.capturedAt + 1 })
      .mockRejectedValueOnce(new Error("unavailable"));
    for (let n = 0; n < 3; n++) expect(await verify()).toBeNull();
    const page = await ledger.readPage(0);
    vi.spyOn(ledger, "readPage").mockResolvedValueOnce({ ...page, gapRevision: NaN })
      .mockResolvedValueOnce({ ...page, gapRevision: 0 })
      .mockResolvedValueOnce({ ...page, entries: page.entries.slice(1) });
    for (let n = 0; n < 3; n++) expect(await verify()).toBeNull();
    expect(await verify()).toEqual({ ids: ["t"], sequenceFloor: 2 });
  });

  it("retains the proof for later backups across event retirement and verifies multiple ledger pages", async () => {
    const ledger = testLedger();
    await ledger.append({ seq: 1, kind: "gap", at: origin });
    const proof = { backupId: "first", seq: 1, gap: 1, gapRevision: 1, capturedAt: origin };
    await ledger.anchor(proof);
    await ledger.discardThrough(1);
    expect(await ledger.readBaseline()).toEqual(proof);
    for (let seq = 2; seq <= 260; seq++) {
      await ledger.append({ seq, kind: "delete", at: origin, recoveryKey: String(seq), expiresAt: origin });
    }
    expect((await ledger.readPage(0)).entries).toHaveLength(256);
    const later = { backupId: "later", seq: 260, capturedAt: origin, clean: false, tournaments: [] };
    expect(await verifyRecovery(later, ledger, 260, owners, origin)).toEqual({ ids: [], sequenceFloor: 260 });
    await ledger.append({ seq: 200, kind: "gap", at: origin });
    expect(await verifyRecovery(later, ledger, 260, owners, origin)).toBeNull();
    await ledger.discardThrough(1);
    expect(await ledger.readAnchor("first")).toBeNull();
  });
});

describe("authority at the D1 write, one millisecond before the final read", () => {
  const crossing = () => tournamentRecords(fixture.tickBeforeRead);
  const expiresAt = (expires: number) => ({ ...director, session: { key: "short", expires } });
  async function lobby(expires: number) {
    const records = await prepareRoom(false);
    const actor = expiresAt(expires);
    expect(await records.reserve({ ...reservation, ...actor })).toMatchObject({ phase: "opening" });
    expect(await records.confirm({ ...opening, ...actor })).toMatchObject({ phase: "lobby" });
    return { records, actor };
  }

  it("reports natural expiry to a guest without a generation change or sweep", async () => {
    const { records } = await lobby(origin + 1);
    const check = (sequence: number) => records.authorize({ ...room, sequence, targets: [{ role: "guest", id: "g" }] });
    expect(await check(1)).toMatchObject({ controlGeneration: 1, controlVacant: 0, heldControlGeneration: 1, allowed: ["g"] });
    await fixture.clock(origin + 1);
    expect(await check(2)).toMatchObject({ controlGeneration: 1, controlVacant: 1, heldControlGeneration: null, allowed: ["g"] });
    expect(await records.inspect(room)).toMatchObject({ controlGeneration: 1, controlVacant: 1, heldControlGeneration: null });
  });

  it.each([false, true])("separates the original start from its later replay (expired at write=%s)", async expired => {
    const { records, actor } = await lobby(origin + 1);
    const request = { ...start, ...actor };
    if (expired) await fixture.clock(origin + 1);
    const answer = await crossing().start(request);
    if (expired) {
      expect(answer).toEqual({ status: "denied" });
      expect(await records.inspect(room)).toMatchObject({ phase: "lobby", progressSeq: 0, startedAt: null });
    } else {
      expect(answer).toMatchObject({ status: "ok", phase: "playing", now: origin + 1, startedAt: origin,
        progressSeq: 1, progressOperation: request.operationId, absentAt: null });
      expect(answer).not.toHaveProperty("replayAllowed");
      expect(answer).not.toHaveProperty("committed");
    }
    expect(await records.start(request)).toEqual({ status: "denied" });
    expect(await crossing().start({ ...request, ...owner })).toEqual({ status: "denied" });
    expect(await records.authorize({ ...room, sequence: 1, targets: [{ id: "director", role: "director", ...actor }] }))
      .toMatchObject({ allowed: [] });
    expect(await records.inspect(room)).toMatchObject({ phase: expired ? "lobby" : "playing" });
  });

  it("commits a start with a valid input login even when that login expires before the final read", async () => {
    const records = await openRoom(false);
    const input = expiresAt(origin + 1);
    await records.register({ ...room, ...input });
    const request = { ...start, playerKeys: [input.session.key], ownerPlays: true };
    expect(await crossing().start(request)).toMatchObject({ status: "ok", phase: "playing", now: origin + 1 });
    expect(await records.start(request)).toEqual({ status: "denied" });
    expect(await records.authorize({ ...room, sequence: 1, targets: [
      { id: "player", role: "player", ...input }, { id: "screen", role: "director", ...director },
    ] })).toMatchObject({ allowed: ["screen"] });
  });

  it.each([false, true])("separates an authorized retry from a late request (expired at write=%s)", async expired => {
    const check = origin + FIRST_CHECK_MS;
    const { records, actor } = await lobby(check + 1);
    await records.start({ ...start, ...actor });
    await records.collecting(collecting);
    await fixture.clock(check);
    expect(await records.fail({ ...room, attempt: 1 })).toMatchObject({ phase: "failed", choice: 1 });
    const request = { ...progress(3, "again"), ...actor, choice: 1 };
    if (expired) await fixture.clock(check + 1);
    const answer = await crossing().retry(request);
    if (expired) {
      expect(answer).toEqual({ status: "denied" });
      expect(await records.inspect(room)).toMatchObject({ phase: "failed", choice: 1, attempt: 1, progressSeq: 2 });
    } else {
      expect(answer).toMatchObject({ status: "ok", phase: "saving", now: check + 1, checkAt: check + SAVE_CHECK_MS,
        progressSeq: 3, progressOperation: request.operationId, attempt: 2, choice: 1 });
    }
    expect(await records.retry(request)).toEqual({ status: "denied" });
    expect(await crossing().retry({ ...request, ...owner })).toEqual({ status: "denied" });
    if (!expired) {
      expect(await records.publish({ ...publish, sequence: 4, attempt: 2 })).toMatchObject({ phase: "published" });
    }
  });

  it("does not mistake a replay with changed start fields for the committed request", async () => {
    const records = await openRoom(false);
    await records.start(start);
    for (const changed of [
      { ...identity("owner", "other") }, { proofHash: "wrong" }, { operationId: "stale" },
      { sequence: 2 }, { rosterVersion: 3 }, { connectionVersion: 7 }, { ownerPlays: true },
      { closeAfterMs: 1 }, { playerKeys: ["another"] }, { controlGeneration: 2 },
    ]) {
      expect(await crossing().start({ ...start, ...changed })).toEqual({ status: "denied" });
    }
    expect(await records.start(start)).toMatchObject({ phase: "playing", progressSeq: 1 });
  });

  it("remembers a successful reservation but refuses an expired confirmation", async () => {
    const records = await prepareRoom();
    const actor = expiresAt(origin + 1);
    expect(await crossing().reserve({ ...reservation, ...actor })).toMatchObject({ phase: "opening", now: origin + 1 });
    expect(await records.reserve({ ...reservation, ...actor })).toEqual({ status: "denied" });
    expect(await records.confirm({ ...opening, ...actor })).toEqual({ status: "denied" });
    expect(await records.inspect(room)).toMatchObject({ phase: "opening", openedAt: null });
  });

  it("keeps the confirmed opening, never treating its acknowledgement as delivery authorization", async () => {
    const records = await prepareRoom();
    const actor = expiresAt(origin + 1);
    await records.reserve({ ...reservation, ...actor });
    expect(await crossing().confirm({ ...opening, ...actor })).toMatchObject({ phase: "lobby", now: origin + 1 });
    expect(await records.confirm({ ...opening, ...actor })).toEqual({ status: "denied" });
    expect(await records.fenceOpening({ ...opening, ...actor })).toEqual({ status: "denied" });
    expect(await records.inspect(room)).toMatchObject({ phase: "lobby", openedAt: origin });
    expect(await count("tournament_recovery_outbox")).toBe(1);
  });

  it("retains the new control generation even when the new login expires on acknowledgement", async () => {
    const records = await openRoom(false);
    const request = { ...room, ...expiresAt(origin + 1), operationId: "transfer", proofHash: "other" };
    expect(await crossing().takeover(request)).toMatchObject({ phase: "lobby", controlGeneration: 2 });
    expect(await records.takeover(request)).toEqual({ status: "denied" });
    expect(await records.fenceTakeover(request)).toEqual({ status: "denied" });
    expect(await records.heartbeat({ ...room, ...director, sequence: 1, progressSeq: 0, choice: 0 })).toEqual({ status: "denied" });
    expect(await records.inspect(room)).toMatchObject({ controlGeneration: 2, presenceSeq: 0 });
  });

  it("marks only the heartbeat batch that advanced presence before the read", async () => {
    const { records, actor } = await lobby(origin + 10_000);
    const request = { ...room, ...actor, sequence: 1, progressSeq: 0, choice: 0 };
    expect(await crossing().heartbeat(request)).toMatchObject({
      heartbeatUpdated: true, presenceSeq: 1, now: origin + 1, absentAt: origin + 120_000,
    });
    await fixture.clock(origin + 100);
    const replay = await records.heartbeat(request);
    expect(replay).toMatchObject({ presenceSeq: 1, now: origin + 100, absentAt: origin + 120_000 });
    expect(replay).not.toHaveProperty("heartbeatUpdated");
  });

  it("confirms a heartbeat without granting another heartbeat to the expired controller", async () => {
    const { records, actor } = await lobby(origin + 2);
    await fixture.clock(origin + 1);
    const request = { ...room, ...actor, sequence: 1, progressSeq: 0, choice: 0 };
    expect(await crossing().heartbeat(request)).toMatchObject({ presenceSeq: 1, absentAt: origin + 120_001 });
    expect(await records.heartbeat(request)).toEqual({ status: "denied" });
    expect(await records.heartbeat({ ...request, sequence: 2 })).toEqual({ status: "denied" });
    expect(await records.inspect(room)).toMatchObject({ presenceSeq: 1, absentAt: origin + 120_001 });
  });

  it("acknowledges a committed manual close while rejecting expired replays", async () => {
    const { records, actor } = await lobby(origin + 1);
    const request = { ...progress(1, "stop"), ...actor, reason: "manual" as const, phase: "lobby" as const };
    expect(await crossing().close(request)).toMatchObject({ phase: "closed", outcome: "cancelled", now: origin + 1 });
    expect(await records.close(request)).toEqual({ status: "denied" });
    expect(await records.inspect(room)).toMatchObject({ phase: "closed", progressOperation: "stop" });
  });
});
