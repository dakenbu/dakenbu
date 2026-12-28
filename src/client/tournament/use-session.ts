import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TournamentSession } from "../../shared/tournament";
import { sameLogin, tournamentSession } from "./transport";

export const anonymous = { userId: null, sessionId: null };
const changed = "dakenbu-session-changed";

export function reportSessionChange() {
  window.dispatchEvent(new Event(changed));
}

// A session ID is only a change detector. The worker validates the cookie
// (including revocation) for every privileged operation and connection.
export function useTournamentSession(enabled: boolean) {
  const [session, setSession] = useState<TournamentSession>();
  const [failed, setFailed] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  // null indicates a failed check. The next success must refresh the
  // navbar too, in case the account changed during the interruption.
  const current = useRef<TournamentSession | null | undefined>(undefined);
  const active = useRef<AbortController | undefined>(undefined);
  const apply = useCallback((next?: TournamentSession) => {
    const before = current.current;
    setFailed(false);
    setInterrupted(false);
    if (next && before && sameLogin(before, next)) return;
    current.current = next;
    setSession(next);
    if (next && before !== undefined) reportSessionChange();
  }, []);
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
  const check = useCallback(async () => {
    active.current?.abort();
    const operation = new AbortController();
    active.current = operation;
    try {
      const data = await tournamentSession(operation.signal);
      if (operation.signal.aborted) return;
      apply(data);
      return data;
    } catch {
      if (!operation.signal.aborted) unavailable();
    }
  }, [apply, unavailable]);
  useLayoutEffect(() => {
    if (!enabled) return;
    const hide = () => { active.current?.abort(); apply(); };
    const storage = (event: StorageEvent) => {
      if (event.key === "dakenbu_logout") logout();
    };
    const focus = () => { if (document.visibilityState !== "hidden") void check(); };
    const show = (event: PageTransitionEvent) => { if (event.persisted) focus(); };
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    window.addEventListener("storage", storage);
    window.addEventListener("dakenbu-logout", logout);
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    return () => {
      active.current?.abort();
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      window.removeEventListener("storage", storage);
      window.removeEventListener("dakenbu-logout", logout);
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
    };
  }, [enabled, check, apply, logout]);
  useEffect(() => {
    if (!enabled) return;
    void check();
    const interval = setInterval(() => { if (!document.hidden) void check(); }, 10000);
    return () => clearInterval(interval);
  }, [enabled, check]);
  useEffect(() => {
    if (!enabled || !failed || !session?.userId) return;
    const retry = () => void check();
    const first = setTimeout(retry, 1000);
    const second = setTimeout(retry, 3000);
    const stop = setTimeout(() => setInterrupted(true), 5000);
    return () => {
      clearTimeout(first);
      clearTimeout(second);
      clearTimeout(stop);
    };
  }, [enabled, failed, session, check]);
  const verify = useCallback(async (expected: TournamentSession, signal: AbortSignal) => {
    if (current.current !== expected) return false;
    let next: TournamentSession;
    try {
      next = await tournamentSession(signal);
    } catch {
      if (!signal.aborted && current.current === expected) unavailable();
      return false;
    }
    if (signal.aborted || current.current !== expected) return false;
    if (sameLogin(expected, next)) return true;
    active.current?.abort();
    apply(next);
    return false;
  }, [apply, unavailable]);
  const ownerKey = session?.userId && session.sessionId ? session.userId + "/" + session.sessionId : undefined;
  const continuing = failed && !interrupted && session?.userId ? session : undefined;
  return { session: failed ? undefined : session, continuing, ownerKey, failed, check, verify, logout };
}
export type Identity = ReturnType<typeof useTournamentSession>;
