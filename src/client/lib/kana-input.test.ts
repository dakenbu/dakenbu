// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareKanaPrompt, type KanaJudgment, type Stroke } from "../../shared/kana-input-engine";
import { attachKanaInput, type KanaStart } from "./kana-input";
import { KanaRun, preparePlan } from "../training/kana/run";

const waiting = { mode: "firstKey", waitingSinceMs: 90, durationMs: 1000 } as const;
const countdown = { mode: "scheduled", startMs: 100, durationMs: 1000 } as const;
const untimed = { mode: "untimed", startMs: 100 } as const;
const cleanup: Array<() => void> = [];

afterEach(() => {
  for (const detach of cleanup.splice(0)) detach();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function setup(reading: string, start: KanaStart = untimed) {
  const result = prepareKanaPrompt({ display: reading, reading, alternatives: [] });
  if (!result.ok) throw Error(result.reason);
  const engine = result.prompt.createEngine();
  const board = document.body.appendChild(document.createElement("div"));
  const clock = vi.spyOn(window.performance, "now").mockReturnValue(150);
  const records: KanaJudgment[] = [];
  const onIme = vi.fn();
  const onStroke = vi.fn((stroke: Stroke, _timing: { eventMs: number; nowMs: number; startMs: number }) => {
    records.push(engine.inputKey(stroke));
  });
  const options = { start, onIme, onStroke };
  const input = attachKanaInput(board, options);
  cleanup.push(input.detach);
  function key(code: string, init: KeyboardEventInit & { at?: number; now?: number; target?: HTMLElement } = {}) {
    const { now = 150, at = now, target = board, ...props } = init;
    const event = new KeyboardEvent("keydown", { code, key: "?", bubbles: true, cancelable: true, ...props });
    // jsdom's event timestamp is epoch-based. Supply both sides of the
    // browser's monotonic clock explicitly, including delivery delays.
    Object.defineProperty(event, "timeStamp", { value: at });
    clock.mockReturnValue(now);
    target.dispatchEvent(event);
    return event;
  }
  return { key, board, records, onStroke, onIme, engine, input, options, clock };
}

describe("kana board event boundary", () => {
  it.each([{ isComposing: true }, { keyCode: 229 }, { key: "Process" }])("IMEの案内にも時刻を適用する %o", data => {
    const { input, options, board, key, onIme, onStroke } = setup("は");
    input.detach();
    const current = attachKanaInput(board, { ...options, start: { mode: "untimed", startMs: 140 } });
    cleanup.push(current.detach);
    for (const at of [139, 151, Infinity, NaN]) key("KeyF", { ...data, at });
    key("KeyF", { ...data, repeat: true });
    expect(onIme).not.toHaveBeenCalled();
    key("KeyF", { ...data, at: 140 });
    expect(onIme).toHaveBeenCalledOnce();
    expect(onStroke).not.toHaveBeenCalled();
  });

  it("変換終了とフォーカス喪失を伝え、テンキーによる確認の失敗は採点しない", () => {
    const { input, options, board, key, onStroke, onIme } = setup("ほ");
    input.detach();
    const onImeEnd = vi.fn(), onUnsupported = vi.fn();
    const current = attachKanaInput(board, { ...options, onImeEnd, onUnsupported });
    cleanup.push(current.detach);
    board.dispatchEvent(new CompositionEvent("compositionstart"));
    expect(onIme).toHaveBeenCalledOnce();
    board.dispatchEvent(new CompositionEvent("compositionend"));
    expect(onImeEnd).toHaveBeenCalledOnce();
    expect(key("Numpad0").defaultPrevented).toBe(false);
    key("Numpad0", { at: 99 });
    expect(onUnsupported).toHaveBeenCalledOnce();
    for (const value of ["", "Unidentified", "<"]) expect(key("IntlBackslash", { key: value }).defaultPrevented).toBe(false);
    for (const code of ["", "Unidentified"]) expect(key(code, { key: "𠮷" }).defaultPrevented).toBe(false);
    for (const value of ["Tab", "Enter", "Shift", "KanaMode"]) key(value, { key: value });
    expect(onUnsupported).toHaveBeenCalledTimes(6);
    expect(onStroke).not.toHaveBeenCalled();
    board.blur();
    expect(onImeEnd).toHaveBeenCalledTimes(2);
  });

  it.each(["pagehide", "visibilitychange"])("%s で blur がなくても変換中の状態を残さない", name => {
    const { board, key, onStroke } = setup("は");
    board.dispatchEvent(new CompositionEvent("compositionstart"));
    key("KeyF");
    expect(onStroke).not.toHaveBeenCalled();
    if (name === "pagehide") window.dispatchEvent(new Event(name));
    else {
      const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      document.dispatchEvent(new Event(name));
      hidden.mockReturnValue(false);
    }
    expect(document.activeElement).toBe(board);
    key("KeyF");
    expect(onStroke).toHaveBeenCalledTimes(1);
  });

  it("終了用の Esc にも時刻・フォーカス・変換中・修飾キー・長押しの条件を適用する", () => {
    const { input, options, board, key, onStroke } = setup("が");
    const onEscape = vi.fn();
    expect(key("Escape", { key: "Escape" }).defaultPrevented).toBe(false);
    input.detach();
    const listen = () => attachKanaInput(board, { ...options, start: { mode: "untimed", startMs: 140 }, onEscape });
    const current = listen();
    const esc = (init: KeyboardEventInit & { at?: number } = {}) => key("Escape", { key: "Escape", ...init });
    for (const init of [{ at: 139 }, { at: 151 }, { repeat: true }, { ctrlKey: true }, { metaKey: true },
      { altKey: true }, { isComposing: true }, { keyCode: 229 }]) expect(esc(init).defaultPrevented).toBe(false);
    board.dispatchEvent(new CompositionEvent("compositionstart"));
    expect(esc().defaultPrevented).toBe(false);
    board.blur();
    esc();
    expect(onEscape).not.toHaveBeenCalled();
    current.detach();
    const resumed = listen();
    cleanup.push(resumed.detach);
    expect(esc({ at: 140 }).defaultPrevented).toBe(true);
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(onStroke).not.toHaveBeenCalled();
  });

  it("問送りでは S を動かさず、前問の処理前に発生した打鍵も到着順に受ける", () => {
    const { input, board, key } = setup("は");
    input.detach();
    const { plan } = preparePlan({ from: "new", task: {
      kind: "lesson", id: "jk-test", title: "問送り", revision: 1, stage: 0, hits: 4,
      words: ["は", "ままは"].map(reading => ({ display: reading, reading, alternatives: [] })),
    } });
    const run = new KanaRun(plan!, { guide: true, cheer: false });
    const onStroke = vi.fn((s: Stroke, timing: { eventMs: number; startMs: number; nowMs: number }) =>
      run.stroke(s, timing.nowMs));
    const listener = attachKanaInput(board, {
      start: { mode: "untimed", startMs: 50 }, onStroke, onIme() {},
    });
    cleanup.push(listener.detach);
    key("KeyF", { at: 100, now: 140 });
    key("KeyJ", { at: 110, now: 150 });
    key("KeyJ", { at: 90, now: 150 });
    key("KeyF", { at: 151, now: 150 });
    expect(onStroke.mock.calls.map(([, timing]) => [timing.eventMs, timing.startMs])).toEqual([[100, 50], [110, 50], [90, 50]]);
    expect(run.logs.map(l => l.correctKeys)).toEqual([1, 2]);
    expect(run.state.remaining[0].label).toBe("は");
  });

  it("accepts Space only on the board, leaving controls and their default actions alone", () => {
    const { board, key, onStroke, records, engine } = setup("o(n log n)");
    expect(board.tabIndex).toBe(0);
    expect(document.activeElement).toBe(board);
    key("KeyO");
    key("Digit8", { shiftKey: true });
    key("KeyN");
    const field = document.body.appendChild(document.createElement("input"));
    const other = document.body.appendChild(document.createElement("input"));
    const button = board.appendChild(document.createElement("button"));
    const link = board.appendChild(document.createElement("a"));
    link.href = "#other";
    const toggle = board.appendChild(document.createElement("div"));
    toggle.setAttribute("role", "switch");
    toggle.tabIndex = 0;
    for (const target of [field, other, button, link, toggle]) {
      target.focus();
      expect(key("Space", { key: " ", target }).defaultPrevented).toBe(false);
      expect(key("Enter", { key: "Enter", target }).defaultPrevented).toBe(false);
      expect(key("Space").defaultPrevented).toBe(false);
    }
    toggle.click();
    expect(document.activeElement).toBe(toggle);
    expect(onStroke).toHaveBeenCalledTimes(3);
    board.click();
    expect(document.activeElement).toBe(board);
    expect(key("Space").defaultPrevented).toBe(true);
    expect(key("Space", { repeat: true }).defaultPrevented).toBe(true);
    expect(key("Space").defaultPrevented).toBe(true);
    expect(records.map(r => r.kind)).toEqual(["hit", "hit", "hit", "hit", "miss"]);
    for (const next of engine.getDisplayState().remaining) key(next.code, { shiftKey: next.shift });
    expect(engine.isCompleted()).toBe(true);
    expect(records.filter(r => r.completedNow)).toHaveLength(1);
  });

  it("forwards a physical position once regardless of key text, propagation and subsequent edits", () => {
    const { board, key, onStroke, engine, records } = setup("かか");
    const bubbled = vi.fn();
    window.addEventListener("keydown", bubbled, { once: true });
    key("KeyT", { key: "Z" });
    expect(bubbled).toHaveBeenCalledTimes(1);
    expect(onStroke.mock.calls[0][0]).toEqual({ code: "KeyT", shift: false });
    key("KeyT", { repeat: true });
    for (const name of ["keydown", "keyup", "beforeinput", "input", "paste", "compositionupdate", "compositionend"]) {
      board.dispatchEvent(new Event(name, { bubbles: true }));
    }
    for (const code of ["", "Unidentified", "Numpad0", "ShiftLeft", "ShiftRight", "Backspace", "Enter", "Escape", "KanaMode"]) {
      expect(key(code, { key: "か" }).defaultPrevented).toBe(false);
    }
    expect(onStroke).toHaveBeenCalledTimes(1);
    expect(key("KeyT", { cancelable: false }).defaultPrevented).toBe(false);
    expect(engine.isCompleted()).toBe(true);
    expect(records.map(r => r.kind)).toEqual(["hit", "hit"]);
  });

  it("leaves shortcuts, hidden pages, inactive windows, dialogs and previously canceled events alone", () => {
    const { board, key, onStroke } = setup("か");
    for (const props of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { modifierAltGraph: true }]) {
      expect(key("KeyT", props).defaultPrevented).toBe(false);
    }
    vi.spyOn(document, "hidden", "get").mockReturnValueOnce(true);
    expect(key("KeyT").defaultPrevented).toBe(false);
    vi.spyOn(document, "hasFocus").mockReturnValueOnce(false);
    expect(key("KeyT").defaultPrevented).toBe(false);
    const dialog = document.body.appendChild(document.createElement("dialog"));
    dialog.open = true;
    expect(key("KeyT").defaultPrevented).toBe(false);
    dialog.open = false;
    const panel = document.body.appendChild(document.createElement("div"));
    panel.setAttribute("role", "dialog");
    expect(key("KeyT").defaultPrevented).toBe(false);
    panel.hidden = true;
    board.addEventListener("keydown", event => event.preventDefault(), { capture: true, once: true });
    key("KeyT");
    expect(onStroke).not.toHaveBeenCalled();
    key("KeyT");
    expect(onStroke).toHaveBeenCalledTimes(1);
  });

  it("preserves a pending mark through composition, its edges and a focus break", () => {
    const { board, key, engine, records, onIme } = setup("が");
    key("KeyT");
    const waiting = engine.getDisplayState();
    for (const props of [{ isComposing: true }, { keyCode: 229 }, { key: "Process" }, { key: "Dead" }]) {
      expect(key("BracketLeft", props).defaultPrevented).toBe(false);
    }
    expect(onIme).toHaveBeenCalledTimes(3);
    board.dispatchEvent(new CompositionEvent("compositionstart"));
    expect(onIme).toHaveBeenCalledTimes(4);
    expect(key("Escape", { key: "Escape" }).defaultPrevented).toBe(false);
    expect(key("BracketLeft").defaultPrevented).toBe(false);
    board.dispatchEvent(new CompositionEvent("compositionend", { data: "が" }));
    key("BracketLeft", { keyCode: 229 });
    board.dispatchEvent(new CompositionEvent("compositionstart"));
    board.blur();
    board.focus();
    expect(engine.getDisplayState()).toEqual(waiting);
    key("BracketLeft");
    expect(records.map(r => r.kind)).toEqual(["hit", "hit"]);
    expect(engine.isCompleted()).toBe(true);
  });

  it.each(["compositionend", "window blur"])("accepts a normal key immediately after %s", event => {
    const { board, key, records, onIme } = setup("ぱ");
    key("KeyF");
    board.dispatchEvent(new CompositionEvent("compositionstart"));
    key("BracketRight");
    expect(onIme).toHaveBeenCalledTimes(1);
    expect(records).toHaveLength(1);
    if (event === "compositionend") board.dispatchEvent(new CompositionEvent("compositionend"));
    else window.dispatchEvent(new Event("blur"));
    key("BracketRight");
    expect(records[1].completedNow).toBe(true);
  });

  it.each(["native", "hidden parent", "aria-hidden parent", "CSS parent"])("blocks only open dialogs (%s)", kind => {
    const container = document.body.appendChild(document.createElement("div"));
    const panel = container.appendChild(document.createElement(kind === "native" ? "dialog" : "div"));
    panel.setAttribute("role", kind === "native" ? "alertdialog" : "dialog");
    function show(open: boolean) {
      if (kind === "native") panel.toggleAttribute("open", open);
      else if (kind === "hidden parent") container.hidden = !open;
      else if (kind === "CSS parent") container.style.display = open ? "" : "none";
      else container.setAttribute("aria-hidden", String(!open));
    }
    show(false);
    const { board, key, records } = setup("かき");
    expect(document.activeElement).toBe(board);
    key("KeyT");
    show(true);
    expect(key("KeyG").defaultPrevented).toBe(false);
    expect(records).toHaveLength(1);
    board.blur();
    show(false);
    board.click();
    key("KeyG");
    expect(records[1].completedNow).toBe(true);
  });

  it("releases the listener and pending composition when leaving a round on the same board", () => {
    const { board, key, input, options, onStroke } = setup("が");
    expect(() => attachKanaInput(board, options)).toThrow();
    expect(() => attachKanaInput(document.body.appendChild(document.createElement("input")), options)).toThrow();
    board.dispatchEvent(new CompositionEvent("compositionstart"));
    input.detach();
    expect(board.hasAttribute("tabindex")).toBe(false);
    expect(key("KeyT").defaultPrevented).toBe(false);
    const next = attachKanaInput(board, options);
    cleanup.push(next.detach);
    input.detach();
    key("KeyT");
    expect(onStroke).toHaveBeenCalledTimes(1);
    next.detach();
    key("BracketLeft");
    expect(onStroke).toHaveBeenCalledTimes(1);
  });

  it("can detach synchronously when the final key completes the last word", () => {
    const { input, key, onStroke, engine } = setup("か");
    onStroke.mockImplementation(stroke => {
      if (engine.inputKey(stroke).completedNow) input.detach();
    });
    key("KeyT");
    expect(key("Space").defaultPrevented).toBe(false);
    expect(onStroke).toHaveBeenCalledTimes(1);
  });
});

describe("kana round clock", () => {
  it("rejects invalid clocks before taking focus or attaching any listener", () => {
    const board = document.body.appendChild(document.createElement("div"));
    const options = { onStroke: vi.fn(), onIme: vi.fn() };
    for (const start of [
      { ...waiting, waitingSinceMs: -1 }, { ...untimed, startMs: -1 }, { ...countdown, startMs: NaN },
      { ...countdown, durationMs: Infinity }, { ...waiting, durationMs: 0 },
    ]) {
      expect(() => attachKanaInput(board, { ...options, start })).toThrow(RangeError);
    }
    expect(board.hasAttribute("tabindex")).toBe(false);
    expect(document.activeElement).not.toBe(board);
    const bound = attachKanaInput(board, { ...options, start: untimed });
    bound.detach();
  });

  it("starts on a mistake including a surplus Shift, never Space or its repeats", () => {
    const { key, onStroke, records } = setup("か", waiting);
    expect(key("Space").defaultPrevented).toBe(true);
    expect(key("Space", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(key("Space", { repeat: true }).defaultPrevented).toBe(true);
    key("KeyT", { repeat: true });
    key("KeyT", { at: 89 });
    key("KeyT", { ctrlKey: true });
    key("KeyT", { isComposing: true });
    expect(onStroke).not.toHaveBeenCalled();
    key("KeyT", { shiftKey: true });
    expect(onStroke.mock.calls[0][1]).toEqual({ startMs: 150, nowMs: 150, eventMs: 150 });
    key("Space", { now: 151 });
    key("KeyT", { now: 152 });
    expect(records.map(row => row.kind)).toEqual(["miss", "miss", "hit"]);
  });

  it.each(["KeyG", "Minus", "IntlRo", "BracketRight"])("can start with %s, even on a miss", code => {
    const { key, records } = setup("か", waiting);
    key(code, { at: 90, now: 90 });
    expect(records[0].kind).toBe("miss");
  });

  it("requires finite, nonnegative timestamps from the same clock before starting", () => {
    const { key, records } = setup("か", { ...waiting, waitingSinceMs: 0 });
    for (const at of [-1, -Infinity, NaN, Infinity, 151, performance.timeOrigin + 100]) key("KeyT", { at });
    for (const now of [NaN, Infinity, -1]) key("KeyT", { at: 0, now });
    expect(records).toEqual([]);
    key("KeyT", { at: 0, now: 150 });
    expect(records[0].kind).toBe("hit");
  });

  it.each([
    [120, 160, true], [99, 160, false], [100, 160, true], [1120, 1120, true],
    [1149, 1149, true], [1149, 1150, false], [1150, 1150, false],
  ] as const)("checks a queued first-key follow-up at %i, processed at %i", (at, now, accepted) => {
    const { key, onStroke, engine, clock } = setup("かき", waiting);
    clock.mockClear();
    key("KeyT", { at: 100, now: 150 });
    expect(clock).toHaveBeenCalledTimes(1);
    expect(onStroke.mock.calls[0][1]).toEqual({ eventMs: 100, nowMs: 150, startMs: 150 });
    key("KeyG", { at, now });
    expect(engine.isCompleted()).toBe(accepted);
    expect(onStroke).toHaveBeenCalledTimes(accepted ? 2 : 1);
  });

  it.each([1199, 1200])("applies a bonus awarded inside the first-key callback before the next event at %i", now => {
    const { input, key, onStroke, engine } = setup("かき", waiting);
    onStroke.mockImplementation(stroke => {
      if (engine.inputKey(stroke).kind === "hit") input.extendBy(50);
    });
    key("KeyT", { at: 100, now: 150 });
    key("KeyG", { now });
    expect(engine.isCompleted()).toBe(now < 1200);
    expect(onStroke).toHaveBeenCalledTimes(now < 1200 ? 2 : 1);
  });

  it("never carries early or held keys across the countdown and accepts a key on the start boundary", () => {
    const { board, key, records, onStroke } = setup("かき", countdown);
    for (const code of ["Space", "Slash", "Digit7", "KeyT"]) {
      expect(key(code, { shiftKey: code === "Digit7", now: 99 }).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(board);
    }
    expect(key("Space", { now: 100, repeat: true }).defaultPrevented).toBe(true);
    key("KeyT", { now: 100, at: 99 });
    expect(records).toEqual([]);
    key("KeyT", { now: 100 });
    expect(onStroke.mock.calls[0][1].startMs).toBe(100);
    key("KeyG", { now: 1099 });
    key("KeyG", { now: 1100, at: 1099 });
    key("KeyG", { now: 1100 });
    expect(records.map(row => row.kind)).toEqual(["hit", "hit"]);
  });

  it("does not display an IME warning between the deadline and the host's teardown", () => {
    const { board, clock, onIme } = setup("か", countdown);
    clock.mockReturnValue(1100);
    board.dispatchEvent(new CompositionEvent("compositionstart"));
    expect(onIme).not.toHaveBeenCalled();
  });

  it("uses the deadline in force before each hit and discards an incomplete mark on restart", () => {
    const { board, key, records, input, engine } = setup("かが", countdown);
    key("KeyT", { now: 1099 });
    input.extendBy(50);
    key("KeyT", { now: 1100 });
    key("BracketLeft", { now: 1150, at: 1149 });
    expect(records).toHaveLength(2);
    expect(engine.getDisplayState()).toMatchObject({ kanaIndex: 1, isCompleted: false });
    input.detach();
    const next = prepareKanaPrompt({ display: "が", reading: "が" });
    if (!next.ok) throw Error(next.reason);
    const fresh = next.prompt.createEngine();
    const attached = attachKanaInput(board, {
      start: { mode: "untimed", startMs: 1200 },
      onStroke: stroke => records.push(fresh.inputKey(stroke)),
      onIme: vi.fn(),
    });
    cleanup.push(attached.detach);
    key("BracketLeft", { at: 1199, now: 1200 });
    expect(records).toHaveLength(2);
    key("BracketLeft", { now: 1200 });
    expect(records[2].kind).toBe("miss");
    key("KeyT", { now: 2000000 });
    key("BracketLeft", { now: 2000001 });
    expect(fresh.isCompleted()).toBe(true);
  });
});
