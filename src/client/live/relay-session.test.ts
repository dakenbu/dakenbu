// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiveClientMessage, LiveGame, LiveServerMessage, LiveView } from "../../shared/room-live";
import { FIXED_RELAY_DEFAULTS } from "../../shared/fixed-relay";
import type { FixedRelayView, FixedResult } from "../../shared/fixed-relay-live";
import { relayTiming, type RelayScoreboard, type RelayView } from "../../shared/relay";
import { api, ApiError } from "../lib/api";
import * as exchange from "./exchange";
import { RoomClock } from "./clock";
import { ExchangePrompt } from "./ExchangePrompt";
import { FixedRelayBoard } from "./FixedRelayBoard";
import { RelayObservation } from "./relay-commentary";
import RoomLivePage from "./RoomLivePage";
import { LiveSession } from "./session";
import { TemporaryAccess } from "./temporary-access";

class Socket {
  static OPEN = 1;
  readyState = 1;
  packets: LiveClientMessage[] = [];
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  constructor() { socket = this; }
  send(data: string) { this.packets.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
  deliver(message: LiveServerMessage) { this.onmessage?.({ data: JSON.stringify(message) }); }
  ping() { this.deliver({ type: "pong", sent: performance.now(), now: Date.now() }); }
  state(view: LiveView) { this.deliver({ type: "state", view, now: Date.now() }); }
  pack(id: string, version: number) {
    this.deliver({ type: "pack", id, version, words: [{ id: "one", display: "非公開の問題", reading: "a" }] });
  }
}

let socket: Socket;
let unmount: () => void;
let root: Root;
let page: HTMLDivElement;
const slug = "r".repeat(22);
const title = { title: "日常", count: 2, packId: "preset-ja-daily" };
const lineup: RelayView["lineup"] = { blue: ["先頭の青", "次の青", "最後の青"], white: ["先頭の白", "次の白", "最後の白"] };
const waiting = { team: "blue", leg: 2, seat: "here", seatVersion: 4, ready: true } as const;
const result = { leg: 1, revealedAt: 1, recalculated: ["blue" as const], status: { blue: "accepted", white: "empty" } as const };
const sample: RelayScoreboard = { phase: "live", leg: 1, second: 30, values: { blue: 1920, white: 1800 }, gap: 120, leader: "blue" };
function frame(firstStartsAt: number, leg: number, version: number, me?: RelayView["me"], board?: RelayScoreboard): LiveView {
  const { startsAt, endsAt } = relayTiming(firstStartsAt, leg);
  const participant = leg === me?.leg && !me.absent;
  const game: LiveGame = {
    ...title, kind: "game", id: leg === 1 ? "relay" : "leg-" + leg, number: leg, startsAt, endsAt, participant,
    canPlay: participant && me.seat === "here", seatVersion: participant ? me.seatVersion : undefined,
    exchange: { mode: "relay", teamSize: 3, signupMinutes: 10, team: participant ? me.team : undefined },
  };
  const results = leg > 1 && board && board.leg > 1 ? [result] : [];
  return {
    owner: !me, version, round: board?.phase === "final" ? null : game, nickname: me && lineup[me.team][me.leg - 1],
    temporary: { closed: true, expiresAt: firstStartsAt + 3600000, hasHistory: !!results.length },
    relay: { id: "relay", firstStartsAt, leg, teamSize: 3, lineup, me, watch: board && { board, results } },
  };
}

const button = (text: string) => [...page.querySelectorAll("button")].find(b => b.textContent?.includes(text))!;
const board = () => page.querySelector(".relay-board");
function observeNotice() {
  const observations = vi.spyOn(RelayObservation.prototype, "update");
  return () => {
    const screen = observations.mock.contexts.at(-1);
    return screen instanceof RelayObservation ? screen.notice : undefined;
  };
}
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const frameOnPage = (view: LiveView) => act(async () => { socket.state(view); });
async function visit(view: LiveView) {
  if (view.owner) new TemporaryAccess(slug, "original");
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await frameOnPage(view);
}
async function setup(view: LiveView, roundTrip = 0) {
  const session = new LiveSession(slug, true);
  unmount = session.mount();
  await vi.advanceTimersByTimeAsync(0);
  socket.state(view);
  socket.pack("relay", view.version);
  for (let i = 0; i < 3; i++) socket.deliver({ type: "pong", sent: performance.now() - roundTrip, now: Date.now() });
  await vi.advanceTimersByTimeAsync(0);
  return session;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("WebSocket", Socket);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(exchange, "loadExchangePrompt").mockResolvedValue(ExchangePrompt);
  vi.spyOn(api, "temporary").mockRejectedValue(new ApiError("未設定", 400)).mockResolvedValueOnce({ ticket: "initial" });
  history.replaceState(null, "", "/live");
  page = document.body.appendChild(document.createElement("div"));
  root = createRoot(page);
  unmount = () => {};
});
afterEach(() => {
  unmount();
  act(() => root.unmount());
  page.remove();
  sessionStorage.clear();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps the two teams in place and hides the lead on stale frames", async () => {
  const first = Date.now() - 31_000;
  await visit(frame(first, 1, 1, waiting, sample));
  expect(board()?.textContent).toContain("次はあなたの番");
  expect(board()?.querySelector(".relay-top")?.textContent).toMatch(/速報第1区.*残り29秒/);
  expect(board()?.querySelector(".relay-score-head")?.textContent).toContain("第1区・30秒時点");
  expect([...page.querySelectorAll(".relay-order bdi")].map(n => n.textContent))
    .toEqual(["先頭の青", "先頭の白", "次の青", "次の白"]);
  expect(board()?.textContent).toContain("青が120点リード");
  const bands = () => [...page.querySelectorAll(".exchange-score [data-exchange-team]")].map(node => node.textContent);
  expect(bands()).toEqual(["青1,920点", "白1,800点"]);
  expect(page.querySelector("[data-winner=true]")).toBeNull();
  await advance(2000);
  expect(board()?.textContent).toContain("更新待ち");
  expect(board()?.textContent).not.toContain("リード");
  expect(board()?.querySelector(".relay-lead")?.textContent).toBe("点差　—");
  expect(board()?.querySelector(".relay-current, .score-track")).toBeNull();
  expect(board()?.querySelector(".relay-score-head")?.textContent).toContain("第1区・30秒時点");
  expect(bands()).toEqual(["青1,920点", "白1,800点"]);
  const fresh = { ...sample, second: 32, values: { blue: 1790, white: 1800 }, gap: 10, leader: "white" as const };
  await frameOnPage(frame(first, 1, 2, waiting, fresh));
  expect(board()?.textContent).toContain("白が10点リード");
  await frameOnPage(frame(first, 1, 1, waiting, sample));
  expect(bands()).toEqual(["青1,790点", "白1,800点"]);
});

for (const order of ["timer", "frame"] as const) {
  it.each([32_999, 33_000, 33_001])(`compares frames at %i ms on the room clock (${order} first)`, async at => {
    const from = order === "timer" ? 32_000 : 30_000;
    const first = Date.now() - from;
    await visit(frame(first, 1, 1, undefined, sample));
    await act(async () => socket.ping());
    expect(board()?.textContent).toContain("青が120点リード");
    if (order === "timer") await advance(at - from);
    else {
      // Time passed with the event loop busy. Deliver the message before
      // letting an overdue callback run.
      vi.spyOn(performance, "now").mockReturnValue(performance.now() + at - from);
    }
    const view = frame(first, 1, 2, undefined, { ...sample, second: 31 });
    await act(async () => socket.deliver({ type: "state", view, now: first + at }));
    expect(board()?.textContent).toContain("31秒時点");
    if (at <= 33_000) expect(board()?.textContent).toContain("青が120点リード");
    else {
      expect(board()?.textContent).toContain("更新待ち");
      expect(board()?.textContent).not.toContain("リード");
    }
  });
}

it.each([1000, 3100])("expires the lead and commentary with %ims downlink even before the first pong", async delay => {
  const notice = observeNotice();
  // Place the deadline between two 100 ms ticks.
  const first = Date.now() + 37 - 30_000;
  new TemporaryAccess(slug, "original");
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const delayed = (second: number) => {
    const view = frame(first, 1, second, undefined, { ...sample, second });
    view.relay!.watch!.notice = {
      id: "cue-" + second, output: "common", kind: "lead", version: second, leg: 1,
      second, at: first + second * 1000, expiresAt: first + second * 1000 + 5000, leader: "blue", gap: 120,
    };
    return act(async () => socket.deliver({ type: "state", view, now: Date.now() - delay }));
  };
  await advance(delay + 37);
  await delayed(30);
  if (delay < 3000) {
    expect(notice()?.id).toBe("cue-30");
    await act(async () => {
      for (let i = 0; i < 3; i++) socket.deliver({ type: "pong", sent: performance.now() - delay, now: Date.now() - delay });
    });
    await advance(2998 - delay);
    expect(notice()?.id).toBe("cue-30");
    await advance(2);
  }
  expect(board()?.textContent).toContain("更新待ち");
  expect(notice()).toBeUndefined();
  if (delay === 1000) {
    await advance(100);
    await delayed(31);
    expect(board()?.textContent).not.toContain("リード");
    expect(notice()).toBeUndefined();
    await delayed(32);
    expect(board()?.textContent).toContain("青が120点リード");
    expect(notice()?.id).toBe("cue-32");
  }
});

it.each([
  [1, "live", 59, 60_000, "第1区 集計中"],
  [1, "confirmed", 60, 63_000, "速報待ち"],
  [3, "live", 59, 186_000, "最終集計中"],
] as const)("hides the lead of leg %i (%s) at the boundary between ticks", async (leg, phase, second, end, label) => {
  const first = Date.now() + 37 - end;
  await visit(frame(first, phase === "confirmed" ? leg + 1 : leg, 1, undefined, { ...sample, leg, phase, second }));
  await advance(35);
  expect(board()?.textContent).toContain("青が120点リード");
  if (phase === "confirmed") {
    expect(board()?.querySelector(".relay-split")?.textContent).toContain("第1区まで確定");
    expect(board()?.querySelector(".relay-chart, .exchange-score")).toBeNull();
  } else {
    expect(board()?.querySelector(".relay-score-head")?.textContent).toContain("59秒時点");
  }
  await advance(2);
  expect(board()?.textContent).toContain(label);
  expect(board()?.textContent).not.toContain("リード");
  if (end === 60_000) {
    expect(board()?.querySelector(".relay-countdown")?.textContent).toContain("開始まで3秒");
    expect(board()?.querySelector(".relay-chart, .exchange-score, .relay-split, .relay-lead")).toBeNull();
    expect(board()?.textContent).not.toMatch(/1,920|1,800|59秒時点|同点|点差/);
    return;
  }
  expect(board()?.querySelector(".relay-lead")?.textContent).toBe(phase === "confirmed" ? "スタート" : "点差　—");
  expect(board()?.querySelector(".relay-current, .score-track")).toBeNull();
  expect(board()?.textContent).toMatch(/青1,920点.*白1,800点/);
  expect(board()?.textContent).toContain(phase === "confirmed" ? "第2区開始時点" : "59秒時点");
  if (phase === "confirmed") expect(board()?.querySelector(".relay-split[data-compact=true]")?.textContent)
    .toBe("第1区まで確定青1,920点白1,800点");
});

it("follows the next clock during collection even if the room is silent", async () => {
  const first = Date.now() - 59_000;
  const me = { ...waiting, leg: 3 };
  await visit(frame(first, 1, 1, me, { ...sample, second: 59 }));
  await advance(1000);
  function handoff() {
    expect(board()?.textContent).toMatch(/第2区.*開始まで3秒.*第1区 集計中/);
    expect(board()?.textContent).not.toMatch(/リード|1,920|1,800|59秒時点|点差/);
    expect(board()?.querySelector(".exchange-score, .relay-chart, .relay-split")).toBeNull();
    expect([...page.querySelectorAll(".relay-pass bdi")].map(n => n.textContent))
      .toEqual(["先頭の青", "次の青", "先頭の白", "次の白"]);
  }
  handoff();
  await frameOnPage(frame(first, 2, 2, me, { ...sample, phase: "collecting", second: 59 }));
  handoff();
  await advance(4200);
  expect(board()?.textContent).toMatch(/第1区 集計中.*第2区.*残り59秒.*第1区・59秒時点の速報・未確定.*青1,920点.*白1,800点/);
  expect(board()?.querySelector(".relay-split, .score-track, .relay-current")).toBeNull();
  expect(board()?.textContent).not.toMatch(/リード|勝ち|非公開の問題/);
});

it.each(["here", "elsewhere"] as const)("closes the director's open history at the %s cutoff despite 1s downlink", async seat => {
  new TemporaryAccess(slug, "original");
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  // Every state, including the first one, spends one second in flight.
  await advance(1000);
  const first = Date.now() - 122_563;
  const me = { ...waiting, leg: 3, seat };
  const present = { ...frame(first, 2, 1, me, { ...sample, leg: 2, second: 58 }), owner: true };
  const delayed = (view: LiveView) => act(async () => socket.deliver({ type: "state", view, now: Date.now() - 1000 }));
  await delayed(present);
  await act(async () => {
    for (let i = 0; i < 3; i++) socket.deliver({ type: "pong", sent: performance.now() - 1000, now: Date.now() - 1000 });
  });
  vi.mocked(api.temporary).mockResolvedValueOnce({ results: [{
    ...title, number: 1, participant: false, id: "relay", revealedAt: 1, total: 305,
    rows: [{ name: lineup.blue[0], score: 3050, rank: 1, correctKeys: 305, accuracy: 100, me: false }],
  }] });
  await act(async () => button("区間別の個人得点表").click());
  await act(async () => button("第1区").click());
  expect(page.textContent).toContain("3,050");
  await advance(435);
  expect(board()).not.toBeNull();
  await advance(2);
  expect(board()).toBeNull();
  expect(page.textContent).not.toMatch(/個人得点表|3,050|1,920|リード|先頭の青/);
  await delayed({ ...present, version: 2 });
  expect(board()).toBeNull();
  await advance(1000);
  const playing = frame(first, 3, 3, me, sample);
  await delayed({ ...playing, owner: true });
  expect(board()).toBeNull();
  // Only confirmed absence can release the restriction during this turn.
  await delayed({ ...frame(first, 3, 4, { ...me, absent: true }, { ...sample, phase: "waiting", leg: 3 }), owner: true });
  expect(board()?.textContent).toContain("欠場");
});

it("keeps an early spectator cutoff closed when the next ping narrows the uncertainty", async () => {
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  // The initial request took 300 ms to reach the room. Its reply took none.
  await advance(300);
  const first = Date.now() - 59_500;
  const view = frame(first, 1, 1, waiting, { ...sample, second: 59 });
  await frameOnPage(view);
  expect(board()).not.toBeNull();
  await advance(200);
  expect(board()).toBeNull();
  await act(async () => socket.ping());
  await frameOnPage({ ...view, version: 2 });
  expect(board()).toBeNull();
  await advance(300);
  await frameOnPage(frame(first, 2, 3, { ...waiting, absent: true }, { ...sample, phase: "collecting" }));
  expect(board()?.textContent).toContain("欠場");
});

it("does not reveal a roster, cumulative points or history to an unregistered visitor", async () => {
  const visitor = { ...frame(Date.now() - 31_000, 1, 1, undefined, sample), owner: false };
  await visit(visitor);
  expect(page.textContent).not.toMatch(/1,920|リード|先頭の青|個人得点表/);
  expect(page.textContent).toContain("参加受付は終了");
});

it("waits through the anchor's submission window before requesting a lost final result", async () => {
  const first = Date.now() - 186_000;
  const view = frame(first, 3, 1, { ...waiting, leg: 1 }, { ...sample, phase: "finalizing", leg: 3, second: 59 });
  await setup(view);
  const http = vi.mocked(api.temporary);
  http.mockClear();
  http.mockResolvedValue({ now: Date.now(), view });
  await vi.advanceTimersByTimeAsync(4000);
  expect(http).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(http.mock.calls.map(([path]) => path)).toEqual([slug + "/status"]);
});

it("shows the final winner only after collecting and keeps reasons and a valid zero visible", async () => {
  const first = Date.now() - 186_000;
  const final = frame(first, 3, 1, undefined, { ...sample, phase: "finalizing", leg: 3, second: 59 });
  await visit(final);
  expect(board()?.textContent).toMatch(/最終集計中.*未確定.*第2区.*第3区/);
  expect(board()?.textContent).not.toMatch(/リード|勝ち/);
  const standings = frame(first, 3, 2, undefined, {
    phase: "final", leg: 3, second: 0, values: { blue: 0, white: 0 }, outcome: "white", noRecord: ["blue"],
  });
  standings.relay!.watch!.results = [
    { ...result, recalculated: ["white"], status: { blue: "absent", white: "accepted" } },
    { ...result, leg: 2, status: { blue: "withdrawn", white: "empty" } },
    { ...result, leg: 3, status: { blue: "failed", white: "missing" } },
  ];
  await frameOnPage(standings);
  expect(board()?.querySelector("#live-results")?.textContent).toContain("打鍵リレーの結果");
  expect(board()?.querySelector("[data-winner=true]")?.textContent).toBe("白0点");
  expect(board()?.textContent).toContain("白の勝ち");
  expect(board()?.textContent).not.toContain("点差");
  expect(board()?.textContent).toMatch(/欠場.*提出記録で再計算.*棄権.*正打なし.*開始できず.*未提出/);
  await act(async () => socket.deliver({ type: "deleted" }));
  expect(page.textContent).not.toMatch(/勝ち|記録なし|個人得点表/);
});

it("separates an invalid submission from an absent player and a missing submission", async () => {
  const final = frame(Date.now() - 190_000, 3, 1, undefined, {
    phase: "final", leg: 3, second: 0, values: { blue: 0, white: 0 }, outcome: "void", noRecord: ["blue", "white"],
  });
  final.relay!.watch!.results = [1, 2, 3].map(leg => ({
    ...result, leg, recalculated: [], status: { blue: "invalid", white: leg === 1 ? "missing" : "absent" },
  }));
  await visit(final);
  expect(board()?.textContent).toMatch(/不成立.*有効な記録がないため加点なし.*未提出.*欠場/);
  expect(board()?.querySelector("[data-winner=true]")).toBeNull();
});

it("requires fresh validation and explicit readiness after leaving and reopening a future seat", async () => {
  const first = Date.now() - 31_000;
  const me = { ...waiting, ready: false };
  const session = await setup(frame(first, 1, 1, me, sample));
  const actions = () => socket.packets.filter(p => p.type === "ready" || p.type === "away");
  const ready = { type: "ready", id: "relay", seatVersion: 4 };
  expect(actions()).toEqual([ready]);
  socket.state(frame(first, 1, 2, waiting, sample));
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(session.snapshot().view?.relay?.watch).toBeUndefined();
  expect(session.snapshot().relayBoard).toBeUndefined();
  expect(actions()).toEqual([ready, { ...ready, type: "away" }]);
  let release!: (value: object) => void;
  vi.mocked(api.temporary).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  socket.state(frame(first, 1, 3, me, sample));
  expect(session.snapshot().relayBoard).toBeUndefined();
  release({ view: frame(first, 1, 4, me, sample), now: Date.now() });
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().relayBoard).toEqual(sample);
  expect(session.snapshot().paused).toBe(true);
  session.resume();
  expect(actions()).toEqual([ready, { ...ready, type: "away" }, ready]);
  socket.onclose?.({ code: 1006 });
  expect(session.snapshot().view?.relay?.watch).toBeUndefined();
  expect(session.snapshot().relayBoard).toBeUndefined();
});

it("keeps an opening cancellation a withdrawal across reconnect and the first start", async () => {
  const first = Date.now() + 4010;
  const me = { ...waiting, leg: 1 };
  const view = frame(first, 1, 2, me);
  const session = await setup({ ...view, version: 1, relay: undefined, round: {
    ...title, id: "relay", number: 1, kind: "lobby", expiresAt: first + 10_000, readyCount: 6,
    seat: "here", seatVersion: me.seatVersion, ready: true, canStart: false,
    exchange: { mode: "relay", teamSize: 3, signupMinutes: 10, counts: { blue: 3, white: 3 }, revision: 1, hostConfirmed: true },
  } });
  session.leave();
  await vi.advanceTimersByTimeAsync(10);
  socket.state(view);
  expect(session.snapshot().attempt?.outcome).toBe("withdrawing");
  vi.mocked(api.temporary).mockResolvedValueOnce({ ticket: "again" });
  const old = socket;
  socket.onclose?.({ code: 1006 });
  await vi.advanceTimersByTimeAsync(2000);
  expect(socket).not.toBe(old);
  socket.state({ ...view, version: 3 });
  socket.ping();
  await vi.advanceTimersByTimeAsync(2150);
  expect(session.snapshot().run).toBeUndefined();
  expect(session.snapshot().attempt?.outcome).toBe("withdrawing");
  expect(socket.packets.filter(p => p.type === "leave")).toEqual([{ type: "leave", id: "relay", seatVersion: 4 }]);
});

it("uses the persistent relay id for transfers and preparation during a later leg", async () => {
  const first = Date.now() - 87_000;
  const me = { ...waiting, leg: 3, seat: "elsewhere" as const };
  const board: RelayScoreboard = { ...sample, leg: 2, second: 23 };
  const session = await setup(frame(first, 2, 1, me, board));
  session.transfer({ id: "relay", version: 3 });
  expect(socket.packets.some(packet => packet.type === "transfer")).toBe(false);
  session.transfer({ id: "relay", version: 4 });
  expect(socket.packets.at(-1)).toEqual({ type: "transfer", id: "relay", seatVersion: 4 });
  const moved = { ...waiting, leg: 3, ready: false, seatVersion: 5 };
  socket.state(frame(first, 2, 2, moved, board));
  socket.pack("relay", 2);
  await vi.advanceTimersByTimeAsync(0);
  expect(socket.packets.at(-1)).toEqual({ type: "ready", id: "relay", seatVersion: 5 });
  expect(session.snapshot().joining).toBeUndefined();
});

it.each([[-50, 10, 500], [50, 10, 10], [-50, 0, 1000], [50, 0, 0]])(
  "keeps turn boundaries after 3400s at %i ppm with %ims up, %ims down", async (ppm, uplink, delay) => {
  const scale = 1 + ppm / 1e6;
  const elapsed = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => elapsed() * scale);
  const session = await setup({ owner: false, version: 1, round: null,
    temporary: { expiresAt: Date.now() + 3_600_000, hasHistory: false, closed: false } });
  const ping = () => socket.deliver({ type: "pong", sent: performance.now() - (delay + uplink) * scale, now: Date.now() - delay });
  for (let i = 0; i < 680; i++) {
    vi.advanceTimersByTime(5000);
    ping();
  }
  const first = Date.now() - 59_000;
  const state = (view: LiveView) => socket.deliver({ type: "state", view, now: Date.now() - delay });
  state(frame(first, 1, 2, waiting, { ...sample, second: 58 }));
  socket.pack("relay", 2);
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().relayBoard?.phase).toBe("live");
  vi.advanceTimersByTime(1000);
  expect(session.snapshot().relayBoard).toBeUndefined();
  vi.advanceTimersByTime(delay);
  state(frame(first, 2, 3, waiting));
  socket.pack("leg-2", 3);
  socket.deliver({ type: "order", id: "leg-2", version: 3, order: [0] });
  const start = session.snapshot().run!.startMs;
  const scheduled = first + 63_000;
  expect(start).toBeGreaterThanOrEqual(performance.now() + (scheduled - Date.now()) * scale);
  vi.advanceTimersByTime(Math.ceil((start - performance.now()) / scale));
  session.playing(true);
  const received: number[] = [];
  const send = socket.send.bind(socket);
  vi.spyOn(socket, "send").mockImplementation(data => {
    const packet: LiveClientMessage = JSON.parse(data);
    if (packet.type === "relay-progress") {
      expect(Date.now() + uplink).toBeGreaterThanOrEqual(scheduled + packet.second * 1000);
      if (Date.now() + uplink < scheduled + 60_000) received.push(packet.second);
    }
    send(data);
  });
  for (let i = 0; i < 12; i++) {
    ping();
    vi.advanceTimersByTime(5000);
  }
  // With a full second of downstream delay even a zero-uplink last
  // second would reach the room at or after the end of the leg.
  expect(received).toEqual(Array.from({ length: delay === 1000 ? 58 : 59 }, (_, i) => i + 1));
});

async function arm(order = true, roundTrip = 0) {
  const first = Date.now() - 59_000;
  const session = await setup(frame(first, 1, 1, waiting, { ...sample, second: 59 }), roundTrip);
  await vi.advanceTimersByTimeAsync(1000);
  expect(session.snapshot().relayBoard).toBeUndefined();
  socket.state(frame(first, 2, 2, waiting));
  socket.pack("leg-2", 2);
  if (order) socket.deliver({ type: "order", id: "leg-2", version: 2, order: [0] });
  return { session, first };
}

it.each([
  { leg: 2, uplink: 0 }, { leg: 3, uplink: 0 }, { leg: 2, uplink: 300 },
  { leg: 2, uplink: 0, abort: true }, { leg: 3, uplink: 0, abort: true },
])("finishes the locked relay keyboard after the room advances (%o)", async ({ leg, uplink, abort }) => {
  const notice = observeNotice();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const first = Date.now() - (leg === 2 ? 59_000 : 122_000);
  const me = { ...waiting, leg };
  const id = "leg-" + leg;
  await visit(frame(first, leg - 1, 1, me, { ...sample, leg: leg - 1, second: 59 }));
  await act(async () => {
    socket.pack("relay", 1);
    for (let i = 0; i < 3; i++) socket.deliver({ type: "pong", sent: performance.now() - uplink, now: Date.now() });
  });
  await advance(1000);
  await act(async () => {
    socket.deliver({ type: "pack", id, version: 2, words: [{ id: "one", display: "非公開の問題", reading: "ab" }] });
    socket.deliver({ type: "order", id, version: 2, order: [0] });
    socket.state(frame(first, leg, 2, me));
  });
  const keyboard = () => page.querySelector('[aria-label="打鍵リレーの打鍵画面"] input[aria-label="ローマ字入力"]');
  const input = keyboard();
  expect(input).not.toBeNull();
  expect(page.textContent).not.toContain("非公開の問題");
  await advance(2850);
  expect(page.textContent).not.toContain("非公開の問題");
  expect(page.querySelector(".room-word, .prompt-reading, .tracking-wider, .next-prompt")).toBeNull();
  await advance(150);
  // A fast monotonic clock can already be 0.15 ms ahead after three
  // seconds. Dispatch a physical key at that fraction, before the timer.
  const elapsed = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => elapsed() + 0.15);
  const early = new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true, cancelable: true });
  Object.defineProperty(early, "timeStamp", { value: performance.now() });
  act(() => { document.body.dispatchEvent(early); });
  expect(page.textContent).not.toContain("非公開の問題");
  await advance(1);
  expect(keyboard()).toBe(input);
  expect(page.textContent).toContain("非公開の問題");
  await act(async () => {
    for (let i = 0; i < 12; i++) {
      socket.ping();
      await vi.advanceTimersByTimeAsync(i === 11 ? 4998 : 5000);
    }
  });
  const key = new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true, cancelable: true });
  Object.defineProperty(key, "timeStamp", { value: performance.now() });
  act(() => { document.body.dispatchEvent(key); });
  const { endsAt } = relayTiming(first, leg);
  expect(Date.now()).toBe(endsAt - 1);
  // The room clock reaches the boundary 1 ms before this tab's locked
  // typing clock. Flush the socket update separately from the final tick.
  const phase = leg === 2 ? "collecting" : "finalizing";
  const view = frame(first, 3, 3, me, { ...sample, phase, leg, second: 59 });
  if (leg === 2) view.relay!.watch!.notice = {
    id: "anchor", output: "common", kind: "handoff", version: 3, leg: 3, at: endsAt, expiresAt: endsAt + 3000,
  };
  if (view.round?.kind === "game") view.round.canPlay = false;
  await act(async () => socket.deliver({ type: "state", view, now: endsAt }));
  const uploads = () => vi.mocked(api.temporary).mock.calls.filter(([path]) => path.endsWith("/scores"));
  expect(uploads()).toHaveLength(0);
  expect(keyboard()).toBe(input);
  expect(board()).toBeNull();
  expect(notice()).toBeUndefined();
  if (abort) {
    // The room has already closed this leg, but the local keyboard is
    // still handling its final millisecond. Never leave the following leg.
    act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown",
      { key: "Escape", code: "Escape", bubbles: true, cancelable: true })); });
    expect(keyboard()).toBeNull();
    expect(board()?.getAttribute("data-phase")).toBe(phase);
    await advance(4000);
    expect(uploads()).toHaveLength(0);
    expect(socket.packets.some(p => p.type === "leave")).toBe(false);
    return;
  }
  vi.mocked(api.temporary).mockResolvedValueOnce({ receipt: "accepted" });
  await advance(51);
  expect(keyboard()).toBeNull();
  expect(board()?.getAttribute("data-phase")).toBe(phase);
  expect(notice()?.id).toBe(leg === 2 ? "anchor" : undefined);
  expect(uploads()[0]?.[1]).toMatchObject({ id, wordLogs: [
    { wordId: "one", completedAtMs: 60_000, correctKeys: 1, missKeys: 0, completed: false },
  ] });
  await advance(4000);
  expect(uploads()).toHaveLength(1);
});

it("keeps every typing second on time even if the ping midpoint is ahead", async () => {
  const { session } = await arm(true, 300);
  expect(session.snapshot().run?.startMs).toBeCloseTo(performance.now() + 3000.3);
  await vi.advanceTimersByTimeAsync(3001);
  session.playing(true);
  const reports = () => socket.packets.filter(p => p.type === "relay-progress");
  for (let second = 1; second <= 3; second++) {
    await vi.advanceTimersByTimeAsync(900);
    expect(reports()).toHaveLength(second - 1);
    await vi.advanceTimersByTimeAsync(second === 1 ? 199 : 100);
    expect(reports().map(s => s.second)).toEqual([1, 2, 3].slice(0, second));
  }
});

it.each([300, 2000])("does not discard the last sample or withdrawal after a %ims uplink improves", async uplink => {
  const { session, first } = await arm(true, uplink);
  await vi.advanceTimersByTimeAsync(3001);
  session.playing(true);
  for (let i = 0; i < 12; i++) {
    socket.deliver({ type: "pong", sent: performance.now() - uplink, now: Date.now() });
    await vi.advanceTimersByTimeAsync(i === 11 ? 4899 : 5000);
  }
  const { endsAt } = relayTiming(first, 2);
  expect(Date.now()).toBe(endsAt - 100);
  expect(session.now()).toBeGreaterThan(endsAt);
  // Only the earlier pings were slow. A leave sent now can still reach
  // the room 90 ms before the handoff.
  session.abort();
  expect(socket.packets.filter(p => p.type === "leave")).toEqual([
    { type: "leave", id: "leg-2", seatVersion: waiting.seatVersion },
  ]);
  expect(socket.packets.filter(p => p.type === "relay-progress").at(-1)?.second).toBe(59);
  expect(session.snapshot().relayBoard).toBeUndefined();
});

it("sends both idle and active cumulative seconds, counts boundary keys once, and finishes after the handoff", async () => {
  const { first, session } = await arm();
  expect(session.snapshot().run?.prompt).toBe(ExchangePrompt);
  expect(session.snapshot().run?.startMs).toBeCloseTo(performance.now() + 3000.3);
  await vi.advanceTimersByTimeAsync(3001);
  session.playing(true);
  session.judge("a", { accepted: true, wordCompleted: true, expectedKey: "a" }, 0);
  await vi.advanceTimersByTimeAsync(1000);
  session.judge("q", { accepted: false, wordCompleted: false, expectedKey: "a" }, 1000);
  await vi.advanceTimersByTimeAsync(1000);
  session.judge("a", { accepted: true, wordCompleted: true, expectedKey: "a" }, 2000);
  for (let i = 0; i < 14; i++) {
    socket.ping();
    await vi.advanceTimersByTimeAsync(4000);
  }
  await vi.advanceTimersByTimeAsync(2000);
  const reports = socket.packets.filter(p => p.type === "relay-progress");
  expect(reports).toHaveLength(59);
  expect(reports.map(p => p.second)).toEqual(Array.from({ length: 59 }, (_, i) => i + 1));
  expect(reports[0]).toEqual({ type: "relay-progress", id: "leg-2", second: 1, correctKeys: 1, missKeys: 0 });
  expect(reports[1]).toMatchObject({ second: 2, correctKeys: 1, missKeys: 1 });
  expect(reports.at(-1)).toMatchObject({ second: 59, correctKeys: 2, missKeys: 1 });
  const next: RelayScoreboard = { ...sample, phase: "collecting", leg: 2, second: 59 };
  socket.state(frame(first, 3, 3, waiting, next));
  expect(session.snapshot().run?.id).toBe("leg-2");
  const apiMock = vi.mocked(api.temporary);
  apiMock.mockRejectedValueOnce(new ApiError("通信失敗", 500)).mockResolvedValueOnce({ receipt: "accepted" });
  const wordLogs = [{ wordId: "one", correctKeys: 1, missKeys: 0, completedAtMs: 10, completed: true }];
  session.finish({ durationMs: 60_000, correctKeys: 1, missKeys: 0, completedWords: 1,
    completedHints: [], maxCombo: 1, missKeyCounts: {}, wordLogs });
  socket.state(frame(first, 3, 4, waiting, next));
  expect(session.snapshot().attempt).toMatchObject({ id: "leg-2", number: 2, outcome: "checking" });
  await vi.advanceTimersByTimeAsync(120);
  const uploads = apiMock.mock.calls.filter(([op]) => op.endsWith("/scores"));
  expect(uploads).toHaveLength(2);
  for (const [, body] of uploads) expect(body).toMatchObject({ id: "leg-2", wordLogs });
  expect(session.snapshot().attempt?.outcome).toBe("accepted");
  expect(session.snapshot().relayBoard?.phase).toBe("collecting");
});

it("does not tear down the anchor's keyboard when the collecting event overtakes its final timer", async () => {
  const first = Date.now() - 122_000;
  const me = { ...waiting, leg: 3 };
  const session = await setup(frame(first, 2, 1, me, { ...sample, leg: 2, second: 59 }));
  await vi.advanceTimersByTimeAsync(1000);
  socket.state(frame(first, 3, 2, me));
  socket.pack("leg-3", 2);
  socket.deliver({ type: "order", id: "leg-3", version: 2, order: [0] });
  await vi.advanceTimersByTimeAsync(3000);
  session.playing(true);
  for (let i = 0; i < 12; i++) {
    socket.ping();
    await vi.advanceTimersByTimeAsync(5000);
  }
  const collecting = frame(first, 3, 3, me, { ...sample, leg: 3, phase: "finalizing" });
  if (collecting.round?.kind === "game") collecting.round.canPlay = false;
  socket.state(collecting);
  expect(session.snapshot().run?.id).toBe("leg-3");
  vi.mocked(api.temporary).mockResolvedValueOnce({ receipt: "empty" });
  session.finish({ durationMs: 60_000, correctKeys: 0, missKeys: 0, completedWords: 0,
    completedHints: [], maxCombo: 0, missKeyCounts: {}, wordLogs: [] });
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().attempt).toMatchObject({ outcome: "empty", id: "leg-3" });
});

it("allows an order arriving 50ms before the start despite a 300ms uplink", async () => {
  const { session } = await arm(false, 300);
  await vi.advanceTimersByTimeAsync(2950);
  expect(socket.packets.some(p => p.type === "leave")).toBe(false);
  socket.deliver({ type: "order", id: "leg-2", version: 2, order: [0] });
  expect(session.snapshot().run?.startMs).toBeCloseTo(performance.now() + 50.3);
});

it.each([0, 300])("reports missing order once at the start, without zero samples (%ims uplink)", async uplink => {
  const { session, first } = await arm(false, uplink);
  await vi.advanceTimersByTimeAsync(2999);
  expect(socket.packets.some(p => p.type === "leave")).toBe(false);
  await vi.advanceTimersByTimeAsync(101); // first periodic tick after the safe start
  const packets = () => socket.packets.filter(p => p.type === "leave" || p.type === "relay-progress");
  expect(packets()).toEqual([{ type: "leave", id: "leg-2", seatVersion: waiting.seatVersion, missed: true }]);
  socket.deliver({ type: "order", id: "leg-2", version: 2, order: [0] });
  socket.state(frame(first, 2, 3, waiting));
  await vi.advanceTimersByTimeAsync(3000);
  expect(session.snapshot().run).toBeUndefined();
  expect(session.snapshot().attempt?.outcome).toBe("missed");
  expect(packets()).toHaveLength(1);
});

const fourField: RelayScoreboard = {
  phase: "live", leg: 1, second: 32, values: { white: 3250, blue: 3180, red: 3170, green: 2980 },
  multi: {
    seconds: { white: 32, blue: 32, red: 32, green: 32 }, excluded: {}, leaders: ["white"],
    ranks: { white: { rank: 1, gap: 0 }, blue: { rank: 2, gap: 70 }, red: { rank: 3, gap: 80 }, green: { rank: 4, gap: 270 } },
  },
  focus: {
    team: "red", output: "screen", target: { kind: "catch", rank: 2, teams: ["blue"], gap: 10 },
    pairs: [
      { opponent: "white", second: 32, base: 3170, other: 3250, gap: 80, leader: "white" },
      { opponent: "blue", second: 32, base: 3170, other: 3180, gap: 10, leader: "blue" },
      { opponent: "green", second: 32, base: 3170, other: 2980, gap: 190, leader: "red" },
    ],
  },
};

function fieldFrame(first: number, version: number, board: RelayScoreboard, me?: RelayView["me"], leg = board.leg) {
  const view = frame(first, leg, version, undefined, board);
  const relay = view.relay!;
  relay.teamCount = 4;
  relay.lineup = { ...lineup, red: ["先頭の赤", "次の赤", "最後の赤"], green: ["先頭の緑", "次の緑", "最後の緑"] };
  relay.me = me;
  if (me) {
    view.owner = false;
    view.nickname = relay.lineup[me.team][me.leg - 1];
  }
  if (view.round?.exchange) view.round.exchange.teamCount = 4;
  return view;
}

const rowsOf = (name: string) => Array.from(page.querySelectorAll(".relay-field tbody ." + name), el => el.textContent);
const teamPicker = () => page.querySelector<HTMLSelectElement>("select[name=relayFocus]");

it("keeps the four rows fixed, shows a player's target and hides all comparisons at the local countdown", async () => {
  const first = Date.now() - 32_100;
  const me = { ...waiting, team: "red" } as const;
  await visit(fieldFrame(first, 1, fourField, me));
  expect(teamPicker()).toBeNull();
  expect(board()?.textContent).toContain("次はあなたの番");
  expect(rowsOf("relay-rank")).toEqual(["1位", "2位", "3位", "4位"]);
  expect(rowsOf("relay-points")).toEqual(["3,250点", "3,180点", "3,170点", "2,980点"]);
  expect(rowsOf("relay-first-gap")).toEqual(["—", "70点", "80点", "270点"]);
  expect(rowsOf("relay-now")).toEqual(["打者先頭の白", "打者先頭の青", "打者先頭の赤", "打者先頭の緑"]);
  expect(rowsOf("relay-next")).toEqual(["次次の白", "次次の青", "次次の赤", "次次の緑"]);
  expect(board()?.querySelector(".relay-target")?.textContent).toContain("あと10点で2位の青に並びます");
  const tied = structuredClone(fourField);
  tied.values.blue = tied.values.white = 3180;
  tied.multi!.ranks = { white: { rank: 1, gap: 0 }, blue: { rank: 1, gap: 0 }, red: { rank: 3, gap: 10 }, green: { rank: 4, gap: 200 } };
  tied.multi!.leaders = ["white", "blue"];
  tied.focus!.target = { kind: "catch", rank: 1, teams: ["white", "blue"], gap: 10 };
  await frameOnPage(fieldFrame(first, 2, tied, me));
  expect(rowsOf("relay-rank")).toEqual(["1位", "1位", "3位", "4位"]);
  expect(board()?.textContent).toContain("あと10点で同率1位に並びます");
  await advance(2900);
  expect(board()?.textContent).toContain("全体順位待ち");
  expect(board()?.textContent).not.toContain("並びます");
  expect(rowsOf("relay-rank")).toEqual(["—", "—", "—", "—"]);
  expect(rowsOf("relay-first-gap")).toEqual(["—", "—", "—", "—"]);
  await act(async () => socket.ping());
  const end = structuredClone(fourField);
  end.second = 59;
  end.multi!.seconds = { white: 59, blue: 59, red: 59, green: 59 };
  end.focus!.pairs.forEach(p => { p.second = 59; });
  await act(async () => {
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(6000);
      socket.ping();
    }
    socket.state(fieldFrame(first, 3, end, me));
  });
  expect(board()?.textContent).toContain("あと10点で2位の青に並びます");
  await advance(1000);
  expect(board()).toBeNull();
  expect(page.textContent).not.toMatch(/先頭の白|3,180点|並びます|個人得点表/);
});

it("keeps newer row totals separate from matching pair samples and marks a withdrawal", async () => {
  const first = Date.now() - 36_300;
  const stale: RelayScoreboard = {
    phase: "stale", leg: 1, second: 30, staleSince: first + 33_000,
    values: { white: 3250, blue: 3200, red: 3170, green: 0 },
    multi: { seconds: { white: 36, blue: 36, red: 35, green: 0 }, excluded: {} },
    focus: { team: "blue", output: "screen", pairs: [
      { opponent: "red", second: 35, base: 3180, other: 3170, gap: 10, leader: "blue" },
      { opponent: "white", second: 36, base: 3200, other: 3250, gap: 50, leader: "white" },
    ] },
  };
  await visit(fieldFrame(first, 1, stale, waiting));
  const pair = (team: string) => board()?.querySelector('[data-opponent="' + team + '"]')?.textContent;
  expect(rowsOf("relay-points")[1]).toBe("3,200点");
  expect(rowsOf("relay-sample")).toEqual(["36秒時点", "36秒時点", "35秒時点", "未着"]);
  expect(pair("red")).toMatch(/35秒時点.*青3,180点、赤3,170点.*青が10点上/);
  expect(pair("green")).toContain("—");
  expect(board()?.textContent).not.toContain("青が30点上");
  await advance(1700);
  expect(pair("red")).toContain("—");
  expect(pair("white")).toContain("白が50点上");
  const remaining = structuredClone(stale);
  remaining.multi!.excluded.red = "withdrawn";
  remaining.multi!.seconds.red = remaining.values.red = 0;
  remaining.focus!.pairs[0] = { opponent: "red", second: 36, base: 3200, other: 0, leader: "blue", gap: 3200 };
  await frameOnPage(fieldFrame(first, 2, remaining, waiting));
  expect(rowsOf("relay-sample")[2]).toContain("棄権・速報分を除外");
  expect(rowsOf("relay-points")[2]).toBe("0点");
  expect(board()?.textContent).not.toContain("3,170点");
});

it("accepts a director's new team only on a newer matching snapshot, cancelling the previous caption", async () => {
  const first = Date.now() - 32_100;
  const before = fieldFrame(first, 10, fourField);
  before.relay!.watch!.notice = {
    id: "lead32", kind: "lead", version: 10, output: "common", at: first + 32_000, expiresAt: first + 35_000,
    leg: 1, second: 32, leaders: ["white"],
  };
  await visit(before);
  expect(teamPicker()?.value).toBe("red");
  expect(board()?.textContent).toContain("首位は白");
  await act(async () => {
    const picker = teamPicker()!;
    picker.value = "blue";
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(socket.packets.filter(p => p.type === "relay-focus")).toEqual([{ type: "relay-focus", id: "relay", team: "blue" }]);
  expect(teamPicker()?.disabled).toBe(true);
  expect(board()?.textContent).not.toMatch(/並びます|首位は白|青が10点上/);
  await frameOnPage({ ...before, version: 11 });
  expect(board()?.querySelector(".relay-comparisons")).toBeNull();
  expect(board()?.querySelector(".relay-caption")?.textContent).toBe("");
  const fresh = structuredClone(fourField);
  fresh.focus = { output: "screen", team: "blue", target: { kind: "catch", rank: 1, teams: ["white"], gap: 70 },
    pairs: [
      { opponent: "red", second: 32, base: 3180, other: 3170, gap: 10, leader: "blue" },
      { opponent: "white", second: 32, base: 3180, other: 3250, gap: 70, leader: "white" },
    ] };
  await frameOnPage(fieldFrame(first, 12, fresh));
  await frameOnPage({ ...before, version: 11 });
  expect(teamPicker()?.disabled).toBe(false);
  expect(teamPicker()?.value).toBe("blue");
  expect(board()?.querySelector(".relay-target")?.textContent).toContain("あと70点で1位の白に並びます");
  expect(board()?.querySelector('.relay-comparisons[data-focus="blue"] [data-opponent="red"]')?.textContent).toContain("青が10点上");
  expect(board()?.querySelector(".relay-caption")?.textContent).toBe("");
  const elsewhere = fieldFrame(first, 13, fresh);
  elsewhere.temporary!.hostingElsewhere = true;
  await frameOnPage(elsewhere);
  expect(teamPicker()?.disabled).toBe(true);
});

it("does not switch teams for a playing director, even on another tab", async () => {
  const first = Date.now() - 32_100;
  const withPlayer = fieldFrame(first, 10, fourField, { ...waiting, seat: "elsewhere", team: "red" });
  const session = await setup({ ...withPlayer, owner: true });
  session.focusRelay("blue");
  expect(socket.packets.filter(p => p.type === "relay-focus")).toEqual([]);
  expect(session.snapshot().relayBoard?.focus?.team).toBe("red");
  const mixed = structuredClone(withPlayer);
  mixed.relay!.watch!.board.focus!.team = "blue";
  socket.state({ ...mixed, owner: true, version: 11 });
  expect(session.snapshot().relayBoard?.focus).toBeUndefined();
});

it("retains the clock and the 59th-second samples while aggregating a previous leg", async () => {
  const first = Date.now() - 59_900;
  const close = structuredClone(fourField);
  close.second = 59;
  close.multi!.seconds = { white: 59, blue: 59, red: 59, green: 59 };
  close.focus!.pairs.forEach(p => { p.second = 59; });
  await visit(fieldFrame(first, 1, close, { ...waiting, team: "red", leg: 3 }));
  expect(board()?.textContent).not.toContain("次はあなたの番");
  await advance(100);
  expect(board()?.textContent).toContain("第1区 集計中");
  expect(board()?.textContent).toContain("次はあなたの番");
  expect(board()?.textContent).toContain("交代まで3秒");
  expect(board()?.textContent).not.toMatch(/並びます|10点上/);
  expect(rowsOf("relay-sample")).toEqual(Array(4).fill("59秒時点"));
  expect(rowsOf("relay-now")[2]).toContain("次の赤");
  await advance(3100);
  expect(board()?.textContent).toContain("残り60秒");
  expect(board()?.textContent).toContain("第1区 集計中");
});

it("shows joint champions, distinguishes a valid zero from no record, and colours individual history", async () => {
  const first = Date.now() - 192_000;
  const final: RelayScoreboard = {
    phase: "final", leg: 3, second: 0, values: { white: 100, blue: 100, red: 0, green: 0 }, noRecord: ["green"],
    multi: {
      seconds: { white: 0, blue: 0, red: 0, green: 0 }, excluded: {}, leaders: ["white", "blue"],
      ranks: { white: { rank: 1, gap: 0 }, blue: { rank: 1, gap: 0 }, red: { rank: 3, gap: 100 } },
    },
    focus: { team: "red", output: "screen", pairs: [
      { opponent: "blue", second: 0, base: 0, other: 100, gap: 100, leader: "blue" },
      { opponent: "white", second: 0, base: 0, other: 100, gap: 100, leader: "white" },
    ] },
  };
  const ended = fieldFrame(first, 11, final);
  ended.relay!.watch!.results = [1, 2, 3].map(leg => ({ leg, revealedAt: first + leg * 63_000, recalculated: [],
    status: { white: "accepted", red: "accepted", blue: "accepted", green: "missing" } }));
  await visit(ended);
  expect(board()?.textContent).toContain("同時優勝");
  expect([...page.querySelectorAll(".relay-champions [data-winner]")].map(el => el.textContent)).toEqual(["白100点", "青100点"]);
  expect(rowsOf("relay-rank")).toEqual(["1位", "1位", "3位", "—"]);
  expect(rowsOf("relay-points")).toEqual(["100点", "100点", "0点", "記録なし"]);
  expect(rowsOf("relay-first-gap")).toEqual(["—", "—", "100点", "—"]);
  expect(board()?.querySelector(".relay-target")).toBeNull();
  expect(board()?.querySelector(".relay-legs")?.textContent).toContain("未提出のため加点なし");
  vi.mocked(api.temporary).mockResolvedValueOnce({ results: [{
    ...title, number: 3, participant: false, id: "relay", revealedAt: first + 189_000, total: 1,
    rows: [{ name: "最後の赤", score: 0, rank: 1, correctKeys: 1, accuracy: 1, me: false }],
  }] });
  await act(async () => button("区間別の個人得点表").click());
  await act(async () => button("第3区").click());
  expect(page.querySelector(".live-ranking [data-exchange-team=red]")?.textContent).toBe("赤");
  await act(async () => socket.deliver({ type: "deleted" }));
  expect(page.textContent).not.toMatch(/同時優勝|未提出|最後の赤|個人得点表/);
});

it("checks the active roster and slot list before sending a relay application", async () => {
  const view: LiveView = { version: 1, owner: false, temporary: { hasHistory: false, expiresAt: Date.now() + 300_000 },
    round: { ...title, kind: "lobby", id: "relay", number: 1, count: 0, readyCount: 0, ready: false, canStart: false,
      seat: null, expiresAt: Date.now() + 100_000, exchange: {
        mode: "relay", teamCount: 3, teamSize: 2, signupMinutes: 15, hostConfirmed: false, revision: 1,
        counts: { white: 0, blue: 0, red: 0 }, occupied: { white: [], blue: [] },
      } },
  };
  const session = await setup(view);
  session.requestSeat("relay", "選手", undefined, "gold", 1);
  expect(session.snapshot().issue).toContain("チーム");
  session.requestSeat("relay", "選手", undefined, "red", 1);
  expect(session.snapshot().issue).toContain("区間");
  expect(socket.packets.some(p => p.type === "join")).toBe(false);
});

it("uses the room's selection on reconnect even if a switch was lost in transit", async () => {
  const first = Date.now() - 32_100;
  const field = fieldFrame(first, 1, fourField);
  new TemporaryAccess(slug, "original");
  const session = await setup(field);
  session.focusRelay("green");
  session.focusRelay("blue");
  expect(session.snapshot().relayBoard?.focus).toBeUndefined();
  expect(socket.packets.filter(p => p.type === "relay-focus")).toEqual([{ id: "relay", type: "relay-focus", team: "green" }]);
  const old = socket;
  vi.mocked(api.temporary).mockResolvedValueOnce({ ticket: "again" });
  session.reconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().relayBoard).toBeUndefined();
  expect(session.snapshot().relayNotice).toBeUndefined();
  socket.state({ ...field, version: 2 });
  expect(session.snapshot().relaySwitch).toBeUndefined();
  expect(session.snapshot().relayBoard?.focus?.team).toBe("red");
  const delayed = structuredClone(field);
  delayed.relay!.watch!.board.focus!.team = "green";
  old.state({ ...delayed, version: 3 });
  expect(session.snapshot().relayBoard?.focus?.team).toBe("red");
});

it.each([true, false])("does not award unrecorded teams when one valid zero exists = %s", async valid => {
  const first = Date.now() - 192_000;
  const closed: RelayScoreboard = {
    phase: "final", leg: 3, second: 0, values: { white: 0, blue: 0, red: 0, green: 0 },
    noRecord: valid ? ["white", "blue", "green"] : ["white", "blue", "red", "green"],
    multi: {
      seconds: { white: 0, blue: 0, red: 0, green: 0 }, excluded: {}, leaders: valid ? ["red"] : [],
      ranks: valid ? { red: { rank: 1, gap: 0 } } : {},
    },
    focus: { team: "red", output: "screen", pairs: [] },
  };
  const finished = fieldFrame(first, 1, closed, { ...waiting, team: "red" });
  finished.relay!.watch!.results = [1, 2, 3].map(leg => ({ leg, revealedAt: first + leg * 63_000, recalculated: [],
    status: { white: "empty", red: valid && leg === 2 ? "accepted" : "withdrawn", blue: "missing", green: "absent" } }));
  await visit(finished);
  expect(board()?.querySelector(".relay-champions")?.textContent).toContain(valid ? "優勝赤0点" : "不成立");
  expect(rowsOf("relay-rank")).toEqual(["—", "—", valid ? "1位" : "—", "—"]);
  expect(rowsOf("relay-first-gap")).toEqual(Array(4).fill("—"));
  expect(board()?.querySelector(".relay-comparisons")).toBeNull();
  expect(board()?.textContent).not.toContain("2位");
});

it.each(["here", "elsewhere", "unready", "observer", "later"] as const)(
  "shows the upcoming leg on the prepared page only (%s)", async position => {
    const first = Date.now() - 52_999;
    const me = position === "observer" ? undefined : { ...waiting, ready: position !== "unready",
      seat: position === "elsewhere" ? "elsewhere" as const : "here" as const, leg: position === "later" ? 3 : 2 };
    const view = frame(first, 1, 1, me, { ...sample, second: 52 });
    await visit(view);
    const notice = () => document.querySelector("[data-relay-notice]");
    await act(async () => {
      socket.pack("relay", 1);
      for (let i = 0; i < 3; ++i) socket.ping();
    });
    expect(notice()).toBeNull();
    await advance(1);
    if (position !== "here") {
      expect(notice()).toBeNull();
      return;
    }
    expect(notice()?.textContent).toContain("次の青");
    expect(notice()?.textContent).toContain("次はあなたの番です");
    expect(notice()?.querySelector("b")?.textContent).toBe("10");
    expect(board()).toBeTruthy();
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(notice()?.getAttribute("data-relay-notice")).toBe("bar");
    expect(notice()?.querySelector("button")).toBeNull();
    await frameOnPage({ ...view, version: 2 });
    expect(notice()?.getAttribute("data-relay-notice")).toBe("bar");
    await advance(7000);
    expect(notice()).toBeNull();
    expect(board()).toBeNull();
    await act(async () => {
      socket.state(frame(first, 2, 3, waiting));
      socket.pack("leg-2", 3);
      socket.deliver({ type: "order", id: "leg-2", version: 3, order: [0] });
    });
    await advance(45);
    expect(notice()).toBeNull();
    expect(page.querySelectorAll(".start-countdown")).toHaveLength(1);
    expect(page.querySelector(".start-countdown")?.textContent).toContain("3");
  });

it.each([false, true])("checks the duplicate's slot before transfer even if the mount query was missed (inherited %s)", async inherited => {
  const sent: unknown[] = [];
  vi.stubGlobal("BroadcastChannel", class {
    postMessage(message: unknown) { sent.push(message); }
    close() {}
  });
  const first = Date.now() - 54_000;
  const key = JSON.stringify(["relay", first + 63000, "blue", 2]);
  if (inherited) sessionStorage.setItem("relay-notice:" + key, "1");
  await visit(frame(first, 1, 1, { ...waiting, seat: "elsewhere" }, { ...sample, second: 54 }));
  expect(button("このタブに移す")).toBeTruthy();
  expect(document.querySelector("[data-relay-notice]")).toBeNull();
  expect(sent).toEqual([null, inherited ? { key, dismissed: true } : { key }]);
});

it.each([0, 100])("shows the final preview frame after a transfer %i ms after the slot query", async elapsed => {
  vi.stubGlobal("BroadcastChannel", class { postMessage() {} close() {} });
  const first = Date.now() - 59961 + elapsed;
  const board = { ...sample, second: 59 };
  await visit(frame(first, 1, 1, { ...waiting, seat: "elsewhere" }, board));
  await act(async () => { for (let i = 0; i < 3; i++) socket.ping(); });
  await advance(elapsed);
  act(() => button("このタブに移す").click());
  expect(socket.packets.at(-1)?.type).toBe("transfer");
  await advance(8);
  const moved = { ...waiting, seatVersion: 5 };
  await act(async () => {
    socket.state(frame(first, 1, 2, { ...moved, ready: false }, board));
    socket.pack("relay", 2);
  });
  expect(socket.packets.at(-1)?.type).toBe("ready");
  await advance(5);
  await frameOnPage(frame(first, 1, 3, moved, board));
  expect(document.querySelector("[data-relay-notice]")?.getAttribute("data-relay-notice")).toBe(elapsed ? "full" : "bar");
  await advance(26);
  expect(document.querySelector("[data-relay-notice]")).toBeNull();
});

it.each(["unconfirmed", "absent", "no preview"])("does not move a personal digit when %s", async mode => {
  const first = Date.now() - 59_000;
  await visit(frame(first, 1, 1, waiting, { ...sample, second: 59 }));
  await act(async () => {
    if (mode !== "no preview") socket.pack("relay", 1);
    for (let i = 0; i < 3; ++i) socket.ping();
  });
  expect(!!document.querySelector("[data-relay-notice]")).toBe(mode !== "no preview");
  await advance(1200);
  const next = frame(first, 2, 2, mode === "absent" ? { ...waiting, absent: true } : waiting);
  if (mode === "unconfirmed" && next.round?.kind === "game") next.round.canPlay = false;
  await frameOnPage(next);
  expect(page.querySelector("[data-relay-signal], input")).toBeNull();
  expect(document.querySelector("[data-relay-notice]")).toBeNull();
  expect(page.textContent).not.toContain("非公開の問題");
});

function openingLobby(view: LiveView, first: number): LiveView {
  return { ...view, version: 1, relay: undefined, round: {
    ...title, id: "relay", number: 1, kind: "lobby", expiresAt: first + 10_000, readyCount: 6,
    seat: "here", seatVersion: waiting.seatVersion, ready: true, canStart: false,
    exchange: { mode: "relay", teamSize: 3, signupMinutes: 10, counts: { blue: 3, white: 3 }, revision: 1, hostConfirmed: true },
  } };
}

it("has no opening projection without a link or a synchronized clock", () => {
  const detached = Object.create(LiveSession.prototype) as LiveSession;
  expect(detached.openingStartMs(Date.now())).toBeUndefined();
  expect(new LiveSession(slug, true).openingStartMs(Date.now())).toBeUndefined();
});

it.each([false, true])("keeps the same opening reservation with preview reads: %s", async read => {
  const first = Date.now() + 10000;
  const view = frame(first, 1, 2, { ...waiting, leg: 1 });
  const session = await setup(openingLobby(view, first));
  socket.state(view);
  const packets = socket.packets.length;
  const expected = performance.now() + 10001;
  if (read) {
    expect(session.openingStartMs(first)).toBe(expected);
    expect(session.openingStartMs(first)).toBe(expected);
  }
  expect(socket.packets).toHaveLength(packets);
  expect(session.snapshot().run).toBeUndefined();
  socket.deliver({ type: "order", id: "relay", version: 2, order: [0] });
  expect(session.snapshot().run?.startMs).toBe(expected);
});

it("hides the opening countdown while the clock is unsynchronized", async () => {
  await visit(frame(Date.now() + 2500, 1, 2, { ...waiting, leg: 1 }));
  expect(page.querySelector(".start-countdown")).toBeNull();
});

async function preparedOpening() {
  const first = Date.now() + 10000;
  const me = { ...waiting, leg: 1, team: "white" as const };
  const view = { ...frame(first, 1, 2, me), owner: true };
  await visit(openingLobby(view, first));
  expect(document.querySelector("[data-relay-notice]")).toBeNull();
  await act(async () => {
    socket.pack("relay", 1);
    for (let i = 0; i < 3; ++i) socket.ping();
  });
  return view;
}

async function openingPreview() {
  const view = await preparedOpening();
  await frameOnPage(view);
  const preview = document.querySelector("[data-relay-notice=full]");
  expect(preview?.textContent).toContain("先頭の白");
  expect(preview?.textContent).toContain("あなたがトップバッターです");
  expect(preview?.querySelector("b")?.textContent).toBe("10");
  return view;
}

it.each([0, 100])("unlocks at the same instant after %i ms of preview reads", async delay => {
  const projection = vi.spyOn(LiveSession.prototype, "openingStartMs");
  await openingPreview();
  await advance(delay);
  expect(projection).toHaveBeenCalled();
  await act(async () => socket.deliver({ type: "order", id: "relay", version: 2, order: [0] }));
  await advance(10000 - delay);
  expect(page.textContent).not.toContain("非公開の問題");
  await advance(1);
  expect(page.textContent).toContain("非公開の問題");
});

it("does not substitute room time when the opening projection is unavailable", async () => {
  vi.spyOn(LiveSession.prototype, "openingStartMs").mockReturnValue(undefined);
  await openingPreview();
  await advance(8200);
  expect(document.querySelector("[data-relay-notice]")).toBeNull();
  expect(page.querySelector(".start-countdown")).toBeNull();
});

it("keeps the prepared host’s opening preview collapsed across a delayed order", async () => {
  await openingPreview();
  act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  await advance(1880);
  expect(document.querySelector("[data-relay-notice=bar]")).toBeTruthy();
  await act(async () => {
    socket.deliver({ type: "order", id: "relay", version: 2, order: [0] });
  });
  expect(document.querySelectorAll("[data-relay-notice]")).toHaveLength(1);
  expect(document.querySelector("[data-relay-notice=bar]")).toBeTruthy();
  expect(page.querySelector("[aria-label=打鍵リレーの打鍵画面]")).toBeTruthy();
  expect(page.textContent).toContain("2人で始めます");
  expect(page.textContent).not.toContain("非公開の問題");
});

it.each([[194, false], [194, true], [999, false], [1002, false], [1276, false]] as const)(
  "counts from the anchor's confirmation after %i ms (bar: %s)", async (delay, bar) => {
    const first = Date.now() - 122_000;
    const me = { ...waiting, leg: 3 };
    await visit(frame(first, 2, 1, me, { ...sample, leg: 2, second: 59 }));
    await act(async () => {
      socket.pack("relay", 1);
      for (let i = 0; i < 3; ++i) socket.ping();
    });
    expect(document.querySelector("[data-relay-notice=full]")).toBeTruthy();
    if (bar) act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    const animate = vi.fn(function (this: HTMLElement) { return { cancel: vi.fn() }; });
    const previous = HTMLElement.prototype.animate;
    HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 30, 96, 96));
    try {
      await advance(1000);
      await advance(delay);
      await frameOnPage(frame(first, 3, 2, me));
      expect(document.querySelector("[data-relay-notice]")).toBeNull();
      const digit = page.querySelector(".start-countdown");
      if (delay <= 1000) {
        expect(digit?.textContent).toContain("3");
        expect(animate.mock.contexts[0]).toBe(digit);
        expect(animate.mock.contexts[1]?.textContent).toBe("半角英数に切り替えてください");
        expect(animate).toHaveBeenCalledWith([{ opacity: 0 }, { opacity: 1 }],
          expect.objectContaining({ delay: 520, fill: "backwards" }));
      } else {
        expect(digit?.textContent).toContain("2");
        expect(animate).not.toHaveBeenCalled();
      }
      expect(page.querySelector("input")).toBeNull();
      await advance(100);
      const pack = () => socket.pack("leg-3", 2);
      const order = () => socket.deliver({ type: "order", id: "leg-3", version: 2, order: [0] });
      await act(async () => bar ? order() : pack());
      expect(page.querySelector(".start-countdown")).toBe(digit);
      await advance(bar ? 100 : Math.max(100, 1150 - delay));
      await act(async () => bar ? pack() : order());
      expect(page.querySelector("input")).toBeTruthy();
      expect(page.querySelectorAll(".start-countdown")).toHaveLength(1);
      expect(page.querySelector(".start-countdown")).toBe(digit);
      expect(page.textContent).not.toContain("非公開の問題");
      await advance(bar ? 800 : 200);
      expect(page.querySelector(".start-countdown")?.textContent).toContain("2");
      for (const animation of animate.mock.results) expect(animation.value.cancel).not.toHaveBeenCalled();
      expect(animate.mock.contexts.filter(node => node === digit)).toHaveLength(delay <= 1000 ? 1 : 0);
    } finally {
      if (previous) HTMLElement.prototype.animate = previous;
      else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    }
  });

it("counts on late confirmation of a prepared anchor without a preview", async () => {
  const first = Date.now() - 122_000;
  const me = { ...waiting, leg: 3 };
  await visit(frame(first, 2, 1, { ...me, ready: false }, { ...sample, leg: 2, second: 59 }));
  await act(async () => {
    socket.pack("relay", 1);
    for (let i = 0; i < 3; ++i) socket.ping();
  });
  await advance(1300);
  expect(document.querySelector("[data-relay-notice]")).toBeNull();
  await frameOnPage(frame(first, 3, 2, me));
  expect(page.querySelector("[data-relay-signal] .start-countdown")?.textContent).toContain("3");
});

it.each([[7300, "3"], [8300, "2"]])("counts immediately on late confirmation at %i ms without a preview", async (delay, expected) => {
  const view = await preparedOpening();
  await advance(delay);
  await frameOnPage(view);
  const digit = page.querySelector(".start-countdown");
  expect(digit?.textContent).toContain(expected);
  expect(document.querySelector("[data-relay-notice], input")).toBeNull();
  await advance(8300 - delay);
  await act(async () => socket.deliver({ type: "order", id: "relay", version: 2, order: [0] }));
  expect(page.querySelectorAll(".start-countdown")).toHaveLength(1);
  expect(page.querySelector(".start-countdown")).toBe(digit);
  expect(digit?.textContent).toContain("2");
  expect(page.textContent).not.toContain("非公開の問題");
});

it.each([1880, 7290, 8300].flatMap(delay => ["full", "bar", "reduced"].map(mode => ({ delay, mode })))
  .concat({ delay: 1880, mode: "disconnect" }))(
  "keeps the opening digit through order delivery at $delay ms ($mode)", async ({ delay, mode }) => {
    vi.stubGlobal("matchMedia", () => ({ matches: mode === "reduced" }));
    const view = await openingPreview();
    if (mode === "bar") act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    const animate = vi.fn(function (this: HTMLElement) { return { cancel: vi.fn() }; });
    const previous = HTMLElement.prototype.animate;
    HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 30, 96, 96));
    const order = () => act(async () => {
      socket.deliver({ type: "order", id: "relay", version: 2, order: [0] });
    });
    try {
      if (delay < 7000) {
        await advance(delay);
        await order();
      }
      await advance(7060 - (delay < 7000 ? delay : 0));
      expect(document.querySelector("[data-relay-notice]")).toBeNull();
      const digit = page.querySelector(".start-countdown");
      expect(digit?.textContent).toContain("3");
      if (delay > 7000) {
        await advance(delay - 7060);
        expect(page.querySelector("input")).toBeNull();
        expect(page.textContent).not.toContain("非公開の問題");
        await order();
      }
      expect(page.querySelectorAll(".start-countdown")).toHaveLength(1);
      expect(page.querySelector(".start-countdown")).toBe(digit);
      expect(digit?.textContent).toContain(delay === 8300 ? "2" : "3");
      if (mode === "reduced") expect(animate).not.toHaveBeenCalled();
      else {
        expect(animate.mock.contexts).toEqual([digit, page.querySelector("[data-start-hint]")]);
        for (const animation of animate.mock.results) expect(animation.value.cancel).not.toHaveBeenCalled();
      }
      if (mode === "disconnect") {
        vi.mocked(api.temporary).mockResolvedValueOnce({ ticket: "resume" });
        await advance(60);
        const disconnected = socket;
        act(() => socket.onclose!({ code: 1006 }));
        expect(page.querySelector(".start-countdown")).toBe(digit);
        expect(document.querySelector("[data-relay-notice]")).toBeNull();
        for (const animation of animate.mock.results) expect(animation.value.cancel).not.toHaveBeenCalled();
        await advance(760);
        expect(socket).not.toBe(disconnected);
        await frameOnPage({ ...view, version: 3 });
        expect(page.querySelector(".start-countdown")).toBe(digit);
        for (const animation of animate.mock.results) expect(animation.value.cancel).not.toHaveBeenCalled();
      }
      await advance(9999 - performance.now());
      expect(page.textContent).not.toContain("非公開の問題");
      await advance(3);
      expect(page.textContent).toContain("非公開の問題");
      expect(page.querySelector(".start-countdown")).toBeNull();
    } finally {
      if (previous) HTMLElement.prototype.animate = previous;
      else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    }
  });

it("counts on the conservative clock and never rolls back when the order locks a later start", async () => {
  await openingPreview();
  const latest = vi.spyOn(RoomClock.prototype, "latestLocal").mockReturnValue(10400);
  await advance(7100);
  expect(page.querySelector(".start-countdown")).toBeNull();
  await advance(400);
  const digit = page.querySelector(".start-countdown");
  expect(digit?.textContent).toContain("3");
  latest.mockReturnValue(10800);
  await act(async () => socket.deliver({ type: "order", id: "relay", version: 2, order: [0] }));
  await advance(100);
  expect(page.querySelector(".start-countdown")).toBe(digit);
  expect(digit?.textContent).toContain("3");
  await advance(1300);
  expect(digit?.textContent).toContain("2");
  await advance(1899);
  expect(page.textContent).not.toContain("非公開の問題");
  await advance(1);
  expect(page.textContent).toContain("非公開の問題");
});

it("shows a transferred anchor confirmed after the 400 ms RTT spectator cutoff", async () => {
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await advance(400);
  const first = Date.now() - 122_080;
  const scores = { ...sample, leg: 2, second: 59 };
  const me = { ...waiting, leg: 3 };
  await frameOnPage(frame(first, 2, 1, { ...me, seat: "elsewhere" }, scores));
  await act(async () => {
    for (let i = 0; i < 3; i++) socket.deliver({ type: "pong", sent: performance.now() - 400, now: Date.now() - 200 });
  });
  act(() => button("このタブに移す").click());
  const moved = { ...me, seatVersion: 5 };
  await advance(400);
  await act(async () => {
    socket.state(frame(first, 2, 2, { ...moved, ready: false }, scores));
    socket.pack("relay", 2);
  });
  expect(socket.packets.at(-1)?.type).toBe("ready");
  await advance(415);
  expect(board()).toBeNull();
  expect(document.querySelector("[data-relay-notice]")).toBeNull();
  await frameOnPage(frame(first, 2, 3, moved, scores));
  expect(board()).toBeNull();
  expect(document.querySelector("[data-relay-seconds]")?.textContent).toBe("4");
  await advance(105);
  expect(document.querySelector("[data-relay-notice]")).toBeNull();
});

function fixedFrame(phase: "waiting" | "active" | "done" = "waiting", version = 1) {
  const now = Date.now();
  const config = { ...FIXED_RELAY_DEFAULTS, teamSize: 2, wordsPerLeg: 1 };
  const turn = { startsAt: now - 500, words: [{ id: "preset-ja-daily-w-1", display: "時計台", reading: "とけいだい" }] };
  const fixedRelay: FixedRelayView = {
    id: "fixed", startsAt: now - 12_000, deadline: now + 111_000, config,
    me: { ...waiting, phase, turn: phase === "active" ? turn : undefined },
    watch: phase === "active" ? undefined : { issuedAt: now, expiresAt: now + 3000, sampleVersion: 0,
      rows: (["blue", "white"] as const).map(team => ({ team, leg: 1, current: lineup[team][0],
        next: lineup[team][1], phase: "typing", completed: 0, total: 0, at: now - 1000, passages: [] })) },
  };
  const temporary: NonNullable<LiveView["temporary"]> = { closed: true, expiresAt: now + 3600000, hasHistory: false };
  return { owner: false, version, round: null, nickname: "次の青", fixedRelay, temporary };
}

function finishFixed(session: LiveSession) {
  const play = session.snapshot().fixedPlay!;
  const record = { wordId: play.words[0].id, completedAtMs: 500, correctKeys: 8, missKeys: 0, completed: true };
  play.finish({ durationMs: 500, correctKeys: 8, missKeys: 0, completedWords: 1,
    maxCombo: 8, missKeyCounts: {}, wordLogs: [record], completedHints: [] });
  return play;
}

it("displays only a current spectator frame, expires it from issue and removes it on the runner's own cue", async () => {
  const before = fixedFrame();
  await visit(before);
  expect(page.textContent).not.toContain("チーム速報");
  await advance(600);
  await act(async () => { for (let i = 0; i < 3; i++) socket.ping(); });
  expect(page.textContent).toContain("次はあなたの番");
  expect(page.textContent).toContain("先頭の白");
  expect(page.textContent).toContain("通過差　—");
  await advance(1500);
  expect(page.textContent).toContain("更新待ち");
  await frameOnPage({ ...before, version: 2 });
  await advance(900);
  expect(page.textContent).not.toMatch(/次はあなたの番|先頭の白/);
  await frameOnPage({ ...before, version: 3 });
  expect(page.textContent).not.toContain("チーム速報");
  const waitingFrame = fixedFrame("waiting", 4);
  await frameOnPage(waitingFrame);
  expect(page.textContent).toContain("チーム速報");
  const active = fixedFrame("active", 5);
  active.fixedRelay.watch = waitingFrame.fixedRelay.watch;
  active.fixedRelay.me!.turn!.startsAt = Date.now() + 3000;
  await frameOnPage(active);
  expect(page.textContent).not.toMatch(/チーム速報|先頭の白|次はあなたの番|時計台/);
  await frameOnPage(waitingFrame);
  expect(page.textContent).not.toMatch(/チーム速報|先頭の白/);
  await advance(3001);
  expect(page.textContent).toContain("時計台");
});

it("hides fixed observations through a reconnect until the new clock and role are confirmed", async () => {
  const session = await setup(fixedFrame());
  expect(session.snapshot().fixedWatch).toBeDefined();
  const previous = socket;
  vi.mocked(api.temporary).mockResolvedValueOnce({ ticket: "again" });
  session.reconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().fixedWatch).toBeUndefined();
  socket.state(fixedFrame("waiting", 2));
  socket.ping();
  socket.ping();
  expect(session.snapshot().fixedWatch).toBeUndefined();
  socket.ping();
  expect(session.snapshot().fixedWatch).toBeDefined();
  previous.state(fixedFrame("active", 3));
  expect(session.snapshot().fixedPlay).toBeUndefined();
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(session.snapshot().fixedWatch).toBeUndefined();
  expect(socket.packets.at(-1)).toMatchObject({ type: "away", id: "fixed", seatVersion: 4 });
  socket.state(fixedFrame("waiting", 4));
  expect(session.snapshot().fixedWatch).toBeUndefined();
});

it("never arms another tab or exposes an active fixed runner's spectator data there", async () => {
  const view = fixedFrame("active");
  view.fixedRelay.me!.seat = "elsewhere";
  view.fixedRelay.watch = fixedFrame().fixedRelay.watch;
  const session = await setup(view);
  expect(session.snapshot().fixedPlay).toBeUndefined();
  expect(session.snapshot().view?.fixedRelay?.me?.turn).toBeUndefined();
  expect(session.snapshot().fixedWatch).toBeUndefined();
  session.transfer({ id: "fixed", version: 4 });
  expect(socket.packets.some(m => m.type === "transfer")).toBe(false);
});

it("queries and retransmits a silent fixed submission with its original number until explicit rejection", async () => {
  const session = await setup(fixedFrame("active"));
  const play = finishFixed(session);
  const first = socket.packets.find(m => m.type === "fixed-submit")!;
  expect(first.logs).toEqual([[1, true, 8]]);
  play.retry();
  await vi.advanceTimersByTimeAsync(1000);
  expect(socket.packets.at(-1)).toEqual({ type: "fixed-receipt", id: "fixed", leg: 2, submission: first.submission });
  await vi.advanceTimersByTimeAsync(500);
  expect(socket.packets.filter(m => m.type === "fixed-submit")).toEqual([first, first]);
  const receipt = { id: first.submission, leg: 2, arrivedAt: Date.now(), accepted: false };
  socket.deliver({ type: "fixed-receipt", id: "other", receipt });
  socket.deliver({ type: "fixed-receipt", id: "fixed", receipt: { ...receipt, leg: 1 } });
  expect(play.phase).toBe("checking");
  socket.deliver({ type: "fixed-receipt", id: "fixed", receipt });
  expect(play.phase).toBe("rejected");
  await vi.advanceTimersByTimeAsync(1500);
  expect(socket.packets.filter(m => m.type === "fixed-submit")).toHaveLength(2);
  play.retry();
  const second = socket.packets.filter(m => m.type === "fixed-submit").at(-1)!;
  expect(second).toEqual({ ...first, submission: expect.any(String) });
  expect(second.submission).not.toBe(first.submission);
  socket.deliver({ type: "fixed-receipt", id: "fixed", receipt });
  expect(play.phase).toBe("checking");
  socket.deliver({ type: "fixed-receipt", id: "fixed", receipt: { ...receipt, id: second.submission, accepted: true } });
  expect(play.phase).toBe("accepted");
  play.retry();
  await vi.advanceTimersByTimeAsync(2000);
  expect(socket.packets.filter(m => m.type === "fixed-submit")).toHaveLength(3);
});

it("allows the original runner to withdraw after a confirmed rejection without resubmitting", async () => {
  const view = fixedFrame("active");
  const session = await setup(view);
  const play = finishFixed(session);
  const sent = socket.packets.find(m => m.type === "fixed-submit")!;
  socket.deliver({ type: "fixed-receipt", id: "fixed", receipt: {
    leg: 2, id: sent.submission, arrivedAt: Date.now(), accepted: false,
  } });
  act(() => root.render(createElement(FixedRelayBoard, { match: view.fixedRelay, session })));
  expect(button("同じ記録を再提出する")).toBeDefined();
  act(() => button("棄権する").click());
  expect(play.phase).toBe("withdrawing");
  expect(socket.packets.at(-1)).toEqual({ type: "fixed-withdraw", id: "fixed", leg: 2, reason: "withdrawn" });
  play.retry();
  expect(socket.packets.filter(m => m.type === "fixed-submit")).toHaveLength(1);
});

it("keeps a fixed leg in the original document while disconnected and delivers its frozen logs on return", async () => {
  const active = fixedFrame("active");
  const session = await setup(active);
  const old = socket;
  vi.mocked(api.temporary).mockResolvedValueOnce({ ticket: "again" });
  old.onclose!({ code: 1006 });
  const play = finishFixed(session);
  expect(play.phase).toBe("checking");
  expect(old.packets.some(m => m.type === "fixed-submit")).toBe(false);
  await vi.advanceTimersByTimeAsync(800);
  socket.state(active);
  for (let i = 0; i < 3; i++) socket.ping();
  expect(session.snapshot().fixedPlay).toBe(play);
  const sent = socket.packets.find(m => m.type === "fixed-submit")!;
  expect(sent.logs).toEqual([[1, true, 8]]);
  socket.state(fixedFrame("done", 2));
  expect(socket.packets.at(-1)).toEqual({ type: "fixed-receipt", id: "fixed", leg: 2, submission: sent.submission });
  expect(session.snapshot().fixedPlay).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1800);
  expect(socket.packets.filter(m => m.type === "fixed-submit")).toHaveLength(1);
});

it("limits a fixed leg to inquiries if the common deadline passed with no acknowledgement", async () => {
  const view = fixedFrame("active");
  view.fixedRelay.deadline = Date.now() + 1000;
  window.setTimeout(() => socket.ping(), 1000); // Authoritative D, before the next retry.
  const session = await setup(view);
  const play = finishFixed(session);
  await vi.advanceTimersByTimeAsync(3500);
  const sent = socket.packets.filter(m => m.type === "fixed-submit");
  expect(sent).toHaveLength(1);
  expect(socket.packets.filter(m => m.type === "fixed-receipt")).toHaveLength(2);
  socket.deliver({ type: "fixed-receipt", id: "fixed", receipt: {
    leg: 2, id: sent[0].submission, arrivedAt: view.fixedRelay.deadline - 1, accepted: false,
  } });
  play.retry();
  expect(socket.packets.filter(m => m.type === "fixed-submit")).toHaveLength(1);
});

it.each<[FixedResult, string]>([
  [{ status: "decided", winners: ["blue"], standings: [
    { team: "blue", status: "finished", timeMs: 96001, rank: 1 },
    { team: "white", status: "dnf", leg: 2, reason: "absent" },
  ] }, "青の勝ち"],
  [{ status: "draw", winners: [], standings: [
    { team: "blue", status: "finished", timeMs: 96000, rank: 1 },
    { team: "white", status: "finished", timeMs: 96000, rank: 1 },
  ] }, "引き分け"],
  [{ status: "void", winners: [], standings: [
    { team: "blue", status: "dnf", leg: 1, reason: "withdrawn" },
    { team: "white", status: "dnf", leg: 2, reason: "timeout" },
  ] }, "試合不成立"],
])("shows official fixed results and assigns no ranks to unfinished teams (%s)", async (result, title) => {
  const view = fixedFrame("done");
  view.fixedRelay.result = result;
  view.temporary.hasHistory = true;
  await visit(view);
  expect(page.querySelector('[aria-label="固定題数リレーの結果"]')).toBeNull();
  expect(button("区間別の個人記録")).toBeUndefined();
  await act(async () => { for (let i = 0; i < 3; i++) socket.ping(); });
  const sheet = page.querySelector('[aria-label="固定題数リレーの結果"]')!;
  expect(sheet.textContent).toContain(title);
  expect(page.textContent).not.toContain("チーム速報");
  const rows = [...sheet.querySelectorAll("li")].map(n => n.textContent);
  if (result.status === "decided") {
    expect(rows[0]).toContain("1:36.001");
    expect(rows[1]).toContain("未完走・第2区・欠場");
    expect(rows[1]).not.toContain("位");
  } else if (result.status === "draw") {
    expect(rows.every(r => r?.includes("1位") && r.includes("1:36.000"))).toBe(true);
  } else {
    expect(sheet.textContent).not.toContain("位");
    expect(sheet.textContent).toMatch(/第1区・棄権.*第2区・時間切れ/);
    expect(button("区間別の個人記録")).toBeUndefined();
  }
});

it("retrieves the official fixed result if only the final state was lost while heartbeats continue", async () => {
  const session = await setup(fixedFrame("active"));
  const play = finishFixed(session);
  const sent = socket.packets.find(m => m.type === "fixed-submit")!;
  const arrivedAt = Date.now();
  socket.deliver({ type: "fixed-receipt", id: "fixed", receipt: {
    leg: 2, id: sent.submission, arrivedAt, accepted: true,
  } });
  expect(play.phase).toBe("accepted");
  const final = fixedFrame("done", 2);
  final.fixedRelay.result = { status: "decided", winners: ["blue"], standings: [
    { team: "blue", status: "finished", rank: 1, timeMs: 12000 },
    { team: "white", status: "dnf", leg: 1, reason: "withdrawn" },
  ] };
  vi.mocked(api.temporary).mockResolvedValueOnce({ view: final, now: arrivedAt + 3000 });
  await vi.advanceTimersByTimeAsync(2000);
  socket.ping();
  await vi.advanceTimersByTimeAsync(1100);
  expect(session.snapshot().view?.fixedRelay?.result).toEqual(final.fixedRelay.result);
  expect(session.snapshot().fixedPlay).toBeUndefined();
  expect(socket.packets.filter(m => m.type === "fixed-submit")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect(api.temporary).toHaveBeenCalledTimes(2);
});

it.each([false, true])("restores spectating after absence is decided while away (playing host=%s)", async owner => {
  const initial = { ...fixedFrame(), owner };
  await visit(initial);
  await act(async () => { for (let i = 0; i < 3; i++) socket.ping(); });
  expect(page.textContent).toContain("次はあなたの番");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(socket.packets.at(-1)).toEqual({ type: "away", id: "fixed", seatVersion: 4 });
  await advance(100);
  const done = { ...fixedFrame("done", 2), owner };
  done.fixedRelay.me!.ready = false;
  done.fixedRelay.watch!.rows[0] = { team: "blue", leg: 2, total: 1, completed: 0, phase: "dnf",
    passages: [12_000], outcome: { status: "dnf", leg: 2, reason: "absent" } };
  await frameOnPage(done);
  expect(page.textContent).not.toContain("チーム速報");
  vi.mocked(api.temporary).mockResolvedValueOnce({ view: done, now: Date.now() });
  hidden.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(vi.mocked(api.temporary).mock.calls.at(-1)?.[0]).toMatch(/\/status$/);
  await advance(100);
  expect(page.textContent).toContain("チーム速報");
  expect(page.textContent).toContain("未完走・第2区・欠場");
  expect(page.textContent).not.toContain("離席中");
  expect(button("待機に戻る")).toBeUndefined();
  await advance(3000);
  expect(page.textContent).not.toContain("チーム速報");
});

it.each(["accepted", "rejected", "missing"] as const)("keeps checking the same submission after its leg ends (%s)", async status => {
  const session = await setup(fixedFrame("active"));
  finishFixed(session);
  const sent = socket.packets.find(m => m.type === "fixed-submit")!;
  const done = fixedFrame("done", 2);
  socket.state(done);
  const request = { type: "fixed-receipt", id: "fixed", leg: 2, submission: sent.submission };
  expect(socket.packets.at(-1)).toEqual(request);
  expect(session.snapshot().fixedPlay).toBeUndefined();
  const receipt = { leg: 2, id: sent.submission, accepted: status === "accepted", arrivedAt: Date.now() };
  socket.deliver({ type: "fixed-receipt", id: "other", receipt });
  socket.deliver({ type: "fixed-receipt", id: "fixed", receipt: { ...receipt, leg: 1 } });
  socket.deliver({ type: "fixed-receipt", id: "fixed", receipt: { ...receipt, id: "other" } });
  expect(session.snapshot().fixedCheck?.status).toBe("checking");
  await vi.advanceTimersByTimeAsync(2050);
  expect(socket.packets.filter(p => p.type === "fixed-receipt")).toEqual([request, request]);
  if (status === "missing") socket.deliver({ ...request, type: "fixed-missing" });
  else socket.deliver({ type: "fixed-receipt", id: "fixed", receipt });
  expect(session.snapshot().fixedCheck?.status).toBe(status);
  act(() => root.render(createElement(FixedRelayBoard, { match: done.fixedRelay, session })));
  expect(page.textContent).toContain({ accepted: "受理されました", rejected: "不採用", missing: "未提出" }[status]);
  expect(button("同じ記録を再提出する")).toBeUndefined();
  await vi.advanceTimersByTimeAsync(2200);
  expect(socket.packets.filter(p => p.type === "fixed-submit")).toEqual([sent]);
  expect(socket.packets.filter(p => p.type === "fixed-receipt")).toHaveLength(2);
  socket.deliver({ type: "deleted" });
  expect(session.snapshot().fixedCheck).toBeUndefined();
});

it.each([1, 2])("tightens the countdown on a recovered downlink without allowing an early key (leg %i)", async leg => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const base = Date.now();
  const view = fixedFrame("active");
  const relay = view.fixedRelay;
  const lead = (leg === 1 ? 4000 : 3000) - 410;
  relay.me!.leg = leg;
  relay.me!.turn!.startsAt = base + lead;
  if (leg === 1) relay.startsAt = base + lead;
  relay.deadline = relay.startsAt + 123000;
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await act(async () => {
    socket.deliver({ type: "state", view, now: base - 410 });
    for (let i = 0; i < 3; i++) socket.deliver({ type: "pong", sent: performance.now() - 420, now: base - 410 });
  });
  const start = () => socket.packets.filter(p => p.type === "fixed-start");
  await advance(1000);
  await act(async () => socket.deliver({ type: "state", view: { ...view, version: 2 }, now: Date.now() - 10 }));
  const type = (text: string) => {
    for (const key of text) {
      const event = new KeyboardEvent("keydown", { key, code: "Key" + key.toUpperCase(), bubbles: true, cancelable: true });
      Object.defineProperty(event, "timeStamp", { value: performance.now() });
      act(() => { document.body.dispatchEvent(event); });
    }
  };
  await advance(lead - 1001);
  type("tokeidai");
  expect(socket.packets.some(p => p.type === "fixed-submit")).toBe(false);
  expect(page.textContent).not.toContain("時計台");
  expect(start()).toHaveLength(0);
  await advance(101);
  expect(Date.now() - relay.me!.turn!.startsAt).toBe(100);
  expect(page.textContent).toContain("時計台");
  expect(start()).toHaveLength(1);
  type("t");
  await act(async () => socket.ping());
  await advance(500);
  type("okeidai");
  expect(socket.packets.filter(p => p.type === "fixed-submit")).toHaveLength(1);
  expect(start()).toHaveLength(1);
});

it.each([true, false])("keeps progress on equal-time status and socket frames (status first=%s)", async statusFirst => {
  const initial = fixedFrame("done", 1);
  initial.fixedRelay.config.wordsPerLeg = 2;
  initial.fixedRelay.watch!.rows[0] = { team: "blue", leg: 2, total: 2, completed: 0, phase: "dnf",
    passages: [12_000], outcome: { status: "dnf", leg: 2, reason: "absent" } };
  const session = await setup(initial);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(20);
  const older = structuredClone(initial);
  older.fixedRelay.watch!.issuedAt = Date.now();
  const fresh = structuredClone(older);
  fresh.fixedRelay.watch!.sampleVersion++;
  Object.assign(fresh.fixedRelay.watch!.rows[1], { total: 1, completed: 1, at: Date.now() });
  const status = { view: statusFirst ? fresh : older, now: Date.now() };
  vi.mocked(api.temporary).mockResolvedValueOnce(status).mockResolvedValueOnce({ view: fresh, now: Date.now() });
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  if (!statusFirst) {
    socket.state(fresh);
    expect(session.snapshot().fixedWatch).toBeUndefined();
  }
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().fixedWatch?.rows[1].total).toBe(1);
  socket.state(fresh);
  socket.state(older);
  expect(session.snapshot().fixedWatch?.rows[1].total).toBe(1);
});

it.each([100, 0, -1])("uses the inclusive fixed signup deadline despite a fast midpoint (%i ms left)", async left => {
  const startBy = Date.now() + 1000;
  const view: LiveView = {
    owner: true, version: 1,
    temporary: { expiresAt: Date.now() + 3600000, closesAt: startBy, closed: false, hasHistory: false },
    round: { ...title, count: 4, id: "fixed", number: 1, kind: "lobby", expiresAt: startBy, readyCount: 4,
      seat: null, ready: false, canStart: true,
      exchange: { mode: "relay", teamSize: 2, signupMinutes: 10, wordsPerLeg: 2,
        counts: { blue: 2, white: 2 }, revision: 1, hostConfirmed: true } },
  };
  const session = new LiveSession(slug, true);
  unmount = session.mount();
  await vi.advanceTimersByTimeAsync(0);
  socket.deliver({ type: "state", view, now: Date.now() - 10 });
  for (let i = 0; i < 3; i++) socket.deliver({ type: "pong", sent: performance.now() - 420, now: Date.now() - 10 });
  await vi.advanceTimersByTimeAsync(1000 - left);
  expect(session.now() - Date.now()).toBe(200);
  expect(session.snapshot().hidden).toBeFalsy();
  socket.state(view);
  expect(session.snapshot().hidden).toBe(left < 0);
  vi.mocked(api.temporary).mockResolvedValueOnce({ view: { ...fixedFrame("active", 2), owner: true }, now: Date.now() });
  await session.manage({ op: "start", id: "fixed", revision: 1 });
  expect(vi.mocked(api.temporary).mock.calls.some(call => call[0].endsWith("/start"))).toBe(left >= 0);
});

it.each(["active", "passed", "deadline"])("rechecks the leg before resending a lost fixed submission (%s)", async outcome => {
  const active = fixedFrame("active");
  active.fixedRelay.deadline = Date.now() + (outcome === "deadline" ? 800 : 1200);
  const session = await setup(active);
  const old = socket;
  // The first write reached the old socket, then disconnected without reaching the room.
  const play = finishFixed(session);
  const original = old.packets.find(m => m.type === "fixed-submit")!;
  expect(original).toBeDefined();
  vi.mocked(api.temporary).mockResolvedValueOnce({ ticket: "again" });
  old.onclose!({ code: 1006 });
  await vi.advanceTimersByTimeAsync(800);
  expect(socket).not.toBe(old);
  const sent = () => socket.packets.filter(m => m.type === "fixed-submit");
  expect(sent()).toEqual([]);
  socket.state(outcome === "passed" ? fixedFrame("done", 2) : active);
  if (outcome === "active") {
    expect(session.snapshot().fixedPlay).toBe(play);
    expect(active.fixedRelay.deadline - Date.now()).toBe(400);
    expect(sent()).toEqual([original]);
  }
  for (let i = 0; i < 3; i++) socket.ping();
  await vi.advanceTimersByTimeAsync(399);
  expect(sent()).toEqual(outcome === "active" ? [original] : []);
  if (outcome !== "active") {
    expect(socket.packets).toContainEqual({ type: "fixed-receipt", id: "fixed", leg: 2, submission: original.submission });
  }
});

it.each([[10, 410], [410, 10], [210, 210]])("expires fixed results and an open history by closing time (%i/%i ms)", async (up, down) => {
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await advance(up + down);
  const view = fixedFrame("done");
  view.fixedRelay.watch = undefined;
  view.fixedRelay.result = { status: "decided", winners: ["blue"], standings: [
    { team: "blue", status: "finished", timeMs: 96001, rank: 1 },
    { team: "white", status: "dnf", leg: 2, reason: "absent" },
  ] };
  view.fixedRelay.startsAt = Date.now() - 250000;
  view.fixedRelay.deadline = view.fixedRelay.startsAt + 123000;
  const closesAt = Date.now() + 1047;
  Object.assign(view.temporary, { closesAt, expiresAt: closesAt, hasHistory: true });
  await act(async () => {
    socket.deliver({ type: "state", view, now: Date.now() - down });
    for (let i = 0; i < 3; i++) socket.deliver({ type: "pong", sent: performance.now() - up - down, now: Date.now() - down });
  });
  vi.mocked(api.temporary).mockResolvedValueOnce({ results: [], fixedRelay: { id: "fixed", rows: [
    { name: "個人表の選手", team: "blue", leg: 2, status: "accepted", elapsedMs: 32000, cumulativeMs: 96001, correctionMs: 5 },
  ] } });
  await act(async () => button("区間別の個人記録").click());
  await advance(547);
  expect(page.textContent).toContain("青の勝ち");
  expect(page.textContent).toContain("個人表の選手");
  const removed = () => expect(page.textContent).not.toMatch(/青の勝ち|個人表の選手|区間別の個人記録/);
  await advance(500);
  expect(Date.now()).toBe(closesAt);
  removed();
  await advance(100);
  removed();
  await act(async () => socket.deliver({ type: "state", view: { ...view, version: 2 }, now: closesAt - 1 }));
  removed();
  await act(async () => socket.deliver({ type: "deleted" }));
  removed();
});

it("unlocks a missed cue from the first authenticated state after a reconnect without three more pongs", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  await visit(fixedFrame());
  await act(async () => { for (let i = 0; i < 3; i++) socket.ping(); });
  const old = socket;
  vi.mocked(api.temporary).mockResolvedValueOnce({ ticket: "again" });
  await act(async () => old.onclose!({ code: 1006 }));
  await advance(800);
  expect(socket).not.toBe(old);
  const view = fixedFrame("active", 2);
  view.fixedRelay.me!.turn!.startsAt = Date.now() + 200;
  await act(async () => socket.deliver({ type: "state", view, now: Date.now() - 10 }));
  const started = () => socket.packets.filter(m => m.type === "fixed-start");
  await advance(199);
  expect(page.textContent).not.toContain("時計台");
  expect(started()).toHaveLength(0);
  await advance(21);
  expect(started()).toHaveLength(1);
  expect(page.textContent).toContain("時計台");
  expect(page.textContent).not.toContain("チーム速報");
  await advance(200);
  await act(async () => socket.deliver({ type: "pong", sent: performance.now() - 420, now: Date.now() - 10 }));
  expect(started()).toHaveLength(1);
});
