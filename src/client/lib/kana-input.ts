import { isKanaCode, type Stroke } from "../../shared/kana-layout";

export type KanaStart =
  | { mode: "firstKey"; waitingSinceMs: number; durationMs: number }
  | { mode: "scheduled"; startMs: number; durationMs: number; cancelSinceMs?: number }
  | { mode: "untimed"; startMs: number };

interface KanaInputOptions {
  start: KanaStart;
  composing?: () => boolean;
  onStroke(stroke: Stroke, timing: { eventMs: number; nowMs: number; startMs: number }): void;
  onIme(): void;
  onImeEnd?(): void;
  onUnsupported?(): void;
  onEscape?(beforeStart: boolean): void;
}

const attached = new WeakSet<HTMLElement>();
const controls = 'input, textarea, select, button, a[href], [role~="link" i], [role~="button" i], [role~="switch" i], [contenteditable]:not([contenteditable="false"])';

function visiblePanel(panel: Element): boolean {
  const view = panel.ownerDocument.defaultView!;
  // display:contents has no box of its own. Its children can still be visible.
  if (view.getComputedStyle(panel).display === "contents") {
    for (const node of panel.childNodes) {
      if (node.nodeType === Node.ELEMENT_NODE && visiblePanel(node as Element)) return true;
      if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim() &&
          view.getComputedStyle(panel).visibility === "visible") {
        const range = panel.ownerDocument.createRange();
        range.selectNodeContents(node);
        if (range.getClientRects().length) return true;
      }
    }
    return false;
  }
  if (panel.checkVisibility) return panel.checkVisibility({ visibilityProperty: true });
  // Older browsers do not expose checkVisibility. Visibility is inherited,
  // but a display:none ancestor need not change the panel's own display.
  if (view.getComputedStyle(panel).visibility !== "visible") return false;
  for (let el: Element | null = panel; el; el = el.parentElement) {
    if (view.getComputedStyle(el).display === "none") return false;
  }
  return true;
}

// ARIA roles are whitespace-separated. Future roles may have a dialog fallback.
const ariaPanels = ':is([role~="dialog" i], [role~="alertdialog" i]):not(dialog)';

export function hasOpenDialog(doc: Document) {
  // showPopover() exposes a native dialog without setting its open
  // attribute. :is() keeps [open] usable without popover support.
  if (doc.querySelector(":is(dialog[open], dialog:popover-open)")) return true;
  for (const panel of doc.querySelectorAll(ariaPanels)) {
    if (panel.closest('[hidden], [aria-hidden="true"], dialog:not([open])')) continue;
    if (visiblePanel(panel)) return true;
  }
  return false;
}

export function observeDialogs(doc: Document, update: () => void) {
  const events = new AbortController();
  const { signal } = events;
  let open = hasOpenDialog(doc);
  function refresh() {
    if (signal.aborted) return;
    const next = hasOpenDialog(doc);
    if (open === next) return;
    open = next;
    update();
  }
  // CSS can expose an existing panel through any attribute on an ancestor.
  // A popover's top-layer state, in contrast, need not mutate the DOM at all.
  // A CSS pseudo-class such as :hover can reveal an ARIA dialog without
  // a mutation or focus change. The usual native dialogs need no polling.
  const view = doc.defaultView;
  let frame: number | undefined;
  function observePanels() {
    refresh();
    if (frame === undefined && !signal.aborted && view?.requestAnimationFrame && doc.querySelector(ariaPanels))
      frame = view.requestAnimationFrame(() => {
        frame = undefined;
        observePanels();
      });
  }
  observePanels();
  const observer = new MutationObserver(observePanels);
  observer.observe(doc.documentElement, { childList: true, subtree: true, attributes: true });
  doc.addEventListener("beforetoggle", () => {
    refresh(); // In particular, observe an open popover just before closing.
    queueMicrotask(refresh);
  }, { capture: true, signal });
  for (const name of ["toggle", "transitionend", "animationend", "change", "pointerover", "pointerout", "keydown"])
    doc.addEventListener(name, refresh, { capture: true, signal });
  doc.defaultView?.addEventListener("resize", refresh, { signal });
  return () => {
    events.abort();
    observer.disconnect();
    if (frame !== undefined) view?.cancelAnimationFrame(frame);
  };
}

// Composition lives until commit or focus loss. A board can temporarily
// stop accepting keys without losing focus (e.g. an ARIA dialog).
export function trackKanaComposition(board: HTMLElement, signal: AbortSignal) {
  let active = false;
  const reset = () => { active = false; };
  board.addEventListener("compositionstart", event => {
    if (event.target === board && board.ownerDocument.activeElement === board) active = true;
  }, { signal });
  board.addEventListener("compositionend", event => {
    if (event.target === board) reset();
  }, { signal });
  board.addEventListener("blur", reset, { signal });
  const doc = board.ownerDocument;
  doc.defaultView?.addEventListener("blur", reset, { signal });
  // A background tab can lose system focus without a blur on the board.
  doc.defaultView?.addEventListener("pagehide", reset, { signal });
  doc.addEventListener("visibilitychange", () => { if (doc.hidden) reset(); }, { signal });
  return () => active;
}

// Bind once per round, after the start action, instead of the romaji listeners.
// The host owns the current engine, the timer, the next prompt and the UI.
// Detach on finish or abort, even if the board stays mounted for another round.
export function attachKanaInput(board: HTMLElement, { start, composing, onStroke, onIme, onImeEnd, onEscape, onUnsupported }: KanaInputOptions) {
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
  const previousTabIndex = board.getAttribute("tabindex");
  const controller = new view.AbortController();
  const { signal } = controller;
  const isComposing = composing ?? trackKanaComposition(board, signal);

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
    if (focused() && view.performance.now() < deadline) onIme();
  }, { signal });
  const resetComposition = () => onImeEnd?.();
  board.addEventListener("compositionend", event => {
    if (event.target === board) resetComposition();
  }, { signal });
  board.addEventListener("blur", resetComposition, { signal });
  view.addEventListener("blur", resetComposition, { signal });

  board.addEventListener("keydown", event => {
    const nowMs = view.performance.now();
    if (!(event instanceof view.KeyboardEvent) || event.target !== board || event.defaultPrevented || !focused() || nowMs >= deadline ||
      event.ctrlKey || event.altKey || event.metaKey || event.getModifierState("AltGraph")) return;
    const eventMs = event.timeStamp;
    const current = !event.repeat && Number.isFinite(eventMs) && Number.isFinite(nowMs) &&
      eventMs >= 0 && eventMs <= nowMs && eventMs < deadline;
    const timely = current && eventMs >= earliest;
    if (isComposing() || event.isComposing || event.keyCode === 229 || event.key === "Process") {
      if (!isComposing() && timely) onIme();
      return;
    }
    const escape = event.code === "Escape" && event.key === "Escape" && !event.shiftKey && onEscape;
    if (event.key === "Dead") {
      if (timely) onUnsupported?.();
      return;
    }
    const supported = isKanaCode(event.code);
    // Block browser search/scroll on this board even during countdown and
    // on auto-repeat, without turning those events into typing attempts.
    if (supported && event.cancelable) event.preventDefault();
    // A local countdown can be cancelled before the first scoring instant.
    const cancel = start.mode === "scheduled" && current && eventMs >= (start.cancelSinceMs ?? start.startMs);
    if (escape && (timely || cancel)) {
      if (event.cancelable) event.preventDefault();
      // An Escape from the countdown may be delivered after the start timer.
      escape(!timely);
      return;
    }
    if (!timely) return;
    if (!supported) {
      // The optional key check can explain an unsupported printable key.
      // It never starts the clock, consumes the event or produces a stroke.
      const unknown = (!event.code || event.code === "Unidentified") && (!event.key || event.key === "Unidentified");
      // Named keys use ASCII. Printable key values may include combining
      // characters, variation selectors or other multi-code-point text.
      const printable = event.key.length === 1 || /[^\x00-\x7f]/u.test(event.key);
      if (unknown || printable || event.code === "IntlBackslash" || event.code.startsWith("Numpad")) onUnsupported?.();
      return;
    }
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
  if (isComposing() && focused() && view.performance.now() < deadline) onIme();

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
