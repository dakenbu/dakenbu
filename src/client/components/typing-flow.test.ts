// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { soundEngine } from "../lib/sound";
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
