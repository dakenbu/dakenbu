import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTestD1 } from "../db/d1.test-helper";
import worker from "../index";
import * as auth from "../lib/auth";
import { generateOpaqueToken, signSessionToken } from "../lib/crypto";
import type { AppBindings } from "../lib/env";
import * as rateLimit from "../lib/rate-limit";
import * as livePack from "../live/pack";
import { prunePasswordResets } from "./password-reset";

const origin = "https://example.test";
const address = "owner@example.test";
const start = Date.UTC(2026, 11, 29, 10);
const lifetime = 30 * 60_000;
const oldPassword = crypto.randomUUID();
const password = " " + crypto.randomUUID() + " ";
let store: ReturnType<typeof createTestD1>;
let env: AppBindings;
let messages: EmailMessageBuilder[];
let tasks: Promise<unknown>[];
let now: number;
const roomCommand = vi.fn(async (_url: string, _init: { body: string }) => Response.json({ ok: true }));

beforeEach(() => {
  now = start;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  store = createTestD1();
  messages = [];
  tasks = [];
  roomCommand.mockClear();
  env = {
    APP_URL: origin, DB: store.d1, PASSWORD_RESET_ENABLED: "1",
    SESSION_SECRET: crypto.randomUUID(), WEBHOOK_ENCRYPTION_KEY: crypto.randomUUID(),
    EMAIL: { send: async (message: EmailMessageBuilder) => {
      messages.push(message);
      return { messageId: crypto.randomUUID() };
    } } as SendEmail,
  };
});

afterEach(async () => {
  await Promise.all(tasks);
  store.sqlite.close();
  vi.restoreAllMocks();
});

function call(path: string, data?: object, cookie = "", method = data ? "POST" : "GET", source = origin) {
  return worker.fetch(new Request(origin + path, {
    method, headers: { cookie, origin: source, "Content-Type": "application/json" }, body: JSON.stringify(data),
  }), env, {
    waitUntil: (p: Promise<unknown>) => tasks.push(p),
    exports: { RoomLive: { getByName: () => ({ fetch: roomCommand }) } },
  } as unknown as ExecutionContext);
}

const request = (email = address) => call("/api/auth/password-reset/request", { email });
const confirm = (token: string, email = address, cookie = "") =>
  call("/api/auth/password-reset/confirm", { token, email, password }, cookie);
const login = (password: string) => call("/api/auth/login", { email: address, password });
const me = async (cookie: string) => (await call("/api/auth/me", undefined, cookie)).json<{ user: { id: string } | null }>();
const session = (r: Response) => r.headers.get("Set-Cookie")!.split(";")[0];
const link = (mail = messages.at(-1)!) => mail.text!.match(/#reset=([\w-]{43})/)![1];
const generation = () => store.sqlite.prepare("SELECT login_generation AS n FROM users WHERE email=?").get(address)?.n;

async function register() {
  const account = { email: address, password: oldPassword, name: "登録者" };
  expect((await call("/api/auth/register", account)).status).toBe(202);
  const token = messages.pop()!.text!.match(/verify-email\?token=([\w-]+)/)![1];
  const response = await call("/api/auth/verify-email", { token, password: oldPassword });
  expect(response.status).toBe(201);
  return session(response);
}

it("uses verified registration mail, keeps other browsers intact and requires an ordinary new login", async () => {
  const original = await register();
  const id = (await me(original)).user!.id;
  const unused = "dakenbu_session=" + await signSessionToken({ uid: id, exp: now + lifetime }, env.SESSION_SECRET!);
  store.sqlite.exec("INSERT INTO users(id,email,name,created_at) VALUES('other','other@example.test','別人',1)");
  const other = "dakenbu_session=" + await signSessionToken({ uid: "other", exp: now + lifetime }, env.SESSION_SECRET!);
  const result = await request(" OWNER@EXAMPLE.TEST ");
  expect(result.status).toBe(202);
  expect(result.headers.get("Cache-Control")).toBe("no-store");
  expect(result.headers.has("Set-Cookie")).toBe(false);
  expect(messages.length).toBe(1);
  const mail = messages[0];
  expect(mail.to === address && mail.subject === "【打鍵部】パスワードの再設定").toBe(true);
  const token = link();
  const url = origin + "/login?mode=reset#reset=" + token;
  for (const part of [mail.html!, mail.text!]) {
    expect(part.includes(url) && part.includes("19:30:00") && part.includes("日本時間")).toBe(true);
  }
  expect(JSON.stringify(store.sqlite.prepare("SELECT * FROM password_reset_links").all()).includes(token)).toBe(false);
  expect((await confirm(token, "other@example.test", other)).status).toBe(400);
  expect((await me(original)).user?.id).toBe(id);
  const changed = await confirm(token, " OWNER@example.test ", other);
  expect(changed.status).toBe(200);
  expect(changed.headers.has("Set-Cookie")).toBe(false);
  expect(messages.length).toBe(2);
  const notice = JSON.stringify(messages[1]);
  expect(notice.includes("完了") && !notice.includes(token) && !notice.includes(password) && !notice.includes("/login")).toBe(true);
  expect(generation()).toBe(1);
  env.PASSWORD_RESET_ENABLED = "0";
  for (const old of [original, unused]) {
    expect((await me(old)).user).toBeNull();
    expect((await call("/api/rooms", undefined, old)).status).toBe(401);
    expect((await call("/api/tournaments/organizer", undefined, old)).status).toBe(401);
    expect((await call("/api/tournaments", undefined, old)).status).toBe(401);
  }
  expect((await me(other)).user?.id).toBe("other");
  for (const wrong of [oldPassword, password.trim()]) expect((await login(wrong)).status).toBe(401);
  const fresh = session(await login(password));
  expect((await me(fresh)).user?.id).toBe(id);
  expect((await call("/api/tournaments/organizer", undefined, fresh)).status).toBe(200);
  store.sqlite.exec("DELETE FROM room_live_logins WHERE user_id IS NOT NULL");
  expect((await me(fresh)).user).toBeNull();
});

it("counts simultaneous requests once, preserves earlier mail and permits just one confirmation across links", async () => {
  await register();
  const replies = await Promise.all([request(), request(), request()]);
  for (const reply of replies) expect(reply.status).toBe(202);
  expect(messages.length).toBe(1);
  now += 59_999;
  await request();
  expect(messages.length).toBe(1);
  now++;
  await request();
  now += 60_000;
  await request();
  now += 60_000;
  await request();
  expect(messages.length).toBe(3);
  const tokens = messages.map(link);
  const results = await Promise.all([confirm(tokens[0]), confirm(tokens[2])]);
  expect(results.map(r => r.status).sort()).toEqual([200, 400]);
  expect(generation()).toBe(1);
  expect((await confirm(tokens[1])).status).toBe(400);
  expect(messages.length).toBe(4);
  now = start + lifetime - 1;
  await request();
  expect(messages.length).toBe(4);
  now++;
  await request();
  expect(messages.length).toBe(5);
  now += lifetime;
  expect((await confirm(link())).status).toBe(400);
  await prunePasswordResets(store.d1);
  for (const table of ["password_reset_links", "password_reset_requests"]) {
    expect(store.sqlite.prepare("SELECT count(*) AS n FROM " + table).get()?.n).toBe(0);
  }
});

function addOtherAccounts() {
  store.sqlite.exec(`
    INSERT INTO users(id,email,name,created_at,password_hash,google_sub,email_verified_at) VALUES
      ('g','g@example.test','Google',0,NULL,'g',1),
      ('both','both@example.test','両方',0,'hash','both',1),
      ('old','old@example.test','不明',0,'hash',NULL,NULL);
    INSERT INTO pending_registrations VALUES('pending','waiting@example.test','未確認','hash',1,1);
  `);
}

it("returns the same receipt for every account type and uses separate IP limits", async () => {
  await register();
  addOtherAccounts();
  const receipt = async (email: string) => {
    const r = await request(email);
    expect(r.status).toBe(202);
    return [await r.text(), Object.fromEntries(r.headers)];
  };
  const accepted = await receipt(address);
  for (const name of ["owner","g","both","old","waiting","unknown","old","g","unknown"]) {
    expect(await receipt(name + "@example.test")).toEqual(accepted);
  }
  expect(messages.length).toBe(1);
  expect(store.sqlite.prepare("SELECT count(*) AS n FROM password_reset_requests").get()?.n).toBe(6);
  const blocked = await request();
  expect(blocked.status).toBe(429);
  expect(blocked.headers.get("Retry-After")).toBe("600");
  for (let i = 0; i < 20; i++) expect((await confirm(generateOpaqueToken())).status).toBe(400);
  expect((await confirm(link())).status).toBe(429);
  expect((await login(oldPassword)).status).toBe(200);
});

it("requires deliberate activation and a fixed origin before consulting D1", async () => {
  const ready = env;
  const queries = vi.spyOn(store.d1, "prepare");
  for (const settings of [
    { PASSWORD_RESET_ENABLED: undefined }, { PASSWORD_RESET_ENABLED: "true" }, { EMAIL: undefined },
    { EMAIL_FROM: "not an address" }, { SESSION_SECRET: undefined }, { WEBHOOK_ENCRYPTION_KEY: undefined },
    ...["", "http://example.test", "https://user@example.test", origin + "/path", origin + "/..",
      origin + "?", origin + "#", origin + "/?query", origin + "/#hash"].map(APP_URL => ({ APP_URL })),
  ]) {
    env = { ...ready, ...settings };
    for (const r of [await request(), await confirm(generateOpaqueToken())]) {
      expect(r.status).toBe(503);
      expect(r.headers.get("Cache-Control")).toBe("no-store");
    }
  }
  expect(queries).not.toHaveBeenCalled();
  expect(messages.length).toBe(0);
  env = ready;
  const path = "/api/auth/password-reset/request";
  expect((await call(path, { email: address }, "", "POST", "https://other.example.test")).status).toBe(403);
  expect((await request("invalid")).status).toBe(400);
  expect((await request("x".repeat(16 * 1024))).status).toBe(413);
});

it("keeps the login card and a private, read-only page for both spellings", async () => {
  await register();
  await request();
  env.ASSETS = { fetch: async () => new Response(readFileSync("index.html", "utf8")) } as unknown as Fetcher;
  for (const path of ["/login", "/login/"]) {
    const response = await call(path + "?mode=reset#reset=" + link());
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
    const html = await response.text();
    expect(html.includes('property="og:url" content="' + origin + '/login"')).toBe(true);
    expect(html.includes("/og-login.png") && !html.includes(link()) && !html.includes("mode=reset")).toBe(true);
  }
  expect(generation()).toBe(0);
  expect((await confirm(link())).status).toBe(200);
});

it("keeps earlier links through failed delivery and does not undo a commit when completion mail fails", async () => {
  await register();
  await request();
  const first = link();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const send = vi.spyOn(env.EMAIL!, "send").mockRejectedValue(new Error(first));
  now += 60_000;
  expect((await request()).status).toBe(202);
  expect((await confirm(first)).status).toBe(200);
  await Promise.all(tasks);
  expect(send.mock.calls.length).toBe(2);
  expect(log.mock.calls.length).toBe(0);
  expect((await login(password)).status).toBe(200);
});

it("does not report a lost D1 acknowledgement as a receipt or a retryable failure", async () => {
  const previous = await register();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const batch = store.d1.batch.bind(store.d1);
  const calls = vi.spyOn(store.d1, "batch");
  calls.mockImplementationOnce(async statements => (await batch(statements)).slice(0, 1));
  const receipt = await request();
  expect(receipt.status).toBe(500);
  expect(await receipt.json()).toMatchObject({ code: "reset_unknown" });
  expect(messages.length).toBe(0);
  now += 60_000;
  await request();
  const token = link();
  calls.mockImplementationOnce(async statements => {
    await batch(statements);
    throw new Error(token);
  });
  const result = await confirm(token);
  expect(result.status).toBe(500);
  expect(await result.json()).toMatchObject({ code: "reset_unknown" });
  expect(result.headers.has("Set-Cookie")).toBe(false);
  expect(calls.mock.calls.length).toBe(3);
  expect(log.mock.calls.length).toBe(0);
  expect((await me(previous)).user).toBeNull();
  expect((await login(password)).status).toBe(200);
  expect((await confirm(token)).status).toBe(400);
  expect(generation()).toBe(1);
});

it("rechecks expiry in the write and never transfers a link to a re-registration", async () => {
  const cookie = await register();
  await request();
  const first = link();
  const batch = store.d1.batch.bind(store.d1);
  now += lifetime - 1;
  vi.spyOn(store.d1, "batch").mockImplementationOnce(statements => {
    now++;
    return batch(statements);
  });
  expect((await confirm(first)).status).toBe(400);
  expect(generation()).toBe(0);
  await request();
  const second = link();
  expect((await call("/api/auth/account", { password: oldPassword }, cookie, "DELETE")).status).toBe(200);
  expect(store.sqlite.prepare("SELECT count(*) AS n FROM password_reset_links").get()?.n).toBe(0);
  const newCookie = await register();
  expect((await confirm(second)).status).toBe(400);
  expect((await me(newCookie)).user !== null).toBe(true);
  expect(generation()).toBe(0);
});

it("rejects an old password verification that finishes after the generation changed", async () => {
  await register();
  await request();
  const issue = auth.createAdminSessionCookie;
  vi.spyOn(auth, "createAdminSessionCookie").mockImplementationOnce(async (c, id, epoch) => {
    expect((await confirm(link())).status).toBe(200);
    return issue(c, id, epoch);
  });
  const delayed = await login(oldPassword);
  expect(delayed.status).toBe(401);
  expect(delayed.headers.has("Set-Cookie")).toBe(false);
  expect((await login(password)).status).toBe(200);
});

async function roomOwner() {
  const cookie = await register();
  store.sqlite.exec(`
    INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at)
      SELECT 'room',id,'lab','研究室','{}',1 FROM users;
    INSERT INTO word_packs(id,room_id,title,created_at) VALUES('pack','room','問題集',1);
    INSERT INTO room_members(id,room_id,user_id,anonymous_token,nickname,created_at)
      SELECT 'member','room',id,hex(randomblob(16)),'部員',1 FROM users;
    INSERT INTO scores VALUES('score','room','member','pack',900,1,100,90,0,1,'2026-W01',1);
    INSERT INTO users(id,email,name,created_at) VALUES('other','other@example.test','別人',1);
    INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at) VALUES('second','other','second','別室','{}',1);
  `);
  env.TEAMS_BOT_APP_ID = crypto.randomUUID();
  env.TEAMS_BOT_APP_PASSWORD = crypto.randomUUID();
  env.TEAMS_BOT_TENANT_ID = crypto.randomUUID();
  return cookie;
}

it.each(["/api/auth/account", "/api/rooms/room"])("skips pause if reset completes during the room lookup for DELETE %s", async path => {
  const cookie = await roomOwner();
  await request();
  const prepare = store.d1.prepare.bind(store.d1);
  const lookup = vi.spyOn(store.d1, "prepare").mockImplementation(sql => {
    const statement = prepare(sql);
    if (/from "rooms"/i.test(sql)) {
      lookup.mockRestore();
      const bind = statement.bind;
      statement.bind = (...args) => {
        const bound = bind(...args);
        const raw = bound.raw;
        vi.spyOn(bound, "raw").mockImplementationOnce(async () => {
          const rows = await raw();
          expect((await confirm(link())).status).toBe(200);
          return rows;
        });
        return bound;
      };
    }
    return statement;
  });
  const response = await call(path, { password: oldPassword }, cookie, "DELETE");
  expect(generation()).toBe(1);
  expect(roomCommand.mock.calls.map(([, init]) => JSON.parse(init.body).op)).not.toContain("pause");
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ code: "signed-out" });
  expect(store.sqlite.prepare("SELECT id FROM rooms WHERE id='room'").get()).toBeDefined();
});

const teams = (cookie: string, version = "") => call("/api/rooms/room/teams-link-code", { version }, cookie);
const ticket = (cookie: string) => call("/api/r/lab/live/ticket", { tab: "a".repeat(32) }, cookie);

it("checks the live owner login before charging the room's control limit", async () => {
  const cookie = await roomOwner();
  const check = vi.spyOn(rateLimit, "checkRateLimit").mockReturnValue({ allowed: true, retryAfterSec: 0 });
  const ownerChecks = () => check.mock.calls.filter(([p]) => p.key === "live-owner:room").length;
  const body = { tab: "a".repeat(32), id: crypto.randomUUID() };
  const startRound = () => call("/api/r/lab/live/start", body, cookie);
  expect((await startRound()).status).toBe(200);
  expect(ownerChecks()).toBe(1);
  expect(roomCommand).toHaveBeenCalledTimes(1);

  await request();
  expect((await confirm(link())).status).toBe(200);
  await Promise.all(tasks);
  roomCommand.mockClear();
  const response = await startRound();
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ code: "signed-out" });
  expect(ownerChecks()).toBe(1);
  expect(roomCommand).not.toHaveBeenCalled();
});

it("rechecks the live owner login if a reset completes while loading the pack", async () => {
  const cookie = await roomOwner();
  await request();
  vi.spyOn(livePack, "readPack").mockImplementationOnce(async () => {
    expect((await confirm(link())).status).toBe(200);
    return { id: "pack", title: "問題集", words: [{ id: "word", display: "山", reading: "やま" }] };
  });
  const response = await call("/api/r/lab/live/create", { tab: "a".repeat(32), version: 0, packId: "pack" }, cookie);
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ code: "signed-out" });
  expect(generation()).toBe(1);
  expect(roomCommand).not.toHaveBeenCalled();
});

it.each(["guest", "other", "owner"] as const)("keeps the committed member link when a delayed join resumes after reset (%s)", async visitor => {
  const owner = await roomOwner();
  const id = (await me(owner)).user!.id;
  const { sqlite } = store;
  const anonymousToken = crypto.randomUUID();
  sqlite.prepare("UPDATE room_members SET user_id=NULL, anonymous_token=? WHERE id='member'").run(anonymousToken);
  const other = "dakenbu_session=" + await signSessionToken({ uid: "other", exp: now + lifetime }, env.SESSION_SECRET!);
  const join = (cookie: string, nickname: string) =>
    call("/api/r/lab/join", { anonymousToken, nickname, expectedNickname: "部員" }, cookie);
  await request();

  // Pause only the first request between the membership lookup and its write.
  let pause!: () => void, resume!: () => void;
  const read = new Promise<void>(resolve => { pause = resolve; });
  const proceed = new Promise<void>(resolve => { resume = resolve; });
  const getLogin = auth.getSignedLogin;
  vi.spyOn(auth, "getSignedLogin").mockImplementationOnce(async c => {
    pause();
    await proceed;
    return getLogin(c);
  });
  const delayed = join({ guest: "", other, owner }[visitor], "旧名");
  await read;
  // When the two logins belong to the same user, leave the original name
  // in place. The nickname precondition alone would allow the stale rename.
  const saved = {
    id: "member", linkedUserId: id,
    nickname: visitor === "owner" ? "部員" : "新名", nicknameRevision: visitor === "owner" ? 0 : 1,
  };
  try {
    expect(await (await join(owner, saved.nickname)).json()).toMatchObject({ member: saved });
    expect((await confirm(link())).status).toBe(200);
  } finally {
    resume();
  }
  const response = await delayed;
  if (visitor === "owner") {
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "signed-out" });
  } else {
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ member: saved });
  }
  expect(sqlite.prepare(`SELECT id, user_id AS linkedUserId, nickname, nickname_revision AS nicknameRevision
    FROM room_members`).all()).toEqual([saved]);
  // A new browser recovers this exact membership and its score without the room token.
  const fresh = session(await login(password));
  const recovered = await call("/api/r/lab/join", { nickname: saved.nickname }, fresh);
  expect(recovered.status).toBe(200);
  expect(await recovered.json()).toMatchObject({ member: saved });
  expect(sqlite.prepare("SELECT member_id, score FROM scores").all()).toEqual([{ member_id: "member", score: 900 }]);
});

it.each(["other", null])("keeps independent live membership (%s) after the shared device owner's reset", async userId => {
  const cookie = await roomOwner();
  const { sqlite } = store;
  const anonymousToken = crypto.randomUUID();
  sqlite.prepare(`INSERT INTO room_members(id,room_id,user_id,anonymous_token,nickname,created_at)
    VALUES('peer','room',?,?,'別部員',1)`).run(userId, anonymousToken);
  const body = { tab: "a".repeat(32), anonymousToken };
  const live = (op: string) => call("/api/r/lab/live/" + op, body, cookie);
  const viewer = () => JSON.parse(roomCommand.mock.calls.at(-1)![1].body).viewer;
  expect((await live("ticket")).status).toBe(200);
  expect(viewer()).toMatchObject({ owner: true, member: { id: "member" }, session: expect.any(Object) });

  await request();
  expect((await confirm(link())).status).toBe(200);
  await Promise.all(tasks);
  roomCommand.mockClear();
  const own = sqlite.prepare("SELECT anonymous_token AS token FROM room_members WHERE id='member'").get()!.token;
  expect((await ticket(cookie)).status).toBe(401);
  expect((await call("/api/r/lab/live/ticket", { ...body, anonymousToken: own }, cookie)).status).toBe(401);
  sqlite.exec(`INSERT INTO room_members(id,room_id,anonymous_token,nickname,created_at)
    VALUES('elsewhere','second','second-room-token','別室の部員',1)`);
  expect((await call("/api/r/lab/live/ticket", { ...body, anonymousToken: "second-room-token" }, cookie)).status).toBe(401);
  expect(roomCommand).not.toHaveBeenCalled();

  const joined = await call("/api/r/lab/join", { nickname: "別部員", anonymousToken }, cookie);
  expect(joined.status).toBe(200);
  expect(await joined.json()).toMatchObject({ member: { id: "peer", linkedUserId: userId } });
  for (const op of ["ticket", "status"]) {
    expect((await live(op)).status).toBe(200);
    expect(viewer()).toEqual({ owner: false, tab: body.tab, member: { id: "peer", nickname: "別部員" } });
  }
  expect((await live("create")).status).toBe(403);
  expect(roomCommand).toHaveBeenCalledTimes(2);
});

it.each(["slack", "discord"])("keeps %s setup across ordinary sign-in but not across a reset", async provider => {
  const cookie = await roomOwner();
  env.SLACK_CLIENT_ID = env.DISCORD_CLIENT_ID = crypto.randomUUID();
  env.SLACK_CLIENT_SECRET = env.DISCORD_CLIENT_SECRET = crypto.randomUUID();
  const exchange = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 503 }));
  async function begin() {
    const path = "/api/integrations/" + provider;
    const start = await call(path + "/connect?roomId=room&version=", undefined, cookie);
    const state = new URL(start.headers.get("Location")!).searchParams.get("state");
    const nonce = session(start);
    return (current: string) => call(path + "/callback?code=" + crypto.randomUUID() + "&state=" + state,
      undefined, current + "; " + nonce);
  }
  const ordinary = await begin();
  await ordinary(session(await login(oldPassword)));
  expect(exchange.mock.calls.length).toBe(1);
  const stale = await begin();
  await request();
  expect((await confirm(link())).status).toBe(200);
  const returned = await stale(session(await login(password)));
  expect(returned.headers.get("Location")).toBe("/login");
  expect(exchange.mock.calls.length).toBe(1);
});

it("rolls back failed changes and revokes only the owner's logins, controls and unused Teams codes", async () => {
  const cookie = await roomOwner();
  const second = session(await login(oldPassword));
  for (const device of [cookie, second]) expect((await ticket(device)).status).toBe(200);
  const { sqlite } = store;
  sqlite.exec(`
    INSERT INTO room_webhooks(id,room_id,provider,encrypted_url,url_hint,created_at,updated_at)
      VALUES('hook','room','teams_bot',hex(randomblob(32)),'Teams',1,1);
    INSERT INTO teams_link_codes(code,room_id,user_id,expires_at,created_at,notification_version)
      SELECT hex(randomblob(8)),id,owner_id,${start + lifetime},1,notification_version FROM rooms;
    INSERT INTO teams_link_codes(code,room_id,user_id,expires_at,created_at,consumed_at)
      SELECT hex(randomblob(8)),id,owner_id,${start + lifetime},1,2 FROM rooms WHERE id='room';
    INSERT INTO tournament_organizers(user_id,application_id,status,requested_at,decided_at)
      SELECT owner_id,'application','approved',1,2 FROM rooms WHERE id='room';
    INSERT INTO tournaments(id,owner_id,recovery_key,name,organizer_name,login_required,generation,created_at,expires_at)
      SELECT 'cup',owner_id,'cup','大会','運営',1,1,1,${start + lifetime} FROM rooms WHERE id='room';
    INSERT INTO tournament_matches(id,tournament_id,position,settings_json,signup_ms,player_count,outcome,result_json)
      VALUES('past','cup',1,'{}',60000,4,'completed','{}'),('match','cup',2,'{}',60000,4,NULL,NULL);
    INSERT INTO tournament_rooms(tournament_id,match_id,generation,version,match_version,open_operation,reserved_until,
      phase,login_key,login_expires,proof_hash)
      SELECT 'cup','match',1,1,1,'open',0,'lobby',login_key,expires_at,hex(randomblob(16)) FROM room_live_logins LIMIT 1;
    INSERT INTO tournament_connections SELECT 'cup',1,login_key,expires_at FROM room_live_logins;
    CREATE TRIGGER skip_password BEFORE UPDATE OF password_hash ON users BEGIN SELECT RAISE(IGNORE); END;
    CREATE TRIGGER stop_reset BEFORE DELETE ON teams_link_codes BEGIN SELECT RAISE(ABORT,'stop'); END;
  `);
  const kept = () => ["rooms","room_members","word_packs","scores","room_webhooks","tournament_organizers",
    "tournaments","tournament_matches"].map(table => sqlite.prepare("SELECT * FROM " + table).all());
  const original = kept();
  const codes = () => sqlite.prepare("SELECT room_id,consumed_at FROM teams_link_codes ORDER BY room_id,consumed_at").all();
  const before = codes();
  await request();
  const token = link();
  expect((await confirm(token, "other@example.test")).status).toBe(400);
  expect(codes()).toEqual(before);
  for (const trigger of ["skip_password", "stop_reset"]) {
    const failure = await confirm(token);
    expect(failure.status).toBeGreaterThanOrEqual(500);
    expect(generation()).toBe(0);
    expect(codes()).toEqual(before);
    expect(sqlite.prepare("SELECT count(*) AS n FROM tournament_connections").get()?.n).toBe(2);
    expect(sqlite.prepare("SELECT count(*) AS n FROM room_live_connections").get()?.n).toBe(2);
    sqlite.exec("DROP TRIGGER " + trigger);
  }
  roomCommand.mockClear();
  expect((await confirm(token)).status).toBe(200);
  await Promise.all(tasks);
  expect(roomCommand.mock.calls.length).toBe(2);
  expect(kept()).toEqual(original);
  expect(codes()).toEqual([{ room_id: "room", consumed_at: 2 }, { room_id: "second", consumed_at: null }]);
  expect(sqlite.prepare("SELECT count(*) AS n FROM room_live_logins WHERE user_id IS NULL").get()?.n).toBe(2);
  expect(sqlite.prepare("SELECT count(*) AS n FROM tournament_revocations").get()?.n).toBe(2);
  expect(sqlite.prepare("SELECT login_key,proof_hash,control_generation FROM tournament_rooms").get())
    .toEqual({ login_key: null, proof_hash: null, control_generation: 2 });
  for (const table of ["tournament_connections", "room_live_connections", "password_reset_links"]) {
    expect(sqlite.prepare("SELECT count(*) AS n FROM " + table).get()?.n).toBe(0);
  }
  for (const device of [cookie, second]) {
    expect((await ticket(device)).status).toBe(401);
    expect((await teams(device)).status).toBe(401);
    expect((await me(device)).user).toBeNull();
  }
  const fresh = session(await login(password));
  const version = sqlite.prepare("SELECT notification_version AS v FROM rooms WHERE id='room'").get()!.v as string;
  expect((await teams(fresh)).status).toBe(409);
  expect((await teams(fresh, version)).status).toBe(200);
  expect((await confirm(token)).status).toBe(400);
  expect(codes()).toEqual([{ room_id: "room", consumed_at: null }, { room_id: "second", consumed_at: null }]);
  expect((await ticket(fresh)).status).toBe(200);
});

it.each(["teams", "room", "join"])("rejects a %s write overtaken by confirmation in D1", async kind => {
  const cookie = await roomOwner();
  await request();
  const batch = store.d1.batch.bind(store.d1);
  vi.spyOn(store.d1, "batch").mockImplementationOnce(async statements => {
    expect((await confirm(link())).status).toBe(200);
    return batch(statements);
  });
  const saved = kind === "teams" ? await teams(cookie) : kind === "room"
    ? await call("/api/rooms/room", { name: "編集" }, cookie, "PATCH")
    : await call("/api/r/lab/join", { nickname: "変更" }, cookie);
  expect(saved.status).toBe(401);
  expect(generation()).toBe(1);
  expect(store.sqlite.prepare("SELECT count(*) AS n FROM teams_link_codes").get()?.n).toBe(0);
  expect(store.sqlite.prepare("SELECT name FROM rooms WHERE id='room'").get()?.name).toBe("研究室");
  expect(store.sqlite.prepare("SELECT nickname FROM room_members").get()?.nickname).toBe("部員");
});

it.each(["ABORT, 'save failed'", "IGNORE"])("allows an immediate manual retry after a failed link write (%s)", async failure => {
  await register();
  addOtherAccounts();
  await request();
  const first = link();
  now += 60_000;
  store.sqlite.exec(`CREATE TRIGGER stop_save BEFORE INSERT ON password_reset_links
    BEGIN SELECT RAISE(${failure}); END`);
  const attempt = async (email: string) => {
    const reply = await request(email);
    expect(reply.status).toBe(503);
    expect(reply.headers.get("Cache-Control")).toBe("no-store");
    expect(reply.headers.has("Set-Cookie")).toBe(false);
    const body = await reply.json();
    expect(body).toMatchObject({ code: "reset_retry" });
    return [body, Object.fromEntries(reply.headers)];
  };
  const failed = await attempt(address);
  for (const name of ["g", "both", "old", "waiting", "unknown"]) {
    expect(await attempt(name + "@example.test")).toEqual(failed);
  }
  expect(messages.length).toBe(1);
  for (const table of ["password_reset_requests", "password_reset_links"]) {
    expect(store.sqlite.prepare("SELECT count(*) AS n FROM " + table).get()?.n).toBe(1);
  }
  store.sqlite.exec("DROP TRIGGER stop_save");
  expect((await request()).status).toBe(202);
  expect(messages.length).toBe(2);
  expect((await confirm(first)).status).toBe(200);
  expect(generation()).toBe(1);
});

it("never turns a request made before registration into a usable link", async () => {
  expect((await request()).status).toBe(202);
  expect(messages.length).toBe(0);
  expect(store.sqlite.prepare("SELECT user_id FROM password_reset_links").get()?.user_id).toBeNull();
  await register();
  expect(store.sqlite.prepare("SELECT count(user_id) AS n FROM password_reset_links").get()?.n).toBe(0);
  now += lifetime;
  await prunePasswordResets(store.d1);
  expect(store.sqlite.prepare("SELECT count(*) AS n FROM password_reset_links").get()?.n).toBe(0);
});

it("distinguishes a lost response after saving a request from a failed write", async () => {
  await register();
  const batch = store.d1.batch.bind(store.d1);
  vi.spyOn(store.d1, "batch").mockImplementationOnce(async statements => {
    await batch(statements);
    throw new Error("connection lost");
  });
  const response = await request();
  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({ code: "reset_unknown" });
  expect(messages.length).toBe(0);
  expect(store.sqlite.prepare("SELECT count(*) AS n FROM password_reset_requests").get()?.n).toBe(1);
});
