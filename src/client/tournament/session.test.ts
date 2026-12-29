// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TOURNAMENT_NOTICE_VERSION } from "../../shared/tournament";
import type { AuthUser } from "../../shared/types";
import { App } from "../App";
import { RoomClock } from "../live/clock";
import { api } from "../lib/api";
import * as organizer from "./TournamentOrganizerPage";
import { SeatAccess } from "./seat-access";
import { PlayerArea } from "./PlayerArea";
import * as connection from "./connection";
import { matchExample, scopeExample, tournamentExample } from "../../shared/tournament/examples";
import { useTournamentSession, type Identity } from "./use-session";
import * as transport from "./transport";

const a = {userId:"a", sessionId:"first"};
const b = {userId:"b", sessionId:"second"};
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
function render(account: typeof a | null | undefined, signOutRevision = 0, tournamentId = "event") {
  const user = account && {id:account.userId} as AuthUser;
  return act(async () => root.render(createElement(organizer.TournamentOrganizerPage, {user, signOutRevision, tournamentId})));
}
function deferred<T>() {
  let resolve!: (value:T) => void;
  let reject!: (reason:unknown) => void;
  const promise = new Promise<T>((done,fail) => { resolve = done; reject = fail; });
  return {promise, resolve, reject};
}
function detail(name: string) {
  const now = Date.now();
  return {now, tournament:{...tournamentExample, name, id:"event", generation:1, listVersion:1,
    version:1, status:"active" as const, createdAt:now, openedAt:now, endedAt:null,
    expiresAt:now+60000, matchCount:0, currentMatch:null, matches:[]}};
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.useFakeTimers();
  root = createRoot(host);
  vi.spyOn(transport,"tournamentSession").mockResolvedValue(a);
  vi.spyOn(transport,"management").mockResolvedValue(detail("青の大会"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("discards a delayed management verification on confirmed sign-out and accepts a fresh login", async () => {
  await render(a);
  const pending = deferred<typeof a>();
  vi.mocked(transport.management).mockResolvedValueOnce(detail("以前の応答")).mockResolvedValue(detail("新しい大会"));
  const login = vi.mocked(transport.tournamentSession).mockReturnValueOnce(pending.promise);
  await advance(5000);
  const signal = login.mock.calls.at(-1)![0]!;
  expect(signal.aborted).toBe(false);
  await render(null);
  await act(async () => pending.resolve(a));
  expect(host.textContent).not.toContain("以前の応答");
  expect(host.textContent).not.toContain("青の大会");
  expect(signal.aborted).toBe(true);
  expect(host.textContent).toContain("ログインが必要");
  const refresh = vi.fn();
  window.addEventListener("dakenbu-session-changed", refresh);
  try {
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toContain("新しい大会");
    await render(a);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(transport.management).toHaveBeenCalledTimes(3);
  } finally {
    window.removeEventListener("dakenbu-session-changed", refresh);
  }
});

it("consumes each signed-out result once even when React batches the parent refresh", async () => {
  const refresh = vi.fn();
  window.addEventListener("dakenbu-session-changed", refresh);
  try {
    await render(null, 1);
    await render(null, 1);
    expect(host.textContent).toContain("青の大会");
    expect(refresh).toHaveBeenCalledTimes(1);
    await render(null, 2);
    expect(host.textContent).toContain("ログインが必要");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(transport.tournamentSession).toHaveBeenCalledTimes(2);
  } finally {
    window.removeEventListener("dakenbu-session-changed", refresh);
  }
});

it("invalidates both an independent verify and a pending poll on each confirmed logout", async () => {
  let identity!: Identity;
  function Probe({id}:{id:string | null | undefined}) {
    identity = useTournamentSession(true, id);
    return null;
  }
  const show = (id:string | null | undefined) => act(async () => root.render(createElement(Probe,{id})));
  await show("a");
  const original = identity.session!;
  const pending = deferred<typeof a>();
  const login = vi.mocked(transport.tournamentSession).mockReturnValueOnce(pending.promise).mockReturnValueOnce(pending.promise);
  const verified = identity.verify(original, new AbortController().signal);
  const poll = identity.check();
  await show(undefined);
  expect(identity.isCurrent(original)).toBe(true);
  await show(null);
  await act(async () => { pending.resolve(a); await poll; });
  expect(await verified).toBe(false);
  expect(login.mock.calls.at(-1)![0]!.aborted).toBe(true);
  expect(identity.ownerKey).toBeUndefined();
  await act(async () => { await identity.check(); });
  expect(identity.session).toEqual(a);
  expect(identity.isCurrent(original)).toBe(false);
  await show(undefined);
  expect(identity.session).toEqual(a);
  await show(null);
  expect(identity.ownerKey).toBeUndefined();
});

it("keeps the combined seat on an unknown parent but clears it before an unapproved account reads management", async () => {
  const expiresAt = Date.now()+60000;
  const access = SeatAccess.issue(scopeExample,true,expiresAt,crypto.randomUUID(),true);
  expect(access.seated({...scopeExample,status:"seated",seatNumber:1,seatVersion:1,loginRequired:true,expiresAt},a)).toBe(true);
  vi.spyOn(SeatAccess,"restore").mockReturnValue(access);
  vi.spyOn(connection,"useRoom").mockReturnValue(undefined);
  const forget = vi.spyOn(access,"forget");
  const clear = vi.spyOn(access.turn,"clear");
  await render(a);
  const seat = access.seat;
  expect(seat).toBeDefined();
  expect(host.textContent).toContain("選手席の接続");
  await render(undefined);
  vi.mocked(transport.tournamentSession).mockRejectedValueOnce(new Error());
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(host.textContent).toContain("打鍵中はそのまま続けてください");
  expect(access.seat).toBe(seat);
  expect(forget).not.toHaveBeenCalled();
  const login = deferred<typeof b>();
  vi.mocked(transport.tournamentSession).mockReturnValueOnce(login.promise).mockResolvedValue(b);
  vi.mocked(transport.management).mockRejectedValue(new transport.ManagementError(403));
  await render(b);
  expect(host.textContent).not.toContain("青の大会");
  expect(host.textContent).not.toContain("選手席の接続");
  await act(async () => login.resolve(b));
  expect(forget).toHaveBeenCalledOnce();
  expect(clear).toHaveBeenCalledOnce();
  expect(access.seat).toBeUndefined();
  expect(host.textContent).toContain("元の席には戻れません");
  expect(host.textContent).not.toContain("青の大会");
  expect(forget.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(transport.management).mock.invocationCallOrder.at(-1)!);
});

it("drops the previous owner immediately and ignores delayed reads and checks during a switch", async () => {
  await render(a);
  expect(host.textContent).toContain("青の大会");
  const old = deferred<ReturnType<typeof detail>>();
  const check = deferred<typeof a>();
  const next = deferred<typeof a>();
  vi.mocked(transport.management).mockReturnValueOnce(old.promise).mockResolvedValue(detail("白の大会"));
  vi.mocked(transport.tournamentSession).mockReturnValueOnce(check.promise).mockReturnValueOnce(next.promise).mockResolvedValue(b);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await render(b);
  expect(host.textContent).not.toContain("青の大会");
  expect(host.textContent).not.toContain("試合を追加");
  const checksDuringSwitch = vi.mocked(transport.tournamentSession).mock.calls.length;
  await act(async () => { old.resolve(detail("以前の応答")); check.resolve(a); });
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(transport.tournamentSession).toHaveBeenCalledTimes(checksDuringSwitch);
  expect(host.textContent).not.toContain("以前の応答");
  expect(host.textContent).not.toContain("白の大会");
  await act(async () => next.resolve(b));
  expect(host.textContent).toContain("白の大会");
});

it("waits for a lagging parent and resumes without repeated checks", async () => {
  const refresh = vi.fn();
  window.addEventListener("dakenbu-session-changed",refresh);
  try {
    vi.mocked(transport.tournamentSession).mockResolvedValue(b);
    await render(a);
    expect(transport.management).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
    await render(b);
    expect(host.textContent).toContain("青の大会");
    expect(transport.management).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener("dakenbu-session-changed",refresh);
  }
});

it("keeps the same form on unknown parent identity and recovers after a failed check and renewed login", async () => {
  await render(a);
  const button = host.querySelector("button");
  await render(undefined);
  expect(host.querySelector("button")).toBe(button);
  vi.mocked(transport.tournamentSession).mockRejectedValueOnce(new Error()).mockResolvedValue({...a,sessionId:"renewed"});
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(host.textContent).toContain("ログインを確認できません");
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(host.textContent).toContain("青の大会");
  expect(host.querySelector("button")).not.toBe(button);
});

it("does not restore a conflicting owner on a failed parent refresh or a stale poll", async () => {
  await render(a);
  vi.mocked(transport.tournamentSession).mockRejectedValueOnce(new Error()).mockResolvedValueOnce(a).mockResolvedValue(b);
  vi.mocked(transport.management).mockResolvedValue(detail("白の大会"));
  await render(b);
  await render(undefined);
  expect(host.textContent).not.toContain("青の大会");
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(transport.management).toHaveBeenCalledTimes(1);
  await act(async () => { host.querySelector("button")!.click(); });
  expect(host.textContent).toContain("白の大会");
  await render(b);
  expect(transport.management).toHaveBeenCalledTimes(2);
});

it("keeps the player's login through an outage but invalidates old verification even on return to A", async () => {
  let identity!: Identity;
  function Probe({id}:{id:string}) {
    identity = useTournamentSession(true, id);
    return null;
  }
  const show = (id:string) => act(async () => root.render(createElement(Probe,{id})));
  await show("a");
  const original = identity.session!;
  const delayed = deferred<typeof a>();
  vi.mocked(transport.tournamentSession).mockReturnValueOnce(delayed.promise).mockRejectedValueOnce(new Error());
  const old = identity.verify(original, new AbortController().signal);
  await act(async () => { await identity.check(); });
  expect(identity.continuing).toBe(original);
  expect(identity.ownerKey).toBe("a/first");
  await show("b");
  expect(identity.ownerKey).toBeUndefined();
  expect(identity.continuing).toBeUndefined();
  await show("a");
  expect(identity.session).toEqual(original);
  delayed.resolve(a);
  expect(await old).toBe(false);
  expect(identity.isCurrent(original)).toBe(false);
});

async function mountSession() {
  let identity!: Identity;
  function Probe() {
    identity = useTournamentSession(true, a.userId);
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  return () => identity;
}
it("allows a renewed login only for creation and never restores the old login", async () => {
  const read = await mountSession();
  const original = read().session!;
  const renewed = {...a, sessionId:"renewed"};
  const signal = new AbortController().signal;
  vi.mocked(transport.tournamentSession).mockResolvedValue(renewed);
  await act(async () => {
    expect(await read().verifyCreator(a.userId, signal)).toEqual(renewed);
  });
  expect(read().ownerKey).toBe("a/renewed");
  expect(read().isCurrent(original)).toBe(false);
  expect(await read().verify(original, signal)).toBe(false);
  vi.mocked(transport.tournamentSession).mockResolvedValue({...a,sessionId:"third"});
  await act(async () => {
    expect(await read().verify(read().session!, signal)).toBe(false);
  });
});

it.each(["poll-first", "creator-first", "same-turn", "other", "cancel"])(
  "uses only a continuous creator when session confirmations race (%s)", async order => {
    const read = await mountSession();
    const original = read().session!;
    const creator = deferred<typeof a>();
    const poll = deferred<typeof a>();
    const renewed = {...a, sessionId:"renewed"};
    vi.mocked(transport.tournamentSession).mockReturnValueOnce(creator.promise).mockReturnValueOnce(poll.promise);
    const controller = new AbortController();
    const result = read().verifyCreator(a.userId, controller.signal);
    const checking = read().check();
    await act(async () => {
      if (order === "creator-first") {
        creator.resolve(renewed);
        expect(await result).toEqual(renewed);
        poll.resolve(a);
      } else if (order === "same-turn") {
        creator.resolve(a);
        poll.resolve(renewed);
      } else {
        poll.resolve(renewed);
        await checking;
        if (order === "cancel") controller.abort();
        creator.resolve(order === "other" ? b : a);
      }
      await checking;
      expect(await result).toEqual(order === "cancel" || order === "other" ? undefined : renewed);
    });
    expect(read().isCurrent(original)).toBe(false);
    expect(read().ownerKey).toBe("a/renewed");
  });

it.each(["newer", "older", "unchanged", "other", "logout", "offline"])(
  "accepts only a newer renewed login after an anonymous creation check (%s)", async path => {
    const read = await mountSession();
    const poll = deferred<typeof a>();
    const preflight = deferred<{userId:null;sessionId:null}>();
    const auth = vi.mocked(transport.tournamentSession);
    const renewed = {...a,sessionId:"new"};
    const signal = new AbortController().signal;
    if (path === "older") auth.mockReturnValueOnce(poll.promise);
    auth.mockReturnValueOnce(preflight.promise);
    if (path !== "older") auth.mockReturnValueOnce(poll.promise);
    const early = path === "older" ? read().check() : undefined;
    const pending = read().verifyCreator(a.userId, signal, {});
    const checking = early ?? read().check();
    await act(async () => {
      if (path === "offline") poll.reject(new Error());
      else poll.resolve(path === "other" ? b : path === "unchanged" ? a : renewed);
      await checking;
      if (path === "logout") read().logout();
      preflight.resolve({userId:null,sessionId:null});
      expect(await pending).toEqual(path === "newer" ? renewed : undefined);
    });
    if (path === "newer") expect(read().ownerKey).toBe("a/new");
  });

it("rejects a delayed creator check across sign-out and return to the same user", async () => {
  const read = await mountSession();
  const delayed = deferred<typeof a>();
  vi.mocked(transport.tournamentSession).mockReturnValueOnce(delayed.promise);
  const pending = read().verifyCreator(a.userId, new AbortController().signal);
  await act(async () => { read().logout(); await read().check(); });
  delayed.resolve({...a,sessionId:"late"});
  expect(await pending).toBeUndefined();
  expect(read().ownerKey).toBe("a/first");
});

const advance = (ms:number) => act(async () => vi.advanceTimersByTimeAsync(ms));

it.each([
  [undefined, a, 1],
  [null, a, 1],
  [null, {userId:null,sessionId:null}, 0],
  [undefined, {userId:null,sessionId:null}, 0],
  ["a", a, 0],
] as const)("reports the first player check once if needed (parent %s, player %j)", async (parent, account, count) => {
  const refresh = vi.fn();
  const login = vi.mocked(transport.tournamentSession).mockResolvedValue(account);
  login.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(account),11000)));
  function Probe() {
    const identity = useTournamentSession(true, parent, 1, "player");
    return createElement("div", null, identity.session?.userId ?? "未ログイン");
  }
  window.addEventListener("dakenbu-session-changed", refresh);
  try {
    await act(async () => root.render(createElement(Probe)));
    await advance(11000);
    expect(login).toHaveBeenCalledTimes(1);
    expect(login.mock.calls[0][0]!.aborted).toBe(false);
    expect(host.textContent).toBe(account.userId ?? "未ログイン");
    expect(refresh).toHaveBeenCalledTimes(count);
    // The parent may remain unknown even after a failed refresh.
    await advance(20000);
    expect(login).toHaveBeenCalledTimes(3);
    expect(refresh).toHaveBeenCalledTimes(count);
    expect(host.textContent).toBe(account.userId ?? "未ログイン");
  } finally {
    window.removeEventListener("dakenbu-session-changed", refresh);
  }
});

it("rejects an outstanding verification after unmount", async () => {
  const read = await mountSession();
  const pending = deferred<typeof a>();
  vi.mocked(transport.tournamentSession).mockReturnValueOnce(pending.promise);
  const verified = read().verify(read().session!, new AbortController().signal);
  await act(async () => root.render(null));
  pending.resolve(a);
  expect(await verified).toBe(false);
});

it("retries at three seconds if the first retry has already failed", async () => {
  const read = await mountSession();
  vi.mocked(transport.tournamentSession).mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new Error());
  await act(async () => { await read().check(); });
  await advance(2999);
  expect(transport.tournamentSession).toHaveBeenCalledTimes(3);
  expect(read().session).toBeUndefined();
  await advance(1);
  expect(read().session).toEqual(a);
});

it.each([9999,10001,11000])("lets a visible player's initial check finish at %i ms and keeps polling", async delay => {
  const login = vi.mocked(transport.tournamentSession);
  login.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(a), delay)));
  const read = await mountSession();
  await advance(delay-1);
  expect(read().session).toBeUndefined();
  await advance(1);
  expect(login.mock.calls[0][0]!.aborted).toBe(false);
  expect(read().session).toEqual(a);
  expect(login).toHaveBeenCalledTimes(1);
  await advance((delay < 10000 ? 10000 : 20000)-delay);
  expect(login).toHaveBeenCalledTimes(2);
});

it("keeps a pending retry across focus, visibility and poll events without extending input", async () => {
  const read = await mountSession();
  const original = read().session;
  await advance(6000);
  const pending = deferred<typeof a>();
  const login = vi.mocked(transport.tournamentSession);
  login.mockRejectedValueOnce(new Error()).mockReturnValueOnce(pending.promise);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await advance(1000);
  expect(login).toHaveBeenCalledTimes(3);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await advance(3999);
  expect(read().continuing).toBe(original);
  expect(read().session).toBeUndefined();
  await advance(1);
  expect(read().continuing).toBeUndefined();
  expect(login).toHaveBeenCalledTimes(3);
  await act(async () => pending.resolve(a));
  expect(read().session).toEqual(a);
});

it.each(["dakenbu-logout","pagehide","unmount"])("discards a late login after %s", async event => {
  const pending = deferred<typeof a>();
  const login = vi.mocked(transport.tournamentSession).mockReturnValueOnce(pending.promise);
  const read = await mountSession();
  await act(async () => {
    if (event === "unmount") root.render(null);
    else window.dispatchEvent(new Event(event));
  });
  expect(login.mock.calls[0][0]!.aborted).toBe(true);
  await act(async () => pending.resolve(a));
  expect(read().session?.userId).toBeFalsy();
  if (event === "pagehide") {
    await advance(10000);
    expect(login).toHaveBeenCalledTimes(1);
    await act(async () => { window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})); });
    expect(read().session).toEqual(a);
  }
});

const me = (account: typeof a | null) => ({
  user: account && {id:account.userId, name:account.userId} as AuthUser, googleEnabled:false,
});

// The lazy page caches the first component it loads. Exercise both hook
// roles with the real Site refresh listener and no secondary management reads.
let probeRole: "player" | "organizer";
let observed: Identity;
function SessionProbe({user,signOutRevision}: Parameters<typeof organizer.TournamentOrganizerPage>[0]) {
  observed = useTournamentSession(true, user && user.id, signOutRevision, probeRole);
  return createElement("div", null, observed.session?.userId);
}

async function mountParent(role: "player" | "organizer") {
  const getMe = vi.spyOn(api,"getMe").mockResolvedValue(me(a));
  probeRole = role;
  vi.spyOn(organizer,"TournamentOrganizerPage").mockImplementation(SessionProbe);
  const path = location.href;
  history.replaceState(null,"","/dashboard/tournaments");
  try {
    await act(async () => root.render(createElement(App)));
    await act(async () => vi.dynamicImportSettled());
    expect(observed.session).toEqual(a);
    return {getMe, read:() => observed};
  } finally {
    history.replaceState(null,"",path);
  }
}

it.each(["player","organizer"] as const)("finishes a slow parent refresh across duplicate %s polls", async role => {
  const {getMe,read} = await mountParent(role);
  vi.mocked(transport.tournamentSession).mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(b),9000)));
  getMe.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(me(b)),11000)));
  await advance(19000);
  expect(read().session).toBeUndefined();
  expect(getMe).toHaveBeenCalledTimes(2);
  await advance(10000);
  expect(read().session).toBeUndefined();
  expect(getMe.mock.calls[1][0]!.aborted).toBe(false);
  await advance(1000);
  expect(read().session).toEqual(b);
  expect(getMe).toHaveBeenCalledTimes(2);
});

it("retries a failed parent check on the next mismatch without authorizing either account", async () => {
  const {getMe,read} = await mountParent("organizer");
  getMe.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(me(b));
  vi.mocked(transport.tournamentSession).mockResolvedValue(b);
  await advance(10000);
  expect(read().session).toBeUndefined();
  expect(read().ownerKey).toBeUndefined();
  await advance(10000);
  expect(getMe).toHaveBeenCalledTimes(3);
  expect(read().session).toEqual(b);
});

it("supersedes a pending login on another switch and on sign-out despite late parent replies", async () => {
  const {getMe,read} = await mountParent("player");
  const c = {userId:"c",sessionId:"third"};
  const first = deferred<ReturnType<typeof me>>();
  const second = deferred<ReturnType<typeof me>>();
  getMe.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockResolvedValue(me(null));
  const login = vi.mocked(transport.tournamentSession);
  login.mockResolvedValueOnce(b).mockResolvedValueOnce(c).mockResolvedValue({userId:null,sessionId:null});
  await advance(10000);
  await advance(10000);
  expect(getMe.mock.calls[1][0]!.aborted).toBe(true);
  expect(read().session).toBeUndefined();
  await advance(10000);
  expect(getMe.mock.calls[2][0]!.aborted).toBe(true);
  await act(async () => { second.resolve(me(c)); first.resolve(me(b)); });
  expect(read().session?.userId).toBeNull();
  expect(read().ownerKey).toBeUndefined();
  expect(login).toHaveBeenCalledTimes(4);
  expect(getMe).toHaveBeenCalledTimes(4);
});

it("allows an independent refresh to supersede a mismatch and ignores stale cleanup", async () => {
  const {getMe,read} = await mountParent("organizer");
  const pending = deferred<ReturnType<typeof me>>();
  const latest = deferred<ReturnType<typeof me>>();
  getMe.mockReturnValueOnce(pending.promise).mockReturnValueOnce(latest.promise);
  vi.mocked(transport.tournamentSession).mockResolvedValue(b);
  await advance(10000);
  await act(async () => { window.dispatchEvent(new Event("dakenbu-session-changed")); });
  expect(getMe.mock.calls[1][0]!.aborted).toBe(true);
  await act(async () => pending.resolve(me(b)));
  expect(read().session).toBeUndefined();
  await act(async () => latest.resolve(me(null)));
  expect(read().session?.userId).toBeNull();
});

it("replaces an unrelated request and a renewed login but keeps the renewed request across repeats", async () => {
  const {getMe,read} = await mountParent("player");
  const stale = deferred<ReturnType<typeof me>>();
  const fresh = deferred<ReturnType<typeof me>>();
  getMe.mockReturnValueOnce(stale.promise).mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise);
  await act(async () => { window.dispatchEvent(new Event("dakenbu-session-changed")); });
  const renewed = {...b,sessionId:"renewed"};
  vi.mocked(transport.tournamentSession).mockResolvedValueOnce(b).mockResolvedValue(renewed);
  await advance(10000);
  expect(getMe.mock.calls[1][0]!.aborted).toBe(true);
  await advance(10000);
  expect(getMe.mock.calls[2][0]!.aborted).toBe(true);
  await act(async () => stale.resolve(me(null)));
  await advance(10000);
  expect(getMe).toHaveBeenCalledTimes(4);
  expect(getMe.mock.calls[3][0]!.aborted).toBe(false);
  expect(read().session).toBeUndefined();
  await act(async () => fresh.resolve(me(b)));
  expect(read().session).toEqual(renewed);
});

it.each(["seated","invalid","wrong-user","switch"] as const)(
  "only recovers an unanswered application on an authenticated return (%s)", async result => {
    const {tournamentId} = scopeExample;
    const expiresAt = Date.now()+60000;
    sessionStorage.clear();
    const room = vi.spyOn(connection,"useRoom").mockReturnValue(undefined);
    await render(undefined,0,tournamentId);
    // Application stages this proof before sending apply. No seat was granted locally.
    const pending = SeatAccess.issue(scopeExample,true,expiresAt,crypto.randomUUID(),true);
    if (result === "switch") vi.mocked(transport.tournamentSession).mockResolvedValue(b);
    const perform = vi.spyOn(transport,"perform").mockResolvedValue(result === "seated" ?
      {...scopeExample,status:"seated",seatNumber:1,seatVersion:2,loginRequired:true,expiresAt} :
      {status:"denied",reason:result});
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}));
    });
    if (result === "switch") expect(perform).not.toHaveBeenCalled();
    else {
      expect(perform).toHaveBeenCalledOnce();
      expect(perform.mock.calls[0][0]).toMatchObject({action:"return",returnProof:pending.applicationProof});
    }
    expect(room).toHaveBeenCalledTimes(result === "seated" ? 1 : 0);
    const saved = SeatAccess.restore(Date.now(),tournamentId);
    expect(!!saved).toBe(result === "seated");
    saved?.forget();
  });

it.each(["history", "history-delayed", "history-failure", "history-expired", "history-other",
  "socket", "ticket", "management", "takeover", "takeover-logout", "takeover-switch",
  "wrong-user", "changed", "replaced", "conflict", "handoff", "handoff-open-first", "handoff-takeover", "handoff-http", "logout", "switch", "unknown"])(
  "checks management independently of the seated player after %s", async path => {
    const scope = scopeExample;
    const handoff = path.startsWith("handoff");
    const showAccount = (account: typeof a) => render(account,0,scope.tournamentId);
    const expiresAt = Date.now()+60000;
    const access = SeatAccess.issue(scope,true,expiresAt,crypto.randomUUID(),true);
    expect(access.seated({...scope,status:"seated",seatNumber:1,seatVersion:1,loginRequired:true,expiresAt},a)).toBe(true);
    const restore = vi.spyOn(SeatAccess,"restore").mockReturnValueOnce(access);
    const data = detail("青の大会");
    const active = {...matchExample, id:scope.matchId, status:"open" as const, generation:scope.generation,
      version:1, closedAt:null, startDeadline:null, outcome:null, reason:null, publishedAt:null, result:null,
      controlGeneration:1, phase:"lobby" as const, openedAt:Date.now()};
    const tournament = {...data.tournament,id:scope.tournamentId,matchCount:1};
    const read = vi.mocked(transport.management).mockResolvedValue({...data,tournament:{...tournament,currentMatch:active.id,matches:[active]}});
    class Socket {
      close = vi.fn();
      onclose?: () => void;
      onmessage?: (event:{data:string}) => void;
      constructor() { sockets.push(this); }
    }
    const sockets: Socket[] = [];
    vi.stubGlobal("WebSocket", Socket);
    const live = vi.spyOn(transport,"live").mockResolvedValue({status:"ticket",ticket:"one"});
    const perform = vi.spyOn(transport,"perform").mockResolvedValue({status:"opened", ...scope, controlGeneration:2});
    await showAccount(a);
    const button = (text:string) => [...host.querySelectorAll("button")].find(b => b.textContent === text);
    const take = () => act(async () => button("進行を引き取る")!.click());
    const player = sockets.at(-1)!;
    const playerEnd = player.close;
    expect(live.mock.calls.at(-1)?.[0]).toMatchObject({role:"player"});
    const refusal = path.startsWith("takeover") ? "login-required" :
      path === "wrong-user" || path === "changed" || path === "replaced" || path === "conflict" ? path : undefined;
    if (!refusal) {
      await take();
      expect(host.textContent).toContain("進行画面の接続");
    }
    const seat = access.seat;
    expect(seat).toBeDefined();
    expect(playerEnd).not.toHaveBeenCalled();
    if (path.startsWith("history")) {
      perform.mockImplementation(async command => command.action === "return" ?
        {...scope,status:"seated",seatNumber:1,seatVersion:2,loginRequired:true,expiresAt} :
        {...scope,status:"opened",controlGeneration:2});
      const directorEnd = sockets.at(-1)!.close;
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(playerEnd).not.toHaveBeenCalled();
      expect(directorEnd).not.toHaveBeenCalled();
      expect(sockets).toHaveLength(2);
      const login = deferred<typeof a>();
      const check = vi.mocked(transport.tournamentSession);
      if (path === "history-failure") check.mockRejectedValueOnce(new Error());
      else if (path === "history-expired") check.mockResolvedValueOnce({userId:null,sessionId:null});
      else check.mockReturnValueOnce(login.promise);
      const hide = () => { window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})); };
      const show = () => { window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})); };
      if (path !== "history-delayed") {
        await act(async () => hide());
        await act(async () => show());
        expect(host.textContent).not.toContain("青の大会");
        expect(sockets).toHaveLength(2);
        expect(playerEnd).toHaveBeenCalledOnce();
        expect(directorEnd).toHaveBeenCalledOnce();
        if (path === "history-expired") {
          expect(access.seat).toBeUndefined();
          expect(host.textContent).toContain("元の選手席に戻る");
          restore.mock.results.at(-1)!.value.forget();
          return;
        }
        if (path === "history-other") {
          await act(async () => login.resolve(b));
          expect(host.textContent).not.toContain("青の大会");
          expect(sockets).toHaveLength(2);
          check.mockResolvedValue(b);
          read.mockRejectedValue(new transport.ManagementError(403));
          await showAccount(b);
          expect(access.seat).toBeUndefined();
          expect(perform.mock.calls.some(([command]) => command.action === "return")).toBe(false);
          expect(SeatAccess.restore(Date.now(),scope.tournamentId)).toBeUndefined();
          expect(sockets).toHaveLength(2);
          return;
        }
        if (path === "history-failure") {
          expect(host.textContent).toContain("ログイン状態を確認できません");
          await act(async () => { window.dispatchEvent(new Event("focus")); });
        } else await act(async () => login.resolve(a));
      } else {
        // Separate host callbacks with microtask checkpoints. Let React's
        // actual scheduler run without act forcing an intermediate commit.
        vi.useRealTimers();
        vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",false);
        try {
          let clearedBeforeFreeze = false;
          await new Promise<void>(done => {
            const {port1,port2} = new MessageChannel();
            port1.onmessage = ({data}) => {
              if (data === "hide") {
                hide();
                clearedBeforeFreeze = !host.textContent?.includes("青の大会");
                port2.postMessage("show");
              }
              if (data === "show") { show(); port2.postMessage("reply"); }
              if (data === "reply") {
                login.resolve(a);
                port1.close();
                port2.close();
                done();
              }
            };
            port2.postMessage("hide");
          });
          await vi.waitFor(() => {
            expect(host.textContent).toContain("青の大会");
            expect(host.textContent).toContain("進行を引き取る");
            expect(sockets).toHaveLength(3);
          });
          expect(clearedBeforeFreeze).toBe(true);
        } finally {
          vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
        }
      }
      expect(playerEnd).toHaveBeenCalledOnce();
      expect(directorEnd).toHaveBeenCalledOnce();
      expect(sockets).toHaveLength(3);
      expect(live.mock.calls.at(-1)?.[0]).toMatchObject({role:"player"});
      expect(host.textContent).not.toContain("進行画面の接続");
      await take();
      expect(sockets).toHaveLength(4);
      expect(live.mock.calls.at(-1)?.[0]).toMatchObject({role:"director"});
      const returned = restore.mock.results.at(-1)!.value as SeatAccess;
      expect(returned).not.toBe(access);
      expect(returned.seat?.seatVersion).toBe(2);
      returned.forget();
      return;
    }
    const pending = deferred<Awaited<ReturnType<typeof transport.management>>>();
    const stale = deferred<typeof data>();
    if (path === "handoff-http") {
      const director = sockets.at(-1)!;
      const verify = deferred<typeof a>();
      const login = vi.mocked(transport.tournamentSession).mockReturnValueOnce(verify.promise);
      const reads = read.mock.calls.length;
      const next = {...data,tournament:{...tournament,currentMatch:active.id,matches:[{...active,controlGeneration:3}]}};
      read.mockResolvedValueOnce(next);
      await act(async () => button("最新の状態を読み直す")!.click());
      expect(director.close).toHaveBeenCalledOnce();
      expect(host.textContent).toContain("別の画面が進行を引き取りました。");
      expect(host.textContent).not.toMatch(/進行画面の接続|青の大会|進行を引き取る/);
      expect(login.mock.calls.at(-1)![0]).toBe(read.mock.calls.at(-1)![0]);
      act(() => director.onmessage!({data:JSON.stringify({type:"replaced"})}));
      expect(read).toHaveBeenCalledTimes(reads+1);
      expect(read.mock.calls.at(-1)![0].aborted).toBe(false);
      expect(playerEnd).not.toHaveBeenCalled();
      expect(access.seat).toBe(seat);
      await act(async () => verify.resolve(a));
      expect(button("進行を引き取る")?.disabled).toBe(false);
      expect(playerEnd).not.toHaveBeenCalled();
      expect(access.seat).toBe(seat);
      access.forget();
      return;
    }
    if (path === "socket") {
      read.mockReturnValueOnce(stale.promise);
      await act(async () => button("最新の状態を読み直す")!.click());
    }
    read.mockReturnValue(pending.promise);
    const login = vi.mocked(transport.tournamentSession);
    if (path.endsWith("switch")) login.mockResolvedValue(b);
    if (path.endsWith("logout")) login.mockResolvedValue({userId:null,sessionId:null});
    if (path === "unknown") login.mockRejectedValue(new Error());
    if (path === "management") {
      read.mockRejectedValue(new transport.ManagementError(403));
      await act(async () => button("最新の状態を読み直す")!.click());
    } else if (refusal) {
      perform.mockResolvedValue({status:"denied",reason:refusal});
      await take();
    } else {
      const director = sockets.at(-1)!;
      expect(live.mock.calls.at(-1)?.[0]).toMatchObject({role:"director"});
      if (path === "ticket") {
        live.mockResolvedValue({status:"denied",reason:"login-required"});
        act(() => director.onclose!());
        await advance(400);
      } else {
        const type = handoff ? "replaced" : "signed-out";
        act(() => director.onmessage!({data:JSON.stringify({type})}));
        await advance(0);
      }
      expect(director.close).toHaveBeenCalled();
    }
    if (path === "socket") {
      await act(async () => stale.resolve(detail("以前の応答")));
      expect(host.textContent).not.toContain("以前の応答");
    }
    expect(host.textContent).not.toContain("進行画面の接続");
    expect(host.textContent?.includes("別の画面が進行を引き取りました。")).toBe(handoff);
    if (path === "conflict") expect(host.textContent).toContain("青の大会");
    else expect(host.textContent).not.toContain("青の大会");
    if (path === "wrong-user") {
      expect(access.seat).toBeUndefined();
      expect(playerEnd).toHaveBeenCalled();
    } else if (path.endsWith("logout") || path.endsWith("switch")) {
      expect(playerEnd).toHaveBeenCalled();
      if (path.endsWith("switch")) {
        expect(host.textContent).not.toContain("選手席の接続");
        await render(b);
        expect(access.seat).toBeUndefined();
      }
    } else {
      expect(playerEnd).not.toHaveBeenCalled();
      expect(access.seat).toBe(seat);
    }
    if (handoff) {
      const reads = read.mock.calls.length;
      const checks = login.mock.calls.length;
      const open = {...data,tournament:{...tournament,currentMatch:active.id,matches:[{...active,controlGeneration:3}]}};
      if (path !== "handoff") {
        await act(async () => pending.resolve(open));
        expect(button("進行を引き取る")?.disabled).toBe(false);
      }
      if (path === "handoff-takeover") {
        const delayed = deferred<typeof open>();
        read.mockReturnValueOnce(delayed.promise);
        perform.mockResolvedValueOnce({status:"closed"});
        await take();
        const checkClosed = () => {
          expect(host.textContent).toContain("閉室しました。");
          expect(host.textContent).not.toMatch(/別の画面が進行を引き取りました|募集中|青の大会/);
          expect(button("進行を引き取る")).toBeUndefined();
        };
        expect(playerEnd).toHaveBeenCalled();
        expect(access.seat).toBeUndefined();
        expect(read).toHaveBeenCalledTimes(reads+1);
        checkClosed();
        await act(async () => delayed.resolve(open));
        expect(login).toHaveBeenCalledTimes(checks+2);
        checkClosed();
        for (const next of [{...active,id:"other"}, {...active,generation:active.generation+1}]) {
          read.mockResolvedValueOnce({...data,tournament:{...tournament,generation:next.generation,currentMatch:next.id,matches:[next]}});
          await advance(5000);
          expect(button("進行を引き取る")?.disabled).toBe(false);
        }
        expect(perform).toHaveBeenCalledTimes(2);
        return;
      }
      act(() => player.onmessage!({data:JSON.stringify({type:"closed"})}));
      expect(host.textContent).toContain("この試合のルームは閉じました。");
      expect(host.textContent).not.toContain("別の画面が進行を引き取りました。");
      if (path === "handoff") await act(async () => pending.resolve(open));
      expect(button("進行を引き取る")).toBeUndefined();
      expect(host.textContent).not.toContain("募集中");
      expect(host.textContent).not.toContain("青の大会");
      expect(login).toHaveBeenCalledTimes(checks+1);
      // Even a repeated pre-close response must wait for the normal poll.
      await advance(5000);
      expect(read).toHaveBeenCalledTimes(reads+1);
      expect(button("進行を引き取る")).toBeUndefined();
      read.mockResolvedValueOnce({...data,tournament:{...tournament,matches:[
        {...active,status:"closed",closedAt:Date.now(),phase:null,controlGeneration:null,outcome:"completed",publishedAt:Date.now(),
          result:{mode:"total",outcome:"blue",values:{blue:987,white:123}}}
      ]}});
      await act(async () => button("最新の状態を読み直す")!.click());
      expect(host.textContent).toContain("青の勝ち");
      expect(button("進行を引き取る")).toBeUndefined();
      const next = path === "handoff" ? {...active,id:"other"} : {...active,generation:active.generation+1};
      read.mockResolvedValue({...data,tournament:{...tournament,generation:next.generation,currentMatch:next.id,matches:[next]}});
      await advance(5000);
      expect(button("進行を引き取る")?.disabled).toBe(false);
      expect(perform).toHaveBeenCalledOnce();
    }
  });

it.each(["takeover","takeover-status","offline","guest","renewed","other"])(
  "blocks only the refused player's login before session confirmation (%s)", async path => {
    const scope = scopeExample;
    const expiresAt = Date.now()+60000;
    const required = path !== "guest";
    const access = SeatAccess.issue(scope,required,expiresAt,crypto.randomUUID(),required);
    expect(access.seated({...scope,status:"seated",seatNumber:1,seatVersion:1,loginRequired:required,expiresAt},
      required ? a : {userId:null,sessionId:null})).toBe(true);
    vi.spyOn(SeatAccess,"restore").mockReturnValueOnce(access);
    const data = detail("青の大会");
    const match = {...matchExample,id:scope.matchId,status:"open" as const,generation:scope.generation,
      config:{mode:"total" as const,teamSize:2,signupMinutes:60},controlGeneration:2,phase:"lobby" as const,
      version:1,closedAt:null,startDeadline:null,outcome:null,reason:null,publishedAt:null,result:null,openedAt:Date.now()};
    const read = vi.mocked(transport.management).mockResolvedValue({...data,tournament:{...data.tournament,
      id:scope.tournamentId,currentMatch:match.id,matchCount:1,matches:[match]}});
    const clock = new RoomClock();
    vi.spyOn(clock,"ready","get").mockReturnValue(true);
    const roster = Array.from({length:4},(_,i) => ({seatNumber:i+1,name:"選手名"+i,
      team:i<2 ? "blue" as const : "white" as const,connected:true,confirmed:false,self:i===0,organizer:i===0}));
    vi.spyOn(connection,"useRoom").mockReturnValue({clock,reconnecting:false,view:{
      ...scope,match,tournament:tournamentExample,role:"player",phase:"lobby",revision:1,roster,
      hostConfirmed:true,canStart:false,noticeVersion:1,startBy:expiresAt,viewUntil:expiresAt,
      eraseBy:expiresAt,closesAt:expiresAt}});
    const refusal = deferred<Response>();
    const actions:string[] = [];
    vi.stubGlobal("confirm",()=>true);
    vi.stubGlobal("fetch",async (_url:string,init:RequestInit) => {
      actions.push(JSON.parse(String(init.body)).action);
      if (path === "takeover-status" && actions.length === 1) throw new TypeError("lost reply");
      return refusal.promise;
    });
    await render(a,0,scope.tournamentId);
    const button = (name:string) => [...host.querySelectorAll("button")].find(b => b.textContent === name)!;
    const prepare = button("名簿を確認して準備OK");
    const leave = button("参加を取り消す");
    expect(prepare.disabled).toBe(false);
    expect(leave.disabled).toBe(false);
    expect(host.textContent).toContain("選手名1");
    await act(async () => button("進行を引き取る").click());
    await advance(1000);
    const login = deferred<typeof a>();
    const check = vi.mocked(transport.tournamentSession);
    if (path === "renewed" || path === "other") {
      const next = path === "other" ? b : {...a,sessionId:"new"};
      check.mockResolvedValue(next);
      read.mockResolvedValue(detail("新しい大会"));
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      await render(next,0,scope.tournamentId);
      expect(host.textContent).toContain("新しい大会");
    }
    check.mockReturnValue(login.promise);
    await act(async () => refusal.resolve(Response.json({status:"denied",reason:"login-required"})));
    if (path === "renewed" || path === "other") expect(host.textContent).toContain("新しい大会");
    else if (!required) {
      expect(host.textContent).toContain("選手名1");
      expect(button("名簿を確認して準備OK").disabled).toBe(false);
      expect(button("参加を取り消す").disabled).toBe(false);
    }
    else {
      expect(host.textContent).not.toContain("選手名1");
      expect(button("名簿を確認して準備OK")).toBeUndefined();
      expect(button("参加を取り消す")).toBeUndefined();
      await act(async () => { prepare.click(); leave.click(); });
      expect(actions).toEqual(path === "takeover-status" ? ["takeover","takeover-status"] : ["takeover"]);
      if (path === "offline") {
        await act(async () => login.reject(new TypeError("offline")));
        expect(host.textContent).not.toContain("選手名1");
        expect(button("参加を取り消す")).toBeUndefined();
        check.mockResolvedValue(a);
        await act(async () => { window.dispatchEvent(new Event("focus")); });
      } else await act(async () => login.resolve(a));
      expect(host.textContent).toContain("選手名1");
    }
    access.forget();
  });

it.each(["takeover","takeover-status","another match","another generation"])(
  "applies a confirmed takeover closure only to the matching seat before management returns (%s)", async path => {
    const scope = {...scopeExample,tournamentId:"event"};
    const expiresAt = Date.now()+60000;
    const access = SeatAccess.issue(scope,true,expiresAt,crypto.randomUUID(),true);
    expect(access.seated({...scope,status:"seated",seatNumber:1,seatVersion:1,loginRequired:true,expiresAt},a)).toBe(true);
    vi.spyOn(SeatAccess,"restore").mockReturnValueOnce(access);
    const clear = vi.spyOn(access.turn,"clear");
    const data = detail("青の大会");
    const active = {...matchExample,id:path === "another match" ? "other" : scope.matchId,status:"open" as const,
      generation:scope.generation + Number(path === "another generation"),controlGeneration:2,phase:"lobby" as const,
      version:1,closedAt:null,startDeadline:null,outcome:null,reason:null,publishedAt:null,result:null,openedAt:Date.now()};
    const read = vi.mocked(transport.management).mockResolvedValue({...data,tournament:{...data.tournament,
      currentMatch:active.id,matchCount:1,matches:[active]}});
    const disconnect = vi.fn();
    let player!: {onmessage?: (event:{data:string}) => void};
    vi.stubGlobal("WebSocket", class {
      close = disconnect;
      onmessage?: (event:{data:string}) => void;
      constructor() { player = this; }
    });
    vi.spyOn(transport,"live").mockResolvedValue({status:"ticket",ticket:"one"});
    const actions: string[] = [];
    vi.stubGlobal("fetch", async (_url:string, init:RequestInit) => {
      actions.push(JSON.parse(String(init.body)).action);
      if (path === "takeover-status" && actions.length === 1) throw new TypeError("lost reply");
      return Response.json({status:"closed"});
    });
    await render(a);
    expect(host.textContent).toContain("選手席の接続");
    const deliver = player.onmessage!;
    expect(deliver).toBeTypeOf("function");
    const pending = deferred<Awaited<ReturnType<typeof transport.management>>>();
    const stale = deferred<typeof data>();
    read.mockReturnValueOnce(stale.promise).mockReturnValue(pending.promise);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    const oldRead = read.mock.calls.at(-1)![0];
    await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "進行を引き取る")!.click());
    if (path === "takeover-status") {
      expect(host.textContent).toContain("操作の結果を確認中です。");
      expect(host.textContent).toContain(active.name + "　募集中");
      expect(host.textContent).not.toContain("閉室しました。");
    }
    await advance(1000);
    expect(actions).toEqual(path === "takeover-status" ? ["takeover","takeover-status"] : ["takeover"]);
    expect(host.textContent).toContain("閉室しました。");
    expect(host.textContent).not.toMatch(/進行を引き取る|青の大会/);
    expect(host.textContent).not.toContain(active.name);
    if (path.startsWith("another")) {
      expect(host.textContent).toContain("選手席の接続");
      expect(clear).not.toHaveBeenCalled();
      expect(disconnect).not.toHaveBeenCalled();
      access.forget();
      return;
    }
    expect(host.textContent).not.toContain("選手席の接続");
    expect(oldRead.aborted).toBe(true);
    expect(access.seat).toBeUndefined();
    expect(clear).toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalled();
    act(() => deliver({data:JSON.stringify({type:"view",view:{...scope,role:"player",phase:"published",
      tournament:tournamentExample,match:active,roster:[],revision:2,noticeVersion:1,viewUntil:expiresAt,
      eraseBy:expiresAt,closesAt:expiresAt,result:{mode:"total",outcome:"white",values:{blue:0,white:789}}}})}));
    expect(host.textContent).not.toContain("白の勝ち");
    expect(SeatAccess.restore(Date.now(),"event")).toBeUndefined();
    await act(async () => pending.resolve({...data,tournament:{...data.tournament,matchCount:1,matches:[
      {...active,status:"closed",closedAt:Date.now(),outcome:"completed",publishedAt:Date.now(),
        result:{mode:"total",outcome:"blue",values:{blue:987,white:123}}}
    ]}}));
    await act(async () => stale.resolve(detail("閉室前の応答")));
    expect(host.textContent).toContain("青の勝ち");
  });

it("waits for the original organizer after reload and never reapplies", async () => {
  sessionStorage.clear();
  const {tournamentId} = scopeExample;
  const expiresAt = Date.now()+60000;
  const pending = SeatAccess.issue(scopeExample,true,expiresAt,crypto.randomUUID(),true,a.userId);
  const check = vi.mocked(transport.tournamentSession).mockResolvedValue(b);
  const perform = vi.spyOn(transport,"perform").mockResolvedValue({
    ...scopeExample,status:"seated",seatNumber:1,seatVersion:2,loginRequired:true,expiresAt,
  });
  const room = vi.spyOn(connection,"useRoom").mockReturnValue(undefined);
  await render(b,0,tournamentId);
  expect(host.textContent).not.toContain("選手席");
  expect(perform).not.toHaveBeenCalled();
  expect(room).not.toHaveBeenCalled();
  check.mockResolvedValue({...a,sessionId:"new"});
  await render(a,0,tournamentId);
  expect(perform).toHaveBeenCalledOnce();
  expect(perform.mock.calls[0][0]).toMatchObject({action:"return",returnProof:pending.applicationProof});
  expect(host.textContent).toContain("選手席の接続");
  expect(SeatAccess.restore(Date.now(),tournamentId)?.applicantId).toBeUndefined();
  sessionStorage.clear();
});

it.each(["denied-info","before-info","after-info","renew-info","logout-info","before-apply","after-apply","renew-apply","late-info",
  "login-required","wrong-user","switch","seated","replaced","closed","immediate","offline","management",
  "reconnected","reconnected-lookup","reconnected-seated","already-closed","retaken","other-match","other-generation",
  "expired","initial","initial-replaced","newer","cancel","renew","lookup","interrupted","takeover-denied"] as const)(
  "handles a late status after application handoff (%s)", async result => {
    const scope = scopeExample;
    const {tournamentId} = scope;
    const data = detail("青の大会");
    const now = Date.now();
    const match = {...matchExample,passcodeRequired:false};
    const active = {...match,id:scope.matchId,status:"open" as const,generation:scope.generation,
      controlGeneration:1,phase:"lobby" as const,version:1,closedAt:null,startDeadline:null,
      outcome:null,reason:null,publishedAt:null,result:null,openedAt:now};
    const read = vi.mocked(transport.management).mockResolvedValue({...data,tournament:{...data.tournament,id:tournamentId,
      currentMatch:active.id,matchCount:1,matches:[active]}});
    const info = {...scope,tournament:tournamentExample,match,noticeVersion:TOURNAMENT_NOTICE_VERSION,startBy:now+60000,
      viewUntil:now+3600000,eraseBy:now+86400000,closesAt:now+120000};
    vi.spyOn(transport,"live").mockResolvedValue({status:"info",info});
    let end!: (cause:connection.Disconnect) => void;
    const link: connection.Link = {clock:new RoomClock(),reconnecting:false,
      view:{...info,role:"director",phase:"lobby",revision:1,roster:[],hostConfirmed:false,canStart:false}};
    vi.spyOn(connection,"useRoom").mockImplementation((access,onEnd) => {
      if (access?.role !== "director") return;
      end = onEnd;
      return link;
    });
    const status = deferred<Awaited<ReturnType<typeof transport.perform>>>();
    const reconnect = result === "reconnected" || result === "reconnected-lookup" || result === "reconnected-seated" || result === "already-closed";
    const original = transport.perform;
    const requests: string[] = [];
    const lookup = result === "lookup" || result === "reconnected-lookup";
    if (lookup) vi.stubGlobal("fetch", async (_url:string, options:RequestInit) => {
      const {action} = JSON.parse(String(options.body));
      requests.push(action);
      if (result === "reconnected-lookup") return Response.json(action === "apply" ?
        {status:"pending",retryMs:250} : await status.promise);
      if (action === "apply") throw new TypeError("lost reply");
      return Response.json({status:"denied",reason:"login-required"});
    });
    const perform = vi.spyOn(transport,"perform").mockImplementation(async (command,signal,checking) => {
      if (command.action === "apply" && lookup) return original(command,signal,checking);
      if (command.action === "takeover") return {...scope,status:"opened",controlGeneration:2};
      if (command.action === "self") return {...scope,status:"admitted",receipt:"receipt"};
      if (command.action === "return") return {...scope,status:"seated",seatNumber:1,seatVersion:2,loginRequired:true,expiresAt:info.viewUntil};
      if (command.action === "apply" && (result === "initial" || result === "initial-replaced" || reconnect)) return status.promise;
      if (command.action === "apply") return new Promise((_,reject) => signal.addEventListener("abort",() => reject(signal.reason)));
      if (command.action === "apply-status") return status.promise;
      throw new Error(command.action);
    });
    const click = (text:string) => act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === text)!.click());
    sessionStorage.clear();
    await render(a,0,tournamentId);
    await click("進行を引き取る");
    const session = vi.mocked(transport.tournamentSession);
    const live = vi.mocked(transport.live);
    const renewed = {...a,sessionId:"renewed"};
    const delayed = deferred<typeof a>();
    if (result === "denied-info") {
      live.mockImplementationOnce(async () => {
        session.mockReturnValue(delayed.promise);
        return {status:"denied",reason:"login-required"};
      });
      await click("自分も打つ");
      expect(live.mock.calls.at(-1)![0].action).toBe("info");
      expect(host.textContent).not.toContain("この画面で進行中");
      expect(host.textContent).not.toContain("青の大会");
      session.mockResolvedValue(a);
      await act(async () => delayed.resolve(a));
      expect(host.textContent).toContain("青の大会");
      expect(host.textContent).not.toContain("この画面で進行中");
      return;
    }
    if (result === "before-info") session.mockResolvedValue(b);
    if (["after-info","renew-info","logout-info","late-info"].includes(result)) {
      live.mockImplementationOnce(async () => {
        if (result === "late-info") session.mockReturnValueOnce(delayed.promise);
        else session.mockResolvedValue(result === "renew-info" ? renewed :
          result === "logout-info" ? {userId:null,sessionId:null} : b);
        return {status:"info",info};
      });
    }
    await click("自分も打つ");
    if (result.endsWith("-info")) {
      if (result === "before-info") expect(live).not.toHaveBeenCalled();
      else expect(live).toHaveBeenCalledOnce();
      if (result === "late-info") {
        session.mockResolvedValue(renewed);
        await act(async () => { window.dispatchEvent(new Event("focus")); });
        await click("進行を引き取る");
        await act(async () => delayed.resolve(b));
        expect(host.textContent).toContain("この画面で進行中");
      } else expect(host.textContent).not.toContain("この画面で進行中");
      expect(host.textContent).not.toContain("申し込む前にご確認ください");
      expect(host.querySelector('input[name="name"]')).toBeNull();
      if (result === "logout-info") expect(host.textContent).toContain("大会を運営するにはログインが必要です");
      if (result === "before-info" || result === "after-info") {
        expect(host.textContent).not.toContain("青の大会");
        expect(host.textContent).toContain("ログイン中のアカウントを確認しています");
      }
      if (result === "renew-info") {
        await click("進行を引き取る");
        await click("自分も打つ");
        expect(host.textContent).toContain("参加を申し込む");
        expect(live).toHaveBeenCalledTimes(2);
      }
      return;
    }
    if (result === "cancel") {
      await click("キャンセル");
      expect(SeatAccess.restore(Date.now(),tournamentId)).toBeUndefined();
      expect(perform.mock.calls.some(([c]) => c.action === "apply")).toBe(false);
      return;
    }
    act(() => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    host.querySelector<HTMLInputElement>('input[name="name"]')!.value = "葵";
    host.querySelector<HTMLSelectElement>('select[name="team"]')!.value = "blue";
    if (result === "before-apply") {
      await render(a,0,tournamentId);
      expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true);
      expect(host.querySelector<HTMLInputElement>('input[name="name"]')!.value).toBe("葵");
      expect(live).toHaveBeenCalledOnce();
      session.mockResolvedValue(b);
    }
    await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})); });
    if (result === "before-apply") {
      expect(perform.mock.calls.some(([c]) => c.action === "apply")).toBe(false);
      expect(host.textContent).not.toContain("参加を申し込む");
      expect(SeatAccess.restore(Date.now(),tournamentId)).toBeUndefined();
      return;
    }
    expect(perform.mock.calls.at(-1)![0].action).toBe("apply");
    const proof = SeatAccess.restore(Date.now(),tournamentId)?.applicationProof;
    expect(proof).toBeTruthy();
    if (reconnect) {
      // Only the reception unmounts. The original application is still in flight.
      const view = link.view;
      link.view = undefined;
      await render(a,0,tournamentId);
      expect(host.textContent).not.toContain("参加を申し込む");
      link.view = view;
      await render(a,0,tournamentId);
      expect(live).toHaveBeenCalledTimes(2);
      expect(host.textContent).toContain("中止して閉室");
      expect(host.textContent).not.toContain("引き取りました");
      if (result === "reconnected-lookup") {
        await advance(250);
        expect(requests).toEqual(["apply","apply-status"]);
      }
      const oldEnd = end;
      const stale = deferred<typeof data>();
      if (result === "reconnected") {
        read.mockReturnValueOnce(stale.promise);
        await act(async () => { window.dispatchEvent(new Event("focus")); });
      }
      const previous = read.mock.calls.at(-1)![0];
      const pending = deferred<Awaited<ReturnType<typeof transport.management>>>();
      read.mockClear().mockReturnValueOnce(pending.promise);
      if (result === "already-closed") await act(async () => oldEnd("closed"));
      await act(async () => status.resolve(result === "reconnected-seated" ?
        {...scope,status:"seated",seatNumber:1,seatVersion:1,loginRequired:true,expiresAt:info.viewUntil} :
        {status:"denied",reason:"replaced"}));
      if (result === "reconnected-seated") {
        expect(host.textContent).toContain("この画面で進行中");
        expect(host.textContent).toContain("選手席の接続");
        expect(read).not.toHaveBeenCalled();
      } else {
        expect(host.textContent).not.toMatch(/この画面で進行中|中止して閉室|進行を引き取る|青の大会/);
        expect(host.textContent?.includes("別の画面が進行を引き取りました。")).toBe(result !== "already-closed");
        if (result === "already-closed") expect(host.textContent).toContain("閉室しました。");
        if (result === "reconnected-lookup") {
          expect(perform.mock.calls.at(-1)![0]).toMatchObject({action:"return",returnProof:proof});
          expect(host.textContent).toContain("選手席の接続");
        } else expect(SeatAccess.restore(Date.now(),tournamentId)).toBeUndefined();
        if (result === "reconnected") {
          expect(previous.aborted).toBe(true);
          await act(async () => stale.resolve(detail("交代前の大会")));
          expect(host.textContent).not.toContain("交代前の大会");
        }
        await act(async () => oldEnd("replaced"));
        expect(read).toHaveBeenCalledOnce();
        expect(read.mock.calls[0][0].aborted).toBe(false);
        await act(async () => pending.resolve({...data,tournament:{...data.tournament,id:tournamentId,
          currentMatch:active.id,matchCount:1,matches:[{...active,controlGeneration:3}]}}));
        expect(host.textContent?.includes("進行を引き取る")).toBe(result !== "already-closed");
      }
      expect(perform.mock.calls.filter(([c]) => c.action === "apply")).toHaveLength(1);
      sessionStorage.clear();
      return;
    }
    if (result === "lookup") {
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(requests).toEqual(["apply","apply-status"]);
      expect(perform.mock.calls.at(-1)![0]).toMatchObject({action:"return",returnProof:proof});
      expect(host.textContent).toContain("選手席の接続");
      sessionStorage.clear();
      return;
    }
    if (result === "initial" || result === "initial-replaced") {
      const replaced = result === "initial-replaced";
      const pending = deferred<Awaited<ReturnType<typeof transport.management>>>();
      if (replaced) read.mockReturnValueOnce(pending.promise);
      await act(async () => status.resolve({status:"denied",reason:replaced ? "replaced" : "login-required"}));
      expect(host.textContent?.includes("別の画面が進行を引き取りました。")).toBe(replaced);
      expect(host.textContent).not.toContain("この画面で進行中");
      expect(SeatAccess.restore(Date.now(),tournamentId)).toBeUndefined();
      expect(perform.mock.calls.at(-1)![0].action).toBe("apply");
      if (replaced) {
        expect(host.textContent).not.toContain("青の大会");
        await act(async () => pending.reject(new transport.ManagementError(404)));
        expect(host.textContent).toContain("この大会の閲覧は終了しました。");
        expect(host.textContent).not.toContain("別の画面が進行を引き取りました。");
      }
      return;
    }
    if (result === "management") {
      const verify = deferred<typeof a>();
      session.mockReturnValueOnce(verify.promise);
      read.mockResolvedValueOnce({...data,tournament:{...data.tournament,id:tournamentId,
        currentMatch:active.id,matchCount:1,matches:[{...active,controlGeneration:3}]}});
      await click("最新の状態を読み直す");
      expect(host.textContent).toContain("別の画面が進行を引き取りました。");
      expect(host.textContent).not.toMatch(/中止して閉室|進行を引き取る|青の大会/);
      expect(perform.mock.calls.at(-1)![0]).toMatchObject({action:"apply-status",returnProof:proof});
      await act(async () => status.resolve({...scope,status:"seated",seatNumber:1,seatVersion:1,loginRequired:true,expiresAt:info.viewUntil}));
      expect(host.textContent).toContain("選手席の接続");
      expect(host.textContent).not.toContain("青の大会");
      await act(async () => verify.resolve(a));
      expect(host.textContent).toContain("青の大会");
      expect(host.textContent).toContain("選手席の接続");
      expect(perform.mock.calls.map(([c]) => c.action)).toEqual(["takeover","self","apply","apply-status"]);
      sessionStorage.clear();
      return;
    }
    if (result === "retaken" || result === "other-match" || result === "other-generation") {
      const next = {...scope,matchId:result === "other-match" ? "next" : scope.matchId,
        generation:scope.generation + Number(result === "other-generation")};
      const controlGeneration = result === "retaken" ? 4 : 2;
      const fresh = {...data,tournament:{...data.tournament,id:tournamentId,currentMatch:next.matchId,matchCount:1,
        matches:[{...active,id:next.matchId,generation:next.generation,controlGeneration:controlGeneration-1}]}};
      read.mockResolvedValue(fresh);
      await act(async () => end("replaced"));
      expect(perform.mock.calls.at(-1)![0]).toMatchObject({action:"apply-status",returnProof:proof});
      const pending = deferred<typeof fresh>();
      read.mockClear().mockReturnValueOnce(pending.promise);
      perform.mockResolvedValueOnce({...next,status:"opened",controlGeneration});
      link.view = {...link.view!,...next};
      await click("進行を引き取る");
      await act(async () => status.resolve({status:"denied",reason:"replaced"}));
      expect(host.textContent).toContain("中止して閉室");
      expect(host.textContent).not.toMatch(/引き取りました|別の画面に権限が移りました/);
      expect(read).toHaveBeenCalledOnce();
      expect(read.mock.calls[0][0].aborted).toBe(false);
      await act(async () => pending.resolve(fresh));
      expect(host.textContent).toContain("この画面で進行中");
      if (result === "retaken") expect(host.textContent).toContain("選手席の接続");
      sessionStorage.clear();
      return;
    }
    await act(async () => end("replaced"));
    expect(perform.mock.calls.at(-1)![0].action).toBe("apply-status");
    expect(host.textContent).not.toContain("参加を申し込む");
    expect(host.textContent).toContain("青の大会");
    if (result === "closed") {
      await act(async () => status.resolve({status:"closed"}));
      expect(SeatAccess.restore(Date.now(),tournamentId)).toBeUndefined();
      expect(host.textContent).toContain("この試合のルームは閉じました。");
      expect(host.textContent).not.toMatch(/別の画面が進行を引き取りました|進行を引き取る|募集中|青の大会/);
      await advance(5000);
      expect(host.textContent).not.toContain("進行を引き取る");
      return;
    }
    const login = deferred<typeof a>();
    const stale = deferred<typeof a>();
    const check = vi.mocked(transport.tournamentSession);
    if (result === "after-apply" || result === "renew-apply") {
      check.mockResolvedValue(result === "renew-apply" ? renewed : b);
      const seated = vi.spyOn(SeatAccess.prototype,"seated");
      await act(async () => status.resolve({...scope,status:"seated",seatNumber:1,seatVersion:1,loginRequired:true,expiresAt:info.viewUntil}));
      if (result === "renew-apply") {
        expect(perform.mock.calls.at(-1)![0]).toMatchObject({action:"return",returnProof:proof});
        expect(host.textContent).toContain("選手席の接続");
        expect(host.textContent).not.toContain("この画面で進行中");
      } else {
        expect(seated).not.toHaveBeenCalled();
        expect(SeatAccess.restore(Date.now(),tournamentId)?.applicationProof).toBe(proof);
      }
      sessionStorage.clear();
      return;
    }
    if (result === "takeover-denied") {
      check.mockReturnValue(login.promise);
      perform.mockResolvedValueOnce({status:"denied",reason:"login-required"});
      await click("進行を引き取る");
      await act(async () => status.resolve({...scope,status:"seated",seatNumber:1,seatVersion:1,loginRequired:true,expiresAt:info.viewUntil}));
      expect(host.textContent).not.toContain("選手席の接続");
      expect(SeatAccess.restore(Date.now(),tournamentId)?.applicationProof).toBe(proof);
      check.mockResolvedValue(a);
      await act(async () => login.resolve(a));
      expect(perform.mock.calls.at(-1)![0]).toMatchObject({action:"return",returnProof:proof});
      expect(host.textContent).toContain("選手席の接続");
      sessionStorage.clear();
      return;
    }
    if (result === "newer" || result === "expired") {
      const newer = result === "newer" ? SeatAccess.issue(scope,true,now+60000,crypto.randomUUID(),true) : undefined;
      await act(async () => status.resolve({status:"denied",reason:newer ? "login-required" : "expired"}));
      expect(SeatAccess.restore(Date.now(),tournamentId)?.applicationProof).toBe(newer?.applicationProof);
      expect(perform.mock.calls.at(-1)![0].action).toBe("apply-status");
      sessionStorage.clear();
      return;
    }
    if (result === "interrupted") {
      check.mockResolvedValue({userId:null,sessionId:null});
      await render(null,1,tournamentId);
      await act(async () => status.resolve({status:"denied",reason:"expired"}));
      check.mockResolvedValue({...a,sessionId:"new"});
      await render(a,1,tournamentId);
      expect(perform.mock.calls.at(-1)![0]).toMatchObject({action:"return",returnProof:proof});
      expect(host.textContent).toContain("選手席の接続");
      sessionStorage.clear();
      return;
    }
    if (result === "renew") {
      check.mockResolvedValue({userId:null,sessionId:null});
      await act(async () => status.resolve({status:"denied",reason:"login-required"}));
      expect(SeatAccess.restore(Date.now(),tournamentId)?.applicationProof).toBe(proof);
      check.mockResolvedValue({...a,sessionId:"new"});
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(perform.mock.calls.at(-1)![0]).toMatchObject({action:"return",returnProof:proof});
      expect(host.textContent).toContain("選手席の接続");
      sessionStorage.clear();
      return;
    }
    if (result === "switch") {
      read.mockResolvedValue(detail("白の大会"));
      check.mockResolvedValue(b);
      await render(b,0,tournamentId);
    } else if (result === "immediate") {
      await click("進行を引き取る");
      expect(host.textContent).toContain("この画面で進行中");
      read.mockResolvedValue(detail("再確認後の大会"));
    } else if (result === "offline") {
      await act(async () => status.reject(new TypeError("offline")));
      expect(host.textContent).toContain("青の大会");
      expect(host.textContent).toContain("通信が途切れました");
      sessionStorage.clear();
      return;
    } else if (result === "login-required" || result === "wrong-user") {
      check.mockReturnValue(stale.promise);
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      check.mockReturnValue(login.promise);
    }
    await act(async () => status.resolve(result === "seated" ?
      {...scope,status:"seated",seatNumber:1,seatVersion:1,loginRequired:true,expiresAt:info.viewUntil} :
      {status:"denied",reason:result === "switch" || result === "immediate" ? "wrong-user" : result}));
    if (result === "switch") expect(host.textContent).toContain("白の大会");
    else if (result === "immediate") {
      expect(host.textContent).not.toContain("この画面で進行中");
      expect(host.textContent).toContain("再確認後の大会");
    }
    else if (result === "seated" || result === "replaced") {
      expect(host.textContent).toContain("青の大会");
      if (result === "seated") expect(host.textContent).toContain("選手席の接続");
    } else {
      await act(async () => stale.resolve(a));
      expect(host.textContent).not.toContain("青の大会");
      expect(host.textContent).not.toContain("進行を引き取る");
      read.mockResolvedValue(detail("再確認後の大会"));
      await act(async () => login.resolve(a));
      expect(host.textContent).toContain("再確認後の大会");
    }
    if (result === "login-required" || result === "wrong-user" || result === "replaced") {
      expect(perform.mock.calls.at(-1)![0]).toMatchObject({action:"return",returnProof:proof});
      expect(perform.mock.calls.filter(([c]) => c.action === "apply")).toHaveLength(1);
      expect(host.textContent).toContain("選手席の接続");
    }
    sessionStorage.clear();
  });

it.each(["closed","newer","login-required"])("distinguishes closure from login loss on return (%s)", async reason => {
  sessionStorage.clear();
  const {tournamentId} = scopeExample;
  SeatAccess.issue(scopeExample,true,Date.now()+60000,crypto.randomUUID(),true,a.userId);
  const reply = deferred<Awaited<ReturnType<typeof transport.perform>>>();
  const perform = vi.spyOn(transport,"perform").mockReturnValue(reply.promise);
  await render(a,0,tournamentId);
  expect(perform.mock.calls[0][0].action).toBe("return");
  expect(host.textContent).toContain("青の大会");
  vi.mocked(transport.tournamentSession).mockReturnValue(deferred<typeof a>().promise);
  const newer = reason === "newer" ? SeatAccess.issue({...scopeExample,generation:scopeExample.generation+1},
    true,Date.now()+60000,crypto.randomUUID(),true,a.userId) : undefined;
  await act(async () => reply.resolve(reason === "login-required" ? {status:"denied",reason} : {status:"closed"}));
  if (reason === "login-required") {
    expect(host.textContent).toContain("ログインが必要");
    expect(SeatAccess.restore(Date.now(),tournamentId)?.applicationProof).toBeDefined();
  } else {
    expect(host.textContent).toContain("青の大会");
    expect(SeatAccess.restore(Date.now(),tournamentId)?.applicationProof).toBe(newer?.applicationProof);
  }
  sessionStorage.clear();
});

it("keeps the solo relay comparison paused through sign-out and a verified seat return", async () => {
  const start = Date.now() - 10000;
  const expiresAt = start + 600000;
  const seated = { ...scopeExample, status:"seated" as const, seatNumber:1, seatVersion:1, loginRequired:true, expiresAt };
  const access = SeatAccess.issue(scopeExample,true,expiresAt,crypto.randomUUID());
  expect(access.seated(seated,a)).toBe(true);
  class Socket {
    static OPEN = 1;
    readyState = 1;
    close = vi.fn();
    send = vi.fn();
    onopen!: () => void;
    onmessage!: (event:{data:string}) => void;
    constructor() { sockets.push(this); }
    receive(message:unknown) { this.onmessage({data:JSON.stringify(message)}); }
    show(ms:number, second:number, sequence = 1) {
      if (sequence === 1) this.onopen();
      this.receive({type:"state", sequence, now:start+ms, view:{
        ...scopeExample, tournament:tournamentExample, role:"player", phase:"playing",
        match:{...matchExample,config:{mode:"relay",teamSize:2,teamCount:2,signupMinutes:5}},
        revision:1,noticeVersion:1,hostConfirmed:true,canStart:false,startBy:start,
        viewUntil:expiresAt,eraseBy:expiresAt,closesAt:expiresAt,
        roster:[{seatNumber:1,name:"葵",team:"blue",leg:2,confirmed:true,connected:true,self:true,organizer:false}],
        race:{firstStartsAt:start,leg:1,watch:{results:[],rows:[],board:{
          phase:"live",leg:1,second,values:{blue:120,white:100},leader:"blue",gap:20,
        }}},
      }});
    }
  }
  const sockets: Socket[] = [];
  vi.stubGlobal("WebSocket", Socket);
  vi.spyOn(transport,"live").mockResolvedValue({status:"ticket",ticket:"one"});
  const pending = deferred<typeof seated>();
  vi.spyOn(transport,"perform").mockReturnValue(pending.promise);
  await act(async () => root.render(createElement(PlayerArea,{access,parentId:a.userId,onEnd:vi.fn()})));
  act(() => sockets[0].show(10000,10));
  expect(host.textContent).toContain("20点リード");
  vi.mocked(transport.tournamentSession).mockResolvedValue({...a,sessionId:"new"});
  await act(async () => sockets[0].receive({type:"signed-out"}));
  expect(host.textContent).toContain("元の選手席に戻る");
  expect(host.textContent).not.toContain("20点リード");
  await advance(20400);
  expect(host.textContent).toContain("元の選手席に戻る");
  await act(async () => host.querySelector("button")!.click());
  expect(host.textContent).toContain("復帰待ち");
  expect(sockets).toHaveLength(1);
  await act(async () => pending.resolve({...seated,seatVersion:2}));
  act(() => sockets[1].show(30400,28));
  expect(host.textContent).not.toContain("20点リード");
  act(() => sockets[1].show(30400,29,2));
  expect(host.textContent).toContain("20点リード");
  access.forget();
});
