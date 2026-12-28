// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { TEMP_LIFETIME } from "../../shared/room-live";
import { api } from "../lib/api";
import { TemporaryAccess } from "./temporary-access";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  sessionStorage.clear();
  localStorage.clear();
});

it("keeps the sharing preference local to the host, including across a ticket rotation", () => {
  const id = "c".repeat(22);
  const access = new TemporaryAccess(id, "original", undefined, Date.now(), true);
  access.stage({ ticket: "t", nextHost: "rotated" });
  access.confirm(true);
  const reload = new TemporaryAccess(id);
  expect(reload.linkFirst).toBe(true);
  expect(reload.proof).toEqual({ guest: access.proof.guest, host: "rotated" });
  expect(new TemporaryAccess("other", "host").linkFirst).toBe(false);
  reload.confirm(false);
  expect(new TemporaryAccess(id).linkFirst).toBe(false);
});

it("retains a former host's seat and history proof without restoring host authority", () => {
  const id = "t".repeat(22);
  const now = Date.now();
  const access = new TemporaryAccess(id, "original");
  const guest = access.proof.guest;
  access.confirm(false);
  access.recordApplication(true);
  expect(TemporaryAccess.hasAdmission(id)).toBe(true);
  const again = new TemporaryAccess(id);
  again.grant({ id, guest: "9".repeat(32), now, expiresAt: now + 70000 }, "number", now);
  expect(again.proof).toEqual({ guest });
  expect(new TemporaryAccess(id).proof).toEqual({ guest });
});

it("omits account cookies and the referrer even when an existing member uses a temporary invite", async () => {
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ results: [] }));
  vi.stubGlobal("fetch", fetch);
  const id = "a".repeat(22);
  const body = new TemporaryAccess(id).proof;
  await api.temporary(id + "/history", body);
  expect(fetch).toHaveBeenCalledWith("/api/live/" + id + "/history", expect.objectContaining({
    credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", body: JSON.stringify(body),
  }));
});

it("keeps credentials scoped to a single invite and drops them on closure or expiry", () => {
  vi.useFakeTimers();
  const first = new TemporaryAccess("first");
  const second = new TemporaryAccess("second");
  expect(first.proof.guest).toMatch(/^[a-f0-9]{32}$/);
  expect(first.proof.guest).not.toBe(second.proof.guest);
  expect(new TemporaryAccess("first").proof).toEqual(first.proof);
  expect(localStorage.length).toBe(0);
  expect(Object.keys(JSON.parse(sessionStorage.getItem("dakenbu_temporary_first")!))).toEqual(["guest", "until"]);
  first.forget();
  expect(new TemporaryAccess("first").proof.guest).not.toBe(first.proof.guest);
  vi.advanceTimersByTime(TEMP_LIFETIME);
  expect(new TemporaryAccess("second").proof.guest).not.toBe(second.proof.guest);
});

it("limits late guests to the server's remaining duration and sweeps other expired invites", () => {
  const local = Date.UTC(2026, 11, 21);
  vi.useFakeTimers({ now: local });
  const server = local - 4 * TEMP_LIFETIME;
  const late = new TemporaryAccess("late");
  vi.advanceTimersByTime(1000);
  late.stage({ ticket: "guest", expiresAt: server + TEMP_LIFETIME, now: server + 50 * 60000 }, local);
  const key = "dakenbu_temporary_late";
  expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual({ guest: late.proof.guest, until: local + 720000 });
  late.stage({ ticket: "second", expiresAt: server + TEMP_LIFETIME, now: server });
  vi.advanceTimersByTime(718999);
  expect(new TemporaryAccess("late").proof.guest).toBe(late.proof.guest);
  sessionStorage.setItem("dakenbu_temporary_corrupt", "{");
  sessionStorage.setItem("keep", "ordinary");
  vi.advanceTimersByTime(1);
  new TemporaryAccess("other");
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(sessionStorage.getItem("dakenbu_temporary_corrupt")).toBeNull();
  expect(sessionStorage.getItem("keep")).toBe("ordinary");
  expect(new TemporaryAccess("late").proof.guest).not.toBe(late.proof.guest);
});

it("never restores a late admission after the conservative local cutoff", () => {
  const id = "end-of-invite";
  const base = Date.UTC(2026, 11, 21);
  const guest = "9".repeat(32);
  vi.useFakeTimers({ now: base + 27000 });
  const access = new TemporaryAccess(id);
  const asked = Date.now();
  vi.advanceTimersByTime(3000);
  access.grant({ id, guest, now: base + 30000, expiresAt: base + TEMP_LIFETIME }, "passcode", asked);
  access.recordApplication(true);
  access.limit(base + TEMP_LIFETIME, base + 30000);
  vi.setSystemTime(base + TEMP_LIFETIME - 3001);
  expect(TemporaryAccess.hasAdmission(id)).toBe(true);
  expect(new TemporaryAccess(id).proof.guest).toBe(guest);
  vi.advanceTimersByTime(1);
  expect(TemporaryAccess.hasAdmission(id)).toBe(false);
  expect(sessionStorage.getItem("dakenbu_temporary_" + id)).toBeNull();
});

it("clips host credentials at creation, rotation and an earlier read-only deadline", () => {
  const local = Date.UTC(2026, 11, 21);
  vi.useFakeTimers({ now: local });
  const server = local + TEMP_LIFETIME;
  const key = "dakenbu_temporary_director";
  const read = () => JSON.parse(sessionStorage.getItem(key)!);
  const director = new TemporaryAccess("director", "original", { now: server, expiresAt: server + 60000 });
  expect(read().until).toBe(local + 60000);
  director.stage({ ticket: "host", nextHost: "next", now: server, expiresAt: server + 55000 });
  director.confirm(true);
  expect(read()).toEqual({ guest: director.proof.guest, host: "next", until: local + 55000 });
  director.limit(server + 30000, server);
  director.limit(server + TEMP_LIFETIME, server);
  expect(read().until).toBe(local + 30000);
  vi.advanceTimersByTime(30000);
  expect(new TemporaryAccess("director").proof.host).toBeUndefined();
});

it.each([[30000, 30000], [90000, 50000]])("refreshes cached host credentials at the earlier deadline (stored %i ms)", (stored, cutoff) => {
  vi.useFakeTimers();
  const now = Date.now();
  const first = new TemporaryAccess("cached", "first", { now, expiresAt: now + 50000 });
  const latest = new TemporaryAccess("cached");
  latest.stage({ ticket: "t", nextHost: "second" });
  latest.confirm(true);
  latest.stage({ ticket: "t2", nextHost: "pending" });
  const key = "dakenbu_temporary_cached";
  const saved = JSON.parse(sessionStorage.getItem(key)!);
  expect(saved).toMatchObject({ guest: first.proof.guest, until: now + 50000 });
  sessionStorage.setItem(key, JSON.stringify({ ...saved, until: now + stored }));
  expect(first.proof.host).toBe("first");
  expect(first.restorePage()).toBe(true);
  expect(first.proof).toEqual(latest.proof);
  first.confirm(true);
  expect(new TemporaryAccess("cached").proof.host).toBe("pending");
  vi.advanceTimersByTime(cutoff - 1);
  expect(first.restorePage()).toBe(true);
  vi.advanceTimersByTime(1);
  expect(first.restorePage()).toBe(false);
});

function verifiedDraft(id: string) {
  const now = Date.now();
  const access = new TemporaryAccess(id);
  access.grant({ id, guest: "a".repeat(32), now, expiresAt: now + 60000 }, "number", now);
  return access;
}

it.each([false, true])("discards only an unsubmitted draft (applied %s)", applied => {
  const id = "draft";
  const key = "dakenbu_temporary_" + id;
  const draft = verifiedDraft(id);
  const proof = { ...draft.proof };
  draft.recordApplication(applied);
  expect(draft.route).toBe("number");
  expect(draft.restorePage()).toBe(true);
  expect(draft.proof).toEqual(proof);
  const saved = JSON.parse(sessionStorage.getItem(key)!);
  expect(saved).toMatchObject({ guest: proof.guest, route: "number" });
  draft.discardDraft();
  if (applied) {
    expect(draft.proof).toEqual(proof);
    expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual(saved);
  } else expect(sessionStorage.getItem(key)).toBeNull();
  expect(draft.restorePage()).toBe(applied);
  expect(TemporaryAccess.hasAdmission(id)).toBe(applied);
  if (applied) {
    expect(draft.proof).toEqual(proof);
    expect(new TemporaryAccess(id).proof).toEqual(proof);
  } else expect(sessionStorage.getItem(key)).toBeNull();
});

it.each([false, true])("rejects a cached page if only the same guest's application changed (was %s)", applied => {
  const id = "application";
  const cached = verifiedDraft(id);
  cached.recordApplication(applied);
  const current = new TemporaryAccess(id);
  expect(cached.restorePage()).toBe(true);
  current.recordApplication(!applied);
  expect(current.proof).toEqual(cached.proof);
  expect(TemporaryAccess.hasAdmission(id)).toBe(!applied);
  expect(cached.restorePage()).toBe(false);
  expect(current.restorePage()).toBe(true);
});

it("never resumes another participant's page over a newer admission", () => {
  const cached = new TemporaryAccess("changed", "old");
  const guest = cached.proof.guest;
  const other = new TemporaryAccess("changed");
  other.resetEntry();
  expect(other.proof.guest).not.toBe(guest);
  expect(cached.restorePage()).toBe(false);
  cached.leavingPage();
  expect(new TemporaryAccess("changed").proof.guest).toBe(other.proof.guest);
  other.forget();
  expect(cached.restorePage()).toBe(false);
});

it("drops host credentials only when a new socket authenticates as a guest", () => {
  const director = new TemporaryAccess("director", "original");
  director.stage({ ticket: "host", nextHost: "staged" });
  director.confirm(false);
  expect(new TemporaryAccess("director").proof).toEqual({ guest: director.proof.guest });
});

it("recovers an interrupted rotation with either the previous or staged host credential", () => {
  const first = new TemporaryAccess("host", "original");
  const { guest } = first.proof;
  first.stage({ ticket: "ticket1", nextHost: "pending1" });
  const reloaded = new TemporaryAccess("host");
  expect(reloaded.proof).toEqual({ guest, host: "original", pending: "pending1" });
  reloaded.stage({ ticket: "ticket2", nextHost: "pending2", usedPending: false });
  expect(reloaded.proof).toEqual({ guest, host: "original", pending: "pending2" });
  reloaded.stage({ ticket: "ticket3", nextHost: "pending3", usedPending: true });
  expect(reloaded.proof).toEqual({ guest, host: "pending2", pending: "pending3" });
  reloaded.confirm(true);
  expect(new TemporaryAccess("host").proof).toEqual({ guest, host: "pending3" });
  expect(JSON.stringify(sessionStorage)).not.toMatch(/ticket|original|pending1|pending2/);
});

it("uses the latest in-memory credential when a later write is blocked", () => {
  vi.useFakeTimers();
  const original = new TemporaryAccess("limited", "original");
  const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("disabled"); });
  original.stage({ ticket: "ticket", nextHost: "verified" });
  original.confirm(true);
  expect(original.canReload).toBe(false);
  expect(original.restorePage()).toBe(true);
  expect(original.proof.host).toBe("verified");
  expect(new TemporaryAccess("limited").proof.host).toBe("verified");
  blocked.mockRestore();
  expect(new TemporaryAccess("limited").proof.host).toBe("verified");
  original.forget();
  expect(sessionStorage.length).toBe(0);
});

it("cannot reuse an expired in-memory credential without storage", () => {
  vi.useFakeTimers();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("disabled"); });
  const first = new TemporaryAccess("blocked", "original");
  expect(first.canReload).toBe(false);
  expect(new TemporaryAccess("blocked").proof).toEqual(first.proof);
  vi.advanceTimersByTime(TEMP_LIFETIME);
  expect(new TemporaryAccess("blocked").proof.host).toBeUndefined();
  first.forget();
});
