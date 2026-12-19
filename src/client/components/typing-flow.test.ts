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

const click = (selector: string) => act(() => host.querySelector<HTMLButtonElement>(selector)!.click());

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
