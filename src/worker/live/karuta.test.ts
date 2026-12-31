import { afterEach, expect, it, vi } from "vitest";
import pilot from "../../../data/classics/pilot.json";
import { JapaneseTypingEngine } from "../../shared/typing-engine";
import { handle, play, type Match } from "./karuta-state";

const create = { op: "create", key: "a", issued: 0 } as const;
const join = { op: "join", key: "b" } as const;
const sync = { op: "sync", key: "a" } as const;
const start = 3030;
function pair() {
  const waiting = play(undefined, create, 10)!.match;
  return play(waiting, join, 30)!.match;
}
function answer(m: Match, round: number, key = "a") {
  const reading = m.deck[round - 1].segments.slice(3).map(s => s.reading).join("");
  return { op: "answer" as const, round, key, answer: new JapaneseTypingEngine(reading).getDisplayState().remainingRomaji };
}

it("binds seats once and applies exclusive deadlines", () => {
  expect(play(undefined, create, 120000)).toBeUndefined();
  expect(play(undefined, join, 1)).toBeUndefined();
  const { match, view } = play(undefined, create, 119999)!;
  expect(view).toEqual({ seat: 1, scores: [0, 0], phase: "waiting", seconds: 600, results: [] });
  expect(play(match, create, 120000)!.view.seat).toBe(1);
  expect(play(match, join, 719999)).toBeUndefined();
  expect(play(match, { ...join, key: "a" }, 719998)).toBeUndefined();
  play(match, join, 719998);
  expect(play(match, join, 720000)!.view.seat).toBe(2);
  expect(match.start).toBe(722998);
  for (const op of ["join", "sync", "create", "answer"] as const) {
    expect(play(match, { ...answer(match, 1), op, issued: 0, key: "c" }, match.start)).toBeUndefined();
  }
});

it("only shows opened characters and accepts exactly the complete reading", () => {
  const m = pair();
  const cmd = answer(m, 1);
  const upper = m.deck[0].segments.slice(0, 3).map(s => s.reading).join("");
  const lower = m.deck[0].segments.slice(3).map(s => s.reading).join("");
  expect(play(m, cmd, start - 1)!.view).toEqual({ seat: 1, scores: [0, 0], phase: "ready", seconds: 1, results: [] });
  for (const ms of [0, 999, 1000, 59999]) {
    for (const value of ["", lower, cmd.answer.slice(0, -1), cmd.answer + "x", "!" + cmd.answer]) {
      expect(play(m, { ...cmd, answer: value }, start + ms)!.view).toEqual({
        seat: 1, scores: [0, 0], results: [], wrong: true, phase: "playing",
        seconds: Math.ceil((60000 - ms) / 1000), prompt: upper.slice(0, 1 + Math.floor(ms / 1000)),
      });
    }
  }
  const end = start + 59999;
  expect(play(m, cmd, end)!.view.scores).toEqual([1, 0]);
  expect(play(m, { ...cmd, key: "b" }, end)!.view.scores).toEqual([1, 0]);
  expect(play(m, cmd, end + 4999)!.view.phase).toBe("interval");
  expect(play(m, cmd, end + 5000)!.view.phase).toBe("playing");
  expect(play(m, answer(m, 2, "b"), end + 65000)!.view.results[1].winner).toBeNull();
  const last = end + 70000;
  expect(play(m, answer(m, 3, "b"), last)!.view.scores).toEqual([1, 1]);
  expect(play(m, join, last + 3599999)!.view.phase).toBe("finished");
  expect(play(m, create, last + 3600000)).toBeUndefined();
});

it("pins all three cards and catches up while both seats are offline", () => {
  const m = pair();
  expect(m.deck.map(c => c.number).sort()).toEqual([1, 2, 3]);
  const third = m.deck.findIndex(c => c.number === 3);
  const cmd = answer(m, third + 1);
  const time = start + third * 65000;
  expect(play(m, { ...cmd, answer: cmd.answer.slice(0, -1) }, time)!.view.wrong).toBe(true);
  expect(play(m, cmd, time)!.view.scores).toEqual([1, 0]);
  const offline = pair();
  const original = answer(offline, 1);
  const source = pilot.find(c => c.number === offline.deck[0].number)!;
  const old = source.segments[3].reading;
  try {
    source.segments[3].reading = "あ";
    expect(play(offline, original, start)!.view.scores).toEqual([1, 0]);
  } finally {
    source.segments[3].reading = old;
  }
  const all = pair();
  const end = start + 190000;
  expect(play(all, sync, end)!.view.results.map(r => r.winner)).toEqual([null, null, null]);
  expect(all.expires).toBe(end + 3600000);
});

afterEach(() => { vi.useRealTimers(); });
function fixture() {
  let data: Match | undefined;
  let alarm: number | undefined;
  return {
    get alarm() { return alarm; },
    get: vi.fn(async () => structuredClone(data)),
    put: vi.fn(async (_: string, match: Match) => { data = structuredClone(match); }),
    delete: vi.fn(async () => { data = undefined; return true; }),
    setAlarm: vi.fn(async (time: number) => { alarm = time; }),
    deleteAlarm: vi.fn(async () => { alarm = undefined; }),
  };
}

it("keeps the waiting alarm after a failed join put", async () => {
  vi.useFakeTimers().setSystemTime(0);
  const store = fixture();
  const db = store as unknown as DurableObjectStorage;
  await handle(db, create);
  vi.setSystemTime(30);
  store.put.mockRejectedValueOnce(new Error("unavailable"));
  await expect(handle(db, join)).rejects.toThrow("unavailable");
  expect(store.alarm).toBe(600000);
  vi.setSystemTime(600000);
  await handle(db);
  expect(await store.get()).toBeUndefined();
  expect(store.alarm).toBeUndefined();
});

it("clears the orphan alarm after a failed create put", async () => {
  vi.useFakeTimers().setSystemTime(0);
  const store = fixture();
  const db = store as unknown as DurableObjectStorage;
  store.put.mockRejectedValueOnce(new Error("unavailable"));
  await expect(handle(db, create)).rejects.toThrow("unavailable");
  expect(await store.get()).toBeUndefined();
  expect(store.alarm).toBe(600000);
  vi.setSystemTime(600000);
  await handle(db);
  expect(store.alarm).toBeUndefined();
  expect(store.delete).not.toHaveBeenCalled();
});

it("retries a failed alarm extension after joining", async () => {
  vi.useFakeTimers().setSystemTime(0);
  const store = fixture();
  const db = store as unknown as DurableObjectStorage;
  await handle(db, create);
  vi.setSystemTime(30);
  await handle(db, join);
  const saved = await store.get();
  expect(store.alarm).toBe(600000);
  vi.setSystemTime(600000);
  store.setAlarm.mockRejectedValueOnce(new Error("unavailable"));
  await expect(handle(db)).rejects.toThrow("unavailable");
  expect(await store.get()).toEqual(saved);
  vi.advanceTimersByTime(2000);
  await handle(db);
  expect(store.alarm).toBe(start + 190000 + 3600000);
  expect(await store.get()).toEqual(saved);
});

it("restores the saved deadline after a failed early answer put", async () => {
  vi.useFakeTimers().setSystemTime(0);
  const store = fixture();
  const db = store as unknown as DurableObjectStorage;
  await handle(db, create);
  vi.setSystemTime(30);
  await handle(db, join);
  const saved = (await store.get())!;
  vi.setSystemTime(start + 1000);
  store.put.mockRejectedValueOnce(new Error("unavailable"));
  await expect(handle(db, answer(saved, 1))).rejects.toThrow("unavailable");
  expect(await store.get()).toEqual(saved);
  const early = start + 131000 + 3600000;
  expect(store.alarm).toBe(early);
  vi.setSystemTime(early);
  await handle(db);
  expect(await store.get()).toEqual(saved);
  expect(store.alarm).toBe(saved.expires);
});

it.each(["setAlarm", "delete", "deleteAlarm"] as const)("recovers after %s failure", async failure => {
  vi.useFakeTimers().setSystemTime(0);
  const store = fixture();
  const db = store as unknown as DurableObjectStorage;
  await handle(db, create);
  await handle(db, create);
  expect(store.put).toHaveBeenCalledTimes(1);
  expect(store.setAlarm).toHaveBeenCalledWith(600000);
  vi.setSystemTime(600000);
  store[failure].mockRejectedValueOnce(new Error("unavailable"));
  await expect(handle(db, sync)).rejects.toThrow("unavailable");
  if (failure === "delete") expect(store.setAlarm).toHaveBeenLastCalledWith(660000);
  await handle(db);
  expect(await store.get()).toBeUndefined();
  expect(await handle(db, create)).toBeUndefined();
  expect(await handle(db, sync)).toBeUndefined();
});

it.each([0, 1, 2, 3])("expires offline after %i early answers and any remaining timeouts", async count => {
  vi.useFakeTimers().setSystemTime(0);
  const store = fixture();
  const db = store as unknown as DurableObjectStorage;
  await handle(db, create);
  vi.setSystemTime(30);
  await handle(db, join);
  expect(store.alarm).toBe(600000);
  expect(store.setAlarm).toHaveBeenCalledTimes(1);
  const match = (await store.get())!;
  expect(match.expires).toBe(start + 190000 + 3600000);
  if (count === 0) {
    vi.setSystemTime(600000);
    await handle(db);
    expect(await store.get()).toEqual(match);
    expect(store.alarm).toBe(match.expires);
  }
  for (let i = 1; i <= count; i++) {
    vi.setSystemTime(start + 1000 + (i - 1) * 6000);
    expect((await handle(db, answer(match, i)))?.scores).toEqual([i, 0]);
  }
  // Each answer takes one second instead of sixty. Both pauses still apply.
  const end = start + 190000 - count * 59000;
  const expiry = end + 3600000;
  const saved = (await store.get())!;
  expect(play(structuredClone(saved), sync, expiry)).toBeUndefined();
  expect(play(structuredClone(saved), sync, expiry - 1)?.view.phase).toBe("finished");
  expect(saved.expires).toBe(expiry);
  expect(store.setAlarm).toHaveBeenLastCalledWith(expiry);
  expect(store.setAlarm).toHaveBeenCalledTimes(count === 0 ? 2 : 1 + count);
  vi.setSystemTime(expiry - 1);
  await handle(db);
  expect(store.setAlarm).toHaveBeenLastCalledWith(expiry);
  expect((await store.get())?.expires).toBe(expiry);
  vi.setSystemTime(expiry);
  await handle(db);
  expect(await store.get()).toBeUndefined();
  expect(store.alarm).toBeUndefined();
  expect(await handle(db, create)).toBeUndefined();
});

it("keeps the shortened deadline on a retry, wrong answer and timeout", async () => {
  vi.useFakeTimers().setSystemTime(0);
  const store = fixture();
  const db = store as unknown as DurableObjectStorage;
  await handle(db, create);
  vi.setSystemTime(30);
  await handle(db, join);
  const first = answer((await store.get())!, 1);
  vi.setSystemTime(start + 1000);
  await handle(db, first);
  const expiry = start + 131000 + 3600000;
  vi.setSystemTime(start + 7000);
  expect((await handle(db, first))?.scores).toEqual([1, 0]);
  expect((await handle(db, { ...first, round: 2, answer: "!" }))?.wrong).toBe(true);
  expect((await store.get())?.expires).toBe(expiry);
  vi.setSystemTime(expiry - 1);
  expect((await handle(db, join))?.scores).toEqual([1, 0]);
  expect((await store.get())?.expires).toBe(expiry);
  expect(store.setAlarm).toHaveBeenCalledTimes(2);
  expect(store.setAlarm).toHaveBeenLastCalledWith(expiry);
});

it("checks ticket binding, request limits and common HTTP guards without D1", async () => {
  const { app } = await import("../index");
  const origin = "http://localhost";
  const env = { APP_URL: origin, SESSION_SECRET: crypto.randomUUID() } as import("../lib/env").AppBindings;
  const dispatch = vi.fn(() => Response.json({}));
  const ctx = { exports: { Karuta: { getByName: () => ({ fetch: dispatch }) } } } as unknown as ExecutionContext;
  const post = async (body: object, from = origin) => {
    const response = await app.fetch(new Request(origin + "/api/karuta", {
      method: "POST", headers: { Origin: from, "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.4" }, body: JSON.stringify(body),
    }), env, ctx);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    return response;
  };
  const key = "a".repeat(64);
  const issue = { op: "issue", key };
  expect((await post(issue, "http://example.org")).status).toBe(403);
  expect((await post(issue, "")).status).toBe(403);
  const ticket = await (await post(issue)).json<import("../../shared/karuta").Ticket>();
  expect(Object.keys(ticket).sort()).toEqual(["code", "issued", "signature"]);
  const body = { op: "create", key, ...ticket };
  expect((await post({ ...body, key: "b".repeat(64) })).status).toBe(403);
  expect((await post({ ...body, issued: ticket.issued + 1 })).status).toBe(403);
  expect((await post({ op: "answer", key, code: ticket.code, round: 1, answer: "x".repeat(129) })).status).toBe(400);
  expect(dispatch).not.toHaveBeenCalled();
  expect((await post(body)).status).toBe(200);
  for (const suffix of ["", "/"]) {
    const rejected = await app.fetch(new Request(origin + "/api/karuta" + suffix + "?test=1", {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(issue),
    }), env, ctx);
    expect(rejected.status).toBe(400);
    expect(rejected.headers.get("Cache-Control")).toBe("no-store");
    expect(rejected.headers.get("Referrer-Policy")).toBe("no-referrer");
  }
  for (let i = 1; i < 20; i++) expect((await post(issue)).status).toBe(200);
  expect((await post(issue)).status).toBe(429);
});

it.each([
  ["/api/karuta", "karuta_error", true],
  ["/api/karuta/", "karuta_error", true],
  ["/api/tournaments/live", "tournament_error", true],
  ["/api/auth/password-reset/request", "reset_unknown", true],
  ["/api/auth/login", "auth_error", false],
  ["/api/live/example", "temporary_room_error", false],
] as const)("keeps the existing error and response policy for %s", async (path, category, noStore) => {
  const { app } = await import("../index");
  // Fail in the common origin check, before dispatching to any service.
  const env = {
    get APP_URL(): string { throw new Error("unavailable configuration"); },
    get PASSWORD_RESET_ENABLED(): string { throw new Error("unavailable configuration"); },
  } as unknown as import("../lib/env").AppBindings;
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const origin = "http://localhost";
    const response = await app.fetch(new Request(origin + path, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{}",
    }), env);
    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe(noStore ? "no-store" : null);
    expect(response.headers.get("Referrer-Policy")).toBe(noStore ? "no-referrer" : "strict-origin-when-cross-origin");
    if (category === "reset_unknown") {
      expect(await response.json()).toMatchObject({ code: category });
      expect(log).not.toHaveBeenCalled();
    } else {
      expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({ error: category });
      expect(JSON.stringify(log.mock.calls)).not.toContain("unavailable configuration");
    }
  } finally {
    log.mockRestore();
  }
});

it("counts only tickets issued in the last ten minutes, independently per address and route", async () => {
  const { app } = await import("../index");
  const { clearRateLimits } = await import("../lib/rate-limit");
  const origin = "http://localhost";
  const env = { APP_URL: origin, SESSION_SECRET: crypto.randomUUID() } as import("../lib/env").AppBindings;
  const dispatch = vi.fn();
  const ctx = { exports: { Karuta: { getByName: dispatch } } } as unknown as ExecutionContext;
  const issue = async (ip = "192.0.2.1") => {
    const response = await app.fetch(new Request(origin + "/api/karuta", {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json", "CF-Connecting-IP": ip },
      body: JSON.stringify({ op: "issue", key: "a".repeat(64) }),
    }), env, ctx);
    return response.status;
  };
  vi.useFakeTimers().setSystemTime(0);
  expect(await issue()).toBe(200);
  vi.setSystemTime(100);
  for (let index = 1; index < 20; index++) expect(await issue()).toBe(200);
  expect(await issue()).toBe(429);
  expect(await issue("192.0.2.2")).toBe(200);
  clearRateLimits();
  vi.setSystemTime(599_999);
  expect(await issue()).toBe(429);
  vi.setSystemTime(600_000);
  expect(await issue()).toBe(200);
  expect(await issue()).toBe(429);
  vi.setSystemTime(600_100);
  expect(await issue()).toBe(200);
  expect(dispatch).not.toHaveBeenCalled();
});

async function ticketIssuer() {
  const { app } = await import("../index");
  const origin = "http://localhost";
  const env = { APP_URL: origin, SESSION_SECRET: crypto.randomUUID() } as import("../lib/env").AppBindings;
  return (address?: number) => {
    const headers = new Headers({ Origin: origin, "Content-Type": "application/json" });
    if (address !== undefined) headers.set("CF-Connecting-IP", "192.0.2." + address);
    return app.fetch(new Request(origin + "/api/karuta", {
      method: "POST", headers, body: JSON.stringify({ op: "issue", key: "c".repeat(64) }),
    }), env);
  };
}

it("cannot issue without a source address", async () => {
  const issue = await ticketIssuer();
  const keys = await import("../lib/crypto");
  const derive = vi.spyOn(keys, "temporaryNetworkKey");
  try {
    const response = await issue();
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({});
    expect(derive).not.toHaveBeenCalled();
  } finally {
    derive.mockRestore();
  }
});

it("keeps all twenty slots available after signing fails", async () => {
  const issue = await ticketIssuer();
  const keys = await import("../lib/crypto");
  const sign = vi.spyOn(keys, "temporaryKey").mockRejectedValueOnce(new Error("unavailable"));
  try {
    const response = await issue(80);
    expect(sign.mock.calls[0][0]).toBe("attempt");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({});
  } finally {
    sign.mockRestore();
  }
  for (let i = 0; i < 20; i++) expect((await issue(80)).status).toBe(200);
  expect((await issue(80)).status).toBe(429);
});

it("uses the signed issue time for both creation and the ten-minute window", async () => {
  const issue = await ticketIssuer();
  const keys = await import("../lib/crypto");
  vi.useFakeTimers().setSystemTime(0);
  const sign = vi.spyOn(keys, "temporaryKey").mockImplementationOnce(async () => {
    vi.setSystemTime(25);
    return "s".repeat(43);
  });
  try {
    const response = await issue(81);
    expect(response.status).toBe(200);
    const { issued } = await response.json<import("../../shared/karuta").Ticket>();
    expect(issued).toBe(0);
    expect(play(undefined, { ...create, issued }, 119_999)?.view.seat).toBe(1);
    expect(play(undefined, { ...create, issued }, 120_000)).toBeUndefined();
  } finally {
    sign.mockRestore();
  }
  for (let i = 1; i < 20; i++) expect((await issue(81)).status).toBe(200);
  vi.setSystemTime(599_999);
  expect((await issue(81)).status).toBe(429);
  vi.setSystemTime(600_000);
  expect((await issue(81)).status).toBe(200);
  expect((await issue(81)).status).toBe(429);
  vi.setSystemTime(600_025);
  expect((await issue(81)).status).toBe(200);
});

it("counts only the derived sender, even on concurrent requests, and never falls back to an IP", async () => {
  const issue = await ticketIssuer();
  const keys = await import("../lib/crypto");

  vi.useFakeTimers().setSystemTime(0);
  // Give different synthetic addresses one identifier, then change just the identifier.
  const derive = vi.spyOn(keys, "temporaryNetworkKey").mockRejectedValueOnce(new Error("unavailable"))
    .mockImplementationOnce(async () => { vi.setSystemTime(45); return "same-sender"; })
    .mockResolvedValue("same-sender");
  try {
    const unavailable = await issue(3);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({});
    const replies = await Promise.all(Array.from({ length: 21 }, (_, i) => issue(i + 3)));
    expect(replies.filter(reply => reply.status === 200)).toHaveLength(20);
    expect(replies.filter(reply => reply.status === 429)).toHaveLength(1);
    for (const reply of replies) {
      if (!reply.ok) continue;
      const ticket = await reply.json<import("../../shared/karuta").Ticket>();
      expect(ticket.issued).toBe(45);
      expect(Object.keys(ticket).sort()).toEqual(["code", "issued", "signature"]);
    }
    expect(derive.mock.calls[0][0]).toBe("karuta:192.0.2.3");
    derive.mockResolvedValue("other-sender");
    expect((await issue(3)).status).toBe(200);
  } finally {
    derive.mockRestore();
  }
});

it("checks every ten-minute window when signatures finish out of order", async () => {
  const issue = await ticketIssuer();
  const keys = await import("../lib/crypto");
  vi.useFakeTimers().setSystemTime(0);
  for (let i = 0; i < 19; i++) expect((await issue(82)).status).toBe(200);
  vi.setSystemTime(599_990);
  let started!: () => void, finish!: (signature: string) => void;
  const signing = new Promise<void>(resolve => { started = resolve; });
  const delayed = new Promise<string>(resolve => { finish = resolve; });
  const sign = vi.spyOn(keys, "temporaryKey").mockImplementationOnce(() => { started(); return delayed; });
  try {
    const late = issue(82);
    await signing;
    vi.setSystemTime(599_995);
    expect((await issue(82)).status).toBe(200);
    // At 10 minutes a slot has opened, but the older signature still overlaps the first 19.
    vi.setSystemTime(600_000);
    expect((await issue(82)).status).toBe(200);
    finish("s".repeat(43));
    expect((await late).status).toBe(429);
  } finally {
    sign.mockRestore();
  }
});

it("does not issue an expired ticket if signing stalls", async () => {
  const issue = await ticketIssuer();
  const keys = await import("../lib/crypto");
  vi.useFakeTimers().setSystemTime(0);
  const sign = vi.spyOn(keys, "temporaryKey").mockImplementationOnce(async () => {
    vi.setSystemTime(120_000);
    return "s".repeat(43);
  });
  try {
    expect((await issue(83)).status).toBe(503);
  } finally {
    sign.mockRestore();
  }
  for (let i = 0; i < 20; i++) expect((await issue(83)).status).toBe(200);
});
