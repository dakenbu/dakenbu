// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiveGame } from "../../shared/room-live";
import { ExchangePrompt } from "./ExchangePrompt";
import { RoundView } from "./RoundView";
import { LiveSession } from "./session";
import { RoomClock } from "./clock";

const words = [
  { id: "one", display: "時計台", reading: "とけいだい" },
  { id: "two", display: "青空", reading: "あおぞら" },
];
const startMs = 4000;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function render(exchange = true, unlock = startMs) {
  const game: LiveGame = {
    id: "round", number: 1, packId: "daily", title: "日常", count: 6, kind: "game",
    startsAt: Date.now() + startMs, endsAt: Date.now() + startMs + 60000,
    participant: true, canPlay: true,
    exchange: exchange ? { mode: "total", teamSize: 3, signupMinutes: 10, team: "white" } : undefined,
  };
  const session = new LiveSession("x".repeat(22), true);
  const run = { id: game.id, count: 6, title: game.title, words, startMs: unlock, submitBy: startMs + 64_000, onMissed: vi.fn(),
    prompt: exchange ? ExchangePrompt : undefined };
  const state = { ...session.snapshot(), status: "online" as const, run };
  vi.spyOn(session, "snapshot").mockReturnValue(state);
  const judge = vi.spyOn(session, "judge");
  const finish = vi.spyOn(session, "finish").mockImplementation(() => {});
  const show = () => act(() => root.render(createElement(RoundView, { game, session })));
  show();
  return { state, show, judge, finish, missed: run.onMissed };
}

const field = () => host.querySelector<HTMLInputElement>('.live-stage input[aria-label="ローマ字入力"]')!;
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
function tap() {
  const open = Array.from(host.querySelectorAll("button")).find(b => b.textContent === "キーボードを開く");
  act(() => open!.click());
}
function send(event: Event, time = performance.now(), target: EventTarget = field()) {
  Object.defineProperty(event, "timeStamp", { value: time });
  act(() => { target.dispatchEvent(event); });
  return event;
}
function type(value: string, time = performance.now(), inputType = "insertText", isComposing = false) {
  field().value = value;
  send(new InputEvent("input", { bubbles: true, data: value, inputType, isComposing }), time);
}

it("opens the keyboard only on request and preserves the field through the signal, first prompt and a reconnect", () => {
  const { state, show, judge, finish } = render();
  const input = field();
  expect(document.activeElement).not.toBe(input);
  expect(host.querySelector(".stage-cue")?.textContent).toContain("6人で始めます");
  tap();
  expect(document.activeElement).toBe(input);
  type("t");
  advance(3999);
  expect(host.querySelector(".stage-cue .start-countdown")).not.toBeNull();
  expect(host.innerHTML).not.toMatch(/時計台|とけいだい|tokeidai|青空|あおぞら/);
  expect(host.querySelector(".tracking-wider")).toBeNull();
  expect(judge).not.toHaveBeenCalled();
  advance(1);
  expect(field()).toBe(input);
  expect(document.activeElement).toBe(input);
  expect(host.querySelector(".stage-cue")?.textContent).toBe("時計台");
  expect(host.querySelector(".tracking-wider")?.textContent).toBe("tokeidai");
  expect(host.textContent).toContain("青空");
  Object.assign(state, { status: "reconnecting" });
  show();
  expect(host.textContent).toContain("通信が切れています");
  type("t");
  Object.assign(state, { status: "online" });
  show();
  expect(document.activeElement).toBe(input);
  type("o");
  expect(judge).toHaveBeenCalledTimes(2);
  expect(host.querySelector(".tracking-wider span")?.textContent).toBe("to");
  advance(60000);
  expect(finish).toHaveBeenCalledOnce();
  expect(finish.mock.calls[0][0]).toMatchObject({ durationMs: 60000, correctKeys: 2, missKeys: 0 });
});

it("keeps prompts and input locked on a slow uplink and still accepts the final second", () => {
  const clock = new RoomClock();
  const base = Date.now();
  for (const sent of [-660, -440, -220]) clock.measure(sent, base + sent + 210, sent + 220);
  expect(clock.local(base + startMs)).toBe(3900);
  const unlock = clock.latestLocal(base + startMs);
  const { judge, finish } = render(true, unlock);
  tap();
  advance(3999);
  type("t");
  expect(judge).not.toHaveBeenCalled();
  expect(host.innerHTML).not.toMatch(/時計台|とけいだい|tokeidai|青空|あおぞら/);
  advance(Math.ceil(unlock) - 3999);
  expect(host.textContent).toContain("時計台");
  type("t");
  advance(59_999);
  type("o");
  expect(judge).toHaveBeenCalledTimes(2);
  advance(51);
  expect(finish).toHaveBeenCalledOnce();
  expect(finish.mock.calls[0][0]).toMatchObject({ durationMs: 60_000, correctKeys: 2, missKeys: 0 });
});

it("does not withdraw the player when Escape is pressed in the field during countdown", () => {
  const { judge } = render();
  tap();
  advance(3300);
  send(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
  advance(700);
  type("t");
  expect(judge).toHaveBeenCalledOnce();
});

it("rejects late delivery of an early key and ignores held keys without double-counting a focused physical key", () => {
  const { judge } = render();
  tap();
  const physical = (key: string, repeat = false) => send(new KeyboardEvent("keydown", {
    key, code: "Key" + key.toUpperCase(), repeat, bubbles: true, cancelable: true,
  }));
  advance(3999);
  expect(physical("t").defaultPrevented).toBe(true);
  advance(2);
  type("t", startMs - 1);
  physical("t", true);
  expect(judge).not.toHaveBeenCalled();
  expect(physical("t").defaultPrevented).toBe(true);
  physical("t", true);
  expect(judge).toHaveBeenCalledTimes(1);
  expect(host.querySelector(".tracking-wider span")?.textContent).toBe("t");
  act(() => field().blur());
  send(new KeyboardEvent("keydown", { key: "o", bubbles: true, cancelable: true }), performance.now(), document.body);
  expect(judge).toHaveBeenCalledTimes(2);
});

it("does not replay a pre-signal composition even if WebKit sends a second commit after the start", () => {
  const { judge } = render();
  tap();
  advance(3999);
  send(new CompositionEvent("compositionstart", { bubbles: true }));
  type("t", performance.now(), "insertCompositionText", true);
  advance(2);
  send(new CompositionEvent("compositionend", { data: "t", bubbles: true }));
  type("t");
  expect(judge).not.toHaveBeenCalled();
  advance(1);
  type("t");
  expect(judge).toHaveBeenCalledTimes(1);
  expect(host.querySelector(".tracking-wider span")?.textContent).toBe("t");
});

it("accepts a phone input at the start without a keydown, even before the scheduled timer gets a turn", () => {
  const { judge, missed } = render();
  tap();
  vi.spyOn(performance, "now").mockReturnValue(startMs);
  type("t");
  expect(missed).not.toHaveBeenCalled();
  expect(judge).toHaveBeenCalledExactlyOnceWith("t", expect.objectContaining({ accepted: true }), 0, startMs);
});

it("keeps focus as the keyboard shrinks the viewport and handles a non-cancelable key through input alone", () => {
  const viewport = Object.assign(new EventTarget(), { height: 720, scale: 1, pageTop: 0 });
  vi.stubGlobal("visualViewport", viewport);
  const { judge } = render();
  const input = field();
  tap();
  viewport.height = 324;
  send(new Event("resize"), performance.now(), viewport);
  advance(startMs);
  expect(field()).toBe(input);
  expect(document.activeElement).toBe(input);
  expect(send(new Event("paste", { bubbles: true, cancelable: true })).defaultPrevented).toBe(true);
  type("tokeidai", performance.now(), "insertFromPaste");
  send(new KeyboardEvent("keydown", { key: "t", code: "KeyT", bubbles: true, cancelable: false }));
  expect(judge).not.toHaveBeenCalled();
  type("t");
  expect(judge).toHaveBeenCalledTimes(1);
});

it("leaves the usual group practice board on its original keyboard path", () => {
  const { judge } = render(false);
  expect(field()).toBeNull();
  expect(host.textContent).not.toContain("キーボードを開く");
  advance(startMs);
  expect(field()).toBeNull();
  send(new KeyboardEvent("keydown", { key: "t", bubbles: true, cancelable: true }), performance.now(), document.body);
  send(new KeyboardEvent("keydown", { key: "t", repeat: true, bubbles: true, cancelable: true }), performance.now(), document.body);
  expect(judge).toHaveBeenCalledTimes(1);
});
