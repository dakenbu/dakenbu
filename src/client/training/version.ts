import { useEffect, useSyncExternalStore } from "react";
import { trainingVersion } from "virtual:training-course";

const fields = ["version", "kanaVersion"] as const;
type Field = typeof fields[number];
const courses = new Map<Field, (value: string) => void>();
// Two distinct responses before a lazy import prove that at least one
// differs from the local version, regardless of arrival order.
const observed = new Map<Field, string | null>();

// One sticky flag per loaded course for the lifetime of this document.
// A cancelled start can still discover an update for a later visit.
export function courseVersion(field: Field, loaded: string) {
  // The other mode may have got a response before this lazy module loaded.
  let outdated = observed.has(field) && observed.get(field) !== loaded;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const snapshot = () => outdated;
  courses.set(field, version => {
    if (!outdated && version !== loaded) {
      outdated = true;
      for (const listener of listeners) listener();
    }
  });

  async function check() {
    if (outdated) return false;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 2000);
    try {
      const response = await fetch("/api/training/version", {
        cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
        redirect: "error", signal: controller.signal,
      });
      if (response.ok) {
        const data = await response.json();
        if (!controller.signal.aborted) for (const name of fields) {
          const value = data?.[name];
          if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) continue;
          const prior = observed.get(name);
          observed.set(name, prior === undefined || prior === value ? value : null);
          courses.get(name)?.(value);
        }
      }
    } catch { /* Offline practice remains available until a change is confirmed. */ }
    finally { window.clearTimeout(timeout); }
    return !outdated;
  }

  return function useVersion(onList = true, enabled = true) {
    const reload = useSyncExternalStore(subscribe, snapshot, snapshot);
    useEffect(() => {
      if (!enabled) return;
      const refresh = () => { if (!document.hidden) void check(); };
      const events = new AbortController();
      const { signal } = events;
      document.addEventListener("visibilitychange", refresh, { signal });
      for (const event of ["pageshow", "focus", "online"]) window.addEventListener(event, refresh, { signal });
      if (onList) refresh();
      return () => events.abort();
    }, [onList, enabled]);
    return { reload, check, outdated: snapshot };
  };
}

export const useCourseVersion = courseVersion("version", trainingVersion);
