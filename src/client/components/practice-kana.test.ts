// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EnduranceBoard } from "../practice/EndurancePractice";
import { TypingGame, type GameBoardProps } from "./TypingGame";

const personal = { method: "kana", select: vi.fn() } as const;
const school = { id: "1", display: "学校", reading: "がっこう" };
const dependency = { id: "2", display: "依存", reading: "いぞん", alternatives: ["いそん"] };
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

it("カウント中は同じ盤と無効な入力欄を保ち、IME中のEscで中止せず開始前の長押しを無視する", () => {
  const onComplete = vi.fn(), onKeyJudged = vi.fn(), onAbort = vi.fn();
  act(() => root.render(createElement(TypingGame, {
    personal, packTitle: "耐久", words: [school, dependency], board: EnduranceBoard, durationSec: 60,
    onComplete, onKeyJudged, onAbort,
  })));
  const field = host.querySelector("input")!;
  expect(field.disabled).toBe(true);
  expect(host.querySelector(".practice-method")).not.toBeNull();
  start();
  expect(host.querySelector(".practice-method")).toBeNull();
  expect(stroke("Escape", { key: "Escape", isComposing: true })).toBe(false);
  expect(stroke("Escape", { key: "Escape" })).toBe(true);
  expect(board()).toBeNull();
  expect(onAbort).not.toHaveBeenCalled();
  start();
  const target = board();
  expect(document.activeElement).toBe(target);
  expect(stroke("Slash")).toBe(true);
  advance(2999);
  expect(host.innerHTML).not.toMatch(/学校|がっこう|か゛|依存|いぞん|か（T）/);
  advance(1);
  expect(board()).toBe(target);
  expect(host.querySelector("input")).toBe(field);
  expect(document.activeElement).toBe(target);
  stroke("KeyT", { at: 2999 });
  stroke("KeyT", { repeat: true });
  expect(onKeyJudged).not.toHaveBeenCalled();
  stroke("KeyT");
  expect(onKeyJudged).toHaveBeenCalledWith("KeyT", expect.objectContaining({ accepted: true }), 0, 3000);
  stroke("Escape", { key: "Escape" });
  expect(onAbort).toHaveBeenCalledExactlyOnceWith(0);
  expect(onComplete).not.toHaveBeenCalled();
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

it("かなの待機中に押し始めたキーを英字に切り替えても、離すまで耐久の採点に入れない", () => {
  const onKeyJudged = vi.fn();
  const props = { packTitle: "耐久", words: [school], board: EnduranceBoard, onComplete: vi.fn(), onKeyJudged };
  act(() => root.render(createElement(TypingGame, { ...props, personal })));
  const options = { target: document.body, key: "g" };
  stroke("KeyG", options);
  act(() => root.render(createElement(TypingGame, { ...props, personal: { ...personal, method: "roman" } })));
  start();
  stroke("KeyG", { ...options, repeat: true });
  advance(3000);
  stroke("KeyG", { ...options, repeat: true });
  expect(onKeyJudged).not.toHaveBeenCalled();
  act(() => { window.dispatchEvent(new KeyboardEvent("keyup", { key: "g", code: "KeyG" })); });
  stroke("KeyG", options);
  expect(onKeyJudged).toHaveBeenCalledExactlyOnceWith("g", expect.objectContaining({ accepted: true }), 0, 3000);
});

it.each(["入力が先", "タイマーが先"])("開始1ms前に押したEscは配送が遅れてもカウント取消にする（%s）", order => {
  const onAbort = vi.fn(), onComplete = vi.fn(), onPlayingChange = vi.fn();
  let remaining = 0;
  function timer(props: GameBoardProps) {
    remaining = props.timeLeftMs;
    return createElement(EnduranceBoard, props);
  }
  act(() => root.render(createElement(TypingGame, {
    personal, packTitle: "耐久", words: [school], board: timer, durationSec: 60, onComplete, onAbort, onPlayingChange,
  })));
  start();
  if (order === "タイマーが先") {
    advance(3001);
    advance(1100);
    expect(remaining).toBeLessThan(60_000);
  } else vi.spyOn(performance, "now").mockReturnValue(3001);
  expect(stroke("Escape", { key: "Escape", at: 2999 })).toBe(true);
  expect(remaining).toBe(60_000);
  expect(board()).toBeNull();
  expect(onAbort).not.toHaveBeenCalled();
  expect(onComplete).not.toHaveBeenCalled();
  expect(onPlayingChange.mock.calls.flat()).toEqual(order === "タイマーが先" ? [true, false] : []);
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
