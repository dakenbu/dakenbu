// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { soundEngine } from "../lib/sound";
import { PassageBoard } from "../practice/PassageBoard";
import { ChallengeBoard } from "./ChallengeBoard";
import { TypingGame } from "./TypingGame";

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
function openSettings() {
  const dialog = host.querySelector("dialog")!;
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
