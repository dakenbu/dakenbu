import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { RELAY_HANDOFF, RELAY_LEAD } from "../../shared/relay";
import { clearDismissalLater, dismissals, storedDismissal, noticeKey, noticeSeconds, type RunnerNotice } from "./relay-notice";
import { TeamLabel } from "./TeamLabel";
import "./relay-notice.css";

type Props = { owner: object; runner: RunnerNotice };
type Memory = { key: string; small: boolean; origin?: DOMRect };
// The watch and typing trees may unmount separately at handoff. Keep only
// geometry and dismissal for the current page's session or tournament turn.
const pages = new WeakMap<object, Memory>();

// Only the race and scheduled slot identify a dismissal across tabs.
// Keep the page-local flag even if browser storage is unavailable.
function rememberDismissal(owner: object, key: string) {
  dismissals.get(owner)?.publish(key);
  const slot = "relay-notice:" + key;
  // A duplicate inherits session storage even if the opener closes before
  // the transfer. Either store can fail independently.
  for (const store of ["localStorage", "sessionStorage"] as const) try {
    const storage = window[store];
    try { storage.setItem(slot, "1"); }
    catch {
      // A duplicate may already have copied session storage before close.
      if (store !== "localStorage") continue;
      storage.setItem(slot, "1");
    }
  } catch { /* try the other store */ }
  clearDismissalLater(key);
}

function memory({ owner, runner }: Props): Memory {
  const key = noticeKey(runner);
  const state = pages.get(owner);
  const current = state?.key === key ? state : { key, small: false };
  if (current.small) return current;
  if ((dismissals.get(owner)?.slots.get(key) ?? 0) > performance.now()) return { key, small: true };
  if (storedDismissal(key)) return { key, small: true };
  return current;
}
const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function move(node: HTMLElement, from: DOMRect, duration: number, panel = false) {
  if (!node.animate || reduceMotion()) return;
  const to = node.getBoundingClientRect();
  if (!to.height || !to.width || !from.height || !from.width) return;
  const x = from.left - to.left + (from.width - to.width) / 2;
  const y = from.top - to.top + (from.height - to.height) / 2;
  const sy = from.height / to.height;
  const sx = panel ? from.width / to.width : sy;
  return node.animate([
    { transform: `translate(${x}px,${y}px) scale(${sx},${sy})` },
    { transform: "none" },
  ], { duration, easing: "cubic-bezier(.22,.75,.22,1)" });
}

function Panel({ owner, runner, seconds, compact }: Props & { seconds: number; compact: boolean }) {
  const [state] = useState<Memory>(() => memory({owner, runner}));
  const [small, shrink] = useState(state.small || compact);
  const panel = useRef<HTMLDivElement>(null);
  const digit = useRef<HTMLElement>(null);
  const before = useRef<DOMRect[]>([]);
  const parts = () => Array.from(panel.current!.querySelectorAll<HTMLElement>("[data-move]"));
  const close = () => {
    if (state.small) return;
    state.small = true;
    rememberDismissal(owner, state.key);
    before.current = parts().map(node => node.getBoundingClientRect());
    shrink(true);
  };
  useLayoutEffect(() => {
    pages.set(owner, state);
    const shared = dismissals.get(owner);
    if (state.small) {
      // A duplicate can inherit the bar after its opener has already closed.
      if (shared && !shared.slots.has(state.key)) shared.publish(state.key);
      clearDismissalLater(state.key);
    }
    // A mount and even the first rAF can both precede the first paint.
    let painted = false;
    let task: number | undefined;
    const frame = window.requestAnimationFrame?.(() => {
      if (!document.hidden) task = window.setTimeout(() => { painted = true; }, 0);
    });
    const number = digit.current!;
    if (shared) shared.changed = key => {
      if (key === state.key) {
        state.small = true;
        shrink(true);
      }
    };
    return () => {
      if (shared) shared.changed = undefined;
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      window.clearTimeout(task);
      if (painted) state.origin = number.getBoundingClientRect();
    };
  }, [owner, state]);
  useLayoutEffect(() => {
    if (small) {
      const rects = before.current;
      if (rects.length) parts().forEach((node, i) => move(node, rects[i], 370, i === 0));
      before.current = [];
      return;
    }
    const escape = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (event.key !== "Escape" && !(event.repeat && event.key === "Enter")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) close();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [small]);
  const { team, leg, teamSize, name } = runner;
  return createPortal(<div data-relay-notice={small ? "bar" : "full"} className="relay-notice">
    <div ref={panel} className="relay-notice-panel">
      <div data-move="" className="relay-notice-paper" aria-hidden/>
      <div data-move="" className="relay-notice-copy">
        <p><TeamLabel team={team}/> 第{leg}区{leg === teamSize && "（アンカー）"}　<bdi>{name}</bdi></p>
        <h2>{leg === 1 ? "あなたがトップバッターです" : "次はあなたの番です"}</h2>
      </div>
      <p data-move="" className="relay-notice-time">打鍵開始まで
        <span><b ref={digit} data-relay-seconds="" className="font-mono">{seconds}</b>秒</span>
      </p>
      {!small && <button autoFocus type="button" className="btn-keycap-light min-h-11 px-6 font-bold" onClick={close}>× 閉じる</button>}
    </div>
  </div>, document.body);
}

export function WaitingNotice({ now, ...props }: Props & { now: () => number }) {
  // A clock correction can leave ms unchanged when the timer fires.
  const [tick, update] = useState(0);
  useLayoutEffect(() => {
    const refresh = () => update(n => n + 1);
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, []);
  const ms = document.hidden ? 0 : props.runner.startsAt - now();
  const seconds = noticeSeconds(ms);
  useLayoutEffect(() => {
    if (!(ms > RELAY_HANDOFF)) return;
    const timer = window.setTimeout(() => update(n => n + 1),
      Math.ceil(seconds ? ms - (seconds - 1) * 1000 : ms - RELAY_LEAD));
    // Watch clock corrections near the opening boundary and during the
    // preview only. Keep the timeout for throttled or missing frames.
    let frame: number | undefined;
    const check = () => {
      if (noticeSeconds(props.runner.startsAt - now()) !== seconds) {
        flushSync(() => update(n => n + 1));
      } else frame = window.requestAnimationFrame(check);
    };
    const arm = () => { frame = window.requestAnimationFrame?.(check); };
    const early = ms - RELAY_LEAD - 1000;
    const wake = early > 0 ? window.setTimeout(arm, early) : undefined;
    if (early <= 0) arm();
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(wake);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [ms, tick, now, props.runner.startsAt]);
  // Only a page opened directly into an ongoing preview can still be
  // awaiting the initial reply. Recompute server time after the wait.
  const shared = dismissals.get(props.owner);
  const wait = shared?.pending?.key === noticeKey(props.runner) ? shared.pending.until - performance.now() : 0;
  useLayoutEffect(() => {
    if (!seconds || wait <= 0) return;
    const timer = window.setTimeout(() => update(n => n + 1), wait);
    return () => window.clearTimeout(timer);
  }, [wait, seconds]);
  if (!seconds) return null;
  // Do not lose the last frame waiting for another tab, or reopen a
  // possibly dismissed panel while its reply is still in flight.
  if (wait > 0 && ms - RELAY_HANDOFF > wait + 16) return null;
  return <Panel key={noticeKey(props.runner)} {...props} seconds={seconds} compact={wait > 0}/>;
}

// Animate the actual input digit. A delayed game frame never replays the
// notice, and a missing animation API leaves the ordinary countdown intact.
export function RelaySignal({ seconds, cue, now, ...props }: Props & { seconds: number; cue: ReactNode; now: () => number }) {
  const box = useRef<HTMLDivElement>(null);
  const {owner, runner} = props;
  // Keep the same animation alive across the 3 → 2 text update.
  const counting = seconds <= 3;
  const key = noticeKey(runner);
  useLayoutEffect(() => {
    if (!counting || seconds !== 3) return;
    const state = pages.get(owner);
    const number = box.current?.querySelector<HTMLElement>(".start-countdown");
    if (!number || !state?.origin || state.key !== key) return;
    // The stage may scroll in a parent's layout effect in this same commit.
    let animation: Animation | undefined;
    let hint: Animation | undefined;
    let active = true;
    queueMicrotask(() => {
      if (active && state.origin) {
        animation = move(number, state.origin, 520);
        state.origin = undefined;
        if (animation) {
          const prompt = number.closest(".stage-cue")?.parentElement?.querySelector<HTMLElement>("[data-start-hint]");
          hint = prompt?.animate([{ opacity: 0 }, { opacity: 1 }], { delay: 520, duration: 150, fill: "backwards" });
        }
      }
    });
    return () => { active = false; animation?.cancel(); hint?.cancel(); };
  }, [owner, counting, key]);
  return <div ref={box} data-relay-signal="">
    {cue}
    {/* The conservative keyboard unlock can lag the room estimate. Never
        extend the preview to match it or let it cover the input countdown. */}
    {runner.leg === 1 && seconds > 3 && <WaitingNotice {...props} now={now}/>}
  </div>;
}
