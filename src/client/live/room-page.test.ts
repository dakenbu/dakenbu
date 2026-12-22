// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiveResult, LiveServerMessage } from "../../shared/room-live";
import { api, ApiError } from "../lib/api";
import RoomLivePage from "./RoomLivePage";
import TemporaryStart from "./TemporaryRoom";
import { TemporaryAccess } from "./temporary-access";

const room = { id: "lab", slug: "lab", name: "研究室", hasPasscode: false, packs: [], weeklyTotalKeys: 0, memberCount: 1 };
let root: Root;
let host: HTMLDivElement;
const button = (label: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === label);
const click = (label: string) => act(async () => { button(label)!.click(); });
const visit = () => act(async () => { root.render(createElement(RoomLivePage, { slug: room.slug })); });

class PageSocket {
  static OPEN = 1;
  static current: PageSocket;
  readyState = 1;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  constructor() { PageSocket.current = this; }
  send() {}
  close() { this.readyState = 3; }
  deliver(message: LiveServerMessage) { this.onmessage?.({ data: JSON.stringify(message) }); }
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("WebSocket", PageSocket);
  vi.useFakeTimers();
  vi.spyOn(api, "live").mockRejectedValue(new ApiError("入室してください", 401));
  vi.spyOn(api, "getRoomPublic").mockResolvedValue({ room });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const past = (number: number): LiveResult => ({
  id: "result-" + number, title: "過去の問題集", packId: "past", number, count: 2,
  participant: true, total: 10, revealedAt: Date.now() - (3 - number) * 70000, receipt: "accepted",
  rows: [{ me: true, name: "佐藤", rank: 1, score: 100, correctKeys: 10, accuracy: 100 }],
});

it.each([false, true])("keeps the host's rematch controls in place as players join and leave (temporary %s)", async temporary => {
  const slug = "s".repeat(22);
  if (temporary) {
    new TemporaryAccess(slug, "original");
    vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
    await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  } else {
    vi.mocked(api.live).mockResolvedValueOnce({ ticket: "initial" });
    await visit();
  }
  const result = past(1);
  let board: Element | null = null;
  for (const [index, count] of [0, 2, 1].entries()) {
    const roster = Array.from({ length: count }, (_, i) => ({ name: "部員" + i, ready: true, me: false }));
    await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
      owner: true, nickname: "佐藤", result, version: 3 + index,
      temporary: temporary ? { expiresAt: Date.now() + 3600000, hasHistory: true } : undefined,
      round: { kind: "lobby", id: "next", number: 2, title: result.title, packId: result.packId, count,
        seat: null, readyCount: count, ready: false, canStart: count >= 2, expiresAt: Date.now() + 600000, roster },
    } }));
    board ??= host.querySelector(".live-stage");
    expect(board).not.toBeNull();
    expect(host.querySelector(".live-stage")).toBe(board);
    expect(board!.contains(button("準備OKの人でスタート")!)).toBe(true);
    expect(button("準備OKの人でスタート")?.disabled).toBe(count < 2);
    expect(button("次も参加する")?.getAttribute("aria-describedby")).toBe("live-again");
    expect(host.textContent).toMatch(/今回の番付.*次の募集.*次も参加する/);
    if (temporary) expect(!!host.querySelector("select")).toBe(count === 0);
    else expect(button("募集を閉じる")).toBeDefined();
  }
});

it("keeps the rematch above the old standings between the roster and the delayed order", async () => {
  vi.mocked(api.live).mockResolvedValueOnce({ ticket: "initial" });
  await visit();
  const socket = PageSocket.current;
  const now = Date.now();
  const result = past(1);
  const info = { id: "next", number: 2, title: result.title, packId: result.packId, count: 2, seatVersion: 1 };
  const member = { owner: false, nickname: "佐藤" };
  await act(async () => {
    socket.deliver({ type: "state", now, view: { ...member, version: 2, result,
      round: { ...info, kind: "lobby", seat: "here", ready: true, readyCount: 2, canStart: false, expiresAt: now + 600000 },
    } });
    socket.deliver({ type: "pack", id: info.id, version: 2, words: [{ id: "hello", display: "秘密", reading: "ひみつ" }] });
    for (let i = 0; i < 3; i++) socket.deliver({ type: "pong", now, sent: performance.now() });
  });
  const first = () => host.querySelector(".live-sheet");
  expect(first()?.getAttribute("aria-label")).toBe("全体練習の開始待ち");
  expect(host.querySelector("#live-results")).not.toBeNull();
  await act(async () => socket.deliver({ type: "state", now, view: { ...member, version: 3,
    round: { ...info, kind: "game", startsAt: now + 4000, endsAt: now + 64000, canPlay: true, participant: true },
  } }));
  expect(first()?.querySelector(".stage-notice")?.textContent).toBe("2人で始めます");
  expect(host.querySelector("#live-results")).not.toBeNull();
  const space = () => new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
  expect(window.dispatchEvent(space())).toBe(false);
  expect(host.querySelector("a")!.dispatchEvent(space())).toBe(true);
  await act(async () => socket.deliver({ type: "order", id: info.id, version: 3, order: [0] }));
  expect(first()?.getAttribute("aria-label")).toBe("全体練習の打鍵画面");
  expect(host.querySelector("#live-results")).toBeNull();
  expect(host.textContent).not.toMatch(/秘密|ひみつ|himitu/);
});

it.each([false, true])("starts each recruitment unchecked and sends only the selected setting (%s)", async saveHistory => {
  const pack = { id: "letters", roomId: null, title: "英字", description: "", visibility: "preset" as const,
    isActive: true, wordCount: 10, createdAt: 0 };
  vi.mocked(api.getRoomPublic).mockResolvedValue({ room: { ...room, packs: [pack] } });
  vi.mocked(api.live).mockResolvedValueOnce({ ticket: "synthetic" });
  await visit();
  const idle = { owner: true, version: 1, round: null };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: idle }));
  const box = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(box().checked).toBe(false);
  expect(box().getAttribute("aria-describedby")).toBe("live-save-hint");
  expect(host.querySelector("#live-save-hint")?.textContent).toContain("週間・歴代の番付、番付API、チャット通知には使いません。");
  if (saveHistory) await act(async () => box().click());
  const round = { kind: "lobby", id: "one", title: "英字", packId: "letters", number: 1, count: 0,
    expiresAt: Date.now() + 600000, seat: null, ready: false, readyCount: 0, canStart: false, saveHistory };
  vi.mocked(api.live).mockResolvedValueOnce({ now: Date.now(), view: { ...idle, version: 2, round } });
  await click("募集を始める");
  expect(api.live).toHaveBeenLastCalledWith("lab", "create", expect.objectContaining({
    version: 1, packId: pack.id, saveHistory,
  }), expect.any(AbortSignal));
  expect(host.textContent).toContain(saveHistory ? "履歴に保存" : "履歴なし");
  expect(host.textContent?.includes("参加者と管理者だけです")).toBe(saveHistory);
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: { ...idle, version: 3 } }));
  expect(box().checked).toBe(false);
});

it("reminds the owner to opt back in when an automatic saved rematch could not open", async () => {
  vi.mocked(api.live).mockResolvedValueOnce({ ticket: "synthetic" });
  await visit();
  const view = { owner: true, version: 5, round: null, reopening: false, result: { ...past(2), saveHistory: true } };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(box.checked).toBe(false);
  expect(host.textContent).toMatch(/新しい募集です。.*前回の成績は保存しました。今回も残すには/);
  await act(async () => box.click());
  expect(box.checked).toBe(true);
  expect(host.textContent).not.toContain("今回も残すには");
});

it.each([[true, false], [false, false], [false, true], [true, true]])(
  "identifies which round will be recorded alongside the last result (previous %s, next %s)", async (saved, saveHistory) => {
    vi.mocked(api.live).mockResolvedValueOnce({ ticket: "synthetic" });
    await visit();
    const result = { ...past(1), saveHistory: saved };
    const round = { kind: "lobby" as const, id: "two", title: result.title, packId: result.packId, number: 2,
      count: 0, expiresAt: Date.now() + 600000, seat: null, ready: false, readyCount: 0, canStart: false, saveHistory };
    const view = { owner: false, version: 5, nickname: "佐藤", round, result };
    await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
    expect(host.textContent?.includes("全体練習の履歴に保存しました。")).toBe(saved);
    expect(button("次も参加する")?.getAttribute("aria-describedby")).toBe("live-again");
    const notice = host.querySelector("#live-again")!.textContent!;
    expect(notice).toContain(saveHistory ? "第2回の名前と成績は" : "第2回の番付は履歴に残りません。");
    expect(notice.includes("新しく募集した")).toBe(saved && !saveHistory);
    expect(notice).not.toContain("今回の番付");
  },
);

it.each([false, true])("separates a new pack's first round from the saved result for another pack (save %s)", async saveHistory => {
  vi.mocked(api.live).mockResolvedValueOnce({ ticket: "synthetic" });
  await visit();
  const result = { ...past(3), saveHistory: true };
  const round = { kind: "lobby" as const, id: "another", title: "別の問題集", packId: "another", number: 1,
    count: 0, expiresAt: Date.now() + 600000, seat: null, ready: false, readyCount: 0, canStart: false, saveHistory };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(),
    view: { owner: false, nickname: "佐藤", version: 6, result, round } }));
  expect(host.textContent).toMatch(/第3回.*過去の問題集.*全体練習の履歴に保存しました。.*募集中.*第1回.*別の問題集/);
  expect(button("次も参加する")).toBeUndefined();
  expect(button("参加して待機")).toBeDefined();
  expect(host.textContent?.includes("履歴なし")).toBe(!saveHistory);
  expect(host.querySelector("#live-notice")?.textContent?.includes("第1回の名前と成績は")).toBe(saveHistory);
});

it("requests saved history only on demand, paginates and drops the open list on deletion", async () => {
  vi.mocked(api.live).mockResolvedValueOnce({ ticket: "synthetic" });
  await visit();
  await act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: { owner: false, nickname: "佐藤", version: 1, round: null },
  }));
  expect(api.live).toHaveBeenCalledOnce();
  const recent = past(2);
  vi.mocked(api.live).mockResolvedValueOnce({ results: [recent], before: recent.revealedAt })
    .mockResolvedValueOnce({ results: [past(1)] });
  await click("全体練習の履歴");
  expect(host.textContent).toContain("第2回");
  expect(host.textContent).not.toContain("第1回");
  await click("さらに前の回を見る");
  expect(api.live).toHaveBeenLastCalledWith("lab", "history",
    expect.objectContaining({ before: recent.revealedAt }), expect.any(AbortSignal));
  expect(host.textContent).toMatch(/第2回.*第1回/);
  expect(button("さらに前の回を見る")).toBeUndefined();
  const select = host.querySelectorAll<HTMLButtonElement>('section[aria-label="全体練習の履歴"] button')[2];
  await act(async () => select.click());
  expect(host.textContent).toContain("この回の番付");
  expect(host.textContent).toContain("佐藤");
  await act(async () => PageSocket.current.deliver({ type: "deleted" }));
  expect(host.textContent).not.toMatch(/佐藤|過去の問題集|履歴/);
});

it.each(["expiry", "close"] as const)("keeps the selected saved round and loaded pages across %s", async end => {
  vi.mocked(api.live).mockResolvedValueOnce({ ticket: "synthetic" });
  await visit();
  const recent = { ...past(3), saveHistory: true, revealedAt: Date.now() - 599790 };
  const current = { owner: false, nickname: "佐藤", version: 15, round: null, result: recent };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: current }));
  vi.mocked(api.live).mockResolvedValueOnce({ results: [recent, past(2)], before: past(2).revealedAt })
    .mockResolvedValueOnce({ results: [past(1)] });
  await click("全体練習の履歴");
  await click("さらに前の回を見る");
  const select = host.querySelectorAll<HTMLButtonElement>('section[aria-label="全体練習の履歴"] button')[3];
  await act(async () => select.click());
  expect(host.textContent).toContain("この回の番付");
  if (end === "expiry") await act(() => vi.advanceTimersByTimeAsync(400));
  else await act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: { ...current, version: 16, result: undefined },
  }));
  expect(host.textContent).toContain("この回の番付");
  expect(select.isConnected).toBe(true);
  expect(select.getAttribute("aria-expanded")).toBe("true");
  expect(button("全体練習の履歴")?.getAttribute("aria-expanded")).toBe("true");
  expect(api.live).toHaveBeenCalledTimes(3);
  const next = { ...past(4), revealedAt: Date.now(), saveHistory: true };
  vi.mocked(api.live).mockResolvedValueOnce({ results: [next, recent] });
  await act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: { ...current, version: 17, result: next },
  }));
  expect(api.live).toHaveBeenCalledTimes(4);
  expect(host.querySelector('section[aria-label="全体練習の履歴"]')?.textContent).toContain("第4回");
});

it.each(["disconnect", "game", "save", "unsaved"])("reopens an older saved round with freshly authorized pages after %s", async transition => {
  const calls = vi.mocked(api.live).mockResolvedValueOnce({ ticket: "original" });
  await visit();
  const view = { owner: false, nickname: "佐藤", version: 1, round: null };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  const first = past(1);
  const recent = past(2);
  calls.mockResolvedValueOnce({ results: [recent], before: recent.revealedAt })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ results: [first] });
  await click("全体練習の履歴");
  await click("さらに前の回を見る");
  expect(host.textContent).toMatch(/第2回.*履歴を読み込めませんでした/);
  await click("やり直す");
  expect(calls.mock.calls.slice(-2).map(c => c[2])).toEqual([
    expect.objectContaining({ before: recent.revealedAt }), expect.objectContaining({ before: recent.revealedAt }),
  ]);
  const list = () => host.querySelector('section[aria-label="全体練習の履歴"]');
  await act(async () => list()!.querySelectorAll("button")[2].click());
  expect(list()?.textContent).toContain("この回の番付");
  if (transition === "disconnect") {
    calls.mockResolvedValueOnce({ ticket: "reconnect" });
    await act(async () => PageSocket.current.onclose?.({ code: 1006 }));
    expect(list()).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(850));
  } else if (transition === "game" || transition === "unsaved") {
    await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
      ...view, version: 2, round: { id: "game", kind: "game", title: "次の回", number: 3, packId: "past",
        startsAt: Date.now() + 4000, endsAt: Date.now() + 64000, participant: false, canPlay: false, count: 2 },
    } }));
    expect(list()).toBeNull();
  }
  const next = { ...past(3), saveHistory: transition !== "unsaved" };
  const page = next.saveHistory ? [next, recent] : [recent];
  calls.mockResolvedValueOnce({ results: page, before: recent.revealedAt })
    .mockResolvedValueOnce({ results: [{ ...first, title: "再取得済み" }] });
  await act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: { ...view, version: 3, result: transition === "disconnect" ? undefined : next },
  }));
  expect(list()?.textContent?.includes("第3回")).toBe(next.saveHistory);
  expect(list()?.textContent).toMatch(/第2回.*第1回.*再取得済み.*この回の番付/);
  expect(list()?.querySelectorAll("button")[page.length + 1].getAttribute("aria-expanded")).toBe("true");
  expect(button("さらに前の回を見る")).toBeUndefined();
  await act(async () => PageSocket.current.deliver({ type: "signed-out" }));
  expect(list()).toBeNull();
  expect(host.textContent).not.toContain("再取得済み");
});

it("keeps the tenth saved result expanded when a new save creates a second page", async () => {
  const calls = vi.mocked(api.live).mockResolvedValueOnce({ ticket: "original" });
  await visit();
  const view = { owner: true, version: 2, round: null };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  const ten = Array.from({ length: 10 }, (_, index) => ({ ...past(10 - index), revealedAt: Date.now() - (index + 1) * 70000 }));
  calls.mockResolvedValueOnce({ results: ten });
  await click("全体練習の履歴");
  const entries = () => host.querySelectorAll<HTMLButtonElement>('section[aria-label="全体練習の履歴"] button');
  expect(entries()).toHaveLength(11);
  expect(button("さらに前の回を見る")).toBeUndefined();
  await act(async () => entries()[10].click());
  expect(entries()[10].getAttribute("aria-expanded")).toBe("true");
  const next = { ...past(11), revealedAt: Date.now(), saveHistory: true };
  const before = ten[8].revealedAt;
  calls.mockResolvedValueOnce({ results: [next, ...ten.slice(0, 9)], before })
    .mockResolvedValueOnce({ results: [{ ...ten[9], title: "再取得した第1回" }] });
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: { ...view, version: 3, result: next } }));
  expect(calls).toHaveBeenLastCalledWith("lab", "history", expect.objectContaining({ before }), expect.any(AbortSignal));
  expect(entries()).toHaveLength(12);
  expect(entries()[11].textContent).toContain("再取得した第1回");
  expect(entries()[11].getAttribute("aria-expanded")).toBe("true");
  expect(host.textContent).toContain("この回の番付");
});

it("restores an expanded third-page result across a new save and a fourth page", async () => {
  const calls = vi.mocked(api.live).mockResolvedValueOnce({ ticket: "original" });
  await visit();
  const view = { owner: true, version: 1, round: null };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  const all = Array.from({ length: 31 }, (_, index) => ({ ...past(31 - index),
    revealedAt: Date.now() - index * 70000, saveHistory: true }));
  const queue = (list: LiveResult[]) => {
    for (let i = 0; i < list.length; i += 10) {
      const results = list.slice(i, i + 10);
      calls.mockResolvedValueOnce({ results, before: i + 10 < list.length ? results.at(-1)!.revealedAt : undefined });
    }
  };
  const entries = () => host.querySelectorAll<HTMLButtonElement>('section[aria-label="全体練習の履歴"] button');
  queue(all.slice(1));
  await click("全体練習の履歴");
  await click("さらに前の回を見る");
  await click("さらに前の回を見る");
  await act(async () => entries()[30].click());
  expect(entries()[30].textContent).toContain("第1回");
  expect(entries()[30].getAttribute("aria-expanded")).toBe("true");
  calls.mockClear();
  queue([...all.slice(0, 30), { ...all[30], title: "読み直した問題集" }]);
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: { ...view, version: 2, result: all[0] } }));
  expect(calls.mock.calls.map(([, , data]) => (data as { before?: number }).before)).toEqual(
    [undefined, all[9].revealedAt, all[19].revealedAt, all[29].revealedAt]);
  expect(entries()).toHaveLength(32);
  expect(entries()[31].textContent).toContain("読み直した問題集");
  expect(entries()[31].getAttribute("aria-expanded")).toBe("true");
  expect(host.textContent).toContain("この回の番付");
  expect(button("さらに前の回を見る")).toBeUndefined();
});

it("keeps a temporary nickname draft when a pack change races a join", async () => {
  const slug = "p".repeat(22);
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "original" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const view = { owner: false, version: 1, temporary: { expiresAt: Date.now() + 3600000, hasHistory: false },
    round: { kind: "lobby" as const, id: "one", title: "日常", packId: "daily", number: 1, count: 0,
      expiresAt: Date.now() + 600000, seat: null, ready: false, readyCount: 0, canStart: false } };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  const name = () => host.querySelector<HTMLInputElement>('input[name="nickname"]')!;
  name().value = "さくら";
  await click("参加して待機");
  await act(async () => {
    PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
      ...view, version: 2, round: { ...view.round, id: "two", packId: "academic", title: "論文" },
    } });
    PageSocket.current.deliver({ type: "error", version: 2, id: "two", op: "join", phase: "lobby",
      message: "募集内容が変わりました。問題集を確認して、もう一度参加してください。" });
  });
  expect(host.textContent).toMatch(/もう一度参加.*論文/);
  expect(name().value).toBe("さくら");
  expect(sessionStorage.getItem("dakenbu_temporary_" + slug)).not.toContain("さくら");
});

it.each([undefined, "準備中だった人"])("hides unreadable temporary history after recruitment (nickname %s)", async nickname => {
  const slug = "s".repeat(22);
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "original" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
    owner: false, nickname, version: 1, round: null, temporary: { expiresAt: Date.now() + 50000, hasHistory: false },
  } }));
  expect(host.textContent).toContain("今回の募集は終了しました。");
  expect(host.textContent).not.toMatch(/一時ルームが終了するまで履歴を見られます|このルームの履歴/);
});

it.each([false, true])("shows the same absolute start cutoff on the first and next invitation (owner %s)", async owner => {
  const slug = "k".repeat(22);
  const now = Date.now();
  const expiresAt = now + 62 * 60000;
  const lastStart = now + 60 * 60000;
  const time = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  for (const number of [1, 2]) {
    const closesAt = lastStart + (number - 1) * 30000;
    await act(async () => PageSocket.current.deliver({ type: "state", now: now + (number - 1) * 3590000, view: {
      owner, version: number, temporary: { expiresAt, closesAt, hasHistory: number > 1 },
      round: { kind: "lobby", id: "round-" + number, title: "日常", packId: "daily", number, count: 0,
        expiresAt: lastStart, seat: null, ready: false, readyCount: 0, canStart: false },
    } }));
    expect(host.textContent).toContain(time.format(lastStart) + "まで");
    expect(host.textContent).toContain("一時ルームの終了予定は" + time.format(closesAt) + "です");
    expect(!!button("一時ルームを終了")?.closest("header")).toBe(owner);
    expect(host.textContent).not.toContain("10分");
  }
});

it("keeps the next lobby, name, best and history after the ten-minute reveal disappears", async () => {
  const slug = "j".repeat(22);
  const now = Date.now();
  const result = { ...past(1), revealedAt: now - 599000 };
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" })
    .mockResolvedValueOnce({ results: [result] });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await act(async () => PageSocket.current.deliver({ type: "state", now, view: {
    owner: false, nickname: "佐藤", version: 5, result,
    temporary: { expiresAt: now + 720000, closesAt: now + 600000, hasHistory: true, best: 100 },
    round: { kind: "lobby", id: "next", title: result.title, packId: result.packId, number: 2,
      count: 0, expiresAt: now + 600000, seat: null, ready: false, readyCount: 0, canStart: false },
  } }));
  expect(button("次も参加する")).toBeDefined();
  expect(host.textContent).toContain("今回の番付");
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(button("次も参加する")).toBeUndefined();
  expect(host.textContent).not.toContain("今回の番付");
  expect(host.textContent).toMatch(/第2回.*佐藤 さん.*参加して待機.*自己ベスト/);
  expect(button("参加して待機")?.disabled).toBe(false);
  await click("このルームの履歴");
  const first = host.querySelectorAll<HTMLButtonElement>('section[aria-label="全体練習の履歴"] button')[1];
  expect(first.textContent).toContain("第1回　過去の問題集");
  await act(async () => first.click());
  expect(host.textContent).toContain("この回の番付");
});

it("rechecks a stale close at the start cutoff and lets the host close the remaining history", async () => {
  const slug = "q".repeat(22);
  const now = Date.now();
  const closesAt = now + 30000;
  new TemporaryAccess(slug, "original");
  const expired = { owner: true, version: 6, round: null, temporary: { expiresAt: closesAt, closesAt, hasHistory: true } };
  const calls = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial", nextHost: "rotated" })
    .mockRejectedValueOnce(new ApiError("練習の状況が変わりました。", 409))
    .mockResolvedValueOnce({ view: expired, now: now + 1001 })
    .mockResolvedValueOnce({ closed: true });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await act(async () => PageSocket.current.deliver({ type: "state", now, view: {
    owner: true, version: 5, temporary: { expiresAt: now + 121000, closesAt, hasHistory: true },
    round: { kind: "lobby", id: "next", title: "日常", packId: "preset-ja-daily", number: 2,
      count: 0, roster: [], expiresAt: now + 1000, seat: null, ready: false, readyCount: 0, canStart: false },
  } }));
  await click("一時ルームを終了");
  expect(document.activeElement).toBe(button("キャンセル"));
  await click("キャンセル");
  expect(calls).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain("一時ルームを終了しますか？");
  await click("一時ルームを終了");
  expect(host.textContent).toContain("全員の成績と履歴が消えます");
  await click("一時ルームを終了");
  expect(calls.mock.calls.map(c => c[0])).toEqual([slug + "/ticket", slug + "/close", slug + "/status"]);
  expect(calls.mock.calls[1][1]).toMatchObject({ id: "next" });
  expect(button("準備OKの人でスタート")).toBeUndefined();
  expect(host.textContent).toContain("一時ルームが終了するまで履歴を見られます");
  await click("一時ルームを終了");
  expect(host.textContent).toContain("一時ルームを終了しますか？");
  await click("一時ルームを終了");
  expect(calls.mock.calls[3][0]).toBe(slug + "/close");
  expect(calls.mock.calls[3][1]).toMatchObject({ id: undefined });
  expect(host.textContent).toContain("この一時ルームは終了しました");
  expect(sessionStorage.length).toBe(0);
});

it("follows the shorter server deadline for the last reveal and the local credentials", async () => {
  const slug = "w".repeat(22);
  const now = Date.now();
  // A previous start 1.5 seconds into the extension window has left
  // enough time for another start. Only the lobby cutoff makes it final.
  const cutoff = now + 1000;
  const hardLimit = cutoff + 120000;
  const closesAt = cutoff + 1500;
  const storageKey = "dakenbu_temporary_" + slug;
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial", now, expiresAt: hardLimit });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await act(async () => PageSocket.current.deliver({ type: "state", now, view: {
    owner: false, version: 4, temporary: { expiresAt: hardLimit, closesAt, hasHistory: true, best: 80 },
    round: { kind: "lobby", id: "next", title: "日常", packId: "preset-ja-daily", number: 2,
      count: 0, expiresAt: cutoff, seat: null, ready: false, readyCount: 0, canStart: false },
  } }));
  expect(JSON.parse(sessionStorage.getItem(storageKey)!).until).toBe(hardLimit);
  await act(() => vi.advanceTimersByTimeAsync(1001));
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
    owner: false, version: 5, round: null, temporary: { expiresAt: closesAt, closesAt, hasHistory: true, best: 80 },
  } }));
  const time = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(closesAt);
  expect(host.textContent).toContain(`一時ルームの終了予定は${time}です`);
  expect(button("参加して待機")).toBeUndefined();
  expect(JSON.parse(sessionStorage.getItem(storageKey)!).until).toBe(closesAt);
  await act(() => vi.advanceTimersByTimeAsync(1498));
  expect(button("このルームの履歴")).toBeDefined();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(host.textContent).toContain("この一時ルームは終了しました");
  expect(button("このルームの履歴")).toBeUndefined();
  expect(sessionStorage.getItem(storageKey)).toBeNull();
});

it("waits for an explicit retry in a copied host tab, including when restored from the page cache", async () => {
  const slug = "h".repeat(22);
  new TemporaryAccess(slug, "host");
  const calls = vi.spyOn(api, "temporary").mockRejectedValueOnce(new ApiError("別タブ", 429, "tabs"))
    .mockResolvedValueOnce({ ticket: "reopen", nextHost: "next" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  expect(host.textContent).toContain("元のタブで続けてください");
  expect(host.textContent).not.toContain("自動で");
  await act(async () => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(calls).toHaveBeenCalledOnce();
  await click("接続し直す");
  expect(calls).toHaveBeenCalledTimes(2);
  await act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: { owner: true, version: 5, round: null, temporary: { expiresAt: Date.now() + 30000, hasHistory: true } },
  }));
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(host.textContent).toContain("今回の募集は終了しました");
  expect(host.textContent).not.toContain("元のタブ");
  expect(button("一時ルームを終了")).toBeDefined();
});

it.each(["reload", "navigate", "back_forward", "expired"] as const)("allows only one retry for a departed host on %s", async type => {
  const slug = "k".repeat(22);
  const access = new TemporaryAccess(slug, "original");
  access.leavingPage();
  if (type === "expired") vi.advanceTimersByTime(15000);
  const navigation = vi.fn(() => [{ type: type === "expired" ? "reload" : type }]);
  Object.defineProperty(performance, "getEntriesByType", { configurable: true, value: navigation });
  const calls = vi.spyOn(api, "temporary").mockRejectedValue(new ApiError("別タブ", 429, "tabs"));
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  expect(calls).toHaveBeenCalledOnce();
  if (type === "reload") {
    expect(host.textContent).toContain("再接続しています");
    await act(() => vi.advanceTimersByTimeAsync(10999));
    expect(calls).toHaveBeenCalledOnce();
    await act(() => vi.advanceTimersByTimeAsync(1));
  }
  expect(host.textContent).toContain("元のタブで続けてください");
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(calls).toHaveBeenCalledTimes(type === "reload" ? 2 : 1);
  expect(sessionStorage.getItem("dakenbu_temporary_" + slug)).not.toContain("retryAt");
  expect(new TemporaryAccess(slug).reloadRetryDelay()).toBeUndefined();
});

it("stops after one automatic retry if a late heartbeat kept the departed host online", async () => {
  const slug = "b".repeat(22);
  const departed = Date.now();
  new TemporaryAccess(slug, "original").leavingPage();
  Object.defineProperty(performance, "getEntriesByType", { configurable: true, value: () => [{ type: "reload" }] });
  const calls = vi.spyOn(api, "temporary").mockImplementation(async () => {
    // The final heartbeat was sent before reload but reached the server
    // 1.7 seconds later. The old socket is still active at the 11s retry.
    if (Date.now() < departed + 11700) throw new ApiError("別タブ", 429, "tabs");
    return { ticket: "retry", nextHost: "rotated" };
  });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await act(() => vi.advanceTimersByTimeAsync(11000));
  expect(host.textContent).toContain("元のタブで続けてください");
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(calls).toHaveBeenCalledTimes(2);
  await click("接続し直す");
  expect(calls).toHaveBeenCalledTimes(3);
  const view = { owner: true, version: 2, round: null, temporary: { expiresAt: Date.now() + 50000, hasHistory: true } };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  expect(button("一時ルームを終了")).toBeDefined();
});

it("keeps the initial deadline across consecutive reloads while the old host socket expires", async () => {
  const slug = "y".repeat(22);
  new TemporaryAccess(slug, "original").leavingPage();
  Object.defineProperty(performance, "getEntriesByType", { configurable: true, value: () => [{ type: "reload" }] });
  const refusal = new ApiError("別タブ", 429, "tabs");
  const calls = vi.spyOn(api, "temporary").mockRejectedValueOnce(refusal).mockRejectedValueOnce(refusal)
    .mockResolvedValueOnce({ ticket: "reopen", nextHost: "next" });
  const reload = (key: number) => act(async () => root.render(createElement(RoomLivePage, { key, slug, temporary: true })));
  await reload(1);
  await act(() => vi.advanceTimersByTimeAsync(3500));
  await reload(2);
  expect(host.textContent).toContain("再接続しています");
  expect(host.textContent).not.toContain("元のタブ");
  await act(() => vi.advanceTimersByTimeAsync(7499));
  expect(calls).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(calls).toHaveBeenCalledTimes(3);
  const view = { owner: true, version: 2, round: null, temporary: { expiresAt: Date.now() + 50000, hasHistory: true } };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  expect(button("一時ルームを終了")).toBeDefined();
  expect(sessionStorage.getItem("dakenbu_temporary_" + slug)).not.toContain("retryAt");
});

it("rechecks the host and automatically reopens history after a silent socket timeout", async () => {
  const slug = "j".repeat(22);
  new TemporaryAccess(slug, "original");
  const calls = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial", nextHost: "rotated" })
    .mockRejectedValueOnce(new ApiError("主催者の接続を確認してください。", 403, "host-recheck"))
    .mockResolvedValueOnce({ ticket: "retry", nextHost: "next" })
    .mockResolvedValueOnce({ results: [{ ...past(1), participant: false, rows: [] }] });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const view = { owner: true, version: 5, round: null, temporary: { expiresAt: Date.now() + 50000, hasHistory: true } };
  const deliver = () => act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  await deliver();
  await click("このルームの履歴");
  expect(host.textContent).toContain("再接続しています");
  expect(host.textContent).not.toMatch(/まだ見られる履歴|履歴を読み込めません|過去の問題集/);
  expect(calls).toHaveBeenCalledTimes(3);
  await deliver();
  expect(calls.mock.calls.map(call => call[0].split("/").at(-1))).toEqual(["ticket", "history", "ticket", "history"]);
  expect(calls).toHaveBeenLastCalledWith(slug + "/history", expect.objectContaining({ host: "next" }), expect.any(AbortSignal));
  expect(host.textContent).toMatch(/このルームの履歴.*第1回.*過去の問題集/);
});

it("discards the director's open history after another tab takes over during a visibility change", async () => {
  const slug = "v".repeat(22);
  new TemporaryAccess(slug, "original");
  const guest = { owner: false, version: 2, round: null, temporary: { expiresAt: Date.now() + 60000, hasHistory: false } };
  const calls = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "first", nextHost: "rotated" })
    .mockResolvedValueOnce({ results: [{ ...past(1), participant: false }] })
    .mockResolvedValueOnce({ now: Date.now(), view: guest })
    .mockResolvedValueOnce({ ticket: "guest" })
    .mockResolvedValue({ now: Date.now(), view: guest });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
    ...guest, owner: true, version: 1, temporary: { ...guest.temporary, hasHistory: true },
  } }));
  await click("このルームの履歴");
  const item = host.querySelectorAll<HTMLButtonElement>('section[aria-label="全体練習の履歴"] button')[1];
  await act(async () => item.click());
  expect(host.textContent).toContain("佐藤");
  const hidden = vi.spyOn(document, "hidden", "get");
  for (const away of [true, false]) {
    hidden.mockReturnValue(away);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(host.textContent).not.toMatch(/過去の問題集|この回の番付|佐藤/);
  }
  expect(calls.mock.calls.map(c => c[0].split("/").at(-1))).toEqual(["ticket", "history", "status", "ticket"]);
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: guest }));
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(host.textContent).toContain("今回の募集は終了しました。");
  expect(host.textContent).not.toMatch(/過去の問題集|佐藤|このルームの履歴|一時ルームを終了/);
  expect(calls.mock.calls.filter(c => c[0].endsWith("/history"))).toHaveLength(1);
  expect(new TemporaryAccess(slug).proof.host).toBeUndefined();
});

it("ignores a delayed host history refusal after the reader has closed the panel", async () => {
  const slug = "q".repeat(22);
  new TemporaryAccess(slug, "original");
  let fail!: (error: Error) => void;
  const calls = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial", nextHost: "rotated" })
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const view = { owner: true, version: 5, round: null, temporary: { expiresAt: Date.now() + 50000, hasHistory: true } };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  await click("このルームの履歴");
  await click("このルームの履歴");
  expect(calls.mock.calls[1][2]?.aborted).toBe(true);
  await act(async () => fail(new ApiError("確認", 403, "host-recheck")));
  expect(calls).toHaveBeenCalledTimes(2);
  expect(button("一時ルームを終了")).toBeDefined();
  expect(host.textContent).not.toContain("再接続しています");
});

it("warns the host when session storage stops accepting writes during a later rotation", async () => {
  const slug = "l".repeat(22);
  new TemporaryAccess(slug, "original");
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial", nextHost: "rotated" })
    .mockResolvedValueOnce({ ticket: "retry", nextHost: "next" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const view = { owner: true, version: 5, round: null, temporary: { expiresAt: Date.now() + 50000, hasHistory: true } };
  const deliver = () => act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  await deliver();
  expect(host.textContent).not.toContain("権限が失われます");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("disabled"); });
  await act(async () => PageSocket.current.onclose?.({ code: 1006 }));
  await act(() => vi.advanceTimersByTimeAsync(850));
  await deliver();
  expect(host.textContent).toContain("再読み込みすると参加情報や主催者の権限が失われます");
  expect(button("一時ルームを終了")).toBeDefined();
  expect(sessionStorage.getItem("dakenbu_temporary_" + slug)).toBeNull();
  await act(async () => PageSocket.current.deliver({ type: "deleted" }));
});

it("lets a host direct from another tab and release the old seat without taking it over", async () => {
  const slug = "t".repeat(22);
  new TemporaryAccess(slug, "original");
  const calls = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial", nextHost: "rotated" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const roster = ["佐藤", "鈴木", "田中"].map((name, i) => ({ name, ready: i > 0, me: !i, seatVersion: 11 + i }));
  const round = { kind: "lobby" as const, id: "one", title: "日常", packId: "daily", number: 1,
    count: 3, expiresAt: Date.now() + 600000, ready: false, readyCount: 2, roster };
  const view = { owner: true, nickname: "佐藤", temporary: { expiresAt: Date.now() + 3600000, hasHistory: false } };
  const release = () => host.querySelector<HTMLButtonElement>('[aria-label="別のタブの自分を待機から外す"]');
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: { ...view, version: 15,
    round: { ...round, seat: "here", seatVersion: 11, canStart: false } } }));
  expect(release()).toBeNull();
  expect(button("準備OKの人でスタート")?.disabled).toBe(true);
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: { ...view, version: 16,
    round: { ...round, seat: "elsewhere", canStart: true } } }));
  expect(button("準備OKの人でスタート")?.disabled).toBe(false);
  expect(button("このタブに移す")).toBeDefined();
  expect(host.textContent).toContain("準備中の1人は次の回から参加できます");
  calls.mockResolvedValueOnce({ now: Date.now(), view: { ...view, version: 17,
    round: { ...round, count: 2, roster: roster.slice(1), seat: null, canStart: true } } });
  await act(async () => release()!.click());
  expect(calls).toHaveBeenLastCalledWith(slug + "/remove", expect.objectContaining({
    host: "rotated", id: "one", seatVersion: 11,
  }), expect.any(AbortSignal));
  expect(release()).toBeNull();
  expect(button("このタブに移す")).toBeUndefined();
  expect(button("準備OKの人でスタート")?.disabled).toBe(false);
});

it("keeps the host in the current page when session storage is unavailable", async () => {
  const slug = "z".repeat(22);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("unavailable"); });
  new TemporaryAccess(slug, "original");
  const calls = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "original", nextHost: "new" })
    .mockResolvedValueOnce({ results: [past(1)] });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const temporary = { expiresAt: Date.now() + 3600000, hasHistory: false };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
    owner: true, version: 1, temporary, round: { kind: "lobby", id: "one", title: "日常", packId: "daily",
      number: 1, count: 0, expiresAt: Date.now() + 600000, seat: null, ready: false, readyCount: 0, canStart: false },
  } }));
  expect(host.textContent).toContain("再読み込みすると参加情報や主催者の権限が失われます");
  expect(button("準備OKの人でスタート")).toBeDefined();
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
    owner: true, version: 3, round: null, temporary: { ...temporary, hasHistory: true }, result: past(1),
  } }));
  await click("このルームの履歴");
  expect(host.textContent).toMatch(/このルームの履歴.*過去の問題集/);
  expect(calls).toHaveBeenLastCalledWith(slug + "/history", expect.objectContaining({ host: "new" }), expect.any(AbortSignal));
  expect(sessionStorage.length).toBe(0);
  await act(async () => PageSocket.current.deliver({ type: "deleted" }));
  expect(host.textContent).not.toContain("過去の問題集");
  expect(new TemporaryAccess(slug).proof.host).toBeUndefined();
});

it("clears temporary standings, personal best and credentials even without a closing message", async () => {
  const slug = "a".repeat(22);
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "synthetic" })
    .mockResolvedValueOnce({ results: [past(1)] });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true, signedIn: true })));
  await act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: {
      owner: false, nickname: "佐藤", version: 1, round: null, result: past(1),
      temporary: { expiresAt: Date.now() + 2000, hasHistory: true, best: 100 },
    },
  }));
  expect(api.live).not.toHaveBeenCalled();
  expect(api.getRoomPublic).not.toHaveBeenCalled();
  expect(host.querySelector('a[href="/dashboard"]')?.getAttribute("rel")).toBe("noopener noreferrer");
  expect(host.querySelector('a[href^="/login"]')).toBeNull();
  await click("このルームの履歴");
  expect(host.textContent).toMatch(/今回の番付.*佐藤.*自己ベスト.*このルームの履歴.*過去の問題集/);
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(host.textContent).toContain("この一時ルームは終了しました");
  expect(host.textContent).not.toMatch(/佐藤|過去の問題集|自己ベスト|このルームの履歴/);
  expect(sessionStorage.length).toBe(0);
  expect(PageSocket.current.readyState).toBe(3);
});

it("hides temporary results on tab switch and rejects a late history response after closure", async () => {
  const slug = "t".repeat(22);
  let resolve!: (value: object) => void;
  const apiCalls = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "test" })
    .mockImplementationOnce(() => new Promise(done => { resolve = done; }))
    .mockRejectedValueOnce(new ApiError("終了", 410));
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: {
      owner: false, nickname: "佐藤", version: 1, round: null, result: past(1),
      temporary: { expiresAt: Date.now() + 60000, hasHistory: true, best: 100 },
    },
  }));
  await click("このルームの履歴");
  expect(host.textContent).toContain("履歴を読み込み中");
  hidden.mockReturnValue(true);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(host.textContent).not.toMatch(/今回の番付|過去の問題集|自己ベスト|このルームの履歴/);
  expect(apiCalls.mock.calls[1][2]?.aborted).toBe(true);
  hidden.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  await act(async () => resolve({ results: [past(1)] }));
  expect(host.textContent).toContain("この一時ルームは終了しました");
  expect(host.textContent).not.toMatch(/佐藤|過去の問題集|自己ベスト|このルームの履歴/);
  expect(sessionStorage.length).toBe(0);
});

it("shows only a route home if a delayed entry response points to a missing room", async () => {
  vi.mocked(api.getRoomPublic).mockRejectedValueOnce(new ApiError("ルームが見つかりません", 404));
  await visit();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("ルームが見つかりません");
  expect(host.querySelector("header a")?.getAttribute("href")).toBe("/");
  expect(host.textContent).not.toMatch(/通常のルームに戻る|管理者の合図|ログインが終了/);
  expect(host.querySelector("form")).toBeNull();
  await click("再読み込み");
  expect(button("入室する")).toBeDefined();
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it.each([
  [new ApiError("上限", 429, "tabs"), "タブの上限に達しました"],
  [new ApiError("混雑", 429), "接続が混み合っています"],
  [new TypeError("offline"), "自動で再試行しています"],
] as const)("clears an old room lookup failure when retrying the ticket after %s", async (failure, notice) => {
  vi.mocked(api.getRoomPublic).mockRejectedValueOnce(new ApiError("読み込み失敗", 503));
  await visit();
  expect(host.textContent).toContain("読み込み失敗");
  vi.mocked(api.live).mockRejectedValueOnce(failure);
  await click("再読み込み");
  expect(host.textContent).not.toContain("読み込み失敗");
  expect(host.textContent).toContain(notice);
  expect(api.getRoomPublic).toHaveBeenCalledOnce();
  await click("接続し直す");
  expect(button("入室する")).toBeDefined();
  expect(host.textContent).not.toContain(notice);
});

it("does not report a creation after the 12-second client deadline when the server committed late", async () => {
  const previous = location.href;
  history.replaceState(null, "", "/live");
  try {
    vi.stubEnv("ANONYMOUS_USAGE", "1");
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      seen.push(JSON.parse(String(init.body)).event);
      return Response.json({ id: crypto.randomUUID() }, { status: 201 });
    });
    let resolve!: (value: object) => void;
    const create = vi.spyOn(api, "temporary").mockImplementation(() => new Promise(r => { resolve = r; }));
    await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
    await click("一時ルームを作る");
    const signal = create.mock.calls[0][2]!;
    await act(async () => { await vi.advanceTimersByTimeAsync(11_999); });
    expect(signal.aborted).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(signal.aborted).toBe(true);
    await act(async () => resolve({ id: "a".repeat(22), host: crypto.randomUUID(), now: Date.now() }));
    expect(location.pathname).toBe("/live");
    expect(seen).toEqual(["view"]);
    expect(button("一時ルームを作る")?.disabled).toBe(false);
  } finally {
    history.replaceState(null, "", previous);
  }
});

it("does not create an unusable temporary room when WebSocket is unavailable", async () => {
  vi.stubGlobal("WebSocket", undefined);
  const create = vi.spyOn(api, "temporary");
  await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
  expect(host.textContent).toContain("初回も再戦も、作成から60分後までスタートできます。");
  expect(host.textContent).toContain("残り2分を切って始めたときだけ、開始から2分後まで延長します。");
  expect(host.textContent).not.toContain("10分");
  expect(host.textContent).toMatch(/WebSocket.*トップページから一人で練習/);
  expect(button("一時ルームを作る")?.disabled).toBe(true);
  await click("一時ルームを作る");
  expect(create).not.toHaveBeenCalled();
});

it.each(["unsupported", "slow"])("offers the right fallback for a temporary invite (%s)", async problem => {
  if (problem === "unsupported") vi.stubGlobal("WebSocket", undefined);
  const calls = vi.spyOn(api, "temporary").mockRejectedValue(new TypeError("offline"));
  await act(async () => root.render(createElement(RoomLivePage, { slug: "w".repeat(22), temporary: true })));
  await act(() => vi.advanceTimersByTimeAsync(1900));
  expect(calls).toHaveBeenCalledTimes(problem === "unsupported" ? 0 : 3);
  expect(host.textContent).toContain(problem === "unsupported" ? "WebSocket" : "自動で再試行しています");
  expect(host.textContent).toContain("トップページから一人で練習できます");
  expect(host.textContent).not.toContain("通常のルーム");
  expect(host.querySelector("header a")?.getAttribute("href")).toBe("/");
  expect(!!button("接続し直す")).toBe(problem === "slow");
});

it("explains a slow first connection without claiming a disconnect, then recovers automatically", async () => {
  const tickets = vi.mocked(api.live);
  for (let i = 0; i < 3; i++) tickets.mockRejectedValueOnce(new TypeError("offline"));
  await visit();
  expect(host.textContent).toContain("自動で再試行しています");
  expect(host.textContent).not.toMatch(/切れました|時間がかかって|利用できません/);
  await act(() => vi.advanceTimersByTimeAsync(1900));
  expect(tickets).toHaveBeenCalledTimes(3);
  expect(host.textContent).toContain("接続に時間がかかっています");
  expect(host.textContent).toContain("通常のルームでも練習できます");
  expect(host.textContent).not.toMatch(/切れました|利用できません|タブの上限/);
  expect(host.querySelector("header a")?.getAttribute("href")).toBe("/r/lab");
  expect(button("接続し直す")).toBeDefined();
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(button("入室する")).toBeDefined();
  expect(host.textContent).not.toMatch(/接続に時間|再試行|切れました/);
});

it("allows a fresh lookup after a timeout and ignores a stale 404", async () => {
  let fail!: (error: Error) => void;
  vi.mocked(api.getRoomPublic).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  await visit();
  expect(host.textContent).toContain("接続中");
  await act(() => vi.advanceTimersByTimeAsync(8000));
  expect(vi.mocked(api.getRoomPublic).mock.calls[0][1]?.aborted).toBe(true);
  expect(host.textContent).toContain("ルームを読み込めませんでした");
  await click("再読み込み");
  expect(button("入室する")).toBeDefined();
  await act(async () => fail(new ApiError("遅れた応答", 404)));
  expect(button("入室する")).toBeDefined();
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("does not hide an authenticated lobby when its separate public lookup fails", async () => {
  vi.mocked(api.live).mockResolvedValueOnce({ ticket: "synthetic" });
  vi.mocked(api.getRoomPublic).mockRejectedValueOnce(new ApiError("読み込み失敗", 503));
  await visit();
  await act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: { owner: false, nickname: "佐藤", version: 1, round: {
      kind: "lobby", id: "one", title: "英字", packId: "letters", number: 1, count: 0,
      expiresAt: Date.now() + 600000, seat: null, ready: false, readyCount: 0, canStart: false,
    } },
  }));
  expect(api.getRoomPublic).toHaveBeenCalledOnce();
  expect(button("参加して待機")?.disabled).toBe(false);
  expect(host.textContent).not.toMatch(/読み込み失敗|接続中/);
  await act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: { owner: false, nickname: "佐藤", version: 2, round: null },
  }));
  expect(api.getRoomPublic).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("今は募集していません");
  expect(host.textContent).not.toMatch(/読み込み失敗|接続中|再読み込み/);
  vi.mocked(api.live).mockResolvedValueOnce({ results: [past(1)] });
  await click("全体練習の履歴");
  expect(host.textContent).toContain("第1回");
});
