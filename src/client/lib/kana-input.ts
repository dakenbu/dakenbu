import { isKanaCode, type Stroke } from "../../shared/kana-layout";

export type KanaStart =
  | { mode: "firstKey"; waitingSinceMs: number; durationMs: number }
  | { mode: "scheduled"; startMs: number; durationMs: number }
  | { mode: "untimed"; startMs: number };

interface KanaInputOptions {
  start: KanaStart;
  onStroke(stroke: Stroke, timing: { eventMs: number; nowMs: number; startMs: number }): void;
  onIme(): void;
}

const attached = new WeakSet<HTMLElement>();
const controls = 'input, textarea, select, button, a[href], [role="link"], [role="button"], [role="switch"], [contenteditable]:not([contenteditable="false"])';

function visiblePanel(panel: Element) {
  if (panel.checkVisibility) return panel.checkVisibility({ visibilityProperty: true });
  // Older browsers do not expose checkVisibility. Visibility is inherited,
  // but a display:none ancestor need not change the panel's own display.
  const view = panel.ownerDocument.defaultView!;
  if (view.getComputedStyle(panel).visibility !== "visible") return false;
  for (let el: Element | null = panel; el; el = el.parentElement) {
    if (view.getComputedStyle(el).display === "none") return false;
  }
  return true;
}

function hasOpenDialog(doc: Document) {
  // A native dialog can also have an ARIA role, even while closed.
  if (doc.querySelector("dialog[open]")) return true;
  for (const panel of doc.querySelectorAll(':is([role="dialog"], [role="alertdialog"]):not(dialog)')) {
    if (panel.closest('[hidden], [aria-hidden="true"], dialog:not([open])')) continue;
    if (visiblePanel(panel)) return true;
  }
  return false;
}

// Bind once per round, after the start action, instead of the romaji listeners.
// The host owns the current engine, the timer, the next prompt and the UI.
// Detach on finish or abort, even if the board stays mounted for another round.
export function attachKanaInput(board: HTMLElement, { start, onStroke, onIme }: KanaInputOptions) {
  const doc = board.ownerDocument;
  const view = doc.defaultView;
  if (!view || !board.isConnected || board.closest(controls) || attached.has(board)) {
    throw new Error("Kana input requires a dedicated, mounted board");
  }

  let startMs = start.mode === "firstKey" ? undefined : start.startMs;
  let earliest = start.mode === "firstKey" ? start.waitingSinceMs : start.startMs;
  const duration = start.mode === "untimed" ? Infinity : start.durationMs;
  if (!Number.isFinite(earliest) || earliest < 0 ||
    (start.mode !== "untimed" && (!Number.isFinite(duration) || duration <= 0))) {
    throw new RangeError("Invalid kana input clock");
  }
  let deadline = startMs === undefined ? Infinity : startMs + duration;
  let composing = false;
  const previousTabIndex = board.getAttribute("tabindex");
  const controller = new view.AbortController();
  const { signal } = controller;

  function focused() {
    return doc.activeElement === board && !doc.hidden && doc.hasFocus() && !hasOpenDialog(doc);
  }

  attached.add(board);
  board.tabIndex = 0;
  board.addEventListener("click", event => {
    if (event.target instanceof view.Element && !event.target.closest(controls) && !hasOpenDialog(doc)) {
      board.focus({ preventScroll: true });
    }
  }, { signal });
  board.addEventListener("compositionstart", event => {
    if (event.target !== board) return;
    composing = true;
    if (focused() && view.performance.now() < deadline) onIme();
  }, { signal });
  board.addEventListener("compositionend", event => {
    if (event.target === board) composing = false;
  }, { signal });
  const resetComposition = () => { composing = false; };
  board.addEventListener("blur", resetComposition, { signal });
  view.addEventListener("blur", resetComposition, { signal });

  board.addEventListener("keydown", event => {
    const nowMs = view.performance.now();
    if (!(event instanceof view.KeyboardEvent) || event.target !== board || event.defaultPrevented || !focused() || nowMs >= deadline ||
      event.ctrlKey || event.altKey || event.metaKey || event.getModifierState("AltGraph")) return;
    if (composing || event.isComposing || event.keyCode === 229 || event.key === "Process") {
      if (!composing) onIme();
      return;
    }
    if (event.key === "Dead" || !isKanaCode(event.code)) return;
    // Block browser search/scroll on this board even during countdown and
    // on auto-repeat, without turning those events into typing attempts.
    if (event.cancelable) event.preventDefault();
    const eventMs = event.timeStamp;
    if (event.repeat || !Number.isFinite(eventMs) || !Number.isFinite(nowMs) ||
      eventMs < 0 || eventMs > nowMs || eventMs < earliest || eventMs >= deadline) return;
    if (startMs === undefined) {
      if (event.code === "Space") return;
      // Later presses may already be queued when the first event is handled.
      earliest = eventMs;
      startMs = nowMs;
      deadline = startMs + duration;
    }
    onStroke({ code: event.code, shift: event.shiftKey }, { eventMs, nowMs, startMs });
  }, { signal });
  if (!hasOpenDialog(doc)) board.focus({ preventScroll: true });

  return {
    // The host can add time after a qualifying hit. That hit was checked
    // against the previous deadline.
    extendBy(ms: number) {
      if (startMs !== undefined && Number.isFinite(ms) && ms > 0) deadline += ms;
    },
    detach() {
      if (signal.aborted) return;
      controller.abort();
      attached.delete(board);
      if (previousTabIndex === null) board.removeAttribute("tabindex");
      else board.setAttribute("tabindex", previousTabIndex);
    },
  };
}
