import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/d1";
import { parse } from "jsonc-parser";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import { FREE_MAX_CUSTOM_PACKS, FREE_MAX_ROOMS, ROOM_CREATE_RECOVERY_MS } from "../../shared/room-limits";
import { createRoomOnce, pruneRoomCreationRequests } from "../db/room-creation";
import { getJstWeekKey } from "../../shared/scoring";
import type { RoomRankingResponse, RoomSummary, WordPackDetail } from "../../shared/types";
import { DEFAULT_NOTIFY_CONFIG } from "../../shared/types";
import { saveRoomNotifications } from "../db/room-notifications";
import * as schema from "../db/schema";
import * as roomPacks from "../db/room-packs";
import { createTestD1 } from "../db/d1.test-helper";
import worker from "../index";
import { signSessionToken } from "../lib/crypto";
import type { AppBindings } from "../lib/env";
import { runWeeklyDigestCron, sendWeeklyDigestForRoom } from "../lib/digest";
import { pruneRoomSessions } from "./play";
import { clearRateLimits } from "../lib/rate-limit";
import * as webhook from "../lib/webhook";

const origin = "https://dakenbu.example";
const sessionSecret = "test-only-session-signing";
const now = Date.parse("2026-12-14T10:00:00+09:00");
const week = getJstWeekKey(new Date(now));
let db: ReturnType<typeof createTestD1>;
let env: AppBindings;

beforeEach(() => {
  clearRateLimits();
  vi.spyOn(Date, "now").mockReturnValue(now);
  db = createTestD1();
  env = { DB: db.d1, APP_URL: origin, SESSION_SECRET: sessionSecret } as AppBindings;
  db.sqlite.exec(`
    INSERT INTO users (id, email, name, created_at) VALUES
      ('owner','owner@example.org','Owner',0), ('other','other@example.org','Other',0);
    INSERT INTO rooms (id, owner_id, slug, name, notify_config_json, created_at) VALUES
      ('room','owner','lab','Lab','{}',1), ('empty','owner','empty','Empty','{}',2),
      ('foreign','other','other','Other','{}',3);
    INSERT INTO word_packs (id, room_id, title, is_active, created_at) VALUES
      ('z','room','Z',1,1), ('a','room','A',1,1), ('draft','room','Draft',0,2),
      ('preset',NULL,'Preset',1,3), ('foreign','foreign','Other',1,4);
    INSERT INTO words (id, pack_id, display, reading, sort_order) VALUES
      ('two','z','B','b',1), ('one','z','A','a',0), ('p','preset','P','p',0),
      ('d','draft','D','d',0), ('foreign','foreign','X','x',0);
  `);
});

afterEach(() => {
  db.sqlite.close();
  vi.restoreAllMocks();
});

async function request(path: string, admin = false, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (admin) {
    const token = await signSessionToken({ uid: "owner", exp: now + 60_000 }, sessionSecret);
    headers.set("Cookie", "dakenbu_session=" + token);
  }
  return worker.fetch(new Request(origin + "/api" + path, { ...init, headers }), env,
    { waitUntil: vi.fn() } as unknown as ExecutionContext);
}

function save(path: string, method: "POST" | "PUT" | "PATCH", body: unknown) {
  return request(path, true, {
    method,
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function addScores() {
  const member = db.sqlite.prepare("INSERT INTO room_members (id,room_id,anonymous_token,nickname,created_at) VALUES (?,'room',?,?,0)");
  // A reached the tied score first, even though B's member ID sorts before A's.
  for (const [id, name] of [["z", "A"], ["a", "B"], ["c", "C"], ["d", "D"]]) {
    member.run(id, "token-for-" + id, name);
  }
  const score = db.sqlite.prepare(`INSERT INTO scores (id,room_id,member_id,pack_id,score,keys_per_sec,
    accuracy,correct_keys,miss_keys,completed_words,week_key,created_at) VALUES (?,'room',?,'z',?,1,100,?,0,1,?,?)`);
  for (const [id, points, time] of [
    ["z", 1000, 5], ["a", 1000, 2], ["z", 1000, 1], ["c", 500, 4], ["d", 1900, 0],
  ] as const) {
    score.run(String(time), id, points, points / 10, time === 0 ? "past" : week, time);
  }
}

it("counts active and empty packs, keeps the default order, and sums only this week's keys", async () => {
  const queries = vi.spyOn(db.d1, "prepare");
  const room = await (await request("/r/lab")).json();
  expect(room).toMatchObject({ room: { weekKey: week, memberCount: 0, weeklyTotalKeys: 0, packs: [
    { id: "z", wordCount: 2 }, { id: "a", wordCount: 0 }, { id: "preset", wordCount: 1 },
  ] } });
  expect(queries.mock.calls.length).toBeLessThanOrEqual(3);
  addScores();
  expect(await (await request("/r/lab")).json()).toMatchObject({ room: { memberCount: 4, weeklyTotalKeys: 350 } });
  expect(await (await request("/r/empty")).json()).toMatchObject({
    room: { memberCount: 0, weeklyTotalKeys: 0, packs: [{ id: "preset", wordCount: 1 }] },
  });
  vi.mocked(Date.now).mockReturnValue(now + 7 * 86_400_000);
  expect(await (await request("/r/lab")).json()).toMatchObject({ room: { memberCount: 4, weeklyTotalKeys: 0 } });
});

it("uses the same owner-only totals for list and detail, including drafts and ordered words only in detail", async () => {
  addScores();
  db.sqlite.exec(`INSERT INTO room_webhooks
    (id,room_id,provider,encrypted_url,url_hint,channel_label,workspace_name,enabled,created_at,updated_at)
    VALUES ('hook','room','slack','not-for-clients','masked','channel','workspace',0,0,0)`);
  const queries = vi.spyOn(db.d1, "prepare");
  const { rooms } = await (await request("/rooms", true)).json() as { rooms: RoomSummary[] };
  expect(queries.mock.calls.length).toBeLessThanOrEqual(2);
  expect(rooms).toMatchObject([
    { id: "empty", memberCount: 0, totalPlays: 0, webhookProvider: null, webhookUrlHint: null },
    { id: "room", memberCount: 4, totalPlays: 5, webhookProvider: "slack", webhookEnabled: false,
      webhookUrlHint: "masked", webhookChannelLabel: "channel", webhookWorkspaceName: "workspace" },
  ]);
  expect(JSON.stringify(rooms)).not.toMatch(/not-for-clients|rankingApiKeyHash|passcodeHash/);
  queries.mockClear();
  const detail = await (await request("/rooms/room", true)).json() as { room: RoomSummary; packs: WordPackDetail[] };
  expect(queries.mock.calls.length).toBeLessThanOrEqual(4);
  expect(detail.room).toEqual({ ...rooms[1], rankingKeyVersion: null, webhookVersion: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
  expect(JSON.stringify(detail)).not.toMatch(/not-for-clients|rankingApiKeyHash|passcodeHash/);
  expect(detail.packs.map(p => p.createdAt)).toEqual([3, 2, 1, 1]);
  expect(Object.fromEntries(detail.packs.map(p => [p.id, [p.wordCount, p.words.map(w => w.id)]]))).toEqual({
    preset: [1, ["p"]], draft: [1, ["d"]], z: [2, ["one", "two"]], a: [0, []],
  });
  expect((await request("/rooms/foreign", true)).status).toBe(404);
});

function playerRequest(path: "sessions" | "scores", body: object) {
  return request("/r/lab/" + path, false, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(body),
  });
}

function seedSession(memberId: string, id = "run", time = now) {
  db.sqlite.prepare("INSERT INTO play_sessions VALUES (?,'room',?,'z',?,?,0)")
    .run(id, memberId, time - 60_000, time + 60_000);
}

function scoreData(memberId: string, correctKeys: number, sessionId = "run") {
  const wordLogs = Array.from({ length: correctKeys }, (_, i) => ({
    wordId: i % 2 ? "one" : "two", completedAtMs: i * 50, correctKeys: 1, missKeys: 0, completed: true,
  }));
  return { anonymousToken: "token-for-" + memberId, sessionId, durationMs: 60_000,
    correctKeys, missKeys: 0, completedWords: wordLogs.length, wordLogs };
}

async function submitScore(memberId: string, correctKeys: number) {
  seedSession(memberId);
  const response = await playerRequest("scores", scoreData(memberId, correctKeys));
  expect(response.status).toBe(200);
  return response.json();
}

it("recovers exactly one room even at the free limit, without reviving deleted rooms", async () => {
  env.WEBHOOK_ENCRYPTION_KEY = "test-only-webhook-key";
  const input = { name: "Lab", passcode: "fake pass", createRequest: "a".repeat(32) };
  const create = (change: Partial<typeof input> = {}) => save("/rooms", "POST", { ...input, ...change });
  const pair = await Promise.all([create(), create()]);
  expect(pair.map(r => r.status).sort()).toEqual([200, 201]);
  const [first, second] = await Promise.all(pair.map(r => r.json() as Promise<{ room: RoomSummary }>));
  expect(first).toEqual(second);
  expect(first.room.id).not.toBe("room");
  expect(first.room.hasPasscode).toBe(true);
  expect(JSON.stringify(first)).not.toContain(input.createRequest);
  const receipt = db.sqlite.prepare("SELECT * FROM room_creation_requests").all();
  expect(receipt).toHaveLength(1);
  expect(JSON.stringify(receipt)).not.toContain(input.createRequest);
  expect(JSON.stringify(receipt)).not.toContain(input.passcode);
  expect((await create({ name: "Different" })).status).toBe(409);
  expect((await create({ passcode: "" })).status).toBe(409);
  expect((await create({ passcode: "different" })).status).toBe(409);
  expect((await create({ createRequest: "bad" })).status).toBe(400);
  expect((await create({ createRequest: "b".repeat(32) })).status).toBe(201);
  const different = await Promise.all(["c", "d"].map(key => create({ createRequest: key.repeat(32) })));
  expect(different.map(r => r.status).sort()).toEqual([201, 403]);
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM rooms WHERE owner_id='owner'").get()?.n).toBe(FREE_MAX_ROOMS);
  expect(await (await create()).json()).toEqual(first);
  const other = await createRoomOnce(db.d1, "other", true, input.name, null, input.createRequest);
  expect(other?.created).toBe(true);
  expect(other?.id).not.toBe(first.room.id);
  db.sqlite.prepare("DELETE FROM rooms WHERE id=?").run(first.room.id);
  expect((await create()).status).toBe(409);
  await pruneRoomCreationRequests(db.d1, now + ROOM_CREATE_RECOVERY_MS);
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM room_creation_requests").get()?.n).toBe(4);
  await pruneRoomCreationRequests(db.d1, now + ROOM_CREATE_RECOVERY_MS + 1);
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM room_creation_requests").get()?.n).toBe(0);
});

it("does not leave a room behind if the creation acknowledgement fails", async () => {
  db.sqlite.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON room_creation_requests
    BEGIN SELECT RAISE(ABORT, 'injected receipt failure'); END;`);
  await expect(createRoomOnce(db.d1, "owner", false, "New room", null, "e".repeat(32)))
    .rejects.toThrow("injected receipt failure");
  expect(db.sqlite.prepare("SELECT id FROM rooms WHERE name='New room'").get()).toBeUndefined();
});

it("a signed-in entry retry never rolls back a later, explicit rename", async () => {
  const join = (body: object) => save("/r/lab/join", "POST", body);
  const original = { nickname: "Old", joinRequest: "d".repeat(32) };
  const response = await join(original);
  expect(response.status).toBe(201);
  const saved = await response.json() as { anonymousToken: string };
  expect(await (await join(original)).json()).toEqual(saved);
  expect((await join({ nickname: "New", expectedNickname: "Old", anonymousToken: saved.anonymousToken })).status).toBe(200);
  expect((await join(original)).status).toBe(409);
  expect(await (await join({ ...original, joinRequest: "e".repeat(32) })).json()).toMatchObject({
    member: { nickname: "New", nicknameRevision: 1 },
  });
  expect(db.sqlite.prepare("SELECT nickname FROM room_members").all()).toEqual([{ nickname: "New" }]);
});

const notifications = "/rooms/room/notifications";
const testUrl = "https://hooks.slack.com/services/T0/B0/" + "mock".repeat(4);
const notifyConfig = { ...DEFAULT_NOTIFY_CONFIG, onEveryPlay: true, onTrainingPass: false };
const readSettings = async () => (await request("/rooms/room", true)).json() as Promise<{
  notificationVersion: string; room: RoomSummary;
}>;

it("saves the destination and event choices together, retaining omitted settings and metadata", async () => {
  env.WEBHOOK_ENCRYPTION_KEY = "test-only-webhook-key";
  expect((await save(notifications, "PUT", { version: "", notifyConfig, enabled: true })).status).toBe(400);
  expect((await save(notifications, "PUT", { version: "", notifyConfig, url: "invalid" })).status).toBe(400);
  expect((await save(notifications, "PUT", { notifyConfig })).status).toBe(409);
  expect((await save("/rooms/room/webhook", "PUT", { url: testUrl, enabled: true })).status).toBe(409);
  expect((await save("/rooms/foreign/notifications", "PUT", { version: "", notifyConfig })).status).toBe(404);
  expect((await save(notifications, "PUT", { version: "", notifyConfig })).status).toBe(200);
  const events = await readSettings();
  expect(events.notificationVersion).toBeTruthy();
  expect((await save(notifications, "PUT", { version: events.notificationVersion, url: testUrl, enabled: false })).status).toBe(200);
  const connected = await readSettings();
  expect(connected.room).toMatchObject({ webhookProvider: "slack", webhookEnabled: false, notifyConfig });
  expect(connected.notificationVersion).not.toBe(events.notificationVersion);
  expect(JSON.stringify(connected)).not.toContain(testUrl);
  for (const body of [{ url: testUrl }, { enabled: true }, { remove: true }]) {
    expect((await save("/rooms/room/webhook", "PUT", body)).status).toBe(409);
  }
  expect((await save("/rooms/room", "PATCH", { notifyConfig: DEFAULT_NOTIFY_CONFIG })).status).toBe(409);
  expect((await save("/rooms/room", "PATCH", {})).status).toBe(400);
  expect(await readSettings()).toEqual(connected);
  db.sqlite.exec("UPDATE room_webhooks SET channel_label = 'lab' WHERE room_id = 'room'");
  const fresh = await readSettings();
  expect((await save(notifications, "PUT", { version: connected.notificationVersion, remove: true })).status).toBe(409);
  const { onTrainingPass: _, ...olderConfig } = DEFAULT_NOTIFY_CONFIG;
  expect((await save(notifications, "PUT", {
    version: fresh.notificationVersion, enabled: true, notifyConfig: olderConfig,
  })).status).toBe(200);
  const enabled = await readSettings();
  expect(enabled.room).toMatchObject({ webhookEnabled: true, webhookChannelLabel: "lab",
    notifyConfig: { ...olderConfig, onTrainingPass: false } });
  expect((await save(notifications, "PUT", { version: enabled.notificationVersion, remove: true })).status).toBe(200);
  expect((await readSettings()).room).toMatchObject({ webhookProvider: null, notifyConfig: enabled.room.notifyConfig });
});

it("rolls back preferences if the destination fails and guards the second write after a stale read", async () => {
  db.sqlite.exec(`CREATE TRIGGER fail_hook BEFORE INSERT ON room_webhooks
    BEGIN SELECT RAISE(ABORT, 'injected destination failure'); END;`);
  const replace = { kind: "replace", enabled: true, encryptedUrl: "fake", provider: "slack", urlHint: "masked" } as const;
  await expect(saveRoomNotifications(db.d1, "room", "owner", "", JSON.stringify(notifyConfig), replace))
    .rejects.toThrow("injected destination failure");
  expect(await readSettings()).toMatchObject({ notificationVersion: "", room: { notifyConfig: DEFAULT_NOTIFY_CONFIG } });
  db.sqlite.exec("DROP TRIGGER fail_hook");
  const write = (version: string) => saveRoomNotifications(db.d1, "room", "owner", version, "{}", replace);
  expect(await write("")).toBe(true);
  const connected = await readSettings();
  for (const hook of [replace, { kind: "toggle", enabled: false } as const, { kind: "remove" } as const]) {
    expect(await saveRoomNotifications(db.d1, "room", "owner", "", JSON.stringify(notifyConfig), hook)).toBe(false);
    expect(await readSettings()).toEqual(connected);
  }
  db.sqlite.exec("UPDATE rooms SET notify_config_json='{ \"onEveryPlay\":true }' WHERE id='room'");
  expect(await write(connected.notificationVersion)).toBe(false);
  const send = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected request"));
  const result = await webhook.dispatchRoomWebhook({
    db: drizzle(db.d1, { schema }), roomId: "room", encryptionKey: "unused",
    notificationVersion: connected.notificationVersion,
    event: { type: "test", roomUrl: origin, roomName: "Lab" },
  });
  expect(result).toMatchObject({ ok: false, error: "Webhookが設定されていないか無効です" });
  expect(send).not.toHaveBeenCalled();
});

function watchLeaderNotifications() {
  env.WEBHOOK_ENCRYPTION_KEY = "test-only-webhook-key";
  db.sqlite.exec(`
    UPDATE rooms SET notify_config_json = '{"onNewLeader":true,"onPersonalBest":false,"onEveryPlay":false}' WHERE id = 'room';
    INSERT INTO room_webhooks
    (id,room_id,provider,encrypted_url,url_hint,enabled,created_at,updated_at)
    VALUES ('hook','room','slack','unused','masked',1,0,0)`);
  return vi.spyOn(webhook, "dispatchRoomWebhook").mockResolvedValue({ ok: true });
}

it.each([false, true])("uses stored records for personal best and weekly leadership (prior scores: %s)", async prior => {
  if (prior) addScores();
  else db.sqlite.exec("INSERT INTO room_members (id,room_id,anonymous_token,nickname,created_at) VALUES ('d','room','token-for-d','D',0)");
  const send = watchLeaderNotifications();
  expect(await submitScore("d", 160)).toMatchObject({ result: {
    score: 1600, isPersonalBest: !prior, personalBestDiff: null, isNewWeeklyLeader: true, weeklyRank: 1, allTimeRank: 1,
  } });
  expect(send).toHaveBeenCalledOnce();
  const ranking = await (await request("/r/lab/ranking")).json() as RoomRankingResponse;
  expect(ranking.packId).toBe("z");
  expect(ranking.weeklyRanking.map(row => row.nickname)).toEqual(prior ? ["D", "A", "B", "C"] : ["D"]);
  if (prior) {
    expect(ranking.weeklyRanking[1].achievedAt).toBe(1);
    expect(ranking.weeklyRanking[3]).toMatchObject({ rank: 4, nickname: "C", score: 500 });
  }
  expect(ranking.allTimeRanking[0].score).toBe(prior ? 1900 : 1600);
  const event = send.mock.calls[0][0].event;
  assert(event.type === "new_leader");
  expect(event.previousLeader).toBe(prior ? "A" : null);
  expect(event.top3).toEqual(prior
    ? [{ nickname: "D", score: 1600 }, { nickname: "A", score: 1000 }, { nickname: "B", score: 1000 }]
    : [{ nickname: "D", score: 1600 }]);
  if (prior) {
    for (const provider of ["slack", "discord", "teams", "google_chat"]) {
      expect(JSON.stringify(webhook.buildWebhookPayload(provider, event))).not.toContain("500 pt");
    }
  }
});

it.each([
  { memberId: "z", keys: 110, rank: 1, gain: 100, newLeader: false },
  { memberId: "a", keys: 110, rank: 1, gain: 100, newLeader: true },
  { memberId: "c", keys: 100, rank: 3, gain: 500, newLeader: false },
])("notifies only on a change of leader, including ties ($memberId)", async ({ memberId, keys, rank, gain, newLeader }) => {
  addScores();
  const send = watchLeaderNotifications();
  expect(await submitScore(memberId, keys)).toMatchObject({ result: {
    score: keys * 10, weeklyRank: rank, isNewWeeklyLeader: newLeader, isPersonalBest: true, personalBestDiff: gain,
  } });
  expect(send).toHaveBeenCalledTimes(newLeader ? 1 : 0);
  if (newLeader) expect(send.mock.calls[0][0].event).toMatchObject({
    type: "new_leader", nickname: "B", previousLeader: "A",
  });
});

it("saves normalized words and their order for both creation and editing", async () => {
  const words = Array.from({ length: 16 }, (_, i) => ({
    display: " 語" + i, reading: " ゴＡ" + i, hint: i % 2 ? " 注 " : "",
  }));
  const path = "/rooms/room/packs";
  const created = await save(path, "POST", { title: "New", notifyOnCreate: false, words });
  expect(created.status).toBe(201);
  const { packId } = await created.json() as { packId: string };
  const read = () => db.sqlite.prepare(
    "SELECT display,reading,hint,sort_order FROM words WHERE pack_id = ? ORDER BY sort_order",
  ).all(packId);
  const saved = words.map((_, i) => ({
    display: "語" + i, reading: "ごa" + i, hint: i % 2 ? "注" : null, sort_order: i,
  }));
  expect(read()).toEqual(saved);
  const edited = await save(path + "/" + packId, "PUT", { editVersion: (await detail(packId)).editVersion, title: "Edited", words: words.reverse() });
  expect(edited.status).toBe(200);
  expect(read()).toEqual(saved.reverse().map((word, i) => ({ ...word, sort_order: i })));
});

it("applies free plan limits only to the owner's rooms and the custom packs in the target room", async () => {
  const addRoom = db.sqlite.prepare(
    "INSERT INTO rooms (id, owner_id, slug, name, notify_config_json, created_at) VALUES (?, 'owner', ?, 'R', '{}', 0)",
  );
  for (let i = 2; i < FREE_MAX_ROOMS - 1; i++) addRoom.run("room" + i, "room" + i);
  expect((await save("/rooms", "POST", { name: "Last room" })).status).toBe(201);
  expect((await save("/rooms", "POST", { name: "Excess room" })).status).toBe(403);

  const addPack = db.sqlite.prepare("INSERT INTO word_packs (id, room_id, title, created_at) VALUES (?, 'room', 'P', 0)");
  for (let i = 3; i < FREE_MAX_CUSTOM_PACKS - 1; i++) addPack.run("pack" + i);
  const body = { title: "Last pack", notifyOnCreate: false, words: Array(3).fill({ display: "A", reading: "a" }) };
  expect((await save("/rooms/room/packs", "POST", body)).status).toBe(201);
  expect((await save("/rooms/room/packs", "POST", body)).status).toBe(403);
});

const packPath = "/rooms/room/packs";
async function detail(packId = "z") {
  const res = await (await request("/rooms/room", true)).json() as { packs: WordPackDetail[] };
  return res.packs.find(p => p.id === packId)!;
}

const editWords = ["A", "B", "C"].map(display => ({ display, reading: display.toLowerCase() }));
const start = (packId: string, firstWordId?: string) =>
  playerRequest("sessions", { anonymousToken: "token-for-z", packId, firstWordId });

function removePack(id: string, body?: { editVersion?: string; scoreCount?: number }) {
  return request(packPath + "/" + id, true, {
    method: "DELETE", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

it("requires exactly the pack version and score count seen by the owner, including an explicit legacy empty version", async () => {
  const old = { editVersion: "", scoreCount: 0 };
  expect(await detail()).toMatchObject(old);
  expect((await removePack("z")).status).toBe(409);
  expect((await removePack("z", { scoreCount: 0 })).status).toBe(409);
  for (const id of ["preset", "foreign", "missing"]) expect((await removePack(id, old)).status).toBe(404);
  addScores();
  expect((await removePack("z", old)).status).toBe(409);
  expect(await detail()).toMatchObject({ scoreCount: 5 });
  const confirmed = { ...old, scoreCount: 5 };
  for (const title of ["new", "Z"]) {
    const { editVersion } = await detail();
    expect((await save(packPath + "/z", "PUT", { title, editVersion })).status).toBe(200);
    expect((await removePack("z", confirmed)).status).toBe(409);
  }
  expect(await detail()).toMatchObject({ title: "Z", scoreCount: 5, wordCount: 2 });
  const latest = { editVersion: (await detail()).editVersion, scoreCount: 5 };
  expect((await removePack("z", latest)).status).toBe(200);
  expect((await removePack("z", latest)).status).toBe(404);
  expect((await removePack("draft", old)).status).toBe(200);
  expect((await detail("preset")).wordCount).toBe(1);
  expect(db.sqlite.prepare("SELECT id FROM word_packs WHERE id='foreign'").get()?.id).toBe("foreign");
});

it.each([0, 1])("protects active and recoverable sessions even when the owner has the current editor version (consumed=%i)", async consumed => {
  addScores();
  seedSession("z");
  db.sqlite.exec(`UPDATE play_sessions SET consumed=${consumed}, expires_at=${now - consumed * 3_600_000}`);
  const confirmed = { editVersion: "", scoreCount: 5 };
  expect((await removePack("z", confirmed)).status).toBe(409);
  expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM play_sessions").get()?.n).toBe(1);
  expect((await detail()).scoreCount).toBe(5);
  vi.mocked(Date.now).mockReturnValue(now + 1);
  expect((await removePack("z", confirmed)).status).toBe(200);
});

it("keeps IDs across metadata edits and validates each run against its own pre-edit words", async () => {
  addScores();
  db.sqlite.exec("INSERT INTO words (id,pack_id,display,reading,sort_order) VALUES ('three','z','C','c',2)");
  const edit = async (title: string, words = editWords, isActive = true) =>
    save(packPath + "/z", "PUT", { editVersion: (await detail()).editVersion, title, words, isActive });
  const ids = () => db.sqlite.prepare("SELECT id FROM words WHERE pack_id='z' ORDER BY sort_order").all().map(row => row.id);
  const original = ids();
  const first = await (await start("z", "one")).json() as { sessionId: string };
  expect((await edit("renamed")).status).toBe(200);
  expect(ids()).toEqual(original);
  expect(db.sqlite.prepare("SELECT * FROM play_session_words").all()).toHaveLength(0);
  const changed = editWords.map(w => ({ ...w, reading: "x" }));
  expect((await edit("changed", changed)).status).toBe(200);
  const next = ids()[0] as string;
  expect((await start("z", "one")).status).toBe(409);
  const second = await (await start("z", next)).json() as { sessionId: string };
  expect((await edit("hidden", editWords, false)).status).toBe(200);
  expect((await start("z")).status).toBe(404);
  expect((await request("/r/lab/packs/z/words")).status).toBe(404);
  expect(db.sqlite.prepare("SELECT * FROM play_session_words").all()).toHaveLength(2);
  vi.mocked(Date.now).mockReturnValue(now + 60_000);
  const data = scoreData("z", 1, second.sessionId);
  expect((await playerRequest("scores", data)).status).toBe(400);
  data.wordLogs[0].wordId = next;
  expect((await playerRequest("scores", data)).status).toBe(200);
  expect((await playerRequest("scores", scoreData("z", 2, first.sessionId))).status).toBe(200);
  await pruneRoomSessions(db.d1, now + 150_000 + 3_600_000);
  expect(db.sqlite.prepare("SELECT * FROM play_session_words").all()).toHaveLength(2);
  await pruneRoomSessions(db.d1, now + 150_001 + 3_600_000);
  expect(db.sqlite.prepare("SELECT * FROM play_session_words").all()).toHaveLength(0);
});

it.each(["draft", "foreign"])("does not serve or start an unavailable pack (%s)", async packId => {
  addScores();
  expect((await start(packId)).status).toBe(404);
  expect((await request("/r/lab/packs/" + packId + "/words")).status).toBe(404);
  expect(db.sqlite.prepare("SELECT * FROM play_sessions").all()).toHaveLength(0);
});

it.each(["POST", "PUT"] as const)("rolls back a failed 16th word, including metadata and snapshots (%s)", async method => {
  addScores();
  seedSession("z");
  vi.spyOn(console, "error").mockImplementation(() => {});
  const read = () => ["word_packs", "words", "play_session_words"].map(t => db.sqlite.prepare("SELECT * FROM " + t).all());
  const original = read();
  db.sqlite.exec(`CREATE TRIGGER reject_word BEFORE INSERT ON words WHEN NEW.sort_order = 15
    BEGIN SELECT RAISE(ABORT, 'test'); END`);
  const result = await save(packPath + (method === "PUT" ? "/z" : ""), method, {
    title: "edit", isActive: false, words: Array(16).fill(editWords[0]),
  });
  expect(result.status).toBe(500);
  expect(read()).toEqual(original);
});

it.each(["研究", "ゐ", "ヱ", "ゕ", "ゖ", "😀", "a\tb"])("rejects an untypeable reading %s before writing", async reading => {
  const body = { title: "edit", words: [...editWords, { display: "語", reading }] };
  expect((await save(packPath, "POST", body)).status).toBe(400);
  expect((await save(packPath + "/z", "PUT", body)).status).toBe(400);
  expect(db.sqlite.prepare("SELECT * FROM words WHERE pack_id='z'").all()).toHaveLength(2);
});

it.each([500, 501, 1080, 1081])("bounds short words by feasible keystrokes (%i words)", async count => {
  addScores();
  seedSession("z");
  const data = scoreData("z", count);
  if (count === 1080) data.wordLogs.push({
    wordId: "one", completedAtMs: 60_000, correctKeys: 0, missKeys: 1, completed: false,
  });
  const response = await playerRequest("scores", data);
  expect(response.status).toBe(count > 1080 ? 400 : 200);
  if (count <= 1080) expect(await response.json()).toMatchObject({ result: { completedWords: count } });
});

it("can retry a failed insert and recovers only the exact committed request without replaying a webhook", async () => {
  addScores();
  seedSession("a");
  const send = watchLeaderNotifications();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const body = { ...scoreData("a", 120), submissionId: "a".repeat(32) };
  const submit = () => playerRequest("scores", body);
  db.sqlite.exec("CREATE TRIGGER reject_score BEFORE INSERT ON scores BEGIN SELECT RAISE(ABORT, 'test'); END");
  expect((await submit()).status).toBe(500);
  expect(db.sqlite.prepare("SELECT consumed FROM play_sessions").get()?.consumed).toBe(0);
  db.sqlite.exec("DROP TRIGGER reject_score");
  const results = await Promise.all([submit(), submit()]);
  const ids = await Promise.all(results.map(async response => {
    expect(response.status).toBe(200);
    return (await response.json() as { result: { id: string } }).result.id;
  }));
  expect(ids[0]).toBe(ids[1]);
  expect((await submit()).status).toBe(200);
  expect(send).toHaveBeenCalledOnce();
  expect(db.sqlite.prepare("SELECT * FROM scores WHERE member_id='a' AND score=1200").all()).toHaveLength(1);
  for (const change of [{ submissionId: undefined }, { submissionId: "b".repeat(32) }, { wordLogs: [] }]) {
    expect((await playerRequest("scores", { ...body, ...change })).status).toBe(400);
  }
  seedSession("a", "unsubmitted");
  vi.mocked(Date.now).mockReturnValue(now + 60_001);
  expect(await (await submit()).json()).toMatchObject({ result: { id: ids[0] } });
  expect((await playerRequest("scores", { ...body, sessionId: "unsubmitted" })).status).toBe(400);
  expect(send).toHaveBeenCalledOnce();
  vi.mocked(Date.now).mockReturnValue(now + 60_001 + 3_600_000);
  expect((await submit()).status).toBe(400);
});

it.each([false, true])("does not announce a Sunday leader on Monday (crosses midnight: %s)", async crosses => {
  const at = Date.parse("2026-12-20T23:59:59.999+09:00");
  db.sqlite.exec("INSERT INTO room_members (id,room_id,anonymous_token,nickname,created_at) VALUES ('d','room','token-for-d','D',0)");
  seedSession("d", "run", at);
  const send = watchLeaderNotifications();
  vi.mocked(Date.now).mockReturnValue(at);
  const prepare = db.d1.prepare.bind(db.d1);
  vi.spyOn(db.d1, "prepare").mockImplementation(sql => {
    if (crosses && sql.includes("UPDATE play_sessions SET consumed")) vi.mocked(Date.now).mockReturnValue(at + 1);
    return prepare(sql);
  });
  const response = await playerRequest("scores", scoreData("d", 2));
  expect(await response.json()).toMatchObject({ result: {
    weekKey: "2026-W51", isNewWeeklyLeader: true, notifiedReason: crosses ? null : "週間1位獲得",
  } });
  expect(send).toHaveBeenCalledTimes(crosses ? 0 : 1);
});

it.each([false, true])("derives the week and record time from one clock read (Monday: %s)", async monday => {
  addScores();
  const at = Date.parse("2026-12-21T00:00:00+09:00") - (monday ? 0 : 1);
  seedSession("z", "run", at);
  vi.mocked(Date.now).mockReturnValue(at);
  const prepare = db.d1.prepare.bind(db.d1);
  vi.spyOn(db.d1, "prepare").mockImplementation(sql => {
    if (sql.includes("UPDATE play_sessions SET consumed")) vi.mocked(Date.now).mockReturnValue(at + 1);
    return prepare(sql);
  });
  const data = { ...scoreData("z", 2), submissionId: "c".repeat(32) };
  const response = await playerRequest("scores", data);
  expect(response.status).toBe(200);
  const weekKey = monday ? "2026-W52" : "2026-W51";
  expect(await response.json()).toMatchObject({ result: { weekKey } });
  vi.mocked(Date.now).mockReturnValue(at + 120_000);
  expect(await (await playerRequest("scores", data)).json()).toMatchObject({
    result: { weekKey, serverWeekKey: "2026-W52", weeklyRank: 1 },
  });
  expect(db.sqlite.prepare("SELECT week_key,created_at FROM scores WHERE score=20").get())
    .toEqual({ week_key: monday ? "2026-W52" : "2026-W51", created_at: at });
});

it.each([
  ["z", 104, true, "every_play"], ["z", 105, true, "personal_best"],
  ["z", 105, false, "every_play"], ["a", 105, true, "new_leader"],
] as const)("selects one notification for %s at %i keys (can send PB: %s)", async (id, keys, canSend, expected) => {
  addScores();
  const send = watchLeaderNotifications().mockResolvedValue({ ok: false, error: "unavailable" });
  vi.spyOn(webhook, "canSendPersonalBestToday").mockResolvedValue(canSend);
  db.sqlite.exec(`UPDATE rooms SET notify_config_json='{"onNewLeader":true,"onEveryPlay":true,"onPersonalBest":true}'`);
  const response = await submitScore(id, keys) as { result: { notifiedReason: string } };
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0].event.type).toBe(expected);
  expect(response.result.notifiedReason).not.toContain("通知しました");
});

it("sends a weekly digest only to opted-in rooms on the configured Friday noon JST trigger", async () => {
  const crons: string[] = parse(readFileSync("wrangler.jsonc", "utf8")).triggers.crons;
  const fridayNoon = "0 3 * * FRI";
  const recovery = "* * * * *";
  const daily = "0 9 * * *";
  expect(crons.sort()).toEqual([recovery, fridayNoon, daily]);
  const send = watchLeaderNotifications();
  db.sqlite.exec(`UPDATE rooms SET notify_config_json='{"onWeeklyDigest":true}' WHERE id='room'`);

  for (const cron of crons) {
    const pending: Promise<unknown>[] = [];
    // Insert new expired rows on each pass so that running the wrong
    // cleanup at either interval is visible independently of trigger order.
    db.sqlite.exec(`
      INSERT OR REPLACE INTO room_live_logins(login_key,user_id,expires_at) VALUES('stale','owner',1);
      INSERT OR REPLACE INTO tournaments(id,owner_id,recovery_key,name,organizer_name,login_required,created_at,expires_at)
        VALUES('expired','owner','discard','大会','運営',0,0,1);
    `);
    const ctx = {
      waitUntil(p: Promise<unknown>) { pending.push(p); },
      exports: { TournamentLedger: { getByName: () => ({ append: vi.fn() }) } },
    } as unknown as ExecutionContext;
    const scheduledTime = Date.parse(cron === fridayNoon ? "2026-12-25T12:00:00+09:00" : "2026-12-25T18:00:00+09:00");
    await worker.scheduled({ cron, scheduledTime } as ScheduledController, env, ctx);
    await Promise.all(pending);
    expect(!!db.sqlite.prepare("SELECT 1 FROM room_live_logins WHERE login_key='stale'").get()).toBe(cron !== daily);
    expect(!!db.sqlite.prepare("SELECT 1 FROM tournaments WHERE id='expired'").get()).toBe(cron !== recovery);
    expect(send).toHaveBeenCalledTimes(cron === fridayNoon ? 1 : 0);
    if (cron === fridayNoon) {
      expect(send.mock.calls[0][0]).toMatchObject({ roomId: "room", event: { type: "weekly_digest" } });
    }
    send.mockClear();
  }
});

it("uses first achievement for tied digest ranks and counts every play across packs", async () => {
  addScores();
  const send = watchLeaderNotifications();
  db.sqlite.prepare("UPDATE scores SET week_key=? WHERE week_key=?").run(getJstWeekKey(), week);
  db.sqlite.exec(`INSERT INTO scores VALUES ('prior','room','c','z',400,1,100,40,0,1,'2020-W01',0)`);
  db.sqlite.prepare("INSERT INTO scores VALUES ('other','room','z','a',900,1,100,90,0,1,?,1)").run(getJstWeekKey());
  for (const order of ["OFF", "ON"]) {
    db.sqlite.exec("PRAGMA reverse_unordered_selects = " + order);
    await sendWeeklyDigestForRoom(env, "room", true);
    expect(send.mock.calls.at(-1)?.[0].event).toMatchObject({
      type: "weekly_digest",
      top3: [
        { rank: 1, nickname: "A", score: 1000, packTitle: "Z" },
        { rank: 2, nickname: "B", score: 1000, packTitle: "Z" },
        { rank: 3, nickname: "C", score: 500, packTitle: "Z" },
      ],
      weeklyTotalKeys: 440, weeklyTotalPlays: 5, mostActive: { nickname: "A", playCount: 3 },
      growthMvp: { nickname: "C", improvement: 100, improvementPct: 25 },
    });
  }
});

it("continues a weekly digest after one room's query fails without logging service details", async () => {
  const send = watchLeaderNotifications();
  db.sqlite.exec(`UPDATE rooms SET notify_config_json='{"onWeeklyDigest":true}'`);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const prepare = db.d1.prepare.bind(db.d1);
  let attempts = 0;
  vi.spyOn(db.d1, "prepare").mockImplementation(sql => {
    if (sql.includes('from "scores"') && ++attempts === 2) throw new Error("private details");
    return prepare(sql);
  });
  await runWeeklyDigestCron(env);
  expect(attempts).toBe(3);
  expect(send).toHaveBeenCalledTimes(2);
  expect(log).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith("weekly_digest_failed", expect.any(String));
});

it("keeps legacy spellings and IDs intact when the owner hides or renames a pack", async () => {
  const words = [{ display: "A", reading: "ゐ" }, { display: "B", reading: "あ い" }, editWords[2]];
  db.sqlite.exec(`UPDATE words SET reading='ゐ' WHERE id='one';
    UPDATE words SET reading='あ い' WHERE id='two';
    INSERT INTO words(id,pack_id,display,reading,sort_order) VALUES ('three','z','C','c',2)`);
  const read = () => db.sqlite.prepare("SELECT * FROM words WHERE pack_id='z' ORDER BY sort_order").all();
  const before = read();
  expect((await save(packPath + "/z", "PUT", { title: "hide", isActive: false, words })).status).toBe(200);
  expect((await save(packPath + "/z", "PUT", { editVersion: (await detail()).editVersion, title: "rename" })).status).toBe(200);
  expect((await request("/r/lab/packs/z/words")).status).toBe(404);
  expect((await save(packPath + "/z", "PUT", { editVersion: (await detail()).editVersion, title: "publish", isActive: true })).status).toBe(400);
  expect(read()).toEqual(before);
});

it("does not announce a hidden pack or disclose its new draft title in a weekly digest", async () => {
  addScores();
  const send = watchLeaderNotifications();
  db.sqlite.exec("UPDATE word_packs SET is_active=0, title='draft title' WHERE id='z'");
  expect(await submitScore("a", 160)).toMatchObject({ result: { score: 1600, notifiedReason: null } });
  expect(send).not.toHaveBeenCalled();
  db.sqlite.prepare("UPDATE scores SET week_key=? WHERE week_key=?").run(getJstWeekKey(), week);
  await sendWeeklyDigestForRoom(env, "room", true);
  expect(JSON.stringify(send.mock.calls[0][0].event)).not.toContain("draft title");
});

it.each([
  { packA: 100, packZ: 900, pctA: 100, pctZ: 11 },
  { packA: 900, packZ: 100, pctA: 11, pctZ: 100 },
])("breaks equal growth by member and pack like the room growth board ($pctA%)", async ({ packA, packZ, pctA, pctZ }) => {
  vi.useFakeTimers({ now, toFake: ["Date"] });
  try {
    addScores();
    const send = watchLeaderNotifications();
    db.sqlite.exec("DELETE FROM scores");
    const score = db.sqlite.prepare("INSERT INTO scores VALUES (?,'room',?,?,?,1,100,?,0,1,?,?)");
    const prior = now - 7 * 86_400_000;
    // Both packs gain 100 points. Pack a must win regardless of which percentage is higher.
    for (const [member, pack, best] of [["a", "z", packZ], ["z", "z", packZ], ["a", "a", packA]] as const) {
      score.run("prior-" + member + pack, member, pack, best, best / 10, getJstWeekKey(new Date(prior)), prior);
      score.run("current-" + member + pack, member, pack, best + 100, (best + 100) / 10, week, now);
    }
    await sendWeeklyDigestForRoom(env, "room", true);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0].event).toMatchObject({
      type: "weekly_digest", growthMvp: { nickname: "B", improvement: 100, improvementPct: pctA },
    });
    const ranking = await (await request("/r/lab/ranking")).json() as RoomRankingResponse;
    expect(ranking.weeklyGrowth).toEqual([
      { memberId: "a", nickname: "B", previousBest: packA, currentBest: packA + 100, improvement: 100, improvementPct: pctA },
      { memberId: "z", nickname: "A", previousBest: packZ, currentBest: packZ + 100, improvement: 100, improvementPct: pctZ },
    ]);
  } finally { vi.useRealTimers(); }
});

it("allows just one simultaneous creation into the last free slot, with no orphan words or extra notice", async () => {
  const addPack = db.sqlite.prepare("INSERT INTO word_packs (id,room_id,title,created_at) VALUES (?,'room','P',0)");
  for (let i = 3; i < FREE_MAX_CUSTOM_PACKS - 1; i++) addPack.run("pack" + i);
  const send = watchLeaderNotifications();
  db.sqlite.exec(`UPDATE rooms SET notify_config_json='{"onNewPack":true}' WHERE id='room'`);
  const create = (title: string) => save(packPath, "POST", { title, words: editWords });
  const results = await Promise.all([create("first"), create("second")]);
  expect(results.map(r => r.status).sort()).toEqual([201, 403]);
  expect(db.sqlite.prepare("SELECT count(*) n FROM word_packs WHERE room_id='room'").get()?.n).toBe(FREE_MAX_CUSTOM_PACKS);
  expect(db.sqlite.prepare("SELECT count(*) n FROM words").get()?.n).toBe(8);
  expect(send).toHaveBeenCalledOnce();
});

it("saves only one complete version from concurrent editors and rejects stale metadata", async () => {
  const { editVersion } = await detail();
  const edit = (title: string) => save(packPath + "/z", "PUT", {
    editVersion, title, words: editWords.map(w => ({ ...w, display: title })),
  });
  const results = await Promise.all([edit("first"), edit("second")]);
  expect(results.map(r => r.status).sort()).toEqual([200, 409]);
  const pack = await detail();
  expect(pack.editVersion).not.toBe(editVersion);
  expect(pack.words.map(w => w.display)).toEqual(Array(3).fill(pack.title));
  expect((await save(packPath + "/z", "PUT", { editVersion, title: "stale" })).status).toBe(409);
  expect((await save(packPath + "/z", "PUT", { title: "old client", words: editWords })).status).toBe(409);
  expect(await detail()).toEqual(pack);
});

it("recovers a competing save even if the pack changes between the session read and word validation", async () => {
  addScores();
  seedSession("a");
  const send = watchLeaderNotifications();
  const data = { ...scoreData("a", 120), submissionId: "e".repeat(32) };
  const original = roomPacks.sessionWords;
  let firstId: string | undefined;
  vi.spyOn(roomPacks, "sessionWords").mockImplementationOnce(async (...args) => {
    const first = await playerRequest("scores", data);
    expect(first.status).toBe(200);
    firstId = (await first.json() as { result: { id: string } }).result.id;
    expect((await save(packPath + "/z", "PUT", { title: "changed", words: editWords })).status).toBe(200);
    expect(db.sqlite.prepare("SELECT * FROM play_session_words").get()).toBeUndefined();
    return original(...args);
  });
  const delayed = await playerRequest("scores", data);
  expect(delayed.status).toBe(200);
  expect(await delayed.json()).toMatchObject({ result: { id: firstId, score: 1200 } });
  expect(send).toHaveBeenCalledOnce();
  expect((await playerRequest("scores", { ...data, wordLogs: [] })).status).toBe(400);
});
