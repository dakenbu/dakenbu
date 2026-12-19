// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { soundEngine } from "../lib/sound";
import { PassageBoard } from "../practice/PassageBoard";
import { PassageRun } from "../practice/PracticePage";
import { createCheerPlayer } from "../training/cheer-voices";
import { createCheers } from "../training/cheers";
import { begin, result, strike, type Run } from "../training/lessons";
import { Practice } from "../training/Practice";
import TrainingPage from "../training/TrainingPage";
import { ChallengeBoard } from "./ChallengeBoard";
import { TypingGame, type TypingRunSummary } from "./TypingGame";

const words = [
  { id: "one", display: "一つ", reading: "ひとつ" },
  { id: "tomorrow", display: "明日", reading: "あした" },
];
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  HTMLElement.prototype.scrollIntoView = vi.fn();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const field = () => host.querySelector("input")!;
const click = (selector: string) => act(() => host.querySelector<HTMLButtonElement>(selector)!.click());

function press(key: string, target: EventTarget = document.activeElement!, options?: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  act(() => { target.dispatchEvent(event); });
  return event;
}

function type(text: string) {
  for (const key of text) act(() => {
    field().value = key;
    field().dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: key }));
  });
}

// jsdom lacks native modal focus management. Simulate only that browser
// behavior and exercise the real React handlers on both sides of the dialog.
function mockModal(dialog: HTMLDialogElement) {
  const previous = document.activeElement as HTMLElement;
  dialog.showModal = () => {
    dialog.open = true;
    dialog.querySelector("button")!.focus();
  };
  dialog.close = () => {
    dialog.open = false;
    previous.focus();
    dialog.dispatchEvent(new Event("close"));
  };
}

function openSettings() {
  const dialog = host.querySelector("dialog")!;
  mockModal(dialog);
  click('[aria-label="練習設定"]');
  expect(dialog.open).toBe(true);
  return dialog;
}

it.each(["keyboards", "misses"])("shows storage errors even on a repeat sound selection (%s)", group => {
  const saved = vi.spyOn(soundEngine, "hasStorageError").mockReturnValue(false);
  act(() => root.render(createElement(TypingGame, {
    board: ChallengeBoard, packTitle: "腕試し", words, onComplete: vi.fn(),
  })));
  const dialog = openSettings();
  expect(dialog.textContent).toContain("このブラウザに自動保存");
  saved.mockReturnValue(true);
  click(`.${group} [aria-pressed="true"]`);
  expect(dialog.querySelector("footer [role=status]")?.textContent).toContain("設定を保存できませんでした");
});

it("finishes an ordered run just once after 60 seconds with digits, alternate readings and no extra log", () => {
  const onComplete = vi.fn<(summary: TypingRunSummary) => void>();
  const timer = vi.spyOn(window, "setInterval");
  act(() => root.render(createElement(TypingGame, {
    mode: "ordered", board: PassageBoard, packTitle: "長文", words, onComplete,
  })));
  const input = field();
  click(".exercise-start");
  expect(document.activeElement).toBe(input);
  type("１tsu");
  expect(host.querySelector(".prompt-japanese")?.textContent).toBe("明日");
  act(() => { vi.advanceTimersByTime(75_000); });
  expect(onComplete).not.toHaveBeenCalled();
  expect(timer).not.toHaveBeenCalled();
  type("asu");
  type("x");
  expect(onComplete).toHaveBeenCalledOnce();
  const [summary] = onComplete.mock.calls[0];
  expect(summary).toMatchObject({ durationMs: 75_000, completedWords: 2, correctKeys: 7, missKeys: 0 });
  expect(summary.wordLogs).toEqual([
    { wordId: "one", correctKeys: 4, missKeys: 0, completed: true, completedAtMs: 0 },
    { wordId: "tomorrow", correctKeys: 3, missKeys: 0, completed: true, completedAtMs: 75_000 },
  ]);
});

it("names the passage, focuses the result and retries from the first segment", () => {
  act(() => root.render(createElement(PassageRun, {
    passage: { id: "sample", title: "読みの確かめ", subject: "例", level: "教養編", segments: words },
  })));
  expect(document.title).toBe("読みの確かめ | 打鍵部");
  click(".exercise-start");
  type("1tsuasu");
  expect(document.activeElement).toBe(host.querySelector("[role=status] h2"));
  expect(document.activeElement?.textContent).toBe("最後まで打ちました");
  click("[role=status] button");
  expect(host.querySelector(".prompt-japanese")?.textContent).toBe("一つ");
  click(".exercise-start");
  expect(document.activeElement).toBe(field());
});

it("returns to the start immediately on Escape before completing the first segment", () => {
  act(() => root.render(createElement(TypingGame, {
    mode: "ordered", board: PassageBoard, packTitle: "長文", words, onComplete: vi.fn(),
  })));
  click(".exercise-start");
  type("hi");
  press("Escape");
  expect(host.querySelector(".exercise-start")).toBeTruthy();
  expect(host.querySelector("dialog[open]")).toBeNull();
});

it("protects completed segments on Escape and starts over only after confirmation", () => {
  const onComplete = vi.fn();
  act(() => root.render(createElement(TypingGame, {
    mode: "ordered", board: PassageBoard, packTitle: "長文", words, onComplete,
  })));
  click(".exercise-start");
  const dialog = host.querySelector<HTMLDialogElement>('dialog[aria-label="練習を中断しますか？"]')!;
  mockModal(dialog);
  type("1tsua");
  press("Escape", field(), { isComposing: true });
  expect(dialog.open).toBe(false);
  press("Escape");
  expect(dialog.open).toBe(true);
  press("s", document.body);
  click("dialog[open] footer button:first-child");
  expect(document.activeElement).toBe(field());
  expect(host.querySelector(".prompt-done")?.textContent).toBe("a");
  press("Escape", document.body);
  expect(dialog.open).toBe(true);
  click("dialog[open] footer button:last-child");
  expect(dialog.open).toBe(false);
  expect(host.querySelector(".prompt-japanese")?.textContent).toBe("一つ");
  expect(onComplete).not.toHaveBeenCalled();
  click(".exercise-start");
  type("hitotsuashita");
  expect(onComplete).toHaveBeenCalledOnce();
  expect(onComplete.mock.calls[0][0]).toMatchObject({ completedWords: 2, correctKeys: 13, missKeys: 0 });
});

it.each([
  "compositionend", "input", "commit-first", "commit-last", "cancel",
  "deleteByComposition", "deleteCompositionText", "commit-only", "delete-after-end",
])("counts a full-width digit exactly once via %s", finish => {
  act(() => root.render(createElement(TypingGame, {
    mode: "ordered", board: PassageBoard, packTitle: "長文", words, onComplete: vi.fn(),
  })));
  click(".exercise-start");
  if (finish !== "commit-only") act(() => {
    field().value = "１";
    field().dispatchEvent(new InputEvent("input", {
      data: "１", bubbles: true, isComposing: true, inputType: "insertCompositionText",
    }));
  });
  expect(host.querySelector(".prompt-done")?.textContent).toBe("");
  const commit = () => act(() => {
    field().value = "１";
    field().dispatchEvent(new InputEvent("input", { data: "１", bubbles: true, inputType: "insertFromComposition" }));
  });
  if (finish === "input") type("１");
  const remove = (inputType: string) => act(() => {
    field().value = "";
    field().dispatchEvent(new InputEvent("input", { data: "", bubbles: true, inputType }));
  });
  const deleteFirst = finish === "deleteByComposition" || finish === "deleteCompositionText";
  if (deleteFirst) remove(finish);
  if (finish === "commit-first" || finish === "commit-only" || deleteFirst) commit();
  act(() => {
    field().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: finish === "cancel" ? "" : "１" }));
  });
  if (finish === "delete-after-end") remove("deleteByComposition");
  if (finish === "commit-last" || finish === "delete-after-end") commit();
  expect(host.querySelector(".prompt-done")?.textContent).toBe(finish === "cancel" ? "" : "1");
  expect(host.querySelector(".exercise-stats")?.textContent).toContain("100.0");
  type(finish === "cancel" ? "hitotsu" : "tsu");
  expect(host.querySelector(".prompt-japanese")?.textContent).toBe("明日");
});

it.each([
  ["十一回", "じゅういっかい", "", "kai"],
  ["一つと一つ", "ひとつとひとつ", "tuto", "tu"],
])("accepts the same committed digit twice in %s", (display, reading, between, suffix) => {
  const onComplete = vi.fn();
  act(() => root.render(createElement(TypingGame, {
    mode: "ordered", board: PassageBoard, packTitle: "長文", onComplete,
    words: [{ id: "one", display, reading }],
  })));
  click(".exercise-start");
  for (let i = 0; i < 2; i++) act(() => {
    if (i && between) {
      for (const key of between) press(key, field(), { code: "Key" + key.toUpperCase() });
    } else {
      field().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    }
    field().value = "１";
    field().dispatchEvent(new InputEvent("input", {
      data: "１", bubbles: true, isComposing: i === 0, inputType: i ? "insertFromComposition" : "insertCompositionText",
    }));
    field().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "１" }));
  });
  type(suffix);
  expect(onComplete.mock.calls[0][0]).toMatchObject({ correctKeys: 2 + between.length + suffix.length, missKeys: 0 });
});

it("pairs physical key releases on a JIS keyboard, numpad and slash key", () => {
  const down = vi.spyOn(soundEngine, "press");
  const up = vi.spyOn(soundEngine, "release");
  act(() => root.render(createElement(TypingGame, {
    mode: "ordered", board: PassageBoard, packTitle: "長文", words, onComplete: vi.fn(),
  })));
  click(".exercise-start");
  for (const [key, code] of [["1", "Numpad1"], ["'", "Digit7"], ["/", "Slash"]]) {
    const event = press(key, field(), { code });
    expect(event.defaultPrevented).toBe(true);
    field().dispatchEvent(new KeyboardEvent("keyup", { key, code, bubbles: true }));
    expect(down).toHaveBeenLastCalledWith(code, key, expect.any(String));
    expect(up).toHaveBeenLastCalledWith(code);
  }
  type("/");
  expect(down).toHaveBeenLastCalledWith("Slash", "/", "miss");
});

it("accepts hardware keydown alone after a dialog and leaves software input and IME to the field", () => {
  const down = vi.spyOn(soundEngine, "press");
  act(() => root.render(createElement(TypingGame, {
    mode: "ordered", board: PassageBoard, packTitle: "長文", words, onComplete: vi.fn(),
  })));
  click(".exercise-start");
  const dialog = openSettings();
  act(() => dialog.close());
  expect(document.activeElement).toBe(field());
  for (const options of [{ isComposing: true }, { ctrlKey: true }, { keyCode: 229 }, { cancelable: false }]) {
    expect(press("h", field(), { code: "KeyH", ...options }).defaultPrevented).toBe(false);
  }
  expect(press(" ", field(), { code: "Space" }).defaultPrevented).toBe(false);
  expect(press("Enter", field(), { code: "Enter" }).defaultPrevented).toBe(false);
  expect(down).not.toHaveBeenCalled();
  expect(press("H", field(), { code: "KeyH", shiftKey: true }).defaultPrevented).toBe(true);
  expect(press("i", field(), { code: "" }).defaultPrevented).toBe(false);
  type("i");
  expect(host.querySelector(".prompt-done")?.textContent).toBe("hi");
  expect(down).toHaveBeenCalledTimes(2);
});

it("keeps the board controls visible when a software keyboard reduces the viewport", () => {
  const viewport = Object.assign(new EventTarget(), { height: 844, scale: 1, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  const scroll = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
  act(() => root.render(createElement(TypingGame, {
    mode: "ordered", board: PassageBoard, packTitle: "長文", words, onComplete: vi.fn(),
  })));
  click(".exercise-start");
  const board = host.querySelector<HTMLElement>(".exercise")!;
  vi.spyOn(board, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -20, 350, 280));
  vi.spyOn(field(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 133, 310, 72));
  viewport.height = 400;
  act(() => { viewport.dispatchEvent(new Event("resize")); });
  expect(board.dataset.compact).toBe("true");
  expect(scroll).toHaveBeenCalledWith({ top: -28, behavior: "instant" });
  viewport.scale = 2;
  act(() => { viewport.dispatchEvent(new Event("resize")); });
  expect(scroll).toHaveBeenCalledOnce();
});

it("keeps settings keys out of play, restores input, and counts elapsed time in a timed run", () => {
  const onComplete = vi.fn();
  act(() => root.render(createElement(TypingGame, { board: ChallengeBoard, packTitle: "腕試し", words, onComplete })));
  const before = openSettings();
  for (const key of [" ", "Enter"]) {
    expect(press(key).defaultPrevented).toBe(false);
    expect(press(key, document.body).defaultPrevented).toBe(false);
  }
  expect(host.querySelector(".exercise-start")).toBeTruthy();
  act(() => before.close());
  click(".exercise-start");
  type("hi");
  const dialog = openSettings();
  for (const key of ["x", " ", "Enter", "Escape"]) {
    expect(press(key).defaultPrevented).toBe(false);
    expect(press(key, document.body).defaultPrevented).toBe(false);
  }
  act(() => { vi.advanceTimersByTime(15_000); });
  click('[aria-label="設定を閉じる"]');
  expect(dialog.open).toBe(false);
  expect(document.activeElement).toBe(field());
  type("totu");
  act(() => { vi.advanceTimersByTime(45_000); });
  expect(onComplete).toHaveBeenCalledOnce();
  expect(onComplete.mock.calls[0][0]).toMatchObject({
    durationMs: 60_000, completedWords: 1, correctKeys: 6, missKeys: 0,
  });
});

it("ends at the deadline even when returning from a throttled background tab", () => {
  const onComplete = vi.fn();
  const timer = vi.spyOn(window, "setInterval");
  const cancel = vi.spyOn(window, "clearInterval");
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  act(() => root.render(createElement(TypingGame, { board: ChallengeBoard, packTitle: "腕試し", words, onComplete })));
  click(".exercise-start");
  type("h");
  now.mockReturnValue(82_000);
  type("i");
  expect(onComplete).toHaveBeenCalledOnce();
  expect(onComplete.mock.calls[0][0]).toMatchObject({
    durationMs: 60_000, completedWords: 0, correctKeys: 1,
    wordLogs: [{ wordId: "one", completedAtMs: 60_000, completed: false, correctKeys: 1 }],
  });
  expect(host.querySelector(".exercise-start")).toBeTruthy();
  expect(document.activeElement).not.toBe(field());
  expect(timer).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledWith(timer.mock.results[0].value);
  act(() => { vi.advanceTimersByTime(90_000); });
  expect(onComplete).toHaveBeenCalledOnce();
});

it("leaves Enter and Space on controls, links and editable fields alone", () => {
  act(() => root.render(createElement(TypingGame, { packTitle: "腕試し", words, onComplete: vi.fn() })));
  const controls = host.appendChild(document.createElement("section"));
  controls.innerHTML = '<a href="#">link</a><button>button</button><input><div role="switch"></div><summary>more</summary><div contenteditable></div>';
  for (const element of controls.children) {
    for (const key of ["Enter", " "]) expect(press(key, element).defaultPrevented).toBe(false);
  }
  expect(press(" ", document.body).defaultPrevented).toBe(true);
  expect(host.textContent).toContain("終了");
});

it("does not start twice or notify a parent after leaving during a pending request", async () => {
  let resolve!: () => void;
  const pending = new Promise<void>(done => { resolve = done; });
  const onStartSession = vi.fn(() => pending);
  const onPlayingChange = vi.fn();
  act(() => root.render(createElement(TypingGame, {
    board: ChallengeBoard, packTitle: "腕試し", words, onStartSession, onPlayingChange, onComplete: vi.fn(),
  })));
  click(".exercise-start");
  press("Escape");
  press(" ", document.body);
  expect(host.textContent).toContain("準備中");
  expect(onStartSession).toHaveBeenCalledOnce();
  act(() => root.render(null));
  await act(async () => { resolve(); await pending; });
  expect(onPlayingChange).not.toHaveBeenCalledWith(true);
});

it("releases the field after a rejected start and accepts a retry", async () => {
  const onStartSession = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce();
  act(() => root.render(createElement(TypingGame, {
    board: ChallengeBoard, packTitle: "腕試し", words, onStartSession, onComplete: vi.fn(),
  })));
  const start = () => host.querySelector<HTMLButtonElement>(".exercise-start")!.click();
  await act(async () => start());
  expect(document.activeElement).not.toBe(field());
  await act(async () => start());
  expect(document.activeElement).toBe(field());
  type("hi");
  expect(host.querySelector(".prompt-done")?.textContent).toBe("hi");
});

it("ignores layout shortcuts on the dialog backdrop and clears stale shortcut notices", async () => {
  act(() => root.render(createElement(TrainingPage, {})));
  const dialog = openSettings();
  const shortcut = () => press("@", document.body, { shiftKey: true, code: "Digit2" });
  shortcut();
  expect(host.textContent).not.toContain("US を選びました");
  act(() => dialog.close());
  await act(async () => { shortcut(); });
  expect(host.textContent).toContain("US を選びました");
  openSettings();
  const picker = dialog.querySelector("input[type=range]")!;
  for (const value of ["0", "1"]) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(picker, value);
      picker.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  expect(host.textContent).not.toContain("US を選びました");
});

it.each(["before", "settings", "outside"] as const)("preserves exam accuracy and only omits speed after a break (%s)", target => {
  const initial = begin("test5", false);
  const run = target === "before" ? initial
    : [...initial.target.slice(0, -1)].reduce((prev, key, i) => strike(prev, key, i), initial);
  const onDone = vi.fn<(run: Run) => void>();
  act(() => root.render(createElement(Practice, {
    id: "test5", initial: run, cheer: false, layout: "jis", player: createCheerPlayer(),
    cheers: createCheers(), onGuide: vi.fn(), onCheer: vi.fn(), onLayout: vi.fn(), onExit: vi.fn(), onDone,
  })));
  if (target !== "outside") {
    const dialog = openSettings();
    act(() => { vi.advanceTimersByTime(30_000); });
    act(() => dialog.close());
    expect(host.textContent).not.toContain("お題をクリック");
  } else {
    act(() => field().blur());
    expect(host.textContent).toContain("お題をクリック");
    act(() => { vi.advanceTimersByTime(30_000); });
    act(() => field().focus());
  }
  expect(document.activeElement).toBe(field());
  if (target === "before") {
    for (const key of initial.target.slice(0, -1)) press(key);
    act(() => { vi.advanceTimersByTime(20_000); });
  }
  press(initial.target.at(-1)!);
  expect(onDone).toHaveBeenCalledOnce();
  expect(result("test5", onDone.mock.calls[0][0])).toEqual({
    passed: true, accuracy: 100, speed: target === "before" ? 1.95 : null,
  });
});
