import { parseWordListText } from "../../shared/csv-import";
import course from "../../../data/training.json";
import trainingExams from "virtual:training-exams";
import { DEFAULT_NOTIFY_CONFIG, type RoomMemberInfo, type WordPlayLog } from "../../shared/types";
import { CHALLENGE_WORDS } from "../../shared/physics-words";
import { readFileSync } from "node:fs";
import { pbkdf2Sync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "../db/d1.test-helper";
import worker from "../index";
import * as teamsBot from "../lib/teams-bot";
import * as secrets from "../lib/crypto";
import { decryptSecret, encryptSecret, hashPassword, sha256Base64Url, signSessionToken, verifyPassword } from "../lib/crypto";
import { roomGreeting } from "../../shared/room-greeting";
import { getJstWeekKey } from "../../shared/scoring";
import type { AppBindings } from "../lib/env";
import { clearRateLimits, recordRateLimitHit } from "../lib/rate-limit";
import { pruneLiveLogins } from "../live/logins";
import { DAY, observeHttp } from "../live/metrics";
import { pruneRoomSessions } from "./play";
import { networkBucket } from "./temporary";

const origin = "https://dakenbu.example";
const SESSION_SECRET = "test-session-secret-0123456789abcdef";
const WEBHOOK_KEY = "test-webhook-encryption-key-0123456789";
const BASE_TIME = Date.parse("2026-12-14T10:00:00+09:00");

function legacyPasswordHash(password: string): string {
  const salt = Buffer.alloc(16, 7);
  return `pbkdf2$${salt.toString("base64url")}$${pbkdf2Sync(password, salt, 100_000, 32, "sha256").toString("base64url")}`;
}

let db: ReturnType<typeof createTestD1>;
let env: AppBindings;
let execCtx: ExecutionContext;

function apiFetch(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (!headers.has("Origin")) headers.set("Origin", origin);
  if (!headers.has("Content-Type") && init.method && init.method !== "GET") {
    headers.set("Content-Type", "application/json");
  }
  const req = new Request(`${origin}${path}`, { ...init, headers });
  return worker.fetch(req, env, execCtx);
}

beforeEach(() => {
  clearRateLimits();
  db = createTestD1();
  env = {
    DB: db.d1,
    APP_URL: origin,
    SESSION_SECRET,
    WEBHOOK_ENCRYPTION_KEY: WEBHOOK_KEY,
  } as unknown as AppBindings;
  execCtx = {
    waitUntil: () => {},
    passThroughOnException: () => {},
    exports: { RoomLive: { getByName: () => ({ fetch: async () => Response.json({ ok: true }) }) } },
  } as unknown as ExecutionContext;
  // Expire both days of isolate-local HTTP counters before reusing the same clock.
  for (const kind of ["temporary", "regular"] as const) {
    observeHttp(execCtx, async () => {}, kind, undefined, BASE_TIME + 2 * DAY);
  }
  vi.spyOn(Date, "now").mockReturnValue(BASE_TIME);
});

afterEach(() => {
  db.sqlite.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function saveNotificationSettings(admin: string, headers: HeadersInit, change: object) {
  const response = await apiFetch(admin, { headers });
  const { notificationVersion: version } = await response.json() as { notificationVersion?: string };
  return apiFetch(admin + "/notifications", {
    method: "PUT", headers, body: JSON.stringify({ version, ...change }),
  });
}

async function seedRoomAndPack(options: { passcode?: string } = {}) {
  const userId = "user-1";
  const roomId = "room-1";
  const slug = "testroom01";
  const packId = "pack-1";
  const passcodeHash = options.passcode ? await hashPassword(options.passcode, WEBHOOK_KEY) : null;

  db.sqlite
    .prepare("INSERT INTO users (id, email, name, password_hash, plan, created_at) VALUES (?, ?, ?, ?, 'free', ?)")
    .run(userId, "owner@example.com", "Owner", await hashPassword("correct-password-123", WEBHOOK_KEY), BASE_TIME);
  db.sqlite
    .prepare(
      "INSERT INTO rooms (id, owner_id, slug, name, passcode_hash, notify_config_json, created_at) VALUES (?, ?, ?, ?, ?, '{}', ?)",
    )
    .run(roomId, userId, slug, "テスト研", passcodeHash, BASE_TIME);
  db.sqlite
    .prepare(
      "INSERT INTO word_packs (id, room_id, title, description, visibility, is_active, created_at) VALUES (?, ?, ?, '', 'private', 1, ?)",
    )
    .run(packId, roomId, "専門用語", BASE_TIME);
  db.sqlite
    .prepare("INSERT INTO words (id, pack_id, display, reading, hint, sort_order) VALUES (?, ?, ?, ?, NULL, ?)")
    .run("w-1", packId, "四", "し", 0); // bounds: 2..3 (si / shi)
  db.sqlite
    .prepare("INSERT INTO words (id, pack_id, display, reading, hint, sort_order) VALUES (?, ?, ?, ?, NULL, ?)")
    .run("w-2", packId, "Python", "python", 1); // bounds: 6..6

  return { userId, roomId, slug, packId };
}

function expectApiHeaders(response: Response) {
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("x-frame-options")).toBe("DENY");
  expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'");
  expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
}

function expectLiveHeaders(response: Response) {
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expectApiHeaders(response);
}

describe("temporary room API", () => {
  const id = "A".repeat(22);
  const credentials = { guest: "a".repeat(32), tab: "b".repeat(32) };
  const linkRoom = { method: "link", key: "1".repeat(32) };
  const post = (op: string, body: object) => apiFetch("/api/live/" + op, { method: "POST", body: JSON.stringify(body) });

  it("groups IPv6 by /64 and counts distinct IPv4 addresses separately", () => {
    expect(networkBucket("2001:db8::1")).toBe(networkBucket("2001:0db8:0000:0000:abcd::1"));
    expect(networkBucket("2001:db8::1")).not.toBe(networkBucket("2001:db8:0:1::1"));
    expect(networkBucket("::1")).toBe("0:0:0:0");
    expect(networkBucket("::")).toBe("0:0:0:0");
    expect(networkBucket("2001:0db8:000a:00bc:00ff:0abc:1234:5678")).toBe("2001:db8:a:bc");
    expect(networkBucket("::ffff:0.0.0.0")).toBe("0.0.0.0");
    expect(networkBucket("192.0.2.1")).not.toBe(networkBucket("192.0.2.2"));
    expect(networkBucket("::ffff:192.0.2.1")).toBe(networkBucket("192.0.2.1"));
    expect(networkBucket("0:0000:0:0:0:FFFF:C000:0201")).toBe(networkBucket("192.0.2.1"));
    expect(networkBucket("::ffff:192.0.2.2")).not.toBe(networkBucket("::ffff:192.0.2.1"));
    expect(networkBucket("::ffff:192.0.2.2")).not.toBe(networkBucket("::1"));
    for (const invalid of ["", "local", "not an IP", "999.1.1.1", "fe80::1%en0", "2001:::1", "2001:db8::1%25en0"]) {
      expect(networkBucket(invalid)).toBe("unknown");
    }
  });

  it("sends only a keyed network identifier to the quota object", async () => {
    env.observeLive = vi.fn(async () => {});
    const buckets: string[] = [];
    const reserve = async (_url: string, init: RequestInit) => {
      buckets.push(JSON.parse(String(init.body)).bucket);
      return Response.json({ error: "limited" }, { status: 429 });
    };
    execCtx = { ...execCtx, exports: { TemporaryQuota: { getByName: () => ({ fetch: reserve }) } } } as unknown as ExecutionContext;
    async function limited(ip: string) {
      const response = await apiFetch("/api/live/create", {
        method: "POST", headers: { "CF-Connecting-IP": ip }, body: JSON.stringify({ ...linkRoom, packId: "preset-ja-daily" }),
      });
      expect(response.status).toBe(429);
      expectLiveHeaders(response);
    }
    await limited("192.0.2.1");
    expect(env.observeLive).toHaveBeenCalledWith("temporary", [
      { type: "quality", day: Math.floor((BASE_TIME + 32_400_000) / 86_400_000), reason: "creation", count: 1 },
    ]);
    await limited("::ffff:192.0.2.1");
    await limited("::ffff:192.0.2.2");
    env.SESSION_SECRET = crypto.randomUUID();
    await limited("192.0.2.1");
    expect(buckets).toHaveLength(4);
    expect(buckets[0]).toBe(buckets[1]);
    expect(buckets[0]).not.toContain("192.0.2.1");
    expect(buckets[0]).not.toBe(await sha256Base64Url("192.0.2.1"));
    expect(buckets[0]).not.toBe(buckets[2]);
    expect(buckets[0]).not.toBe(buckets[3]);
    // The next control request flushes the other three refusals after 10s,
    // independently of whether the new request is valid.
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 10_000);
    expect((await post("create", {})).status).toBe(400);
    expect(env.observeLive).toHaveBeenCalledTimes(2);
    expect(env.observeLive).toHaveBeenLastCalledWith("temporary", [
      { type: "quality", day: Math.floor((BASE_TIME + 32_400_000) / 86_400_000), reason: "creation", count: 3 },
    ]);
  });

  it("never dispatches malformed invitations, an unlisted pack or a second creation command", async () => {
    expect((await post("create", { ...linkRoom, packId: "private-pack" })).status).toBe(400);
    expect((await post(id + "/create", { ...credentials, packId: "preset-ja-daily" })).status).toBe(400);
    expect((await post(id + "/cancel", { ...credentials, lease: crypto.randomUUID() })).status).toBe(400);
    expect((await post(id + "/confirmed", { ...credentials, lease: crypto.randomUUID() })).status).toBe(400);
    expect((await post("short/history", credentials)).status).toBe(400);
    expect((await post(id + "/history", { nickname: "部員", owner: true })).status).toBe(400);
    expect((await post(id + "/ticket", { ...credentials, guest: "x" })).status).toBe(400);
    const req = new Request(origin + "/api/live/" + id + "/socket", { headers: { Upgrade: "websocket" } });
    expect((await worker.fetch(req, env, execCtx)).status).toBe(403);
  });

  it("permits large final logs but never oversized controls or an invalid temporary submission", async () => {
    const dispatch = vi.fn(async () => Response.json({ receipt: "accepted" }));
    execCtx = { ...execCtx, exports: {
      TemporaryLive: { getByName: () => ({ fetch: dispatch }) },
    } } as unknown as ExecutionContext;
    const item = { wordId: "one", completedAtMs: 1, correctKeys: 1, missKeys: 0, completed: true };
    const data = { ...credentials, id: crypto.randomUUID(), wordLogs: Array(1081).fill(item) };
    expect((await post(id + "/scores", data)).status).toBe(200);
    expect((await post(id + "/history", data)).status).toBe(413);
    expect((await post(id + "/scores", { ...data, wordLogs: Array(1082).fill(item) })).status).toBe(400);
    expect((await post(id + "/scores", { ...data, wordLogs: [{ ...item, completedAtMs: -1 }] })).status).toBe(400);
    expect((await post(id + "/scores", { ...data, pad: "a".repeat(260000) })).status).toBe(413);
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it("applies live headers even when the upstream HTTP response has immutable headers", async () => {
    // A fetch response carries an immutable header guard. Use an inline
    // response so this also runs without a Worker runtime or a network.
    const raw = await fetch("data:application/json," + encodeURIComponent(JSON.stringify({ results: [] })));
    expect(() => raw.headers.set("cache-control", "no-store")).toThrow(TypeError);
    execCtx = { ...execCtx, exports: {
      TemporaryLive: { getByName: () => ({ fetch: async () => raw }) },
    } } as unknown as ExecutionContext;
    const response = await post(id + "/history", credentials);
    expect(response.status).toBe(200);
    expectLiveHeaders(response);
    expect(await response.json()).toEqual({ results: [] });
  });

  it("confirms a creation even when it outlives the browser deadline and the observer is still pending", async () => {
    const confirmations: { op: string; openedAt: number }[] = [];
    const tasks: Promise<unknown>[] = [];
    let resolve!: () => void;
    const pending = new Promise<void>(r => { resolve = r; });
    env.observeLive = vi.fn(() => pending);
    const expiresAt = BASE_TIME + 62 * 60000;
    const dispatch = async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (body.op === "create") {
        vi.mocked(Date.now).mockReturnValue(BASE_TIME + 12_001);
        return Response.json({ host: crypto.randomUUID() });
      }
      confirmations.push({ op: body.op, openedAt: body.openedAt });
      return Response.json({ ok: true });
    };
    execCtx = { ...execCtx, waitUntil: (p: Promise<unknown>) => tasks.push(p), exports: {
      TemporaryLive: { getByName: () => ({ fetch: dispatch }) },
      TemporaryQuota: { getByName: () => ({ fetch: async () => Response.json({ ok: true, expiresAt }) }) },
    } } as unknown as ExecutionContext;
    const created = await post("create", { ...linkRoom, packId: "preset-ja-daily" });
    expect(created.status).toBe(201);
    expect(env.observeLive).toHaveBeenCalledWith("temporary", [
      { type: "open", day: Math.floor((BASE_TIME + 12_001 + 32_400_000) / 86_400_000), save: false },
    ]);
    expect(confirmations).toEqual([{ op: "confirmed", openedAt: BASE_TIME + 12_001 }]);
    resolve();
    await Promise.all(tasks);
    expect(env.observeLive).toHaveBeenCalledOnce();
  });

  it("never forwards account fields, client authority or an arbitrary lifetime to the room", async () => {
    env.observeLive = vi.fn(async () => {});
    const expiresAt = BASE_TIME + 62 * 60000;
    const reserve = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true, expiresAt }));
    const host = crypto.randomUUID();
    const dispatch = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      return Response.json(body.op === "create" ? { host, openedAt: BASE_TIME - 1 } : body);
    });
    execCtx = { ...execCtx, exports: {
      TemporaryLive: { getByName: () => ({ fetch: dispatch }) },
      TemporaryQuota: { getByName: () => ({ fetch: reserve }) },
    } } as unknown as ExecutionContext;
    const packId = "preset-ja-daily";
    const extras = { expiresAt: 1, nickname: "部員", anonymousToken: "room-token", owner: true, saveHistory: true };
    const created = await post("create", { ...extras, ...linkRoom, packId });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ id: expect.any(String), guest: expect.stringMatching(/^[0-9a-f]{32}$/), host, expiresAt, now: BASE_TIME });
    expect(env.observeLive).toHaveBeenCalledOnce();
    expect(env.observeLive).toHaveBeenCalledWith("temporary", [
      { type: "open", day: Math.floor((BASE_TIME + 32_400_000) / 86_400_000), save: false },
    ]);
    const lease = JSON.parse(String(reserve.mock.calls[0][1].body)).id;
    expect(JSON.parse(String(dispatch.mock.calls[0][1].body))).toEqual({ op: "create", lease, packId, expiresAt, guest: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(JSON.parse(String(dispatch.mock.calls[1][1].body))).toEqual({ op: "confirmed", lease, openedAt: BASE_TIME });
    expect(JSON.parse(String(reserve.mock.calls[0][1].body))).toEqual({ id: expect.any(String), bucket: expect.any(String) });
    // The room confirms this lease before it returns a host credential.
    const response = await post(id + "/history", { ...extras, ...credentials, op: "create" });
    expectLiveHeaders(response);
    expectLiveHeaders(await post(id + "/status", credentials));
    expect(await response.json()).toEqual({ op: "history", ...credentials });
    expect(reserve).toHaveBeenCalledOnce();
    expect(db.sqlite.prepare("SELECT * FROM room_members").all()).toEqual([]);
  });

  it.each(["reserve", "invalid expiry", "rejected", "exception", "invalid JSON", "missing host",
    "lost cancellation"] as const)("handles failed room creation (%s)", async failure => {
    env.observeLive = vi.fn(async () => {});
    const events: string[] = [];
    const tasks: Promise<unknown>[] = [];
    const ids = new Set<string>();
    const rooms = new Set<string>();
    const cancelled = Response.json({ ok: true });
    const released = Response.json({ ok: true });
    const quota = async (_url: string, init: RequestInit) => {
      const { id, bucket } = JSON.parse(String(init.body));
      ids.add(id);
      events.push(bucket ? "reserve" : "release");
      if (!bucket) return released;
      if (bucket && failure === "reserve") throw new Error("quota unavailable");
      if (bucket && failure === "invalid expiry") return Response.json({});
      return Response.json({ ok: true, expiresAt: BASE_TIME + 62 * 60000 });
    };
    const dispatch = async (_url: string, init: RequestInit) => {
      const { op, lease } = JSON.parse(String(init.body));
      ids.add(lease);
      events.push(op);
      if (op === "cancel") {
        if (failure === "lost cancellation") throw new Error("room unavailable");
        return cancelled;
      }
      if (failure === "rejected") return Response.json({ error: "test" }, { status: 503 });
      if (failure === "exception" || failure === "lost cancellation") throw new Error("response lost");
      if (failure === "invalid JSON") return new Response("");
      if (failure === "missing host") return Response.json({});
      return Response.json({ host: crypto.randomUUID() });
    };
    execCtx = { ...execCtx, waitUntil: (promise: Promise<unknown>) => tasks.push(promise), exports: {
      TemporaryLive: { getByName: (name: string) => { rooms.add(name); return { fetch: dispatch }; } },
      TemporaryQuota: { getByName: () => ({ fetch: quota }) },
    } } as unknown as ExecutionContext;
    const response = await post("create", { ...linkRoom, packId: "preset-ja-daily" });
    await Promise.all(tasks);
    expect(env.observeLive).not.toHaveBeenCalled();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: expect.any(String) });
    expect(ids.size).toBe(1);
    expect(rooms.size).toBeLessThanOrEqual(1);
    const expected = ["reserve"];
    if (failure !== "reserve" && failure !== "invalid expiry") {
      expected.push("create");
      if (failure !== "rejected") expected.push("cancel");
    }
    if (failure !== "lost cancellation" && failure !== "reserve") expected.push("release");
    expect(events).toEqual(expected);
    expect(cancelled.bodyUsed).toBe(expected.includes("cancel") && failure !== "lost cancellation");
    expect(released.bodyUsed).toBe(expected.includes("release"));
  });
});

describe("API security headers and CSRF defense", () => {
  it("sets strict security headers on API responses", async () => {
    const res = await apiFetch("/api/health");
    expect(res.status).toBe(200);
    expectApiHeaders(res);
  });

  it("blocks cross-origin and non-JSON state-changing API requests", async () => {
    const badCt = await apiFetch("/api/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "{}",
    });
    expect(badCt.status).toBe(415);

    const badOrigin = await apiFetch("/api/auth/logout", {
      method: "POST",
      headers: { Origin: "https://attacker.example", "Content-Type": "application/json" },
    });
    expect(badOrigin.status).toBe(403);

    const crossSite = await apiFetch("/api/auth/logout", {
      method: "POST",
      headers: { "Sec-Fetch-Site": "cross-site", "Content-Type": "application/json" },
    });
    expect(crossSite.status).toBe(403);

    const ok = await apiFetch("/api/auth/logout", { method: "POST" });
    expect(ok.status).toBe(200);
  });

  it("enforces per-route request body size limits", async () => {
    const hugeAuth = await apiFetch("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "a@example.com", password: "x".repeat(20_000) }),
    });
    expect(hugeAuth.status).toBe(413);

    const hugeScore = await apiFetch("/api/r/nonexistent/scores", {
      method: "POST",
      body: JSON.stringify({ pad: "x".repeat(270_000) }),
    });
    expect(hugeScore.status).toBe(413);
  });
});

describe("Room join & passcode hardening", () => {
  it("always mints a fresh server UUID anonymousToken instead of trusting client input", async () => {
    const { slug } = await seedRoomAndPack();
    const res = await apiFetch(`/api/r/${slug}/join`, {
      method: "POST",
      body: JSON.stringify({ nickname: "太郎", anonymousToken: "12345678-chosen-by-client" }),
    });
    expect(res.status).toBe(201);
    const data = (await res.json()) as { anonymousToken: string };
    expect(data.anonymousToken).not.toBe("12345678-chosen-by-client");
    expect(data.anonymousToken).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("0015 は既存の参加者と英字の合格を保ち、名前の変更番号だけを初期化する", async () => {
    const { roomId, slug } = await seedRoomAndPack();
    db.sqlite.exec("ALTER TABLE room_members DROP COLUMN nickname_revision");
    db.sqlite.prepare(`INSERT INTO room_members(id, room_id, nickname, anonymous_token, created_at)
      VALUES ('existing-member', ?, 'A', 'test-only-existing-member', 1234)`).run(roomId);
    const examId = trainingExams[0].id;
    db.sqlite.prepare("INSERT INTO room_training_passes(member_id, exam_id, guided) VALUES ('existing-member', ?, 1)").run(examId);
    db.sqlite.exec(readFileSync("drizzle/0015_room_member_nickname_revision.sql", "utf8"));
    const read = () => db.sqlite.prepare(`SELECT m.nickname, m.nickname_revision, m.created_at, p.guided
      FROM room_members m JOIN room_training_passes p ON p.member_id = m.id
      WHERE m.id = 'existing-member' AND p.exam_id = ?`).get(examId);
    expect(read()).toEqual({ nickname: "A", nickname_revision: 0, created_at: 1234, guided: 1 });
    const res = await apiFetch(`/api/r/${slug}/join`, {
      method: "POST", body: JSON.stringify({ nickname: "B", anonymousToken: "test-only-existing-member", expectedNickname: "A" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ member: {
      id: "existing-member", nickname: "B", nicknameRevision: 1, training: { passes: [{ examId, guided: true }] },
    } });
    expect(read()).toEqual({ nickname: "B", nickname_revision: 1, created_at: 1234, guided: 1 });
  });

  it("入室と改名の古い要求は、先に確定した別タブの名前を戻さない", async () => {
    const { slug } = await seedRoomAndPack();
    async function join(nickname: string, anonymousToken?: string, expectedNickname?: string) {
      const res = await apiFetch(`/api/r/${slug}/join`, {
        method: "POST", body: JSON.stringify({ nickname, anonymousToken, expectedNickname }),
      });
      expect(res.status).toBe(anonymousToken ? 200 : 201);
      return await res.json() as { member: { id: string; nickname: string; nicknameRevision: number }; anonymousToken: string };
    }
    const a = await join("A");
    expect(a.member.nicknameRevision).toBe(0);
    for (const name of ["A2", "A", "A1"]) {
      const { member } = await join(name, a.anonymousToken, "A");
      expect(member.id).toBe(a.member.id);
      expect(member.nickname).toBe("A2");
      expect(member.nicknameRevision).toBe(1);
    }
    expect((await join("A2", a.anonymousToken, "A2")).member.nicknameRevision).toBe(1);
    expect((await join("A3", a.anonymousToken, "A2")).member).toMatchObject({ nickname: "A3", nicknameRevision: 2 });
    expect((await join("A4", a.anonymousToken)).member).toMatchObject({ nickname: "A4", nicknameRevision: 3 });
    expect((await join("A", a.anonymousToken, "A4")).member).toMatchObject({ nickname: "A", nicknameRevision: 4 });
    expect((await join("A")).member.nicknameRevision).toBe(0);
  });

  it("allows many valid joins from a shared IP while blocking after 10 failed passcode attempts", async () => {
    const { slug } = await seedRoomAndPack({ passcode: "secret123" });
    // Shared university NAT: 12 students entering the right passcode all succeed
    for (let i = 0; i < 12; i++) {
      const ok = await apiFetch(`/api/r/${slug}/join`, {
        method: "POST",
        headers: { "CF-Connecting-IP": "203.0.113.10" },
        body: JSON.stringify({ nickname: `学生${i}`, passcode: "secret123" }),
      });
      expect(ok.status).toBe(201);
    }
    // 10 failed attempts are allowed to try, then the 11th is rate-limited
    for (let i = 0; i < 10; i++) {
      const r = await apiFetch(`/api/r/${slug}/join`, {
        method: "POST",
        headers: { "CF-Connecting-IP": "203.0.113.10" },
        body: JSON.stringify({ nickname: "攻撃者", passcode: `wrong-${i}` }),
      });
      expect(r.status).toBe(403);
    }
    // Simulate isolate restart (wipe in-memory buckets): D1-backed limit must still block!
    clearRateLimits();
    const blocked = await apiFetch(`/api/r/${slug}/join`, {
      method: "POST",
      headers: { "CF-Connecting-IP": "203.0.113.10" },
      body: JSON.stringify({ nickname: "攻撃者", passcode: "secret123" }),
    });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
  });
});

describe("Score anti-cheat validation", () => {
  async function startPlaySession(slug: string, packId: string) {
    const joinRes = await apiFetch(`/api/r/${slug}/join`, {
      method: "POST",
      body: JSON.stringify({ nickname: "部員A" }),
    });
    expect(joinRes.status).toBe(201);
    const { anonymousToken } = (await joinRes.json()) as { anonymousToken: string };
    const sessRes = await apiFetch(`/api/r/${slug}/sessions`, {
      method: "POST",
      body: JSON.stringify({ anonymousToken, packId }),
    });
    expect(sessRes.status).toBe(200);
    const { sessionId } = (await sessRes.json()) as { sessionId: string };
    return { anonymousToken, sessionId };
  }

  const python = { wordId: "w-2", completedAtMs: 5000, correctKeys: 6, missKeys: 0, completed: true };

  async function scoreSubmitter() {
    const { slug, packId } = await seedRoomAndPack();
    const session = await startPlaySession(slug, packId);
    return (wordLogs: WordPlayLog[], durationMs = 60_000) => apiFetch(`/api/r/${slug}/scores`, {
      method: "POST", body: JSON.stringify({
        ...session, durationMs, wordLogs,
        correctKeys: wordLogs.reduce((total, log) => total + log.correctKeys, 0),
        missKeys: wordLogs.reduce((total, log) => total + log.missKeys, 0),
        completedWords: wordLogs.filter(log => log.completed).length,
      }),
    });
  }

  async function expectScoreError(response: Response, error: string) {
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error });
  }

  it("checks the greeting key count and only accepts it as the first room prompt", async () => {
    const { slug, packId } = await seedRoomAndPack();
    const session = await startPlaySession(slug, packId);
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 60_000);
    const greeting = { wordId: roomGreeting(BASE_TIME).id, correctKeys: "ohayougozaimasu".length };
    const packWord = { wordId: "w-2", correctKeys: 6 };
    const submit = (words: typeof greeting[]) => apiFetch(`/api/r/${slug}/scores`, {
      method: "POST", body: JSON.stringify({
        ...session, durationMs: 60_000, correctKeys: words.reduce((n, w) => n + w.correctKeys, 0),
        missKeys: 0, completedWords: words.length,
        wordLogs: words.map((word, i) => ({ ...word, completedAtMs: (i + 1) * 5000, missKeys: 0, completed: true })),
      }),
    });
    await expectScoreError(await submit([{ ...greeting, correctKeys: 1 }]), "打鍵数に異常値が検出されました");
    await expectScoreError(await submit([packWord, greeting]), "不正なお題IDが含まれています");
    expect((await submit([greeting, packWord])).status).toBe(200);
  });

  it.each([
    ["明日", "あした", "asu", 4],
    ["客", "きゃく", "kilyaku", 6],
  ] as const)("checks gaps between valid spellings of %s for room scores", async (display, reading, valid, gap) => {
    const { slug, packId } = await seedRoomAndPack();
    db.sqlite.prepare("UPDATE words SET display = ?, reading = ? WHERE id = 'w-1'").run(display, reading);
    const session = await startPlaySession(slug, packId);
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 60_000);
    const submit = (correctKeys: number) => apiFetch(`/api/r/${slug}/scores`, {
      method: "POST", body: JSON.stringify({
        ...session, durationMs: 60_000, correctKeys, missKeys: 0, completedWords: 1,
        wordLogs: [{ wordId: "w-1", completedAtMs: 3000, correctKeys, missKeys: 0, completed: true }],
      }),
    });
    for (const keys of [2, gap, "myounichi".length]) {
      await expectScoreError(await submit(keys), "打鍵数に異常値が検出されました");
    }
    expect((await submit(valid.length)).status).toBe(200);
  });

  it("rejects early submissions even with small keystroke counts", async () => {
    const submit = await scoreSubmitter();
    for (const elapsed of [10_000, 54_999]) {
      vi.mocked(Date.now).mockReturnValue(BASE_TIME + elapsed);
      await expectScoreError(await submit([python], elapsed), "経過時間が不整合のためスコアを拒否しました");
    }
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 55_000);
    expect((await submit([python])).status).toBe(200);
  });

  it("limits reported duration to 70 seconds independently of typing speed", async () => {
    const submit = await scoreSubmitter();
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 60_000);
    await expectScoreError(await submit([python], 65_001), "プレイ時間が不整合のためスコアを拒否しました");
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 120_000);
    for (const duration of [120_000, 70_001]) {
      await expectScoreError(await submit([python], duration), "スコアデータの形式が不正です");
    }
    const valid = await submit([python], 70_000);
    expect(valid.status).toBe(200);
    expect(await valid.json()).toMatchObject({ result: { correctKeys: 6, score: 60 } });
  });

  it.each([
    [60_000, 60_000],
    [65_000, 60_000],
    [60_000, 59_900],
    [65_000, 59_900],
    [65_000, 60_100],
  ] as const)("enforces 18 keys/sec over 60 seconds for a reported %i ms (last key at %i ms)", async (duration, lastKeyMs) => {
    const submit = await scoreSubmitter();
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + duration + 1000);
    const run = (keys: number) => {
      const length = Math.ceil(keys / 6);
      const wordLogs = Array.from({ length }, (_, i) => {
        const correctKeys = Math.min(6, keys - i * 6);
        const completedAtMs = Math.floor((i + 1) * lastKeyMs / length);
        return { ...python, correctKeys, completed: correctKeys === 6, completedAtMs };
      });
      expect(wordLogs.reduce((total, log) => total + log.correctKeys, 0)).toBe(keys);
      expect(wordLogs.at(-1)?.completedAtMs).toBe(lastKeyMs);
      return submit(wordLogs, duration);
    };
    for (const keys of [1081, 1140, 2160]) {
      await expectScoreError(await run(keys), "物理的に不可能な打鍵速度のため拒否しました");
    }
    const valid = await run(1080);
    expect(valid.status).toBe(200);
    expect(await valid.json()).toMatchObject({
      result: { correctKeys: 1080, missKeys: 0, completedWords: 180, keysPerSec: 18, wpm: 216, accuracy: 100, score: 10800 },
    });
  });

  it("never accepts client-reported score when wordLogs is empty", async () => {
    const { slug, packId } = await seedRoomAndPack();
    const { anonymousToken, sessionId } = await startPlaySession(slug, packId);

    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 60_000);
    const res = await apiFetch(`/api/r/${slug}/scores`, {
      method: "POST",
      body: JSON.stringify({
        anonymousToken,
        sessionId,
        durationMs: 60_000,
        correctKeys: 1500,
        missKeys: 0,
        completedWords: 100,
        wordLogs: [],
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ result: { score: 0, correctKeys: 0, completedWords: 0 } });
    expect(db.sqlite.prepare("SELECT score, correct_keys, completed_words FROM scores").all())
      .toEqual([{ score: 0, correct_keys: 0, completed_words: 0 }]);
  });

  it("rejects out-of-bounds keystrokes, non-monotonic timestamps, and mid-run incomplete logs", async () => {
    const submit = await scoreSubmitter();
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 60_000);
    const first = { wordId: "w-1", completedAtMs: 10_000, correctKeys: 2, missKeys: 0, completed: true };
    const last = { ...python, completedAtMs: 20_000 };
    await expectScoreError(await submit([{ ...python, correctKeys: 12 }]), "打鍵数に異常値が検出されました");
    await expectScoreError(await submit([first, python]), "プレイ時刻に異常値が検出されました");
    await expectScoreError(await submit([{ ...first, correctKeys: 1, completed: false }, last]), "プレイログの形式が不正です");
    expect(db.sqlite.prepare("SELECT id FROM scores").all()).toEqual([]);
    const accepted = await submit([first, last]);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ result: { correctKeys: 8, completedWords: 2, score: 80 } });
  });

  it("accepts legitimate kunrei/hepburn runs with trailing incomplete word and blocks session replay", async () => {
    const { slug, packId } = await seedRoomAndPack();
    const { anonymousToken, sessionId } = await startPlaySession(slug, packId);
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 60_500);

    const payload = {
      anonymousToken,
      sessionId,
      durationMs: 60_000,
      correctKeys: 14,
      missKeys: 1,
      completedWords: 3,
      wordLogs: [
        { wordId: "w-1", completedAtMs: 10_000, correctKeys: 2, missKeys: 0, completed: true }, // si
        { wordId: "w-1", completedAtMs: 25_000, correctKeys: 3, missKeys: 1, completed: true }, // shi
        { wordId: "w-2", completedAtMs: 45_000, correctKeys: 6, missKeys: 0, completed: true }, // python
        { wordId: "w-2", completedAtMs: 60_000, correctKeys: 3, missKeys: 0, completed: false }, // pyt...
      ],
    };

    const first = await apiFetch(`/api/r/${slug}/scores`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    expect(first.status).toBe(200);
    const { result } = (await first.json()) as {
      result: { correctKeys: number; missKeys: number; completedWords: number };
    };
    expect(result.correctKeys).toBe(14);
    expect(result.missKeys).toBe(1);
    expect(result.completedWords).toBe(3);

    // Replay of same sessionId must be rejected
    const replay = await apiFetch(`/api/r/${slug}/scores`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    await expectScoreError(replay, "セッションが無効または送信済みです");
    expect(db.sqlite.prepare("SELECT correct_keys FROM scores").all()).toEqual([{ correct_keys: 14 }]);
  });
});

describe("Auth, visits, and webhook test rate limits", () => {
  it("rate-limits /api/auth/login attempts", async () => {
    await seedRoomAndPack();
    for (let i = 0; i < 10; i++) {
      const r = await apiFetch("/api/auth/login", {
        method: "POST",
        headers: { "CF-Connecting-IP": "198.51.100.7" },
        body: JSON.stringify({ email: "owner@example.com", password: "wrong-password" }),
      });
      expect(r.status).toBe(401);
    }
    // Simulate isolate restart: D1-backed login limit must still enforce lockout
    clearRateLimits();
    const blocked = await apiFetch("/api/auth/login", {
      method: "POST",
      headers: { "CF-Connecting-IP": "198.51.100.7" },
      body: JSON.stringify({ email: "owner@example.com", password: "correct-password-123" }),
    });
    expect(blocked.status).toBe(429);
  });

  it("rate-limits /api/visits view bursts per IP", async () => {
    for (let i = 0; i < 30; i++) {
      const r = await apiFetch("/api/visits", {
        method: "POST",
        headers: { "CF-Connecting-IP": "198.51.100.8" },
        body: JSON.stringify({ event: "view", device: "desktop", source: "direct" }),
      });
      expect(r.status).toBe(201);
    }
    const blocked = await apiFetch("/api/visits", {
      method: "POST",
      headers: { "CF-Connecting-IP": "198.51.100.8" },
      body: JSON.stringify({ event: "view", device: "desktop", source: "direct" }),
    });
    expect(blocked.status).toBe(429);
  });

  it.each([["test", 5], ["digest", 3]] as const)("rate-limits manual %s sends per room", async (kind, limit) => {
    const { userId, roomId } = await seedRoomAndPack();
    const webhookUrl = "https://hooks.slack.com/services/T01234567/B01234567/abcdefghijklmnop";
    const encryptedUrl = await encryptSecret(webhookUrl, WEBHOOK_KEY);
    db.sqlite
      .prepare(
        "INSERT INTO room_webhooks (id, room_id, provider, encrypted_url, url_hint, enabled, created_at, updated_at) VALUES (?, ?, 'slack', ?, 'https://hooks.slack.com/...mnop', 1, ?, ?)",
      )
      .run("wh-1", roomId, encryptedUrl, BASE_TIME, BASE_TIME);

    const sessionToken = await signSessionToken(
      { uid: userId, exp: BASE_TIME + 3600_000 },
      SESSION_SECRET,
    );
    const post = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", post);
    const send = () => apiFetch(`/api/rooms/${roomId}/webhook/${kind}`, {
      method: "POST",
      headers: { Cookie: `dakenbu_session=${sessionToken}` },
    });
    for (let i = 0; i < limit; i++) expect((await send()).status).toBe(200);
    const blocked = await send();
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("60");
    expect(post).toHaveBeenCalledTimes(limit);
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 60_001);
    expect((await send()).status).toBe(200);
  });

  it("rate-limits /sessions bursts per member across isolates", async () => {
    const { slug, packId } = await seedRoomAndPack();
    const joinRes = await apiFetch(`/api/r/${slug}/join`, {
      method: "POST",
      body: JSON.stringify({ nickname: "部員B" }),
    });
    const { anonymousToken } = (await joinRes.json()) as { anonymousToken: string };

    for (let i = 0; i < 10; i++) {
      const r = await apiFetch(`/api/r/${slug}/sessions`, {
        method: "POST",
        body: JSON.stringify({ anonymousToken, packId }),
      });
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ sessionId: expect.any(String) });
    }
    // A new Worker isolate must still see the D1-backed member limit.
    clearRateLimits();
    const blocked = await apiFetch(`/api/r/${slug}/sessions`, {
      method: "POST",
      body: JSON.stringify({ anonymousToken, packId }),
    });
    expect(blocked.status).toBe(429);
  });

  it("prevents Google OAuth pre-hijacking of unverified password accounts and unverified emails", async () => {
    await seedRoomAndPack();
    env = {
      ...env,
      GOOGLE_CLIENT_ID: "test-google-client-id",
      GOOGLE_CLIENT_SECRET: "test-google-client-secret",
    };

    const runCallback = (profile: Record<string, unknown>) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes("oauth2.googleapis.com/token")) {
            return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
          }
          if (url.includes("googleapis.com/oauth2/v3/userinfo")) {
            return new Response(JSON.stringify(profile), { status: 200 });
          }
          return new Response("not found", { status: 404 });
        }),
      );
      return apiFetch("/api/auth/google/callback?code=abc&state=st123", {
        method: "GET",
        headers: { Cookie: "dakenbu_oauth_state=st123" },
      });
    };

    // 1. Existing password-registered account must NOT be auto-linked
    const preHijack = await runCallback({
      sub: "google-sub-999",
      email: "owner@example.com",
      email_verified: true,
      name: "Owner",
    });
    expect(preHijack.status).toBe(302);
    expect(preHijack.headers.get("location")).toBe("/login?auth_error=email_exists");
    const row = db.sqlite
      .prepare("SELECT google_sub FROM users WHERE email = ?")
      .get("owner@example.com") as { google_sub: string | null };
    expect(row.google_sub).toBeNull();

    // A reassigned email with a new Google sub must not inherit a Google-only account.
    db.sqlite.prepare(`INSERT INTO users (id, email, name, google_sub, plan, created_at)
      VALUES (?, ?, ?, ?, 'free', ?)`).run(
      "google-owner", "reassigned@example.com", "Original", "google-sub-original", BASE_TIME,
    );
    const reassigned = await runCallback({
      sub: "google-sub-new",
      email: "reassigned@example.com",
      email_verified: true,
      name: "New owner",
    });
    expect(reassigned.headers.get("location")).toBe("/login?auth_error=email_exists");
    expect(reassigned.headers.get("set-cookie") ?? "").not.toContain("dakenbu_session=");
    const original = db.sqlite.prepare("SELECT google_sub FROM users WHERE id = ?")
      .get("google-owner") as { google_sub: string };
    expect(original.google_sub).toBe("google-sub-original");

    const sameAccount = await runCallback({
      sub: "google-sub-original",
      email: "reassigned@example.com",
      email_verified: true,
      name: "Original",
    });
    expect(sameAccount.headers.get("location")).toBe("/dashboard");

    // 2. Unverified Google email must be rejected
    const unverified = await runCallback({
      sub: "google-sub-unverified",
      email: "newuser@example.com",
      email_verified: false,
      name: "Unverified",
    });
    expect(unverified.status).toBe(302);
    expect(unverified.headers.get("location")).toBe("/login?auth_error=unverified_email");
  });
});

describe("Stored password and public read regressions", () => {
  it("upgrades legacy admin passwords and room passcodes after successful verification", async () => {
    const { slug, roomId } = await seedRoomAndPack({ passcode: "room-secret" });
    db.sqlite.prepare("UPDATE users SET password_hash = ? WHERE email = ?")
      .run(legacyPasswordHash("correct-password-123"), "owner@example.com");
    db.sqlite.prepare("UPDATE rooms SET passcode_hash = ? WHERE id = ?")
      .run(legacyPasswordHash("room-secret"), roomId);

    const login = await apiFetch("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "owner@example.com", password: "correct-password-123" }),
    });
    expect(login.status).toBe(200);
    const userHash = db.sqlite.prepare("SELECT password_hash AS hash FROM users WHERE email = ?")
      .get("owner@example.com") as { hash: string };
    expect(userHash.hash).toMatch(/^pbkdf2h\$100000\$/);
    expect(await verifyPassword("correct-password-123", userHash.hash, WEBHOOK_KEY)).toBe(true);
    expect(await verifyPassword("correct-password-123", userHash.hash, "different-stable-secret")).toBe(false);

    const join = await apiFetch(`/api/r/${slug}/join`, {
      method: "POST",
      body: JSON.stringify({ nickname: "部員", passcode: "room-secret" }),
    });
    expect(join.status).toBe(201);
    const roomHash = db.sqlite.prepare("SELECT passcode_hash AS hash FROM rooms WHERE id = ?")
      .get(roomId) as { hash: string };
    expect(roomHash.hash).toMatch(/^pbkdf2h\$100000\$/);
  });

  it("does not write preset packs on anonymous room GETs, even for unknown slugs", async () => {
    const { slug, packId } = await seedRoomAndPack();
    const before = db.sqlite.prepare("SELECT total_changes() AS changes").get() as { changes: number };
    expect((await apiFetch("/api/r/unknown-slug")).status).toBe(404);
    expect((await apiFetch(`/api/r/${slug}`)).status).toBe(200);
    expect((await apiFetch(`/api/r/${slug}/packs/${packId}/words`)).status).toBe(200);
    expect((await apiFetch(`/api/r/${slug}/ranking?packId=${packId}`)).status).toBe(200);
    const after = db.sqlite.prepare("SELECT total_changes() AS changes").get() as { changes: number };
    expect(after.changes).toBe(before.changes);
  });

  it("prunes expired room play sessions while retaining active sessions", async () => {
    const { slug, packId } = await seedRoomAndPack();
    const join = await apiFetch(`/api/r/${slug}/join`, {
      method: "POST", body: JSON.stringify({ nickname: "部員" }),
    });
    const { anonymousToken } = await join.json() as { anonymousToken: string };
    const start = await apiFetch(`/api/r/${slug}/sessions`, {
      method: "POST", body: JSON.stringify({ anonymousToken, packId }),
    });
    expect(start.status).toBe(200);
    db.sqlite.prepare(`INSERT INTO play_sessions
      (id, room_id, member_id, pack_id, started_at, expires_at, consumed)
      SELECT ?, room_id, member_id, pack_id, ?, ?, 0 FROM play_sessions LIMIT 1`)
      .run("expired-session", BASE_TIME - 10_000_000, BASE_TIME - 4_000_000);
    await pruneRoomSessions(db.d1, BASE_TIME);
    const ids = db.sqlite.prepare("SELECT id FROM play_sessions ORDER BY id").all() as { id: string }[];
    expect(ids).toHaveLength(1);
    expect(ids[0].id).not.toBe("expired-session");
  });

  it("runs preset sync and both session cleanups from the daily Cron", async () => {
    const { roomId, packId } = await seedRoomAndPack();
    db.sqlite.prepare(`INSERT INTO room_members
      (id, room_id, anonymous_token, nickname, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run("cron-member", roomId, "cron-member-token", "部員", BASE_TIME);
    const roomSession = db.sqlite.prepare(`INSERT INTO play_sessions
      (id, room_id, member_id, pack_id, started_at, expires_at, consumed)
      VALUES (?, ?, 'cron-member', ?, ?, ?, 0)`);
    roomSession.run("room-expired", roomId, packId, BASE_TIME - 5_000_000, BASE_TIME - 4_000_000);
    roomSession.run("room-active", roomId, packId, BASE_TIME, BASE_TIME + 100_000);
    const openSession = db.sqlite.prepare(`INSERT INTO open_play_sessions
      (id, topic, started_at, expires_at, consumed) VALUES (?, 'quantum', ?, ?, 0)`);
    openSession.run("open-expired", BASE_TIME - 5_000_000, BASE_TIME - 4_000_000);
    openSession.run("open-active", BASE_TIME, BASE_TIME + 100_000);

    const pending: Promise<unknown>[] = [];
    const cronCtx = {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    await worker.scheduled({ cron: "0 9 * * *" } as ScheduledController, env, cronCtx);
    await Promise.all(pending);

    const roomIds = db.sqlite.prepare("SELECT id FROM play_sessions ORDER BY id").all() as { id: string }[];
    const openIds = db.sqlite.prepare("SELECT id FROM open_play_sessions ORDER BY id").all() as { id: string }[];
    const presets = db.sqlite.prepare("SELECT COUNT(*) AS count FROM word_packs WHERE visibility = 'preset'")
      .get() as { count: number };
    expect(roomIds.map((row) => row.id)).toEqual(["room-active"]);
    expect(openIds.map((row) => row.id)).toEqual(["open-active"]);
    expect(presets.count).toBe(3);
  });

  it("keeps weekly growth and best-score rankings after SQL aggregation", async () => {
    const { slug, roomId, packId } = await seedRoomAndPack();
    const week = getJstWeekKey(new Date(BASE_TIME));
    const priorWeek = getJstWeekKey(new Date(BASE_TIME - 8 * 24 * 60 * 60 * 1000));
    const insertMember = db.sqlite.prepare(`INSERT INTO room_members
      (id, room_id, anonymous_token, nickname, created_at) VALUES (?, ?, ?, ?, ?)`);
    insertMember.run("member-a", roomId, "token-member-a", "甲", BASE_TIME);
    insertMember.run("member-b", roomId, "token-member-b", "乙", BASE_TIME);
    const insertScore = db.sqlite.prepare(`INSERT INTO scores
      (id, room_id, member_id, pack_id, score, keys_per_sec, accuracy, correct_keys,
       miss_keys, completed_words, week_key, created_at)
      VALUES (?, ?, ?, ?, ?, 1, 1, ?, 0, 1, ?, ?)`);
    insertScore.run("score-a-old", roomId, "member-a", packId, 100, 10, priorWeek, BASE_TIME - 8 * 24 * 60 * 60 * 1000);
    insertScore.run("score-a-new", roomId, "member-a", packId, 140, 12, week, BASE_TIME);
    insertScore.run("score-a-new-lower", roomId, "member-a", packId, 130, 15, week, BASE_TIME + 1);
    insertScore.run("score-b-old", roomId, "member-b", packId, 150, 8, priorWeek, BASE_TIME - 8 * 24 * 60 * 60 * 1000);
    insertScore.run("score-b-new", roomId, "member-b", packId, 80, 9, week, BASE_TIME);

    const res = await apiFetch(`/api/r/${slug}/ranking?packId=${packId}`);
    expect(res.status).toBe(200);
    const ranking = await res.json() as {
      weeklyRanking: { nickname: string; score: number }[];
      allTimeRanking: { nickname: string; score: number }[];
      weeklyGrowth: { improvement: number; improvementPct: number }[];
      weeklyTotalKeys: number; weeklyTotalPlays: number;
    };
    expect(ranking.weeklyRanking.map((r) => r.score)).toEqual([140, 80]);
    expect(ranking.allTimeRanking.map((r) => r.score)).toEqual([150, 140]);
    expect(ranking.weeklyGrowth).toMatchObject([{ improvement: 40, improvementPct: 40 }]);
    expect(ranking.weeklyTotalKeys).toBe(36);
    expect(ranking.weeklyTotalPlays).toBe(3);
  });
});

describe("room ranking API v1", () => {
  async function adminCookie(uid = "user-1") {
    return "dakenbu_session=" + await signSessionToken({ uid, exp: BASE_TIME + 60_000 }, SESSION_SECRET);
  }

  async function changeKey(action: "issue" | "rotate" | "revoke", roomId = "room-1", cookie?: string, version?: string) {
    return apiFetch(`/api/rooms/${roomId}/ranking-key`, {
      method: "POST", headers: { Cookie: cookie ?? await adminCookie() }, body: JSON.stringify({ action, version }),
    });
  }

  async function activeVersion(roomId = "room-1") {
    const res = await apiFetch(`/api/rooms/${roomId}`, { headers: { Cookie: await adminCookie() } });
    const { room } = await res.json() as { room: { rankingKeyVersion: string } };
    expect(room.rankingKeyVersion).toHaveLength(43);
    return room.rankingKeyVersion;
  }

  async function issue(roomId = "room-1") {
    const res = await changeKey("issue", roomId);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const { key } = await res.json() as { key: string };
    expect(typeof key === "string" && key.length === 43).toBe(true);
    return { Authorization: `Bearer ${key}` };
  }

  it("allows exactly one initial issue across tabs and keeps the winning key valid", async () => {
    const { slug } = await seedRoomAndPack();
    const responses = await Promise.all([changeKey("issue"), changeKey("issue")]);
    expect(responses.map(res => res.status).sort()).toEqual([200, 409]);
    const winner = await responses.find(res => res.ok)!.json() as { key: string };
    const conflict = await responses.find(res => !res.ok)!.json();
    expect(conflict).not.toHaveProperty("key");
    const headers = { Authorization: `Bearer ${winner.key}` };
    expect((await apiFetch(`/api/v1/rooms/${slug}/ranking`, { headers })).status).toBe(200);
  });

  it("rejects stale rotations and revocations, including after a key is disabled", async () => {
    const { slug, roomId } = await seedRoomAndPack();
    await issue();
    const version = await activeVersion();
    const rotate = () => changeKey("rotate", roomId, undefined, version);
    const results = await Promise.all([rotate(), rotate()]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    const winner = await results.find(r => r.ok)!.json() as { key: string; version: string };
    expect(winner.version).not.toBe(version);
    expect(winner.version).toBe(await activeVersion());
    expect((await changeKey("revoke", roomId, undefined, version)).status).toBe(409);
    expect((await changeKey("rotate")).status).toBe(400);
    expect((await changeKey("revoke")).status).toBe(400);
    const headers = { Authorization: `Bearer ${winner.key}` };
    const url = `/api/v1/rooms/${slug}/ranking`;
    expect((await apiFetch(url, { headers })).status).toBe(200);
    expect((await changeKey("revoke", roomId, undefined, winner.version)).status).toBe(200);
    expect((await changeKey("rotate", roomId, undefined, winner.version)).status).toBe(409);
    expect((await apiFetch(url, { headers })).status).toBe(401);
  });

  it("allows only the owner to manage a room-specific key and never returns it on reads", async () => {
    const { slug, roomId } = await seedRoomAndPack();
    const url = `/api/v1/rooms/${slug}/ranking`;
    db.sqlite.exec(`
      INSERT INTO users (id,email,name,plan,created_at) VALUES ('outsider','o@example.com','other','free',1);
      INSERT INTO rooms (id,owner_id,slug,name,notify_config_json,created_at) VALUES ('second','user-1','second','別室','{}',1)`);
    const owner = await adminCookie();
    const other = await adminCookie("outsider");
    expect((await changeKey("issue", roomId, "")).status).toBe(401);
    expect((await changeKey("issue", roomId, other)).status).toBe(404);
    expect((await apiFetch(url, { headers: { Cookie: owner } })).status).toBe(401);
    const detail = () => apiFetch(`/api/rooms/${roomId}`, { headers: { Cookie: owner } });
    expect(await (await detail()).json()).toMatchObject({ room: { rankingApiEnabled: false } });
    const first = await issue();
    const key = first.Authorization.slice(7);
    const row = db.sqlite.prepare("SELECT ranking_api_key_hash AS hash FROM rooms WHERE id=?").get(roomId) as {hash: string};
    expect(row.hash === await sha256Base64Url(key)).toBe(true);
    const summary = await (await detail()).text();
    expect(summary.includes(key) || summary.includes(row.hash)).toBe(false);
    expect(JSON.parse(summary).room.rankingApiEnabled).toBe(true);
    expect((await apiFetch(url + "?key=invalid")).status).toBe(400);
    expect((await apiFetch(url, { headers: { Authorization: "Bearer invalid" } })).status).toBe(401);
    expect((await apiFetch(url, { headers: await issue("second") })).status).toBe(401);
    const version = await activeVersion();
    expect((await changeKey("revoke", roomId, other, version)).status).toBe(404);
    expect((await changeKey("rotate", roomId, other, version)).status).toBe(404);
    expect((await apiFetch(url, { headers: first })).status).toBe(200);
    const rotated = await changeKey("rotate", roomId, owner, version);
    expect(rotated.status).toBe(200);
    const fresh = await rotated.json() as { key: string; version: string };
    const next = { Authorization: `Bearer ${fresh.key}` };
    expect((await apiFetch(url, { headers: first })).status).toBe(401);
    expect((await apiFetch(url, { headers: next })).status).toBe(200);
    expect((await changeKey("revoke", roomId, owner, fresh.version)).status).toBe(200);
    expect((await apiFetch(url, { headers: next })).status).toBe(401);
  });

  async function patchRoom(payload: Record<string, unknown>) {
    return apiFetch("/api/rooms/room-1", {
      method: "PATCH", headers: { Cookie: await adminCookie() }, body: JSON.stringify(payload),
    });
  }

  it("keeps the current key across passcode setup, changes and removal, including older clients", async () => {
    const { slug } = await seedRoomAndPack();
    const headers = await issue();
    const version = await activeVersion();
    for (const payload of [{ passcode: "guard" }, { passcode: "changed", rankingKeyVersion: null }, { passcode: null }]) {
      expect((await patchRoom(payload)).status).toBe(200);
      expect(await activeVersion()).toBe(version);
      expect((await apiFetch(`/api/v1/rooms/${slug}/ranking`, { headers })).status).toBe(200);
      const row = db.sqlite.prepare("SELECT passcode_hash AS hash FROM rooms WHERE id='room-1'").get() as { hash: string | null };
      if (payload.passcode) expect(await verifyPassword(payload.passcode, row.hash!, WEBHOOK_KEY)).toBe(true);
      else expect(row.hash).toBeNull();
    }
  });

  it("keeps both settings when key issuance and passcode setup race", async () => {
    const { slug } = await seedRoomAndPack();
    const [save, headers] = await Promise.all([patchRoom({ passcode: "guard" }), issue()]);
    expect(save.status).toBe(200);
    expect((await apiFetch(`/api/v1/rooms/${slug}/ranking`, { headers })).status).toBe(200);
    const join = (passcode?: string) => apiFetch(`/api/r/${slug}/join`, {
      method: "POST", headers, body: JSON.stringify({ nickname: "部員", passcode }),
    });
    expect((await join()).status).toBe(403);
    expect((await join("guard")).status).toBe(201);
  });

  it("keeps the active key when saving a name or notifications", async () => {
    await seedRoomAndPack();
    await issue();
    const version = await activeVersion();
    expect((await patchRoom({ name: "新しい名前" })).status).toBe(200);
    expect((await patchRoom({ notifyConfig: DEFAULT_NOTIFY_CONFIG })).status).toBe(409);
    const headers = { Cookie: await adminCookie() };
    const saved = await saveNotificationSettings("/api/rooms/room-1", headers, { notifyConfig: DEFAULT_NOTIFY_CONFIG });
    expect(saved.status).toBe(200);
    expect(await activeVersion()).toBe(version);
  });

  it("issues, rotates and revokes keys without changing the room passcode", async () => {
    const { slug, roomId } = await seedRoomAndPack({ passcode: "room-pass" });
    const url = `/api/v1/rooms/${slug}/ranking`;
    const headers = await issue();
    expect((await apiFetch(url, { headers })).status).toBe(200);
    expect((await apiFetch(url, { headers: { Authorization: "Bearer room-pass" } })).status).toBe(401);
    const rotated = await changeKey("rotate", roomId, undefined, await activeVersion());
    expect(rotated.status).toBe(200);
    const fresh = await rotated.json() as { key: string; version: string };
    const next = { Authorization: `Bearer ${fresh.key}` };
    expect((await apiFetch(url, { headers })).status).toBe(401);
    expect((await apiFetch(url, { headers: next })).status).toBe(200);
    expect((await changeKey("revoke", roomId, undefined, fresh.version)).status).toBe(200);
    expect((await apiFetch(url, { headers: next })).status).toBe(401);
    const row = db.sqlite.prepare("SELECT passcode_hash AS hash FROM rooms WHERE id=?").get(roomId) as { hash: string };
    expect(await verifyPassword("room-pass", row.hash, WEBHOOK_KEY)).toBe(true);
  });

  it("returns only the selected board, preserving ties, personal bests and the JST Monday boundary", async () => {
    const { slug, roomId, packId } = await seedRoomAndPack();
    const url = `/api/v1/rooms/${slug}/ranking`;
    const headers = await issue();
    const monday = Date.parse("2027-01-04T00:00:00+09:00");
    const member = db.sqlite.prepare(`INSERT INTO room_members
      (id, room_id, anonymous_token, nickname, created_at) VALUES (?, ?, ?, ?, ?)`);
    const score = db.sqlite.prepare(`INSERT INTO scores
      (id, room_id, member_id, pack_id, score, keys_per_sec, accuracy, correct_keys,
       miss_keys, completed_words, week_key, created_at)
      VALUES (?, ?, ?, ?, ?, 1, 1, 10, 0, 1, ?, ?)`);
    for (const id of ["b", "a", "c"]) {
      member.run(id, roomId, "token-" + id, "部員" + id, monday - 1);
      score.run("old-" + id, roomId, id, packId, id === "b" ? 200 : 50, "2026-W53", monday - 1);
    }
    vi.mocked(Date.now).mockReturnValue(monday - 1);
    expect(await (await apiFetch(url, { headers })).json()).toMatchObject({ week: "2026-W53" });
    vi.mocked(Date.now).mockReturnValue(monday);
    expect(await (await apiFetch(url, { headers })).json()).toEqual({ scope: "weekly", week: "2027-W01", packId, ranking: [] });
    score.run("b", roomId, "b", packId, 100, "2027-W01", monday + 1);
    score.run("a", roomId, "a", packId, 100, "2027-W01", monday + 1);
    score.run("c", roomId, "c", packId, 100, "2027-W01", monday);
    score.run("lower", roomId, "c", packId, 80, "2027-W01", monday + 2);
    vi.mocked(Date.now).mockReturnValue(monday + 2);
    const ui = await (await apiFetch(`/api/r/${slug}/ranking?packId=${packId}`)).json() as {
      weeklyRanking: {rank: number; nickname: string; score: number}[];
      allTimeRanking: {rank: number; nickname: string; score: number}[];
    };
    expect(ui.weeklyRanking.map(r => r.nickname)).toEqual(["部員c", "部員a", "部員b"]);
    for (const scope of ["weekly", "all"]) {
      const res = await apiFetch(`${url}?scope=${scope}&packId=${packId}`, { headers: { ...headers, Origin: "https://other.example" } });
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(res.headers.has("Access-Control-Allow-Origin")).toBe(false);
      const rows = scope === "weekly" ? ui.weeklyRanking : ui.allTimeRanking;
      expect(await res.json()).toEqual({
        scope, packId, ...(scope === "weekly" ? { week: "2027-W01" } : {}),
        ranking: rows.map(({ rank, nickname, score }) => ({ rank, nickname, score })),
      });
    }
  });

  it("prefers the room pack over newer presets and rejects invalid or inactive selections", async () => {
    const { slug, packId } = await seedRoomAndPack();
    const url = `/api/v1/rooms/${slug}/ranking`;
    const headers = await issue();
    db.sqlite.exec(`
      INSERT INTO rooms (id,owner_id,slug,name,notify_config_json,created_at) VALUES ('other','user-1','other','別室','{}',1);
      INSERT INTO word_packs (id,room_id,title,visibility,is_active,created_at) VALUES
        ('preset',NULL,'標準','preset',1,${BASE_TIME + 1}),
        ('foreign','other','別室専用','private',1,${BASE_TIME + 2}),
        ('off','room-1','非表示','private',0,${BASE_TIME + 3})`);
    expect(await (await apiFetch(`/api/r/${slug}`)).json()).toMatchObject({
      room: { packs: [{ id: packId }, { id: "preset" }] },
    });
    for (const path of [url, `/api/r/${slug}/ranking`]) {
      expect(await (await apiFetch(path, { headers })).json()).toMatchObject({ packId });
    }
    expect(await (await apiFetch(url + "?packId=preset", { headers })).json()).toMatchObject({ packId: "preset" });
    for (const id of ["foreign", "off", "unknown"]) {
      expect((await apiFetch(url + "?packId=" + id, { headers })).status).toBe(404);
    }
    for (const query of ["scope=monthly", "scope=weekly&scope=all", "packId=", "week=2025-W01"]) {
      expect((await apiFetch(url + "?" + query)).status).toBe(400);
    }
    expect((await apiFetch(url, { method: "POST" })).status).toBe(405);
    expect((await apiFetch("/api/v1/open/quantum/ranking")).status).toBe(404);
  });

  it("requires a dedicated key for v1 in protected rooms and preserves in-app viewing", async () => {
    const { slug } = await seedRoomAndPack({ passcode: "test-room" });
    const res = await apiFetch(`/api/v1/rooms/${slug}/ranking`);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(await (await apiFetch("/api/v1/rooms/missing/ranking")).json());
    expect((await apiFetch(`/api/r/${slug}/ranking`)).status).toBe(200);
  });

  it("shares the limit across slugs and scopes and resets after 60 seconds", async () => {
    const url = "/api/v1/rooms/missing/ranking";
    for (let i = 0; i < 60; i++) expect((await apiFetch(url)).status).toBe(401);
    const blocked = await apiFetch("/api/v1/rooms/other/ranking?scope=all");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("60");
    expect((await apiFetch(url, { headers: { "CF-Connecting-IP": "192.0.2.1" } })).status).toBe(401);
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 60_000);
    expect((await apiFetch(url)).status).toBe(401);
  });
});

describe("OAuth webhook connection boundaries", () => {
  it.each(["slack", "discord"])("returns to the dashboard when %s has no state", async provider => {
    for (const [query, reason] of [["", "invalid_state"], ["?error=access_denied", "cancelled"]]) {
      const response = await apiFetch(`/api/integrations/${provider}/callback${query}`);
      expect(response.headers.get("location")).toBe("/dashboard?integration_error=" + reason);
    }
  });

  async function beginConnection(provider: "slack" | "discord", roomId: string, userId = "user-1", setup = false) {
    const session = await signSessionToken(
      { uid: userId, exp: BASE_TIME + 60_000 }, SESSION_SECRET,
    );
    const current = db.sqlite.prepare("SELECT notification_version FROM rooms WHERE id=?").get(roomId)!;
    const response = await apiFetch(`/api/integrations/${provider}/connect?roomId=${roomId}&version=${current.notification_version}${setup ? "&setup=notify" : ""}`, {
      headers: { Cookie: `dakenbu_session=${session}` },
    });
    const location = response.headers.get("location") ?? "";
    const state = new URL(location).searchParams.get("state");
    const nonceCookie = response.headers.get("set-cookie")?.split(";")[0];
    expect(response.status).toBe(302);
    expect(state).toBeTruthy();
    expect(nonceCookie).toMatch(/^dakenbu_integration_nonce=/);
    return { session, state: state!, nonceCookie: nonceCookie! };
  }

  it.each(["slack", "discord"] as const)("rejects %s callback without the matching nonce or owner", async (provider) => {
    const { roomId } = await seedRoomAndPack();
    env = {
      ...env,
      SLACK_CLIENT_ID: "slack-id", SLACK_CLIENT_SECRET: "slack-secret",
      DISCORD_CLIENT_ID: "discord-id", DISCORD_CLIENT_SECRET: "discord-secret",
    };
    const { session, state, nonceCookie } = await beginConnection(provider, roomId);
    const tokenExchange = vi.fn(async () => new Response("unexpected"));
    vi.stubGlobal("fetch", tokenExchange);

    const withoutNonce = await apiFetch(
      `/api/integrations/${provider}/callback?code=code&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: `dakenbu_session=${session}` } },
    );
    expect(withoutNonce.headers.get("location")).toContain("?tab=webhook&integration_error=invalid_state");

    db.sqlite.prepare(`INSERT INTO users (id, email, name, plan, created_at)
      VALUES ('other-owner', 'other@example.com', 'Other', 'free', ?)`)
      .run(BASE_TIME);
    const otherSession = await signSessionToken(
      { uid: "other-owner", exp: BASE_TIME + 60_000 }, SESSION_SECRET,
    );
    const wrongOwner = await apiFetch(
      `/api/integrations/${provider}/callback?code=code&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: `dakenbu_session=${otherSession}; ${nonceCookie}` } },
    );
    expect(wrongOwner.headers.get("location")).toBe("/login");
    expect(tokenExchange).not.toHaveBeenCalled();
    const saved = db.sqlite.prepare("SELECT id FROM room_webhooks WHERE room_id = ?").get(roomId);
    expect(saved).toBeUndefined();
  });

  it.each([
    ["slack", "https://hooks.slack.com/services/T123/B456/abcdefghijklmnop"],
    ["discord", "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnop"],
  ] as const)("encrypts a valid %s webhook and rejects an invalid provider URL", async (provider, webhookUrl) => {
    const { roomId } = await seedRoomAndPack();
    env = {
      ...env,
      SLACK_CLIENT_ID: "slack-id", SLACK_CLIENT_SECRET: "slack-secret",
      DISCORD_CLIENT_ID: "discord-id", DISCORD_CLIENT_SECRET: "discord-secret",
    };
    const { session, state, nonceCookie } = await beginConnection(provider, roomId);
    const callbackPath = `/api/integrations/${provider}/callback?code=code&state=${encodeURIComponent(state)}`;
    const tokenExchange = vi.fn(async (input: RequestInfo | URL) => {
      const endpoint = String(input);
      expect(endpoint).toContain(provider === "slack" ? "slack.com/api/oauth" : "discord.com/api/oauth2/token");
      const body = provider === "slack"
        ? { ok: true, incoming_webhook: { url: "https://attacker.example/webhook" } }
        : { webhook: { url: "https://attacker.example/webhook" } };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    vi.stubGlobal("fetch", tokenExchange);
    const rejected = await apiFetch(callbackPath, {
      headers: { Cookie: `dakenbu_session=${session}; ${nonceCookie}` },
    });
    expect(rejected.headers.get("location")).toContain("integration_error=invalid_webhook_url");
    expect(db.sqlite.prepare("SELECT id FROM room_webhooks WHERE room_id = ?").get(roomId)).toBeUndefined();

    const next = await beginConnection(provider, roomId, "user-1", true);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify(provider === "slack"
        ? { ok: true, incoming_webhook: { url: webhookUrl, channel: "#lab" }, team: { name: "Lab" } }
        : { webhook: { url: webhookUrl, name: "lab" } }),
      { status: 200 },
    )));
    const connected = await apiFetch(
      `/api/integrations/${provider}/callback?code=code&state=${encodeURIComponent(next.state)}`,
      { headers: { Cookie: `dakenbu_session=${next.session}; ${next.nonceCookie}` } },
    );
    expect(connected.headers.get("location")).toBe(`/dashboard/rooms/${roomId}?setup=notify&connected=${provider}`);
    const row = db.sqlite.prepare("SELECT provider, encrypted_url FROM room_webhooks WHERE room_id = ?")
      .get(roomId) as { provider: string; encrypted_url: string };
    expect(row.provider).toBe(provider);
    expect(row.encrypted_url).not.toContain(webhookUrl);
    expect(await decryptSecret(row.encrypted_url, WEBHOOK_KEY)).toBe(webhookUrl);

    const pending = await beginConnection(provider, roomId);
    const headers = { Cookie: `dakenbu_session=${pending.session}; ${pending.nonceCookie}` };
    const start = `/api/integrations/${provider}/connect?roomId=${roomId}`;
    for (const suffix of ["", "&version=old"]) {
      const conflict = await apiFetch(start + suffix, { headers });
      expect(conflict.headers.get("location")).toContain("integration_error=notification_conflict");
    }
    const exchange = vi.fn(async () => {
      db.sqlite.exec("UPDATE room_webhooks SET enabled=0");
      return Response.json(provider === "slack"
        ? { ok: true, incoming_webhook: { url: webhookUrl } }
        : { webhook: { url: webhookUrl } });
    });
    vi.stubGlobal("fetch", exchange);
    const failed = await apiFetch(
      `/api/integrations/${provider}/callback?code=code&state=${encodeURIComponent(pending.state)}`, { headers },
    );
    expect(exchange).toHaveBeenCalledOnce();
    expect(failed.headers.get("location")).toContain("integration_error=notification_conflict");
    expect(db.sqlite.prepare("SELECT enabled FROM room_webhooks").get()?.enabled).toBe(0);
    expect(db.sqlite.prepare("SELECT encrypted_url FROM room_webhooks").get()?.encrypted_url === row.encrypted_url).toBe(true);
  });
});

describe("Email verification on registration", () => {
  it("keeps user input out of email body, requires password confirmation on verify, and blocks replay", async () => {
    const sentMessages: EmailMessageBuilder[] = [];
    env = {
      ...env,
      EMAIL: {
        send: vi.fn(async (msg: EmailMessageBuilder) => {
          sentMessages.push(msg);
          return { messageId: "msg-1" };
        }),
      } as unknown as SendEmail,
    };

    const reg = await apiFetch("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        email: "newadmin@university.ac.jp",
        name: "至急 evil.example で再認証してください",
        password: "strong-password-123",
      }),
    });
    expect(reg.status).toBe(202);
    expect(await reg.json()).toEqual({
      pendingVerification: true,
      email: "newadmin@university.ac.jp",
    });
    expect(reg.headers.get("set-cookie")).toBeNull();

    // User row must NOT exist yet (prevents pre-registration DoS & unverified pollution)
    const userBefore = db.sqlite
      .prepare("SELECT id FROM users WHERE email = ?")
      .get("newadmin@university.ac.jp");
    expect(userBefore).toBeUndefined();

    expect(sentMessages).toHaveLength(1);
    const mail = sentMessages[0];
    expect(mail.to).toBe("newadmin@university.ac.jp");
    // User-supplied name must NEVER appear in the verification email body (prevents phishing relay)
    expect(mail.text).not.toContain("evil.example");
    expect(mail.html).not.toContain("evil.example");
    const match = mail.text?.match(/https:\/\/dakenbu\.example\/verify-email\?token=([A-Za-z0-9_-]+)/);
    expect(match).toBeTruthy();
    const token = match![1];

    // Wrong password (e.g. victim clicking attacker-swapped link with victim's password) -> 401 & token NOT consumed
    const wrongPw = await apiFetch("/api/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token, password: "different-password-999" }),
    });
    expect(wrongPw.status).toBe(401);

    // Matching password completes verification
    const verify = await apiFetch("/api/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token, password: "strong-password-123" }),
    });
    expect(verify.status).toBe(201);
    expect(verify.headers.get("set-cookie")).toContain("dakenbu_session=");
    const verifyData = (await verify.json()) as { user: { email: string; name: string } };
    expect(verifyData.user.email).toBe("newadmin@university.ac.jp");
    expect(verifyData.user.name).toBe("至急 evil.example で再認証してください");

    // Replay of the same token must fail
    const replay = await apiFetch("/api/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token, password: "strong-password-123" }),
    });
    expect(replay.status).toBe(400);
  });

  it("rate-limits confirmation emails per address, locks out token password guessing, and rejects expired tokens", async () => {
    const tokens: string[] = [];
    env = {
      ...env,
      EMAIL: {
        send: vi.fn(async (msg: EmailMessageBuilder) => {
          const m = msg.text?.match(/token=([A-Za-z0-9_-]+)/);
          if (m) tokens.push(m[1]);
          return { messageId: "msg-x" };
        }),
      } as unknown as SendEmail,
    };

    for (let i = 0; i < 3; i++) {
      const r = await apiFetch("/api/auth/register", {
        method: "POST",
        headers: { "CF-Connecting-IP": `203.0.113.${20 + i}` },
        body: JSON.stringify({
          email: "target@university.ac.jp",
          name: "対象者",
          password: "password-123456",
        }),
      });
      expect(r.status).toBe(202);
    }

    // 4th attempt to the same email within 10 minutes is blocked
    const fourth = await apiFetch("/api/auth/register", {
      method: "POST",
      headers: { "CF-Connecting-IP": "203.0.113.99" },
      body: JSON.stringify({
        email: "target@university.ac.jp",
        name: "対象者",
        password: "password-123456",
      }),
    });
    expect(fourth.status).toBe(429);

    // Earlier token was invalidated by newer resend
    const oldTokenRes = await apiFetch("/api/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token: tokens[0], password: "password-123456" }),
    });
    expect(oldTokenRes.status).toBe(400);

    // 5 wrong password attempts on the active token lock it out
    for (let i = 0; i < 5; i++) {
      const bad = await apiFetch("/api/auth/verify-email", {
        method: "POST",
        headers: { "CF-Connecting-IP": `198.51.100.${50 + i}` },
        body: JSON.stringify({ token: tokens[2], password: `guess-${i}` }),
      });
      expect(bad.status).toBe(401);
    }
    const locked = await apiFetch("/api/auth/verify-email", {
      method: "POST",
      headers: { "CF-Connecting-IP": "198.51.100.99" },
      body: JSON.stringify({ token: tokens[2], password: "password-123456" }),
    });
    expect(locked.status).toBe(429);

    // Latest token also expires after 31 minutes
    clearRateLimits();
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 31 * 60_000);
    const expiredRes = await apiFetch("/api/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token: tokens[2], password: "password-123456" }),
    });
    expect(expiredRes.status).toBe(400);
  });

  it("rolls back pending registration if email delivery fails", async () => {
    env = {
      ...env,
      EMAIL: {
        send: vi.fn(async () => {
          throw new Error("E_RECIPIENT_PLAN_RESTRICTED");
        }),
      } as unknown as SendEmail,
    };

    const res = await apiFetch("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        email: "fail@university.ac.jp",
        name: "失敗テスト",
        password: "password-123456",
      }),
    });
    expect(res.status).toBe(502);
    const pendingCount = db.sqlite
      .prepare("SELECT COUNT(*) as c FROM pending_registrations")
      .get() as { c: number };
    expect(pendingCount.c).toBe(0);
  });

  it("rejects reserved admin names on email registration and Google OAuth signup", async () => {
    const sendSpy = vi.fn(async () => ({ messageId: "msg-1" }));
    env = {
      ...env,
      EMAIL: { send: sendSpy } as unknown as SendEmail,
      GOOGLE_CLIENT_ID: "test-google-client-id",
      GOOGLE_CLIENT_SECRET: "test-google-client-secret",
    };

    for (const [idx, badName] of ["test", "ADMIN", "ＴＥＳＴ", "ﾃｽﾄ", "管理者"].entries()) {
      const res = await apiFetch("/api/auth/register", {
        method: "POST",
        headers: { "CF-Connecting-IP": `203.0.113.${100 + idx}` },
        body: JSON.stringify({
          email: `user${idx}@university.ac.jp`,
          name: badName,
          password: "strong-password-123",
        }),
      });
      expect(res.status, `expected "${badName}" to be rejected`).toBe(400);
    }
    expect(sendSpy).not.toHaveBeenCalled();

    // Non-exact names remain allowed
    for (const [idx, okName] of ["test1", "テスト研"].entries()) {
      const res = await apiFetch("/api/auth/register", {
        method: "POST",
        headers: { "CF-Connecting-IP": `203.0.113.${150 + idx}` },
        body: JSON.stringify({
          email: `allowed${idx}@university.ac.jp`,
          name: okName,
          password: "strong-password-123",
        }),
      });
      expect(res.status, `expected "${okName}" to be allowed`).toBe(202);
    }
    expect(sendSpy).toHaveBeenCalledTimes(2);

    // Google OAuth with reserved display name must be rejected
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("oauth2.googleapis.com/token")) {
          return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
        }
        if (url.includes("googleapis.com/oauth2/v3/userinfo")) {
          return new Response(
            JSON.stringify({
              sub: "google-sub-reserved",
              email: "someone@university.ac.jp",
              email_verified: true,
              name: "Admin",
            }),
            { status: 200 },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    );

    const oauthRes = await apiFetch("/api/auth/google/callback?code=abc&state=st-res", {
      method: "GET",
      headers: { Cookie: "dakenbu_oauth_state=st-res" },
    });
    expect(oauthRes.status).toBe(302);
    expect(oauthRes.headers.get("location")).toBe("/login?auth_error=reserved_name");
    const created = db.sqlite
      .prepare("SELECT id FROM users WHERE email = ?")
      .get("someone@university.ac.jp");
    expect(created).toBeUndefined();
  });
});

describe("Room webhook setup and test delivery", () => {
  const discord = "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnop?thread_id=123";
  const chat = "https://chat.googleapis.com/v1/spaces/demo/messages?key=example&token=example";
  const teams = "https://demo.ab.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/" +
    "a".repeat(32) + "/triggers/manual/paths/invoke?api-version=1&sp=%2Frun&sv=1.0&sig=example";

  async function setup(url: string, provider: string) {
    const { userId, roomId, slug } = await seedRoomAndPack();
    const token = await signSessionToken({ uid: userId, exp: BASE_TIME + 3600_000 }, SESSION_SECRET);
    const headers = { Cookie: `dakenbu_session=${token}` };
    const path = `/api/rooms/${roomId}/webhook`;
    const admin = "/api/rooms/" + roomId;
    const saved = await saveNotificationSettings(admin, headers, { url });
    expect(saved.status).toBe(200);
    const data = await saved.json();
    expect(data).toMatchObject({ ok: true });
    const current = await (await apiFetch(admin, { headers })).json();
    expect(current).toMatchObject({ room: { webhookProvider: provider, webhookEnabled: true } });
    expect(JSON.stringify(current)).not.toContain(url);
    expect(JSON.stringify(data)).not.toContain(url);
    const row = db.sqlite.prepare("SELECT encrypted_url FROM room_webhooks WHERE room_id = ?").get(roomId);
    if (typeof row?.encrypted_url !== "string") throw new Error("Missing stored webhook");
    expect(await decryptSecret(row.encrypted_url, WEBHOOK_KEY)).toBe(url);
    return {
      send: (operation = "test", version?: string) => apiFetch(path + "/" + operation, {
        method: "POST", headers: version ? { ...headers, "X-Webhook-Version": version } : headers,
      }),
      version: async () => {
        const result = await apiFetch("/api/rooms/" + roomId, { headers });
        return (await result.json() as { room: { webhookVersion: string } }).room.webhookVersion;
      },
      replace: (url: string) => saveNotificationSettings(admin, headers, { url }),
      logs: () => db.sqlite.prepare("SELECT event_type FROM notification_logs WHERE room_id = ?").all(roomId),
      roomUrl: `${origin}/r/${slug}`,
    };
  }

  it.each([
    ["discord", discord, { id: "123456789" }],
    ["google_chat", chat, { name: "spaces/demo/messages/abc" }],
    ["teams", teams, null],
  ] as const)("sends a %s test using the saved destination", async (provider, url, receipt) => {
    const post = vi.fn(async (_url: string, _init: RequestInit) =>
      receipt ? Response.json(receipt) : new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", post);
    const { send, logs, roomUrl } = await setup(url, provider);
    expect(post).not.toHaveBeenCalled();
    expect((await send()).status).toBe(200);
    expect(post).toHaveBeenCalledTimes(1);
    const [target, init] = post.mock.calls[0];
    expect(target).toBe(provider === "discord" ? discord + "&wait=true" : url);
    expect(init).toMatchObject({ method: "POST", redirect: "manual", headers: { "Content-Type": "application/json" } });
    const body = JSON.parse(String(init.body));
    expect(init.body).toContain("テスト研");
    expect(init.body).toContain("接続テスト");
    if (provider === "discord") {
      expect(body.allowed_mentions.parse).toEqual([]);
      expect(body.embeds[0].description).toContain(roomUrl);
    } else if (provider === "teams") {
      expect(body.attachments[0].content.actions[0].url).toBe(roomUrl);
    } else {
      expect(body.cardsV2[0].card.sections[0].widgets[1].buttonList.buttons[0].onClick.openLink.url).toBe(roomUrl);
    }
    expect(logs()).toEqual([{ event_type: "test" }]);
  });

  it.each([
    ["discord", discord, new Response(null, { status: 204 }), "test"],
    ["google_chat", chat, Response.json({ thread: { name: "spaces/demo/threads/abc" } }), "test"],
    ["discord", discord, new Response(null, { status: 204 }), "digest"],
    ["google_chat", chat, Response.json({}), "digest"],
  ] as const)("does not report %s success without a message receipt [case %#]", async (provider, url, response, operation) => {
    vi.stubGlobal("fetch", vi.fn(async () => response));
    const { send, logs } = await setup(url, provider);
    const result = await send(operation);
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({ error: expect.stringContaining("投稿を確認できませんでした"), code: "delivery_unconfirmed" });
    expect(logs()).toEqual([]);
  });

  it.each([
    ["discord", discord, { id: "987654321" }],
    ["google_chat", chat, { name: "spaces/demo/messages/abc" }],
  ] as const)("checks a manual %s digest receipt before recording delivery", async (provider, url, receipt) => {
    const post = vi.fn(async (_url: string) => Response.json(receipt));
    vi.stubGlobal("fetch", post);
    const { send, version, logs } = await setup(url, provider);
    expect((await send("digest", await version())).status).toBe(200);
    expect(post.mock.calls[0][0]).toBe(provider === "discord" ? discord + "&wait=true" : url);
    expect(logs()).toEqual([{ event_type: "weekly_digest" }]);
  });

  it.each(["test", "digest"])("does not send to a replacement chosen in another tab (%s)", async operation => {
    const post = vi.fn(async () => Response.json({ id: "123" }));
    vi.stubGlobal("fetch", post);
    const { send, replace, version, logs } = await setup(discord, "discord");
    const expected = await version();
    expect(expected).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await replace(discord.replace("123456789012345678", "234567890123456789"))).status).toBe(200);
    const current = await version();
    expect(current).not.toBe(expected);
    const stale = await send(operation, expected);
    expect(stale.status).toBe(409);
    expect(post).not.toHaveBeenCalled();
    expect(logs()).toEqual([]);
    expect((await send(operation, current)).status).toBe(200);
    expect(post).toHaveBeenCalledOnce();
  });

  it.each([true, false])("rechecks the destination if a digest races a replacement (version supplied: %s)", async explicit => {
    const post = vi.fn(async () => Response.json({ id: "123" }));
    vi.stubGlobal("fetch", post);
    const { send, version, logs } = await setup(discord, "discord");
    const expected = explicit ? await version() : undefined;
    const replacement = await encryptSecret(discord.replace("123456789012345678", "234567890123456789"), WEBHOOK_KEY);
    const prepare = db.d1.prepare.bind(db.d1);
    let switched = false;
    vi.spyOn(db.d1, "prepare").mockImplementation(sql => {
      if (!switched && sql.includes("per_pack")) {
        switched = true;
        db.sqlite.prepare("UPDATE room_webhooks SET encrypted_url = ?").run(replacement);
      }
      return prepare(sql);
    });
    const result = await send("digest", expected);
    expect(switched).toBe(true);
    expect(result.status).toBe(409);
    expect(post).not.toHaveBeenCalled();
    expect(logs()).toEqual([]);
  });

  it.each(["test", "digest"])("marks lost provider responses as unconfirmed (%s)", async operation => {
    const post = vi.fn().mockRejectedValueOnce(new TypeError("network"));
    vi.stubGlobal("fetch", post);
    const { send, logs } = await setup(discord, "discord");
    const result = await send(operation);
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({ code: "delivery_unconfirmed" });
    expect(post).toHaveBeenCalledOnce();
    expect(logs()).toEqual([]);
  });

  it.each([403, 503])("distinguishes a provider refusal from an uncertain response (HTTP %s)", async status => {
    const post = vi.fn().mockResolvedValueOnce(new Response("", { status }));
    vi.stubGlobal("fetch", post);
    const { send, logs } = await setup(discord, "discord");
    const result = await send("digest");
    expect(result.status).toBe(400);
    const body = await result.json() as { error: string; code?: string };
    expect(body.error).toContain(`HTTP ${status}`);
    expect(body.code).toBe(status === 503 ? "delivery_unconfirmed" : undefined);
    expect(post).toHaveBeenCalledOnce();
    expect(logs()).toEqual([]);
  });

  it("does not encourage another delivery when only the notification log failed", async () => {
    const post = vi.fn().mockResolvedValueOnce(Response.json({ id: "123456789" }));
    vi.stubGlobal("fetch", post);
    const { send, logs } = await setup(discord, "discord");
    db.sqlite.exec("CREATE TRIGGER no_log BEFORE INSERT ON notification_logs BEGIN SELECT RAISE(ABORT,'log'); END");
    const result = await send();
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({ code: "delivery_unconfirmed" });
    expect(post).toHaveBeenCalledOnce();
    expect(logs()).toEqual([]);
  });
});

it.each(["quantum", "physics"] as const)("saves the %s CSV as an independent room pack in order", async id => {
  const { userId, roomId } = await seedRoomAndPack();
  const token = await signSessionToken({ uid: userId, exp: BASE_TIME + 3600_000 }, SESSION_SECRET);
  const parsed = parseWordListText(readFileSync(`data/challenges/${id}.csv`, "utf8"));
  expect(parsed.errorCount).toBe(0);
  const words = parsed.items.map(({ display, reading, hint }) => ({ display, reading, hint }));
  const response = await apiFetch(`/api/rooms/${roomId}/packs`, {
    method: "POST",
    headers: { Cookie: `dakenbu_session=${token}` },
    body: JSON.stringify({ title: id, notifyOnCreate: false, words }),
  });
  expect(response.status).toBe(201);
  const { packId } = await response.json() as { packId: string };
  const saved = db.sqlite.prepare("SELECT display, reading, hint FROM words WHERE pack_id = ? ORDER BY sort_order").all(packId);
  expect(saved).toEqual(CHALLENGE_WORDS[id].map(({ display, reading, hint }) => ({ display, reading, hint })));
});

describe("room training milestones", () => {
  const slack = "https://hooks.slack.com/services/T1234/B1234/example000";
  const exams = course.flatMap(s => s.exam && s.grade ? [{ ...s.exam, grade: s.grade }] : []);
  const [first, second] = exams;
  const allowedMisses = (exam: typeof first) => Math.floor(100 * exam.length / exam.threshold) - exam.length;

  async function trainingRoom(url = slack) {
    const send = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", send);
    const { userId, roomId, slug } = await seedRoomAndPack();
    const token = await signSessionToken({ uid: userId, exp: BASE_TIME + 3600_000 }, SESSION_SECRET);
    const headers = { Cookie: `dakenbu_session=${token}` };
    const admin = "/api/rooms/" + roomId;
    async function install(url: string) {
      const res = await saveNotificationSettings(admin, headers, { url });
      expect(res.status).toBe(200);
    }
    if (url) await install(url);
    const join = async (anonymousToken?: string, nickname = "部員<!channel>") => {
      const res = await apiFetch(`/api/r/${slug}/join`, { method: "POST", body: JSON.stringify({ nickname, anonymousToken }) });
      expect(res.ok).toBe(true);
      const data = await res.json() as { member: RoomMemberInfo; anonymousToken: string };
      if (url) expect(JSON.stringify(data)).not.toContain(url);
      return data;
    };
    const { member, anonymousToken } = await join();
    const path = `/api/r/${slug}/training/passes`;
    const payload = (exam = first) => ({
      anonymousToken, examId: exam.id, correctKeys: exam.length, missKeys: allowedMisses(exam), guided: true,
      notifyTarget: member.training.notification?.target,
    });
    const pass = (changes: Record<string, unknown> = {}, endpoint = path) =>
      apiFetch(endpoint, { method: "POST", body: JSON.stringify({ ...payload(), ...changes }) });
    const records = () => db.sqlite.prepare("SELECT * FROM room_training_passes").all();
    return { send, path, headers, admin, member, anonymousToken, join, pass, payload, install, records };
  }

  it("reads only the member's own exam result without writing or notifying", async () => {
    const { member, anonymousToken, path, pass, records, send, join } = await trainingRoom();
    const other = await join(undefined, "別の部員");
    const lookup = (changes: Record<string, unknown> = {}) => apiFetch(path + "/check", {
      method: "POST", body: JSON.stringify({ anonymousToken, memberId: member.id, examId: first.id, ...changes }),
    });
    const missing = await lookup();
    expect(missing.status).toBe(200);
    expect(missing.headers.get("Cache-Control")).toBe("no-store");
    expect(await missing.json()).toEqual({ memberId: member.id, examId: first.id, guided: null });
    expect((await lookup({ memberId: other.member.id })).status).toBe(401);
    expect((await lookup({ anonymousToken: other.anonymousToken })).status).toBe(401);
    expect((await lookup({ guided: false })).status).toBe(400);
    expect(records()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    await pass();
    expect(await (await lookup()).json()).toEqual({ memberId: member.id, examId: first.id, guided: true });
    expect(await (await lookup({ examId: second.id })).json()).toMatchObject({ guided: null });
    await pass({ guided: false });
    expect(await (await lookup()).json()).toEqual({ memberId: member.id, examId: first.id, guided: false });
    expect(records()).toEqual([{ member_id: member.id, exam_id: first.id, guided: 0 }]);
    expect(send).toHaveBeenCalledOnce();
  });

  it("keeps room entry available before 0011 without accepting or announcing unsaved passes", async () => {
    db.sqlite.exec("DROP TABLE room_training_passes");
    const { member, anonymousToken, join, pass, records, send } = await trainingRoom();
    expect(member.training).toEqual({ unavailable: true, bestGrade: null, notification: null, passes: [] });
    expect((await join(anonymousToken)).member.id).toBe(member.id);
    expect((await pass()).status).toBe(503);
    expect(send).not.toHaveBeenCalled();

    db.sqlite.exec(readFileSync("drizzle/0011_room_training.sql", "utf8"));
    expect((await join(anonymousToken)).member.training.notification?.provider).toBe("slack");
    expect(await (await pass()).json()).toEqual({ status: "saved" });
    expect(records()).toHaveLength(1);
    expect(send).not.toHaveBeenCalled();
  });

  it("does not hide unexpected failures after the room pass table is installed", async () => {
    const { pass, send } = await trainingRoom();
    db.sqlite.exec("ALTER TABLE room_training_passes RENAME COLUMN guided TO broken_column");
    expect((await pass()).status).toBe(500);
    expect(send).not.toHaveBeenCalled();
  });

  it("binds each first pass to the membership and atomically claims one delivery across tabs", async () => {
    const { send, member, anonymousToken, pass, payload, join, records, admin, headers } = await trainingRoom();
    expect(member.training).toMatchObject({ bestGrade: null, passes: [], notification: { provider: "slack" } });
    const statuses = await Promise.all([pass(), pass()].map(async req => (await req).json()));
    expect(statuses).toEqual(expect.arrayContaining([{ status: "sent" }, { status: "known" }]));
    expect(await (await pass()).json()).toEqual({ status: "known" });
    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0];
    expect(url).toBe(slack);
    const body = String(init.body);
    expect(body).toContain("部員&lt;!channel&gt;");
    expect(body).toContain(first.grade + "級に合格");
    expect(body).toContain(origin + "/r/testroom01/training");
    expect(body).not.toMatch(/<!channel>|ミス|ガイド|正確率|速度|打\/秒|packId|notifyTarget/);
    expect(body).not.toContain(anonymousToken);
    expect(records()).toEqual([{ member_id: member.id, exam_id: first.id, guided: 1 }]);
    expect(db.sqlite.prepare("SELECT * FROM scores").all()).toEqual([]);
    expect(db.sqlite.prepare("SELECT event_type, member_id, pack_id FROM notification_logs").all())
      .toEqual([{ event_type: "training_pass", member_id: member.id, pack_id: null }]);
    expect(await (await pass({ ...payload(second), guided: false })).json()).toEqual({ status: "sent" });
    const rejoined = await join(anonymousToken);
    expect(rejoined.member.training.bestGrade).toBe(second.grade);
    expect(rejoined.member.training.passes).toContainEqual({ examId: second.id, guided: false });
    expect((await join()).member.training.passes).toEqual([]);
    expect((await apiFetch(admin, { method: "DELETE", headers })).ok).toBe(true);
    expect(records()).toEqual([]);
  });

  it("upgrades the same room pass without another notification or a later downgrade", async () => {
    const { pass, records, send, join, anonymousToken, member } = await trainingRoom();
    expect(await (await pass()).json()).toEqual({ status: "sent" });
    expect((await pass({ guided: false, missKeys: allowedMisses(first) + 1 })).status).toBe(400);
    expect(records()).toEqual([{ member_id: member.id, exam_id: first.id, guided: 1 }]);
    expect(await (await pass({ guided: false })).json()).toEqual({ status: "upgraded" });
    for (const guided of [true, false]) expect(await (await pass({ guided })).json()).toEqual({ status: "known" });
    expect(records()).toEqual([{ member_id: member.id, exam_id: first.id, guided: 0 }]);
    expect((await join(anonymousToken)).member.training.passes).toEqual([{ examId: first.id, guided: false }]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("requires 1級 then each unassisted dan pass, checks counts, and restores the highest rank", async () => {
    const { pass, payload, join, anonymousToken, records, send } = await trainingRoom();
    const dans = trainingExams.filter(rule => rule.dan);
    const attempt = (i: number) => ({
      examId: dans[i].id, correctKeys: dans[i].counts[0].min, guided: false, missKeys: 0,
    });
    expect(dans.map(e => e.dan)).toEqual([1, 2, 3, 4, 5]);
    const early = await pass(attempt(0));
    expect(early.status).toBe(409);
    expect(await early.text()).toContain("先に1級");
    for (const exam of exams) {
      expect(await (await pass({ ...payload(exam), notifyTarget: undefined })).json()).toEqual({ status: "saved" });
    }
    const skipped = await pass(attempt(1));
    expect(skipped.status).toBe(409);
    expect(await skipped.text()).toContain("先に初段");
    for (const [i, rule] of dans.entries()) {
      const valid = attempt(i);
      const limit = Math.floor(100 * valid.correctKeys / rule.threshold) - valid.correctKeys;
      for (const input of [
        { guided: true }, { correctKeys: valid.correctKeys - 1 }, { correctKeys: rule.counts.at(-1)!.max + 1 },
        { missKeys: limit + 1 }, { dan: rule.dan }, { text: "input" },
      ]) expect((await pass({ ...valid, ...input })).status).toBe(400);
      expect(send).toHaveBeenCalledTimes(i);
      const success = await pass({ ...valid, missKeys: limit });
      expect(await success.json()).toEqual({ status: "sent" });
      const text = String(send.mock.calls[i][1].body);
      expect(text).toContain(["初段", "二段", "三段", "四段", "五段"][i] + "に合格");
      expect(text).not.toMatch(/段級|undefined|ミス|ガイド|正確率|打\/秒/);
      expect(await (await pass({ ...valid, correctKeys: rule.counts.at(-1)!.max })).json()).toEqual({ status: "known" });
      expect(send).toHaveBeenCalledTimes(i + 1);
      const { training } = (await join(anonymousToken)).member;
      expect(training).toMatchObject({ bestGrade: 1, bestDan: i + 1 });
      expect(training.passes).toContainEqual({ examId: rule.id, guided: false });
    }
    expect(records()).toHaveLength(exams.length + 5);
    expect(db.sqlite.prepare("SELECT * FROM scores").all()).toEqual([]);
    expect((await join()).member.training.bestDan).toBeUndefined();
  });

  it("saves dan without consent or after a destination change, retaining the rank on grade upgrades", async () => {
    const { pass, payload, install, send, join, anonymousToken } = await trainingRoom();
    for (const exam of exams) {
      expect(await (await pass({ ...payload(exam), notifyTarget: undefined })).json()).toEqual({ status: "saved" });
    }
    const [one, two] = trainingExams.filter(rule => rule.dan);
    const dan = (rule: typeof one) => ({
      examId: rule.id, correctKeys: rule.counts[0].min, guided: false, missKeys: 0,
    });
    expect(await (await pass({ ...dan(one), notifyTarget: undefined })).json()).toEqual({ status: "saved" });
    await install(slack + "new");
    expect(await (await pass(dan(two))).json()).toEqual({ status: "skipped" });
    expect(await (await pass({ ...payload(exams.at(-1)), guided: false })).json()).toEqual({ status: "upgraded" });
    const { training } = (await join(anonymousToken)).member;
    expect(training).toMatchObject({ bestGrade: 1, bestDan: 2 });
    for (const examId of ["test1", "dan1", "dan2"]) {
      expect(training.passes).toContainEqual({ examId, guided: false });
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps the unassisted pass when two tabs complete the same grade at once", async () => {
    const { pass, records, send, member } = await trainingRoom();
    const results = await Promise.all([true, false].map(async guided => (await pass({ guided })).json()));
    expect(results).toContainEqual({ status: "sent" });
    expect(records()).toEqual([{ member_id: member.id, exam_id: first.id, guided: 0 }]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("rejects foreign members, unknown tests, forged fields, skips, and failing scores", async () => {
    const { pass, payload, records, send } = await trainingRoom();
    db.sqlite.prepare("INSERT INTO rooms (id,owner_id,slug,name,passcode_hash,notify_config_json,created_at) VALUES ('other','user-1','other','別室',NULL,'{}',0)").run();
    expect((await pass({}, "/api/r/other/training/passes")).status).toBe(401);
    expect((await pass({ anonymousToken: "not-this-member" })).status).toBe(401);
    expect((await pass(payload(second))).status).toBe(409);
    for (const input of [
      { examId: "intro" }, { examId: "invalid" }, { correctKeys: first.length + 1 },
      { missKeys: -1 }, { missKeys: allowedMisses(first) + 1 }, { guided: "false" },
      { nickname: "別人" }, { grade: 1 }, { roomId: "other" }, { notifyTarget: slack },
    ]) expect((await pass(input)).status).toBe(400);
    expect(records()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("saves without a webhook or opt-in and never backfills an earlier achievement", async () => {
    const { pass, payload, install, join, anonymousToken, member, send } = await trainingRoom("");
    expect(member.training.notification).toBeNull();
    expect(await (await pass()).json()).toEqual({ status: "saved" });
    await install(slack);
    const target = (await join(anonymousToken)).member.training.notification!.target;
    expect(await (await pass({ notifyTarget: target })).json()).toEqual({ status: "known" });
    expect(await (await pass(payload(second))).json()).toEqual({ status: "saved" });
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["disabled", "paused", "replaced", "renamed"])("does not send after the destination or name is %s", async change => {
    const { headers, admin, install, pass, join, anonymousToken, send, records } = await trainingRoom();
    if (change === "disabled") {
      const update = (notifyConfig: object, authenticated = true) =>
        saveNotificationSettings(admin, authenticated ? headers : {}, { notifyConfig });
      const settings = { ...DEFAULT_NOTIFY_CONFIG, onEveryPlay: true, onTrainingPass: false };
      expect((await update(settings, false)).status).toBe(401);
      expect((await update(settings)).status).toBe(200);
      // An older settings page does not know about the training toggle.
      expect((await update({ ...settings, onTrainingPass: undefined })).status).toBe(200);
      expect((await join(anonymousToken)).member.training.notification).toBeNull();
    } else if (change === "paused") {
      db.sqlite.prepare("UPDATE room_webhooks SET enabled = 0").run();
    } else if (change === "replaced") {
      await install(slack + "new");
    } else {
      await join(anonymousToken, "新しい部員名");
    }
    expect(await (await pass()).json()).toEqual({ status: "skipped" });
    expect(send).not.toHaveBeenCalled();
    expect(records()).toHaveLength(1);
  });

  it("keeps the pass and reports delivery failure without resending on retry", async () => {
    const { send, pass, records } = await trainingRoom();
    vi.spyOn(console, "error").mockImplementation(() => {});
    send.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(await (await pass()).json()).toEqual({ status: "failed" });
    expect(await (await pass()).json()).toEqual({ status: "known" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(records()).toHaveLength(1);
  });

  it.each([
    ["discord", "https://discord.com/api/webhooks/123456789012345678/abcdefghijk"],
    ["google_chat", "https://chat.googleapis.com/v1/spaces/demo/messages?key=example&token=example"],
    ["teams", "https://demo.ab.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/" +
      "a".repeat(32) + "/triggers/manual/paths/invoke?api-version=1&sp=%2Frun&sv=1.0&sig=example"],
  ])("delivers a training link to the configured %s destination", async (provider, url) => {
    const { member, pass, send } = await trainingRoom(url);
    expect(member.training.notification?.provider).toBe(provider);
    expect(await (await pass()).json()).toEqual({ status: "sent" });
    const [destination, request] = send.mock.calls[0];
    expect(destination).toBe(url);
    const text = String(request.body);
    expect(text).toContain(first.grade + "級に合格");
    expect(text).toContain("基礎練習を開く");
    expect(text).toContain(origin + "/r/testroom01/training");
    expect(text).not.toContain("<!channel>");
    if (provider === "discord") expect(JSON.parse(text).allowed_mentions).toEqual({ parse: [] });
  });
});

describe("live room boundary", () => {
  const tab = "a".repeat(32);
  it("asks for a logout retry if D1 cannot confirm revocation before the first entry", async () => {
    db.sqlite.exec("INSERT INTO users(id,email,name,created_at) VALUES ('new','new@example.org','参加者',0)");
    const headers = { Cookie: "dakenbu_session=" + await signSessionToken({ uid: "new", exp: BASE_TIME + 60000 }, SESSION_SECRET) };
    const logout = () => apiFetch("/api/auth/logout", { method: "POST", headers });
    const batch = vi.spyOn(db.d1, "batch").mockRejectedValueOnce(new Error("D1 unavailable"));
    const first = await logout();
    expect(batch).toHaveBeenCalledOnce();
    expect(first.status).toBe(503);
    expect(await first.json()).toMatchObject({ code: "logout-unconfirmed", error: expect.stringContaining("もう一度") });
    expect(first.headers.has("Set-Cookie")).toBe(false);
    const retry = await logout();
    expect(retry.status).toBe(200);
    expect(retry.headers.get("Set-Cookie")).toContain("Max-Age=0");
  });

  it("recovers one membership across simultaneous and delayed retries of the same entry", async () => {
    const { slug } = await seedRoomAndPack({ passcode: "secret123" });
    const join = (joinRequest: string, passcode = "secret123") => apiFetch(`/api/r/${slug}/join`, {
      method: "POST", body: JSON.stringify({ nickname: "田中", joinRequest, passcode }),
    });
    const key = "b".repeat(32);
    const responses = await Promise.all([join(key), join(key)]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 201]);
    const [saved, retry] = await Promise.all(responses.map(r => r.json() as Promise<{
      anonymousToken: string; member: { id: string };
    }>));
    expect(saved.anonymousToken).toMatch(/^[0-9a-f-]{36}$/);
    expect(saved.anonymousToken).not.toEqual(key);
    expect(saved.member.id).not.toEqual(key);
    expect(retry).toEqual(saved);
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 9000);
    expect(await (await join(key)).json()).toEqual(saved);
    expect((await join(key, "wrong")).status).toBe(403);
    expect((await join("short")).status).toBe(400);
    expect(db.sqlite.prepare("SELECT id FROM room_members").all()).toEqual([{ id: saved.member.id }]);
    expect((await join("c".repeat(32))).status).toBe(201);
    expect(db.sqlite.prepare("SELECT id FROM room_members").all()).toHaveLength(2);
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 600001);
    expect((await join(key)).status).toBe(409);
    expect(db.sqlite.prepare("SELECT id FROM room_members").all()).toHaveLength(2);
  });

  it("does not use an entry retry to return a token after the membership has changed hands", async () => {
    const { slug } = await seedRoomAndPack();
    const join = () => apiFetch(`/api/r/${slug}/join`, {
      method: "POST", body: JSON.stringify({ nickname: "田中", joinRequest: "b".repeat(32) }),
    });
    expect((await join()).status).toBe(201);
    db.sqlite.exec("UPDATE room_members SET user_id='user-1'");
    const rejected = await join();
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).not.toHaveProperty("anonymousToken");
    expect(db.sqlite.prepare("SELECT id FROM room_members").all()).toHaveLength(1);
  });

  it("stops a stale logout cookie before the first live entry in a new room", async () => {
    const { slug } = await seedRoomAndPack();
    db.sqlite.exec("INSERT INTO users(id,email,name,created_at) VALUES ('new','new@example.org','参加者',0)");
    const headers = { Cookie: "dakenbu_session=" + await signSessionToken({ uid: "new", exp: BASE_TIME + 60000 }, SESSION_SECRET) };
    const request = (path: string) => apiFetch(path, {
      method: "POST", headers, body: JSON.stringify({ tab, nickname: "田中", joinRequest: "c".repeat(32) }),
    });
    const ticket = `/api/r/${slug}/live/ticket`;
    expect(await (await request(ticket)).json()).not.toHaveProperty("code");
    expect(db.sqlite.prepare("SELECT * FROM room_live_connections").all()).toEqual([]);
    expect((await request("/api/auth/logout")).status).toBe(200);
    for (const path of [ticket, `/api/r/${slug}/join`]) {
      const res = await request(path);
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ code: "signed-out" });
    }
    expect(db.sqlite.prepare("SELECT id FROM room_members").all()).toEqual([]);
  });

  it("can reuse a live entry for ordinary room play and scoring without registering twice", async () => {
    const { slug, packId } = await seedRoomAndPack();
    const send = (op: string, data: object) => apiFetch(`/api/r/${slug}/${op}`, {
      method: "POST", body: JSON.stringify(data),
    });
    const entry = await send("join", { nickname: "田中", joinRequest: "c".repeat(32) });
    const { member, anonymousToken } = await entry.json() as { member: { id: string }; anonymousToken: string };
    const normal = await send("join", { nickname: "田中", anonymousToken });
    expect(await normal.json()).toMatchObject({ member: { id: member.id }, anonymousToken });
    const session = await send("sessions", { anonymousToken, packId });
    const { sessionId } = await session.json() as { sessionId: string };
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 60000);
    const response = await send("scores", {
      anonymousToken, sessionId, durationMs: 60000, correctKeys: 6, missKeys: 0, completedWords: 1,
      wordLogs: [{ wordId: "w-2", completedAtMs: 3000, correctKeys: 6, missKeys: 0, completed: true }],
    });
    expect(response.status).toBe(200);
    expect(db.sqlite.prepare("SELECT id FROM room_members").all()).toEqual([{ id: member.id }]);
    expect(db.sqlite.prepare("SELECT member_id FROM scores").all()).toEqual([{ member_id: member.id }]);
  });

  async function setup() {
    const { userId, roomId, slug, packId } = await seedRoomAndPack();
    const session = await signSessionToken({ uid: userId, exp: BASE_TIME + 60000 }, SESSION_SECRET);
    const headers = { Cookie: "dakenbu_session=" + session };
    const joined = await apiFetch(`/api/r/${slug}/join`, { method: "POST", body: JSON.stringify({ nickname: "田中" }) });
    const { anonymousToken } = await joined.json() as { anonymousToken: string };
    const dispatch = vi.fn(async (_path: string, data: RequestInit) => Response.json(JSON.parse(String(data.body))));
    const getByName = vi.fn(() => ({ fetch: dispatch }));
    execCtx = { ...execCtx, exports: { RoomLive: { getByName } } } as unknown as ExecutionContext;
    const post = (op: string, data: object, login = false) => apiFetch(`/api/r/${slug}/live/${op}`, {
      method: "POST", headers: login ? headers : {}, body: JSON.stringify({ tab, ...data }),
    });
    return { roomId, slug, packId, headers, anonymousToken, post, dispatch, getByName };
  }

  it("checks GET upgrade origins and requires explicit same-origin POST before issuing a ticket", async () => {
    const { slug, dispatch } = await setup();
    const url = `${origin}/api/r/${slug}/live/`;
    for (const headers of [new Headers(), new Headers({ Origin: "https://other.example" })]) {
      headers.set("Upgrade", "websocket");
      expect((await worker.fetch(new Request(url + "socket", { headers }), env, execCtx)).status).toBe(403);
    }
    const req = new Request(url + "ticket", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect((await worker.fetch(req, env, execCtx)).status).toBe(403);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([1, 2])("counts refused creation once without dispatching the regular-room request (run %i)", async () => {
    const { roomId, packId, post, dispatch } = await setup();
    env.observeLive = vi.fn(async () => {});
    for (let i = 0; i < 30; i++) recordRateLimitHit({ key: `live-owner:${roomId}`, windowMs: 60_000 });
    expect((await post("create", { packId, version: 0 }, true)).status).toBe(429);
    expect(dispatch).not.toHaveBeenCalled();
    expect(env.observeLive).toHaveBeenCalledOnce();
    expect(env.observeLive).toHaveBeenCalledWith("regular", [
      { type: "quality", day: Math.floor((BASE_TIME + 32_400_000) / DAY), reason: "creation", count: 1 },
    ]);
  });

  it("does not issue new tickets for a saturated socket route, without blocking other room operations", async () => {
    const { slug, anonymousToken, dispatch } = await setup();
    env.observeLive = vi.fn(async () => {});
    const path = `/api/r/${slug}/live/`;
    const ip = "192.0.2.7";
    const send = (op: string, source = ip) => apiFetch(path + op, {
      method: "POST", headers: { "CF-Connecting-IP": source }, body: JSON.stringify({ tab, anonymousToken }),
    });
    for (let i = 0; i < 300; i++) recordRateLimitHit({ key: `live-socket:${ip}`, windowMs: 60_000 });
    expect((await apiFetch(path + "socket", {
      headers: { Origin: "https://other.example", Upgrade: "websocket", "CF-Connecting-IP": ip },
    })).status).toBe(403);
    expect((await apiFetch(path + "socket", { headers: { "CF-Connecting-IP": ip } })).status).toBe(429);
    const blocked = await send("ticket");
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).not.toHaveProperty("code", "tabs");
    expect(dispatch).not.toHaveBeenCalled();
    expect((await send("status")).status).toBe(200);
    expect((await send("ticket", "192.0.2.8")).status).toBe(200);
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 59_999);
    expect((await send("ticket")).status).toBe(429);
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 60_000);
    expect((await send("ticket")).status).toBe(200);
    expect(env.observeLive).toHaveBeenCalledTimes(2);
    for (const count of [1, 2]) {
      expect(env.observeLive).toHaveBeenNthCalledWith(count, "regular", [
        expect.objectContaining({ type: "quality", reason: "network", count }),
      ]);
    }
  });

  it("never treats another room's token, the room URL or a ranking key as membership", async () => {
    const { post, dispatch, anonymousToken } = await setup();
    db.sqlite.exec("INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at) VALUES ('other','user-1','other','研','{}',0)");
    expect((await post("ticket", { nickname: "田中" })).status).toBe(401);
    expect((await post("status", { anonymousToken: "not-a-member" })).status).toBe(401);
    expect((await apiFetch("/api/r/other/live/ticket", {
      method: "POST", headers: { Authorization: "Bearer ranking-key" }, body: JSON.stringify({ tab, anonymousToken }),
    })).status).toBe(401);
    expect(dispatch).not.toHaveBeenCalled();
    const accepted = await post("ticket", { anonymousToken, owner: true, member: { id: "chosen" } });
    expect(accepted.status).toBe(200);
    const cmd = await accepted.json();
    expect(cmd).toMatchObject({ viewer: { owner: false, member: { nickname: "田中" } } });
    expect(JSON.stringify(cmd)).not.toContain(anonymousToken);
  });

  it("checks ownership on every action and only freezes active packs belonging to this room or presets", async () => {
    const { post, dispatch, anonymousToken, getByName, packId, roomId } = await setup();
    const id = crypto.randomUUID();
    for (const op of ["create", "start", "close"]) {
      expect((await post(op, { id, packId, version: 0, anonymousToken, owner: true })).status).toBe(403);
    }
    expect(dispatch).not.toHaveBeenCalled();
    const opened = await post("create", { packId, version: 0 }, true);
    expect(opened.status).toBe(200);
    expect(await opened.json()).toMatchObject({
      viewer: { owner: true }, roomId, pack: { id: packId, words: [{ id: "w-1" }, { id: "w-2" }] },
    });
    expect(getByName).toHaveBeenCalledWith(roomId);
    db.sqlite.exec("UPDATE word_packs SET is_active=0");
    expect((await post("create", { packId, version: 0 }, true)).status).toBe(404);
    db.sqlite.exec("UPDATE word_packs SET is_active=1, room_id=NULL");
    expect((await post("create", { packId, version: 0 }, true)).status).toBe(200);
    db.sqlite.exec("INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at) VALUES ('other','user-1','other','研','{}',0)");
    db.sqlite.exec("UPDATE word_packs SET room_id='other'");
    expect((await post("create", { packId, version: 0 }, true)).status).toBe(404);
  });

  it("accepts a history choice only from the owner at recruitment", async () => {
    const { post, anonymousToken, packId, dispatch } = await setup();
    const form = { packId, version: 0 };
    expect((await post("create", { ...form, saveHistory: true, anonymousToken })).status).toBe(403);
    expect((await post("create", { ...form, saveHistory: "true" }, true)).status).toBe(400);
    expect(dispatch).not.toHaveBeenCalled();
    expect(await (await post("create", form, true)).json()).not.toHaveProperty("saveHistory");
    for (const saveHistory of [false, true]) {
      const opened = await post("create", { ...form, saveHistory }, true);
      expect(await opened.json()).toMatchObject({ op: "create", saveHistory, viewer: { owner: true } });
    }
    const start = await post("start", { id: crypto.randomUUID(), saveHistory: true }, true);
    expect(await start.json()).not.toHaveProperty("saveHistory");
  });

  it("authenticates each page of live history and forwards only the authorized reader", async () => {
    const { post, dispatch, anonymousToken } = await setup();
    expect((await post("history", { owner: true, nickname: "田中" })).status).toBe(401);
    for (const before of [-1, 0, "10", 1.5]) {
      expect((await post("history", { before, anonymousToken })).status).toBe(400);
    }
    expect(dispatch).not.toHaveBeenCalled();
    const response = await post("history", { anonymousToken, owner: true, before: BASE_TIME, memberId: "other" });
    expectLiveHeaders(response);
    expectLiveHeaders(await post("status", { anonymousToken }));
    const page = await response.json();
    expect(page).toMatchObject({ op: "history", before: BASE_TIME,
      viewer: { owner: false, member: { nickname: "田中" } } });
    expect(JSON.stringify(page)).not.toContain(anonymousToken);
    expect(JSON.stringify(page)).not.toContain("other");
    expect(await (await post("history", {}, true)).json()).toMatchObject({ viewer: { owner: true } });
  });

  it("keeps an unrelated saved member separate when an owner uses a shared browser", async () => {
    const { post, anonymousToken } = await setup();
    const signedIn = await (await post("ticket", { anonymousToken }, true)).json() as { viewer: object };
    expect(signedIn.viewer).toMatchObject({ owner: true, session: { key: expect.any(String) } });
    expect(signedIn.viewer).not.toHaveProperty("member");
    const saved = await (await post("ticket", { anonymousToken })).json() as { viewer: object };
    expect(saved.viewer).toMatchObject({ owner: false, member: { nickname: "田中" } });
    expect(saved.viewer).not.toHaveProperty("session");
  });

  it("links the browser's saved token to its own login but never to a different account on a shared PC", async () => {
    const { slug, post, dispatch, roomId } = await setup();
    db.sqlite.exec(`INSERT INTO users(id,email,name,created_at) VALUES
      ('visitor','visitor@example.org','部員',0), ('other','other@example.org','同僚',0)`);
    const login = async (uid: string) => ({
      Cookie: "dakenbu_session=" + await signSessionToken({ uid, exp: BASE_TIME + 60000 }, SESSION_SECRET),
    });
    const headers = await login("visitor");
    const joined = await apiFetch(`/api/r/${slug}/join`, {
      method: "POST", headers, body: JSON.stringify({ nickname: "鈴木" }),
    });
    expect(joined.status).toBe(201);
    const { anonymousToken } = await joined.json() as { anonymousToken: string };
    const ticket = (cookie: typeof headers) => apiFetch(`/api/r/${slug}/live/ticket`, {
      method: "POST", headers: cookie, body: JSON.stringify({ tab, anonymousToken }),
    });
    const { viewer } = await (await ticket(headers)).json() as { viewer: { session: { key: string }; member: object } };
    expect(viewer.session.key).toBeTruthy();
    expect(viewer.member).toEqual({ id: expect.any(String), nickname: "鈴木" });
    for (const res of [await post("ticket", { anonymousToken }), await ticket(await login("other"))]) {
      expect((await res.json() as { viewer: object }).viewer).toEqual({ owner: false, tab, member: viewer.member });
    }
    expect(db.sqlite.prepare(`SELECT user_id, room_id FROM room_live_connections
      JOIN room_live_logins USING(login_key)`).all()).toEqual([{ user_id: "visitor", room_id: roomId }]);
    expect((await apiFetch("/api/auth/logout", { method: "POST", headers })).status).toBe(200);
    expect(JSON.parse(String(dispatch.mock.calls.at(-1)![1].body))).toEqual({ op: "revoke", session: viewer.session });
    const expired = await ticket(headers);
    expect(expired.status).toBe(401);
    expect(await expired.json()).toMatchObject({ code: "signed-out" });
    expect((await post("ticket", { anonymousToken })).status).toBe(200);
  });

  it("raises the size limit only for the final live submission and validates its shape", async () => {
    const { post, anonymousToken } = await setup();
    const word = { wordId: "one", completedAtMs: 25, correctKeys: 1, missKeys: 0, completed: true };
    const payload = { anonymousToken, id: crypto.randomUUID(), wordLogs: Array(1081).fill(word) };
    expect((await post("scores", payload)).status).toBe(200);
    expect((await post("status", payload)).status).toBe(413);
    expect((await post("scores", { ...payload, wordLogs: Array(1082).fill(word) })).status).toBe(400);
    expect((await post("scores", { ...payload, pad: "a".repeat(260000) })).status).toBe(413);
    expect((await post("scores", { ...payload, wordLogs: [{ ...word, completed: 1 }] })).status).toBe(400);
  });

  it.each(["guest", "member", "signed-in"])("finds a deletion before the membership lookup for a %s", async who => {
    const { post, dispatch, roomId, slug, anonymousToken } = await setup();
    const prepare = db.d1.prepare.bind(db.d1);
    let deleted = false;
    vi.spyOn(db.d1, "prepare").mockImplementation(sql => {
      if (!deleted && /room_members/i.test(sql)) {
        db.sqlite.prepare("DELETE FROM rooms WHERE id=?").run(roomId);
        deleted = true;
      }
      return prepare(sql);
    });
    let result: Response;
    if (who === "signed-in") {
      db.sqlite.exec("INSERT INTO users(id,email,name,created_at) VALUES ('guest','guest@example.org','来訪者',0)");
      const session = await signSessionToken({ uid: "guest", exp: BASE_TIME + 60000 }, SESSION_SECRET);
      result = await apiFetch(`/api/r/${slug}/live/ticket`, {
        method: "POST", headers: { Cookie: "dakenbu_session=" + session }, body: JSON.stringify({ tab }),
      });
    } else result = await post("ticket", who === "member" ? { anonymousToken } : {});
    expect(deleted).toBe(true);
    expect(result.status).toBe(404);
    expect(await result.json()).toEqual({ error: "ルームが見つかりません。" });
    expect(dispatch).not.toHaveBeenCalled();
    expect(db.sqlite.prepare("SELECT * FROM room_members").all()).toEqual([]);
  });

  it("reports a room deleted between lookup and ticket registration without signing the owner out", async () => {
    const { post, dispatch, roomId } = await setup();
    const batch = db.d1.batch.bind(db.d1);
    vi.spyOn(db.d1, "batch").mockImplementationOnce(stmts => {
      db.sqlite.prepare("DELETE FROM rooms WHERE id=?").run(roomId);
      return batch(stmts);
    });
    const result = await post("ticket", {}, true);
    expect(result.status).toBe(404);
    expect(await result.json()).toEqual({ error: "ルームが見つかりません。" });
    expect(dispatch).not.toHaveBeenCalled();
    expect(db.sqlite.prepare("SELECT * FROM room_live_connections").all()).toEqual([]);
    expect(db.sqlite.prepare("SELECT user_id FROM room_live_logins").get()).toEqual({ user_id: "user-1" });
  });

  it("revokes the same session in the owner's rooms without sending the login cookie to an object", async () => {
    const { post, headers, roomId, dispatch, getByName } = await setup();
    const { viewer } = await (await post("ticket", {}, true)).json() as { viewer: { session: { key: string; expires: number } } };
    expect(viewer.session.expires).toBe(BASE_TIME + 60000);
    expect(viewer.session.key).toBeTruthy();
    const revoked = Response.json({ ok: true });
    dispatch.mockResolvedValueOnce(revoked);
    const logout = await apiFetch("/api/auth/logout", { method: "POST", headers });
    expect(logout.status).toBe(200);
    expect(revoked.bodyUsed).toBe(true);
    expect(logout.headers.get("Set-Cookie")).toContain("Max-Age=0");
    expect(getByName).toHaveBeenLastCalledWith(roomId);
    const message = String(dispatch.mock.calls.at(-1)![1].body);
    expect(JSON.parse(message)).toEqual({ op: "revoke", session: { key: viewer.session.key, expires: viewer.session.expires } });
    expect(message).not.toContain(headers.Cookie.split("=")[1]);
    const expired = await post("ticket", {}, true);
    expect(expired.status).toBe(401);
    expect(await expired.json()).toMatchObject({ code: "signed-out" });
  });

  it("never wakes a room for a login that did not request live tickets", async () => {
    const { headers, getByName, post } = await setup();
    db.sqlite.exec("INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at) VALUES ('other','user-1','other','研','{}',0)");
    expect((await apiFetch("/api/auth/logout", { method: "POST", headers })).status).toBe(200);
    expect((await post("ticket", {}, true)).status).toBe(401);
    expect((await post("status", {}, true)).status).toBe(401);
    expect(getByName).not.toHaveBeenCalled();
    expect(db.sqlite.prepare("SELECT user_id FROM room_live_logins").all()).toEqual([{ user_id: null }]);
    expect(db.sqlite.prepare("SELECT * FROM room_live_connections").all()).toEqual([]);
    vi.mocked(Date.now).mockReturnValue(BASE_TIME + 60000);
    await pruneLiveLogins(db.d1);
    expect(db.sqlite.prepare("SELECT * FROM room_live_logins").all()).toEqual([]);
  });

  it("limits notifications to rooms used with this login and clears the cookie even when the room is unavailable", async () => {
    const { headers, dispatch, roomId, getByName, post, anonymousToken } = await setup();
    db.sqlite.exec("INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at) VALUES ('other','user-1','other','研','{}',0)");
    for (let i = 0; i < 2; i++) expect((await post("ticket", {}, true)).status).toBe(200);
    expect(db.sqlite.prepare("SELECT room_id FROM room_live_connections").all()).toEqual([{ room_id: roomId }]);
    getByName.mockClear();
    dispatch.mockRejectedValueOnce(new Error("lost")).mockResolvedValueOnce(new Response(null, { status: 503 }));
    const response = await apiFetch("/api/auth/logout", { method: "POST", headers });
    expect(response.status).toBe(200);
    expect(response.headers.get("Set-Cookie")).toContain("Max-Age=0");
    expect(getByName.mock.calls).toEqual([[roomId], [roomId]]);
    expect((await post("ticket", {}, true)).status).toBe(401);
    expect((await post("status", {}, true)).status).toBe(401);
    expect((await post("ticket", { anonymousToken })).status).toBe(200);
    expect(db.sqlite.prepare("SELECT * FROM room_live_connections").all()).toEqual([]);
  });

  it("prunes expired login associations but keeps other live connections", async () => {
    const { post } = await setup();
    expect((await post("ticket", {}, true)).status).toBe(200);
    db.sqlite.exec(`INSERT INTO room_live_logins VALUES ('expired','user-1',0);
      INSERT INTO room_live_connections VALUES ('expired','room-1')`);
    await pruneLiveLogins(db.d1);
    expect(db.sqlite.prepare("SELECT login_key FROM room_live_connections").all()).toEqual([{ login_key: expect.not.stringMatching(/^expired$/) }]);
  });

  it.each(["room", "account"])("pauses delivery, then purges only after successful %s deletion", async target => {
    const { roomId, headers, getByName, dispatch } = await setup();
    const paused = Response.json({ ok: true });
    const deleted = Response.json({ ok: true });
    dispatch.mockResolvedValueOnce(paused).mockResolvedValueOnce(deleted);
    const path = target === "room" ? `/api/rooms/${roomId}` : "/api/auth/account";
    const response = await apiFetch(path, { method: "DELETE", headers, body: JSON.stringify({ password: "correct-password-123" }) });
    expect(response.status).toBe(200);
    expect(getByName).toHaveBeenCalledWith(roomId);
    expect(paused.bodyUsed && deleted.bodyUsed).toBe(true);
    expect(dispatch.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toEqual([
      { op: "pause", roomId, operation: expect.any(String), deadline: BASE_TIME + 5000 }, { op: "delete" },
    ]);
    expect(db.sqlite.prepare("SELECT id FROM rooms WHERE id=?").get(roomId)).toBeUndefined();
  });

  it.each(["owns room", "no rooms", "failed"] as const)("ends access to another owner's room only on committed account deletion (%s)", async mode => {
    const { headers, dispatch, getByName } = await setup();
    const success = mode !== "failed";
    if (mode === "no rooms") db.sqlite.exec("DELETE FROM rooms WHERE owner_id='user-1'");
    db.sqlite.exec(`
      INSERT INTO users(id,email,name,created_at) VALUES ('other','other@example.org','主催者',0);
      INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at) VALUES ('r2','other','second','ゼミ','{}',0);
      INSERT INTO room_members(id,room_id,user_id,anonymous_token,nickname,created_at) VALUES ('m2','r2','user-1','tester-2','佐藤',0);`);
    const ticket = await apiFetch("/api/r/second/live/ticket", {
      method: "POST", headers, body: JSON.stringify({ tab, anonymousToken: "tester-2" }),
    });
    const { viewer } = await ticket.json() as { viewer: { session: { key: string } } };
    expect(viewer.session.key).toBeTruthy();
    getByName.mockClear();
    dispatch.mockClear();
    if (!success) db.sqlite.exec("CREATE TRIGGER test_failure BEFORE DELETE ON rooms BEGIN SELECT RAISE(ABORT, 'test'); END");
    const response = await apiFetch("/api/auth/account", {
      method: "DELETE", headers, body: JSON.stringify({ password: "correct-password-123" }),
    });
    expect(response.status).toBe(success ? 200 : 503);
    if (success) {
      expect(getByName).toHaveBeenLastCalledWith("r2");
      if (mode === "no rooms") expect(getByName).toHaveBeenCalledOnce();
      expect(JSON.parse(String(dispatch.mock.calls.at(-1)![1].body))).toMatchObject({
        op: "revoke", session: { key: viewer.session.key },
      });
    } else expect(getByName).not.toHaveBeenCalledWith("r2");
    expect(db.sqlite.prepare("SELECT room_id FROM room_live_connections").all()).toEqual(success ? [] : [{ room_id: "r2" }]);
    expect(db.sqlite.prepare("SELECT user_id FROM room_live_logins").get()).toEqual({ user_id: success ? null : "user-1" });
    expect(db.sqlite.prepare("SELECT id FROM rooms WHERE id='r2'").get()).toBeTruthy();
  });

  it.each(["room", "account"])("checks D1 again after a failed %s delete instead of permanently disabling practice", async target => {
    const { roomId, headers, dispatch } = await setup();
    db.sqlite.exec("CREATE TRIGGER test_failure BEFORE DELETE ON rooms BEGIN SELECT RAISE(ABORT, 'test'); END");
    const path = target === "room" ? `/api/rooms/${roomId}` : "/api/auth/account";
    const response = await apiFetch(path, { method: "DELETE", headers, body: JSON.stringify({ password: "correct-password-123" }) });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: expect.stringMatching(/削除.*確認.*やり直してください/) });
    expect(db.sqlite.prepare("SELECT id FROM rooms WHERE id=?").get(roomId)).toBeTruthy();
    const [pause, check] = dispatch.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
    expect(pause.op).toBe("pause");
    expect(check).toEqual({ op: "reconcile", operation: pause.operation });
  });

  it.each([409, 503])("resumes all surviving rooms and reports an unsuccessful pause (%i)", async status => {
    const { headers, dispatch } = await setup();
    db.sqlite.exec("INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at) VALUES ('other','user-1','other','研','{}',0)");
    const replies = [status, 200, 200, 200].map(code => Response.json({ ok: code === 200 }, { status: code }));
    for (const reply of replies) dispatch.mockResolvedValueOnce(reply);
    const response = await apiFetch("/api/auth/account", {
      method: "DELETE", headers, body: JSON.stringify({ password: "correct-password-123" }),
    });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: expect.stringContaining(status === 409 ? "削除処理中" : "やり直してください") });
    expect(db.sqlite.prepare("SELECT id FROM rooms").all()).toHaveLength(2);
    const ops = dispatch.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
    expect(ops.map(cmd => cmd.op)).toEqual(["pause", "pause", "reconcile", "reconcile"]);
    expect(replies.every(reply => reply.bodyUsed)).toBe(true);
    expect(new Set(ops.map(cmd => cmd.operation)).size).toBe(1);
  });

  it("does not delete a new room created in the gap between pausing the owned rooms and committing account removal", async () => {
    const { headers, post, dispatch } = await setup();
    expect((await post("ticket", {}, true)).status).toBe(200);
    dispatch.mockClear().mockImplementationOnce(async () => {
      db.sqlite.exec("INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at) VALUES ('new','user-1','new','追加分','{}',0)");
      return Response.json({ ok: true });
    });
    const response = await apiFetch("/api/auth/account", {
      method: "DELETE", headers, body: JSON.stringify({ password: "correct-password-123" }),
    });
    expect(response.status).toBe(409);
    expect(db.sqlite.prepare("SELECT id FROM rooms WHERE owner_id='user-1'").all()).toHaveLength(2);
    expect(db.sqlite.prepare("SELECT user_id FROM room_live_logins").get()).toEqual({ user_id: "user-1" });
    expect(db.sqlite.prepare("SELECT room_id FROM room_live_connections").get()).toEqual({ room_id: "room-1" });
    expect(dispatch.mock.calls.map(([, init]) => JSON.parse(String(init.body)).op)).toEqual(["pause", "reconcile"]);
    expect((await post("status", {}, true)).status).toBe(200);
  });

  it.each([
    { phase: "pause", timeout: 5000 },
    { phase: "reconciliation", timeout: 1500 },
  ])("bounds an unresponsive room $phase at $timeout ms without deleting anything", async ({ phase, timeout }) => {
    const { roomId, headers, dispatch } = await setup();
    const tasks: Promise<unknown>[] = [];
    const taskStates: unknown[] = [];
    execCtx.waitUntil = task => {
      const index = tasks.length;
      taskStates.push("pending");
      tasks.push(task.then(result => { taskStates[index] = result; }));
    };
    const gate = () => {
      let release!: () => void;
      const pending = new Promise<void>(resolve => { release = resolve; });
      return { pending, release };
    };
    const sent = gate();
    const pauseReply = gate();
    const reconcileReply = gate();
    vi.useFakeTimers({ now: BASE_TIME });
    try {
      // A prompt refusal leaves time to wait for reconciliation. A timed-out pause does not.
      dispatch.mockImplementationOnce(async () => {
        if (phase === "reconciliation") return new Response(null, { status: 503 });
        sent.release();
        await pauseReply.pending;
        return new Response(null, { status: 200 });
      }).mockImplementationOnce(async () => {
        sent.release();
        await reconcileReply.pending;
        return new Response(null, { status: 204 });
      });
      const received = vi.fn((response: Response) => ({ response, atResponse: [...taskStates] }));
      const request = Promise.resolve(apiFetch(`/api/rooms/${roomId}`, { method: "DELETE", headers })).then(received);
      await Promise.race([sent.pending, request]);
      await vi.advanceTimersByTimeAsync(timeout - 1);
      expect(dispatch).toHaveBeenCalledTimes(phase === "pause" ? 1 : 2);
      expect(received).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(received).toHaveBeenCalledOnce();
      const { response, atResponse } = await request;
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: expect.stringContaining("やり直してください") });
      expect(db.sqlite.prepare("SELECT id FROM rooms WHERE id=?").get(roomId)).toBeDefined();
      expect(dispatch).toHaveBeenCalledTimes(2);
      const [pause, resume] = dispatch.mock.calls.map(([, args]) => JSON.parse(String(args.body)));
      expect(pause).toMatchObject({ op: "pause", roomId, deadline: BASE_TIME + 5000, operation: expect.any(String) });
      expect(resume).toEqual({ op: "reconcile", operation: pause.operation });
      expect(vi.getTimerCount()).toBe(0);

      // Distinct replies identify which room command each waitUntil promise actually covers.
      const finished = (status: number) => [{ status: "fulfilled", value: { ok: status < 300, status } }];
      const pauseResult = finished(phase === "pause" ? 200 : 503);
      expect(atResponse).toEqual([phase === "pause" ? "pending" : pauseResult, "pending"]);
      pauseReply.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(taskStates).toEqual([pauseResult, "pending"]);
      reconcileReply.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(taskStates).toEqual([pauseResult, finished(204)]);
    } finally {
      pauseReply.release();
      reconcileReply.release();
      vi.useRealTimers();
      await Promise.all(tasks);
    }
    expect(db.sqlite.prepare("SELECT id FROM rooms WHERE id=?").get(roomId)).toBeDefined();
  });
});

describe("Teams link code consumption", () => {
  async function setup() {
    const { roomId, userId } = await seedRoomAndPack();
    Object.assign(env, { TEAMS_BOT_APP_ID: "test", TEAMS_BOT_APP_PASSWORD: "test", TEAMS_BOT_TENANT_ID: "tenant" });
    db.sqlite.prepare("INSERT INTO teams_link_codes VALUES ('DKB-123456', ?, ?, ?, NULL, ?, '')")
      .run(roomId, userId, BASE_TIME + 60_000, BASE_TIME);
    vi.spyOn(teamsBot, "verifyBotFrameworkJwt").mockResolvedValue({ valid: true });
    const reply = vi.spyOn(teamsBot, "sendTeamsBotActivity").mockResolvedValue({ ok: true, status: 200 });
    const meta = vi.spyOn(teamsBot, "fetchTeamsChannelMeta").mockResolvedValue({ workspaceName: null, channelLabel: null });
    const link = (id: string) => apiFetch("/api/integrations/teams/messages", {
      method: "POST", body: JSON.stringify({
        type: "message", text: "link DKB-123456", serviceUrl: "https://smba.trafficmanager.net/test/",
        conversation: { id, conversationType: "channel" },
      }),
    });
    return { reply, meta, link };
  }

  it.each(["unchanged", "teams_bot", "slack"])("only unlinks the target verified for an uninstalled team (%s)", async next => {
    const { reply } = await setup();
    const encrypted = await encryptSecret(JSON.stringify({ teamId: "removed" }), WEBHOOK_KEY);
    db.sqlite.prepare(`INSERT INTO room_webhooks
      (id,room_id,provider,encrypted_url,url_hint,external_target_id,enabled,created_at,updated_at)
      VALUES ('same','room-1','teams_bot',?,'hint','channel',1,1,2)`).run(encrypted);
    const original = secrets.decryptSecret;
    const decrypt = vi.spyOn(secrets, "decryptSecret").mockImplementationOnce(async (input, key) => {
      if (next !== "unchanged") {
        const replacement = await encryptSecret(JSON.stringify({ teamId: "retained" }), WEBHOOK_KEY);
        db.sqlite.prepare("UPDATE room_webhooks SET provider=?, encrypted_url=? WHERE id='same'").run(next, replacement);
      }
      return original(input, key);
    });
    const response = await apiFetch("/api/integrations/teams/messages", {
      method: "POST", body: JSON.stringify({
        type: "installationUpdate", action: "remove", serviceUrl: "https://smba.trafficmanager.net/test/",
        conversation: { id: "another-channel", conversationType: "channel" }, channelData: { team: { id: "removed" } },
      }),
    });
    expect(response.status).toBe(200);
    expect(decrypt).toHaveBeenCalledOnce();
    expect(reply).not.toHaveBeenCalled();
    expect(db.sqlite.prepare("SELECT provider FROM room_webhooks").all())
      .toEqual(next === "unchanged" ? [] : [{ provider: next }]);
  });

  it("retains only the last issued code when two admin tabs request a replacement", async () => {
    const { link } = await setup();
    const token = await signSessionToken({ uid: "user-1", exp: BASE_TIME + 60_000 }, SESSION_SECRET);
    vi.spyOn(teamsBot, "generateTeamsLinkCode").mockReturnValueOnce("DKB-000001").mockReturnValueOnce("DKB-000002");
    const issue = (version: string | null = "") => apiFetch("/api/rooms/room-1/teams-link-code", {
      method: "POST", headers: { Cookie: "dakenbu_session=" + token }, body: JSON.stringify({ version: version ?? undefined }),
    });
    expect((await issue(null)).status).toBe(409);
    expect((await issue("old")).status).toBe(409);
    expect((await Promise.all([issue(), issue()])).map(r => r.status)).toEqual([200, 200]);
    expect(db.sqlite.prepare("SELECT code FROM teams_link_codes").all()).toEqual([{ code: "DKB-000002" }]);
    await link("obsolete");
    expect(db.sqlite.prepare("SELECT * FROM room_webhooks").get()).toBeUndefined();
  });

  it("accepts only the first channel to finish and never overwrites it on a late completion", async () => {
    const { link, meta, reply } = await setup();
    let signalStarted!: () => void;
    let resume!: () => void;
    const started = new Promise<void>(resolve => { signalStarted = resolve; });
    const suspended = new Promise<void>(resolve => { resume = resolve; });
    meta.mockImplementationOnce(async () => {
      signalStarted();
      await suspended;
      return { workspaceName: null, channelLabel: null };
    });
    const late = link("late");
    await started;
    expect((await link("winner")).status).toBe(200);
    resume();
    expect((await late).status).toBe(200);
    expect(db.sqlite.prepare("SELECT provider,external_target_id FROM room_webhooks").all())
      .toEqual([{ provider: "teams_bot", external_target_id: "winner" }]);
    expect(reply).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(reply.mock.calls[0][0].activity)).toContain("連携が完了しました");
    expect(reply.mock.calls[1][0].activity.text).toContain("使用済み");
  });

  it("atomically replaces an existing destination and consumes its code only on success", async () => {
    const { link, reply } = await setup();
    db.sqlite.exec(`INSERT INTO room_webhooks (id, room_id, provider, encrypted_url, url_hint, enabled, created_at, updated_at)
      VALUES ('old', 'room-1', 'slack', 'unused', 'hint', 0, 1, 2);
      UPDATE teams_link_codes SET notification_version=(SELECT notification_version FROM rooms WHERE id='room-1');
      CREATE TRIGGER abort_update BEFORE UPDATE ON room_webhooks BEGIN SELECT RAISE(ABORT,'test'); END`);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await link("first")).status).toBe(500);
    expect(db.sqlite.prepare("SELECT consumed_at FROM teams_link_codes").get()?.consumed_at).toBeNull();
    expect(db.sqlite.prepare("SELECT provider FROM room_webhooks").get()?.provider).toBe("slack");
    expect(reply).not.toHaveBeenCalled();
    db.sqlite.exec("DROP TRIGGER abort_update");
    expect((await link("second")).status).toBe(200);
    expect(db.sqlite.prepare("SELECT id,provider,enabled,external_target_id,created_at FROM room_webhooks").all())
      .toEqual([{ id: "old", provider: "teams_bot", enabled: 1, external_target_id: "second", created_at: 1 }]);
    expect(db.sqlite.prepare("SELECT consumed_at FROM teams_link_codes").get()?.consumed_at).toBe(BASE_TIME);
    expect(JSON.stringify(reply.mock.calls[0][0].activity)).toContain("連携が完了しました");
  });

  it("rejects pre-migration codes and settings changes during the metadata lookup", async () => {
    const { link, meta, reply } = await setup();
    db.sqlite.exec("UPDATE teams_link_codes SET notification_version=NULL");
    expect((await link("legacy")).status).toBe(200);
    expect(meta).not.toHaveBeenCalled();
    db.sqlite.exec("UPDATE teams_link_codes SET notification_version=''");
    meta.mockImplementationOnce(async () => {
      db.sqlite.prepare("UPDATE rooms SET notify_config_json = ?").run(JSON.stringify(DEFAULT_NOTIFY_CONFIG));
      return { workspaceName: null, channelLabel: null };
    });
    expect((await link("pending")).status).toBe(200);
    expect(meta).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls[1][0].activity.text).toContain("通知設定");
    expect(db.sqlite.prepare("SELECT * FROM room_webhooks").all()).toEqual([]);
    expect(db.sqlite.prepare("SELECT consumed_at FROM teams_link_codes").get()?.consumed_at).toBeNull();
  });

  it("rechecks expiry after the metadata lookup", async () => {
    const { link, meta, reply } = await setup();
    meta.mockImplementationOnce(async () => {
      vi.mocked(Date.now).mockReturnValue(BASE_TIME + 60_001);
      return { workspaceName: null, channelLabel: null };
    });
    expect((await link("late")).status).toBe(200);
    expect(reply.mock.calls[0][0].activity.text).toContain("有効期限");
    expect(db.sqlite.prepare("SELECT * FROM room_webhooks").all()).toEqual([]);
    expect(db.sqlite.prepare("SELECT consumed_at FROM teams_link_codes").get()?.consumed_at).toBeNull();
  });
});
