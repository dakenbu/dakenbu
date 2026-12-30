// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiveGame } from "../../shared/room-live";
import { FIXED_RELAY_DEFAULTS } from "../../shared/fixed-relay";
import type { FixedRelayInput, FixedRelayView } from "../../shared/fixed-relay-live";
import { FixedRelayAttempt } from "./fixed-relay-session";
import { FixedTyping } from "./FixedRelayBoard";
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

const started = { type: "fixed-start", id: "fixed", leg: 1 };

function fixedTyping(lead = 4000, up = 0, down = 0) {
  const clock = new RoomClock();
  const base = Date.now();
  for (let i = 0; i < 3; i++) clock.measure(-up - down, base - down, 0);
  const startsAt = base + lead;
  const config = { ...FIXED_RELAY_DEFAULTS, teamSize: 2, wordsPerLeg: 2 };
  const order = words.map((word, i) => ({ ...word, id: config.packId + "-w-" + (i + 1) }));
  const match: FixedRelayView = {
    id: "fixed", config, startsAt, deadline: startsAt + 123_000,
    me: { team: "blue", leg: 1, phase: "active", seat: "here", seatVersion: 3, ready: true,
      turn: { startsAt, words: order } },
  };
  const messages: FixedRelayInput[] = [];
  const play = new FixedRelayAttempt(match, match.me!, ExchangePrompt, clock, m => {
    messages.push(m);
    return true;
  }, () => {});
  const finish = vi.spyOn(play, "finish");
  const show = (online: boolean) => act(() => root.render(createElement(FixedTyping, { play, match, online })));
  show(true);
  return { messages, finish, play, show, clock, match };
}

it("locks a fixed leg through the cue, then submits exactly two complete words on the last correct key", () => {
  const { messages, finish, show } = fixedTyping();
  tap();
  const input = field();
  type("t");
  advance(3999);
  expect(host.innerHTML).not.toMatch(/時計台|とけいだい|tokeidai|青空|あおぞら/);
  expect(messages).toEqual([]);
  advance(2);
  expect(messages).toEqual([started]);
  expect(host.textContent).toContain("青空");
  expect(host.querySelector(".room-word")?.textContent).toBe("時計台");
  type("t", startMs - 1);
  send(new KeyboardEvent("keydown", { bubbles: true, key: "t", code: "KeyT", repeat: true }));
  send(new KeyboardEvent("keyup", { bubbles: true, key: "t", code: "KeyT" }));
  advance(1);
  expect(host.querySelector(".tracking-wider span")?.textContent).toBe("");
  for (const key of "tokeidai") type(key);
  expect(host.textContent).toContain("1 / 2題 完了");
  expect(host.querySelector(".room-word")?.textContent).toBe("青空");
  expect(host.textContent).not.toMatch(/次|時計台/);
  show(false);
  expect(host.textContent).toContain("通信が切れています");
  expect(field()).toBe(input);
  for (const key of "aozorx") type(key);
  expect(finish).not.toHaveBeenCalled();
  expect(messages).toEqual([started]);
  show(true);
  expect(document.activeElement).toBe(input);
  type("a");
  expect(finish).toHaveBeenCalledOnce();
  expect(finish.mock.calls[0][0]).toMatchObject({
    completedWords: 2, correctKeys: 14, missKeys: 1,
    wordLogs: [{ completed: true, correctKeys: 8 }, { completed: true, correctKeys: 6, missKeys: 1 }],
  });
  expect(messages).toEqual([started, expect.objectContaining({ type: "fixed-submit", leg: 1, logs: [[1, true, 8], [2, true, 6]] })]);
  advance(124_000);
  expect(finish).toHaveBeenCalledOnce();
});

it("allows a late fixed cue with only the time left and never submits a partial leg at the deadline", () => {
  const { messages, play, clock } = fixedTyping(-122_000);
  expect(host.querySelector(".room-stats strong")?.textContent).toBe("1.0");
  tap();
  expect(host.textContent).toContain("時計台");
  for (const key of "tokeidaiaozor") type(key);
  advance(999);
  play.tick();
  expect(play.phase).toBe("playing");
  advance(1);
  clock.estimate(Date.now(), performance.now()); // The room has reached the cutoff.
  play.tick();
  expect(play.phase).toBe("expired");
  expect(messages.some(m => m.type === "fixed-submit")).toBe(false);
});

it("distinguishes inability to start a fixed leg from withdrawal after the signal", () => {
  const { messages } = fixedTyping();
  const unable = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("開始できない"));
  act(() => unable!.click());
  expect(messages).toEqual([{ type: "fixed-withdraw", id: "fixed", leg: 1, reason: "unable" }]);
});

it("sends a withdrawal instead of an incomplete fixed submission on Escape", () => {
  const { messages } = fixedTyping();
  advance(4001);
  send(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
  expect(messages).toEqual([started, { type: "fixed-withdraw", id: "fixed", leg: 1, reason: "withdrawn" }]);
});

it.each([true, false])("keeps the last 100 ms playable after a 410/10 ms handshake (resynced=%s)", resynced => {
  const { messages, match, clock, play } = fixedTyping(-121_000, 410, 10);
  expect(clock.local(match.deadline)).toBe(1800);
  tap();
  for (const key of "tokeidaiaozor") type(key);
  advance(500);
  if (resynced) clock.measure(500, Date.now(), 500);
  advance(1400);
  expect(match.deadline - Date.now()).toBe(100);
  expect(play.phase).toBe("playing");
  type("a");
  expect(messages.map(m => m.type)).toEqual(["fixed-start", "fixed-submit"]);
  expect(play.phase).toBe("checking");
});

it("expires on improved clock bounds even if the opening clock lagged", () => {
  const { messages, clock, play } = fixedTyping(-122_000, 10, 410);
  tap();
  for (const key of "tokeidaiaozor") type(key);
  advance(1000);
  clock.estimate(Date.now(), performance.now());
  type("a");
  expect(play.phase).toBe("expired");
  expect(messages).toEqual([started]);
});

it("never delays a proved start on a slower link or shifts it after the first key", () => {
  const { clock, play, messages } = fixedTyping(4000, 10, 10);
  const cue = play.schedule;
  tap();
  advance(1000);
  for (let i = 0; i < 6; i++) clock.measure(580, Date.now() - 410, 1000);
  play.tick();
  expect(play.schedule).toBe(cue);
  advance(3011);
  type("t");
  expect(messages).toEqual([started]);
  clock.estimate(Date.now(), performance.now());
  play.tick();
  expect(play.schedule).toBe(cue);
  for (const key of "okeidaiaozora") type(key);
  expect(messages.map(m => m.type)).toEqual(["fixed-start", "fixed-progress", "fixed-submit"]);
});

it.each([1000, 3690, 4200])("keeps the displayed time aligned when a faster reply arrives at %i ms", at => {
  const { clock, play, show, match } = fixedTyping(3590, 10, 410);
  advance(at);
  clock.measure(at - 20, Date.now() - 10, at);
  play.tick();
  show(true);
  advance(at === 1000 ? 2700 : 100);
  const remaining = Number(host.querySelector(".room-stats strong")?.textContent);
  expect(remaining).toBeGreaterThan(122);
  expect(remaining).toBeLessThanOrEqual(123);
  const end = play.schedule.startMs + play.durationSec * 1000;
  expect(end).toBeCloseTo(clock.latestLocal(match.deadline), 4);
  clock.reset();
  expect(play.deadlineMs).toBeCloseTo(end, 4);
});
