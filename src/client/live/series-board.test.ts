// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiveGame, LiveLobby, LiveView } from "../../shared/room-live";
import { SERIES_REST, type SeriesView } from "../../shared/series";
import { SeriesBoard } from "./SeriesBoard";
import type { LiveSession } from "./session";

const config = { mode: "series" as const, teamSize: 3, signupMinutes: 15 };
const info = { id: "third", number: 3, packId: "daily", title: "日常", count: 6 };
const names = ["りん", "はるか", "つばめ", "りん（2）", "みどり", "なぎ"];
function waiting(): SeriesView {
  return {
    roster: names.map((name, i) => ({ name, state: i === 2 ? "pending" : "ready", team: i < 3 ? "blue" : "white" })),
    me: names[2], resumeAt: Date.now() + SERIES_REST, values: { blue: 4600, white: 5100 }, noRecord: [],
    chase: { team: "blue", needed: 501 },
    rounds: [
      { values: { blue: 2200, white: 2600 }, noRecord: [], outcome: "white" },
      { values: { blue: 2400, white: 2500 }, noRecord: [], outcome: "white" },
    ],
  };
}
function final(): SeriesView {
  const series = waiting();
  return {
    roster: series.roster, me: series.me, values: { blue: 7600, white: 7500 }, outcome: "blue", noRecord: [],
    rounds: [...series.rounds, { values: { blue: 3000, white: 2400 }, noRecord: [], outcome: "blue" }],
    awards: {
      mvps: [{ name: names[5], team: "white", total: 3000, scores: [1000, 1050, 950] }],
      comebacks: [{ name: names[2], team: "blue", total: 2200, scores: [500, 600, 1100], improvement: 500 }],
    },
  };
}

let lobby: LiveLobby;
let view: LiveView;
let extra: Record<string, unknown>;
let host: HTMLDivElement;
let root: Root;
const requestSeat = vi.fn(), manage = vi.fn(), transfer = vi.fn(), leave = vi.fn(), resume = vi.fn(), beforeStart = vi.fn();
const session = {
  snapshot: () => ({ view, status: "online", ...extra }),
  now: () => Date.now(), requestSeat, manage, transfer, leave, resume,
} as unknown as LiveSession;
const button = (label: string) => [...host.querySelectorAll("button")].find(b => b.textContent === label);
const click = (label: string) => act(() => button(label)!.click());
const show = (series = view.series!) => act(() => root.render(createElement(SeriesBoard, { series, session, beforeStart })));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  extra = {};
  lobby = {
    ...info, kind: "lobby", seat: null, ready: false, expiresAt: Date.now() + 800_000, canStart: false, readyCount: 5, count: 5,
    exchange: { ...config, revision: 7, counts: { blue: 3, white: 3 }, hostConfirmed: true },
  };
  view = { version: 1, owner: false, series: waiting(), round: lobby,
    temporary: { expiresAt: Date.now() + 900_000, hasHistory: true } };
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("distinguishes a two-game chase from the last game's target", () => {
  show();
  expect(host.textContent).toContain("500点差青は第3戦で白より501点多く取れば逆転です。");
  expect(host.querySelector("h2")?.textContent).toBe("第2戦の結果");
  expect(host.querySelectorAll(".series-scores tbody tr")).toHaveLength(2);
  expect(host.querySelector(".exchange-score [data-winner=true]")).toBeNull();
  expect(button("第3戦をスタート")).toBeUndefined();
  expect(host.textContent).toContain("りん（2）");
  const series = view.series!;
  series.rounds.pop();
  series.chase!.needed = 401;
  series.values = series.rounds[0].values;
  view.round = { ...lobby, id: "second", number: 2 };
  show();
  expect(host.textContent).toContain("残り2戦の合計で白より401点");
  click("次も参加する");
  expect(requestSeat).toHaveBeenCalledWith("second");
});

it("shows the personal record for the most recently announced game, including zero or no record", () => {
  view.result = { ...info, number: 2, id: "second", revealedAt: Date.now(), total: 0, participant: true,
    rows: [{ name: names[2], me: true, rank: 6, score: 0, correctKeys: 1, accuracy: 0.1 }] };
  show();
  expect(host.querySelector("[data-series-own]")?.textContent).toContain("自分の得点　0点");
  view.result.rows = [];
  show();
  expect(host.querySelector("[data-series-own]")?.textContent).toContain("記録なし");
  view.result.number = 1;
  show();
  expect(host.querySelector("[data-series-own]")).toBeNull();
});

it("never auto-starts and requires both the full break and the host's start authorization", () => {
  view.owner = true;
  view.series!.me = undefined;
  lobby.readyCount = 6;
  lobby.canStart = true;
  show();
  expect(button("次も参加する")).toBeUndefined();
  expect(host.textContent).toContain("休憩あと 5:00");
  expect(host.textContent).toContain("休憩中もこの画面を開いておいてください");
  expect(button("第3戦をスタート")!.disabled).toBe(true);
  act(() => vi.advanceTimersByTime(SERIES_REST - 1));
  expect(host.textContent).toContain("休憩あと 0:01");
  lobby.canStart = false;
  act(() => vi.advanceTimersByTime(1));
  expect(host.textContent).toContain("休憩終了");
  click("第3戦をスタート");
  expect(manage).not.toHaveBeenCalled();
  lobby.canStart = true;
  show();
  button("第3戦をスタート")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  lobby.exchange!.revision++;
  show();
  click("第3戦をスタート");
  expect(beforeStart).toHaveBeenCalledOnce();
  expect(manage).toHaveBeenCalledWith({ op: "start", id: "third", revision: 7 });
});

it("allows a playing host to transfer, resume or leave a waiting seat without changing teams", () => {
  view.owner = true;
  lobby.seat = "elsewhere";
  lobby.seatVersion = 17;
  show();
  click("このタブに移す");
  expect(transfer).toHaveBeenCalledWith({ id: "third", version: 17 });
  lobby.seat = "here";
  extra.paused = true;
  show();
  click("待機に戻る");
  expect(resume).toHaveBeenCalledOnce();
  click("待機をやめる");
  expect(leave).toHaveBeenCalledOnce();
  extra.cancellingSeat = true;
  show();
  expect(button("待機をやめる")).toBeUndefined();
  expect(button("第3戦をスタート")!.disabled).toBe(true);
  expect(button("名簿を確認")).toBeUndefined();
  expect(button("次も参加する")).toBeUndefined();
});

it("keeps the clock visible to a director but never shows partial team scores or awards", () => {
  const game: LiveGame = { ...info, kind: "game", startsAt: Date.now() + 4000, endsAt: Date.now() + 64000,
    participant: false, canPlay: false, exchange: config };
  view.round = game;
  view.owner = true;
  view.series!.me = undefined;
  view.series!.awards = final().awards;
  show();
  expect(host.textContent).toContain("開始まで4秒");
  act(() => vi.advanceTimersByTime(5000));
  expect(host.textContent).toContain("残り59秒");
  expect(host.textContent).not.toContain("MVP");
  expect(host.querySelector(".exchange-score")).toBeNull();
  expect(host.querySelectorAll(".series-scores tbody tr")).toHaveLength(2);
  expect(button("次も参加する")).toBeUndefined();
  act(() => vi.advanceTimersByTime(59000));
  expect(host.textContent).toContain("集計中");
});

it("shows a comeback, the other team's MVP, individual scores and the most improved player", () => {
  view.round = null;
  view.series = final();
  show();
  expect(host.querySelector("[data-series-announced='3'] h2")?.textContent).toBe("3戦マッチの結果");
  expect(host.querySelector("[data-winner=true]")?.textContent).toContain("7,600点");
  expect(host.textContent).toContain("100点差で逆転勝ち");
  expect(host.textContent).toContain("表彰の対象は3戦すべてに記録がある選手です。0点も記録に含みます。");
  expect(host.querySelector("[data-series-award=mvp]")?.textContent).toContain("白なぎ合計 3,000点");
  expect(host.querySelector("[data-series-award=mvp]")?.textContent).toContain("1,000点、1,050点、950点");
  const player = host.querySelector("[data-series-award=comeback][data-own=true]")!;
  expect(player.textContent).toContain("青つばめ自分500点アップ");
  expect(player.textContent).toContain("自己最高600点から、第3戦で1,100点");
});

it("shows all joint recipients, and suppresses absent prizes and an unauthorized award payload", () => {
  view.round = null;
  const series = view.series = final();
  const awards = series.awards!;
  awards.mvps.push({ name: names[0], team: "blue", scores: [900, 1000, 1100], total: 3000 });
  awards.comebacks = [];
  show();
  expect(host.querySelectorAll("[data-series-award=mvp]")).toHaveLength(2);
  expect(host.textContent).toContain("共同受賞");
  expect(host.textContent).not.toContain("殊勲賞");
  series.awards = { mvps: [], comebacks: [] };
  show();
  expect(host.textContent).toContain("今回は表彰がありません");
  expect(host.querySelector(".series-prize")).toBeNull();
  series.awards = undefined;
  show();
  expect(host.textContent).not.toContain("表彰");
  expect(host.textContent).not.toContain("MVP");
  expect(host.textContent).toContain("青の勝ち");
  series.awards = awards;
  series.me = undefined;
  show();
  expect(host.textContent).toBe("");
});

it("does not declare a winner when the cumulative points are tied or both teams have no records", () => {
  view.round = null;
  view.series = final();
  view.series.outcome = "draw";
  view.series.values = { blue: 0, white: 0 };
  view.series.awards = { mvps: [], comebacks: [] };
  show();
  expect(host.querySelector(".exchange-score")?.textContent).toContain("0点");
  expect(host.querySelector("[data-winner=true]")).toBeNull();
  expect(host.textContent).toContain("引き分け");
  view.series.outcome = "void";
  view.series.noRecord = ["blue", "white"];
  show();
  expect(host.querySelector(".exchange-score")?.textContent).not.toContain("0点");
  expect(host.textContent).toContain("不成立");
  expect(host.querySelector(".series-prize")).toBeNull();
});

it("removes actions at expiry and shows only past scores for a cancelled series", () => {
  lobby.expiresAt = Date.now() + 999;
  show();
  act(() => vi.advanceTimersByTime(1000));
  expect(button("次も参加する")).toBeUndefined();
  view.round = null;
  view.series!.awards = final().awards;
  view.series!.cancelled = true;
  show();
  expect(host.textContent).toContain("中止");
  expect(host.querySelector(".series-scores")).not.toBeNull();
  expect(host.querySelector(".series-chase, .series-prize, .exchange-score")).toBeNull();
});

it("hides a stale board, an unvalidated screen and the active typist's page", () => {
  show(waiting());
  expect(host.textContent).toBe("");
  for (extra of [{ hidden: true }, { status: "connecting" }, { run: {} }]) {
    show();
    expect(host.textContent).toBe("");
  }
  extra = {};
  view.temporary!.hostingElsewhere = true;
  show();
  expect(host.querySelector("button")).toBeNull();
});
