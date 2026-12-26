// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EnduranceBoard } from "../practice/EndurancePractice";
import { TypingGame } from "./TypingGame";

const personal = { method: "kana", select: vi.fn() } as const;
const school = { id: "1", display: "学校", reading: "がっこう" };
const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
let host: HTMLElement;
let root: Root;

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
  if (scroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scroll);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  sessionStorage.clear();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const board = () => host.querySelector<HTMLElement>("[data-kana-board]")!;
const start = () => act(() => host.querySelector<HTMLButtonElement>("button:has(kbd.keycap-badge-on-pine)")!.click());
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

function stroke(code: string, options: KeyboardEventInit & { at?: number; target?: Element } = {}) {
  const { at = performance.now(), target = board(), ...init } = options;
  // Deliberately supply a misleading key. Only code and shiftKey count.
  const event = new KeyboardEvent("keydown", { key: "?", code, bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, "timeStamp", { value: at });
  act(() => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

it("初打待ちの Space と反復は開始せず、余分な Shift で計時し、濁点待ちのまま締め切る", () => {
  const onComplete = vi.fn(), onKeyJudged = vi.fn(), onPlayingChange = vi.fn();
  act(() => root.render(createElement(TypingGame, {
    personal, startMode: "firstKey", packTitle: "腕試し", words: [school], durationSec: 1,
    onComplete, onKeyJudged, onPlayingChange,
  })));
  const preview = host.querySelector(".tracking-wider")!.textContent;
  expect(preview).toBe("か゛っこう");
  start();
  expect(document.activeElement).toBe(board());
  expect(board().querySelector(".tracking-wider")!.textContent).toBe(preview);
  const hint = () => document.getElementById(board().getAttribute("aria-describedby")!)?.textContent;
  expect(hint()).toBe("次のキー　か（T）");
  expect(stroke("Space", { key: " " })).toBe(true);
  expect(stroke("Space", { key: " ", shiftKey: true })).toBe(true);
  stroke("KeyT", { repeat: true });
  stroke("KeyT", { key: "Process" });
  stroke("KeyT", { isComposing: true });
  stroke("KeyT", { target: document.body });
  advance(150);
  expect(onPlayingChange).not.toHaveBeenCalled();
  stroke("KeyT", { at: 100, shiftKey: true });
  expect(onKeyJudged).toHaveBeenCalledWith("+KeyT", expect.objectContaining({ accepted: false }), 0, 100);
  stroke("KeyT", { at: 99 });
  stroke("KeyT", { at: 120 });
  expect(hint()).toContain("濁点");
  expect(onKeyJudged).toHaveBeenCalledTimes(2);
  advance(999);
  expect(onComplete).not.toHaveBeenCalled();
  advance(1);
  expect(onComplete).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    durationMs: 1000, correctKeys: 1, missKeys: 1, completedWords: 0,
    wordLogs: [{ wordId: "1", correctKeys: 1, missKeys: 1, completedAtMs: 1000, completed: false }],
  }));
  start();
  expect(board().textContent).toContain("次のキー　か（T）");
  expect(stroke("Escape", { key: "Escape" })).toBe(true);
  expect(board()).toBeNull();
  expect(onComplete).toHaveBeenCalledTimes(1);
});

it("非対応の読みが後ろにあっても開始前に説明し、ローマ字に自動で切り替えない", () => {
  const onComplete = vi.fn();
  act(() => root.render(createElement(TypingGame, {
    personal, packTitle: "耐久", words: [school, { id: "2", display: "記号", reading: "①" }],
    board: EnduranceBoard, onComplete,
  })));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("かな入力で打てません");
  expect(host.querySelector<HTMLButtonElement>(".exercise-start")?.disabled).toBe(true);
  start();
  expect(board()).toBeNull();
});

it("サーバーで開始する練習では個人のかな選択を渡されても採点を変えない", async () => {
  const onStartSession = vi.fn().mockResolvedValue(undefined);
  await act(async () => root.render(createElement(TypingGame, {
    personal, packTitle: "ルーム", words: [school], board: EnduranceBoard, onComplete: vi.fn(), onStartSession,
  })));
  expect(host.querySelector(".practice-method")).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>(".exercise-start")!.click());
  expect(onStartSession).toHaveBeenCalledOnce();
  advance(3000);
  expect(board()).toBeNull();
  expect(host.querySelector(".prompt-guide")?.textContent).toBe("gakkou");
  expect(host.querySelector("input")?.disabled).toBe(false);
});

it("Shift＋Escは初打待ち、カウント中、入力中のいずれでも横取りしない", () => {
  const esc = () => stroke("Escape", { key: "Escape", shiftKey: true });
  const props = { personal, packTitle: "開始", words: [school], onComplete: vi.fn() };
  act(() => root.render(createElement(TypingGame, { ...props, startMode: "firstKey" })));
  start();
  expect(esc()).toBe(false);
  expect(stroke("Escape", { key: "Escape" })).toBe(true);
  act(() => root.render(createElement(TypingGame, { ...props, board: EnduranceBoard })));
  start();
  expect(esc()).toBe(false);
  advance(3000);
  expect(esc()).toBe(false);
  expect(stroke("Escape", { key: "Escape" })).toBe(true);
  expect(board()).toBeNull();
});

it("標準の盤でもカウントから同じ入力先にかなの打鍵が届く", () => {
  const onKeyJudged = vi.fn();
  act(() => root.render(createElement(TypingGame, {
    personal, packTitle: "かな", words: [school], onComplete: vi.fn(), onKeyJudged,
  })));
  start();
  const waiting = board();
  expect(waiting).toBeTruthy();
  expect(host.textContent).not.toContain("学校");
  advance(3000);
  expect(board()).toBe(waiting);
  expect(document.activeElement).toBe(waiting);
  stroke("KeyT");
  expect(onKeyJudged).toHaveBeenCalledExactlyOnceWith("KeyT", expect.objectContaining({ accepted: true }), 0, 3000);
});
