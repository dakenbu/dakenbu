// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { LiveClientMessage, LiveGame, LiveLobby, LiveServerMessage, LiveView } from "../../shared/room-live";
import { api, ApiError } from "../lib/api";
import { readStoredMember } from "../lib/room-member";
import { Lobby } from "./Lobby";
import { Outcome, Results, RoundView } from "./RoundView";
import { LiveSession } from "./session";
import { TemporaryAccess } from "./temporary-access";

class FakeSocket {
  static OPEN = 1;
  static current: FakeSocket;
  readyState = 1;
  packets: LiveClientMessage[] = [];
  get sent() { return this.packets.map(msg => msg.type); }
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose?: (e: { code: number; reason?: string }) => void;
  constructor(publicUrl: URL) {
    expect(publicUrl.search).toBe("");
    FakeSocket.current = this;
  }
  send(data: string) { this.packets.push(JSON.parse(data)); }
  deliver(msg: LiveServerMessage) { this.onmessage?.({ data: JSON.stringify(msg) }); }
  close() { this.readyState = 3; }
}

const start = 1_800_000_000_000;
const lobby: LiveLobby = {
  id: "one", title: "英字", packId: "letters", number: 1, kind: "lobby", count: 3, expiresAt: start + 600000,
  readyCount: 2, seat: "here", seatVersion: 1, ready: false, canStart: false,
};
const game: LiveGame = {
  id: "one", title: "英字", packId: "letters", number: 1, kind: "game", count: 3, startsAt: start + 4000,
  endsAt: start + 64000, participant: true, canPlay: true, seatVersion: 1, total: 0,
};
let session: LiveSession;
let unmount: () => void;
let socket: FakeSocket;
function state(version: number, round: LiveView["round"]) {
  socket.deliver({
    type: "state", now: start + performance.now(), view: { version, owner: false, nickname: "佐藤", round },
  });
}
function calibrate() {
  for (let i = 0; i < 3; i++) socket.deliver({ type: "pong", sent: performance.now(), now: start + performance.now() });
}
function attach() {
  socket = FakeSocket.current;
  socket.onopen?.();
  socket.deliver({ type: "pack", id: "one", version: 1, words: [{ id: "hello", display: "a", reading: "a" }] });
}
function announce() {
  socket.deliver({ type: "order", id: "one", version: 3, order: [0] });
  state(3, game);
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.spyOn(api, "live").mockImplementation(async (_slug, op) => {
    if (op === "ticket") return { ticket: "synthetic" };
    if (op === "scores") return { receipt: "accepted" };
    return { view: session.snapshot().view, now: start + performance.now() };
  });
  session = new LiveSession("lab");
  unmount = session.mount();
  await vi.advanceTimersByTimeAsync(0);
  attach();
  state(1, lobby);
  expect(socket.sent).toEqual(["auth", "ping"]);
  calibrate();
  expect(socket.sent).toEqual(["auth", "ping", "ping", "ping", "ready"]);
  state(2, { ...lobby, ready: true });
});

afterEach(() => {
  unmount();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("sends a single away notice, even on an echo, and requires an explicit return", () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  state(3, lobby);
  state(4, lobby);
  calibrate();
  expect(socket.sent.filter(op => op === "away")).toHaveLength(1);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  state(5, lobby);
  expect(session.snapshot().paused).toBe(true);
  expect(socket.sent.filter(op => op === "ready")).toHaveLength(1);
  session.resume();
  expect(socket.sent.filter(op => op === "ready")).toHaveLength(2);
});

it("never starts after a cancellation even when the server locked before receiving it", () => {
  session.leave();
  announce();
  expect(session.snapshot().run).toBeUndefined();
  expect(session.snapshot().attempt?.outcome).toBe("withdrawn");
  state(4, { ...game, receipt: "withdrawn", canPlay: false });
  expect(session.snapshot().run).toBeUndefined();
});

it.each(["same", "gone", "new"] as const)("checks a silent cancellation once, bound to the original seat (%s)", async mode => {
  unmount();
  const temporary = { expiresAt: start + 3600000, hasHistory: false };
  const calls = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" }).mockResolvedValueOnce({ ticket: "back" });
  session = new LiveSession("c".repeat(22), true);
  unmount = session.mount();
  await vi.advanceTimersByTimeAsync(0);
  attach();
  const show = (version: number, round: LiveLobby) => socket.deliver({
    type: "state", now: start + performance.now(), view: { owner: false, temporary, nickname: "田中", version, round },
  });
  show(1, lobby);
  session.leave();
  session.leave();
  expect(socket.sent.filter(op => op === "leave")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(7900);
  calibrate();
  expect(session.snapshot().cancellingSeat).toBe(true);
  expect(calls).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(100);
  expect(calls).toHaveBeenCalledTimes(2);
  expect(FakeSocket.current).not.toBe(socket);
  attach();
  show(2, mode === "same" ? lobby : mode === "new" ? { ...lobby, seatVersion: 2 } : { ...lobby, seat: null });
  expect(session.snapshot().cancellingSeat).toBe(mode === "same");
  expect(socket.packets.filter(p => p.type === "leave")).toEqual(mode === "same" ?
    [{ type: "leave", id: lobby.id, seatVersion: 1 }] : []);
  show(3, { ...lobby, seat: null });
  expect(session.snapshot().cancellingSeat).toBe(false);
});

it.each(["accepted", "late", "disconnected"] as const)("checks a temporary cancellation that crossed a start (%s)", async mode => {
  unmount();
  const temporary = { expiresAt: start + 3600000, hasHistory: false };
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" }).mockResolvedValueOnce({ ticket: "back" });
  session = new LiveSession("t".repeat(22), true);
  unmount = session.mount();
  await vi.advanceTimersByTimeAsync(0);
  attach();
  const view = { owner: false, temporary, nickname: "佐藤" };
  socket.deliver({ type: "state", now: start, view: { ...view, version: 1, round: { ...lobby, ready: true } } });
  calibrate();
  session.leave();
  socket.deliver({ type: "order", id: game.id, version: 2, order: [0] });
  socket.deliver({ type: "state", now: start, view: { ...view, version: 2, round: game } });
  expect(socket.sent.filter(op => op === "leave")).toHaveLength(1);
  expect(session.snapshot().run).toBeUndefined();
  const watch = () => renderToStaticMarkup(createElement(RoundView, { game, session }));
  expect(watch()).toContain("棄権を確認しています");
  expect(watch()).not.toContain("棄権しました");
  const receipt = mode === "accepted" ? "withdrawn" as const : undefined;
  if (mode === "disconnected") {
    socket.onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1000);
    attach();
  } else {
    const current = receipt ? { ...game, receipt, canPlay: false } : { ...game, received: 0 };
    socket.deliver({ type: "state", now: receipt ? start + 1000 : game.endsAt,
      view: { ...view, version: 3, round: current } });
    expect(session.snapshot().run).toBeUndefined();
    expect(watch().includes("棄権しました")).toBe(!!receipt);
  }
  const result = { id: game.id, number: 1, title: game.title, packId: game.packId, participant: true,
    count: 3, revealedAt: game.endsAt + 5000, total: 8, rows: [], receipt };
  socket.deliver({ type: "state", now: result.revealedAt,
    view: { ...view, version: 4, round: null, result, temporary: { ...temporary, hasHistory: true } } });
  const { attempt } = session.snapshot();
  expect(attempt?.outcome).toBe(receipt ?? "late");
  for (const past of [true, false]) {
    const html = renderToStaticMarkup(createElement(Results, { result, attempt, past }));
    expect(html).toContain(receipt ? "棄権しました" : "集計には入りませんでした");
    expect(html).not.toContain("確認しています");
  }
});

it("sends a single cancellation on the same connection and drops errors after it succeeded", () => {
  session.leave();
  state(3, { ...lobby, ready: true });
  state(4, { ...lobby, seat: null });
  socket.deliver({ type: "error", id: lobby.id, phase: "lobby", op: "leave", version: 4, message: "参加したタブに戻ってください。" });
  expect(socket.sent.filter(type => type === "leave")).toHaveLength(1);
  expect(session.snapshot().issue).toBeUndefined();
});

it("retries a cancellation once on a replacement socket", async () => {
  const target = { ...lobby, seatVersion: 37 };
  state(3, target);
  session.leave();
  const expected = [{ type: "leave", id: target.id, seatVersion: 37 }];
  expect(socket.packets.filter(msg => msg.type === "leave")).toEqual(expected);
  socket.onclose?.({ code: 1006 });
  await vi.advanceTimersByTimeAsync(1000);
  attach();
  state(4, target);
  state(5, target);
  calibrate();
  expect(socket.packets.filter(msg => msg.type === "leave")).toEqual(expected);
  expect(socket.sent).not.toContain("ready");
});

it("does not show a warning if a withdrawal crosses the finish time", () => {
  announce();
  playToEnd(50);
  session.abort();
  vi.advanceTimersByTime(50);
  socket.deliver({ type: "error", id: game.id, version: 3, phase: "game", op: "leave", message: "受付状況が変わりました。" });
  expect(session.snapshot().issue).toBeUndefined();
  expect(session.snapshot().attempt?.outcome).toBe("withdrawn");
});

it("rejects delayed schedules and never uses a previous version to undo a transfer", () => {
  state(3, { ...lobby, seat: "elsewhere" });
  state(2, { ...lobby, ready: true });
  expect(session.snapshot().view?.round).toMatchObject({ seat: "elsewhere" });
  attach();
  vi.advanceTimersByTime(4000);
  announce();
  expect(session.snapshot().run).toBeUndefined();
  expect(session.snapshot().attempt?.outcome).toBe("missed");
});

it.each([true, false])("gives a late player a next-round hint only while another round is possible (closed %s)", async closed => {
  const { view } = await temporaryReveal();
  const current = { ...game, id: "two", number: 2 };
  socket.deliver({ type: "pack", id: current.id, version: 7, words: [{ id: "hello", display: "a", reading: "a" }] });
  socket.deliver({ type: "order", id: current.id, version: 7, order: [0] });
  vi.advanceTimersByTime(4010);
  socket.deliver({ type: "state", now: start + 4010, view: {
    ...view, version: 7, round: current, temporary: { ...view.temporary!, closed },
  } });
  const attempt = session.snapshot().attempt;
  expect(attempt?.outcome).toBe("missed");
  const waiting = renderToStaticMarkup(createElement(RoundView, { game: current, session }));
  expect(waiting).toContain("開始に間に合いませんでした。");
  expect(waiting.includes("次の回をお待ちください。")).toBe(!closed);
  const result = { ...view.result!, id: current.id, number: 2 };
  const reveal = renderToStaticMarkup(createElement(Results, { result, attempt }));
  expect(reveal).toContain("開始に間に合いませんでした。");
  expect(reveal).not.toContain("次の回をお待ちください。");
  const receipt = closed ? "withdrawn" as const : undefined;
  const final = renderToStaticMarkup(createElement(Results, { result: { ...result, receipt }, attempt, temporary: true }));
  expect(final).toContain("開始に間に合いませんでした。");
  expect(final).toContain(receipt ? "今回は棄権扱いです。" : "今回の集計には入りませんでした。");
});

function slowUplink() {
  // Six measurements replace the initial calibration. Uplink 210 ms,
  // downlink 10 ms: the midpoint is 100 ms ahead of the room.
  for (let i = 0; i < 6; i++) {
    const sent = performance.now();
    vi.advanceTimersByTime(220);
    socket.deliver({ type: "pong", sent, now: start + sent + 210 });
  }
}

it("lets the server decide a last-second withdrawal if an earlier slow uplink put the estimate ahead", () => {
  announce();
  playToEnd(1370);
  slowUplink();
  expect(performance.now()).toBe(63_950);
  session.abort();
  expect(socket.packets.filter(p => p.type === "leave")).toEqual([{ type: "leave", id: game.id, seatVersion: 1 }]);
});

it.each([2010, 5950])("does not start early or skip an on-time order at %i ms on an asymmetric link", at => {
  slowUplink();
  vi.advanceTimersByTime(2010 - performance.now());
  socket.deliver({ type: "state", now: start + 2000, view: { version: 3, owner: false,
    round: { ...game, startsAt: start + 6000, endsAt: start + 66_000 } } });
  vi.advanceTimersByTime(at - performance.now());
  socket.deliver({ type: "order", id: game.id, version: 3, order: [0] });
  expect(session.snapshot().attempt).toBeUndefined();
  expect(session.snapshot().run?.startMs).toBeCloseTo(6010.4);
  expect(socket.sent).not.toContain("leave");
});

it("retains the locked board on the original page across transport loss and ignores late frames", async () => {
  announce();
  const run = session.snapshot().run;
  expect(run?.startMs).toBeCloseTo(4000.4);
  socket.onclose?.({ code: 1006 });
  expect(session.snapshot().status).toBe("reconnecting");
  expect(session.snapshot().run).toBe(run);
  await vi.advanceTimersByTimeAsync(1000);
  attach();
  announce();
  calibrate();
  expect(session.snapshot().run).toBe(run);
  state(4, { ...game, canPlay: false, receipt: "withdrawn" });
  expect(session.snapshot().run).toBeUndefined();
  state(5, { ...lobby, id: "two", seat: null });
  state(3, game);
  socket.deliver({ type: "total", id: "one", total: 500, at: start + 63000 });
  expect(session.snapshot().view?.round?.id).toBe("two");
  expect(session.snapshot().run).toBeUndefined();
});

it("never arms a board when a different page sees an ongoing round and can still view its result", () => {
  state(3, { ...game, canPlay: false });
  expect(session.snapshot().run).toBeUndefined();
  const result = {
    id: "one", number: 1, title: "英字", packId: "letters", participant: true, count: 3,
    revealedAt: start, total: 5, rows: [],
  };
  socket.deliver({ type: "state", now: start, view: { version: 4, owner: false, round: null, result } });
  state(5, { ...game, id: "two", canPlay: false, participant: false });
  expect(session.snapshot().result).toEqual(result);
  expect(session.snapshot().run).toBeUndefined();
  socket.deliver({ type: "deleted" });
  expect(session.snapshot().result).toBeUndefined();
  expect(session.snapshot().status).toBe("deleted");
});

it("starts exactly once if a lost start response is repaired before order and an older WebSocket snapshot arrive", async () => {
  socket.deliver({ type: "state", now: start, view: { version: 3, owner: true, round: { ...lobby, ready: true } } });
  const view = { version: 4, owner: true, round: game };
  vi.mocked(api.live).mockRejectedValueOnce(new TypeError("connection interrupted"))
    .mockImplementationOnce(async () => {
      vi.advanceTimersByTime(100);
      return { now: start + 100, view };
    });
  await session.manage("start");
  expect(vi.mocked(api.live).mock.calls.at(-1)?.[1]).toBe("status");
  expect(session.snapshot().run).toBeUndefined();
  expect(session.snapshot().issue).toBeUndefined();
  vi.advanceTimersByTime(360);
  socket.deliver({ type: "order", id: "one", version: 4, order: [0] });
  const run = session.snapshot().run;
  expect(run?.startMs).toBeCloseTo(4000.39);
  socket.deliver({ type: "state", now: start, view });
  calibrate();
  expect(session.snapshot().run).toBe(run);
  expect(session.snapshot().issue).toBeUndefined();
});

it("can also receive the pack last, without carrying a stale round or dropping a newer pack", () => {
  const id = "two";
  state(3, null);
  socket.deliver({ type: "order", id, version: 5, order: [0] });
  state(4, { ...lobby, id, seat: null });
  state(5, { ...game, id });
  expect(session.snapshot().run).toBeUndefined();
  socket.deliver({ type: "pack", id: "one", version: 2, words: [] });
  expect(session.snapshot().run).toBeUndefined();
  socket.deliver({ type: "pack", id, version: 5, words: [{ id: "new", display: "b", reading: "b" }] });
  expect(session.snapshot().run?.words[0].id).toBe("new");
});

it("unblocks a lost start request even if the HTTP promise never settles and the socket advances", async () => {
  const view = { version: 3, owner: true, round: lobby };
  socket.deliver({ type: "state", now: start, view });
  vi.mocked(api.live).mockImplementationOnce(() => new Promise(() => {}));
  const pending = session.manage("start");
  const signal = vi.mocked(api.live).mock.calls.at(-1)![3];
  expect(session.snapshot().busy).toBe(true);
  const started = { ...view, version: 4, round: { ...game, canPlay: false } };
  socket.deliver({ type: "state", now: start, view: started });
  vi.mocked(api.live).mockResolvedValueOnce({ now: start + 8000, view: { ...started, version: 5 } });
  await vi.advanceTimersByTimeAsync(8000);
  await pending;
  expect(signal?.aborted).toBe(true);
  expect(vi.mocked(api.live).mock.calls.at(-1)?.[1]).toBe("status");
  expect(session.snapshot().view?.version).toBe(5);
  expect(session.snapshot().busy).toBe(false);
  expect(session.snapshot().issue).toBeUndefined();
});

it("reuses the entry request after an eight-second timeout and discards a stale response", async () => {
  const join = vi.spyOn(api, "joinRoom")
    .mockImplementationOnce(() => new Promise(resolve => window.setTimeout(() =>
      resolve({ member: { id: "old", nickname: "佐藤", linkedUserId: null,
        training: { bestGrade: null, passes: [], notification: null } }, anonymousToken: "stale" }), 9000)))
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockRejectedValueOnce(new TypeError("offline"));
  const pending = session.enter("佐藤");
  await vi.advanceTimersByTimeAsync(8000);
  await pending;
  await session.enter("佐藤");
  const key = join.mock.calls[0][1].joinRequest;
  expect(key).toMatch(/^[a-f0-9]{32}$/);
  expect(join.mock.calls[1][1].joinRequest).toBe(key);
  await vi.advanceTimersByTimeAsync(1000);
  expect(FakeSocket.current).toBe(socket);
  await session.enter("鈴木");
  expect(join.mock.calls[2][1].joinRequest).not.toBe(key);
});

it("ignores a successful entry after timeout until the user retries", async ({ onTestFinished }) => {
  onTestFinished(() => localStorage.removeItem("dakenbu_member_lab"));
  vi.mocked(api.live).mockRejectedValueOnce(new ApiError("入室してください", 401));
  session.reconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().status).toBe("entry");
  vi.mocked(api.live).mockClear();
  const member = { id: "member", nickname: "佐藤", linkedUserId: null,
    training: { bestGrade: null, passes: [], notification: null } };
  let resolve!: (reply: Awaited<ReturnType<typeof api.joinRoom>>) => void;
  const join = vi.spyOn(api, "joinRoom").mockImplementationOnce(() => new Promise(done => { resolve = done; }))
    .mockResolvedValueOnce({ member, anonymousToken: "current" });
  const pending = session.enter("佐藤");
  await vi.advanceTimersByTimeAsync(7999);
  expect(session.snapshot().busy).toBe(true);
  expect(join.mock.calls[0][2]?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await pending;
  expect(join.mock.calls[0][2]?.aborted).toBe(true);
  const timedOut = structuredClone(session.snapshot());
  expect(timedOut).toMatchObject({ status: "entry", busy: false, view: undefined, issue: expect.stringContaining("通信に失敗") });
  const expectAwaitingRetry = () => {
    expect(join).toHaveBeenCalledOnce();
    expect(api.live).not.toHaveBeenCalled();
    expect(FakeSocket.current).toBe(socket);
    expect(session.snapshot()).toEqual(timedOut);
    expect(readStoredMember("lab")).toBeUndefined();
  };
  expectAwaitingRetry();

  resolve({ member, anonymousToken: "late" });
  await vi.advanceTimersByTimeAsync(0);
  expectAwaitingRetry();
  // Run any deferred reconnect without draining the session's repeating tick.
  await vi.runOnlyPendingTimersAsync();
  expectAwaitingRetry();

  await session.enter("佐藤");
  await vi.advanceTimersByTimeAsync(0);
  expect(join).toHaveBeenCalledTimes(2);
  expect(join.mock.calls[1][1].joinRequest).toBe(join.mock.calls[0][1].joinRequest);
  expect(api.live).toHaveBeenCalledOnce();
  expect(api.live).toHaveBeenCalledWith("lab", "ticket", expect.objectContaining({ anonymousToken: "current" }), expect.any(AbortSignal));
  expect(FakeSocket.current).not.toBe(socket);
  expect(readStoredMember("lab")).toMatchObject({ nickname: "佐藤", anonymousToken: "current" });
});

it("bounds the HTTP cancellation request after a disconnect", async () => {
  socket.onclose?.({ code: 1006 });
  vi.mocked(api.live).mockImplementation(() => new Promise(() => {}));
  session.leave();
  expect(vi.mocked(api.live).mock.calls.at(-1)?.[1]).toBe("leave");
  const signal = vi.mocked(api.live).mock.calls.at(-1)![3];
  await vi.advanceTimersByTimeAsync(8000);
  expect(signal?.aborted).toBe(true);
  expect(session.snapshot().busy).toBe(false);
});

it("does not warn after a successful cancellation if the HTTP response was lost", async () => {
  socket.onclose?.({ code: 1006 });
  vi.mocked(api.live).mockImplementationOnce(() => new Promise(() => {}));
  session.leave();
  session.reconnect();
  await vi.advanceTimersByTimeAsync(0);
  attach();
  state(3, { ...lobby, seat: null });
  calibrate();
  await vi.advanceTimersByTimeAsync(8000);
  expect(session.snapshot().busy).toBe(false);
  expect(session.snapshot().issue).toBeUndefined();
});

it("ignores a lobby error echoed after lock, even when the round ID is unchanged", () => {
  state(3, { ...game, canPlay: false, participant: false });
  socket.deliver({ type: "error", id: game.id, version: 3, phase: "lobby", op: "ready", message: "古い警告" });
  expect(session.snapshot().issue).toBeUndefined();
  state(4, { ...lobby, id: "two", seat: null });
  socket.deliver({ type: "error", id: game.id, version: 4, phase: "lobby", op: "join", message: "満員" });
  expect(session.snapshot().issue).toBeUndefined();
  socket.deliver({ type: "error", id: "two", version: 4, phase: "lobby", op: "join", message: "満員" });
  expect(session.snapshot().issue).toBe("満員");
});

it("does not poll a connected spectator while people are still submitting, but repairs a missed reveal", async () => {
  const spectator = { ...game, participant: false, canPlay: false, total: undefined };
  state(3, spectator);
  vi.mocked(api.live).mockClear().mockResolvedValue({ view: { version: 4, owner: false, round: null }, now: start + 69100 });
  playToEnd();
  await vi.advanceTimersByTimeAsync(5000);
  expect(session.snapshot().status).toBe("online");
  expect(api.live).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  expect(api.live).toHaveBeenCalledTimes(1);
  expect(session.snapshot().view?.round).toBeNull();
});

it("performs one repair read when the collection alarm is 150ms late", async () => {
  announce();
  playToEnd();
  const collecting = { ...game, received: 0, total: undefined };
  vi.mocked(api.live).mockClear().mockResolvedValue({
    view: { version: 4, owner: false, round: collecting }, now: game.endsAt + 100,
  });
  await vi.advanceTimersByTimeAsync(150);
  state(4, collecting);
  await vi.advanceTimersByTimeAsync(1500);
  expect(api.live).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api.live).mock.calls[0][1]).toBe("status");
});

it("hides the ticker if the collection message arrives before the game timer has finished", () => {
  announce();
  const collecting = { ...game, total: undefined, received: 0 };
  state(4, collecting);
  expect(session.snapshot().run).toBeDefined();
  const html = renderToStaticMarkup(createElement(RoundView, { session, game: collecting }));
  expect(html).not.toContain("速報");
  expect(html).toContain("全体練習の打鍵画面");
});

it("keeps the projector free of second-tab instructions while still guiding a participant", () => {
  const other = { ...game, canPlay: false };
  const html = () => renderToStaticMarkup(createElement(RoundView, { session, game: other }));
  state(3, other);
  expect(html()).toContain("参加したタブでのみ打てます");
  socket.deliver({ type: "state", now: start, view: { version: 4, owner: true, round: other } });
  expect(html()).not.toContain("参加したタブでのみ打てます");
});

it.each([
  [undefined, "この回の集計には入りませんでした。", "今回の集計には入りませんでした。"],
  ["withdrawn", "この回は棄権しました。", "今回は棄権しました。"],
  ["empty", "正打がなかったため、この回は番付に載りませんでした。", "正打がなかったため、今回は番付に載りません。"],
] as const)("refers only to the selected round for historical results (%s)", (receipt, saved, current) => {
  const result = { id: game.id, number: 1, title: game.title, packId: game.packId, participant: true, count: 2,
    revealedAt: start, total: 0, rows: [], receipt };
  const history = renderToStaticMarkup(createElement(Results, { result, past: true,
    attempt: { id: game.id, outcome: "unconfirmed", score: 42, correctKeys: 5 } }));
  expect(history).toContain(saved);
  expect(history).toContain("この回は集計できる記録がありませんでした");
  expect(history).not.toMatch(/今回|手元の記録|確認できませんでした/);
  expect(renderToStaticMarkup(createElement(Results, { result }))).toContain(current);
});

it("offers a rematch even after an empty result and removes the open result after ten minutes", () => {
  const result = { id: game.id, number: 1, title: game.title, packId: game.packId, participant: true, count: 3,
    revealedAt: start, total: 0, rows: [] };
  const next = { ...lobby, id: "two", number: 2, seat: null };
  socket.deliver({ type: "state", now: start, view: { version: 5, owner: false, nickname: "佐藤", round: next, result } });
  expect(renderToStaticMarkup(createElement(Results, { result }))).toContain("今回は集計できる記録がありません");
  expect(renderToStaticMarkup(createElement(Lobby, { lobby: next, session }))).toContain("次も参加する");
  vi.advanceTimersByTime(600000);
  expect(session.snapshot().result).toBeUndefined();
  expect(session.snapshot().view?.result).toBeUndefined();
});

it.each([false, true])("reserves the board for the title until the host starts, owner=%s", owner => {
  const ready = { ...lobby, ready: true, canStart: owner };
  socket.deliver({ type: "state", now: start, view: { version: 3, owner, round: ready } });
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(createElement(Lobby, { session, lobby: ready }));
  const board = root.querySelector(".live-stage");
  expect(board?.querySelector(".stage-cue")?.textContent).toBe(lobby.title);
  expect(board?.textContent?.includes("準備OKの人でスタート")).toBe(owner);
  if (!owner) expect(board?.textContent).toContain("人数の表示後、3秒のカウントダウンが始まります。");
  expect(root.querySelector(".start-countdown, .tracking-wider")).toBeNull();
  expect(root.textContent).toContain("試し打ち");
});

it("hides readiness and trial input on network loss, including after several failed ticket requests", async () => {
  const ready = { ...lobby, ready: true, roster: [{ me: true, name: "佐藤", ready: true }] };
  state(3, ready);
  const html = () => renderToStaticMarkup(createElement(Lobby, { session, lobby: ready }));
  expect(html()).toContain("準備OK・開始待ち");
  vi.mocked(api.live).mockRejectedValue(new TypeError("offline"));
  socket.onclose?.({ code: 1006 });
  await vi.advanceTimersByTimeAsync(8000);
  expect(session.snapshot().status).toBe("reconnecting");
  expect(html()).not.toMatch(/みんなの準備|準備OK|試し打ち|合図を待って/);
  expect(html()).toContain("待機をやめる");
  vi.mocked(api.live).mockResolvedValue({ ticket: "new" });
  session.reconnect();
  expect(session.snapshot().status).toBe("connecting");
  await vi.advanceTimersByTimeAsync(0);
  attach();
  state(4, lobby);
  calibrate();
  expect(session.snapshot().status).toBe("online");
  expect(socket.sent.filter(op => op === "ready")).toHaveLength(1);
});

it.each([[404, "missing"], [410, "deleted"], [401, "entry"]] as const)(
  "distinguishes ticket status %i from transport failure", async (code, expected) => {
    vi.mocked(api.live).mockRejectedValue(new ApiError("failed", code));
    session.reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.snapshot().status).toBe(expected);
    expect(session.snapshot().view).toBeUndefined();
  });

it("stops at a signed-out notice instead of repeatedly asking a revoked login to join", async () => {
  vi.mocked(api.live).mockRejectedValue(new ApiError("ログインが終了しました。", 401, "signed-out"));
  session.reconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot()).toMatchObject({ status: "signed-out", view: undefined, result: undefined });
});

it("closes a pending entry form if its login expired before submission", async () => {
  vi.mocked(api.live).mockRejectedValueOnce(new ApiError("入室してください", 401));
  session.reconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().status).toBe("entry");
  vi.spyOn(api, "joinRoom").mockRejectedValue(new ApiError("ログインが終了しました。", 401, "signed-out"));
  await session.enter("佐藤");
  expect(session.snapshot()).toMatchObject({ status: "signed-out", busy: false, view: undefined });
});

it("closes an entry form when the room was deleted after the page loaded", async () => {
  vi.mocked(api.live).mockRejectedValueOnce(new ApiError("入室してください", 401));
  session.reconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().status).toBe("entry");
  vi.spyOn(api, "joinRoom").mockRejectedValue(new ApiError("ルームが見つかりません", 404));
  await session.enter("佐藤");
  expect(session.snapshot()).toMatchObject({ status: "missing", busy: false, view: undefined });
  expect(session.snapshot().issue).toBeUndefined();
});

it("identifies a browser with no WebSocket implementation before issuing tickets", () => {
  vi.stubGlobal("WebSocket", undefined);
  vi.mocked(api.live).mockClear();
  session.reconnect();
  expect(session.snapshot().status).toBe("unsupported");
  expect(api.live).not.toHaveBeenCalled();
});

it.each([
  [4005, "busy", "crowded"], [4005, "tabs", "tabs"], [4006, "retry", "retrying"],
  [4001, "expired", "retrying"],
] as const)("keeps %i (%s) separate from transport failure across three refusals", async (code, reason, status) => {
  unmount();
  session = new LiveSession("lab");
  unmount = session.mount();
  await vi.advanceTimersByTimeAsync(0);
  for (let i = 0; i < 3; i++) {
    const denied = FakeSocket.current;
    denied.onopen?.();
    denied.onclose?.({ code, reason });
    expect(session.snapshot().status).toBe(status);
    if (code === 4005) {
      await vi.advanceTimersByTimeAsync(4999);
      expect(FakeSocket.current).toBe(denied);
      await vi.advanceTimersByTimeAsync(501);
    } else await vi.advanceTimersByTimeAsync(2000);
    expect(FakeSocket.current).not.toBe(denied);
  }
  attach();
  state(1, lobby);
  expect(session.snapshot().status).toBe("online");
});

it.each([[undefined, "crowded"], ["busy", "crowded"], ["tabs", "tabs"]] as const)(
  "reserves tab advice for the per-member limit (429, %s)", async (code, status) => {
    vi.mocked(api.live).mockRejectedValueOnce(new ApiError("full", 429, code));
    session.reconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.snapshot().status).toBe(status);
  });

it.each([new TypeError("offline"), new DOMException("timeout", "TimeoutError"), new ApiError("一時エラー", 503)])(
  "distinguishes repeated ticket failures (%s) before joining from a later disconnect", async failure => {
    unmount();
    session = new LiveSession("lab");
    const tickets = vi.mocked(api.live).mockClear();
    for (let n = 0; n < 3; n++) tickets.mockRejectedValueOnce(failure);
    unmount = session.mount();
    for (const [n, delay] of [0, 750, 1150].entries()) {
      await vi.advanceTimersByTimeAsync(delay);
      expect(tickets).toHaveBeenCalledTimes(n + 1);
      expect(session.snapshot().status).toBe(n < 2 ? "retrying" : "unavailable");
    }
    await vi.advanceTimersByTimeAsync(2000);
    attach();
    state(1, lobby);
    expect(session.snapshot().status).toBe("online");
    socket.onclose?.({ code: 1006 });
    expect(session.snapshot().status).toBe("reconnecting");
  });

it.each([false, true])("retries a lost first connection and recovers without a page reload (opened %s)", async opened => {
  unmount();
  session = new LiveSession("lab");
  unmount = session.mount();
  await vi.advanceTimersByTimeAsync(0);
  for (let i = 0; i < 3; i++) {
    if (opened) FakeSocket.current.onopen?.();
    FakeSocket.current.onclose?.({ code: 1006 });
    expect(session.snapshot().status).toBe(i < 2 ? "retrying" : "unavailable");
    await vi.advanceTimersByTimeAsync(2000);
  }
  attach();
  state(1, lobby);
  expect(session.snapshot().status).toBe("online");
});

it("clears the privileged view immediately and discards an in-flight response on sign-out", async () => {
  const view = { version: 3, owner: true, round: lobby };
  socket.deliver({ type: "state", now: start, view });
  vi.mocked(api.live).mockResolvedValueOnce({ view, now: start + 5000 });
  const pending = session.manage("close");
  socket.deliver({ type: "signed-out" });
  socket.deliver({ type: "state", now: start + 10000, view });
  await pending;
  expect(session.snapshot().status).toBe("signed-out");
  expect(session.snapshot().view).toBeUndefined();
});

it.each([true, false])("ends only login-backed member views after a cross-tab logout (signed in=%s)", signedIn => {
  socket.deliver({ type: "state", now: start, view: { version: 3, owner: false, signedIn, round: lobby } });
  window.dispatchEvent(new StorageEvent("storage", { key: "dakenbu_logout" }));
  expect(session.snapshot().status).toBe(signedIn ? "signed-out" : "online");
  expect(!!session.snapshot().view).toBe(!signedIn);
});

function playToEnd(remaining = 0) {
  for (let i = 0; i < 12; i++) {
    vi.advanceTimersByTime(5000);
    socket.deliver({ type: "pong", sent: performance.now(), now: start + performance.now() });
  }
  vi.advanceTimersByTime(4000 - remaining);
}

const finish = (correctKeys = 8) => session.finish({
  correctKeys, missKeys: 0, durationMs: 60_000, wordLogs: [],
  completedWords: correctKeys ? 1 : 0, maxCombo: correctKeys, completedHints: [], missKeyCounts: {},
});

it.each(["expired", "disconnected"] as const)("clarifies an unanswered reapplication after seat loss (%s)", async reason => {
  const { view, calls } = await temporaryReveal();
  const notice = (version: number, seatNotice: "expired" | "disconnected") => ({
    ...view, version, temporary: { ...view.temporary!, seatNotice },
  });
  socket.deliver({ type: "state", now: start, view: notice(7, "expired") });
  session.requestSeat("two");
  expect(session.snapshot().joining).toBe("two");
  calls.mockResolvedValueOnce({ ticket: "back" });
  socket.onclose?.({ code: 1006 });
  await vi.advanceTimersByTimeAsync(1000);
  socket = FakeSocket.current;
  socket.deliver({ type: "state", now: start + 12000, view: notice(8, reason) });
  expect(session.snapshot().joining).toBeUndefined();
  expect(session.snapshot().view?.temporary?.seatNotice).toBe(reason);
  expect(session.snapshot().issue).toContain("現在は待機していません");
  expect(socket.sent).not.toContain("join");
  session.requestSeat("two");
  expect(session.snapshot().issue).toBeUndefined();
  expect(socket.sent.filter(value => value === "join")).toHaveLength(1);
});

it.each([
  ["start", "準備OKの人が2人必要です。", { readyCount: 1 }, { readyCount: 2 }],
  ["start", "自分の準備を待つか、待機を取り消してください。", { seat: "here", ready: false }, { seat: null }],
  ["start", "自分の席をこのタブに移すか、外してからスタートしてください。", { seat: "elsewhere" }, { seat: null }],
  ["pack", "待機中の人がいるため変更できません。", { count: 1, readyCount: 0 }, { count: 0, readyCount: 0 }],
] as const)("clears only resolved temporary host errors for %s (%s)", async (op, message, blocked, solved) => {
  const { view, calls } = await temporaryReveal(true);
  const snapshot = (version: number, fields: Partial<LiveLobby>) => ({
    now: start, view: { ...view, version, round: { ...lobby, id: "two", seat: null, ...fields } },
  });
  const reject = async (version: number, fields: Partial<LiveLobby>) => {
    calls.mockRejectedValueOnce(new ApiError(message, 409)).mockResolvedValueOnce(snapshot(version, fields));
    await session.manage(op, op === "pack" ? { packId: "new-pack" } : {});
  };
  await reject(7, blocked);
  expect(session.snapshot().issue).toBe(message);
  socket.deliver({ type: "state", ...snapshot(8, blocked) });
  expect(session.snapshot().issue).toBe(message);
  socket.deliver({ type: "state", ...snapshot(9, solved) });
  expect(session.snapshot().issue).toBeUndefined();
  socket.deliver({ type: "state", ...snapshot(10, blocked) });
  expect(session.snapshot().issue).toBeUndefined();
  // The refresh following the refusal may already show the resolved condition.
  await reject(11, solved);
  expect(session.snapshot().issue).toBeUndefined();
});

it("explains a replaced practice pack without cancelling a newer application", async () => {
  const { view } = await temporaryReveal();
  session.requestSeat("two");
  expect(session.snapshot().joining).toBe("two");
  const round = { ...lobby, id: "three", packId: "other", seat: null, count: 0, readyCount: 0 };
  socket.deliver({ type: "state", now: start, view: { ...view, version: 7, round } });
  expect(session.snapshot().joining).toBeUndefined();
  expect(session.snapshot().issue).toContain("問題集が変わりました");
  session.requestSeat("three");
  socket.deliver({ type: "error", op: "join", id: "three", requestedId: "two", phase: "lobby",
    version: 7, message: "募集が変わりました。" });
  expect(session.snapshot().issue).toBeUndefined();
  expect(session.snapshot().joining).toBe("three");
});

async function temporaryReveal(owner = false) {
  unmount();
  const slug = "u".repeat(22);
  const pending: Array<(value: unknown) => void> = [];
  if (owner) new TemporaryAccess(slug, "original");
  const calls = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial", nextHost: owner ? "rotated" : undefined })
    .mockImplementation(() => new Promise(resolve => { pending.push(resolve); }));
  session = new LiveSession(slug, true);
  unmount = session.mount();
  await vi.advanceTimersByTimeAsync(0);
  socket = FakeSocket.current;
  socket.onopen?.();
  const view: LiveView = {
    version: 6, owner, round: { ...lobby, id: "two", seat: null }, nickname: "佐藤",
    result: { id: game.id, number: 1, title: game.title, packId: game.packId, participant: true, count: 2,
      revealedAt: start - 5000, total: 8, rows: [], receipt: "accepted" },
    temporary: { expiresAt: start + 3600000, hasHistory: true, best: 80 },
  };
  socket.deliver({ type: "state", now: start, view });
  calibrate();
  expect(session.snapshot().result).toBeDefined();
  const hidden = vi.spyOn(document, "hidden", "get");
  const visible = (value: boolean) => {
    hidden.mockReturnValue(!value);
    document.dispatchEvent(new Event("visibilitychange"));
  };
  return { visible, view, calls, pending, slug };
}

it.each(["last start", "closed"] as const)("checks the scheduled close without losing a last-second start (%s)", async mode => {
  const { view, calls, pending, slug } = await temporaryReveal(true);
  const cutoff = start + 100;
  const hardLimit = cutoff + 120000;
  const temporary = { ...view.temporary!, expiresAt: hardLimit, closesAt: cutoff };
  const waiting = { ...view, version: 7, temporary, round: { ...lobby, id: "two", number: 2, ready: true, expiresAt: cutoff } };
  socket.deliver({ type: "pack", id: "two", version: 7, words: [{ id: "hello", display: "a", reading: "a" }] });
  socket.deliver({ type: "state", now: start, view: waiting });
  await vi.advanceTimersByTimeAsync(100);
  expect(session.snapshot().hidden).toBe(false);
  if (mode === "closed") calls.mockRejectedValueOnce(new ApiError("終了しました", 410));
  await vi.advanceTimersByTimeAsync(100);
  expect(calls).toHaveBeenLastCalledWith(slug + "/status", expect.any(Object), expect.any(AbortSignal));
  expect(session.snapshot().result).toBeUndefined();
  expect(session.snapshot().view?.temporary?.best).toBeUndefined();
  if (mode === "closed") {
    expect(session.snapshot().status).toBe("deleted");
    expect(sessionStorage.length).toBe(0);
    return;
  }
  expect(session.snapshot().hidden).toBe(true);
  expect(new TemporaryAccess(slug).proof.host).toBe("rotated");
  pending[0]({ now: cutoff, view: waiting });
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().hidden).toBe(true);
  expect(session.snapshot().result).toBeUndefined();
  socket.deliver({ type: "order", id: "two", version: 8, order: [0] });
  socket.deliver({ type: "state", now: cutoff, view: {
    owner: true, version: 8, temporary: { ...temporary, closesAt: hardLimit },
    round: { ...game, id: "two", number: 2, startsAt: cutoff + 4000, endsAt: cutoff + 64000 },
  } });
  expect(session.snapshot()).toMatchObject({ status: "online", hidden: false, run: { id: "two" } });
  expect(session.snapshot().run?.startMs).toBeCloseTo(4100.41);
  expect(session.snapshot().view?.temporary?.closesAt).toBe(hardLimit);
  expect(session.snapshot().result).toBeUndefined();
});

it.each(["restore", "closed"] as const)("keeps a second return hidden across queued HTTP and socket states (%s)", async mode => {
  const { visible, view, calls, pending } = await temporaryReveal();
  visible(false);
  visible(true);
  expect(pending).toHaveLength(1);
  visible(false);
  expect(calls.mock.calls[1][2]?.aborted).toBe(true);
  visible(true);
  expect(pending).toHaveLength(2);
  const expectHidden = () => {
    expect(session.snapshot().hidden).toBe(true);
    expect(session.snapshot().result).toBeUndefined();
    expect(session.snapshot().view?.result).toBeUndefined();
    expect(session.snapshot().view?.temporary?.best).toBeUndefined();
  };
  pending[0]({ now: start + 10, view });
  await vi.advanceTimersByTimeAsync(0);
  expectHidden();
  const latest = { ...view, version: 7 };
  socket.deliver({ type: "state", now: start + 15, view: latest });
  expectHidden();
  expect(session.snapshot().view?.version).toBe(7);
  if (mode === "closed") socket.deliver({ type: "deleted" });
  pending[1]({ now: start + 20, view: latest });
  await vi.advanceTimersByTimeAsync(0);
  if (mode === "closed") {
    expect(session.snapshot().status).toBe("deleted");
    expect(session.snapshot().view).toBeUndefined();
    expect(session.snapshot().result).toBeUndefined();
    expect(sessionStorage.length).toBe(0);
  } else {
    expect(session.snapshot().hidden).toBe(false);
    expect(session.snapshot().result?.id).toBe(game.id);
    expect(session.snapshot().view?.temporary?.best).toBe(80);
  }
});

it.each(["newer version", "newer timestamp", "two stale replies"] as const)(
  "rechecks immediately only once if a socket update overtakes the return check (%s)", async mode => {
    const { visible, view, pending } = await temporaryReveal();
    visible(false);
    visible(true);
    expect(pending).toHaveLength(1);
    const latest = { ...view, version: mode === "newer timestamp" ? view.version : view.version + 1,
      temporary: { ...view.temporary!, best: 90 } };
    socket.deliver({ type: "state", now: start + 10, view: latest });
    pending[0]({ now: start + 5, view });
    await vi.advanceTimersByTimeAsync(0);
    expect(pending).toHaveLength(2);
    expect(session.snapshot().hidden).toBe(true);
    expect(session.snapshot().result).toBeUndefined();
    expect(session.snapshot().view?.temporary?.best).toBeUndefined();
    if (mode === "two stale replies") {
      pending[1]({ now: start + 6, view });
      await vi.advanceTimersByTimeAsync(1000);
      expect(session.snapshot().hidden).toBe(true);
      expect(pending).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(2100);
      expect(pending).toHaveLength(3);
    }
    pending.at(-1)!({ now: start + 3110, view: latest });
    await vi.advanceTimersByTimeAsync(0);
    expect(session.snapshot().hidden).toBe(false);
    expect(session.snapshot().view?.temporary?.best).toBe(90);
    expect(session.snapshot().result?.id).toBe(game.id);
  },
);

it.each([true, false])("confirms a slow tab return over the live socket only for its own check (host %s)", async owner => {
  const { visible, view, pending } = await temporaryReveal(owner);
  const switchTabs = async () => {
    visible(false);
    visible(true);
    await vi.advanceTimersByTimeAsync(2600);
    const last = socket.packets.at(-1);
    if (last?.type !== "ping" || !last.check) throw new Error("missing status check");
    return last.check;
  };
  const old = await switchTabs();
  const current = await switchTabs();
  expect(old).not.toBe(current);
  const snapshot = { type: "state" as const, now: start + 5200, view };
  socket.deliver({ ...snapshot, check: old });
  socket.deliver(snapshot);
  expect(session.snapshot().hidden).toBe(true);
  expect(session.snapshot().view?.temporary?.best).toBeUndefined();
  socket.deliver({ ...snapshot, check: current });
  expect(session.snapshot().hidden).toBe(false);
  expect(session.snapshot().view?.temporary?.best).toBe(80);
  expect(session.snapshot().result?.id).toBe(game.id);
  for (const answer of pending) answer({ now: start + 5300, view: { ...view, version: 8, owner: !owner } });
  await vi.advanceTimersByTimeAsync(1);
  expect(session.snapshot().view?.version).toBe(6);
  expect(session.snapshot().view?.owner).toBe(owner);
});

it("offers a manual recheck if neither the status nor the socket answers", async () => {
  const { visible, view, calls } = await temporaryReveal();
  visible(false);
  visible(true);
  await vi.advanceTimersByTimeAsync(5700);
  expect(session.snapshot()).toMatchObject({ hidden: true, checkDelayed: true });
  calls.mockResolvedValueOnce({ ticket: "renewed" });
  session.reconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().hidden).toBe(true);
  FakeSocket.current.deliver({ type: "state", now: start + 5800, view });
  expect(session.snapshot()).toMatchObject({ status: "online", hidden: false, checkDelayed: false });
});

it("retries a failed status check and ignores an old response even after a successful return", async () => {
  const { visible, view, calls, pending } = await temporaryReveal();
  visible(false);
  visible(true);
  visible(false);
  calls.mockRejectedValueOnce(new TypeError("offline"));
  visible(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().hidden).toBe(true);
  await vi.advanceTimersByTimeAsync(3100);
  expect(pending).toHaveLength(2);
  const newer = { ...view, temporary: { ...view.temporary!, best: 90 } };
  pending[1]({ now: start + 3100, view: newer });
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().hidden).toBe(false);
  pending[0]({ now: start + 3100, view });
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().view?.temporary?.best).toBe(90);
});

it("restores a disconnected host who cancelled their own seat by HTTP without losing their role", async () => {
  const { view, calls, pending, slug } = await temporaryReveal(true);
  const round = { ...lobby, id: "two", number: 2, seatVersion: 9 };
  socket.deliver({ type: "state", now: start, view: { ...view, version: 7, round } });
  socket.onclose?.({ code: 1006 });
  session.leave();
  expect(calls).toHaveBeenLastCalledWith(slug + "/leave", expect.objectContaining({
    id: round.id, seatVersion: 9, host: "rotated",
  }), expect.any(AbortSignal));
  const left = { ...view, version: 8, round: { ...round, seat: null, seatVersion: undefined } };
  pending[0]({ now: start, view: { ...left, owner: false } });
  await vi.advanceTimersByTimeAsync(950);
  expect(session.snapshot().view?.owner).toBe(true);
  expect(calls).toHaveBeenLastCalledWith(slug + "/ticket", expect.objectContaining({ host: "rotated" }), expect.any(AbortSignal));
  pending[1]({ ticket: "active", nextHost: "next" });
  await vi.advanceTimersByTimeAsync(0);
  socket = FakeSocket.current;
  socket.onopen?.();
  socket.deliver({ type: "state", now: start + 950, view: left });
  await vi.advanceTimersByTimeAsync(150);
  expect(session.snapshot()).toMatchObject({ status: "online", view: { owner: true, round: { seat: null } } });
  expect(new TemporaryAccess(slug).proof.host).toBe("next");
  expect(calls.mock.calls.filter(c => c[0].endsWith("/leave"))).toHaveLength(1);
});

it.each([true, false])("reauthenticates a returning host and accepts only the new socket role (still host %s)", async owner => {
  const { visible, view, calls, pending, slug } = await temporaryReveal(true);
  const roles: boolean[] = [];
  const stop = session.subscribe(() => roles.push(!!session.snapshot().view?.owner));
  visible(false);
  visible(true);
  pending[0]({ now: start + 100, view: { ...view, owner: false } });
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().status).toBe("connecting");
  expect(session.snapshot().hidden).toBe(true);
  expect(session.snapshot().result).toBeUndefined();
  expect(socket.readyState).toBe(3);
  expect(calls).toHaveBeenLastCalledWith(slug + "/ticket", expect.objectContaining({ host: "rotated" }), expect.any(AbortSignal));
  pending[1]({ ticket: "new", nextHost: owner ? "new-owner" : undefined });
  await vi.advanceTimersByTimeAsync(0);
  expect(roles).not.toContain(false);
  stop();
  socket = FakeSocket.current;
  socket.onopen?.();
  const current = { ...view, owner };
  socket.deliver({ type: "state", now: start + 110, view: current });
  await vi.advanceTimersByTimeAsync(100);
  expect(session.snapshot().view?.owner).toBe(owner);
  expect(new TemporaryAccess(slug).proof.host).toBe(owner ? "new-owner" : undefined);
  // This connection was explicitly opened after the return to the tab.
  // Its first authenticated state does not need a second HTTP confirmation.
  expect(session.snapshot().hidden).toBe(false);
  expect(pending).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(3500);
  expect(session.snapshot().status).toBe("online");
  expect(session.snapshot().hidden).toBe(false);
  expect(session.snapshot().view?.owner).toBe(owner);
  expect(session.snapshot().issue?.includes("別のタブ") ?? false).toBe(!owner);
  expect(calls.mock.calls.filter(call => call[0].endsWith("/ticket"))).toHaveLength(2);
});

it.each([true, false])("rechecks a timed-out host action without replaying it or retaining a 403 (owner %s)", async owner => {
  const { view, calls, slug } = await temporaryReveal(true);
  calls.mockRejectedValueOnce(new ApiError("主催者だけが操作できます。", 403))
    .mockResolvedValueOnce({ ticket: "retry", nextHost: owner ? "restored" : undefined });
  await session.manage("pack", { packId: "preset-ja-daily" });
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().status).toBe("connecting");
  expect(session.snapshot().issue).not.toContain("主催者だけ");
  expect(socket.readyState).toBe(3);
  socket = FakeSocket.current;
  socket.onopen?.();
  socket.deliver({ type: "state", now: start + 100, view: { ...view, owner } });
  await vi.advanceTimersByTimeAsync(100);
  expect(session.snapshot().status).toBe("online");
  expect(session.snapshot().view?.owner).toBe(owner);
  expect(session.snapshot().issue).toContain(owner ? "もう一度" : "別のタブ");
  expect(calls.mock.calls.map(c => c[0])).toEqual([slug + "/ticket", slug + "/pack", slug + "/ticket"]);
});

it("ignores an owner operation from a previous visibility interval", async () => {
  const { visible, view, pending } = await temporaryReveal(true);
  const change = session.manage("pack", { packId: "preset-ja-daily" });
  visible(false);
  visible(true);
  pending[1]({ now: start, view });
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().hidden).toBe(false);
  pending[0]({ now: start, view: { ...view, owner: false, result: undefined } });
  await change;
  expect(session.snapshot().status).toBe("online");
  expect(session.snapshot().view?.owner).toBe(true);
  expect(session.snapshot().result?.id).toBe(game.id);
});

it("treats a 410 on temporary scores as a missed deadline, not a closed room", async () => {
  unmount();
  const temporary = { expiresAt: start + 3600000, hasHistory: false };
  const calls = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "temporary" })
    .mockRejectedValueOnce(new ApiError("締切", 410));
  session = new LiveSession("q".repeat(22), true);
  unmount = session.mount();
  await vi.advanceTimersByTimeAsync(0);
  attach();
  socket.deliver({ type: "state", now: start, view: { version: 1, round: lobby, owner: false, temporary } });
  calibrate();
  socket.deliver({ type: "order", id: "one", version: 3, order: [0] });
  socket.deliver({ type: "state", now: start, view: { version: 3, round: game, owner: false, temporary } });
  playToEnd();
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(calls.mock.calls.at(-1)?.[0]).toMatch(/\/scores$/);
  expect(session.snapshot()).toMatchObject({ status: "online", attempt: { outcome: "late" } });
  const result = { id: game.id, number: 1, title: game.title, packId: game.packId, participant: true,
    count: 3, revealedAt: game.endsAt + 5000, total: 8, rows: [] };
  socket.deliver({ type: "state", now: result.revealedAt, view: { version: 5, owner: false, round: null, result, temporary } });
  expect(session.snapshot().result).toEqual(result);
  expect(sessionStorage.length).toBe(1);
});

it.each(["accepted", "empty", "hidden"] as const)("takes the server's temporary receipt (%s) after a lost response, without retaining local scores", async mode => {
  unmount();
  const receipt = mode === "empty" ? "empty" : "accepted";
  const temporary = { expiresAt: start + 3600000, hasHistory: false };
  const calls = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "temporary" })
    .mockImplementation(() => new Promise(() => {}));
  session = new LiveSession("t".repeat(22), true);
  unmount = session.mount();
  await vi.advanceTimersByTimeAsync(0);
  attach();
  socket.deliver({ type: "state", now: start, view: { version: 1, round: lobby, owner: false, temporary } });
  calibrate();
  socket.deliver({ type: "order", id: "one", version: 3, order: [0] });
  socket.deliver({ type: "state", now: start, view: { version: 3, round: game, owner: false, temporary } });
  playToEnd();
  finish(receipt === "accepted" ? 8 : 0);
  expect(session.snapshot().attempt?.outcome).toBe("checking");
  expect(session.snapshot().attempt).not.toHaveProperty("score");
  const result: NonNullable<LiveView["result"]> = { id: game.id, number: 1, title: game.title, packId: game.packId,
    participant: true, count: 3, revealedAt: game.endsAt + 2000, total: 8, rows: [], receipt };
  const confirmed: LiveView = { version: 5, owner: false, round: null, result,
    temporary: { ...temporary, hasHistory: true, best: mode === "empty" ? undefined : 80 } };
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(mode === "hidden");
  if (mode === "hidden") document.dispatchEvent(new Event("visibilitychange"));
  socket.deliver({ type: "state", now: result.revealedAt, view: confirmed });
  if (mode === "hidden") {
    expect(session.snapshot().attempt?.outcome).toBe("unconfirmed");
    expect(session.snapshot().result).toBeUndefined();
    expect(session.snapshot().view?.temporary?.best).toBeUndefined();
    calls.mockResolvedValueOnce({ now: result.revealedAt + 1, view: confirmed });
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.mock.calls.at(-1)?.[0]).toMatch(/\/status$/);
    expect(session.snapshot().result?.receipt).toBe("accepted");
    expect(session.snapshot().view?.temporary?.best).toBe(80);
  }
  expect(session.snapshot().attempt?.outcome).toBe(receipt);
  expect(session.snapshot().attempt).not.toHaveProperty("correctKeys");
  expect(session.snapshot().attempt).not.toHaveProperty("score");
  expect(vi.mocked(api.live).mock.calls.some(c => c[1] === "scores")).toBe(false);
});

it.each([5000, 604000])("distinguishes a timer that first runs %i ms after the end from a lost upload", async delay => {
  announce();
  session.playing(true);
  playToEnd();
  state(4, { ...game, received: 0 });
  vi.mocked(api.live).mockRejectedValue(new TypeError("offline"));
  vi.advanceTimersByTime(delay);
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.mocked(api.live).mock.calls.some(c => c[1] === "scores")).toBe(false);
  expect(session.snapshot().run).toBeUndefined();
  if (delay === 5000) expect(session.snapshot().attempt).toMatchObject({ outcome: "late", score: 80 });
  else expect(session.snapshot().attempt).toBeUndefined();
});

it.each([true, false])("keeps local counts when the end timer is suspended past the reveal (result visible %s)", visible => {
  announce();
  session.playing(true);
  for (const key of "aaba") session.judge(key, { accepted: key === "a", wordCompleted: false, expectedKey: "a" });
  const result = {
    id: game.id, number: 1, title: game.title, packId: game.packId, participant: true, count: 3,
    revealedAt: game.endsAt + 5000, total: 9, rows: [],
  };
  socket.deliver({ type: "state", now: result.revealedAt, view: {
    version: 6, owner: false, round: null, result: visible ? result : undefined,
  } });
  expect(session.snapshot().run).toBeUndefined();
  expect(session.snapshot().attempt).toMatchObject({ id: "one", number: 1, correctKeys: 3, score: 17, outcome: "late" });
  finish();
  expect(vi.mocked(api.live).mock.calls.some(c => c[1] === "scores")).toBe(false);
  expect(session.snapshot().attempt?.score).toBe(17);
  vi.advanceTimersByTime(599000);
  expect(session.snapshot().attempt).toBeUndefined();
});

it.each([true, false])("does not create a record for a sleeping countdown or revive an expired one (started %s)", started => {
  announce();
  if (started) session.playing(true);
  socket.deliver({ type: "state", now: game.endsAt + (started ? 604000 : 5000),
    view: { version: 4, owner: false, round: null } });
  expect(session.snapshot().attempt).toBeUndefined();
  expect(session.snapshot().run).toBeUndefined();
});

function firstReveal(receipt?: "accepted" | "empty", owner = false) {
  announce();
  playToEnd();
  vi.mocked(api.live).mockImplementation(() => new Promise(() => {}));
  finish(receipt === "empty" ? 0 : 8);
  vi.advanceTimersByTime(2000);
  const result = {
    id: game.id, number: 1, title: game.title, packId: game.packId, participant: true, count: 3,
    revealedAt: game.endsAt + 2000, total: 8, rows: [], receipt,
  };
  socket.deliver({ type: "state", now: result.revealedAt, view: { version: 5, owner, round: null, result } });
  return result;
}

it("does not restore expired standings even briefly when a newer state arrives just behind the local estimate", () => {
  const result = firstReveal("accepted");
  calibrate();
  for (let i = 0; i < 120; i++) {
    vi.advanceTimersByTime(5000);
    socket.deliver({ type: "pong", sent: performance.now(), now: start + performance.now() });
  }
  expect(session.snapshot().status).toBe("online");
  expect(session.snapshot().result).toBeUndefined();
  const next = { ...lobby, id: "two", number: 2, seat: null };
  socket.deliver({ type: "state", now: result.revealedAt + 599950,
    view: { version: 6, owner: false, round: next, result } });
  expect(session.snapshot().view?.version).toBe(6);
  expect(session.snapshot().view?.result).toBeUndefined();
  expect(session.snapshot().result).toBeUndefined();
  expect(session.snapshot().attempt).toBeUndefined();
});

it.each(["accepted", "late"])("does not flash a confirmed score when the standings expire (%s)", outcome => {
  firstReveal(outcome === "accepted" ? "accepted" : undefined);
  expect(session.snapshot().attempt?.outcome).toBe(outcome);
  vi.advanceTimersByTime(599900);
  expect(session.snapshot().result?.id).toBe(game.id);
  vi.advanceTimersByTime(100);
  expect(session.snapshot().result).toBeUndefined();
  if (outcome === "accepted") expect(session.snapshot().attempt).toBeUndefined();
  else expect(session.snapshot().attempt?.score).toBe(80);
  vi.advanceTimersByTime(2000);
  expect(session.snapshot().attempt).toBeUndefined();
});

it.each(["accepted", "empty", "late"] as const)("does not resurface an old confirmed score when the host sits out the next round (%s)", outcome => {
  const result = firstReveal(outcome === "late" ? undefined : outcome, true);
  expect(session.snapshot().attempt?.outcome).toBe(outcome);
  const next = { ...result, id: "two", number: 2, participant: false, receipt: undefined, revealedAt: result.revealedAt + 70000 };
  socket.deliver({ type: "state", now: next.revealedAt, view: { version: 10, owner: true, round: null, result: next } });
  expect(session.snapshot().result?.id).toBe("two");
  if (outcome === "late") expect(session.snapshot().attempt).toMatchObject({ id: game.id, score: 80 });
  else expect(session.snapshot().attempt).toBeUndefined();
});

it("keeps the original reveal deadline after the next countdown replaces the standings", () => {
  const result = firstReveal("accepted");
  const id = "two";
  state(6, { ...lobby, id, number: 2, seatVersion: 6 });
  socket.deliver({ type: "pack", id, version: 6, words: [{ id: "hi", display: "a", reading: "a" }] });
  socket.deliver({ type: "order", id, version: 7, order: [0] });
  state(7, { ...game, id, number: 2, seatVersion: 6, startsAt: result.revealedAt + 4000, endsAt: result.revealedAt + 64000 });
  expect(session.snapshot().result).toBeUndefined();
  expect(session.snapshot().previous?.score).toBe(80);
  session.snapshot().run!.onMissed();
  vi.advanceTimersByTime(599900);
  expect(session.snapshot().previous?.score).toBe(80);
  vi.advanceTimersByTime(100);
  expect(session.snapshot().previous).toBeUndefined();
});

async function startNextCountdown() {
  announce();
  playToEnd();
  vi.mocked(api.live).mockRejectedValueOnce(new ApiError("unconfirmed", 404));
  finish();
  await vi.advanceTimersByTimeAsync(0);
  const id = "two";
  state(4, { ...lobby, id, number: 2, seatVersion: 4 });
  socket.deliver({ type: "pack", id, version: 4, words: [{ id: "hi", display: "a", reading: "a" }] });
  socket.deliver({ type: "order", id, version: 5, order: [0] });
  state(5, { ...game, id, number: 2, seatVersion: 4, startsAt: game.endsAt + 4000, endsAt: game.endsAt + 64000 });
  expect(session.snapshot().run?.id).toBe("two");
  expect(session.snapshot().previous).toMatchObject({ id: "one", outcome: "unconfirmed", score: 80, correctKeys: 8 });
}

it("keeps the previous local record through the countdown and drops it on actual start", async () => {
  await startNextCountdown();
  session.playing(false);
  expect(session.snapshot().previous?.id).toBe("one");
  session.playing(true);
  expect(session.snapshot().previous).toBeUndefined();
});

it.each(["expiry", "logout"])("keeps the last score after a missed signal, until %s", async stop => {
  await startNextCountdown();
  session.snapshot().run!.onMissed();
  expect(session.snapshot().attempt).toMatchObject({ id: "two", outcome: "missed" });
  expect(session.snapshot().previous).toMatchObject({ id: "one", score: 80, correctKeys: 8 });
  if (stop === "expiry") vi.advanceTimersByTime(604000);
  else socket.deliver({ type: "signed-out" });
  expect(session.snapshot().previous).toBeUndefined();
});

it.each(["entry", "signed-out"])("clears unconfirmed local records when identity is lost through %s", async status => {
  announce();
  playToEnd();
  vi.mocked(api.live).mockRejectedValue(new ApiError("expired", 401));
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot().attempt?.outcome).toBe("unconfirmed");
  if (status === "entry") session.reconnect();
  else socket.deliver({ type: "signed-out" });
  await vi.advanceTimersByTimeAsync(0);
  expect(session.snapshot()).toMatchObject({ status, view: undefined, result: undefined, attempt: undefined });
});

it.each([425, 404, 413])("handles submission status %i without retrying permanent errors", async status => {
  announce();
  playToEnd();
  let requests = 0;
  vi.mocked(api.live).mockImplementation(async (_slug, op) => {
    if (op === "status") return { now: start + performance.now(), view: { version: 4, owner: false, round: game } };
    if (++requests === 1) throw new ApiError("failed", status);
    return { receipt: "accepted" };
  });
  finish();
  await vi.advanceTimersByTimeAsync(2300);
  expect(requests).toBe(status === 425 ? 2 : 1);
  expect(session.snapshot().attempt?.outcome).toBe(status === 425 ? "accepted" : status === 404 ? "unconfirmed" : "late");
});

it("keeps the original slow upload alive and can confirm an idempotent second submission", async () => {
  announce();
  playToEnd();
  const timeout = vi.spyOn(AbortSignal, "timeout");
  let requests = 0;
  vi.mocked(api.live).mockImplementation(async (_slug, op) => {
    if (op === "status") return { now: start + performance.now(), view: { version: 4, owner: false, round: game } };
    if (++requests === 1) await new Promise(resolve => window.setTimeout(resolve, 3500));
    return { receipt: "accepted" };
  });
  finish();
  expect(timeout).toHaveBeenCalledWith(4000);
  await vi.advanceTimersByTimeAsync(1500);
  expect(requests).toBe(1);
  await vi.advanceTimersByTimeAsync(600);
  expect(session.snapshot().attempt?.outcome).toBe("accepted");
  await vi.advanceTimersByTimeAsync(2000);
  expect(requests).toBe(2);
});

it.each([null, { ...game, id: "two", canPlay: false, participant: false }])(
  "keeps a local copy through a total outage even if the next recruitment closed or the next round began", async next => {
    announce();
    playToEnd();
    vi.mocked(api.live).mockRejectedValue(new TypeError("offline"));
    finish();
    await vi.advanceTimersByTimeAsync(5000);
    state(7, next);
    const { attempt } = session.snapshot();
    expect(attempt).toMatchObject({ id: "one", outcome: "unconfirmed", score: 80, correctKeys: 8 });
    const message = renderToStaticMarkup(createElement(Outcome, { attempt, previous: true }));
    expect(message).toContain("手元の記録　80点・8打");
    expect(message).toContain("確認できませんでした");
    await vi.advanceTimersByTimeAsync(600000);
    expect(session.snapshot().attempt).toBeUndefined();
  });
