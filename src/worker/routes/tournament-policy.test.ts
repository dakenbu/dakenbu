import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tournamentExample } from "../../shared/tournament/examples";
import { createTestD1 } from "../db/d1.test-helper";
import worker from "../index";
import { sha256Base64Url, signSessionToken } from "../lib/crypto";
import { getSessionSecret, type AppBindings } from "../lib/env";
import { deleteAccountAndRooms, retireLiveLogin } from "../live/logins";
import { NOW } from "../tournament/sql";

const origin = "https://club.example";
const path = "/api/tournaments";
const loginPath = "/api/auth/tournament-session";
const owner = "account-a";
const secret = crypto.randomUUID();
let store: ReturnType<typeof createTestD1>;
let env: AppBindings;
let cookie: string;

async function issue() {
  const expires = Date.now() + 3600_000;
  const token = await signSessionToken({ uid: owner, exp: expires, sid: crypto.randomUUID() }, secret);
  cookie = "dakenbu_session=" + token;
  return { key: await sha256Base64Url(token.split(".")[0]), expires };
}

function request(url: string, method = "GET", json?: string, source = origin, type = "application/json") {
  const headers = new Headers({ cookie, "content-type": type });
  if (source) headers.set("origin", source);
  const ctx = { waitUntil: () => {}, exports: {} } as unknown as ExecutionContext;
  return worker.fetch(new Request(origin + url, { headers, method, body: json }), env, ctx);
}

beforeEach(async () => {
  store = createTestD1();
  env = { DB: store.d1, APP_URL: origin, SESSION_SECRET: secret, WEBHOOK_ENCRYPTION_KEY: crypto.randomUUID() };
  store.sqlite.prepare("INSERT INTO users(id,email,name,created_at) VALUES(?,?,?,?)")
    .run(owner, "sample@example.invalid", "運営", Date.now());
  store.sqlite.prepare(`INSERT INTO tournament_organizers(user_id,application_id,status,requested_at,decided_at)
    VALUES(?,?,'approved',0,0)`).run(owner, crypto.randomUUID());
  await issue();
});
afterEach(() => {
  store.sqlite.close();
  vi.restoreAllMocks();
});

describe("大会のHTTP境界", () => {
  it("protects success, not-found, rejected and oversized requests alike", async () => {
    const responses = await Promise.all([
      request(path), request(path + "/" + crypto.randomUUID()), request(path, "POST", "{}", ""),
      request(path, "POST", "{}", "https://other.example"), request(loginPath, "GET", undefined, "https://other.example"),
      request(path, "POST", "{}", origin, "text/plain"), request(path, "POST", "x".repeat(32*1024+1)),
      request(path + "/live", "POST", "x".repeat(256*1024+1)), request(path + "?id=not-accepted"),
    ]);
    expect(responses.map(r => r.status)).toEqual([200,404,403,403,403,415,413,413,400]);
    for (const response of responses) {
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
    }
  });

  it("requires same-origin JSON even with a cookie and never discloses a registration to other sites", async () => {
    const form = JSON.stringify({ op: "apply", purpose: "交流戦", previous: null, expectedUserId: owner });
    const url = path + "/organizer";
    for (const r of [
      await request(url, "POST", form, ""),
      await request(url, "POST", form, "https://other.example"),
      await request(url, "GET", undefined, "https://other.example"),
    ]) {
      expect(r.status).toBe(403);
      expect(r.headers.get("Cache-Control")).toBe("no-store");
      expect(r.headers.get("Referrer-Policy")).toBe("no-referrer");
    }
    expect((await request(url, "POST", form, origin, "text/plain")).status).toBe(415);
    expect((await request(url + "?purpose=invalid")).status).toBe(400);
    expect((await request(url, "POST", form)).status).toBe(409);
    expect(await (await request(url)).json()).toMatchObject({ status: "approved" });
  });

  it("only signals an active session and cannot authorize account deletion with a logged-out cookie", async () => {
    const login = await issue();
    const original = await (await request(loginPath)).json<{userId: string; sessionId: string}>();
    expect(Object.keys(original).sort()).toEqual(["sessionId","userId"]);
    expect(original.userId).toBe(owner);
    const me = await request("/api/auth/me");
    expect(me.headers.get("Cache-Control")).toBe("no-store");
    expect(await me.json()).toMatchObject({ user: { id: owner } });
    expect(original.sessionId).toBeTruthy();
    expect(original.sessionId).not.toEqual(login.key);
    expect(store.sqlite.prepare("SELECT count(*) n FROM room_live_logins").get()?.n).toBe(0);
    expect((await request(path, "POST", JSON.stringify({ expectedUserId: owner, input: tournamentExample }))).ok).toBe(true);
    expect((await request("/api/auth/logout","POST","{}")).ok).toBe(true);
    // Keep the original cookie as if the logout Set-Cookie was lost.
    expect(await (await request("/api/auth/me")).json()).toMatchObject({ user: null });
    expect(await (await request(loginPath)).json()).toEqual({ userId: null, sessionId: null });
    expect((await request(path)).status).toBe(401);
    expect((await request("/api/auth/account", "DELETE", "{}")).status).toBe(401);
    expect(await deleteAccountAndRooms(store.d1, owner, [], login)).toBeNull();
    expect(store.sqlite.prepare("SELECT count(*) n FROM tournaments").get()?.n).toBe(1);
    const fresh = await issue();
    expect(await (await request(loginPath)).json()).not.toEqual(original);
    expect(await (await request("/api/auth/me")).json()).toMatchObject({ user: { id: owner } });
    expect((await request(path)).ok).toBe(true);
    expect((await request("/api/auth/account", "DELETE", "{}")).ok).toBe(true);
    expect(await (await request(loginPath)).json()).toEqual({ userId: null, sessionId: null });
    expect(store.sqlite.prepare("SELECT user_id FROM room_live_logins WHERE login_key=?").get(fresh.key)?.user_id).toBeNull();
    expect(store.sqlite.prepare("SELECT count(*) n FROM tournaments").get()?.n).toBe(0);
  });

  it.each([0, 1])("blocks a pending management read when logout reaches Worker expiry +%i ms before D1", async offset => {
    const login = await issue();
    const { d1, sqlite } = store;
    sqlite.function("unixepoch", _precision => (login.expires - 1) / 1000);
    const clock = vi.spyOn(Date, "now").mockReturnValue(login.expires - 1);
    expect((await request(path, "POST", JSON.stringify({ expectedUserId: owner, input: tournamentExample }))).ok).toBe(true);
    expect(await (await request(path)).text()).toContain(tournamentExample.name);

    // Hold the owner's list between its snapshot and its final D1 permission check.
    const batch = d1.batch.bind(d1);
    let logoutStatus: number | undefined;
    vi.spyOn(d1, "batch").mockImplementationOnce(async statements => {
      const rows = await batch(statements);
      const logout = request("/api/auth/logout", "POST", "{}");
      clock.mockReturnValue(login.expires + offset);
      logoutStatus = (await logout).status;
      return rows;
    });
    const read = await request(path);
    expect(logoutStatus).toBe(200);
    expect(read.status).toBe(401);
    expect(await read.text()).not.toContain(tournamentExample.name);
    expect(sqlite.prepare("SELECT user_id, expires_at FROM room_live_logins WHERE login_key=?").get(login.key))
      .toEqual({ user_id: null, expires_at: login.expires });
  });

  it("keeps Worker expiry for ordinary requests and retries an unconfirmed logout after expiry", async () => {
    const login = await issue();
    store.sqlite.function("unixepoch", _precision => (login.expires - 1) / 1000);
    const clock = vi.spyOn(Date, "now").mockReturnValue(login.expires);
    expect((await request(path)).status).toBe(401);
    expect(await (await request("/api/auth/me")).json()).toMatchObject({ user: null });
    vi.spyOn(store.d1, "batch").mockRejectedValueOnce(new Error("offline"));
    const failed = await request("/api/auth/logout", "POST", "{}");
    expect(failed.status).toBe(503);
    expect(failed.headers.has("Set-Cookie")).toBe(false);
    clock.mockReturnValue(login.expires + 1);
    expect((await request("/api/auth/logout", "POST", "{}")).status).toBe(200);
    expect(store.sqlite.prepare("SELECT user_id FROM room_live_logins WHERE login_key=?").get(login.key)?.user_id).toBeNull();
  });

  it("skips logout writes for missing, invalid or deleted-account cookies", async () => {
    const original = cookie;
    const invalid = await signSessionToken({ uid: owner, exp: Date.now() }, crypto.randomUUID());
    const malformed = await signSessionToken({ uid: owner, exp: "invalid" }, secret);
    for (cookie of ["", "dakenbu_session=" + invalid, "dakenbu_session=" + malformed]) {
      expect(await (await request("/api/auth/logout", "POST", "{}")).json()).toEqual({ ok: true });
    }
    cookie = original;
    store.sqlite.prepare("DELETE FROM users WHERE id=?").run(owner);
    expect(await (await request("/api/auth/logout", "POST", "{}")).json()).toEqual({ ok: true });
    expect(store.sqlite.prepare("SELECT * FROM room_live_logins").all()).toEqual([]);
  });

  it("refuses a concurrent withdrawal if the caller logged out while rooms were pausing", async () => {
    const login = await issue();
    const id = crypto.randomUUID();
    expect((await request(path, "POST", JSON.stringify({ expectedUserId: owner, input: tournamentExample }))).ok).toBe(true);
    store.sqlite.prepare("INSERT INTO rooms(id, owner_id, slug, name, passcode_hash, notify_config_json, created_at) VALUES(?,?,?,?,?,?,?)")
      .run(id, owner, "ordinary", "既存", "", "{}", Date.now());
    // The session passed the route guard. Revoke it during the room
    // pause, before the D1 batch makes its final withdrawal decision.
    const commands: string[] = [];
    const room = { fetch: async (_url: string, init: RequestInit) => {
      const { op } = JSON.parse(init.body as string);
      commands.push(op);
      if (op === "pause") await retireLiveLogin(store.d1, login);
      return new Response(null, { status: 204 });
    } };
    const ctx = { waitUntil() {}, exports: { RoomLive: { getByName: () => room } } } as unknown as ExecutionContext;
    const response = await worker.fetch(new Request(origin + "/api/auth/account", {
      method: "DELETE", headers: { cookie, origin, "content-type": "application/json" }, body: "{}",
    }), env, ctx);
    expect(response.status).toBe(409);
    expect(commands).toEqual(["pause", "reconcile"]);
    expect(await response.json()).toMatchObject({
      error: "削除できませんでした。ログイン状態と管理しているルームを確認してから、もう一度お試しください。",
    });
    for (const table of ["rooms","tournaments","users"]) expect(store.sqlite.prepare("SELECT count(*) n FROM " + table).get()?.n).toBe(1);
    expect(store.sqlite.prepare("SELECT count(*) n FROM tournament_recovery_outbox").get()?.n).toBe(0);
  });

  it.each([-1, 0, 1])("uses the D1 time of withdrawal at login expiry %+d ms for every side effect", async offset => {
    const login = await issue();
    const { sqlite, d1 } = store;
    const at = login.expires + offset;
    // Pausing succeeded with a still valid cookie. The batch reaches D1
    // at the boundary. A different login is playing in somebody else's room.
    sqlite.exec(`
      INSERT INTO users(id,email,name,created_at) VALUES('other','other@example.invalid','other',1);
      INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at)
        VALUES('practice','account-a','abc','room','{}',1);
      INSERT INTO room_live_logins(login_key,user_id,expires_at)
        VALUES('other-login','account-a',${at+10000});
      INSERT INTO tournaments(id,owner_id,recovery_key,name,organizer_name,login_required,generation,created_at,expires_at)
        VALUES('owned','account-a','key1','test','me',1,1,1,${at+600000}),
          ('another','other','key2','guest','other',1,1,1,${at+600000});
      INSERT INTO tournament_matches(id,tournament_id,position,settings_json,signup_ms,player_count)
        VALUES('external','another',1,'{}',60000,4);
      INSERT INTO tournament_rooms(tournament_id,match_id,generation,version,match_version,open_operation,reserved_until,phase)
        VALUES('another','external',1,1,1,'id',0,'lobby');
      INSERT INTO tournament_connections VALUES('another',1,'other-login',${at+10000});
    `);
    const db = {
      prepare: (query: string) => d1.prepare(query.replaceAll(NOW, String(at))),
      batch: d1.batch.bind(d1),
    } as D1Database;
    const tables = ["users","rooms","tournaments","room_live_logins","tournament_connections",
      "tournament_revocations","tournament_erasures","tournament_recovery_cursor","tournament_recovery_outbox"];
    const state = () => tables.map(table => sqlite.prepare("SELECT * FROM "+table).all());
    const before = state();
    const removed = await deleteAccountAndRooms(db, owner, ["practice"], login);
    expect(sqlite.prepare("SELECT * FROM account_withdrawal_guard").all()).toEqual([]);
    if (offset >= 0) {
      expect(removed).toBeNull();
      expect(state()).toEqual(before);
      return;
    }
    expect(removed).toEqual([]);
    expect(state().map(rows => rows.length)).toEqual([1,0,1,1,0,1,1,1,1]);
    expect(sqlite.prepare("SELECT id FROM tournaments").get()?.id).toEqual("another");
    expect(sqlite.prepare("SELECT seq FROM tournament_recovery_cursor").get()?.seq).toBe(1);
  });

  it("does not log the path, query, proof or database exception on failure", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const otherLogs = ([
      "log", "info", "warn", "debug", "dir", "dirxml", "trace", "table", "assert",
      "group", "groupCollapsed", "count", "countReset", "time", "timeLog", "timeEnd",
      "timeStamp", "profile", "profileEnd",
    ] as const)
      // Vitest's console can omit the inspector methods.
      .filter(method => typeof console[method] === "function")
      .map(method => vi.spyOn(console, method).mockImplementation(() => {}));
    const dbError = crypto.randomUUID();
    const prepare = vi.spyOn(store.d1, "prepare").mockImplementationOnce(() => { throw new Error(dbError); });
    const login = await request(loginPath);
    expect(prepare).toHaveBeenCalledOnce();

    // API queries are rejected before dispatch. A page request reaches the error handler with both markers.
    const pageId = crypto.randomUUID();
    const query = crypto.randomUUID();
    const assetError = "asset unavailable";
    const assets = vi.fn(async () => { throw new Error(assetError); });
    env.ASSETS = { fetch: assets } as unknown as Fetcher;
    const page = await request(`/dashboard/tournaments/${pageId}?invite=${query}`);
    expect(assets).toHaveBeenCalledOnce();

    // Only a validated command reaches the missing configuration check.
    delete env.SESSION_SECRET;
    const configMarker = "SESSION_SECRET";
    expect(() => getSessionSecret(env)).toThrow(configMarker);
    const livePath = path + "/live";
    const tournamentId = crypto.randomUUID();
    const matchId = crypto.randomUUID();
    const controlProof = crypto.randomUUID();
    const ticket = (proof: string) => request(livePath, "POST", JSON.stringify({
      action: "ticket", role: "director", tournamentId, matchId,
      generation: 1, controlGeneration: 1, controlProof: proof,
    }));
    const invalid = await ticket("invalid");
    expect(invalid.status).toBe(403);
    expect(await invalid.json()).toEqual({ status: "denied", reason: "invalid" });
    const live = await ticket(controlProof);
    const markers = [
      loginPath, dbError,
      pageId, query, assetError,
      livePath, tournamentId, matchId, controlProof, configMarker,
    ];
    for (const [index, response] of [login, page, live].entries()) {
      expect(response.status).toBe(500);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const args = logged.mock.calls[index];
      expect(args).toHaveLength(1);
      expect(JSON.parse(args[0])).toEqual({
        level: "error", msg: "unhandled_worker_error", path, method: response === live ? "POST" : "GET",
        error: "tournament_error",
      });
      const body = await response.text();
      expect(body).toBe(JSON.stringify({ error: "サーバー内部エラーが発生しました" }));
      // HTTP normalizes header names to lowercase.
      const output = JSON.stringify([args, response.statusText, [...response.headers], body]).toLowerCase();
      for (const marker of markers) expect(output).not.toContain(marker.toLowerCase());
    }
    expect(logged).toHaveBeenCalledTimes(3);
    for (const log of otherLogs) expect(log).not.toHaveBeenCalled();
  });
});
