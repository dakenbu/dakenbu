import { useCallback, useLayoutEffect, useRef } from "react";
import { CAMPAIGN_CODE } from "../../shared/traffic";
import { BOT_AGENT, ENDURANCE_PACKS, MINUTES, type Placement, type UsagePage, type UsagePost } from "../../shared/usage";
import { navigatedWithinSite } from "./router";
import { deviceGroup, sourceGroup } from "./traffic";

export const hasUsage = () => import.meta.env.ANONYMOUS_USAGE === "1";

function allowed() {
  try {
    const browser = navigator as Navigator & { globalPrivacyControl?: boolean };
    return hasUsage() && /^https?:$/.test(location.protocol) && browser.onLine !== false &&
      browser.doNotTrack !== "1" && !browser.globalPrivacyControl && !BOT_AGENT.test(browser.userAgent);
  } catch { return false; }
}

async function post(data: UsagePost): Promise<string | undefined> {
  try {
    // Keep this build-time check at the network boundary too, so the
    // standalone bundle can eliminate the entire request.
    if (!import.meta.env.ANONYMOUS_USAGE || !allowed()) return;
    const response = await fetch("/api/usage", {
      method: "POST", credentials: "omit", referrerPolicy: "no-referrer",
      mode: "same-origin", redirect: "error", keepalive: true,
      headers: { "Content-Type": "application/json", "X-Usage": "1" },
      body: JSON.stringify(data),
    });
    if (response.status === 201) {
      const { id } = await response.json();
      if (typeof id === "string" && /^[0-9a-f-]{36}$/.test(id)) return id;
    }
  } catch { /* No queue or retry. The action has already succeeded. */ }
}

// Remove even an invalid or duplicate parameter, including on opt-out.
function takeCode() {
  const url = new URL(location.href);
  const codes = url.searchParams.getAll("via");
  if (!codes.length) return;
  url.searchParams.delete("via");
  history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  if (codes.length === 1 && CAMPAIGN_CODE.test(codes[0])) return codes[0];
}

type Stage = "created" | "start" | "finish";
export type AdvanceUsage = (stage: Stage, item?: string, minutes?: number) => void;
const ignore: AdvanceUsage = () => {};

export function beginUsage(page: UsagePage): AdvanceUsage {
  try {
    if (!hasUsage()) return ignore;
    if (page === "live" && !/^\/live\/?$/.test(location.pathname)) return ignore;
    const via = page === "live" ? takeCode() : undefined;
    if (!allowed()) return ignore;
    const pending = post(page === "live" ? {
      event: "view", page, via, device: deviceGroup(navigator.userAgent, navigator.maxTouchPoints),
      source: navigatedWithinSite() ? "internal" : sourceGroup(document.referrer, location.origin),
    } : { event: "view", page });
    let first: { item: string; minutes?: number } | undefined;
    let done = false;
    return (event, item, minutes) => {
      if (done || page === "library") return;
      if (!allowed()) { done = true; return; }
      if (page === "live") {
        if (event !== "created") return;
        done = true;
        void pending.then(id => id && post({ event, id }));
        return;
      }
      if (event === "created" || (event === "start" && first)) return;
      if (!first) {
        if (!item || (page === "endurance" && (!ENDURANCE_PACKS.some(p => p === item) || !MINUTES.some(m => m === minutes)))) {
          done = true;
          return;
        }
        first = page === "endurance" ? { item, minutes } : { item };
      }
      done = event === "finish";
      const choice = first;
      void pending.then(id => id && post({ event, id, page, ...choice }));
    };
  } catch { return ignore; }
}

// One first-visible display per key. Keep the handle when showing results
// or retrying the same item. Returning to the list clears the lesson key.
export function useUsage(page: UsagePage | null, key = "", ready = true): AdvanceUsage {
  const current = useRef<{ page: UsagePage; key: string; advance: AdvanceUsage } | undefined>(undefined);
  useLayoutEffect(() => {
    if (current.current?.page !== page || current.current?.key !== key) current.current = undefined;
    if (!page || !ready || current.current || !hasUsage()) return;
    const visible = () => {
      if (document.visibilityState !== "visible" || current.current) return;
      current.current = { page, key, advance: beginUsage(page) };
      document.removeEventListener("visibilitychange", visible);
    };
    document.addEventListener("visibilitychange", visible);
    visible();
    return () => document.removeEventListener("visibilitychange", visible);
  }, [page, key, ready]);
  return useCallback((...args) => current.current?.advance(...args), []);
}

// This ref belongs to the invite page, not the result card which remounts
// after every round. No view ID or invite information accompanies a click.
export function useRegistrationClicks() {
  const seen = useRef(new Set<Placement>());
  return useCallback((placement: Placement) => {
    if (seen.current.has(placement)) return;
    seen.current.add(placement);
    void post({ event: "click", placement });
  }, []);
}
