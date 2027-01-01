// @vitest-environment jsdom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { soundEngine } from "../lib/sound";
import * as typingQueue from "../lib/typing-queue";
import EndurancePractice from "../practice/EndurancePractice";
import { MinuteChart } from "../practice/MinuteChart";
import type { KeyCounts } from "../practice/endurance-stats";
import { clearRecord, readEndurance } from "../practice/endurance-storage";
import { PassageBoard } from "../practice/PassageBoard";
import { PassageRun } from "../practice/LongTextPage";
import * as audio from "../training/cheer-voices";
import { createCheers, lines } from "../training/cheers";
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

const field = () => host.querySelector<HTMLInputElement>('input[type="text"]')!;
const click = (selector: string) => act(() => host.querySelector<HTMLButtonElement>(selector)!.click());

function press(key: string, target: EventTarget = document.activeElement!, options?: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  act(() => { target.dispatchEvent(event); });
  return event;
}

function startWithShortcut(key = " ") {
  // jsdom has no layout. Give only the current board's shortcut a visible box.
  const hint = host.querySelector("kbd.keycap-badge-on-pine")!;
  vi.spyOn(hint, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 180, 52, 24));
  return press(key);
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

function openSettings(label = "練習設定") {
  const dialog = host.querySelector("dialog")!;
  mockModal(dialog);
  click(`[aria-label="${label}"]`);
  expect(dialog.open).toBe(true);
  return dialog;
}

it("試し打ちで打鍵音の読込失敗と保存失敗を区別し、説明と入力を保つ", async () => {
  vi.resetModules();
  const proto = HTMLDialogElement.prototype;
  const originalModal = proto.showModal;
  proto.showModal = function () { this.open = true; };
  const key = "dakenbu_sound_enabled";
  const read = Storage.prototype.getItem;
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name) {
    if (name === key) throw new DOMException("Unavailable", "SecurityError");
    return read.call(this, name);
  });
  const write = vi.spyOn(Storage.prototype, "setItem");
  try {
    const { default: Guide } = await import("../pages/RomajiGuidePage");
    act(() => root.render(createElement(Guide)));
    click("#lookup tbody button");
    const dialog = host.querySelector("dialog")!;
    const warning = () => dialog.querySelector("[role=alert]")?.textContent;
    expect(warning()).toContain("読み込め");
    expect(warning()).not.toContain("保存できませんでした");
    expect(warning()).toContain("打鍵音はオン");
    expect(dialog.textContent).toContain("試し打ちは成績に残りません");
    expect(write).not.toHaveBeenCalled();
    click("dialog [role=group] button");
    const typed = dialog.querySelector("input")!.value;
    expect(typed).not.toBe("");
    write.mockImplementationOnce(() => { throw new DOMException("Full", "QuotaExceededError"); });
    click("dialog button[aria-pressed]");
    expect(warning()).toContain("保存できませんでした");
    expect(warning()).not.toContain("読み込め");
    expect(warning()).toContain("再読み込みで戻る");
    expect(warning()).toContain("設定し直して");
    expect(dialog.querySelector("button[aria-pressed]")?.getAttribute("aria-pressed")).toBe("false");
    expect(dialog.textContent).toContain("試し打ちは成績に残りません");
    expect(dialog.querySelector("input")!.value).toBe(typed);
    click("dialog button[aria-pressed]");
    expect(warning()).toBeUndefined();
    expect(read.call(localStorage, key)).toBe("true");
    expect(dialog.querySelector("input")!.value).toBe(typed);
  } finally {
    localStorage.removeItem(key);
    proto.showModal = originalModal;
    vi.resetModules();
  }
});

it.each([
  ["keyboards", "dakenbu_sound_keyboard", "mechanical"],
  ["misses", "dakenbu_sound_miss", "buzz"],
])("shows storage errors even on a repeat sound selection (%s)", async (group, key, value) => {
  vi.resetModules();
  const { TypingGame } = await import("./TypingGame");
  const { ChallengeBoard } = await import("./ChallengeBoard");
  act(() => root.render(createElement(TypingGame, {
    board: ChallengeBoard, packTitle: "腕試し", words, onComplete: vi.fn(),
  })));
  const dialog = openSettings("音の設定");
  const selected = `.${group} [aria-pressed="true"]`;
  try {
    expect(dialog.textContent).toContain("このブラウザに自動保存");
    click(selected);
    expect(localStorage.getItem(key)).toBe(value);
    expect(dialog.querySelector("footer [role=status]")).toBeNull();
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    click(selected);
    expect(write).toHaveBeenCalledExactlyOnceWith(key, value);
    expect(write.mock.contexts[0]).toBe(localStorage);
    const error = () => dialog.querySelector("footer [role=status]")?.textContent;
    const label = group === "keyboards" ? "打鍵音の種類" : "ミス音";
    expect(error()).toContain(label + "を保存できませんでした");
    click(group === "keyboards" ? '.misses [aria-pressed="true"]' : '.keyboards [aria-pressed="true"]');
    expect(error()).toContain(label);
    click(selected);
    expect(error()).toBeUndefined();
    expect(dialog.textContent).toContain("このブラウザに自動保存");
  } finally {
    localStorage.removeItem("dakenbu_sound_keyboard");
    localStorage.removeItem("dakenbu_sound_miss");
    vi.resetModules();
  }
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

it("keeps native reading keys in the passage even when the start hint is visible", () => {
  act(() => root.render(createElement(TypingGame, {
    mode: "ordered", board: PassageBoard, packTitle: "長文", words, onComplete: vi.fn(),
  })));
  const text = host.querySelector<HTMLElement>('[role="region"][aria-label="全文"]')!;
  vi.spyOn(host.querySelector(".exercise-start kbd")!, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 180, 52, 24));
  expect(text.tabIndex).toBe(0);
  text.focus();
  for (const key of [" ", "Enter", "ArrowDown"]) expect(press(key).defaultPrevented).toBe(false);
  expect(host.querySelector(".exercise-start")).not.toBeNull();
  text.blur();
  expect(press(" ").defaultPrevented).toBe(true);
  expect(host.querySelector(".prompt-cursor")).not.toBeNull();
});

it.each([" ", "Enter"])("only takes the page shortcut %j when the board's hint is fully visible", key => {
  act(() => root.render(createElement(TypingGame, { board: ChallengeBoard, packTitle: "公開", words, onComplete: vi.fn() })));
  host.prepend(document.createElement("header"));
  const bar = host.querySelector("header")!;
  bar.className = "sticky";
  vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 80));
  const hint = vi.spyOn(host.querySelector(".exercise-start kbd")!, "getBoundingClientRect");
  for (const box of [new DOMRect(), new DOMRect(0, 60, 50, 24), new DOMRect(0, innerHeight - 12, 50, 24)]) {
    hint.mockReturnValue(box);
    expect(press(key).defaultPrevented).toBe(false);
    expect(host.querySelector(".start-countdown")).toBeNull();
  }
  hint.mockReturnValue(new DOMRect(20, 100, 50, 24));
  expect(press(key).defaultPrevented).toBe(true);
  expect(host.querySelector(".start-countdown")).not.toBeNull();
});

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

function expectAccuracy(value: string) {
  expect(host.querySelector(".live-accuracy")?.textContent?.replaceAll(" ", "")).toBe("正確率" + value);
}

function expectNoPrompt() {
  expect(host.textContent).not.toMatch(/一つ|ひとつ|hitotu|hitotsu|明日|あした|ashita/);
  expect(host.querySelector(".prompt-japanese, .prompt-reading, .prompt-guide, .next-prompt, .tracking-wider")).toBeNull();
  expect(host.querySelector('input[aria-describedby]')).toBeNull();
}

it("uses a visible trial shortcut, preserves the preview and cancels without a score", () => {
  const abortRef = createRef<() => void>();
  const onComplete = vi.fn();
  const onPlayingChange = vi.fn();
  act(() => root.render(createElement(TypingGame, {
    startMode: "firstKey", packTitle: "デモ", words, abortRef, onComplete, onPlayingChange,
    renderFirstKeyPreview: ({ word, guide, shortcutRef }) =>
      createElement("kbd", { ref: shortcutRef, "aria-label": word.display }, guide),
  })));
  const hint = host.querySelector("kbd")!;
  expect(hint.getAttribute("aria-label")).toBe("一つ");
  const preview = hint.textContent;
  const bounds = vi.spyOn(hint, "getBoundingClientRect");
  bounds.mockReturnValue(new DOMRect());
  expect(press(" ").defaultPrevented).toBe(false);
  bounds.mockReturnValue(new DOMRect(20, 120, 52, 24));
  expect(press(" ").defaultPrevented).toBe(true);
  expect(host.querySelector(".tracking-wider")?.textContent).toBe(preview);
  expect(onPlayingChange).not.toHaveBeenCalled();
  act(() => abortRef.current!());
  expect(host.querySelector("kbd")?.textContent).toBe(preview);
  advance(60_000);
  expect(onComplete).not.toHaveBeenCalled();
});

it.each(["h", "x"])("starts the demo clock on the first judged key (%s), including a mistake", first => {
  const onComplete = vi.fn();
  const onKeyJudged = vi.fn();
  const onPlayingChange = vi.fn();
  const onFocusModeChange = vi.fn();
  const cue = vi.spyOn(soundEngine, "playStart");
  act(() => root.render(createElement(TypingGame, {
    startMode: "firstKey", packTitle: "デモ", words, onComplete, onKeyJudged, onPlayingChange, onFocusModeChange,
  })));
  expect(host.textContent).toContain("一つ");
  startWithShortcut();
  expect(onFocusModeChange).toHaveBeenCalledWith(true);
  expect(host.textContent).toContain("最初の1打で計測開始");
  expect(host.textContent).toContain("一つ");
  press(" ", document.body, { repeat: true });
  press(" ");
  press("Enter");
  press("h", document.body, { isComposing: true });
  press("Process");
  press("１");
  press("h", document.body, { repeat: true });
  press("c", document.body, { metaKey: true });
  advance(90_000);
  expect(host.textContent).toContain("60.0 秒");
  expectAccuracy("—");
  expect(onKeyJudged).not.toHaveBeenCalled();
  expect(onPlayingChange).not.toHaveBeenCalled();
  expect(cue).not.toHaveBeenCalled();
  press(first);
  expectAccuracy(first === "h" ? "100.0%" : "0.0%");
  expect(onPlayingChange.mock.calls).toEqual([[true]]);
  expect(cue).toHaveBeenCalledOnce();
  expect(onKeyJudged).toHaveBeenCalledWith(first, expect.objectContaining({ accepted: first === "h" }), 0, expect.any(Number));
  for (const key of first === "h" ? "itotsu" : "hitotsu") press(key);
  expect(host.textContent).toContain("明日");
  advance(59_999);
  expect(onComplete).not.toHaveBeenCalled();
  advance(1);
  expect(onComplete).toHaveBeenCalledOnce();
  expect(onComplete.mock.calls[0][0]).toMatchObject({
    durationMs: 60_000, completedWords: 1, correctKeys: 7, missKeys: first === "h" ? 0 : 1,
    wordLogs: [{ wordId: "one", completedAtMs: 0 }],
  });
  expect(onFocusModeChange.mock.calls).toEqual([[true], [false]]);
  expect(onPlayingChange.mock.calls).toEqual([[true], [false]]);
});

it.each(["firstKey", "countdown"] as const)("cancels %s without a start, score or partial result and lets the user retry", startMode => {
  const onPlayingChange = vi.fn();
  const onComplete = vi.fn();
  const onAbort = vi.fn();
  act(() => root.render(createElement(TypingGame, {
    startMode, words, packTitle: "腕試し", onPlayingChange, onComplete, onAbort,
  })));
  click(".btn-keycap");
  advance(1500);
  press("Escape");
  advance(70_000);
  expect(host.textContent).toContain("で開始");
  if (startMode === "countdown") expectNoPrompt();
  expect(onPlayingChange).not.toHaveBeenCalled();
  expect(onComplete).not.toHaveBeenCalled();
  expect(onAbort).not.toHaveBeenCalled();
  startWithShortcut("Enter");
  advance(3000);
  press("h");
  expect(onPlayingChange.mock.calls).toEqual([[true]]);
  press("Escape");
  expect(onAbort).toHaveBeenCalledWith(0);
  if (startMode === "countdown") expectNoPrompt();
});

it("reveals the room prompt, reading, romaji and next word together at the start instant", () => {
  act(() => root.render(createElement(TypingGame, { packTitle: "個人プレイ", words, onComplete: vi.fn() })));
  const board = host.querySelector(".room-stage");
  expect(board?.querySelector(".stage-title")?.textContent).toBe("個人プレイ");
  expect(board?.querySelector(".start-countdown")).toBeNull();
  expectNoPrompt();
  expect(host.textContent).not.toContain("読み込み中");
  startWithShortcut();
  for (const seconds of [3, 2, 1]) {
    expectNoPrompt();
    expectAccuracy("—");
    expect(host.querySelector(".room-stage")).toBe(board);
    expect(board?.querySelector(".stage-title")).toBeNull();
    expect(host.querySelector(".start-countdown")?.textContent).toBe(`開始まで${seconds}秒`);
    advance(seconds === 1 ? 999 : 1000);
  }
  expectNoPrompt();
  advance(1);
  expect(host.querySelector(".room-stage")).toBe(board);
  expect(board?.querySelector(".stage-cue")?.textContent).toBe("一つ");
  expect(host.querySelector(".start-countdown")).toBeNull();
  expect(host.textContent).toContain("一つひとつ");
  expect(host.querySelector(".tracking-wider")?.textContent).toBe("hitotsu");
  expect(host.textContent).toContain("次　明日");
  expectAccuracy("—");
});

it("distinguishes no input from a first miss and clears accuracy on restart", () => {
  act(() => root.render(createElement(TypingGame, { packTitle: "個人プレイ", words, onComplete: vi.fn() })));
  startWithShortcut();
  advance(3000);
  advance(15_000);
  expectAccuracy("—");
  press("x");
  expectAccuracy("0.0%");
  press("h");
  expectAccuracy("50.0%");
  press("Escape");
  startWithShortcut();
  expectAccuracy("—");
  advance(3000);
  expectAccuracy("—");
  press("h");
  expectAccuracy("100.0%");
});

it("keeps an empty pack disabled even though a loaded pack also has no preview", () => {
  const start = vi.fn();
  act(() => root.render(createElement(TypingGame, {
    board: ChallengeBoard, packTitle: "腕試し", words: [], onStartSession: start, onComplete: vi.fn(),
  })));
  expect(host.querySelector<HTMLButtonElement>(".exercise-start")?.disabled).toBe(true);
  click(".exercise-start");
  press(" ");
  expect(start).not.toHaveBeenCalled();
  expectNoPrompt();
});

it("hides the prompt through session creation and countdown while keeping the field and full time", async () => {
  const onKeyJudged = vi.fn();
  const onPlayingChange = vi.fn();
  const onComplete = vi.fn();
  const cue = vi.spyOn(soundEngine, "playStart");
  let resolve!: () => void;
  const onStartSession = vi.fn(() => new Promise<void>(done => { resolve = done; }));
  act(() => root.render(createElement(TypingGame, {
    board: ChallengeBoard, packTitle: "腕試し", words, onStartSession, onKeyJudged, onComplete, onPlayingChange,
  })));
  const input = field();
  const guide = () => host.querySelector(".prompt-guide")!.textContent;
  expectNoPrompt();
  expect(host.querySelector(".stage-title")?.textContent).toBe("腕試し");
  expect(host.querySelector(".start-countdown")).toBeNull();
  expect(host.querySelector<HTMLButtonElement>(".exercise-start")?.disabled).toBe(false);
  click(".exercise-start");
  advance(5000);
  expect(host.textContent).toContain("準備中");
  expect(host.querySelector(".stage-title")?.textContent).toBe("腕試し");
  expect(host.querySelector(".start-countdown")).toBeNull();
  expectNoPrompt();
  expect(document.activeElement).toBe(input);
  await act(async () => resolve());
  for (const seconds of [3, 2, 1]) {
    expect(host.textContent).toContain(`開始まで${seconds}秒`);
    expect(host.querySelector(".stage-title")).toBeNull();
    expect(host.querySelector(".exercise-stats")?.textContent).toContain("60.0 秒");
    expectAccuracy("—");
    expectNoPrompt();
    expect(document.activeElement).toBe(input);
    press(" ", document.body);
    press("Enter", document.body);
    type("hx");
    advance(seconds === 1 ? 999 : 1000);
  }
  press("h", input, { code: "KeyH" });
  expect(onStartSession).toHaveBeenCalledOnce();
  expect(onKeyJudged).not.toHaveBeenCalled();
  expect(onPlayingChange).not.toHaveBeenCalled();
  expect(cue).not.toHaveBeenCalled();
  advance(1);
  expect(cue).toHaveBeenCalledOnce();
  expect(onPlayingChange.mock.calls).toEqual([[true]]);
  expect(document.activeElement).toBe(input);
  expect(host.querySelector(".prompt-japanese")?.textContent).toBe("一つ");
  expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBe("ひとつ");
  expect(guide()).toBe("hitotsu");
  expect(host.querySelector(".start-countdown")).toBeNull();
  expect(host.querySelector(".next-prompt")?.textContent).toContain("明日");
  press("h", input, { code: "KeyH", repeat: true });
  expect(onKeyJudged).not.toHaveBeenCalled();
  expectAccuracy("—");
  press("h", input, { code: "KeyH" });
  expectAccuracy("100.0%");
  expect(onKeyJudged).toHaveBeenCalledOnce();
  expect(onKeyJudged.mock.calls[0][2]).toBe(0);
  advance(59_999);
  expect(onComplete).not.toHaveBeenCalled();
  advance(1);
  expect(onComplete.mock.calls[0][0]).toMatchObject({ durationMs: 60_000, correctKeys: 1, missKeys: 0 });
});

it.each(["page", "field", "software"])("judges a %s key at the start instant before the timeout, ignoring queued early input", source => {
  const onKeyJudged = vi.fn();
  const onPlayingChange = vi.fn();
  const onComplete = vi.fn();
  act(() => root.render(createElement(TypingGame, {
    board: ChallengeBoard, packTitle: "腕試し", words, onPlayingChange, onKeyJudged, onComplete,
  })));
  if (source === "page") startWithShortcut();
  else click(".exercise-start");
  const now = vi.spyOn(performance, "now").mockReturnValue(3000);
  for (const at of [2999, 3000]) {
    const target = source === "page" ? document.body : field();
    const event = source === "software"
      ? new InputEvent("input", { data: "h", inputType: "insertText", bubbles: true })
      : new KeyboardEvent("keydown", { key: "h", code: "KeyH", bubbles: true, cancelable: true });
    if (source === "software") field().value = "h";
    Object.defineProperty(event, "timeStamp", { value: at });
    act(() => { target.dispatchEvent(event); });
    expect(onKeyJudged).toHaveBeenCalledTimes(at === 3000 ? 1 : 0);
  }
  expect(onKeyJudged.mock.calls[0][2]).toBe(0);
  expect(onPlayingChange.mock.calls).toEqual([[true]]);
  now.mockReturnValue(63_000);
  press("Escape");
  expect(onComplete).toHaveBeenCalledOnce();
  expect(onComplete.mock.calls[0][0]).toMatchObject({ durationMs: 60_000, correctKeys: 1, missKeys: 0 });
});

it.each(["page", "field"])("ignores repeats of a late-delivered early key on the %s until release", source => {
  const onKeyJudged = vi.fn();
  const pressSound = vi.spyOn(soundEngine, "press");
  const onComplete = vi.fn();
  act(() => root.render(createElement(TypingGame, {
    board: ChallengeBoard, packTitle: "腕試し", words, onComplete, onKeyJudged,
  })));
  if (source === "page") startWithShortcut();
  else click(".exercise-start");
  const target = source === "page" ? document.body : field();
  advance(3000);
  const early = new KeyboardEvent("keydown", { key: "h", code: "KeyH", bubbles: true, cancelable: true });
  Object.defineProperty(early, "timeStamp", { value: 2999 });
  act(() => { target.dispatchEvent(early); });
  press("h", target, { code: "KeyH", repeat: true });
  expect(onKeyJudged).not.toHaveBeenCalled();
  expect(pressSound).not.toHaveBeenCalled();
  act(() => { target.dispatchEvent(new KeyboardEvent("keyup", { key: "h", code: "KeyH", bubbles: true })); });
  press("h", target, { code: "KeyH" });
  press("h", target, { code: "KeyH", repeat: true });
  expect(onKeyJudged).toHaveBeenCalledTimes(2);
  advance(60_000);
  expect(onComplete.mock.calls[0][0]).toMatchObject({ correctKeys: 1, missKeys: 1 });
});

it.each(["composition", "Process"])("uses event time for delayed %s input without including it in interval statistics", source => {
  const onKeyJudged = vi.fn();
  act(() => root.render(createElement(TypingGame, {
    board: ChallengeBoard, packTitle: "腕試し", words, onComplete: vi.fn(), onKeyJudged,
  })));
  startTimedExercise();
  for (const at of [2999, 3000]) {
    const composing = source === "composition";
    if (!composing) press("Process", field());
    const event = new InputEvent("input", {
      data: "h", inputType: composing ? "insertCompositionText" : "insertText", isComposing: composing, bubbles: true,
    });
    Object.defineProperty(event, "timeStamp", { value: at });
    field().value = composing && at === 3000 ? "hh" : "h";
    act(() => { field().dispatchEvent(event); });
    expect(onKeyJudged).toHaveBeenCalledTimes(at === 3000 ? 1 : 0);
  }
  expect(onKeyJudged).toHaveBeenCalledWith("h", expect.objectContaining({ accepted: true }), 0, null);
});

it("cancels a hidden countdown and does not revive it on return or after unmount", () => {
  const onPlayingChange = vi.fn();
  const onComplete = vi.fn();
  act(() => root.render(createElement(TypingGame, { packTitle: "腕試し", words, onPlayingChange, onComplete })));
  startWithShortcut();
  advance(2500);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  advance(3500);
  hidden.mockRestore();
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(host.textContent).toContain("で開始");
  expectNoPrompt();
  startWithShortcut();
  expect(host.textContent).toContain("開始まで3秒");
  act(() => root.render(null));
  advance(70_000);
  expect(onPlayingChange).not.toHaveBeenCalled();
  expect(onComplete).not.toHaveBeenCalled();
});

function startTimedExercise() {
  click(".exercise-start");
  advance(3000);
}

it("reveals a fixed endurance opening at the deadline and saves all ten minutes only on completion", () => {
  vi.spyOn(typingQueue, "shuffle").mockImplementation(items => [...items]);
  act(() => root.render(createElement(EndurancePractice)));
  for (const label of ["10分", "日常"]) {
    const button = Array.from(host.querySelectorAll<HTMLButtonElement>("fieldset button"))
      .find(el => el.textContent === label)!;
    act(() => button.click());
  }
  expect(host.textContent).toContain("全512問");
  expect(host.querySelector(".stage-title")?.textContent).toBe("日常　10分");
  expect(host.querySelector(".start-countdown")).toBeNull();
  const prompt = () => host.querySelector(".prompt-japanese")!.textContent;
  expectNoPrompt();
  const input = field();
  click(".exercise-start");
  advance(2999);
  expectNoPrompt();
  expectAccuracy("—");
  expect(document.activeElement).toBe(input);
  advance(1);
  expect(document.activeElement).toBe(input);
  expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuetext")).toBe("10:00");
  expect(prompt()).toBe("おはようございます");
  const next = host.querySelector(".next-prompt")!.textContent!.slice(1);
  const guide = host.querySelector(".prompt-guide")!.textContent!;
  expectAccuracy("—");
  type(guide);
  expectAccuracy("100.0%");
  expect(prompt()).toBe(next);
  act(() => { vi.advanceTimersByTime(599_950); });
  expect(readEndurance().records).toEqual({});
  type(host.querySelector(".prompt-cursor")!.textContent!);
  act(() => { vi.advanceTimersByTime(50); });
  expect(host.querySelector("h2")?.textContent).toBe("10分完走");
  const records = readEndurance().records["10:preset-ja-daily"];
  expect(records).toHaveLength(10);
  expect(records[0]).toEqual({ correct: guide.length, misses: 0 });
  expect(records[9]).toEqual({ correct: 1, misses: 0 });
  clearRecord("endurance");
  clearRecord("keys");
});

function startEndurance(reading: string) {
  vi.spyOn(typingQueue, "shuffle").mockReturnValue([{ id: "test", display: reading, reading }]);
  clearRecord("endurance");
  clearRecord("keys");
  act(() => root.render(createElement(EndurancePractice)));
  startTimedExercise();
  // Give the events a clock independent of the fake timer that ends the run.
  function send(target: EventTarget, event: Event, ms: number) {
    Object.defineProperty(event, "timeStamp", { value: performance.now() + ms });
    act(() => { target.dispatchEvent(event); });
  }
  return {
    key(key: string, ms: number, repeat = false) {
      send(document.activeElement!, new KeyboardEvent("keydown", {
        key, code: "Key" + key.toUpperCase(), bubbles: true, cancelable: true, repeat,
      }), ms);
    },
    input(key: string, ms: number, composing = false) {
      field().value = key;
      send(field(), new InputEvent("input", {
        data: key, inputType: composing ? "insertCompositionText" : "insertText", isComposing: composing, bubbles: true,
      }), ms);
    },
    finish(correct: number) {
      const name = "dakenbu_weakness_v1";
      expect(window.localStorage.getItem(name)).toBeNull();
      act(() => { vi.advanceTimersByTime(300_000); });
      expect(readEndurance().records["5:all"][0]).toEqual({ correct, misses: 0 });
      const [run]: KeyCounts[] = JSON.parse(window.localStorage.getItem(name)!).runs;
      clearRecord("endurance");
      clearRecord("keys");
      return run;
    },
  };
}

function chooseSetting(dialog: HTMLDialogElement, label: string) {
  act(() => {
    const button = Array.from(dialog.querySelectorAll("button")).find(node => (node.getAttribute("aria-label") ?? node.textContent) === label);
    expect(button, label).toBeDefined();
    button!.click();
  });
}

function mockVoices() {
  const voices = ["女性A", "女性B"].map((name, i) => ({
    id: "test-" + i, name, clips: new Map(lines.map(line => [line.id, `/test-${i}/${line.id}.wav`])),
  }));
  vi.spyOn(audio, "voices", "get").mockReturnValue(voices);
  return voices;
}

it("条件変更で耐久の回が切り替わったら、前のヤジの声と表示を引き継がない", () => {
  mockVoices();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const { key } = startEndurance("abc");
  const dialog = openSettings();
  for (const label of ["応援", "ヤジあり", "女性A", "完了"]) chooseSetting(dialog, label);
  for (const ms of [100, 200, 300]) key("z", ms);
  const cue = () => host.querySelector(".exercise-status [role=status]")?.textContent;
  expect(cue()).toBeTruthy();
  expect(play).toHaveBeenCalledOnce();
  expect(host.querySelector(".endurance-options")).toBeNull();
  press("Escape");
  click(".endurance-result button:not(.btn-keycap)");
  click(".endurance-times button:last-child");
  expect(pause).toHaveBeenCalledOnce();
  click(".exercise-start");
  act(() => { vi.advanceTimersByTime(3000); });
  expect(cue()).toBe("");
  clearRecord("endurance");
  clearRecord("keys");
});

it.each(["スタイル", "話者"])("耐久の終了直前に25ミリ秒ごとに%sを選び続けても、締切に最新の声で一度だけ完走を告げる", setting => {
  const voices = mockVoices();
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const { key } = startEndurance("abc");
  key("a", 100);
  act(() => { vi.advanceTimersByTime(299_800); });
  const dialog = openSettings();
  for (const label of ["応援", "ヤジあり", "女性B"]) chooseSetting(dialog, label);
  for (let i = 0; i < 8; i++) {
    chooseSetting(dialog, setting === "スタイル" ? "ヤジあり" : i % 2 ? "女性B" : "女性A");
    act(() => { vi.advanceTimersByTime(25); });
  }
  expect(host.querySelector(".endurance-result h2")?.textContent).toContain("5分完走");
  expect(dialog.isConnected).toBe(false);
  act(() => { vi.advanceTimersByTime(100); });
  expect(play).toHaveBeenCalledOnce();
  const clip = play.mock.contexts[0] as HTMLMediaElement;
  expect([...voices.find(voice => voice.name === "女性B")!.clips.values()]).toContain(clip.getAttribute("src"));
  clearRecord("endurance");
  clearRecord("keys");
});

it.each([299_999, 300_000, 300_001])("judges Escape at %d ms before the next endurance timer tick", elapsed => {
  const { key } = startEndurance("abc");
  key("a", 100);
  vi.spyOn(performance, "now").mockReturnValue(performance.now() + elapsed);
  press("Escape");
  const complete = elapsed >= 300_000;
  expect(host.querySelector(".endurance-result h2")?.textContent).toContain(complete ? "5分完走" : "途中終了");
  expect(!!readEndurance().records["5:all"]).toBe(complete);
  expect(!!localStorage.getItem("dakenbu_weakness_v1")).toBe(complete);
  clearRecord("endurance");
  clearRecord("keys");
});

it("keeps both endurance records on Escape and focuses the next action on retry or edit", () => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const { key } = startEndurance("abc");
  key("a", 100);
  act(() => { vi.advanceTimersByTime(300_000); });
  const previous = () => ["dakenbu_endurance_v1", "dakenbu_weakness_v1"].map(k => localStorage.getItem(k));
  const saved = previous();
  expect(saved.every(Boolean)).toBe(true);
  const retry = () => click(".endurance-result .btn-keycap");
  retry();
  expect(document.activeElement).toBe(host.querySelector(".exercise-start"));
  expect(press(" ").defaultPrevented).toBe(false);
  startTimedExercise();
  key("a", 200);
  key("b", 300);
  press("Escape");
  expect(host.querySelector(".endurance-result h2")?.textContent).toContain("途中終了");
  expect(previous()).toEqual(saved);
  retry();
  startTimedExercise();
  type("ab");
  act(() => { vi.advanceTimersByTime(300_000); });
  expect(host.querySelector(".endurance-stats")?.textContent).toContain("前回比 ＋1打");
  retry();
  click(".endurance-options button");
  const selected = () => host.querySelector(".endurance-times [aria-pressed=true]");
  expect(document.activeElement).toBe(selected());
  expect(press("Enter").defaultPrevented).toBe(false);
  startTimedExercise();
  press("Escape");
  click(".endurance-result button:not(.btn-keycap)");
  expect(document.activeElement).toBe(selected());
  clearRecord("endurance");
  clearRecord("keys");
});

it("updates the existing endurance status when a change cannot be saved", () => {
  clearRecord("endurance");
  clearRecord("keys");
  act(() => root.render(createElement(EndurancePractice)));
  const status = host.querySelector(".endurance-options [role=status]");
  expect(status?.textContent).toBe("");
  const blocked = () => { throw new Error("blocked"); };
  const save = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(blocked);
  click(".endurance-times button");
  expect(status?.textContent).toContain("条件を保存できませんでした");
  click(".endurance-times button");
  expect(status?.textContent).toBe("");
  save.mockImplementation(blocked);
  startTimedExercise();
  type(host.querySelector(".prompt-cursor")!.textContent!);
  act(() => { vi.advanceTimersByTime(180_000); });
  const heading = host.querySelector(".endurance-result h2")!;
  expect(document.activeElement).toBe(heading);
  const notice = document.getElementById(heading.getAttribute("aria-describedby")!);
  expect(notice?.textContent).toContain("保存できませんでした");
  save.mockRestore();
  clearRecord("endurance");
});

it.each([false, true])("clears a failed selection notice only when the conditions are saved (key history blocked: %s)", blockKeys => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  // A leading digit alone earns a point but does not write letter history.
  vi.spyOn(typingQueue, "shuffle").mockReturnValue([{ id: "model", display: "3Dモデルの回転", reading: "3dもでるのかいてん" }]);
  clearRecord("endurance");
  clearRecord("keys");
  act(() => root.render(createElement(EndurancePractice)));
  const setItem = Storage.prototype.setItem;
  let recovered = false;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (!recovered || (blockKeys && key === "dakenbu_weakness_v1")) throw new Error("blocked");
    setItem.call(this, key, value);
  });
  const notice = () => host.querySelector(".endurance-options [role=status]")?.textContent;
  const retry = () => click(".endurance-result .btn-keycap");
  click(".endurance-times button");
  expect(notice()).toContain("条件を保存できませんでした");
  recovered = true;
  startTimedExercise();
  press("Escape");
  retry();
  expect(notice()).toContain("条件を保存できませんでした");
  startTimedExercise();
  act(() => { vi.advanceTimersByTime(180_000); });
  retry();
  expect(notice()).toContain("条件を保存できませんでした");
  startTimedExercise();
  type("3d");
  act(() => { vi.advanceTimersByTime(180_000); });
  expect(readEndurance().conditions.minutes).toBe(3);
  expect(!!host.querySelector(".endurance-result [role=status]")).toBe(blockKeys);
  retry();
  expect(notice()).toBe("");
  clearRecord("endurance");
  clearRecord("keys");
});

it("shows the same non-perfect accuracy during endurance, on the record and in the minute chart", () => {
  const { key } = startEndurance("a");
  act(() => {
    key("b", 0);
    for (let i = 1; i <= 1999; i++) key("a", i * 25);
  });
  expect(host.querySelector(".exercise-stats")?.textContent).toContain("99.95 %");
  act(() => { vi.advanceTimersByTime(300_000); });
  expect(readEndurance().records["5:all"][0]).toEqual({ correct: 1999, misses: 1 });
  expect(host.querySelector(".endurance-stats")?.textContent).toContain("99.95%");
  click(".endurance-switch button:last-child");
  const chart = host.querySelector(".endurance-trend")!;
  expect(chart.getAttribute("aria-label")).toContain("1分目 99.95%");
  expect(chart.querySelector(".trend-value")?.textContent).toBe("99.95%");
  expect(chart.querySelector("title")?.textContent).toContain("99.95%");
  expect(host.querySelector(".endurance-minutes tbody td:last-child")?.textContent).toBe("99.95%");
  clearRecord("endurance");
  clearRecord("keys");
});

it("retains the last visible chart width when the endurance chart is hidden", () => {
  let resize!: () => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  const rows = [{ correct: 10, misses: 1 }, { correct: 20, misses: 2 }];
  act(() => root.render(createElement(MinuteChart, { intervals: rows })));
  const svg = host.querySelector("svg")!;
  const end = () => Number(svg.querySelector("line")!.getAttribute("x2"));
  expect(end()).toBeGreaterThan(0);
  const bounds = vi.spyOn(svg, "getBoundingClientRect");
  for (const [width, expected] of [[320, 318], [0, 318], [410, 408]]) {
    bounds.mockReturnValue(new DOMRect(0, 0, width, 154));
    act(() => resize());
    expect(end()).toBe(expected);
  }
});

it("times focused, page and software keys by event time and saves only on completion", () => {
  const { key, input, finish } = startEndurance("さっきのてんき");
  key("s", 100);
  key("a", 210);
  key("k", 315);
  key("k", 448);
  key("i", 690);
  act(() => field().blur());
  key("n", 800);
  key("o", 925);
  act(() => field().focus());
  input("t", 1100);
  input("e", 1268);
  input("n", 1380);
  input("k", 1500);
  input("i", 1695);
  const run = finish(12);
  expect(run.kk.timing).toEqual({ plain: { 130: 1 } });
  expect(run.ki.timing).toEqual({ afterRepeat: { 240: 1 }, afterN: { 190: 1 } });
  expect(run.no.timing).toEqual({ plain: { 120: 1 } });
  expect(run.te.timing).toEqual({ plain: { 160: 1 } });
  expect(run.in.timing).toBeUndefined();
  expect(run.ot.timing).toBeUndefined();
});

it("keeps scores but excludes auto-repeat, IME and short interruptions from endurance timings", () => {
  const { key, input, finish } = startEndurance("abbcdefghijklmnop");
  key("a", 100);
  key("b", 200);
  key("b", 300, true);
  key("c", 400);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  key("d", 500);
  act(() => { field().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); });
  input("e", 600, true);
  act(() => { field().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })); });
  input("f", 700);
  press("g", field(), { repeat: true });
  input("g", 800);
  input("h", 900);
  act(() => { window.dispatchEvent(new Event("blur")); });
  key("i", 1000);
  act(() => field().blur());
  key("j", 1100);
  press("Process", document.body);
  key("k", 1200);
  key("l", 1300, true);
  key("m", 1400);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  key("n", 1500);
  hidden.mockRestore();
  key("o", 1600);
  key("p", 1700);
  const run = finish(17);
  expect(run.ab.timing).toEqual({ plain: { 100: 1 } });
  expect(run.op.timing).toEqual({ plain: { 100: 1 } });
  for (const pair of ["bb", "bc", "cd", "de", "ef", "fg", "gh", "hi", "ij", "jk", "kl", "lm", "mn", "no"]) {
    expect(run[pair], pair).toEqual({ count: 1, firstMiss: {} });
  }
});

it("breaks focused endurance timings on IME keys even without composition events", () => {
  const { key, input, finish } = startEndurance("abcdef");
  key("a", 100);
  expect(press("Process", field()).defaultPrevented).toBe(false);
  key("b", 200);
  key("c", 300);
  expect(press("Unidentified", field(), { keyCode: 229 }).defaultPrevented).toBe(false);
  input("d", 400);
  key("e", 500);
  key("f", 600);
  const run = finish(6);
  for (const pair of ["ab", "cd", "de"]) expect(run[pair].timing, pair).toBeUndefined();
  for (const pair of ["bc", "ef"]) expect(run[pair].timing, pair).toEqual({ plain: { 100: 1 } });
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
  expectAccuracy(finish === "cancel" ? "—" : "100.0%");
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

it("clears the compact layout on cancellation before restarting while zoomed in", () => {
  const viewport = Object.assign(new EventTarget(), { height: 310, scale: 1, pageTop: 0, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  act(() => root.render(createElement(TypingGame, { board: ChallengeBoard, packTitle: "コース", words, onComplete: vi.fn() })));
  const board = host.querySelector<HTMLElement>(".exercise")!;
  click(".exercise-start");
  expect(board.dataset.compact).toBe("true");
  press("Escape", field());
  expect(board.dataset.playing).toBe("false");
  viewport.height = 600;
  viewport.scale = 1.5;
  click(".exercise-start");
  expect(board.dataset.playing).toBe("true");
  expect(board.dataset.compact).toBe("false");
  expect(board.querySelector(".start-countdown")).not.toBeNull();
});

it.each([-20, -390])("restores the controls when the keyboard opens with the board at y=%i", top => {
  const viewport = Object.assign(new EventTarget(), { height: 844, scale: 1, pageTop: 0, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  act(() => root.render(createElement(TypingGame, {
    mode: "ordered", board: PassageBoard, packTitle: "長文", words, onComplete: vi.fn(),
  })));
  click(".exercise-start");
  const board = host.querySelector<HTMLElement>(".exercise")!;
  vi.spyOn(board, "getBoundingClientRect").mockReturnValue(new DOMRect(0, top, 350, 280));
  vi.spyOn(field(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, top + 153, 310, 72));
  field().scrollIntoView = vi.fn();
  viewport.height = 400;
  act(() => { viewport.dispatchEvent(new Event("resize")); });
  expect(board.dataset.compact).toBe("true");
  expect(scroll).toHaveBeenCalledWith({ top: top - 8, behavior: "instant" });
  expect(field().scrollIntoView).not.toHaveBeenCalled();
  viewport.scale = 2;
  act(() => { viewport.dispatchEvent(new Event("resize")); });
  expect(scroll).toHaveBeenCalledOnce();
});

it("centres an ordered input when the board and its keyboard margins cannot both fit", () => {
  const viewport = Object.assign(new EventTarget(), { height: 844, scale: 1, pageTop: 0, offsetTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  act(() => root.render(createElement(TypingGame, {
    mode: "ordered", board: PassageBoard, packTitle: "長文", words, onComplete: vi.fn(),
  })));
  click(".exercise-start");
  const board = host.querySelector<HTMLElement>(".exercise")!;
  vi.spyOn(board, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 350, 480));
  vi.spyOn(field(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 424, 310, 72));
  field().scrollIntoView = vi.fn();
  viewport.height = 400;
  act(() => { viewport.dispatchEvent(new Event("resize")); });
  expect(field().scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "instant" });
  expect(scroll).not.toHaveBeenCalled();
});

it("keeps settings keys out of play, restores input, and counts elapsed time in a timed run", () => {
  const onComplete = vi.fn();
  act(() => root.render(createElement(TypingGame, { board: ChallengeBoard, packTitle: "腕試し", words, onComplete })));
  const before = openSettings("音の設定");
  for (const key of [" ", "Enter"]) {
    expect(press(key).defaultPrevented).toBe(false);
    expect(press(key, document.body).defaultPrevented).toBe(false);
  }
  expect(host.querySelector(".exercise-start")).toBeTruthy();
  act(() => before.close());
  startTimedExercise();
  type("hi");
  const dialog = openSettings("音の設定");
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
  act(() => root.render(createElement(TypingGame, { board: ChallengeBoard, packTitle: "腕試し", words, onComplete })));
  startTimedExercise();
  type("h");
  vi.spyOn(performance, "now").mockReturnValue(performance.now() + 82_000);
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
  vi.spyOn(host.querySelector("kbd.keycap-badge-on-pine")!, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 180, 52, 24));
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
  expect(press(" ", document.body).defaultPrevented).toBe(true);
  expect(press(" ", field()).defaultPrevented).toBe(false);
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
  expectNoPrompt();
  await act(async () => start());
  expect(document.activeElement).toBe(field());
  expectNoPrompt();
  expect(host.textContent).toContain("開始まで3秒");
  act(() => { vi.advanceTimersByTime(3000); });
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
    id: "test5", initial: run, cheer: false, layout: "jis", player: audio.createCheerPlayer(), checkVersion: async () => true,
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
