import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { TournamentSession } from "../../shared/tournament";
import { sameLogin, tournamentSession } from "./transport";

export type CreationCheck = { sent?: boolean; recovery?: Promise<TournamentSession | undefined> };
export const anonymous = { userId: null, sessionId: null };
const changed = "dakenbu-session-changed";

export function reportSessionChange() {
  window.dispatchEvent(new Event(changed));
}

// A session ID is only a change detector. The worker validates the cookie
// (including revocation) for every privileged operation and connection.
export function useTournamentSession(enabled: boolean, parentId?: string | null, signOutRevision = 0, role: "player" | "organizer" = "organizer") {
  // Undefined is an inconclusive check. Only a confirmed sign-out (null)
  // or a known account can supersede the last parent identification.
  const parent = useRef(parentId);
  // A sign-out already present when the seat mounts can predate admission
  // (login in another tab) or history restoration. Start with a fresh check.
  const consumed = useRef(role === "player" && parentId === null ? signOutRevision : undefined);
  const [switching, setSwitching] = useState(false);
  const [session, setSession] = useState<TournamentSession>();
  const [failed, setFailed] = useState(false);
  const [suspended, setSuspended] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  // null indicates a failed check. The next success must refresh the
  // navbar too, in case the account changed during the interruption.
  const current = useRef<TournamentSession | null | undefined>(undefined);
  // Repeated reports of one login share an opaque marker, never a session ID.
  // Only a pending creation may span logins of one continuous account.
  const [creator, setCreator] = useState(() => Symbol());
  const account = useRef({id: null as string | null, token: creator});
  const changeAccount = useCallback((id: string | null) => {
    if (role !== "organizer" || account.current.id === id) return;
    account.current = {id, token: Symbol()};
    setCreator(account.current.token);
  }, [role]);
  const update = useRef<symbol | undefined>(undefined);
  const active = useRef<AbortController | undefined>(undefined);
  const pollNumber = useRef(0);
  const confirmedPoll = useRef(0);
  const overlapping = useRef<{
    poll: AbortController; expected: TournamentSession; creation: CreationCheck; signal: AbortSignal;
  } | undefined>(undefined);
  const pageHidden = useRef(false);
  const apply = useCallback((next?: TournamentSession) => {
    const before = current.current;
    setSuspended(false);
    setSwitching(false);
    setFailed(false);
    setInterrupted(false);
    const mismatch = next?.userId && parent.current && next.userId !== parent.current;
    changeAccount(next?.userId ?? null);
    const repeated = next && before && sameLogin(before, next);
    if (!repeated) {
      current.current = next;
      update.current = Symbol();
      setSession(next);
    }
    // A restored player can confirm login before an older signed-out
    // response reaches the parent. Supersede that request once per login.
    const playerLogin = role === "player" && next?.userId && parent.current == null;
    // Only a known account mismatch needs a retry on an unchanged poll.
    if (next && (mismatch || (!repeated && (before !== undefined || playerLogin)))) {
      window.dispatchEvent(new CustomEvent(changed, { detail: update.current }));
    }
  }, [role, changeAccount]);
  const unavailable = useCallback(() => {
    // A failed transport is not a logout. It never authorizes a new
    // operation or a management view. Existing input keeps its independently
    // authenticated player connection during the brief retries below.
    active.current?.abort();
    current.current = null;
    setFailed(true);
  }, []);
  const logout = useCallback(() => {
    active.current?.abort();
    apply(anonymous);
  }, [apply]);
  const suspend = useCallback(() => {
    flushSync(() => {
      current.current = null;
      setSuspended(true);
    });
  }, []);
  const check = useCallback(async function run(): Promise<TournamentSession | undefined> {
    if (pageHidden.current) return;
    active.current?.abort();
    const operation = new AbortController();
    active.current = operation;
    const number = ++pollNumber.current;
    try {
      // Give a renewed confirmation its own identity even for a cached response.
      const data = {...await tournamentSession(operation.signal)};
      if (operation.signal.aborted) return;
      // An older anonymous poll must retire the list, but cannot settle
      // a newer preflight. Share its single recovery budget with list 401.
      const pending = overlapping.current;
      if (data.userId === null && pending?.poll === operation && !pending.signal.aborted &&
          current.current === pending.expected && !pending.creation.recovery) {
        suspend();
        pending.creation.recovery = run().then(login =>
          login && login.userId === pending.expected.userId && !sameLogin(login, pending.expected) ? login : undefined);
        return pending.creation.recovery;
      }
      confirmedPoll.current = number;
      apply(data);
      return data;
    } catch {
      if (!operation.signal.aborted) unavailable();
    } finally {
      if (active.current === operation) active.current = undefined;
    }
  }, [apply, unavailable, suspend]);
  const invalidateLogin = useCallback((expected: TournamentSession) => {
    // A failed poll leaves the same owner mounted. A different login may
    // already be known before React unmounts the previous owner.
    const latest = current.current;
    if (latest === undefined || (latest && !sameLogin(latest, expected))) return;
    // Even an immediate confirmation must mount fresh management and controls.
    flushSync(logout);
    void check();
  }, [logout, check]);
  const suspendLogin = useCallback((expected: TournamentSession) => {
    if (current.current !== expected) return;
    // Preserve the player socket for a matching confirmation, but retire
    // the login immediately, including independent checks already in flight.
    suspend();
    return check();
  }, [check, suspend]);
  // A normal check can take longer than the poll interval. Only explicit
  // checks (including account switches) supersede a live request.
  const checkIfIdle = useCallback(() => {
    if (!active.current || active.current.signal.aborted) void check();
  }, [check]);
  // Consume a confirmed sign-out once. A later tournament check may
  // establish a new login before the navbar catches up. Do not echo the
  // parent's own result back as another refresh request.
  useLayoutEffect(() => {
    if (!enabled || parentId !== null) return;
    if (role === "player" && parent.current === null && consumed.current === signOutRevision) return;
    consumed.current = signOutRevision;
    parent.current = null;
    active.current?.abort();
    current.current = undefined;
    apply(anonymous);
  }, [enabled, parentId, signOutRevision, apply, role]);
  useLayoutEffect(() => {
    if (!enabled || !parentId || parentId === parent.current) return;
    parent.current = parentId;
    // The tournament can have learned of this login first. Otherwise
    // invalidate even an in-flight check that started before the switch.
    if (session?.userId === parentId && !switching) return;
    current.current = undefined;
    changeAccount(null);
    setSwitching(true);
    void check();
  }, [enabled, parentId, session, switching, check, changeAccount]);
  useLayoutEffect(() => {
    if (!enabled) return;
    const hide = () => {
      pageHidden.current = true;
      active.current?.abort();
      // Drop control and suspend the combined seat before the page freezes.
      // Otherwise a fast same-login check can reuse both stopped rooms.
      // Invited seats already remount under the join page's restoration key.
      if (role === "organizer") flushSync(() => apply());
      else apply();
    };
    const storage = (event: StorageEvent) => {
      if (event.key === "dakenbu_logout") logout();
    };
    const focus = () => { if (!document.hidden) checkIfIdle(); };
    const show = (event: PageTransitionEvent) => {
      pageHidden.current = false;
      if (event.persisted) focus();
    };
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    window.addEventListener("storage", storage);
    window.addEventListener("dakenbu-logout", logout);
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    return () => {
      active.current?.abort();
      pageHidden.current = false;
      current.current = undefined;
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      window.removeEventListener("storage", storage);
      window.removeEventListener("dakenbu-logout", logout);
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
    };
  }, [enabled, checkIfIdle, apply, logout, role]);
  useEffect(() => {
    if (!enabled) return;
    checkIfIdle();
    const interval = setInterval(() => { if (!document.hidden) checkIfIdle(); }, 10000);
    return () => clearInterval(interval);
  }, [enabled, checkIfIdle]);
  useEffect(() => {
    if (!enabled || !failed || !session?.userId) return;
    const first = setTimeout(checkIfIdle, 1000);
    const second = setTimeout(checkIfIdle, 3000);
    const stop = setTimeout(() => setInterrupted(true), 5000);
    return () => {
      clearTimeout(first);
      clearTimeout(second);
      clearTimeout(stop);
    };
  }, [enabled, failed, session, checkIfIdle]);
  const confirm = useCallback(async (expected: TournamentSession, signal: AbortSignal, creation?: CreationCheck) => {
    if (current.current !== expected || signal.aborted) return;
    const started = pollNumber.current;
    const preflight = creation?.sent ? undefined : creation;
    const previous = active.current;
    if (previous && preflight) overlapping.current = {poll:previous, expected, creation:preflight, signal};
    let next: TournamentSession;
    try {
      next = await tournamentSession(signal);
    } catch {
      if (!signal.aborted && current.current === expected) unavailable();
      return;
    } finally {
      if (overlapping.current?.signal === signal) overlapping.current = undefined;
    }
    if (creation?.recovery) await creation.recovery;
    if (signal.aborted) return;
    // A newer poll takes precedence. Never install a delayed login over it.
    if (current.current !== expected) {
      const latest = current.current;
      if (preflight && next.userId === null && confirmedPoll.current > started &&
          latest && latest.userId === expected.userId && !sameLogin(expected, latest)) return latest;
      return next.userId === latest?.userId ? latest : undefined;
    }
    if (sameLogin(expected, next)) return expected;
    active.current?.abort();
    apply({...next});
    return current.current;
  }, [apply, unavailable]);
  const verify = useCallback(async (expected: TournamentSession, signal: AbortSignal) =>
    await confirm(expected, signal) === expected && current.current === expected && !signal.aborted, [confirm]);
  const currentCreator = useCallback((id: string) => {
    const latest = current.current;
    if (creator === account.current.token && account.current.id === id && latest?.userId === id) return latest;
  }, [creator]);
  const verifyCreator = useCallback(async (id: string, signal: AbortSignal, creation: CreationCheck = {}) => {
    if (creation?.recovery && !await creation.recovery) return;
    const latest = currentCreator(id);
    if (!latest || signal.aborted) return;
    const confirmed = await confirm(latest, signal, creation);
    if (creation?.recovery && !await creation.recovery) return;
    if (confirmed?.userId === id && !signal.aborted) return currentCreator(id);
  }, [currentCreator, confirm]);
  const isCurrent = useCallback((expected: TournamentSession) => current.current === expected, []);
  const known = parentId ?? parent.current;
  const mismatch = switching || !!(known && session?.userId && known !== session.userId);
  const ownerKey = !mismatch && session?.userId && session.sessionId ? session.userId + "/" + session.sessionId : undefined;
  const continuing = !suspended && !mismatch && failed && !interrupted && session?.userId ? session : undefined;
  const changedAccount = parentId && parentId !== parent.current ? parentId :
    mismatch && !switching && !failed ? session?.userId : undefined;
  return { creator, verifyCreator, currentCreator, mismatch, changedAccount, isCurrent, session: suspended || failed || mismatch ? undefined : session, suspendLogin, suspended, interrupted, continuing, ownerKey, failed, check, verify, logout, invalidateLogin };
}
export type Identity = ReturnType<typeof useTournamentSession>;
