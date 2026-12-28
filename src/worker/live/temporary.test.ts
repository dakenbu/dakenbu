import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEMP_LIFETIME, TEMP_PACKS } from "../../shared/room-live";
import { temporaryRoutes } from "../routes/temporary";
import type { AppBindings } from "../lib/env";
import { TemporaryLive } from "./temporary";
import { TemporaryQuota } from "./quota";
import { TEMP_LEASE_TTL } from "./protocol";
import { sqliteFixture } from "./storage.test-helper";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    ctx: unknown;
    constructor(ctx: unknown) { this.ctx = ctx; }
  },
}));

const base = Date.UTC(2026, 11, 21, 2);
const request = (data: object) => new Request("https://temporary.internal/", {
  method: "POST", body: JSON.stringify(data),
});
const guest = { tab: "a".repeat(32), guest: "b".repeat(32) };

beforeEach(() => { vi.useFakeTimers({ now: base }); });
afterEach(() => { vi.useRealTimers(); });

describe("temporary room lifetime", () => {
  function setup() {
    const release = vi.fn(async () => Response.json({ ok: true, validUntil: base + TEMP_LEASE_TTL }));
    const ctx = {
      get storage() { throw new Error("temporary rooms cannot use durable storage"); },
      blockConcurrencyWhile: (fn: () => Promise<unknown>) => fn(),
      exports: { TemporaryQuota: { getByName: () => ({ fetch: release }) } },
      waitUntil: (promise: Promise<unknown>) => { void promise; },
    } as unknown as DurableObjectState;
    const instance = () => new TemporaryLive(ctx, {} as never);
    const room = instance();
    const post = (op: string, body = {}) => room.fetch(request({ op, ...guest, ...body }));
    const create = async (expiresAt = base + TEMP_LIFETIME) => {
      const result = await post("create", { packId: TEMP_PACKS[0].id, lease: "lease", expiresAt });
      if (result.ok) {
        expect(release).toHaveBeenCalledExactlyOnceWith("https://quota.internal/", {
          method: "POST", body: JSON.stringify({ id: "lease", confirm: true }),
        });
        release.mockClear();
      }
      return result;
    };
    return { post, create, instance, release };
  }

  it.each(["lost", "invalid JSON", "denied", "missing deadline", "expired deadline", "delayed"] as const)(
    "never opens or arms a timer on a failed reservation confirmation (%s)", async mode => {
      const { post, create, release } = setup();
      release.mockImplementationOnce(async () => {
        if (mode === "lost") throw new Error("no reply");
        if (mode === "invalid JSON") return new Response("");
        if (mode === "denied") return Response.json({ ok: false }, { status: 409 });
        if (mode === "missing deadline") return Response.json({ ok: true });
        if (mode === "delayed") vi.setSystemTime(base + TEMP_LEASE_TTL);
        return Response.json({ ok: true, validUntil: mode === "delayed" ? base + TEMP_LEASE_TTL : base });
      });
      const response = await create();
      expect(response.status).toBe(503);
      expect(await response.json()).not.toHaveProperty("host");
      expect(release).toHaveBeenCalledOnce();
      expect((await post("ticket")).status).toBe(410);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("never recreates an unknown or lost invite, including an old host's reconnect", async () => {
    const { post, create, instance } = setup();
    expect((await post("ticket")).status).toBe(410);
    expect((await create(base)).status).toBe(410);
    const { host } = await (await create()).json<{ host: string }>();
    expect((await create()).status).toBe(410);
    expect((await post("ticket", { host })).status).toBe(200);
    const restarted = instance();
    for (const op of ["ticket", "status", "history"]) {
      expect((await restarted.fetch(request({ op, ...guest, host }))).status).toBe(410);
    }
  });

  it("requires an authenticated host connection for control and never gives a visitor a host credential", async () => {
    const { post, create } = setup();
    const { host } = await (await create()).json<{ host: string }>();
    const guestTicket = await (await post("ticket", { host: crypto.randomUUID() })).json();
    expect(guestTicket).not.toHaveProperty("nextHost");
    expect(guestTicket).toMatchObject({ now: base, expiresAt: base + TEMP_LIFETIME });
    const { view } = await (await post("status", { host })).json<{ view: { owner: boolean; round: { id: string } } }>();
    expect(view.owner).toBe(false);
    for (const op of ["start", "close", "remove", "pack"]) {
      expect((await post(op, { host, id: view.round.id })).status).toBe(403);
    }
    const original = await (await post("ticket", { host })).json<{ nextHost: string }>();
    const retry = await (await post("ticket", { host, pending: original.nextHost })).json<{ nextHost: string }>();
    expect(original.nextHost).toBeTruthy();
    expect(retry.nextHost).toBeTruthy();
    expect(retry.nextHost).not.toBe(original.nextHost);
    expect(retry).toHaveProperty("usedPending", false);
    expect(await (await post("history")).json()).toEqual({ results: [] });
  });

  it("cancels only the matching creation and lets the creating Worker release the slot", async () => {
    const { post, create, release } = setup();
    await create();
    expect((await post("cancel", { lease: "other" })).status).toBe(409);
    expect((await post("ticket")).ok).toBe(true);
    expect((await post("cancel", { lease: "lease" })).ok).toBe(true);
    expect((await post("ticket")).status).toBe(410);
    expect((await post("cancel", { lease: "lease" })).ok).toBe(true);
    expect(release).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("releases only the lease at owner timeout and gives every subsequent request 410", async () => {
    const { create, release, post } = setup();
    await create();
    await vi.advanceTimersByTimeAsync(119999);
    expect((await post("history")).status).toBe(200);
    await vi.advanceTimersByTimeAsync(1);
    expect(release).toHaveBeenCalledExactlyOnceWith("https://quota.internal/", {
      method: "POST", body: JSON.stringify({ id: "lease" }),
    });
    for (const op of ["history", "ticket", "status", "scores"]) expect((await post(op)).status).toBe(410);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects late requests even when the timer has not fired", async () => {
    const { create, post, release } = setup();
    await create(base + 120001);
    vi.setSystemTime(base + 120001);
    expect((await post("history")).status).toBe(410);
    expect(release).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("temporary creation limits", () => {
  function setup(legacy = false) {
    const { database, sql } = sqliteFixture();
    if (legacy) {
      sql.exec("CREATE TABLE leases (id TEXT PRIMARY KEY, bucket TEXT, created INTEGER NOT NULL, active INTEGER NOT NULL)");
      sql.exec("INSERT INTO leases VALUES ('old','network',?,1),('reserved','network',?,2)", base - 50000, base - 10000);
    }
    const setAlarm = vi.fn(async (_at: number) => {});
    const ctx = {
      storage: { sql, setAlarm }, waitUntil: (p: Promise<unknown>) => { void p; },
    } as unknown as DurableObjectState;
    const quota = new TemporaryQuota(ctx, {} as never);
    const hold = (id: string, bucket: string) => quota.fetch(request({ id, bucket }));
    const confirm = (id: string) => quota.fetch(request({ id, confirm: true }));
    const renew = (id: string) => quota.fetch(request({ id, renew: true }));
    const reserve = async (id: string, bucket?: string) => {
      if (!bucket) return quota.fetch(request({ id }));
      const response = await hold(id, bucket);
      if (response.ok) expect((await confirm(id)).ok).toBe(true);
      return response;
    };
    const rows = () => sql.exec("SELECT * FROM leases").toArray();
    return { database, reserve, hold, confirm, renew, rows, quota, setAlarm };
  }

  it("never creates a room if neither confirmation nor cancellation reaches the server", async () => {
    const { database, hold, rows, quota, renew } = setup();
    try {
      const lease = "unconfirmed";
      const reservation = await hold(lease, "campus");
      const { expiresAt } = await reservation.json<{ expiresAt: number }>();
      const dispatch = vi.fn(async () => { throw new Error("confirmation lost"); });
      const ctx = {
        blockConcurrencyWhile: (fn: () => Promise<unknown>) => fn(),
        exports: { TemporaryQuota: { getByName: () => ({ fetch: dispatch }) } },
        waitUntil: (promise: Promise<unknown>) => { void promise; },
      } as unknown as DurableObjectState;
      const room = new TemporaryLive(ctx, {} as never);
      const created = await room.fetch(request({ op: "create", packId: TEMP_PACKS[0].id, lease, expiresAt }));
      expect(created.status).toBe(503);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(29999);
      expect(rows()).toMatchObject([{ active: 2 }]);
      expect((await room.fetch(request({ op: "ticket", ...guest }))).status).toBe(410);
      await vi.advanceTimersByTimeAsync(1);
      quota.alarm();
      expect(rows()).toMatchObject([{ active: 0, bucket: "campus" }]);
      expect((await renew(lease)).status).toBe(409);
      await vi.advanceTimersByTimeAsync(90000);
      expect(dispatch).toHaveBeenCalledExactlyOnceWith("https://quota.internal/", {
        method: "POST", body: JSON.stringify({ id: lease, confirm: true }),
      });
      expect((await room.fetch(request({ op: "ticket", ...guest }))).status).toBe(410);
      expect(vi.getTimerCount()).toBe(0);
    } finally { database.close(); }
  });

  it.each(["success", "confirmation", "confirmation reply", "creation reply", "cancel", "release"] as const)(
    "couples issuing an invitation to an active lease across both objects (%s)", async mode => {
      const { database, rows, quota } = setup();
      try {
        const tasks: Promise<unknown>[] = [];
        const events: string[] = [];
        const quotaFetch = async (url: string, init: RequestInit) => {
          const op = JSON.parse(String(init.body));
          events.push(op.bucket ? "reserve" : op.confirm ? "confirm" : "release");
          if (op.confirm && mode === "confirmation") throw new Error("lost");
          if (!op.confirm && !op.bucket && mode === "release") throw new Error("lost");
          const res = await quota.fetch(new Request(url, init));
          if (op.confirm && (mode === "confirmation reply" || mode === "release")) throw new Error("lost");
          return res;
        };
        const ctx = {
          blockConcurrencyWhile: (fn: () => Promise<unknown>) => fn(),
          waitUntil: (promise: Promise<unknown>) => { tasks.push(promise); },
          exports: { TemporaryQuota: { getByName: () => ({ fetch: quotaFetch }) } },
        };
        const room = new TemporaryLive(ctx as unknown as DurableObjectState, {} as never);
        const send = async (url: string, init: RequestInit) => {
          const { op } = JSON.parse(String(init.body));
          events.push(op);
          if (op === "cancel" && mode === "cancel") throw new Error("lost");
          const res = await room.fetch(new Request(url, init));
          if (op === "create" && (mode === "creation reply" || mode === "cancel")) throw new Error("lost");
          return res;
        };
        const worker = { ...ctx, exports: { ...ctx.exports, TemporaryLive: { getByName: () => ({ fetch: send }) } } };
        const res = await temporaryRoutes.fetch(new Request("http://localhost/create", {
          method: "POST", body: JSON.stringify({ packId: TEMP_PACKS[0].id, key: guest.guest, method: "link" }),
        }), { SESSION_SECRET: crypto.randomUUID() } as AppBindings, worker as unknown as ExecutionContext);
        await Promise.all(tasks);
        const publicBody = await res.json();
        expect(events.slice(0, 3)).toEqual(["reserve", "create", "confirm"]);
        expect(publicBody).not.toHaveProperty("lease");
        if (mode === "success") {
          expect(res.status).toBe(201);
          expect(publicBody).toMatchObject({ host: expect.any(String), id: expect.any(String) });
          expect((await room.fetch(request({ op: "ticket", ...guest }))).ok).toBe(true);
        } else {
          expect(res.status).toBe(503);
          expect(publicBody).not.toHaveProperty("id");
          expect(publicBody).not.toHaveProperty("host");
        }
        if (mode === "success" || mode === "cancel") {
          if (mode === "cancel") expect(events.slice(3)).toEqual(["cancel"]);
          expect(rows()).toMatchObject([{ active: 1 }]);
          await vi.advanceTimersByTimeAsync(120000);
        } else {
          expect(events.slice(3)).toEqual(mode === "creation reply" ? ["cancel", "release"] : ["release"]);
          expect(vi.getTimerCount()).toBe(0);
        }
        expect((await room.fetch(request({ op: "ticket", ...guest }))).status).toBe(410);
        if (mode === "release") {
          // Confirmation was committed, but its response and the release
          // were lost. No room was activated. Only the bounded lease remains.
          expect(rows()).toMatchObject([{ active: 1 }]);
          vi.setSystemTime(base + TEMP_LEASE_TTL);
          quota.alarm();
        }
        expect(rows()).toMatchObject([{ active: 0 }]);
        expect(vi.getTimerCount()).toBe(0);
      } finally { database.close(); }
    },
  );

  it("keeps earlier leases and network windows through a schema upgrade", async () => {
    const { database, renew, rows, quota, setAlarm } = setup(true);
    try {
      expect(setAlarm).toHaveBeenLastCalledWith(base + 20000);
      expect((await renew("reserved")).status).toBe(409);
      vi.setSystemTime(base + 20000);
      quota.alarm();
      expect((await renew("old")).ok).toBe(true);
      expect(rows()).toMatchObject([{ active: 1, valid_until: base + 320000 }, { active: 0, valid_until: null }]);
      expect(setAlarm).toHaveBeenLastCalledWith(base + 320000);
    } finally { database.close(); }
  });

  it("bounds pending reservations, never revives them, and retains the network window", async () => {
    const { database, reserve, hold, confirm, rows, quota, setAlarm } = setup();
    try {
      for (let i = 0; i < 100; i++) expect((await hold(String(i), String(i % 5))).ok).toBe(true);
      expect(setAlarm).toHaveBeenLastCalledWith(base + 30000);
      expect((await hold("other", "new")).status).toBe(429);
      vi.setSystemTime(base + 29999);
      const confirmed = await (await confirm("0")).json();
      expect(confirmed).toEqual({ ok: true, validUntil: base + 29999 + TEMP_LEASE_TTL });
      expect((await hold("other", "new")).status).toBe(429);
      vi.setSystemTime(base + 30000);
      expect(await (await confirm("0")).json()).toEqual(confirmed);
      expect((await confirm("1")).status).toBe(409);
      quota.alarm();
      expect(rows().filter(r => r.active)).toHaveLength(1);
      expect((await hold("other", "0")).status).toBe(429);
      expect((await hold("other", "new")).ok).toBe(true);
      await reserve("other");
      expect((await confirm("other")).status).toBe(409);
      vi.setSystemTime(base + 600000);
      expect((await hold("later", "0")).ok).toBe(true);
      expect((await confirm("1")).status).toBe(409);
    } finally { database.close(); }
  });

  it("keeps only the ended receipt after the network window, until the original deadline", async () => {
    const { database, reserve, rows, quota, setAlarm } = setup();
    const recover = async (id: string) => (await quota.fetch(request({ id, bucket: "campus", resolve: true }))).json();
    try {
      await reserve("closed", "campus");
      await reserve("failed", "campus");
      await reserve("closed");
      await quota.fetch(request({ id: "failed", cancel: true }));
      await quota.fetch(request({ id: "closed", cancel: true }));
      expect(await recover("closed")).toEqual({ ended: true });
      expect(await recover("failed")).toEqual({ absent: true });
      vi.setSystemTime(base + 600000);
      quota.alarm();
      expect(rows()).toEqual([{ id: "closed", active: 0, created: base, ended: 1, valid_until: null, bucket: null, ceiling: null }]);
      expect(setAlarm).toHaveBeenLastCalledWith(base + TEMP_LIFETIME);
      vi.setSystemTime(base + 11 * 60000);
      expect(await recover("closed")).toEqual({ ended: true });
      expect((await reserve("closed", "elsewhere")).status).toBe(409);
      vi.setSystemTime(base + TEMP_LIFETIME - 1);
      expect(await recover("closed")).toEqual({ ended: true });
      vi.setSystemTime(base + TEMP_LIFETIME);
      quota.alarm();
      expect(rows()).toEqual([]);
    } finally { database.close(); }
  });

  it("fences missing receipts even at the venue limit without spending creation slots", async () => {
    const { database, reserve, rows, quota, setAlarm } = setup();
    const check = (id: string) => quota.fetch(request({ id, bucket: "campus", resolve: true }));
    try {
      expect(await (await check("missing")).json()).toEqual({ absent: true });
      expect(setAlarm).toHaveBeenLastCalledWith(base + 600000);
      for (let i = 0; i < 20; i++) expect((await reserve(String(i), "campus")).status).toBe(200);
      expect((await reserve("full", "campus")).status).toBe(429);
      expect(await (await check("full")).json()).toEqual({ absent: true });
      expect(await (await check("0")).json()).toEqual({ expiresAt: base + TEMP_LIFETIME });
      expect((await reserve("missing", "other")).status).toBe(409);
      expect((await reserve("full", "other")).status).toBe(409);
      vi.setSystemTime(base + 600000);
      quota.alarm();
      expect(rows()).toHaveLength(20);
      expect(rows().every(r => r.ended === 1 && !r.active && r.bucket === null)).toBe(true);
      expect(await (await check("0")).json()).toEqual({ ended: true });
      expect(rows().some(r => r.id === "missing" || r.id === "full")).toBe(false);
    } finally { database.close(); }
  });

  it("bounds new missing receipts separately and keeps existing receipts readable", async () => {
    const { database, reserve, quota } = setup();
    const check = (id: string) => quota.fetch(request({ id, bucket: "campus", resolve: true }));
    try {
      for (let i = 0; i < 100; i++) expect((await check("unused-" + i)).status).toBe(200);
      const refused = await check("unused-overflow");
      expect(refused.status).toBe(429);
      expect(refused.headers.get("Retry-After")).toBe("600");
      expect((await reserve("real", "campus")).status).toBe(200);
      expect(await (await check("real")).json()).toEqual({ expiresAt: base + TEMP_LIFETIME });
      expect(await (await check("unused-1")).json()).toEqual({ absent: true });
      vi.setSystemTime(base + 600000);
      expect((await check("unused-overflow")).status).toBe(200);
    } finally { database.close(); }
  });

  it("counts closed rooms for ten minutes and forgets network buckets at the boundary", async () => {
    const { database, reserve, renew, rows, quota, setAlarm } = setup();
    try {
      for (let i = 0; i < 20; i++) expect((await reserve(String(i), "campus")).status).toBe(200);
      expect(setAlarm).toHaveBeenLastCalledWith(base + 300000);
      await reserve("0");
      expect((await renew("0")).status).toBe(409);
      expect((await reserve("21", "campus")).status).toBe(429);
      for (const delta of [240000, 480000]) {
        vi.setSystemTime(base + delta);
        for (let i = 1; i < 20; i++) expect((await renew(String(i))).ok).toBe(true);
      }
      expect(setAlarm).toHaveBeenLastCalledWith(base + 600000);
      vi.setSystemTime(base + 599999);
      const limited = await reserve("21", "campus");
      expect(limited.status).toBe(429);
      expect(limited.headers.get("Retry-After")).toBe("1");
      expect((await reserve("22", "other")).status).toBe(200);
      vi.setSystemTime(base + 600000);
      quota.alarm();
      expect(rows().filter(r => r.active)).toHaveLength(20);
      expect(rows().filter(r => r.bucket === null)).toHaveLength(20);
      expect(rows().filter(r => r.bucket !== null)).toMatchObject([{ id: "22", bucket: "other" }]);
      expect((await reserve("21", "campus")).status).toBe(200);
      vi.setSystemTime(base + 600000 + TEMP_LIFETIME);
      quota.alarm();
      expect(rows()).toEqual([]);
    } finally { database.close(); }
  });

  it("schedules the next live room before the old receipts expire", async () => {
    const { database, reserve, renew, quota, rows, setAlarm } = setup();
    try {
      for (const id of ["a", "b"]) expect((await reserve(id, "campus")).ok).toBe(true);
      for (const delta of [240000, 480000]) {
        vi.setSystemTime(base + delta);
        for (const id of ["a", "b"]) expect((await renew(id)).ok).toBe(true);
      }
      vi.setSystemTime(base + 600000);
      quota.alarm();
      expect(rows().filter(row => row.bucket === null)).toHaveLength(2);
      expect((await renew("b")).ok).toBe(true);
      expect(setAlarm).toHaveBeenLastCalledWith(base + 780000);
      expect((await reserve("a")).ok).toBe(true);
      expect(rows().filter(r => r.active)).toMatchObject([{ id: "b", bucket: null, active: 1 }]);
      expect(rows().filter(r => r.ended)).toMatchObject([{ id: "a", bucket: null, active: 0 }]);
      vi.setSystemTime(base + 780000);
      quota.alarm();
      expect(setAlarm).toHaveBeenLastCalledWith(base + 900000);
      vi.setSystemTime(base + 900000);
      quota.alarm();
      expect(rows().every(r => r.ended === 1 && !r.active && r.bucket === null)).toBe(true);
      expect(setAlarm).toHaveBeenLastCalledWith(base + TEMP_LIFETIME);
      vi.setSystemTime(base + TEMP_LIFETIME);
      quota.alarm();
      expect(rows()).toEqual([]);
    } finally { database.close(); }
  });

  it("returns lost rooms' capacity in five minutes and never extends a lease beyond the final 62-minute limit", async () => {
    const { database, reserve, renew, confirm, rows, quota } = setup();
    try {
      for (let i = 0; i < 100; i++) {
        const result = await reserve(String(i), String(i % 5));
        expect(result.status).toBe(200);
        expect(await result.json()).toMatchObject({ expiresAt: base + TEMP_LIFETIME });
      }
      expect((await reserve("new", "other")).status).toBe(429);
      await reserve("1");
      expect((await reserve("new", "other")).status).toBe(200);
      vi.setSystemTime(base + 299999);
      quota.alarm();
      expect(rows().filter(row => row.active)).toHaveLength(100);
      expect((await reserve("last", "other")).status).toBe(429);
      expect((await renew("0")).ok).toBe(true);
      vi.setSystemTime(base + 300000);
      quota.alarm();
      expect(rows().filter(row => row.active)).toHaveLength(1);
      expect((await renew("new")).status).toBe(409);
      expect((await confirm("new")).status).toBe(409);
      expect((await reserve("limited", "0")).status).toBe(429);
      expect((await reserve("last", "other")).status).toBe(200);
      for (let t = 480000; t < TEMP_LIFETIME; t += 240000) {
        vi.setSystemTime(base + t);
        expect((await renew("0")).ok).toBe(true);
      }
      expect(rows().filter(r => r.active)).toMatchObject([{ id: "0", valid_until: base + 62 * 60000 }]);
      vi.setSystemTime(base + 62 * 60000 - 1);
      expect(await (await renew("0")).json()).toMatchObject({ ok: true, validUntil: base + TEMP_LIFETIME });
      vi.setSystemTime(base + TEMP_LIFETIME);
      expect((await renew("0")).status).toBe(409);
      expect(rows()).toMatchObject([{ id: "last", ended: 1, active: 0, bucket: null }]);
      vi.setSystemTime(base + TEMP_LIFETIME + 300000);
      quota.alarm();
      expect(rows()).toHaveLength(0);
    } finally { database.close(); }
  });
});
