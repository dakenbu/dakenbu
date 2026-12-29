import { TOURNAMENT_NOTICE_VERSION } from "../../../shared/tournament";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TEMP_LIFETIME } from "../../../shared/room-live";
import { matchExample, scopeExample, tournamentExample } from "../../../shared/tournament/examples";
import type { Snapshot, TournamentRecords } from "../../tournament/ports";
import { TEMP_LEASE_TTL, type TournamentQuotaCommand } from "../protocol";
import { TemporaryQuota } from "../quota";
import { sqliteFixture } from "../storage.test-helper";
import { ForcedClosure } from "./closure";
import { Admission, type Permission } from "./admission";
import { Lobby } from "./lobby";
import { Lease } from "./lease";
import { OpeningAttempt } from "./opening";
import { Room } from "./room";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    ctx: unknown;
    constructor(ctx: unknown) { this.ctx = ctx; }
  },
}));

const base = Date.UTC(2026, 11, 26);
const scope = scopeExample;
const identity = { userId: "operator", session: { key: "login", expires: base + 90 * 60_000 } };
const snapshot: Snapshot = {
  ...scope, now: base, remainingMs: 120_000, tournament: tournamentExample, match: matchExample, ownerId: identity.userId,
  phase: "lobby", roundNumber:1, breakAt:null, reservedUntil: base + 30_000, openedAt: base, startDeadline: base + 3_600_000, startedAt: null,
  expiresAt: base + 86_400_000, absentAt: base + 120_000, roomDeadline: base + 3_600_001, controlGeneration: 1,
  heldControlGeneration: 1, controlVacant: 0, presenceSeq: 0, progressSeq: 0, progressOperation: null, attempt: 0, checkAt: null, choice: 0,
  publishedAt: null, outcome: null,
};
const active = { status: "ok" as const, ...snapshot };
beforeEach(() => { vi.useFakeTimers({ now: base }); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

function quotas(clockOffset = 0, replyDelay = 0) {
  const { database, sql } = sqliteFixture();
  const quota = new TemporaryQuota({
    storage: { sql, setAlarm: async () => {} }, waitUntil() {},
  } as unknown as DurableObjectState, {} as never);
  const run = async (url: string, options: RequestInit) => {
    const request = new Request(url, options);
    if (!clockOffset && !replyDelay) return quota.fetch(request);
    const callerNow = Date.now();
    vi.setSystemTime(callerNow + clockOffset);
    try { return await quota.fetch(request); }
    finally { vi.setSystemTime(callerNow + replyDelay); }
  };
  const exports = { TemporaryQuota: { getByName: () => ({ fetch: run }) } } as unknown as Cloudflare.Exports;
  const post = async (id: string, command: TournamentQuotaCommand) => {
    const response = await run("https://quota.internal/", { method: "POST", body: JSON.stringify({ id, ...command }) });
    return response.json<{ state: string; remainingMs: number }>();
  };
  return { database, exports, post };
}

it("protects 62 minutes after a last-moment opening", async () => {
  const { database, post } = quotas();
  try {
    const at = (ms: number) => vi.setSystemTime(base + ms);
    at(0);
    await post("lease", { tournament: "reserve", bucket: "network" });
    at(29_999);
    await post("lease", { tournament: "confirm" });
    expect(await post("lease", { tournament: "status" })).toEqual({ state: "held", remainingMs: TEMP_LEASE_TTL });
    at(30_009);
    await post("lease", { tournament: "cap", remainingMs: TEMP_LIFETIME - 10 });
    const end = 29_999 + TEMP_LIFETIME;
    for (let ms = 269_999; ms < end; ms += 240_000) {
      at(ms);
      await post("lease", { tournament: "renew" });
      expect(await post("lease", { tournament: "status" })).toEqual({
        state: "held", remainingMs: Math.min(TEMP_LEASE_TTL, end - ms),
      });
    }
    at(end - 1);
    expect((await post("lease", { tournament: "status" })).remainingMs).toBe(1);
    at(end);
    expect((await post("lease", { tournament: "renew" })).state).toBe("expired");
  } finally { database.close(); }
});

it.each([
  { quota: -90_000, db: 0 },
  { quota: 90_000, db: 0 },
  { quota: 0, db: -90_000 },
  { quota: 0, db: 90_000 },
])("keeps the caller's deadline across clock offsets (quota $quota ms, D1 $db ms)", async ({ quota, db }) => {
  const { database, exports } = quotas(quota);
  const at = (now: number) => ({ ...snapshot, openedAt: base + db, now: now + db });
  try {
    const lease = new Lease(exports, scope);
    const deadline = base + 62 * 60_000;
    expect(await lease.reserve("network")).toBe("held");
    for (let now = base + 10; now < deadline; now += 240_000) {
      vi.setSystemTime(now);
      await lease.check(at(now));
      expect(Date.now()).toBe(now);
      expect(lease.available).toBe(true);
    }
    expect(database.prepare("SELECT created, ceiling FROM leases").get())
      .toEqual({ created: base + quota, ceiling: deadline + quota });
    vi.setSystemTime(deadline - 1);
    expect(lease.available).toBe(true);
    vi.setSystemTime(deadline);
    expect(lease.available).toBe(false);
    await lease.check(at(deadline));
    expect(lease.expired).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally { database.close(); }
});

it("does not extend the caller's lease by the time spent waiting for confirmation", async () => {
  const delay = 100;
  const { database, exports } = quotas(0, delay);
  try {
    const lease = new Lease(exports, scope);
    expect(await lease.reserve("network")).toBe("held");
    const confirmedAt = base + delay; // The confirmation follows the reservation response.
    expect(Date.now()).toBe(confirmedAt + delay);
    vi.setSystemTime(confirmedAt + TEMP_LEASE_TTL - 1);
    expect(lease.available).toBe(true);
    vi.setSystemTime(confirmedAt + TEMP_LEASE_TTL);
    expect(lease.available).toBe(false);
  } finally { database.close(); }
});

it("expires reservations and forgotten renewals without allowing delayed writes to revive them", async () => {
  const { database, post } = quotas();
  try {
    const reserve = { tournament: "reserve" as const, bucket: "school" };
    for (const key of ["reserved", "renewed", "forgotten"]) await post(key, reserve);
    for (const key of ["renewed", "forgotten"]) await post(key, { tournament: "confirm" });
    vi.setSystemTime(base + 30_000);
    expect((await post("reserved", { tournament: "confirm" })).state).toBe("expired");
    expect((await post("reserved", reserve)).state).toBe("expired");
    vi.setSystemTime(base + TEMP_LEASE_TTL - 1);
    await post("renewed", { tournament: "renew" });
    vi.setSystemTime(base + TEMP_LEASE_TTL);
    expect((await post("renewed", { tournament: "status" })).remainingMs).toBe(TEMP_LEASE_TTL - 1);
    expect((await post("forgotten", { tournament: "renew" })).state).toBe("expired");
    await post("renewed", { tournament: "release" });
    expect((await post("renewed", { tournament: "renew" })).state).toBe("expired");
  } finally { database.close(); }
});

it.each(["before", "after", "expire"])("recovers a lost quota confirmation on the original lease (%s)", async failure => {
  const { database, exports } = quotas();
  try {
    const target = exports.TemporaryQuota.getByName("global");
    const commands: string[] = [];
    const keys = new Set<string>();
    let dropped = false;
    const fetch = async (url: string, init: RequestInit) => {
      const { id, tournament } = JSON.parse(String(init.body));
      commands.push(tournament);
      keys.add(id);
      if (!dropped && tournament === "confirm") {
        dropped = true;
        if (failure === "after") await target.fetch(url, init);
        throw new Error("lost confirmation");
      }
      return target.fetch(url, init);
    };
    const local = { TemporaryQuota: { getByName: () => ({ fetch }) } } as unknown as Cloudflare.Exports;
    const records = {
      reserve: vi.fn(async () => ({ ...active, phase: "opening" })),
      confirm: vi.fn(async () => active),
      cancel: vi.fn(async () => ({ status: "ok" })),
    };
    const open = { action: "open" as const, ...scope, generation: 0, tournamentVersion: 1, matchVersion: 1,
      operationId: crypto.randomUUID(), controlProof: "digest", confirmed: true as const };
    const attempt = new OpeningAttempt(local, records as unknown as TournamentRecords, open, identity, "school");
    let reply = await attempt.advance();
    expect(commands).toEqual(["reserve", "confirm", "status"]);
    if (failure !== "after") {
      expect(reply).toMatchObject({ status: "pending" });
      expect(records.confirm).not.toHaveBeenCalled();
      expect(records.cancel).not.toHaveBeenCalled();
      vi.setSystemTime(base + (failure === "expire" ? 30_000 : 5000));
      reply = await attempt.advance();
      expect(commands.slice(3)).toEqual(failure === "expire" ? ["status"] : ["status", "confirm"]);
    }
    if (failure === "expire") {
      expect(reply).toEqual({ status: "denied", reason: "expired" });
      expect(records.confirm).not.toHaveBeenCalled();
      expect(records.cancel).toHaveBeenCalledOnce();
    } else {
      expect(reply).toMatchObject({ snapshot, holder: { proofHash: "digest" } });
      expect(records.confirm).toHaveBeenCalledOnce();
      expect(records.cancel).not.toHaveBeenCalled();
    }
    expect(keys.size).toBe(1);
    expect(records.reserve).toHaveBeenCalledOnce();
    expect(attempt.finished).toBe(true);
  } finally { database.close(); }
});

it("recovers the same held reservation after the D1 confirmation response is lost", async () => {
  const { database, exports } = quotas();
  try {
    const records = {
      reserve: vi.fn(async () => ({ ...active, phase: "opening" })),
      confirm: vi.fn(async () => ({ status: "unknown" })),
      inspect: vi.fn(async () => active),
    };
    const open = { action: "open" as const, ...scope, generation: 0, tournamentVersion: 1, matchVersion: 1,
      operationId: crypto.randomUUID(), controlProof: "digest", confirmed: true as const };
    const attempt = new OpeningAttempt(exports, records as unknown as TournamentRecords, open, identity, "school");
    expect(await attempt.advance()).toMatchObject({ status: "pending" });
    expect(attempt.matches({ ...open, matchVersion: 2 }, identity)).toBe(false);
    expect(await attempt.advance()).toMatchObject({ snapshot, holder: { proofHash: "digest" } });
    expect(records.reserve).toHaveBeenCalledOnce();
    expect(records.confirm).toHaveBeenCalledOnce();
    expect(await attempt.advance()).toMatchObject({ status: "closed" });
  } finally { database.close(); }
});

it("persists only the interrupted generation, event and next alarm, then fences late writes on erasure", async () => {
  const { database, exports } = quotas();
  try {
    const map = new Map<string, unknown>();
    let alarm: number | null = null;
    const storage = {
      put: async (key: string, value: unknown) => map.set(key, value),
      get: async (key: string) => map.get(key),
      list: async () => map, delete: async (key: string) => map.delete(key), deleteAll: async () => map.clear(),
      setAlarm: async (at: number) => { alarm = at; }, getAlarm: async () => alarm, deleteAlarm: async () => { alarm = null; },
    };
    const ctx = { storage, exports } as unknown as DurableObjectState;
    const records = { inspect: vi.fn().mockResolvedValue({ status: "unknown" }), close: vi.fn() };
    const instance = () => new ForcedClosure(ctx, records as unknown as TournamentRecords, scope.tournamentId);
    const journal = instance();
    await journal.record(1, "quota");
    await journal.retry();
    expect(Object.fromEntries(map)).toEqual({ close: { generation: 1, event: "quota", nextAt: base + 5000 } });
    expect(alarm).toBe(base + 5000);
    records.inspect.mockResolvedValue(active);
    records.close.mockResolvedValue({ status: "ok" });
    const recovered = instance();
    await recovered.retry();
    expect(records.close).toHaveBeenCalledWith({ ...scope, reason: "quota" });
    expect(map.size).toBe(0);
    expect(alarm).toBeNull();
    await recovered.record(1, "lost");
    expect(await recovered.erase()).toBe(true);
    await recovered.record(1, "quota");
    await recovered.retry();
    expect(map.size).toBe(0);
    expect(alarm).toBeNull();
  } finally { database.close(); }
});

it("does not replay a delayed grant, retries a failed presence update with the same sequence and drops a silent socket at 10s", async () => {
  const records = {
    inspect: vi.fn().mockResolvedValue(active),
    authorize: vi.fn().mockImplementation(({ sequence }: { sequence: number }) => Promise.resolve({
      status: "ok", now: Date.now(), sequence, remainingMs: 120_000, controlGeneration: 1, heldControlGeneration: 1, controlVacant: 0, allowed: ["director"],
    })),
    heartbeat: vi.fn().mockResolvedValueOnce({ status: "unknown" }).mockResolvedValue({ ...active, presenceSeq: 1 }),
  };
  const room = new Room(scope, records as unknown as TournamentRecords, { available: true, check: async () => {} } as unknown as Lease,
    snapshot, { ...identity, kind: "director", controlGeneration: 1, proofHash: "proof", source: "open",
      operationId: "open", pingSequence: 0, seenUntil: base + 10_000, confirmed: true }, "invite", undefined, () => {});
  const holder = room.lobby.holder;
  const send = vi.fn();
  const socket = { send, close: vi.fn() } as unknown as WebSocket;
  holder.socket = socket;
  let finish!: (data: unknown) => void;
  const late = new Promise(resolve => { finish = resolve; });
  let requestedAt = 0;
  records.authorize.mockImplementationOnce(() => {
    requestedAt = Date.now();
    return late;
  });
  await vi.advanceTimersByTimeAsync(510);
  expect(records.authorize).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  for (const elapsed of [2999, 3000, 3499]) {
    await vi.advanceTimersByTimeAsync(requestedAt + elapsed - Date.now());
    expect(records.authorize).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  }
  await vi.advanceTimersByTimeAsync(1);
  expect(records.authorize.mock.calls.map(([request]) => request.sequence)).toEqual([1, 2]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(send.mock.calls[0][0])).toEqual({
    type: "state", sequence: 1, now: Date.now(), view: room.view(holder, Date.now() + 120_000),
  });
  finish({ status: "ok", now: base, sequence: 1, remainingMs: 120_000, controlGeneration: 1, heldControlGeneration: 1, controlVacant: 0, allowed: ["director"] });
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(1);
  room.ping(holder, socket, 42, base);
  await vi.advanceTimersByTimeAsync(0);
  expect(records.heartbeat).toHaveBeenCalledTimes(2);
  expect(records.heartbeat.mock.calls[0]).toEqual(records.heartbeat.mock.calls[1]);
  expect(records.heartbeat.mock.calls[0][0]).toMatchObject({ sequence: 1 });
  expect(send).toHaveBeenCalledTimes(2);
  expect(JSON.parse(send.mock.calls[1][0])).toMatchObject({ type: "pong", sent: 42 });
  await vi.advanceTimersByTimeAsync(base + 9999 - Date.now());
  expect(holder.socket).toBe(socket);
  await vi.advanceTimersByTimeAsync(1);
  expect(holder.socket).toBeUndefined();
  expect(holder.confirmed).toBe(false);
  room.stop();
});

it("shares the 100-slot pool and 20-per-network cap, and fences a reserve overtaken by cancellation", async () => {
  const { database, exports, post } = quotas();
  try {
    const quota = exports.TemporaryQuota.getByName("global");
    const ordinary = (id: string, bucket: string) => quota.fetch("https://quota.internal/", {
      method: "POST", body: JSON.stringify({ id, bucket }),
    });
    expect((await ordinary("ordinary", "school")).status).toBe(200);
    for (let i = 0; i < 99; i++) {
      const bucket = i < 19 ? "school" : String(i);
      expect((await post(String(i), { tournament: "reserve", bucket })).state).toBe("reserved");
    }
    expect((await ordinary("busy", "other-school")).status).toBe(429);
    await post("0", { tournament: "release" });
    expect((await ordinary("still-counted", "school")).status).toBe(429);
    expect((await ordinary("new", "other-school")).status).toBe(200);
    await post("1", { tournament: "release" });
    await post("delayed", { tournament: "release", pendingReservation: true });
    expect((await post("delayed", { tournament: "reserve", bucket: "another" })).state).toBe("expired");
    vi.setSystemTime(base + 600000);
    expect((await ordinary("allowed", "school")).status).toBe(200);
    await post("long-ended", { tournament: "release" });
    expect(database.prepare("SELECT * FROM leases WHERE id='long-ended'").get()).toBeUndefined();
  } finally { database.close(); }
});

it("bounds missed lookups without reissuing refused proofs, blocking known seats or transferring input", () => {
  const lobby = new Lobby(scope, identity.userId, {
    ...identity, kind: "director", controlGeneration: 1, proofHash: "proof", source: "open",
    operationId: "open", pingSequence: 0, seenUntil: base + 10000, confirmed: true,
  }, snapshot, "invite");
  const id = () => crypto.randomUUID();
  const original = { ...scope, action: "apply" as const, team: "blue" as const, name: "葵", accepted: true as const,
    receipt: id(), returnProof: id(), screenProof: id(), operationId: id(), noticeVersion: TOURNAMENT_NOTICE_VERSION };
  const restore = { ...scope, action: "return" as const, screenProof: id(), operationId: id(),
    returnProof: original.returnProof, nextReturnProof: id() };
  const missing = { ...restore, returnProof: restore.nextReturnProof, nextReturnProof: id() };
  expect(lobby.recovery(missing)).toMatchObject({ reason: "invalid" });
  for (let i = 1; i < 4096; i++) lobby.recovery({ ...missing, returnProof: id() });
  expect(lobby.recovery({ ...missing, returnProof: id() })).toMatchObject({ reason: "throttled" });
  expect(lobby.recovery(missing)).toMatchObject({ reason: "invalid" });
  expect(lobby.add({ ...original, returnProof: missing.returnProof }, identity)).toMatchObject({ reason: "invalid" });

  const player = lobby.add(original, identity);
  if ("status" in player) throw new Error("expected admission");
  const inputProof = id();
  player.inputProof = inputProof;
  expect(lobby.recovery(restore)).toBe(player);
  expect(lobby.restore(player, restore, identity, false)).toMatchObject({ reason: "uncommitted" });
  expect(player.inputProof).toBe(inputProof);
  const recovered = { ...restore, operationId: id(), nextReturnProof: id() };
  expect(lobby.restore(player, recovered, identity, false)).toMatchObject({ status: "seated", seatVersion: 2 });
  expect(player.inputProof).toBeUndefined();
  expect(lobby.players).toHaveLength(1);
});

function loginAdmission() {
  const app = { userId: "player", session: { key: "player-login", expires: identity.session.expires } };
  const lobby = new Lobby(scope, identity.userId, {
    ...identity, kind: "director", controlGeneration: 1, proofHash: "proof", source: "open",
    operationId: "open", pingSequence: 0, seenUntil: base + 10000, confirmed: true,
  }, snapshot, "invite");
  const allowed: Permission = {
    register: async () => undefined, inspect: async work => work(),
    authorize: async (_, work) => work(), changed: () => {},
  };
  const admission = new Admission(lobby, allowed);
  const screenProof = crypto.randomUUID();
  const invite = { action: "invite" as const, invite: lobby.invite, screenProof };
  const exchange = async () => {
    const login = await admission.run(invite, null);
    if (login.status !== "login") throw new Error("expected a login exchange");
    return { action: "exchange" as const, exchange: login.exchange, screenProof, operationId: crypto.randomUUID() };
  };
  return { app, allowed, admission, screenProof, invite, exchange };
}

function pauseAuthorization(allowed: Permission) {
  let entered!: () => void, resume!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const paused = new Promise<void>(resolve => { resume = resolve; });
  vi.spyOn(allowed, "authorize").mockImplementationOnce(async (_, work) => {
    entered();
    await paused;
    return work();
  });
  return { waiting, resume };
}

it("recovers only the original login exchange when issuance wins during concurrent status checks", async () => {
  const { app, allowed, admission, exchange } = loginAdmission();
  const request = await exchange();
  const query = { ...request, action: "exchange-status" as const };
  const original = pauseAuthorization(allowed);
  const pending = admission.run(request, app);
  await original.waiting;
  const checks = [];
  for (const [cmd, login] of [
    [query, app], [query, app], [{ ...query, operationId: crypto.randomUUID() }, app],
    [query, { ...app, session: { ...app.session, key: "other-login" } }],
    [query, { ...app, userId: "other" }],
  ] as const) {
    const gate = pauseAuthorization(allowed);
    checks.push({ gate, result: admission.run(cmd, login) });
    await gate.waiting;
  }
  original.resume();
  const issued = await pending;
  expect(issued.status).toBe("admitted");
  for (const { gate } of checks) gate.resume();
  expect(await Promise.all(checks.map(check => check.result))).toEqual([
    issued, issued, ...Array(3).fill(expect.objectContaining({ status: "denied" })),
  ]);
  expect(await admission.run(request, app)).toMatchObject({ reason: "consumed" });
  expect(await admission.run(query, app)).toEqual(issued);
});

it("honors registration and authorization failures without losing a concurrent exchange", async () => {
  const { app, allowed, admission, exchange } = loginAdmission();
  const request = await exchange();
  const query = { ...request, action: "exchange-status" as const };
  const pending = { status: "pending" as const, retryMs: 1000 };
  const refused = { status: "denied" as const, reason: "login-required" as const };
  vi.spyOn(allowed, "register").mockResolvedValueOnce(pending);
  expect(await admission.run(query, app)).toEqual(pending);
  vi.spyOn(allowed, "authorize").mockResolvedValueOnce(refused);
  expect(await admission.run(query, app)).toEqual(refused);

  let issued: Awaited<ReturnType<Admission["run"]>> | undefined;
  vi.spyOn(allowed, "register").mockImplementationOnce(async () => {
    issued = await admission.run(request, app);
    return undefined;
  });
  const recovered = await admission.run(query, app);
  expect(recovered.status).toBe("admitted");
  expect(recovered).toEqual(issued);
  vi.spyOn(allowed, "authorize").mockResolvedValueOnce(pending).mockResolvedValueOnce(refused);
  expect(await admission.run(query, app)).toEqual(pending);
  expect(await admission.run(query, app)).toEqual(refused);
  expect(await admission.run(query, app)).toEqual(issued);
});

it("fences an in-flight exchange when the authorized status check wins", async () => {
  const { app, allowed, admission, exchange } = loginAdmission();
  const request = await exchange();
  const gate = pauseAuthorization(allowed);
  const pending = admission.run(request, app);
  await gate.waiting;
  expect(await admission.run({ ...request, action: "exchange-status" }, app)).toMatchObject({ reason: "expired" });
  gate.resume();
  expect(await pending).toMatchObject({ reason: "expired" });
});

it.each(["apply", "receipt deadline", "exchange deadline", "logout"])(
  "rechecks a previously issued receipt after authorization overlaps %s", async event => {
    const { app, allowed, admission, exchange, screenProof } = loginAdmission();
    const request = await exchange();
    if (event === "exchange deadline") vi.setSystemTime(base + 599_999);
    const issued = await admission.run(request, app);
    if (issued.status !== "admitted") throw new Error("expected admission");
    const gate = pauseAuthorization(allowed);
    const pending = admission.run({ ...request, action: "exchange-status" }, app);
    await gate.waiting;
    if (event === "apply") {
      const proof = { ...scope, screenProof, receipt: issued.receipt };
      expect((await admission.run({ ...proof, action: "info" }, app)).status).toBe("info");
      expect((await admission.run({ ...proof, action: "apply", name: "葵", team: "blue", accepted: true,
        noticeVersion: TOURNAMENT_NOTICE_VERSION, operationId: crypto.randomUUID(), returnProof: crypto.randomUUID() }, app)).status).toBe("seated");
    } else if (event === "logout") admission.prune(app.session.key);
    else vi.setSystemTime(base + (event === "receipt deadline" ? 300_000 : 600_000));
    gate.resume();
    expect(await pending).toEqual({ status: "denied", reason: "expired" });
  });

it("expires both the one-use login exchange and the independent reception receipt at their exact deadlines", async () => {
  const { app, admission, screenProof, invite, exchange } = loginAdmission();
  const entry = await admission.run(invite, app);
  if (entry.status !== "admitted") throw new Error("expected a reception receipt");
  const before = await exchange(), atDeadline = await exchange();
  expect(before.exchange).not.toBe(atDeadline.exchange);
  const info = { action: "info" as const, ...scope, screenProof, receipt: entry.receipt };
  vi.setSystemTime(base + 299999);
  expect((await admission.run(info, app)).status).toBe("info");
  vi.setSystemTime(base + 300000);
  expect(await admission.run(info, app)).toMatchObject({ reason: "expired" });
  vi.setSystemTime(base + 599_999);
  expect(await admission.run(before, app)).toMatchObject({ status: "admitted", receipt: expect.any(String) });
  expect(await admission.run(before, app)).toEqual({ status: "denied", reason: "consumed" });
  vi.setSystemTime(base + 600_000);
  expect(await admission.run(atDeadline, app)).toEqual({ status: "denied", reason: "expired" });
});

it("fences a missing reservation rather than reserving again after a read timeout", async () => {
  const { database, exports } = quotas();
  try {
    const records = {
      reserve: vi.fn(async () => ({ status: "unknown" })),
      fenceOpening: vi.fn().mockResolvedValueOnce({ status: "unknown" }).mockResolvedValueOnce({ status: "denied" }),
      confirm: vi.fn(),
    };
    const open = { action: "open" as const, ...scope, generation: 0, tournamentVersion: 1, matchVersion: 1,
      operationId: crypto.randomUUID(), controlProof: "digest", confirmed: true as const };
    const attempt = new OpeningAttempt(exports, records as unknown as TournamentRecords, open, identity, "school");
    expect(await attempt.advance()).toMatchObject({ status: "pending" });
    expect(await attempt.advance()).toMatchObject({ status: "pending" });
    expect(await attempt.advance()).toEqual({ status: "denied", reason: "changed" });
    expect(records.reserve).toHaveBeenCalledOnce();
    expect(records.fenceOpening).toHaveBeenCalledTimes(2);
    expect(records.fenceOpening).toHaveBeenCalledWith({ ...scope, ...identity,
      operationId: open.operationId, proofHash: open.controlProof });
    expect(records.confirm).not.toHaveBeenCalled();
  } finally { database.close(); }
});

function deferredReply<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

it.each(["takeover", "authorization", "other login", "unknown"] as const)(
  "handles a late registration reply during director transfer (%s)", async path => {
    const registration = deferredReply<unknown>();
    const transfer = deferredReply<void>();
    const grant = deferredReply<void>();
    const next = { ...active, controlGeneration: 2, heldControlGeneration: 2 };
    const records = {
      inspect: async () => ({ ...active, now: Date.now() }),
      register: () => registration.promise,
      takeover: async () => {
        const now = Date.now();
        await transfer.promise;
        return { ...next, now };
      },
      authorize: vi.fn(async ({ sequence }: { sequence: number }) => {
        const now = Date.now();
        await grant.promise;
        return { ...next, now, sequence, allowed: ["director"] };
      }),
    };
    const room = new Room(scope, records as unknown as TournamentRecords, { available: true, check: async () => {} } as unknown as Lease,
      snapshot, { ...identity, kind: "director", controlGeneration: 1, proofHash: "proof", source: "open",
        operationId: "open", pingSequence: 0, seenUntil: 0, confirmed: false }, "invite", undefined, () => {});
    const successor = { ...identity, session: { ...identity.session, key: "successor" } };
    const lookup = room.register(path === "other login" ?
      { ...identity, session: { ...identity.session, key: "other" } } : successor);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await lookup).toMatchObject({ status: "pending" });

    const reply = room.run({ identity: successor, command: { ...scope, action: "takeover",
      operationId: "takeover", controlGeneration: 1, controlProof: "next" } });
    if (path !== "takeover") transfer.resolve();
    await vi.advanceTimersByTimeAsync(1);
    expect(records.authorize).toHaveBeenCalledTimes(path === "takeover" ? 0 : 1);
    registration.resolve(path === "unknown" ? { status: "unknown" } : { status: "denied", loginInvalidAt: Date.now() });
    await vi.advanceTimersByTimeAsync(1);
    transfer.resolve();
    grant.resolve();
    const blocked = path === "takeover" || path === "authorization";
    expect(await reply).toMatchObject(blocked ? { status: "denied", reason: "login-required" } : { status: "opened" });
    expect(room.lobby.holder.session.key).toBe(blocked ? identity.session.key : successor.session.key);
    expect(room.revocation(successor.session.key)).toBeUndefined();
    room.stop();
  });
