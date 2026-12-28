// @vitest-environment jsdom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CupConfig, CupRound, CupView } from "../../shared/cup";
import type { LiveGame, LiveLobby, LiveView } from "../../shared/room-live";
import { CupBoard, CupRoster, CupStart } from "./CupBoard";
import { matchTitle } from "./cup-bracket";
import type { LiveSession } from "./session";

const config: CupConfig = { size: 4, signupMinutes: 15, replySeconds: 60 };
const slots = ["りん", "あお", "りん（2）", "みどり"];
const info = { id: "r2", packId: "preset-ja-daily", title: "日常", number: 2, count: 4 };

function lobby(): LiveLobby {
  return {
    ...info, kind: "lobby", expiresAt: Date.now() + 3_600_000, canStart: false,
    seat: null, ready: false, readyCount: 0,
    cup: { ...config, revision: 7, hostConfirmed: true },
  };
}

function waiting(): CupView {
  return {
    ...config, me: slots[1], rounds: [{ number: 1, slots, outcomes: ["draw-left", "right"] }],
    current: { number: 2, slots: [slots[0], slots[3], slots[1], slots[2]],
      answers: ["ready", "ready", "pending", "ready"], replyBy: Date.now() + 60_000 },
  };
}

function playing(): LiveGame {
  return { ...info, kind: "game", startsAt: Date.now() + 4_000, endsAt: Date.now() + 64_000,
    cup: config, count: 2, participant: false, canPlay: false };
}

const cup = vi.fn();
const manage = vi.fn();
const transfer = vi.fn();
const resume = vi.fn();
const requestSeat = vi.fn();
const beforeStart = vi.fn();
let host: HTMLDivElement;
let root: Root;
let view: LiveView;
let extra: Record<string, unknown>;
const session = {
  snapshot: () => ({ status: "online", view, ...extra }),
  now: () => Date.now(), cup, requestSeat, transfer, resume, manage,
} as unknown as LiveSession;

function button(label: string) {
  return Array.from(host.querySelectorAll("button")).find(b => b.textContent?.startsWith(label));
}

const click = (label: string) => act(() => button(label)!.click());
const show = () => act(() => root.render(createElement(CupBoard, { session, cup: view.cup!, beforeStart })));

function recruit(round: LiveLobby) {
  const props = { session, lobby: round, cup: round.cup!, disabled: false, beforeStart };
  act(() => root.render(createElement(Fragment, null, createElement(CupStart, props), createElement(CupRoster, props))));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  view = { owner: false, version: 1, round: lobby(), cup: waiting(), temporary: { expiresAt: Date.now() + 3_700_000, hasHistory: true } };
  extra = {};
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("confirms the exact roster that was pressed, then shows the first draw and starts", () => {
  view.owner = true;
  const round = lobby();
  round.number = 1;
  round.seat = "here";
  round.roster = slots.map((name, i) => ({ name, me: i === 1, ready: true, seatVersion: i + 1, confirmed: i !== 1 }));
  recruit(round);
  expect(button("打鍵杯をスタート")?.disabled).toBe(true);
  expect(host.querySelector("[data-cup-pair]")).toBeNull();
  button("名簿を確認")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  round.cup!.revision++;
  recruit(round);
  click("名簿を確認");
  expect(cup).toHaveBeenCalledWith("confirm", "r2", 7);
  round.cup!.slots = slots;
  round.roster[1].confirmed = true;
  round.canStart = true;
  recruit(round);
  expect(host.textContent).toContain("初戦の相手　りん");
  expect(host.querySelectorAll("[data-cup-pair]")).toHaveLength(2);
  expect(button("名簿を確認")).toBeUndefined();
  click("打鍵杯をスタート");
  expect(beforeStart).toHaveBeenCalledOnce();
  expect(cup).toHaveBeenLastCalledWith("start", "r2", 8);
});

it("limits practice fallback to the host of an incomplete draw and asks first", () => {
  const round = lobby();
  round.roster = [];
  round.number = 1;
  round.count = 0;
  recruit(round);
  expect(button("全体練習に切り替える")).toBeUndefined();
  view.owner = true;
  recruit(round);
  expect(button("全体練習に切り替える")?.disabled).toBe(false);
  round.roster = slots.map(name => ({ name, me: false, ready: false }));
  round.count = round.roster.length;
  recruit(round);
  expect(host.textContent).toContain("名簿の確認");
  expect(button("全体練習に切り替える")).toBeUndefined();
  round.roster.pop();
  round.count = round.roster.length;
  recruit(round);
  expect(button("全体練習に切り替える")?.disabled).toBe(false);
  click("全体練習に切り替える");
  expect(cup).not.toHaveBeenCalled();
  click("打鍵杯を取りやめて募集する");
  expect(cup).toHaveBeenCalledWith("practice", "r2", 7);
});

it("shows the next opponent, preserves exact names and keeps a tied draw distinct from a win", () => {
  show();
  const preview = host.querySelector("[data-cup-next]")!;
  expect(preview.textContent).toContain("引き分け・下位側へ");
  expect(preview.textContent).toContain("3位決定戦");
  expect(preview.textContent).toContain("対戦相手　りん（2）");
  expect(host.textContent).toContain("返答期限まで60秒");
  act(() => vi.advanceTimersByTime(2_000));
  expect(host.textContent).toContain("返答期限まで58秒");
  click("第1回");
  expect(host.querySelector("[data-cup-pair='0']")!.textContent).toContain("抽選で進出");
  expect(host.querySelector("[data-cup-pair='0']")!.textContent).not.toContain("勝ち");
  click("次も参加する");
  expect(requestSeat).toHaveBeenCalledWith("r2");
  expect(button("第2回をスタート")).toBeUndefined();
  expect(host.textContent).not.toContain("点");
});

it("allows a deliberate decline, never offers a declined slot again, and leaves the bracket visible", () => {
  show();
  click("辞退する");
  expect(cup).not.toHaveBeenCalled();
  expect(host.textContent).toContain("再参加はできません");
  click("キャンセル");
  expect(button("次も参加する")).toBeDefined();
  click("辞退する");
  click("辞退を確定");
  expect(cup).toHaveBeenCalledWith("decline", "r2", 7, undefined);
  view.cup!.current!.answers![2] = "declined";
  show();
  expect(button("次も参加する")).toBeUndefined();
  expect(button("辞退する")).toBeUndefined();
  expect(host.textContent).toContain("順位は付きません");
  expect(host.querySelectorAll("[data-cup-pair]")).toHaveLength(2);
});

it("declines only the seat that was on the confirmation screen", () => {
  const round = lobby();
  view.round = round;
  round.seat = "here";
  round.seatVersion = 15;
  show();
  click("辞退する");
  round.seatVersion = 16;
  show();
  expect(button("辞退を確定")).toBeUndefined();
  click("辞退する");
  click("辞退を確定");
  expect(cup).toHaveBeenCalledWith("decline", "r2", 7, 16);
});

it("offers the previous seat for transfer and resumes a paused player without registering again", () => {
  const round = lobby();
  view.round = round;
  round.seat = "elsewhere";
  round.seatVersion = 18;
  view.cup!.current!.answers![2] = "preparing";
  show();
  expect(button("辞退する")).toBeUndefined();
  click("このタブに移す");
  expect(transfer.mock.calls[0][0]).toMatchObject({ id: "r2", version: 18 });
  round.seat = "here";
  extra.paused = true;
  show();
  click("待機に戻る");
  expect(resume).toHaveBeenCalledOnce();
  expect(requestSeat).not.toHaveBeenCalled();
});

it("asks a player with no opponent to reply and lets a non-playing host signal a round with no games", () => {
  const round = lobby();
  view.round = round;
  const answers = view.cup!.current!.answers!;
  answers[1] = answers[3] = "declined";
  show();
  expect(host.textContent).toContain("対戦相手なし");
  expect(button("次も参加する")).toBeDefined();
  view.owner = true;
  view.cup!.me = undefined;
  answers[2] = "ready";
  round.canStart = true;
  show();
  expect(host.textContent).toContain("スタートと同時に結果を発表");
  expect(button("次も参加する")).toBeUndefined();
  click("第2回をスタート");
  expect(cup).toHaveBeenCalledWith("start", "r2", 7);
});

it.each(["server", "timer"])("closes a pending decline on the %s cutoff without blocking a prepared player's return", via => {
  const round = lobby();
  round.seat = "here";
  round.ready = true;
  view.round = round;
  view.cup!.current!.answers![2] = "ready";
  show();
  click("辞退する");
  expect(button("辞退を確定")).toBeDefined();
  if (via === "timer") act(() => vi.advanceTimersByTime(60000));
  else {
    view.cup!.current!.replyClosed = true;
    show();
  }
  expect(host.textContent).toContain("返答締切");
  expect(button("辞退を確定")).toBeUndefined();
  expect(button("辞退する")).toBeUndefined();
  expect(cup).not.toHaveBeenCalled();
  extra.paused = true;
  show();
  click("待機に戻る");
  expect(resume).toHaveBeenCalledOnce();
});

it("warns the host without promising a forfeit while readiness may be in flight", () => {
  view.owner = true;
  const round = lobby();
  view.round = round;
  round.seat = "here";
  round.canStart = true;
  const current = view.cup!.current!;
  current.replyClosed = true;
  current.answers![2] = "preparing";
  show();
  expect(host.textContent).toContain("あなたも準備中です。出場する場合は「準備OK」を待ってください。");
  expect(host.textContent).not.toContain("自分は辞退して");
  expect(button("準備OKの人で第2回をスタート")?.disabled).toBe(false);
  round.ready = true;
  current.answers![2] = "ready";
  show();
  expect(host.textContent).not.toContain("あなたも準備中");
  expect(button("第2回をスタート")?.disabled).toBe(false);
});

it("warns a host after the reply deadline about players who are no longer ready", () => {
  view.owner = true;
  const round = lobby();
  view.round = round;
  view.cup!.me = undefined;
  view.cup!.current!.answers![2] = "preparing";
  view.cup!.current!.replyBy = Date.now() - 1;
  round.canStart = true;
  show();
  expect(host.textContent).toContain("開始時点で準備中の人は辞退扱い");
  expect(host.textContent).not.toContain("あなたも準備中");
  expect(button("第2回をスタート")?.disabled).toBe(false);
});

it("keeps byes outside the game and suppresses the common caption throughout the start and play", () => {
  view.cup!.notice = { id: "n", at: Date.now(), expiresAt: Date.now() + 70_000, text: "次は決勝です。", output: "common" };
  const game = playing();
  view.round = game;
  view.cup!.current = { number: 2, slots: [slots[0], slots[3], slots[1], null] };
  show();
  expect(host.textContent).toContain("今回は不戦です");
  expect(host.textContent).toContain("開始まで4秒");
  expect(host.textContent).not.toContain("次は決勝です。");
  act(() => vi.advanceTimersByTime(5_000));
  expect(host.textContent).toContain("残り59秒");
  expect(host.textContent).not.toContain("次は決勝です。");
  act(() => vi.advanceTimersByTime(59_000));
  expect(host.textContent).toContain("集計中");
  expect(host.textContent).not.toContain("優勝");
  expect(button("次も参加する")).toBeUndefined();
});

it("expires progress captions without needing another message", () => {
  view.cup!.notice = { id: "n", at: Date.now(), expiresAt: Date.now() + 301, text: "次は決勝です。", output: "common" };
  show();
  expect(host.textContent).toContain("次は決勝です。");
  act(() => vi.advanceTimersByTime(301));
  expect(host.textContent).not.toContain("次は決勝です。");
});

it("shows a delayed final caption at publication even without further updates", () => {
  const notice = { id: "done", at: Date.now() + 100, expiresAt: Date.now() + 625,
    text: "決勝が終了しました。", output: "common" as const };
  view.round = null;
  view.cup = { ...waiting(), current: undefined, notice, ranks: slots.map(name => [name]) };
  show();
  expect(host.textContent).not.toContain(notice.text);
  act(() => vi.advanceTimersByTime(100));
  expect(host.textContent).toContain(notice.text);
  act(() => vi.advanceTimersByTime(525));
  expect(host.textContent).not.toContain(notice.text);
});

it("shows joint winners, a reserved second place, a bye and the unranked player", () => {
  view.round = null;
  const final: CupRound = { number: 2, slots: [slots[0], slots[3], slots[1], null], outcomes: ["draw", "bye"] };
  view.cup = { ...waiting(), current: undefined, rounds: [...waiting().rounds, final],
    ranks: [[slots[0], slots[3]], [], [slots[1]], []] };
  show();
  expect(host.querySelector(".cup-winner")!.textContent).toContain("同時優勝");
  expect(host.querySelector("[data-cup-rank='2']")!.textContent).toBe("2位空席");
  expect(host.querySelector("[data-cup-rank='3']")!.textContent).toBe("3位あお自分");
  expect(host.querySelector("[data-cup-pair='1']")!.textContent).toContain("不戦");
  expect(host.textContent).toContain("順位なし　りん（2）");
  expect(host.textContent).not.toContain("抽選で進出");
});

it("never promotes the third-place player to champion or assigns places on cancellation", () => {
  view.round = null;
  view.cup = { ...waiting(), current: undefined, ranks: [[], [], [slots[1]], []] };
  show();
  expect(host.querySelector(".cup-winner")!.textContent).toBe("優勝者なし");
  view.cup.ranks = [[], [], [], []];
  show();
  expect(host.querySelector(".cup-winner")!.textContent).toBe("全員順位なし");
  view.cup = { ...waiting(), current: undefined, cancelled: true };
  show();
  expect(host.textContent).toContain("最終順位はありません");
  expect(host.querySelectorAll("[data-cup-pair]")).toHaveLength(2);
  expect(host.querySelector("[data-cup-rank]")).toBeNull();
});

it("renders every placement match without exposing a roster during typing, disconnection or revalidation", () => {
  const names = Array.from({ length: 16 }, (_, i) => `選手${i + 1}`);
  view.cup = { ...config, size: 16, me: names[15], rounds: [], current: { number: 4, slots: names } };
  view.round = playing();
  show();
  expect(host.querySelectorAll("[data-cup-pair]")).toHaveLength(8);
  expect(host.querySelector("[data-cup-next]")!.textContent).toContain("15位決定戦");
  expect(matchTitle(16, 2, 4)).toBe("9〜16位");
  expect(matchTitle(8, 2, 0)).toBe("準決勝");
  for (const state of [{ run: {} }, { hidden: true }, { status: "reconnecting" }]) {
    extra = state;
    show();
    expect(host.textContent).toBe("");
  }
  extra = {};
  view.cup.me = undefined;
  show();
  expect(host.textContent).toBe("");
});
