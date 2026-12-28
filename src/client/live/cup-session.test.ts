// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiveClientMessage, LiveLobby, LiveServerMessage, LiveView } from "../../shared/room-live";
import { api, ApiError } from "../lib/api";
import { CupPrompt, ExchangePrompt } from "./ExchangePrompt";
import { loadExchangePrompt } from "./exchange";
import { LiveSession } from "./session";
import { pendingCreation, rememberCreation } from "./temporary-access";

const config = { size: 4, signupMinutes: 15, replySeconds: 60 } as const;
const slots = ["甲", "乙", "丙", "丁"];
const slug = "u".repeat(22);
const info = { id: "first", title: "日常", packId: "preset-ja-daily", number: 1, count: 4 };

function lobby(): LiveLobby {
  return { ...info, kind: "lobby", ready: true, readyCount: 4, canStart: false,
    seat: "here", seatVersion: 1, expiresAt: Date.now() + 900000,
    cup: { ...config, revision: 5, hostConfirmed: false } };
}
function waiting(version = 1): LiveView {
  return { version, owner: false, nickname: slots[0],
    temporary: { expiresAt: Date.now() + 3720000, hasHistory: true, closed: true },
    round: { ...lobby(), id: "next", number: 2, count: 0, readyCount: 0, seat: null, seatVersion: undefined,
      ready: false, cup: { ...config, revision: 6, hostConfirmed: true } },
    result: { ...info, participant: true, revealedAt: Date.now(), receipt: "accepted", total: 50,
      rows: [{ name: slots[0], score: 500, rank: 1, correctKeys: 50, accuracy: 100, me: true }] },
    cup: { ...config, me: slots[0], rounds: [{ number: 1, slots, outcomes: ["left", "left"] }],
      current: { number: 2, slots: ["甲", "丙", "乙", "丁"], replyBy: Date.now() + 60000,
        answers: ["pending", "pending", "pending", "pending"] } } };
}

let socket: Socket;
let stop: () => void;
class Socket {
  static OPEN = 1;
  readyState = 1;
  sent: LiveClientMessage[] = [];
  onmessage?: (event: { data: string }) => void;
  constructor() { socket = this; }
  close() { this.readyState = 3; }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  deliver(message: LiveServerMessage) { this.onmessage?.({ data: JSON.stringify(message) }); }
  state(view: LiveView) { this.deliver({ type: "state", now: Date.now(), view }); }
}

async function visit(view: LiveView) {
  const session = new LiveSession(slug, true);
  stop = session.mount();
  await vi.advanceTimersByTimeAsync(0);
  socket.state(view);
  return session;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  vi.spyOn(api, "temporary").mockRejectedValue(new ApiError("未設定", 400)).mockResolvedValueOnce({ ticket: "initial" });
  stop = () => {};
});
afterEach(() => {
  stop();
  rememberCreation();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps the cup settings with an unconfirmed creation only until the receipt expires", () => {
  const cup = { ...config, packId: info.packId };
  rememberCreation("a".repeat(32), false, undefined, cup);
  expect(pendingCreation()?.cup).toEqual(cup);
  expect(pendingCreation()?.exchange).toBeUndefined();
  vi.advanceTimersByTime(3720000);
  expect(pendingCreation()).toBeUndefined();
});

it("selects the matching accessible name before readiness", async () => {
  expect(await loadExchangePrompt(true)).toBe(CupPrompt);
  expect(await loadExchangePrompt()).toBe(ExchangePrompt);
});

it.each([3, 4])("requires a full draw for a seated player's confirmation (%i of 4)", async count => {
  const room: LiveView = { version: 1, owner: false, nickname: slots[0],
    temporary: { expiresAt: Date.now() + 3720000, hasHistory: false },
    round: { ...lobby(), readyCount: 3, count } };
  const session = await visit(room);
  expect(session.snapshot()).toMatchObject({ status: "online", view: { owner: false, version: 1,
    round: { count, seat: "here", seatVersion: 1, cup: { revision: 5 } } } });
  expect(api.temporary).toHaveBeenCalledOnce();
  vi.mocked(api.temporary).mockResolvedValueOnce({ view: { ...room, version: 2 }, now: Date.now() });
  await session.cup("confirm", "first", 5);
  const paths = vi.mocked(api.temporary).mock.calls.map(([path]) => path);
  expect(paths).toEqual(count === 4 ? [slug + "/ticket", slug + "/confirm"] : [slug + "/ticket"]);
});

it("binds confirmation to the full, current roster and drops clicks after a switch to practice", async () => {
  const room = { ...waiting(), round: lobby(), cup: undefined, result: undefined };
  const session = await visit(room);
  await session.cup("confirm", "first", 4);
  expect(session.snapshot().issue).toContain("もう一度確認");
  expect(api.temporary).toHaveBeenCalledTimes(1);
  vi.mocked(api.temporary).mockResolvedValueOnce({ view: { ...room, version: 2 }, now: Date.now() });
  await session.cup("confirm", "first", 5);
  expect(api.temporary).toHaveBeenLastCalledWith(slug + "/confirm", expect.objectContaining({
    version: 1, id: "first", revision: 5,
  }), expect.any(AbortSignal));
  socket.state({ ...room, version: 3, round: { ...lobby(), seat: null, seatVersion: undefined, ready: false } });
  await session.cup("confirm", "first", 5);
  socket.state({ ...room, version: 4, round: { ...lobby(), id: "practice", seat: null, count: 0, cup: undefined } });
  await session.cup("start", "first", 5);
  expect(session.snapshot().issue).toContain("打鍵杯の募集を取りやめました");
  expect(api.temporary).toHaveBeenCalledTimes(2);
  expect(socket.sent.some(p => p.type === "join")).toBe(false);
});

it("keeps a playing director ready if the next-round decline misses the deadline", async () => {
  const view = waiting();
  view.owner = true;
  Object.assign(view.round!, { seat: "here", seatVersion: 7, ready: true, canStart: true, count: 4, readyCount: 4 });
  view.cup!.current!.answers!.fill("ready");
  const session = await visit(view);
  session.leave();
  expect(socket.sent.some(p => p.type === "leave")).toBe(false);
  vi.mocked(api.temporary).mockRejectedValueOnce(new ApiError("この回の参加受付は終了しました。", 409));
  await session.cup("decline", "next", 6, 7);
  expect(session.snapshot().issue).toContain("受付は終了");
  view.cup!.current!.replyClosed = true;
  socket.state({ ...view, version: 2 });
  expect(session.snapshot().cancellingSeat).toBe(false);
  vi.mocked(api.temporary).mockResolvedValueOnce({ view: { ...view, version: 3 }, now: Date.now() });
  await session.cup("start", "next", 6);
  expect(api.temporary).toHaveBeenLastCalledWith(slug + "/start",
    expect.objectContaining({ id: "next", revision: 6 }), expect.any(AbortSignal));
});

it("sends only a current entrant's decline, with the round and revision they saw", async () => {
  const session = await visit(waiting());
  await session.cup("decline", "first", 5);
  await session.cup("decline", "next", 5);
  const other = waiting(2);
  other.temporary!.hostingElsewhere = true;
  socket.state(other);
  await session.cup("decline", "next", 6);
  expect(api.temporary).toHaveBeenCalledTimes(1);
  socket.state(waiting(3));
  const answer = waiting(4);
  answer.cup!.current!.answers![0] = "declined";
  vi.mocked(api.temporary).mockResolvedValueOnce({ view: answer, now: Date.now() });
  await session.cup("decline", "next", 6);
  expect(api.temporary).toHaveBeenLastCalledWith(slug + "/decline",
    expect.objectContaining({ version: 3, id: "next", revision: 6 }), expect.any(AbortSignal));
  socket.state(waiting(3));
  expect(session.snapshot().view?.cup?.current?.answers?.[0]).toBe("declined");
});

it("removes a score sheet at a change of audience without losing the public-to-entrants bracket", async () => {
  const session = await visit(waiting());
  expect(session.snapshot().result?.rows[0].score).toBe(500);
  const bye = waiting(2);
  bye.result!.participant = false;
  socket.state(bye);
  expect(session.snapshot().view?.cup?.rounds).toHaveLength(1);
  expect(session.snapshot().result).toBeUndefined();
  expect(session.snapshot().view?.result).toBeUndefined();
  const outside = waiting(3);
  delete outside.cup!.me;
  outside.temporary!.best = 920;
  socket.state(outside);
  expect(session.snapshot().view?.cup).toBeUndefined();
  expect(session.snapshot().view?.round).toBeNull();
  expect(session.snapshot().view?.temporary).toMatchObject({ hasHistory: false, best: undefined });
  expect(session.snapshot().result).toBeUndefined();
  await session.cup("decline", "next", 6);
  expect(api.temporary).toHaveBeenCalledTimes(1);
});

it("hides the bracket and score sheet when the host's shorter return deadline is reached", async () => {
  const room = waiting();
  room.temporary!.closesAt = Date.now() + 1000;
  room.temporary!.hostAway = true;
  const session = await visit(room);
  expect(session.snapshot().view?.cup).toBeDefined();
  await vi.advanceTimersByTimeAsync(1200);
  expect(session.snapshot().hidden).toBe(true);
  expect(session.snapshot().result).toBeUndefined();
  expect(session.snapshot().view?.cup).toBeUndefined();
  expect(session.snapshot().view?.temporary?.hasHistory).toBe(false);
});

it("never accepts an old socket update as proof that the cup still exists after returning", async () => {
  const session = await visit(waiting());
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(session.snapshot().view?.cup).toBeUndefined();
  expect(session.snapshot().result).toBeUndefined();
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  socket.state(waiting(2));
  expect(session.snapshot().hidden).toBe(true);
  expect(session.snapshot().view?.cup).toBeUndefined();
  await session.cup("decline", "next", 6);
  expect(vi.mocked(api.temporary).mock.calls.some(([p]) => p.endsWith("/decline"))).toBe(false);
});
