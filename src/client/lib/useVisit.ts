import { useCallback, useEffect, useRef } from "react";
import type { DemoStage, VisitPage } from "../../shared/traffic";
import { beginVisit } from "./traffic";

// Each topic has its own keyed mount. Keep one visit across retries, tab
// visibility changes and React Strict Mode's effect replay.
export function useVisit(page: VisitPage | null) {
  const visit = useRef<ReturnType<typeof beginVisit> | null>(null);
  useEffect(() => {
    if (!page) return;
    const whenVisible = () => {
      if (document.visibilityState === "visible") visit.current ??= beginVisit(page);
    };
    whenVisible();
    document.addEventListener("visibilitychange", whenVisible);
    return () => document.removeEventListener("visibilitychange", whenVisible);
  }, [page]);

  return useCallback((stage: DemoStage) => visit.current?.(stage), []);
}
