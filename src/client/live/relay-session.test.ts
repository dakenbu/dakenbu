// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiveClientMessage, LiveGame, LiveServerMessage, LiveView } from "../../shared/room-live";
import { relayTiming, type RelayScoreboard, type RelayView } from "../../shared/relay";
import { api, ApiError } from "../lib/api";
import * as exchange from "./exchange";
import { ExchangePrompt } from "./ExchangePrompt";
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
const lineup = { blue: ["先頭の青", "次の青", "最後の青"], white: ["先頭の白", "次の白", "最後の白"] };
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps the two teams in place and hides the lead on stale frames", async () => {
  const first = Date.now() - 31_000;
  await visit(frame(first, 1, 1, waiting, sample));
  expect(board()?.textContent).toContain("次はあなたの番");
  expect(board()?.textContent).toMatch(/第1区.*残り29秒.*先頭の青.*先頭の白.*次の青.*次の白.*速報.*30秒時点/);
  expect(board()?.textContent).toContain("青が120点リード");
  const bands = () => [...page.querySelectorAll(".exchange-score [data-exchange-team]")].map(node => node.textContent);
  expect(bands()).toEqual(["青1,920点", "白1,800点"]);
  expect(page.querySelector("[data-winner=true]")).toBeNull();
  await advance(2000);
  expect(board()?.textContent).toContain("更新待ち");
  expect(board()?.textContent).not.toContain("リード");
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
  await advance(2);
  expect(board()?.textContent).toContain(label);
  expect(board()?.textContent).toContain("点差　—");
  expect(board()?.textContent).not.toContain("リード");
  expect(board()?.textContent).toMatch(/青1,920点.*白1,800点/);
  expect(board()?.textContent).toContain(phase === "confirmed" ? "第2区開始時点" : "59秒時点");
});

it("follows the next clock during collection even if the room is silent", async () => {
  const first = Date.now() - 59_000;
  const me = { ...waiting, leg: 3 };
  await visit(frame(first, 1, 1, me, { ...sample, second: 59 }));
  await advance(1000);
  expect(board()?.textContent).not.toContain("リード");
  expect(board()?.textContent).toMatch(/第2区.*交代まで3秒.*第1区 集計中.*59秒時点/);
  await frameOnPage(frame(first, 2, 2, me, { ...sample, phase: "collecting", second: 59 }));
  expect(board()?.textContent).toMatch(/第2区.*交代まで3秒.*第1区 集計中.*59秒時点/);
  await advance(4200);
  expect(board()?.textContent).toMatch(/第2区.*残り59秒.*第1区 集計中.*59秒時点/);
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
