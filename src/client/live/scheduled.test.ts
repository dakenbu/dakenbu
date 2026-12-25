// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TypingGame, type TypingRunSummary } from "../components/TypingGame";

let root: Root;
let host: HTMLDivElement;
const words = ["a", "b", "c", "d"].map(id => ({ id, display: id.toUpperCase(), reading: id }));
const finished = vi.fn<(summary: TypingRunSummary) => void>();
const skipped = vi.fn();
const aborted = vi.fn();
const scheduled = { startMs: 4000, count: 3, onMissed: skipped };
const game = () => createElement(TypingGame, { packTitle: "英字", words, scheduled, onComplete: finished, onAbort: aborted });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
function key(value: string, options: KeyboardEventInit = {}, at = performance.now(), el: EventTarget = window) {
  const event = new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true, ...options });
  Object.defineProperty(event, "timeStamp", { value: at });
  act(() => { el.dispatchEvent(event); });
  return event;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(game()));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("hides both prompts through the player notice and each second of the shared countdown", () => {
  const roundWords = [
    { id: "day", display: "日差し", reading: "ひざし" },
    { id: "station", display: "駅", reading: "えき" },
  ];
  const render = () => act(() => root.render(createElement(TypingGame, {
    packTitle: "共通", words: roundWords, scheduled, onComplete: finished,
  })));
  function checkHidden() {
    expect(host.textContent).not.toMatch(/日差し|ひざし|hizasi|hizashi|駅|えき|eki|次　/);
    expect(host.querySelector(".tracking-wider")).toBeNull();
  }
  render();
  expect(host.textContent).toContain("3人で始めます");
  checkHidden();
  tick(1000);
  for (const seconds of [3, 2, 1]) {
    render();
    checkHidden();
    expect(host.querySelector(".start-countdown")?.textContent).toBe(`開始まで${seconds}秒`);
    tick(seconds === 1 ? 999 : 1000);
  }
  checkHidden();
  tick(1);
  expect(host.querySelector(".start-countdown")).toBeNull();
  expect(host.textContent).toContain("日差しひざし");
  expect(host.querySelector(".tracking-wider")?.textContent).toBe("hizashi");
  expect(host.textContent).toContain("次　駅");
});

it("keeps the same sound and settings buttons through the shared start", () => {
  const tools = host.querySelector(".practice-tools")!;
  const sound = tools.querySelector("button[aria-pressed]")!;
  const settings = tools.querySelector('button[aria-haspopup="dialog"]')!;
  expect(settings.textContent).toBe("練習設定");
  expect(key(" ", {}, performance.now(), sound).defaultPrevented).toBe(false);
  expect(key("Enter", {}, performance.now(), settings).defaultPrevented).toBe(false);
  tick(scheduled.startMs);
  expect(host.querySelector(".practice-tools")).toBe(tools);
  expect(host.querySelector(".tracking-wider")?.textContent).toBe("a");
});

it("accepts the first shared key at T before the scheduled callback runs", () => {
  vi.spyOn(performance, "now").mockReturnValue(scheduled.startMs);
  key("a", {}, scheduled.startMs - 1);
  expect(host.textContent).toContain("次　B");
  key("a", {}, scheduled.startMs);
  expect(host.textContent).toContain("次　C");
  tick(1);
  expect(host.textContent).toContain("次　C");
});

it("has no manual start, guards the first key and keeps the announced order across renders", () => {
  expect(host.textContent).toContain("3人で始めます");
  expect(host.textContent).not.toContain("で開始");
  expect(key("Enter").defaultPrevented).toBe(false);
  expect(key(" ").defaultPrevented).toBe(true);
  expect(key(" ", { isComposing: true }).defaultPrevented).toBe(false);
  expect(key(" ", { ctrlKey: true }).defaultPrevented).toBe(false);
  tick(1000);
  expect(host.querySelector('[role="status"]')!.textContent).toContain("3");
  tick(2999);
  key("a");
  expect(host.textContent).not.toContain("打/秒");
  tick(1);
  expect(host.textContent).toContain("打/秒");
  expect(host.textContent).toContain("次　B");
  key("a", { repeat: true });
  key("a", {}, 3999);
  expect(host.textContent).toContain("次　B");
  expect(host.querySelector(".live-accuracy")?.textContent).toBe("正確率—");
  key("a", {}, 4000);
  expect(host.querySelector(".live-accuracy")?.textContent).toBe("正確率100.0 %");
  expect(host.textContent).toContain("次　C");
  act(() => root.render(game()));
  key("b");
  expect(host.textContent).toContain("次　D");
  tick(59999);
  key("x");
  tick(1);
  key("c");
  expect(finished).toHaveBeenCalledTimes(1);
  expect(finished.mock.calls[0][0]).toMatchObject({
    correctKeys: 2, missKeys: 1, durationMs: 60000,
    wordLogs: [{ wordId: "a", completedAtMs: 0 }, { wordId: "b" },
      { wordId: "c", completedAtMs: 60000, correctKeys: 0, missKeys: 1, completed: false }],
  });
  expect(skipped).not.toHaveBeenCalled();
});

it("lets controls keep Enter and Space and makes Esc a one-time withdrawal", () => {
  const controls = ["a", "button", "input", "select", "span"].map(tag => {
    const el = host.appendChild(document.createElement(tag));
    if (tag === "span") el.setAttribute("role", "switch");
    return el;
  });
  for (const elapsed of [1000, 3000]) {
    tick(elapsed);
    expect(key(" ", { repeat: true }).defaultPrevented).toBe(true);
    for (const el of controls) {
      expect(key(" ", {}, performance.now(), el).defaultPrevented).toBe(false);
      expect(key("Enter", {}, performance.now(), el).defaultPrevented).toBe(false);
    }
  }
  key("Escape");
  key("Enter");
  tick(60000);
  expect(aborted).toHaveBeenCalledTimes(1);
  expect(finished).not.toHaveBeenCalled();
});

it("skips a page hidden at T, including after it becomes visible", () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  tick(4500);
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  key("a");
  expect(skipped).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain("打/秒");
  expect(host.querySelector(".tracking-wider")).toBeNull();
  expect(finished).not.toHaveBeenCalled();
});

it("continues the original timer across a mid-game absence", () => {
  tick(5000);
  key("a");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  key("b");
  tick(58000);
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(host.textContent).toContain("次　C");
  tick(1000);
  expect(finished.mock.calls[0][0]).toMatchObject({ durationMs: 60000, correctKeys: 1, missKeys: 0 });
});
