// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LIVE_DURATION, LIVE_LEAD, type LiveGame, type LiveView } from "../../shared/room-live";
import { RoomClock } from "./clock";
import { CupBoard } from "./CupBoard";
import { MatchClock } from "./MatchClock";
import { RoundView } from "./RoundView";
import { SeriesBoard } from "./SeriesBoard";
import type { LiveSession } from "./session";

const cup = { size: 4, signupMinutes: 10, replySeconds: 60 } as const;
const modes = ["total", "wins", "series", "cup"] as const;
let host: HTMLElement, root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function room(mode: typeof modes[number]) {
  const game: LiveGame = { id: "first", number: 1, kind: "game", count: 4, title: "日常", packId: "daily",
    participant: false, canPlay: false, startsAt: 4000, endsAt: 64000, total: 123456,
    ...(mode === "cup" ? { cup: { ...cup } } : { exchange: { mode, teamSize: 2, signupMinutes: 10 } }) };
  const view: LiveView = { version: 1, owner: true, round: game, temporary: { expiresAt: 100000, hasHistory: false } };
  if (mode === "cup") view.cup = { ...cup, rounds: [], current: { number: 1, slots: ["甲", "乙", "丙", "丁"] } };
  if (mode === "series") view.series = { roster: [], rounds: [], values: { blue: 0, white: 0 }, noRecord: [] };
  const screen = { status: "online", hidden: false, view };
  let correction = 0;
  const session = { now: () => performance.now() + correction, snapshot: () => screen } as LiveSession;
  const show = (at?: number) => {
    if (at !== undefined) correction = at - performance.now();
    act(() => root.render(view.cup && !game.participant ? createElement(CupBoard, { cup: view.cup, session }) :
      view.series && !game.participant ? createElement(SeriesBoard, { series: view.series, session }) :
      createElement(RoundView, { session, game })));
  };
  return { game, view, screen, show };
}

const time = () => host.querySelector(".match-clock [role=timer]")?.textContent;
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

it("caps the spectator countdown without shifting the ticks when the room clock trails the cue", () => {
  const clock = new RoomClock();
  for (let i = 0; i < 3; i++) {
    const sent = performance.now();
    advance(20);
    const server = performance.now();
    advance(220);
    clock.measure(sent, server, performance.now());
  }
  const startsAt = performance.now() + LIVE_LEAD;
  const game = { startsAt, endsAt: startsAt + LIVE_DURATION };
  advance(20);
  expect(startsAt - clock.now()).toBe(4080);
  act(() => root.render(createElement(MatchClock, { clock, game, roundId: "first" })));
  expect(time()).toBe("開始まで4秒");

  act(() => { vi.advanceTimersToNextTimer(); });
  expect(startsAt - clock.now()).toBe(4000);
  expect(time()).toBe("開始まで4秒");
  for (const next of ["開始まで3秒", "開始まで2秒", "開始まで1秒", "残り60秒", "残り59秒"]) {
    const previous = time();
    advance(999);
    expect(time()).toBe(previous);
    advance(1);
    expect(time()).toBe(next);
  }
  advance(58999);
  expect(time()).toBe("残り1秒");
  advance(1);
  expect(time()).toBeUndefined();
  expect(host.textContent).toContain("集計中");
  expect(vi.getTimerCount()).toBe(0);
});

it.each(modes)("keeps %s at the furthest displayed second until a different game", mode => {
  const { game, show, screen, view } = room(mode);
  show();
  expect(time()).toBe("開始まで4秒");
  expect(host.querySelectorAll(".match-clock")).toHaveLength(1);
  expect(host.querySelector(".match-teams")?.textContent).toBe(mode === "cup" ? undefined : "青対白");
  expect(host.textContent).toContain("日常");
  expect(vi.getTimerCount()).toBe(1);
  for (const n of [3, 2, 1]) {
    advance(1000);
    expect(time()).toBe("開始まで" + n + "秒");
  }
  show(2490);
  expect(time()).toBe("開始まで1秒");
  show(4000);
  expect(time()).toBe("残り60秒");
  expect(host.querySelector("[role=timer]")?.getAttribute("aria-live")).toBe("off");
  show(3999);
  expect(time()).toBe("残り60秒");
  show(20000);
  expect(time()).toBe("残り44秒");
  show(19000);
  expect(time()).toBe("残り44秒");
  advance(2000);
  expect(time()).toBe("残り43秒");
  expect(host.textContent).not.toMatch(/速報|123,?456|0点|0勝/);
  expect(host.querySelector(".score-bars")).toBeNull();
  show(64000);
  expect(time()).toBeUndefined();
  expect(host.textContent).toContain("集計中");
  if (mode === "total" || mode === "wins") expect(host.querySelector("h2")?.textContent).toBe("そこまで！");
  expect(vi.getTimerCount()).toBe(0);
  screen.hidden = true;
  show(62000);
  expect(host.querySelector(".match-clock")).toBeNull();
  screen.hidden = false;
  show();
  expect(time()).toBeUndefined();
  expect(host.textContent).toContain("集計中");
  game.id = "next";
  game.number = 2;
  if (view.cup?.current) view.cup.current.number = 2;
  show(0);
  expect(time()).toBe("開始まで4秒");
});

it.each(modes)("prioritizes the %s collection signal, including across reconnects", mode => {
  const { game, show, screen } = room(mode);
  if (game.cup) game.cup.collecting = true;
  if (game.exchange) game.exchange.collecting = true;
  show(60000);
  expect(host.textContent).toContain("集計中");
  screen.status = "reconnecting";
  show();
  expect(host.querySelector(".match-clock")).toBeNull();
  screen.status = "online";
  if (game.cup) delete game.cup.collecting;
  if (game.exchange) delete game.exchange.collecting;
  show(61000);
  expect(host.textContent).toContain("集計中");
  expect(time()).toBeUndefined();
});

it("waits for usable times and treats a received count of zero as collection", () => {
  const { game, show } = room("total");
  for (const end of [NaN, Infinity, game.startsAt]) {
    game.endsAt = end;
    show(0);
    expect(host.querySelector(".match-clock")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  }
  game.endsAt = 64000;
  show(5000);
  expect(time()).toBe("残り59秒");
  game.received = 0;
  show();
  expect(host.textContent).toContain("そこまで！集計中");
  expect(time()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps the group practice signal, progress and total outside match spectating", () => {
  const { game, show } = room("total");
  delete game.exchange;
  show();
  expect(host.querySelector(".stage-notice")?.textContent).toBe("4人で始めます");
  advance(1000);
  expect(host.querySelector(".start-countdown")?.textContent).toBe("開始まで3秒");
  advance(3100);
  expect(host.querySelector(".match-clock")).toBeNull();
  expect(host.querySelector(".live-timer")?.textContent).toBe("60秒");
  expect(host.textContent).toContain("123,456打（速報）");
});

it.each(modes)("keeps the %s player's pending cue and the other tab's guidance separate", mode => {
  const { game, show } = room(mode);
  game.participant = game.canPlay = true;
  show();
  expect(host.querySelector(".stage-notice")?.textContent).toBe("4人で始めます");
  expect(time()).toBeUndefined();
  advance(1000);
  expect(host.querySelector(".stage-cue .start-countdown")?.textContent).toBe("開始まで3秒");
  expect(time()).toBeUndefined();
  const key = new KeyboardEvent("keydown", { key: " ", code: "Space", cancelable: true });
  window.dispatchEvent(key);
  expect(key.defaultPrevented).toBe(true);
  game.canPlay = false;
  game.playingElsewhere = true;
  show();
  expect(host.textContent).toContain("参加したタブに戻ってください");
  expect(time()).toBe("開始まで3秒");
  game.playingElsewhere = false;
  show(4000);
  expect(host.textContent).toContain("ここでは打鍵を再開できません");
  game.receipt = "withdrawn";
  show();
  expect(host.textContent).toContain("棄権しました");
  expect(host.textContent).not.toContain("打鍵を再開できません");
});
