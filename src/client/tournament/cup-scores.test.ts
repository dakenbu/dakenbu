// @vitest-environment jsdom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CupRound } from "../../shared/cup";
import type { CupRow, CupStanding } from "../../shared/tournament/cup";
import { matchExample, scopeExample, tournamentExample } from "../../shared/tournament/examples";
import type { Control, TournamentView } from "../../shared/tournament/live";
import { RoomClock } from "../live/clock";
import * as connection from "./connection";
import { CupLive, CupResults } from "./Cup";
import { Director } from "./Director";
import { GameStage } from "./GameStage";
import { PlayerArea } from "./PlayerArea";
import { displayKey, Publication } from "./Results";
import { SeatAccess } from "./seat-access";
import * as transport from "./transport";
import { useOperation } from "./use-operation";

const slots = ["甲", "乙", "甲（2）", "丁"];
const first: CupRound = { number: 1, slots, outcomes: ["draw-right", "left-only"] };
const next = [slots[1], slots[2], slots[0], null];
const second: CupRound = { number: 2, slots: next, outcomes: ["draw", "bye"] };
const cup = { mode: "cup", size: 4, signupMinutes: 10, replySeconds: 60 } as const;
const accepted = (round: number, number: number, score: number): CupRow =>
  ({ round, number, name: slots[number - 1], status: "accepted", score });
const rows: CupRow[] = [accepted(1, 2, 0), accepted(1, 1, 0), accepted(1, 3, 234567),
  { round: 1, number: 4, name: slots[3], status: "withdrawn" }];
const result: CupStanding = { mode: "cup", size: 4, outcome: "ranked", rounds: [first, second],
  ranks: [[slots[1], slots[2]], [], [slots[0]], []] };
const control: Control = { ...scopeExample, role: "director", controlGeneration: 1, controlProof: "test" };

function frame(mode: "cup" | "total" | "wins" | "series" = "cup"): TournamentView {
  return { ...scopeExample, tournament: tournamentExample, role: "director", phase: "playing",
    revision: 1, noticeVersion: 1, startBy: 60000, viewUntil: 120000, eraseBy: 200000, closesAt: 120000,
    match: { ...matchExample, config: mode === "cup" ? cup : { mode, teamSize: 2, signupMinutes: 10 } },
    roster: slots.map((name, i) => ({ seatNumber: i + 1, name, confirmed: true, self: false, organizer: false, connected: true })),
    hostConfirmed: true, canStart: false, game: { roundId: "one", startsAt: 4000, endsAt: 64000 },
    cup: mode === "cup" ? { ...cup, rounds: [], players: [], current: { number: 1, slots } } : undefined,
    series: mode === "series" ? { rounds: [], values: { blue: 0, white: 0 }, noRecord: [], roster: [], players: [] } : undefined };
}

let host: HTMLElement, root: Root, clock: RoomClock;
let seat: SeatAccess | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  host = document.createElement("div");
  root = createRoot(host);
  clock = new RoomClock();
  for (let n = 0; n < 3; n++) clock.measure(n, n, n);
});
afterEach(() => {
  act(() => root.unmount());
  seat?.forget();
  seat = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows only the received personal rounds, even when the draw and ranks are visible", () => {
  const show = (players?: CupRow[], individualsOnly = false) => act(() =>
    root.render(createElement(CupResults, { result: { ...result, players }, self: 2, individualsOnly })));
  show();
  expect(host.textContent).toContain("同時優勝");
  expect(host.textContent).toContain("同順位");
  expect(host.textContent).toContain("不戦");
  expect(host.querySelector("details, .score-bars")).toBeNull();
  show(rows);
  expect(host.querySelectorAll("details")).toHaveLength(1);
  const sheet = host.querySelector("details")!;
  expect(sheet.querySelector("summary")?.textContent).toBe("第1回の個人得点");
  act(() => sheet.querySelector("summary")!.click());
  expect(sheet.open).toBe(true);
  expect(sheet.textContent).toContain("乙（自分）");
  expect(sheet.textContent).toContain("棄権");
  expect(sheet.querySelector(".cup-scores")?.textContent).toBe("第1組同点甲0点乙0点");
  expect(host.querySelector(".cup-draw .score-bars, .cup-places .score-bars")).toBeNull();
  expect(host.querySelector(".cup-places")?.textContent).not.toMatch(/234,?567|点差/);
  act(() => host.querySelector<HTMLButtonElement>(".cup-rounds button")!.click());
  expect(host.querySelector(".cup-draw")?.textContent).toContain("引き分け");
  expect(host.querySelector(".cup-draw")?.textContent).toContain("抽選で進出");
  expect(host.querySelector(".cup-draw")?.textContent).not.toMatch(/点|234,?567/);
  expect(sheet.open).toBe(true);
  show([...rows, accepted(2, 2, 400)], true);
  expect(host.querySelector(".cup-draw, .cup-places")).toBeNull();
  expect(host.querySelectorAll("details")).toHaveLength(2);
  expect(host.querySelectorAll(".score-bars")).toHaveLength(1);
  show([accepted(2, 2, 400), accepted(2, 3, 400)], true);
  expect(host.querySelector(".cup-scores")?.textContent).toBe("第1組同点乙400点甲（2）400点");
  expect(host.textContent).not.toMatch(/234,?567|第1回/);
  show(undefined, true);
  expect(host.textContent).toBe("");
});

it.each(["withdrawn", "empty", "missing", "declined", "bye"] as const)(
  "never gives a %s player a zero or uses the other round's mark", status => {
    const players: CupRow[] = [...rows, accepted(2, 2, 0), { round: 2, number: 3, name: slots[2], status }];
    const view: TournamentView = { ...frame(), phase: "published", cup: undefined, game: undefined,
      result: { ...result, players } };
    act(() => root.render(createElement(Publication, { view })));
    const last = host.querySelectorAll("details")[1];
    expect(last.querySelector(".score-bars")).toBeNull();
    expect(last.textContent).not.toMatch(/234,?567|点差|同点/);
    expect(last.querySelectorAll("strong")).toHaveLength(1);
    expect(last.querySelector("strong")?.textContent).toBe("0 点");
  });

it("keeps unannounced rows out of CupLive and honors rowsOnly without inferring opponents from the roster", () => {
  const view = frame();
  view.cup = { ...cup, rounds: [first], current: { number: 2, slots: next }, players: [], me: "甲" };
  const show = (players: CupRow[], rowsOnly = false) => {
    view.cup!.players = players;
    act(() => root.render(createElement(CupLive, { view, rowsOnly })));
  };
  show([accepted(2, 2, 8745), accepted(2, 3, 8746)]);
  expect(host.textContent).toContain("打鍵杯　第2回");
  expect(host.textContent).not.toMatch(/8,?74|点差|個人得点/);
  show(rows, true);
  expect(host.querySelector(".cup-draw, .cup-rounds")).toBeNull();
  expect(host.querySelectorAll("details .score-bars")).toHaveLength(1);
  show([accepted(1, 1, 55)], true);
  expect(host.querySelector(".score-bars")).toBeNull();
  expect(host.textContent).not.toContain("乙");
  show([]);
  expect(host.querySelector(".cup-draw")).not.toBeNull();
  expect(host.querySelector("details")).toBeNull();
  expect(host.textContent).not.toMatch(/234,?567|55|点差/);
});

function Host({ combined }: { combined: boolean }) {
  return createElement(Director, { control, playing: combined, application: useOperation(),
    onEnd: vi.fn(), onPhase: vi.fn(), showRoster: vi.fn(), onSeated: vi.fn() });
}
const time = () => host.querySelector(".match-clock [role=timer]")?.textContent;
const statuses = () => Array.from(host.querySelectorAll("[role=status]"), el => el.textContent).filter(Boolean);
const guidance = "全員が60秒間打ったあと、提出された記録を確認します。";
const competing = "競技中です。" + guidance;

it("drops the director's open cup sheet while reconnecting or changing rooms, including at publication", () => {
  const current = frame();
  current.cup = { ...cup, rounds: [first], players: rows, current: { number: 2, slots: next } };
  const channel = vi.spyOn(connection, "useRoom");
  const show = (view: TournamentView, reconnecting = false) => {
    channel.mockReturnValue({ view, clock, reconnecting });
    act(() => root.render(createElement(Host, { combined: false })));
  };
  const published: TournamentView = { ...current, game: undefined, cup: undefined, phase: "published",
    result: { ...result, players: rows } };
  for (const view of [current, published]) {
    show(view);
    act(() => host.querySelector("summary")!.click());
    expect(host.querySelector("details[open] .cup-scores")?.textContent).toContain("同点");
    show(view, true);
    expect(host.textContent).not.toMatch(/234,?567|同点|個人得点表/);
    show(view);
    expect(host.querySelector(".cup-scores")).not.toBeNull();
    show({ ...view, generation: view.generation + 1 });
    expect(host.querySelector(".cup-scores, .match-clock, details")).toBeNull();
    expect(host.textContent).not.toMatch(/234,?567/);
  }
});

it.each(["total", "wins", "series", "cup"] as const)(
  "gives the %s director a single clock only with current, calibrated game times", mode => {
    const view = frame(mode);
    const channel = vi.spyOn(connection, "useRoom");
    const show = (reconnecting = false) => {
      channel.mockReturnValue({ view, clock, reconnecting });
      act(() => root.render(createElement(Host, { combined: false })));
    };
    const game = view.game!;
    delete view.game;
    show();
    expect(time()).toBeUndefined();
    if (mode !== "cup") expect(statuses()).toEqual([competing]);
    view.game = game;
    clock.reset();
    show();
    expect(time()).toBeUndefined();
    if (mode !== "cup") expect(statuses()).toEqual([competing]);
    for (let i = 0; i < 3; i++) clock.measure(i, i, i);
    show();
    expect(time()).toBe("開始まで4秒");
    expect(host.textContent).toContain("中止して閉室");
    expect(host.textContent).toContain(matchExample.name);
    expect(host.querySelectorAll(".match-clock")).toHaveLength(1);
    expect(host.querySelectorAll(".match-teams")).toHaveLength(mode === "cup" ? 0 : 1);
    expect(host.querySelector(".score-bars, .start-countdown")).toBeNull();
    const now = vi.spyOn(clock, "now");
    now.mockReturnValue(20000);
    show();
    expect(time()).toBe("残り44秒");
    now.mockReturnValue(19000);
    show();
    expect(time()).toBe("残り44秒");
    show(true);
    expect(host.querySelector(".match-clock")).toBeNull();
    now.mockReturnValue(64000);
    show();
    expect(host.textContent).toContain("集計中");
    if (mode !== "cup") expect(statuses()).toEqual(["集計中", guidance]);
    now.mockReturnValue(62000);
    show();
    expect(time()).toBeUndefined();
    expect(host.textContent).toContain("集計中");
    expect(host.textContent).not.toMatch(/速報|0点|0勝/);
    view.phase = "saving";
    show();
    expect(host.textContent).toContain("保存待ち");
    if (mode !== "cup") expect(statuses()).toEqual(["集計中", "保存待ち　結果の発表までお待ちください。"]);
    view.phase = "checking";
    show();
    expect(host.querySelector(".match-clock")).toBeNull();
    expect(host.textContent).toContain("確認中");
  });

it.each(["total", "wins", "series"] as const)(
  "follows the %s director clock when the organizer's player seat is on another screen", mode => {
    const view = frame(mode);
    view.roster[0].organizer = true;
    vi.spyOn(connection, "useRoom").mockReturnValue({ view, clock, reconnecting: false });
    const show = () => act(() => root.render(createElement(Host, { combined: false })));
    const game = view.game!;
    delete view.game;
    show();
    expect(time()).toBeUndefined();
    expect(statuses()).toEqual([competing]);
    view.game = game;
    show();
    act(() => vi.advanceTimersByTime(1000));
    expect(time()).toBe("開始まで3秒");
    expect(statuses()).toEqual([guidance]);
    act(() => vi.advanceTimersByTime(3000));
    expect(time()).toBe("残り60秒");
    expect(statuses()).toEqual(["対戦中", competing]);
    act(() => vi.advanceTimersByTime(60000));
    expect(time()).toBeUndefined();
    expect(statuses()).toEqual(["集計中", guidance]);
  });

it.each(["total", "wins", "series"] as const)(
  "tracks the %s director's notice with the displayed clock through ticks, corrections and remounts", mode => {
    const view = frame(mode);
    const channel = vi.spyOn(connection, "useRoom").mockReturnValue({ view, clock, reconnecting: false });
    const show = () => act(() => root.render(createElement(Host, { combined: false })));
    const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
    show();
    advance(1700);
    expect(time()).toBe("開始まで3秒");
    expect(statuses()).toEqual([guidance]);
    expect(vi.getTimerCount()).toBe(1);
    advance(2299);
    expect(time()).toBe("開始まで1秒");
    expect(statuses()).toEqual([guidance]);
    advance(1);
    expect(time()).toBe("残り60秒");
    expect(statuses()).toEqual(["対戦中", competing]);
    expect(channel).toHaveBeenCalledTimes(1);

    act(() => root.render(null));
    expect(vi.getTimerCount()).toBe(0);
    const now = vi.spyOn(clock, "now").mockReturnValue(3999);
    show();
    expect(time()).toBe("残り60秒");
    expect(statuses()).toEqual(["対戦中", competing]);
    now.mockRestore();
    show();
    advance(59999);
    expect(time()).toBe("残り1秒");
    expect(statuses()).toEqual(["対戦中", competing]);
    advance(1);
    expect(time()).toBeUndefined();
    expect(statuses()).toEqual(["集計中", guidance]);
    expect(vi.getTimerCount()).toBe(0);
    advance(209);
    show();
    expect(statuses()).toEqual(["集計中", guidance]);
    act(() => root.render(null));
    vi.spyOn(clock, "now").mockReturnValue(63999);
    show();
    expect(time()).toBeUndefined();
    expect(statuses()).toEqual(["集計中", guidance]);
  });

it("starts a fresh director clock at every game, retaining the announced series total during the break", () => {
  const view = frame("series");
  vi.spyOn(connection, "useRoom").mockReturnValue({ view, clock, reconnecting: false });
  const show = () => act(() => root.render(createElement(Host, { combined: false })));
  const now = vi.spyOn(clock, "now");
  for (let n = 1; n <= 3; n++) {
    view.phase = "playing";
    view.game = { roundId: String(n), startsAt: 4000, endsAt: 64000 };
    now.mockReturnValue(0);
    show();
    expect(host.querySelector(".match-clock")?.textContent).toContain(`第${n}戦`);
    expect(time()).toBe("開始まで4秒");
    expect(statuses()).toContain(guidance);
    expect(host.textContent).not.toContain("競技中です。");
    expect(host.querySelector(".series-board + [role=status]")?.textContent).toBe(guidance);
    expect(host.querySelectorAll(".series-board details[open]")).toHaveLength(n - 1);
    now.mockReturnValue(4000);
    show();
    expect(time()).toBe("残り60秒");
    expect(statuses()).toContain(competing);
    now.mockReturnValue(64000);
    show();
    expect(host.textContent).toContain("集計中");
    expect(host.textContent).not.toContain("競技中です。");
    if (n === 3) break;
    delete view.game;
    view.phase = "break";
    const series = view.series!;
    series.rounds.push({ values: { blue: 100, white: 99 }, noRecord: [], outcome: "blue" });
    series.players.push({ round: n, number: 1, team: "blue", name: slots[0], status: "accepted", score: 100 });
    series.values = { blue: 100 * n, white: 99 * n };
    series.chase = { team: "white", needed: n + 1 };
    series.resumeAt = 364000;
    show();
    expect(host.querySelector(".match-clock")).toBeNull();
    expect(host.textContent).not.toContain(guidance);
    expect(host.textContent).toContain("休憩");
    expect(host.querySelector(".score-bars")?.textContent).toContain(`青${n * 100}点白${n * 99}点`);
    expect(host.textContent).toContain(`${n + 1}点多く取れば逆転`);
    expect(host.textContent).toContain(`第${n + 1}戦を始める`);
    act(() => host.querySelectorAll<HTMLElement>(".series-board summary")[n - 1].click());
  }
});

function withSeat(view: TournamentView, typing: boolean) {
  const expiresAt = Date.now() + 600000;
  const access = seat = SeatAccess.issue(scopeExample, false, expiresAt, "test");
  expect(access.seated({ ...scopeExample, status: "seated", seatNumber: 1, seatVersion: 1,
    loginRequired: false, expiresAt }, { userId: null, sessionId: null })).toBe(true);
  view.roster[0].organizer = true;
  const player: TournamentView = { ...view, role: "player", roster: view.roster.map(p => ({ ...p, self: p.organizer })),
    cup: view.cup && { ...view.cup, me: slots[0] } };
  if (typing) {
    access.prepareInput(view.revision);
    player.game = { ...view.game!, words: [{ id: "one", display: "あお", reading: "あお" }], order: [0] };
  }
  const directorLink = { view, clock, reconnecting: false }, playerLink = { view: player, clock, reconnecting: false };
  vi.spyOn(connection, "useRoom").mockImplementation(key => key.role === "director" ? directorLink : playerLink);
  const show = (combined: boolean) => act(() => root.render(createElement(Fragment, null,
    createElement(GameStage, { turn: access.turn }),
    combined && createElement(Host, { combined }),
    createElement(PlayerArea, { access, onEnd: vi.fn(), combined: combined ?
      { phase: view.phase, shownResult: displayKey(view) } : undefined }))));
  return { show, player };
}

function expectCombinedGuidance() {
  expect(statuses()).toContain(guidance);
  expect(host.textContent).not.toContain("競技中です。");
}

it.each(["total", "wins", "series", "cup"] as const)(
  "does not introduce a second countdown on the %s director's own typing screen", async mode => {
    const { show } = withSeat(frame(mode), true);
    show(true);
    act(() => vi.advanceTimersByTime(1200));
    expect(host.querySelectorAll(".typing-stage .start-countdown")).toHaveLength(1);
    expect(host.querySelector(".match-clock")).toBeNull();
    expect(host.textContent).toContain("選手席");
    expect(host.textContent).toContain("中止して閉室");
    if (mode === "cup") return;
    expectCombinedGuidance();
    act(() => vi.advanceTimersByTime(4000));
    expect(host.querySelector(".typing-stage .room-word")?.textContent).toBe("あお");
    vi.spyOn(transport, "live").mockResolvedValue({ status: "scores", receipt: "accepted" });
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" })); });
    expect(host.querySelector(".typing-stage .live-accuracy")?.textContent).toContain("100");
    expectCombinedGuidance();
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(statuses()).toContain("集計中");
    expectCombinedGuidance();
  });

it.each(["total", "wins", "series", "cup"] as const)(
  "shows one %s clock with the notice on a restored seat that cannot resume typing", mode => {
    const { show } = withSeat(frame(mode), false);
    for (const combined of [true, false]) {
      show(combined);
      expect(host.querySelectorAll(".match-clock")).toHaveLength(1);
      expect(time()).toBe("開始まで4秒");
      expect(host.textContent).toContain("打鍵を再開できません");
      expect(host.querySelector(".typing-stage")).toBeNull();
    }
  });

it.each(["total", "wins", "series"] as const)(
  "leaves the %s phase to the restored player's clock on a combined screen", mode => {
    const { show } = withSeat(frame(mode), false);
    show(true);
    expect(time()).toBe("開始まで4秒");
    expectCombinedGuidance();
    act(() => vi.advanceTimersByTime(4000));
    expect(time()).toBe("残り60秒");
    expectCombinedGuidance();
    act(() => vi.advanceTimersByTime(60000));
    expect(statuses()).toContain("集計中");
    expectCombinedGuidance();
  });

it.each(["bye", "declined"])("uses only the director's received time when a combined seat is %s", status => {
  const view = frame();
  view.cup!.current = { number: 2, slots: status === "bye" ? next : [null, null, slots[1], slots[2]] };
  view.cup!.rounds = [first];
  const { show, player } = withSeat(view, false);
  delete player.game;
  player.cup!.players = rows;
  show(true);
  expect(host.querySelectorAll(".cup-draw")).toHaveLength(1);
  expect(host.querySelectorAll("details .cup-scores")).toHaveLength(1);
  expect(host.querySelectorAll(".match-clock")).toHaveLength(1);
  expect(host.textContent).toContain(status === "bye" ? "今回は不戦" : "この先の出場はありません");
  show(false);
  expect(host.querySelector(".match-clock")).toBeNull();
  expect(host.querySelector(".cup-draw")).not.toBeNull();
});
