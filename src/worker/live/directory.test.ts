import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TEMP_LIFETIME, TEMP_PACKS } from "../../shared/room-live";
import { ROOM_ALPHABET, roomCode, roomPhrase, validLiveName, validPhrase, validRoomCode, WRONG_ENTRY, type Creation } from "../../shared/temporary-entry";
import type { AppBindings } from "../lib/env";
import { temporaryRoutes } from "../routes/temporary";
import { TemporaryDirectory } from "./directory";
import { TemporaryQuota } from "./quota";
import { sqliteFixture } from "./storage.test-helper";
import { TemporaryLive } from "./temporary";
import { TemporaryPractice } from "./temporary-practice";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class { constructor(public ctx: unknown) {} },
}));

const base = Date.UTC(2026, 11, 23);
const id = (n: number) => n.toString(16).padStart(32, "0");
const input = { packId: TEMP_PACKS[0].id, method: "number", passcode: "　か\u3099っこう　", key: id(1) };
const request = (body: object) => new Request("https://internal/", { method: "POST", body: JSON.stringify(body) });
const dispose: (() => void)[] = [];

beforeEach(() => vi.useFakeTimers({ now: base }));
afterEach(() => {
  while (dispose.length) dispose.pop()!();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup(flag?: string) {
  const tasks: Promise<unknown>[] = [];
  const waitUntil = (task: Promise<unknown>) => tasks.push(task);
  const storage = () => {
    const { database, sql } = sqliteFixture();
    dispose.push(() => database.close());
    return { storage: { sql, setAlarm: vi.fn(async () => {}) }, waitUntil } as unknown as DurableObjectState;
  };
  const env = { APP_URL: "http://localhost", LIVE_PHRASE_REVEAL: flag } as AppBindings;
  const quotaStore = storage(), directoryStore = storage();
  const quota = new TemporaryQuota(quotaStore, env);
  const directory = new TemporaryDirectory(directoryStore, env);
  const rooms = new Map<string, TemporaryLive>();
  const dispatch = (obj: TemporaryQuota | TemporaryLive | TemporaryDirectory) => ({
    fetch: (url: string, init: RequestInit) => obj.fetch(new Request(url, init)),
  });
  const ctx = {
    waitUntil, blockConcurrencyWhile: (fn: () => Promise<unknown>) => fn(),
    exports: {
      TemporaryQuota: { getByName: () => dispatch(quota) },
      TemporaryDirectory: { getByName: () => dispatch(directory) },
      TemporaryLive: { getByName: (key: string) => {
        if (!rooms.has(key)) rooms.set(key, new TemporaryLive(ctx as unknown as DurableObjectState, env));
        const room = rooms.get(key)!;
        return { ...dispatch(room), withdraw: room.withdraw.bind(room) };
      } },
    },
  };
  const post = async (path: string, body: object) => {
    const result = await temporaryRoutes.fetch(new Request("http://localhost/" + path, {
      method: "POST", body: JSON.stringify(body), headers: { "CF-Connecting-IP": "192.0.2.10" },
    }), env, ctx as unknown as ExecutionContext);
    await Promise.all(tasks);
    return result;
  };
  const create = async (key = input.key) => {
    const response = await post("create", { ...input, key });
    expect(response.status).toBe(201);
    return response.json<Creation>();
  };
  const numbers = () => directoryStore.storage.sql.exec("SELECT * FROM numbers").toArray();
  const leases = () => quotaStore.storage.sql.exec("SELECT * FROM leases").toArray();
  return { post, create, rooms, directory, numbers, leases, tasks, env };
}

it("normalizes only the specified characters and counts Unicode code points", () => {
  expect(roomCode(" Ｋ７Ｍ ")).toBe("k7m");
  for (const code of ["O0l", "ｉＯ１", "ABC4", "㍿", "⑦ab", "K7m"]) expect(validRoomCode(roomCode(code))).toBe(false);
  expect(roomPhrase(input.passcode)).toBe("がっこう");
  expect(roomPhrase(" Ａa B ")).toBe("Ａa B");
  expect(validPhrase("あい")).toBe(false);
  expect(validPhrase("🦀".repeat(32))).toBe(true);
  expect(validPhrase("あ".repeat(33))).toBe(false);
  expect(validPhrase("あ\nい")).toBe(false);
  expect(validLiveName("🦀".repeat(24))).toBe(true);
  expect(validLiveName("🦀".repeat(25))).toBe(false);
  expect(validLiveName("田\n中")).toBe(false);
});

it("requires explicit link-only creation and never falls back to it on a bad passphrase", async () => {
  const { post, numbers, leases } = setup();
  for (const payload of [{ ...input, method: undefined }, { ...input, key: "" }, { ...input, method: "link" },
    ...["", "　 ", "AB", undefined, "a".repeat(33)].map(passcode => ({ ...input, passcode }))]) {
    expect((await post("create", payload)).status).toBe(400);
  }
  expect(leases()).toEqual([]);
  const link = await post("create", { ...input, method: "link", passcode: undefined });
  expect(link.status).toBe(201);
  const created = await link.json<Creation>();
  expect(created.code).toBeUndefined();
  expect(numbers()).toEqual([]);
  expect((await post(created.id + "/ticket", { guest: id(7), tab: id(9) })).ok).toBe(true);
});

it("rejects malformed or unsupported exchange settings before allocating a room or number", async () => {
  const { post, numbers, leases, rooms } = setup();
  const valid = { mode: "total", teamSize: 2, signupMinutes: 5 };
  for (const exchange of [null, {}, "wins", { ...valid, draw: [] }, { ...valid, mode: "cup" },
    { ...valid, mode: "relay", teamSize: 1 }, { ...valid, mode: "relay", lineup: [] },
    { ...valid, teamCount: 3 }, { ...valid, mode: "wins", teamCount: 3 },
    { ...valid, mode: "series", teamCount: 3 }, { ...valid, mode: "series", rest: 0 },
    { ...valid, mode: "series", awards: [] }, { ...valid, mode: "series", rounds: 2 },
    { ...valid, mode: "relay", teamCount: 7, teamSize: 3 },
    ...[1, 3.5, 11, "4", null].map(teamCount => ({ ...valid, mode: "relay", teamCount })),
    ...[1, 2.5, 11, "3"].map(teamSize => ({ ...valid, teamSize })),
    ...[0, 61, 1.5, "60"].map(signupMinutes => ({ ...valid, signupMinutes }))]) {
    expect((await post("create", { ...input, exchange })).status).toBe(400);
  }
  expect(numbers().length + leases().length + rooms.size).toBe(0);
});

it("rejects invalid cups, prearranged draws and overlapping competitions before allocating any room", async () => {
  const { post, numbers, leases, rooms } = setup();
  const valid = { size: 8, signupMinutes: 5, replySeconds: 60 };
  for (const cup of [null, {}, "cup", { ...valid, slots: [] }, { ...valid, replySeconds: undefined },
    ...[2, 4.5, 12, 20, "8"].map(size => ({ ...valid, size })),
    ...[0, 61, 1.5, "60"].map(signupMinutes => ({ ...valid, signupMinutes })),
    ...[29, 301, 30.5, "30"].map(replySeconds => ({ ...valid, replySeconds }))]) {
    expect((await post("create", { ...input, cup })).status).toBe(400);
  }
  for (const mode of ["total", "wins", "relay", "series"]) {
    const exchange = { mode, teamSize: 2, signupMinutes: 15 };
    expect((await post("create", { ...input, exchange, cup: valid })).status).toBe(400);
  }
  expect(numbers().length + leases().length + rooms.size).toBe(0);
});

it.each([["link", 4, 30], ["number", 8, 60], ["number-v2", 16, 300]] as const)(
  "keeps %s cup settings fixed through recovery and requires a round and revision to decline",
  async (method, size, replySeconds) => {
    const { post, numbers, leases } = setup("1");
    const cup = { size, signupMinutes: 5, replySeconds };
    const created = await post("create", { ...input, cup, method, passcode: method === "link" ? undefined : input.passcode });
    expect(created.status).toBe(201);
    const room = await created.json<Creation>();
    expect(await (await post("recover", { key: input.key })).json()).toMatchObject({ id: room.id, guest: room.guest });
    expect(JSON.stringify([numbers(), leases()])).not.toMatch(/replySeconds|signupMinutes/);
    const guest = { guest: room.guest, tab: id(99) };
    const status = await post(room.id + "/status", { ...guest, cup: { size: 16, replySeconds: 90 } });
    const { view } = await status.json<{ view: { round: { id: string } } }>();
    expect(view.round).toMatchObject({ expiresAt: base + 300_000, cup: { ...cup, revision: 1 } });
    expect(view.round).not.toHaveProperty("exchange");
    expect(view.round).not.toHaveProperty("roster");
    const withdrawals = vi.spyOn(TemporaryLive.prototype, "withdraw");
    const decline = (body: object) => post(room.id + "/decline", { ...guest, ...body });
    for (const revision of [0, undefined, 1.5, "1"]) expect((await decline({ id: view.round.id, revision })).status).toBe(400);
    expect((await decline({ revision: 1 })).status).toBe(400);
    for (const seatVersion of [0, -1, null, "3", 1.1]) {
      expect((await decline({ id: view.round.id, revision: 1, seatVersion })).status).toBe(400);
    }
    expect((await decline({ id: view.round.id, revision: 1 })).status).toBe(403);
    expect(withdrawals).toHaveBeenCalledExactlyOnceWith({ ...guest, op: "decline", id: view.round.id, revision: 1 });
  });

it.each([["link", 10, 2], ["number", 3, 6], ["number-v2", 4, 5]] as const)(
  "accepts %s multi-team relays and fixes the field at creation", async (method, teamCount, teamSize) => {
    const { post, numbers, leases } = setup("1");
    const exchange = { mode: "relay", teamCount, teamSize, signupMinutes: 60 };
    const created = await post("create", { ...input, exchange, method, passcode: method === "link" ? undefined : input.passcode });
    expect(created.status).toBe(201);
    const { id: room, guest } = await created.json<Creation>();
    expect(JSON.stringify([numbers(), leases()])).not.toMatch(/relay|teamCount|teamSize/);
    const response = await post(room + "/status", { guest, tab: id(99), teamCount: 2 });
    const { view } = await response.json<{ view: { round: { exchange: { counts: object; occupied: object } } } }>();
    expect(view.round.exchange).toMatchObject(exchange);
    const teams = ["white", "blue", "red", "green", "orange", "purple", "aqua", "pink", "gold", "black"].slice(0, teamCount);
    expect(Object.keys(view.round.exchange.counts)).toEqual(teams);
    expect(Object.keys(view.round.exchange.occupied)).toEqual(teams);
    expect(view.round).not.toHaveProperty("roster");
  });

it("sets the relay anchor cutoff and forwards only well-formed missed-start reports during signup", async () => {
  const { post, numbers, leases } = setup();
  const withdrawals = vi.spyOn(TemporaryLive.prototype, "withdraw");
  const exchange = { mode: "relay", teamSize: 3, signupMinutes: 60 };
  const response = await post("create", { ...input, exchange });
  expect(response.status).toBe(201);
  const room = await response.json<Creation>();
  expect(JSON.stringify([numbers(), leases()])).not.toMatch(/relay|teamSize|signupMinutes/);
  const proof = { guest: room.guest, tab: id(99) };
  const status = await post(room.id + "/status", proof);
  const { view } = await status.json<{ view: { round: { id: string } } }>();
  expect(view.round).toMatchObject({ expiresAt: base + 3_464_000, exchange: { ...exchange, occupied: { blue: [], white: [] } } });
  expect(view.round).not.toHaveProperty("roster");
  expect((await post(room.id + "/history", proof)).ok).toBe(true);
  const leave = (missed: unknown) => post(room.id + "/leave", { ...proof, id: view.round.id, missed, seatVersion: 1 });
  for (const missed of [false, "true", 1]) expect((await leave(missed)).status).toBe(400);
  expect(withdrawals).not.toHaveBeenCalled();
  const early = await leave(true);
  expect(early.status).toBe(409);
  expect(await early.json()).toEqual({ error: "リレーの打鍵は始まっていません。" });
  expect(withdrawals).toHaveBeenCalledExactlyOnceWith({ ...proof, op: "leave", id: view.round.id, missed: true, seatVersion: 1 });
});

it.each(["link", "number", "number-v2"].flatMap(method => ["wins", "series"].map(mode => [method, mode])))(
  "carries only the fixed settings through %s creation and recovery in %s", async (method, mode) => {
  const { post, numbers, leases } = setup("1");
  const exchange = { mode, teamSize: 10, signupMinutes: mode === "series" ? 60 : 15 };
  const response = await post("create", { ...input, method, passcode: method === "link" ? undefined : input.passcode, exchange });
  expect(response.status).toBe(201);
  const room = await response.json<Creation>();
  expect(await (await post("recover", { key: input.key })).json()).toMatchObject({ id: room.id, guest: room.guest });
  expect(JSON.stringify([numbers(), leases()])).not.toMatch(/exchange|teamSize|signupMinutes/);
  const proof = { guest: room.guest, tab: id(99) };
  const status = await post(room.id + "/status", { ...proof, exchange: { mode: "total" } });
  expect(await status.json()).toMatchObject({ view: { owner: false, round: {
    expiresAt: base + (mode === "series" ? 2_862_000 : 900_000), exchange: { ...exchange, counts: { blue: 0, white: 0 } },
  } } });
  for (const op of ["confirm", "practice"]) {
    for (const revision of [undefined, -1, 1.5, "4"]) {
      expect((await post(room.id + "/" + op, { ...proof, id: crypto.randomUUID(), revision })).status).toBe(400);
    }
    expect((await post(room.id + "/" + op, { ...proof, id: crypto.randomUUID(), revision: 1 })).status).toBe(403);
  }
});

it.each([undefined, "", "0", "true", "unknown"])("rejects number-v2 before reservation when the server switch is %s", async flag => {
  const { post, numbers, leases, rooms } = setup(flag);
  const result = await post("create", { ...input, method: "number-v2" });
  expect(result.status).toBe(400);
  expect(numbers().length + leases().length + rooms.size).toBe(0);
});

it.each(["number", "number-v2"])("keeps %s creation, recovery, entry and HTTP state free of the display value", async method => {
  const { post, numbers, leases, env } = setup("1");
  const original = TemporaryLive.prototype.fetch;
  let disclosures = 0;
  const phrase = roomPhrase(input.passcode);
  vi.spyOn(TemporaryLive.prototype, "fetch").mockImplementation(async function (this: TemporaryLive, req) {
    const command = await req.clone().json<{ op: string; displayPhrase?: string }>();
    if (JSON.stringify(command).includes(phrase)) {
      expect(command.op).toBe("create");
      expect(command.displayPhrase === phrase).toBe(true);
      disclosures++;
    }
    return original.call(this, req);
  });
  const result = await post("create", { ...input, method });
  expect(result.status).toBe(201);
  const room = await result.json<Creation>();
  const clear = (data: unknown) => expect(JSON.stringify(data).normalize("NFC").includes(phrase)).toBe(false);
  clear([room, numbers(), leases()]);
  env.LIVE_PHRASE_REVEAL = "";
  const recover = await post("recover", { key: input.key });
  expect(recover.status).toBe(200);
  clear(await recover.json());
  for (const route of [{ code: room.code }, { id: room.id }]) {
    const entry = await post("enter", { ...route, guest: id(17), passcode: phrase });
    expect(entry.status).toBe(200);
    clear(await entry.json());
  }
  const credentials = { guest: room.guest, host: room.host, tab: id(18) };
  for (const op of ["ticket", "status", "history"]) clear(await (await post(room.id + "/" + op, credentials)).json());
  expect((await post(room.id + "/revealPhrase", credentials)).ok).toBe(false);
  expect(disclosures).toBe(method === "number-v2" ? 1 : 0);
  clear([numbers(), leases()]);
});

it("requires a room-bound admission on every protected operation including invitation tickets", async () => {
  const { post, create, numbers, leases } = setup();
  const a = await create(), b = await create(id(2));
  expect(validRoomCode(a.code!)).toBe(true);
  expect(a.code).not.toBe(b.code);
  expect(JSON.stringify([a, numbers(), leases()])).not.toMatch(/がっこう|か\u3099っこう|verifier|passcode/);
  expect(JSON.stringify(leases())).not.toContain(a.id);
  expect(JSON.stringify(numbers())).not.toContain(a.host);
  const round = crypto.randomUUID();
  const stranger = { guest: id(8), tab: id(9), host: a.host, id: round, seatVersion: 2, wordLogs: [], packId: input.packId, revision: 1 };
  for (const op of ["ticket", "status", "history", "scores", "leave", "start", "remove", "pack", "close", "confirm", "practice", "decline"]) {
    const response = await post(a.id + "/" + op, stranger);
    expect(response.status, op).toBe(401);
    expect(await response.json()).toEqual({ code: "passcode", error: "合言葉を入力してください。" });
  }
  for (const op of ["admit", "recover"]) expect((await post(a.id + "/" + op, stranger)).status).toBe(400);
  const guest = id(3);
  for (const code of [a.code, ["abc", "def", "jkm"].find(c => c !== a.code && c !== b.code)]) {
    const failed = await post("enter", { code, guest, passcode: "ちがう" });
    expect(failed.status).toBe(401);
    expect(await failed.json()).toEqual({ error: WRONG_ENTRY });
  }
  const admitted = await post("enter", { code: a.code!.toUpperCase(), guest, passcode: "がっこう" });
  expect(admitted.ok).toBe(true);
  const access = await admitted.json<{ guest: string; id: string }>();
  expect(access).toMatchObject({ availability: "open" });
  expect(access.id).toBe(a.id);
  expect(access.guest).not.toBe(guest);
  const credentials = { guest: access.guest, tab: id(9) };
  expect((await post(b.id + "/status", credentials)).status).toBe(401);
  const status = await post(a.id + "/status", credentials);
  expect(await status.json()).toMatchObject({ view: { owner: false, round: { count: 0, seat: null }, temporary: { code: a.code } } });
  const joined = await post("enter", { id: a.id, guest, passcode: "がっこう" });
  expect(joined.status).toBe(200);
  expect(await joined.json()).not.toHaveProperty("host");
  expect((await post(a.id + "/ticket", { ...credentials, host: a.host })).status).toBe(200);
  expect(await (await post(a.id + "/ticket", { ...credentials, host: a.host })).json()).not.toHaveProperty("nextHost");
});

it("checks the phrase at the last round, but issues no new credential after recruitment closes", async () => {
  const { create, post } = setup();
  const room = await create();
  const first = await post("enter", { code: room.code, guest: id(2), passcode: input.passcode });
  const { guest } = await first.json<{ guest: string }>();
  // The timing of the real last-round transition is exercised separately.
  vi.spyOn(TemporaryPractice.prototype, "closedForEntry", "get").mockReturnValue(true);
  const denied = await post("enter", { code: room.code, guest: id(3), passcode: "ちがう" });
  expect(denied.status).toBe(401);
  expect(await denied.json()).toEqual({ error: WRONG_ENTRY });
  const last = await post("enter", { code: room.code, guest: id(3), passcode: input.passcode });
  expect(await last.json()).toEqual({ id: room.id, availability: "closed" });
  const ticket = (key: string) => post(room.id + "/ticket", { guest: key, tab: id(4) });
  expect((await ticket(id(3))).status).toBe(401);
  expect((await ticket(guest)).status).toBe(200);
});

it("allows an entire classroom on one network, and backs off failed checks independently", async () => {
  const { create, post } = setup();
  const { code } = await create();
  const enter = (guest: string, passcode: string) => post("enter", { code, guest, passcode });
  const replies = await Promise.all(Array.from({ length: 20 }, (_, i) => enter(id(i), "がっこう")));
  expect(replies.every(r => r.ok)).toBe(true);
  expect(new Set(await Promise.all(replies.map(async r => (await r.json<Creation>()).guest))).size).toBe(20);
  for (let i = 0; i < 5; i++) expect((await enter(id(8), "ちがう")).status).toBe(401);
  const limited = await enter(id(8), "がっこう");
  expect(limited.status).toBe(429);
  expect(limited.headers.get("Retry-After")).toBe("1");
  expect(await limited.json()).toEqual({ error: "1秒後にもう一度お試しください。" });
  expect((await enter(id(9), "がっこう")).status).toBe(200);
  vi.setSystemTime(base + 1000);
  expect((await enter(id(8), "がっこう")).status).toBe(200);
});

it("keeps a classroom retry local to its room and minute while corrections are in flight", async () => {
  const { directory } = setup();
  const lookup = (device: number, bucket = "classroom") =>
    directory.fetch(request({ op: "lookup", bucket, device: id(device) }));
  const accepted = (device: number, window: number) =>
    directory.fetch(request({ op: "accepted", bucket: "classroom", device: id(device), window }));

  // Twenty people heard the same wrong phrase. Twelve corrections are
  // still being checked. Their eventual successes free up room immediately.
  for (let i = 0; i < 20; i++) expect((await lookup(i)).ok).toBe(true);
  for (let i = 0; i < 12; i++) expect((await lookup(i)).ok).toBe(true);
  const delayed = await lookup(12);
  expect(delayed.status).toBe(429);
  expect(delayed.headers.get("Retry-After")).toBe("1");
  expect((await lookup(12, "another-room")).ok).toBe(true);
  await accepted(0, base);
  expect((await lookup(12)).ok).toBe(true);

  vi.setSystemTime(base + 60000);
  for (let i = 0; i < 32; i++) expect((await lookup(i)).ok).toBe(true);
  await accepted(1, base);
  expect((await lookup(32)).status).toBe(429);
  vi.setSystemTime(base + 61000);
  expect((await lookup(32)).ok).toBe(true);
  expect((await lookup(33)).headers.get("Retry-After")).toBe("2");
  vi.setSystemTime(base + 120000);
  expect((await lookup(33)).ok).toBe(true);
});

it("reserves a code exactly once, quarantines it after close and ignores stale releases", async () => {
  const { directory, numbers } = setup();
  const draw = vi.spyOn(crypto, "getRandomValues").mockImplementation(bytes => {
    if (bytes instanceof Uint8Array) bytes.set([..."k7m"].map(c => ROOM_ALPHABET.indexOf(c)));
    return bytes;
  }).mockImplementationOnce(bytes => {
    if (bytes instanceof Uint8Array) bytes.set([0, 248, 247]);
    return bytes;
  });
  const assign = (assignment: string) => directory.fetch(request({ op: "assign", id: "invite", assignment, expiresAt: Date.now() + TEMP_LIFETIME }));
  const release = () => directory.fetch(request({ op: "release", assignment: "first" }));
  expect((await assign("first")).ok).toBe(true);
  expect(draw).toHaveBeenCalledTimes(2);
  expect(numbers()[0].code).toBe("k7m");
  expect((await assign("other")).ok).toBe(false);
  await release();
  expect(numbers()).toEqual([{ room: null, assignment: null, code: "k7m", deadline: base + 3600000 }]);
  vi.setSystemTime(base + 3599999);
  expect((await assign("second")).ok).toBe(false);
  vi.setSystemTime(base + 3600000);
  expect((await assign("second")).ok).toBe(true);
  await release();
  expect(numbers()[0].assignment).toBe("second");
  vi.setSystemTime(base + 3600000 + TEMP_LIFETIME);
  directory.alarm();
  expect(numbers()[0].room).toBeNull();
  vi.setSystemTime(base + 7200000 + TEMP_LIFETIME);
  directory.alarm();
  expect(numbers()).toEqual([]);
});

it("recovers the original receipt without recreating a room and fences a delayed create", async () => {
  const { create, leases, post, numbers, tasks } = setup();
  const created = await create();
  const again = await post("recover", { key: input.key });
  expect(await again.json()).toEqual(created);
  expect((await post("create", input)).status).toBe(409);
  expect(await (await post("recover", { key: id(9) })).json()).toEqual({ absent: true });
  expect((await post("create", { ...input, key: id(9) })).status).toBe(409);
  expect(numbers()).toHaveLength(1);
  expect(leases().filter(r => r.active === 1)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(120000);
  await Promise.all(tasks);
  expect(numbers()[0].room).toBeNull();
  expect(await (await post("recover", { key: input.key })).json()).toEqual({ ended: true });
  expect((await post("enter", { code: created.code, guest: id(4), passcode: input.passcode })).status).toBe(401);
});

it("reports a lost room separately from a creation request that never arrived", async () => {
  const { create, rooms, leases, post } = setup();
  await create();
  vi.clearAllTimers();
  rooms.clear(); // the original instance can no longer release its slot
  expect(leases()[0].active).toBe(1);
  expect(await (await post("recover", { key: input.key })).json()).toEqual({ ended: true });
  vi.setSystemTime(base + 300000);
  expect(await (await post("recover", { key: input.key })).json()).toEqual({ ended: true });
  expect(leases()[0].active).toBe(0);
  expect(await (await post("recover", { key: id(2) })).json()).toEqual({ absent: true });
  expect((await post("create", input)).status).toBe(409);
});
