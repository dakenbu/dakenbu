import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  DRAFT_LIFETIME, ERASE_WITHIN, RESULT_LIFETIME, TOURNAMENT_LIFETIME,
  type TournamentListResponse, type TournamentResponse,
} from "../../shared/tournament";
import { matchExample, resultExample, tournamentExample } from "../../shared/tournament/examples";
import { sha256Base64Url, signSessionToken } from "../lib/crypto";
import type { AppBindings } from "../lib/env";
import { clearRateLimits } from "../lib/rate-limit";
import { deleteAccountAndRooms, retireLiveLogin } from "../live/logins";
import { approvedOrganizer, isolatedD1, origin } from "../tournament/d1-fixture";
import { tournamentRecords } from "../tournament";
import { FIRST_CHECK_MS, SAVE_CHECK_MS } from "../tournament/progress";
import { pendingTournamentNotices } from "../tournament/lifecycle";
import type { Identity } from "../tournament/ports";
import { tournamentRoutes } from "./tournaments";

const app = new Hono<{ Bindings: AppBindings }>().route("/api/tournaments", tournamentRoutes);
const secret = crypto.randomUUID();
type Actor = Identity & { cookie: string };
let fixture: Awaited<ReturnType<typeof isolatedD1>>;
let db: D1Database;
let owner: Actor;
let other: Actor;

async function actor(userId: string): Promise<Actor> {
  const expires = Math.max(origin, Date.now()) + 120 * ERASE_WITHIN;
  const token = await signSessionToken({ uid: userId, sid: crypto.randomUUID(), exp: expires }, secret);
  return { userId, session: { key: await sha256Base64Url(token.split(".")[0]), expires },
    cookie: "dakenbu_session=" + token };
}

function request(id = "", body?: unknown, who: Actor | null = owner, database = db) {
  return app.request("http://localhost/api/tournaments" + (id ? "/" + id : ""), {
    headers: { ...(who && { Cookie: who.cookie }), "Content-Type": "application/json" },
    ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
  }, { DB: database, APP_URL: "http://localhost", SESSION_SECRET: secret } as AppBindings);
}

async function detail(id = "", body?: unknown, who: Actor = owner) {
  const res = await request(id, body, who);
  const data = await res.json();
  expect(res.status, JSON.stringify(data)).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  return (data as TournamentResponse).tournament;
}

async function rejected(status: number, id: string, body?: unknown, who: Actor | null = owner) {
  const res = await request(id, body, who);
  expect(res.status).toBe(status);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  const data = await res.json();
  expect(Object.keys(data as object).sort()).toEqual(["code", "error"]);
  expect(JSON.stringify(data)).not.toContain(tournamentExample.name);
  return data as { code:string; error:string };
}

const add = (listVersion: number, name: string) => ({ op: "add", listVersion, input: { ...matchExample, name } });
const edit = (version: number) => ({ op: "edit", version, input: { ...tournamentExample, name: "再編集" } });
const remove = { op: "delete", confirmed: true };
const creation = (input = tournamentExample) => ({ expectedUserId: owner.userId, input });
const create = () => detail("", creation());

async function prepare() {
  const { id } = await create();
  const first = await detail(id, add(1, "第1試合"));
  await detail(id, add(2, "第2試合"));
  const matchId = first.matches[0].id;
  const opening = { tournamentId: id, matchId, ...owner, generation: 1, operationId: "opening",
    proofHash: "only-on-the-server", quotaConfirmed: true as const };
  const records = tournamentRecords(db);
  expect(await records.reserve({ ...opening, previousGeneration: 0, version: 1, matchVersion: 1 }))
    .toMatchObject({ status: "ok" });
  return { id, matchId, opening, records };
}

beforeAll(async () => {
  fixture = await isolatedD1();
  db = fixture.db;
}, 30_000);
afterAll(async () => { await fixture?.dispose(); });
beforeEach(async () => {
  clearRateLimits();
  await fixture.reset();
  owner = await actor("owner");
  other = await actor("other");
  await db.batch([owner, other].map(({ userId }) => db.prepare(
    "INSERT INTO users(id,email,name,created_at) VALUES(?1,?1,?1,?2)",
  ).bind(userId, origin)));
  await approvedOrganizer(db, owner.userId);
  await approvedOrganizer(db, other.userId);
});

describe("organizer application", () => {
  const path = "organizer";
  const apply = { op: "apply", expectedUserId: "owner", previous: null, purpose: "  学内の交流戦  " };
  const reset = () => db.prepare("DELETE FROM tournament_organizers WHERE user_id='owner'").run();

  it("requires a decision even for an existing user, keeps one application and forbids self-approval", async () => {
    await reset();
    await rejected(401, path, undefined, null);
    await rejected(401, path, apply, null);
    const current = await request(path);
    expect(current.headers.get("Cache-Control")).toBe("no-store");
    expect(current.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(await current.json()).toMatchObject({ userId: "owner", status: "none", applicationId: null });
    await rejected(403, "");
    await rejected(403, "", creation());
    await rejected(409, path, apply, other);
    await rejected(400, path, { ...apply, status: "approved" });
    await rejected(400, path, { op: "approve", expectedUserId: "owner" });
    for (const purpose of ["　", "あ".repeat(201), "名前\n利用", "名\u202e前", "\u200b"]) {
      await rejected(400, path, { ...apply, purpose });
    }
    const race = await Promise.all([request(path, apply), request(path, apply)]);
    expect(race.map(r => r.status).sort()).toEqual([200, 409]);
    const access = await (await request(path)).json() as { applicationId: string };
    expect(access).toMatchObject({ status: "pending", requestedAt: origin, decidedAt: null });
    expect(Object.keys(access).sort()).toEqual(["applicationId","decidedAt","requestedAt","status","userId"]);
    expect(await db.prepare("SELECT purpose FROM tournament_organizers WHERE user_id='owner'").first("purpose")).toBe("学内の交流戦");
    await rejected(403, "", creation());
    await rejected(403, "");
    expect(await db.prepare("SELECT count(*) n FROM tournaments").first("n")).toBe(0);
    await db.prepare("UPDATE tournament_organizers SET status='approved',purpose=NULL,decided_at=? WHERE application_id=?")
      .bind(origin, access.applicationId).run();
    expect((await create()).status).toBe("draft");
  });

  it("keeps status and withdrawal available after too many submissions", async () => {
    await reset();
    const first = await (await request(path, apply)).json() as { applicationId: string };
    for (let i = 1; i < 12; i++) await rejected(409, path, apply);
    await rejected(429, path, apply);
    expect(await (await request(path)).json()).toMatchObject({ status: "pending" });
    const result = await request(path, { op: "withdraw", expectedUserId: "owner", applicationId: first.applicationId });
    expect(await result.json()).toMatchObject({ status: "withdrawn" });
    expect(await db.prepare("SELECT purpose FROM tournament_organizers WHERE user_id='owner'").first("purpose")).toBeNull();
  });

  it("fences withdrawals and reapplications by account and submission, and honors logout and account deletion", async () => {
    await reset();
    const first = await (await request(path, apply)).json() as { applicationId: string };
    const withdraw = { op: "withdraw", expectedUserId: "owner", applicationId: first.applicationId };
    await rejected(409, path, { ...withdraw, expectedUserId: "other" }, other);
    expect(await (await request(path, withdraw)).json()).toMatchObject({ status: "withdrawn" });
    await rejected(409, path, apply);
    const next = { ...apply, previous: first.applicationId };
    expect((await request(path, next)).status).toBe(200);
    await rejected(409, path, withdraw);
    const access = await (await request(path)).json() as { applicationId: string };
    expect(access.applicationId !== first.applicationId).toBe(true);
    await db.prepare("UPDATE tournament_organizers SET status='rejected',purpose=NULL,decided_at=? WHERE user_id='owner'")
      .bind(origin).run();
    await rejected(409, path, next);
    await retireLiveLogin(db, owner.session);
    await rejected(401, path);
    await rejected(401, path, { ...apply, previous: access.applicationId });
    owner = await actor("owner");
    expect((await request(path, { ...apply, previous: access.applicationId })).status).toBe(200);
    await deleteAccountAndRooms(db, "owner", [], owner.session);
    expect(await db.prepare("SELECT count(*) n FROM tournament_organizers WHERE user_id='owner'").first("n")).toBe(0);
    await rejected(401, path);
  });

  it("rechecks approval on all management reads and mutations, including a pending draft", async () => {
    const original = await create();
    await db.prepare("UPDATE tournament_organizers SET status='revoked' WHERE user_id='owner'").run();
    await rejected(403, "");
    await rejected(403, original.id);
    await rejected(403, original.id, add(1, "未承認"));
    await rejected(403, original.id, edit(1));
    await rejected(403, original.id, remove);
    await rejected(403, "", creation());
    expect(await db.prepare("SELECT name,version,list_version FROM tournaments").first())
      .toEqual({ name: original.name, version: 1, list_version: 1 });
    expect(await db.prepare("SELECT count(*) n FROM tournament_matches").first("n")).toBe(0);
  });
});

describe("tournament management HTTP", () => {
  it("binds draft creation to the prechecked organizer", async () => {
    expect(await (await request("organizer")).json()).toMatchObject({userId:owner.userId, status:"approved"});
    const response = await request("", creation(), other);
    const rows = await db.prepare("SELECT owner_id FROM tournaments").all();
    expect({status:response.status, count:rows.results.length, ownedByOther:rows.results.some(r => r.owner_id === other.userId)})
      .toEqual({status:409, count:0, ownedByOther:false});
    expect((await response.json() as {code:string}).code).toBe("account-changed");
    await rejected(401, "", creation(), null);
    await db.prepare("DELETE FROM tournament_organizers WHERE user_id=?").bind(other.userId).run();
    await rejected(409, "", creation(), other);
    await rejected(403, "", { ...creation(), expectedUserId:other.userId }, other);
    expect(await db.prepare("SELECT count(*) n FROM tournaments").first("n")).toBe(0);
  });

  it("rejects legacy and incomplete creates, then accepts the same owner after reload", async () => {
    const legacy = await rejected(409, "", tournamentExample);
    expect(legacy.code).toBe("reload-required");
    expect(legacy.error).toContain("再読み込み");
    await rejected(400, "", { input:tournamentExample });
    expect(await db.prepare("SELECT count(*) n FROM tournaments").first("n")).toBe(0);
    const draft = await create();
    expect(draft).not.toHaveProperty("expectedUserId");
    expect((await db.prepare("SELECT owner_id FROM tournaments").all()).results).toEqual([{owner_id:owner.userId}]);
  });

  it("lists only the current owner's drafts and never returns internal data", async () => {
    await rejected(401, "", undefined, null);
    await rejected(401, "", creation(), null);
    const t = await create();
    expect(t).toMatchObject({ ...tournamentExample, status: "draft", matches: [], version: 1, listVersion: 1,
      generation: 0, currentMatch: null, createdAt: origin, expiresAt: origin + DRAFT_LIFETIME });
    const list = await (await request()).json() as TournamentListResponse;
    expect(list.tournaments).toHaveLength(1);
    expect(list.now).toBe(origin);
    expect(list.tournaments[0]).not.toHaveProperty("matches");
    expect(t).not.toHaveProperty("ownerId");
    expect(t).not.toHaveProperty("recoveryKey");
    expect(await (await request("", undefined, other)).json()).toEqual({ now: origin, tournaments: [] });
    await rejected(404, t.id, undefined, other);
    await rejected(404, t.id, edit(1), other);
    await rejected(404, t.id, remove, other);
    expect(await detail(t.id)).toEqual(t);
    expect((await request("live")).status).toBe(404);
  });

  it("validates all settings and rejects passcodes, unimplemented modes and unknown fields", async () => {
    await rejected(400, "", { ...creation(), input: { ...tournamentExample, ownerId: other.userId } });
    await rejected(400, "", creation({ ...tournamentExample, name: "  " }));
    const { id } = await create();
    const cases = [
      { passcode: "forbidden" }, { packId: "custom" }, { config: { ...matchExample.config, teamSize: 11 } },
      { config: { ...matchExample.config, mode: "unsupported" } }, { config: { ...matchExample.config, signupMinutes: 61 } },
    ];
    for (const patch of cases) await rejected(400, id, { op: "add", listVersion: 1, input: { ...matchExample, ...patch } });
    await rejected(400, id, { op: "delete", confirmed: false });
    expect((await detail(id)).matches).toHaveLength(0);
  });

  it("guards tournament, match and list versions separately, including races and deletion gaps", async () => {
    const { id } = await create();
    const edited = await detail(id, edit(1));
    expect(edited.version).toBe(2);
    await rejected(409, id, edit(1));
    const additions = await Promise.all([request(id, add(1, "A")), request(id, add(1, "B"))]);
    expect(additions.map(res => res.status).sort()).toEqual([200, 409]);
    const second = await detail(id, add(2, "C"));
    expect(second.matches).toHaveLength(2);
    const [a, b] = second.matches;
    const adjust = { op: "editMatch", matchId: b.id, version: 1, input: {
      ...matchExample, name: "改訂", passcodeRequired: true, config: { ...matchExample.config, signupMinutes: 47 },
    } };
    const revised = await detail(id, adjust);
    expect(revised.matches[1]).toMatchObject({ ...adjust.input, version: 2 });
    expect(revised.listVersion).toBe(3);
    await rejected(409, id, adjust);
    const reorder = { op: "reorder", matchIds: [b.id, a.id], listVersion: 3 };
    await rejected(400, id, { ...reorder, matchIds: [a.id, a.id] });
    await rejected(409, id, { ...reorder, matchIds: [a.id] });
    await rejected(409, id, { ...reorder, matchIds: [a.id, crypto.randomUUID()] });
    const reordered = await detail(id, reorder);
    expect(reordered.matches.map(m => m.id)).toEqual([b.id, a.id]);
    await rejected(409, id, { ...reorder, matchIds: [a.id, b.id] });
    const drop = { op: "remove", matchId: b.id, version: 2, listVersion: 4 };
    await rejected(409, id, { ...drop, version: 1 });
    expect((await detail(id, drop)).matches.map(m => m.id)).toEqual([a.id]);
    await rejected(409, id, drop);
    const final = await detail(id, add(5, "D"));
    expect(final.matches.map(m => m.id)[0]).toBe(a.id);
    expect(final.listVersion).toBe(6);
  });

  it("locks only the reserved match, never changes its settings and settles unplayed matches with manual end", async () => {
    const { id, matchId, records, opening } = await prepare();
    const reserved = await detail(id);
    const next = reserved.matches[1];
    expect(reserved).toMatchObject({ status: "draft", currentMatch: matchId, currentMatchName: "第1試合", generation: 1 });
    expect(reserved.matches[0]).toMatchObject({ generation: 1, status: "opening" });
    await rejected(409, id, edit(1));
    const editMatch = { op: "editMatch", matchId, version: 1, input: { ...matchExample, name: "別の試合" } };
    await rejected(409, id, editMatch);
    await rejected(409, id, { op: "remove", matchId, version: 1, listVersion: 3 });
    await rejected(409, id, { op: "reorder", matchIds: [next.id, matchId], listVersion: 3 });
    await detail(id, { ...editMatch, matchId: next.id });
    expect(await records.confirm(opening)).toMatchObject({ phase: "lobby" });
    const opened = await detail(id);
    expect(opened).toMatchObject({ status: "active", openedAt: origin, expiresAt: origin + RESULT_LIFETIME });
    expect(opened.matches[0]).toMatchObject({ status: "open", phase: "lobby", startDeadline: origin + 3_600_000 });
    expect(JSON.stringify(opened)).not.toContain(opening.proofHash);
    const end = { op: "end", listVersion: opened.listVersion, pendingCount: 1 };
    await rejected(409, id, end);
    expect(await records.close({ ...opening, controlGeneration: 1, operationId: "close", sequence: 1, reason: "manual", phase: "lobby" }))
      .toMatchObject({ phase: "closed", outcome: "cancelled" });
    await rejected(409, id, { ...end, pendingCount: 2 });
    const ended = await detail(id, end);
    expect(ended.matches.map(m => m.outcome)).toEqual(["cancelled", "unplayed"]);
    expect(ended.status).toBe("ended");
    await rejected(409, id, add(ended.listVersion, "追加不可"));
    await rejected(409, id, edit(1));
    expect(await (await request(id, remove)).json()).toEqual({ ok: true });
    await rejected(404, id);
    expect(await pendingTournamentNotices(db)).toHaveLength(1);
  });

  it("honours automatic end and expiry even before periodic maintenance", async () => {
    const { id, opening, records } = await prepare();
    await records.confirm(opening);
    await fixture.clock(origin + TOURNAMENT_LIFETIME);
    const t = await detail(id);
    expect(t.status).toBe("ended");
    expect(t.matches[0].phase).toBe("checking");
    await rejected(409, id, add(t.listVersion, "追加不可"));
    await fixture.clock(origin + RESULT_LIFETIME - 1);
    expect((await detail(id)).status).toBe("ended");
    await fixture.clock(origin + RESULT_LIFETIME);
    await rejected(404, id);
    await rejected(404, id, remove);
    expect(await (await request()).json()).toEqual({ now: origin + RESULT_LIFETIME, tournaments: [] });
  });

  it("rechecks organizer approval, logout and deletion between the read and the HTTP reply", async () => {
    const { id } = await create();
    const after = (change: () => Promise<unknown>) => ({
      prepare: db.prepare,
      batch: async (statements: D1PreparedStatement[]) => {
        const rows = await db.batch(statements);
        await change();
        return rows;
      },
    } as unknown as D1Database);
    const blocked = await request(id, undefined, owner, after(() =>
      db.prepare("UPDATE tournament_organizers SET status='revoked' WHERE user_id='owner'").run()));
    expect(blocked.status).toBe(403);
    expect(await blocked.text()).not.toContain(tournamentExample.name);
    await db.prepare("UPDATE tournament_organizers SET status='approved' WHERE user_id='owner'").run();
    const revoked = await request(id, undefined, owner, after(() => retireLiveLogin(db, owner.session)));
    expect(revoked.status).toBe(401);
    expect(await revoked.text()).not.toContain(tournamentExample.name);
    await rejected(401, id);
    const fresh = await actor("owner");
    const removed = await request(id, undefined, fresh, after(() => deleteAccountAndRooms(db, "owner", [], fresh.session)));
    expect(removed.status).toBe(401);
    expect(await removed.text()).not.toContain(tournamentExample.name);
  });
});

describe("concurrent owner changes", () => {
  it.each(["handoff", "list", "logout"])("distinguishes a committed edit from a final read race (%s)", async change => {
    const { id, records, takeover, device } = await competition(false);
    const before = await detail(id);
    const command = { op: "editMatch", matchId: before.matches[1].id, version: 1,
      input: { ...matchExample, name: "変更済み" } };
    let raced = false;
    const interrupted = {
      prepare: db.prepare,
      batch: async (queries: D1PreparedStatement[]) => {
        const result = await db.batch(queries);
        if (!raced && JSON.stringify(result.map(row => row.results)).includes("変更済み")) {
          raced = true;
          if (change === "handoff") await records.takeover(takeover);
          else if (change === "list") await detail(id, add(before.listVersion, "追加"), device);
          else await retireLiveLogin(db, owner.session);
        }
        return result;
      },
    } as unknown as D1Database;
    const response = await request(id, command, owner, interrupted);
    expect(raced).toBe(true);
    expect((await detail(id, undefined, device)).matches[1]).toMatchObject({version: 2, name: "変更済み"});
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.status).toBe(change === "logout" ? 401 : 200);
    if (change === "logout") expect(await response.text()).not.toContain("変更済み");
    else expect(await response.json()).toEqual({editSaved: true});
    await rejected(404, id, undefined, other);
    await rejected(404, id, command, other);
    await rejected(409, id, command, device);
  });

  it("fences a pending opening on owner deletion, even when the write response is lost", async () => {
    const { id, opening, records } = await prepare();
    const lost = {
      prepare: db.prepare,
      batch: async (queries: D1PreparedStatement[]) => {
        await db.batch(queries);
        throw new Error("response lost");
      },
    } as unknown as D1Database;
    const res = await request(id, remove, owner, lost);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "unconfirmed" });
    expect(await records.confirm(opening)).toEqual({ status: "denied" });
    expect(await pendingTournamentNotices(db)).toEqual([
      { kind: "erase", tournamentId: id, generation: 1, eraseBy: origin + ERASE_WITHIN },
    ]);
    await rejected(404, id);
  });

  it("does not leave an orphan tournament when creation competes with withdrawal", async () => {
    const [created] = await Promise.all([request("", creation()), deleteAccountAndRooms(db, owner.userId, [], owner.session)]);
    expect([200, 401, 409]).toContain(created.status);
    expect(await db.prepare("SELECT count(*) n FROM tournaments").first("n")).toBe(0);
    await rejected(401, "", creation());
  });

  it("does not include a tournament deleted by another device after the list read", async () => {
    const { id } = await create();
    const fresh = await actor("owner");
    const interrupted = {
      prepare: db.prepare,
      batch: async (queries: D1PreparedStatement[]) => {
        const result = await db.batch(queries);
        await request(id, remove, fresh);
        return result;
      },
    } as unknown as D1Database;
    const response = await request("", undefined, owner, interrupted);
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain(tournamentExample.name);
    expect(await (await request()).json()).toMatchObject({ tournaments: [] });
  });

  it("rejects inappropriate moves while allowing the remaining unplayed matches to change order", async () => {
    const { id, matchId } = await prepare();
    const t = await detail(id, add(3, "第3試合"));
    const [, second, third] = t.matches;
    const command = { op: "reorder", listVersion: t.listVersion };
    await rejected(409, id, { ...command, matchIds: [third.id, second.id, matchId] });
    const order = [matchId, third.id, second.id];
    const next = await detail(id, { ...command, matchIds: order });
    expect(next.matches.map(m => m.id)).toEqual(order);
    expect(next.matches[0].status).toBe("opening");
  });
});

// Drive the real D1 port as the live room would, then inspect the separate
// HTTP surface on two signed-in devices. The transfer never moves a seat.
async function competition(ownerPlays: boolean) {
  const { id, matchId, records, opening } = await prepare();
  const scope = { tournamentId: id, matchId, generation: 1 };
  const director = { ...scope, ...owner, proofHash: opening.proofHash, controlGeneration: 1 };
  const device = await actor(owner.userId);
  const takeover = { ...scope, ...device, controlGeneration: 1, operationId: "takeover", proofHash: "new-screen" };
  const next = { ...takeover, controlGeneration: 2 };
  expect(await records.confirm(opening)).toMatchObject({ status: "ok" });
  const players = [other, await actor("player2"), await actor("player3"), await actor(ownerPlays ? owner.userId : "player4")];
  for (const player of players) {
    await db.prepare("INSERT OR IGNORE INTO users(id,email,name,created_at) VALUES(?1,?1,?1,?2)")
      .bind(player.userId, origin).run();
    expect(await records.register({ ...scope, ...player })).toMatchObject({ status: "ok" });
  }
  const started = await records.start({ ...director, sequence: 1, operationId: "start", ownerPlays,
    playerKeys: players.map(player => player.session.key), rosterVersion: 5, connectionVersion: 6, connectedUntil: origin + 10_000, closeAfterMs: 120_000 });
  expect(started).toMatchObject({ status: "ok", phase: "playing", absentAt: null });
  await fixture.clock(origin + 64_000);
  expect(await records.collecting({ ...scope, sequence: 2, operationId: "collect" })).toMatchObject({
    status: "ok", phase: "saving", attempt: 1, checkAt: origin + 64_000 + FIRST_CHECK_MS,
  });
  const publish = { ...scope, sequence: 3, operationId: "publish", attempt: 1, result: resultExample };
  return { id, scope, records, director, device, takeover, next, publish };
}

describe("official total results via the owner-only route", () => {
  it.each(["blue", "white"] as const)("distinguishes a valid %s zero from no record without exposing anyone", async team => {
    const { id, records, device, publish } = await competition(true);
    const other = team === "blue" ? "white" : "blue";
    const values = { blue: 0, white: 0 };
    const players = resultExample.players!.map(({ number, team: side, name }) => ({
      number, team: side, name,
      ...(team === side ? { status: "accepted" as const, score: 0 } : { status: "missing" as const }),
    }));
    expect(await records.publish({ ...publish, result: { outcome: team, values, players } })).toMatchObject({ status: "ok" });
    for (const who of [owner, device]) {
      expect((await detail(id, undefined, who)).matches[0].result).toEqual({ outcome: team, values, noRecord: [other] });
    }
  });

  it.each([false, true])("returns the correct fields on every device before and after closing (competing=%s)", async ownerPlays => {
    const { id, records, director, device, takeover, next, publish } = await competition(ownerPlays);
    for (const who of [owner, device]) {
      const pending = await detail(id, undefined, who);
      expect(pending.matches[0]).toMatchObject({ phase: "saving", outcome: null, result: null, publishedAt: null });
      expect(JSON.stringify(pending)).not.toContain(resultExample.players![0].name);
    }
    await rejected(409, id, { op: "end", listVersion: 4, pendingCount: 1 });
    const publishAt = origin + 69_000;
    await fixture.clock(publishAt);
    expect(await records.publish(publish)).toMatchObject({ status: "ok", publishedAt: publishAt });
    expect(await records.takeover(takeover)).toMatchObject({ status: "ok", controlGeneration: 2 });
    const allowed = ownerPlays ? { outcome: resultExample.outcome, values: resultExample.values, noRecord: [] } : resultExample;
    for (const who of [owner, device]) {
      const view = await detail(id, undefined, who);
      expect(view.matches[0]).toMatchObject({ phase: "published", outcome: "completed", publishedAt: publishAt });
      expect(view.matches[0].result).toEqual(allowed);
      if (ownerPlays) {
        for (const player of resultExample.players!) expect(JSON.stringify(view)).not.toContain(player.name);
      }
      const summary = await (await request("", undefined, who)).text();
      expect(summary).not.toContain(resultExample.players![0].name);
      expect(summary).not.toContain('"result"');
    }
    await rejected(404, id, undefined, other);
    const action = { sequence: 4, operationId: "close", reason: "manual" as const, phase: "published" as const };
    expect(await records.close({ ...director, ...action })).toEqual({ status: "denied" });
    expect(await records.close({ ...next, ...action })).toMatchObject({ status: "ok", outcome: "completed", phase: "closed" });
    for (const who of [owner, device]) {
      const view = await detail(id, undefined, who);
      expect(view.matches[0].result).toEqual(resultExample);
      expect(view.matches[0]).toMatchObject({ phase: null, status: "closed", controlGeneration: null });
    }
    const after = await detail(id, { op: "end", listVersion: 4, pendingCount: 1 });
    expect(after.matches.map(m => m.outcome)).toEqual(["completed", "unplayed"]);
    expect(after.matches[0].result).toEqual(resultExample);
    expect((await request(id, remove, device)).status).toBe(200);
    await rejected(404, id, undefined, owner);
    expect(await db.prepare("SELECT count(*) AS n FROM tournament_matches").first("n")).toBe(0);
  });

  it("distinguishes checking from failed and permits exactly one retry by the new director", async () => {
    const { id, scope, records, director, device, takeover, next, publish } = await competition(true);
    const initial = origin + 64_000 + FIRST_CHECK_MS;
    await fixture.clock(initial - 1);
    expect((await detail(id)).matches[0].phase).toBe("saving");
    await fixture.clock(initial);
    expect((await detail(id)).matches[0]).toMatchObject({ phase: "checking", result: null });
    expect(await records.fail({ ...scope, attempt: 1 })).toMatchObject({
      phase: "failed", choice: 1, absentAt: initial + 120_000,
    });
    expect((await detail(id)).matches[0]).toMatchObject({ phase: "failed", result: null });
    expect(await records.takeover(takeover)).toMatchObject({ controlGeneration: 2 });
    const retry = { sequence: 3, operationId: "retry", choice: 1 };
    expect(await records.retry({ ...director, ...retry })).toEqual({ status: "denied" });
    await fixture.clock(initial + 1_000);
    expect(await records.retry({ ...next, ...retry })).toMatchObject({
      phase: "saving", attempt: 2, absentAt: initial + 120_000, checkAt: initial + 1_000 + SAVE_CHECK_MS,
    });
    expect(await records.close({ ...next, ...retry, operationId: "abort", reason: "abort" })).toEqual({ status: "denied" });
    expect(await records.publish(publish)).toEqual({ status: "denied" });
    expect((await detail(id, undefined, device)).matches[0]).toMatchObject({ phase: "saving", result: null });
    expect(await records.publish({ ...publish, attempt: 2, sequence: 4, operationId: "second" }))
      .toMatchObject({ phase: "published", publishedAt: initial + 1_000, absentAt: initial + 121_000 });
    expect((await detail(id)).matches[0].result).toEqual({ outcome: resultExample.outcome, values: resultExample.values, noRecord: [] });
    await fixture.clock(initial + 121_000);
    await records.close({ ...scope, reason: "deadline" });
    expect((await detail(id, undefined, device)).matches[0].result).toEqual(resultExample);
  });

  it("retains only the published void verdict, including after loss of the room", async () => {
    const { id, scope, records, publish } = await competition(false);
    await fixture.clock(origin + 69_000);
    expect(await records.publish({ ...publish, result: null })).toMatchObject({ phase: "published", outcome: "void" });
    expect((await detail(id)).matches[0]).toMatchObject({ outcome: "void", result: null });
    await records.close({ ...scope, reason: "lost" });
    expect((await detail(id)).matches[0]).toMatchObject({ status: "closed", outcome: "void", result: null });
    expect(await db.prepare("SELECT result_json FROM tournament_matches WHERE id=?1").bind(scope.matchId).first("result_json")).toBeNull();
  });

  it("retains the unknown-role restriction until D1 confirms close", async () => {
    const { id, scope, records, publish } = await competition(false);
    await records.publish(publish);
    await db.prepare("UPDATE tournament_rooms SET owner_plays=NULL WHERE tournament_id=?1").bind(id).run();
    expect((await detail(id)).matches[0].result).not.toHaveProperty("players");
    await records.close({ ...scope, reason: "lost" });
    expect((await detail(id)).matches[0].result).toEqual(resultExample);
  });
});

describe("unknown management outcomes", () => {
  it.each([false, true])("recovers a manual end without partially settling the pending matches (committed=%s)", async committed => {
    const { id, opening, records } = await prepare();
    await records.confirm(opening);
    await records.close({ tournamentId: id, matchId: opening.matchId, generation: 1, reason: "lost" });
    const before = await detail(id, add(4, "第3試合"));
    const command = { op: "end", listVersion: before.listVersion, pendingCount: 2 };
    const unstable = {
      prepare: db.prepare,
      batch: async (queries: D1PreparedStatement[]) => {
        if (committed) await db.batch(queries);
        else await db.batch([...queries, db.prepare("INSERT INTO test_clock VALUES(NULL)")]);
        throw new Error("response lost");
      },
    } as unknown as D1Database;
    const response = await request(id, command, owner, unstable);
    expect(response.status).toBe(503);
    const state = await detail(id);
    expect(state.status).toBe(committed ? "ended" : "active");
    expect(state.matches.map(m => m.outcome)).toEqual(committed
      ? ["cancelled", "unplayed", "unplayed"] : ["cancelled", null, null]);
    if (committed) await rejected(409, id, command);
    else expect((await detail(id, command)).status).toBe("ended");
  });
});
