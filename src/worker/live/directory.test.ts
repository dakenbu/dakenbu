import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TEMP_LIFETIME, TEMP_PACKS } from "../../shared/room-live";
import { ROOM_ALPHABET, roomCode, roomPhrase, validLiveName, validPhrase, validRoomCode, type Creation } from "../../shared/temporary-entry";
import type { AppBindings } from "../lib/env";
import { temporaryRoutes } from "../routes/temporary";
import { TemporaryDirectory } from "./directory";
import { TemporaryQuota } from "./quota";
import { sqliteFixture } from "./storage.test-helper";
import { TemporaryLive } from "./temporary";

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

function setup() {
  const tasks: Promise<unknown>[] = [];
  const waitUntil = (task: Promise<unknown>) => tasks.push(task);
  const storage = () => {
    const { database, sql } = sqliteFixture();
    dispose.push(() => database.close());
    return { storage: { sql, setAlarm: vi.fn(async () => {}) }, waitUntil } as unknown as DurableObjectState;
  };
  const env = { APP_URL: "http://localhost" } as AppBindings;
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
        return dispatch(rooms.get(key)!);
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
  return { post, create, rooms, directory, numbers, leases, tasks };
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
