import { useCallback, useEffect, useState } from "react";
import { trainingVersion } from "virtual:training-course";

// The loaded course lives for the lifetime of this document, including SPA
// navigation between rooms. A confirmed change requires a new document.
let outdated = false;
let request: Promise<void> | undefined;

async function checkVersion() {
  try {
    const response = await fetch("/api/training/version", {
      cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
      redirect: "error", signal: AbortSignal.timeout(2000),
    });
    if (response.ok) {
      const { version } = await response.json() as { version?: string };
      if (typeof version === "string" && /^[0-9a-f]{64}$/.test(version) && version !== trainingVersion) outdated = true;
    }
  } catch { /* Offline practice remains available until a change is confirmed. */ }
}

export function useCourseVersion() {
  const [reload, setReload] = useState(outdated);
  const check = useCallback(async () => {
    if (!outdated) {
      request ??= checkVersion().finally(() => { request = undefined; });
      await request;
    }
    if (outdated) setReload(true);
    return !outdated;
  }, []);
  useEffect(() => {
    const refresh = () => { if (!document.hidden) void check(); };
    const events = new AbortController();
    const { signal } = events;
    document.addEventListener("visibilitychange", refresh, { signal });
    for (const event of ["pageshow", "focus", "online"]) window.addEventListener(event, refresh, { signal });
    refresh();
    return () => events.abort();
  }, [check]);
  return { reload, check };
}
