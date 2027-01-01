// @vitest-environment jsdom
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiveResult, LiveServerMessage } from "../../shared/room-live";
import { roomPhrase, validPhrase, type PhraseReply } from "../../shared/temporary-entry";
import { api, ApiError } from "../lib/api";
import RoomLivePage from "./RoomLivePage";
import TemporaryStart from "./TemporaryRoom";
import { rememberCreation, TemporaryAccess } from "./temporary-access";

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
  onopen?: () => void;
  send(_text: string) {}
  close() { this.readyState = 3; }
  deliver(message: LiveServerMessage | PhraseReply) { this.onmessage?.({ data: JSON.stringify(message) }); }
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("WebSocket", PageSocket);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.useFakeTimers();
  vi.spyOn(api, "live").mockRejectedValue(new ApiError("入室してください", 401));
  vi.spyOn(api, "getRoomPublic").mockResolvedValue({ room });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  rememberCreation();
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

it("keeps the host's rematch incomplete while full, pending or offline", async () => {
  const slug = "m".repeat(22);
  new TemporaryAccess(slug, "original");
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const result = past(1);
  const lobby = (version: number, count: number) => act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: {
      owner: true, nickname: "佐藤", result, version,
      temporary: { expiresAt: Date.now() + 3600000, hasHistory: true },
      round: { kind: "lobby", id: "next", number: 2, title: result.title, packId: result.packId, count,
        seat: null, readyCount: count, ready: false, canStart: true, expiresAt: Date.now() + 600000,
        roster: [{ name: "青木", me: false, ready: true, seatVersion: 4 }] },
    },
  }));
  const check = (hint: string) => {
    const bars = host.querySelectorAll('[role="progressbar"]');
    expect(bars).toHaveLength(1);
    expect(bars[0].getAttribute("aria-valuenow")).toBe("0");
    expect(bars[0].getAttribute("aria-valuetext")).toBe("再戦、" + hint);
  };
  await lobby(2, 20);
  check("空き待ち");
  expect(button("次も参加する")?.disabled).toBe(true);
  const full = host.querySelector('header [role="status"]')!;
  const focus = button("外す")!;
  focus.focus();
  await lobby(3, 19);
  expect(full.textContent).toContain("空きが出ました。「次も参加する」を押せます。");
  expect(document.activeElement).toBe(focus);
  check("参加の確認");
  await click("次も参加する");
  check("受付を確認中");
  expect(button("外す")?.disabled).toBe(true);
  expect(button("一時ルームを終了")?.disabled).toBe(true);
  await lobby(4, 20);
  expect(full.textContent).not.toContain("空きが出ました");
  await act(async () => PageSocket.current.deliver({
    type: "error", id: "next", phase: "lobby", version: 4, op: "join", message: "今回は満員です。",
  }));
  expect(host.textContent).toContain("直前に満員になりました。進行は続けられます。");
  expect(host.textContent).not.toContain("今回は満員です");
  expect(button("外す")?.disabled).toBe(false);
  expect(button("一時ルームを終了")?.disabled).toBe(false);
  check("空き待ち");
  await lobby(5, 19);
  expect(host.textContent).not.toContain("満員");
  expect(full.textContent).toContain("空きが出ました");
  await click("次も参加する");
  expect(full.textContent).not.toContain("空きが出ました");
  expect(button("準備OKの人でスタート")?.disabled).toBe(true);
  await act(async () => PageSocket.current.onclose?.({ code: 1006 }));
  check("受付を確認中");
  expect(host.textContent).toContain("待機できたか確認しています");
  expect(host.textContent).not.toContain("今回の番付");
});

it.each(["expired", "disconnected"] as const)("shows the unranked host's registered name after losing a rematch seat (%s)", async reason => {
  const slug = "g".repeat(22);
  new TemporaryAccess(slug, "original");
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "first" }).mockResolvedValueOnce({ ticket: "back" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const result = { ...past(1), receipt: "withdrawn" as const, rows: [] };
  const display = (version: number, count: number) => act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: {
      version, owner: true, nickname: "佐藤", result,
      temporary: { expiresAt: Date.now() + 3600000, hasHistory: true, seatNotice: version > 1 ? reason : undefined },
      round: { kind: "lobby", id: "next", number: 2, title: result.title, packId: result.packId,
        count, readyCount: count, seat: version === 1 ? "here" : null, seatVersion: version === 1 ? 3 : undefined,
        ready: version === 1, canStart: true, expiresAt: Date.now() + 600000, roster: [] },
    },
  }));
  await display(1, 3);
  if (reason === "disconnected") {
    await act(async () => PageSocket.current.onclose?.({ code: 1006 }));
    await click("接続し直す");
  }
  await display(2, 20);
  expect(host.textContent).toContain(reason === "expired" ? "準備が間に合わず" : "接続が切れたため席を解放");
  expect(host.querySelector("#live-again")?.textContent).toContain("登録名　佐藤");
  expect(host.querySelector('input[name="nickname"]')).toBeNull();
  expect(button("次も参加する")?.disabled).toBe(true);
  expect(button("準備OKの人でスタート")?.disabled).toBe(false);
  await display(3, 19);
  expect(host.querySelector("#live-again")?.textContent).toContain("登録名　佐藤");
  const sent = vi.spyOn(PageSocket.current, "send");
  await click("次も参加する");
  expect(sent).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "join", id: "next" }));
});

it.each(["pack", "result"] as const)("does not reopen the host form when the rematch %s changes after a lost seat", async mode => {
  const slug = "l".repeat(22);
  new TemporaryAccess(slug, "original");
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const result = past(1);
  const publish = (version: number) => act(async () => {
    const change = version > 1 && mode === "pack";
    PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
      owner: true, nickname: "佐藤", version, result: version > 1 && mode === "result" ? undefined : result,
      temporary: { expiresAt: Date.now() + 3600000, hasHistory: true, seatNotice: "expired" },
      round: { kind: "lobby", id: change ? "different" : "next", number: 2, count: 0,
        title: change ? "日常" : result.title, packId: change ? "daily" : result.packId, seat: null, readyCount: 0,
        ready: false, canStart: false, expiresAt: Date.now() + 600000, roster: [] },
    } });
  });
  await publish(1);
  expect(button("次も参加する")).toBeDefined();
  const copy = button("招待リンクをコピー")!;
  copy.focus();
  await publish(2);
  expect(button("進行だけに戻る")).toBeUndefined();
  expect(button("自分も打つ")).toBeDefined();
  expect(host.querySelector("header")?.textContent).toContain("登録名　佐藤");
  expect(document.activeElement).toBe(copy);
  await click("自分も打つ");
  expect(host.textContent).toContain("佐藤 さん");
});

it("announces an opening after reconnecting without showing an abandoned rematch on the host's end screen", async () => {
  const slug = "o".repeat(22);
  new TemporaryAccess(slug, "original");
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" }).mockResolvedValueOnce({ ticket: "back" })
    .mockResolvedValueOnce({ closed: true });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const result = past(1);
  const show = (version: number, count: number) => act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
    owner: true, nickname: "佐藤", result, version,
    temporary: { expiresAt: Date.now() + 3600000, hasHistory: true },
    round: { kind: "lobby", id: "next", number: 2, title: result.title, packId: result.packId, count,
      seat: null, readyCount: 0, ready: false, canStart: false, expiresAt: Date.now() + 600000, roster: [] },
  } }));
  await show(3, 20);
  expect(button("次も参加する")?.disabled).toBe(true);
  await act(async () => PageSocket.current.onclose?.({ code: 1006 }));
  expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuetext")).toBe("再戦、接続を確認中");
  await click("接続し直す");
  await show(4, 19);
  expect(button("次も参加する")?.disabled).toBe(false);
  expect(host.textContent).toContain("空きが出ました。「次も参加する」を押せます。");
  await click("一時ルームを終了");
  await click("一時ルームを終了");
  expect(host.textContent).toContain("この一時ルームは終了しました");
  expect(host.querySelector('[role="progressbar"]')).toBeNull();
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

it("settles a two-tab join immediately but keeps a real transfer pending until the seat changes", async () => {
  const slug = "t".repeat(22);
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "original" }).mockResolvedValueOnce({ ticket: "back" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const publish = (version: number, elsewhere: boolean) => act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: { owner: false, version, nickname: elsewhere ? "桜" : undefined,
      temporary: { expiresAt: Date.now() + 3600000, hasHistory: false },
      round: { kind: "lobby", id: "one", title: "日常", packId: "daily", number: 1, count: elsewhere ? 1 : 0,
        expiresAt: Date.now() + 600000, seat: elsewhere ? "elsewhere" : null, seatVersion: elsewhere ? 10 : undefined,
        ready: false, readyCount: 0, canStart: false } },
  }));
  await publish(1, false);
  host.querySelector<HTMLInputElement>('input[name="nickname"]')!.value = "桜";
  await click("参加して待機");
  await publish(2, true);
  expect(button("このタブに移す")?.disabled).toBe(false);
  const bar = () => host.querySelector('[role="progressbar"]')!;
  expect(bar().getAttribute("aria-valuenow")).toBe("1");
  expect(bar().getAttribute("aria-valuetext")).toBe("待機中の席があります、このタブに移せます");
  await click("このタブに移す");
  expect(bar().getAttribute("aria-valuetext")).toContain("移動を確認中");
  await act(async () => PageSocket.current.deliver({
    type: "error", version: 2, id: "one", op: "join", phase: "lobby", message: "前の申込",
  }));
  await publish(4, true);
  expect(button("このタブに移す")?.disabled).toBe(true);
  expect(host.textContent).not.toContain("前の申込");
  await act(async () => PageSocket.current.deliver({
    type: "error", version: 3, id: "one", op: "transfer", phase: "lobby", message: "古い状況",
  }));
  expect(button("このタブに移す")?.disabled).toBe(false);
  expect(host.textContent).not.toContain("古い状況");
  await click("このタブに移す");
  await act(async () => PageSocket.current.onclose?.({ code: 1006 }));
  expect(host.textContent).toContain("待機できたか確認しています");
  await act(() => vi.advanceTimersByTimeAsync(850));
  await publish(5, true);
  expect(host.textContent).toContain("このタブには移せませんでした");
  expect(button("このタブに移す")?.disabled).toBe(false);
  await click("このタブに移す");
  expect(host.textContent).not.toContain("このタブには移せませんでした");
  expect(button("このタブに移す")?.disabled).toBe(true);
});

it.each(["before", "after", "restored"])("keeps the correct pack notice across a stale rejection (%s)", async order => {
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
  const rejectOld = () => PageSocket.current.deliver({
    type: "error", version: 2, id: "two", requestedId: "one", op: "join", phase: "lobby",
    message: "募集内容が変わりました。回と問題集を確認してお申し込みください。",
  });
  await act(async () => {
    if (order === "before") rejectOld();
    PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
      ...view, version: 2, round: { ...view.round, id: "two",
        ...(order === "restored" ? {} : { packId: "academic", title: "論文" }) },
    } });
    if (order !== "before") rejectOld();
  });
  expect(host.textContent).toContain(order === "restored" ? "問題集が「日常」に戻りました。" : "問題集が「論文」に変わりました。");
  expect(host.textContent).toContain("内容を確認して「参加して待機」を押してください。");
  expect(host.textContent).not.toContain("第1回の募集が始まりました");
  expect(host.textContent).not.toContain("募集内容が変わりました。");
  expect(name().value).toBe("さくら");
  expect(sessionStorage.getItem("dakenbu_temporary_" + slug)).not.toContain("さくら");
  await click("参加して待機");
  await act(async () => PageSocket.current.deliver({
    type: "error", version: 2, id: "two", requestedId: "one", op: "join", phase: "lobby",
    message: "古い募集の応答",
  }));
  expect(host.textContent).not.toContain("古い募集の応答");
  expect(button("確認中…")?.disabled).toBe(true);
  await act(async () => PageSocket.current.deliver({ type: "deleted", missedStart: true }));
  expect(host.textContent).toContain("開始されないまま受付を終了しました");
  expect(name()).toBeNull();
});

it.each(["invalid", "outside", "press"] as const)("binds an application only to the active press (%s)", async mode => {
  const slug = "a".repeat(22);
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "original" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const publish = (version: number) => act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: { owner: false, version, temporary: { expiresAt: Date.now() + 3600000, hasHistory: false },
      round: { kind: "lobby", id: String(version), title: "問題集" + version, packId: "p" + version, number: 1, count: 0,
        expiresAt: Date.now() + 600000, seat: null, ready: false, readyCount: 0, canStart: false } },
  }));
  await publish(1);
  const name = host.querySelector<HTMLInputElement>('input[name="nickname"]')!;
  const submit = button("参加して待機")!;
  const sent = vi.spyOn(PageSocket.current, "send");
  submit.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
  if (mode === "outside") document.body.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
  if (mode === "invalid") await click("参加して待機");
  await publish(2);
  name.value = "さくら";
  await click("参加して待機");
  if (mode === "press") {
    expect(host.textContent).toContain("募集内容が変わりました");
    expect(sent).not.toHaveBeenCalled();
    await click("参加して待機");
  }
  expect(sent).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "join", id: "2", nickname: "さくら" }));
});

it("requires a separate leave confirmation for each unanswered application", async () => {
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug: "v".repeat(22), temporary: true })));
  const view = { owner: false, version: 1, temporary: { expiresAt: Date.now() + 3600000, hasHistory: false },
    round: { kind: "lobby" as const, id: "one", title: "日常", packId: "daily", number: 1, count: 0,
      expiresAt: Date.now() + 600000, seat: null, ready: false, readyCount: 0, canStart: false } };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  host.querySelector<HTMLInputElement>('input[name="nickname"]')!.value = "さくら";
  for (let i = 0; i < 2; i++) {
    await click("参加して待機");
    expect(host.textContent).not.toContain("もう一度押すと全体練習に戻ります");
    await click("全体練習に戻る");
    expect(host.textContent).toContain("もう一度押すと全体練習に戻ります");
    await act(async () => PageSocket.current.deliver({ type: "error", version: 1, id: "one",
      op: "join", phase: "lobby", message: "受付できませんでした。" }));
  }
});

it("suggests valid passphrases only to the host creating a numbered room", async () => {
  const prior = location.href;
  history.replaceState({ liveStep: "invite" }, "", "/live");
  try {
    await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
    const field = host.querySelector<HTMLInputElement>('[name="passcode"]')!;
    expect(field.value).toBe("");
    const description = field.getAttribute("aria-describedby")!.split(" ")
      .map(id => document.getElementById(id)!.textContent).join(" ");
    expect(description).toContain("3〜32文字");
    expect(description).toContain("全角・半角の英数字");
    const examples = ["さくら", "打鍵部", "ラボ７", "Lab-24", "ねこ🐾"];
    for (const word of examples) {
      expect(description).toContain(word);
      expect(validPhrase(roomPhrase(word))).toBe(true);
    }
    await act(async () => host.querySelector<HTMLInputElement>('[value="link"]')!.click());
    expect(host.querySelector("#phrase-help")).toBeNull();
    await click("戻る");
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="参加する"]')!.click());
    const help = host.querySelector("#phrase-help")!.textContent;
    expect(help).toContain("全角と半角、英字の大文字と小文字は区別します");
    for (const word of examples) expect(help).not.toContain(word);
  } finally { history.replaceState(null, "", prior); }
});

it.each(["", "1"])("matches the creation notice to the selected protocol and never downgrades on refusal (%s)", async flag => {
  const prior = location.href;
  vi.stubEnv("OFFER_PHRASE_REVEAL", flag);
  const post = vi.spyOn(api, "temporary").mockRejectedValue(new ApiError("送信内容を確認してください。", 400));
  history.replaceState({ liveStep: "invite" }, "", "/live");
  try {
    await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
    const help = host.querySelector("#phrase-help")!.textContent!;
    expect(help.includes("作成後も、募集中は主催者だけが合言葉を見返せます")).toBe(!!flag);
    expect(help.includes("進行画面で「合言葉を表示」")).toBe(!!flag);
    expect(help.includes("再表示は作成から最長60分")).toBe(!!flag);
    expect(help.includes("このルームでは合言葉を再表示できません")).toBe(!flag);
    expect(help.includes("控えてください")).toBe(!flag);
    expect(help.includes("サーバーのメモリ")).toBe(!!flag);
    host.querySelector<HTMLInputElement>('[name="passcode"]')!.value = "　か\u3099っこう　";
    await click("一時ルームを作る");
    expect(post).toHaveBeenCalledTimes(1);
    const create = post.mock.calls[0][1] as { method: string; passcode: string };
    expect(create.method).toBe(flag ? "number-v2" : "number");
    expect(create.passcode === "がっこう").toBe(true);
    expect(button("作成結果を確認する")).toBeUndefined();
    if (flag) expect(host.textContent).toContain("作成できませんでした。時間をおいてもう一度お試しください。");
  } finally { history.replaceState(null, "", prior); }
});

async function hostWithPhrase() {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const slug = "F".repeat(22);
  const value = "<img>  部活🐾";
  new TemporaryAccess(slug, "original");
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "confirmed" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const socket = PageSocket.current;
  const send = vi.spyOn(socket, "send");
  const requests = () => send.mock.calls.map(([frame]) => JSON.parse(frame)).filter(m => m.type === "revealPhrase");
  const deliver = (i: number) => socket.deliver({
    ...requests()[i], type: "phraseRevealed", phrase: value, remainingMs: 9000,
  });
  const initial = { type: "state", supportsPhraseReveal: true, now: Date.now(), view: {
      owner: true, version: 1, temporary: { code: "k7m", expiresAt: Date.now() + 20000, hasHistory: false },
      round: { kind: "lobby", id: "lobby", number: 1, title: "日常", packId: "preset-ja-daily", count: 0,
        seat: null, readyCount: 0, ready: false, canStart: false, expiresAt: Date.now() + 18000 },
    } } as const;
  await act(async () => { socket.onopen!(); socket.deliver(initial); });
  const toggle = button("合言葉を表示")!;
  const text = () => host.querySelector(".live-host-word")?.textContent;
  const checks = () => send.mock.calls.map(([frame]) => JSON.parse(frame)).filter(m => m.type === "ping" && m.check);
  return { toggle, text, value, deliver, socket, requests, initial, checks };
}

it.each(["space", "pointer"])("a %s release after a deadline cannot turn hide or cancel into another request", async input => {
  const { toggle, text, requests, deliver, value, socket } = await hostWithPhrase();
  const start = () => toggle.dispatchEvent(input === "space"
    ? new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })
    : new PointerEvent("pointerdown", { button: 0, pointerId: 1, bubbles: true }));
  const release = () => act(() => { toggle.click(); });
  for (const waiting of [false, true]) {
    act(() => socket.deliver({ type: "pong", sent: performance.now(), now: Date.now() }));
    start();
    release();
    const count = requests().length;
    if (!waiting) act(() => deliver(count - 1));
    act(() => vi.advanceTimersByTime((waiting ? 3000 : 9000) - 1));
    expect(button(waiting ? "取り消す" : "隠す")).toBe(toggle);
    start();
    act(() => vi.advanceTimersByTime(1));
    expect(button("合言葉を表示")).toBe(toggle);
    release();
    expect(requests()).toHaveLength(count);
    expect(text() === "").toBe(true);
  }
  start();
  release();
  expect(requests()).toHaveLength(3);
  start();
  act(() => deliver(2));
  expect(text() === value).toBe(true);
  release();
  expect(text() === "").toBe(true);
});

it.each(["render", "pong", "version", "frame"])("clears on %s before a delayed timer can fire", async first => {
  const { socket, initial, text, checks, deliver, requests } = await hostWithPhrase();
  await click("合言葉を表示");
  act(() => deliver(0));
  expect(!!text()).toBe(true);
  if (first === "version") {
    act(() => socket.deliver({ ...initial, view: { ...initial.view, version: undefined as unknown as number } }));
  } else {
    vi.setSystemTime(Date.now() + 40 * 60000);
    if (first === "render") await click("自分も打つ");
    if (first === "pong") act(() => socket.deliver({ type: "pong", sent: performance.now(), now: initial.now }));
    if (first === "frame") act(() => vi.advanceTimersToNextFrame());
  }
  expect(!text()).toBe(true);
  expect(button("合言葉を表示")).toBeUndefined();
  expect(checks()).toHaveLength(1);
  act(() => socket.deliver({ ...initial, check: checks()[0].check }));
  expect(button("合言葉を表示")).toBeDefined();
  expect(requests()).toHaveLength(1);
});

it.each([2999, 3000])("separates the two socket checks after a slow HTTP return (%i ms)", async delay => {
  const { socket, initial, checks, requests, deliver, text } = await hostWithPhrase();
  await click("合言葉を表示");
  act(() => deliver(0));
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(!text()).toBe(true);
  vi.mocked(api.temporary).mockImplementation(() => new Promise(() => {}));
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  const reply = (index: number) => act(() => {
    socket.deliver({ ...initial, now: Date.now(), check: checks()[index].check });
  });
  advance(2499);
  expect(checks()).toHaveLength(1);
  advance(1);
  expect(checks()).toHaveLength(2);
  expect(checks()[0].check).not.toBe(checks()[1].check);
  reply(1);
  expect(button("自分も打つ")).toBeDefined();
  expect(button("合言葉を表示")).toBeUndefined();
  advance(delay - 2500);
  reply(0);
  if (delay === 3000) {
    expect(button("合言葉を表示")).toBeUndefined();
    advance(2000);
    expect(checks()).toHaveLength(3);
    expect(new Set(checks().map(message => message.check)).size).toBe(3);
    reply(0);
    expect(button("合言葉を表示")).toBeUndefined();
    reply(2);
  }
  expect(button("合言葉を表示")).toBeDefined();
  expect(requests()).toHaveLength(1);
  expect(text() === "").toBe(true);
});

it("restores a cached host page with a fresh connection and no automatic disclosure", async () => {
  const { socket, initial, text, deliver } = await hostWithPhrase();
  await click("合言葉を表示");
  act(() => deliver(0));
  expect(!!text()).toBe(true);
  act(() => { window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); });
  expect(!text()).toBe(true);
  expect(socket.readyState).toBe(3);
  vi.mocked(api.temporary).mockResolvedValueOnce({ ticket: "restored" });
  await act(async () => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  const restored = PageSocket.current;
  expect(restored).not.toBe(socket);
  const send = vi.spyOn(restored, "send");
  act(() => {
    restored.onopen!();
    socket.deliver(initial);
    deliver(0);
  });
  expect(button("合言葉を表示")).toBeUndefined();
  expect(!text()).toBe(true);
  act(() => {
    vi.advanceTimersByTime(1000);
    restored.deliver({ ...initial, now: Date.now() });
  });
  const count = () => send.mock.calls.filter(([frame]) => JSON.parse(frame).type === "revealPhrase").length;
  expect(count()).toBe(0);
  expect(text() === "").toBe(true);
  await click("合言葉を表示");
  expect(count()).toBe(1);
});

it("keeps the word out of React text, live regions and the page cache and cancels delayed replies", async () => {
  const { toggle, text, value, deliver, requests } = await hostWithPhrase();
  expect(requests()).toHaveLength(0);
  toggle.focus();
  await click("合言葉を表示");
  await click("取り消す");
  await click("合言葉を表示");
  act(() => deliver(0));
  expect(text() === "").toBe(true);
  expect(button("取り消す")).toBe(toggle);
  act(() => deliver(1));
  expect(text() === value).toBe(true);
  expect(host.querySelector(".live-host-word img")).toBeNull();
  expect([...host.querySelectorAll('[role="status"], [aria-live], button')].some(el => el.textContent?.includes(value))).toBe(false);
  expect(button("隠す")).toBe(toggle);
  const escape = new KeyboardEvent("keydown", { key: "Escape", isComposing: true, cancelable: true, bubbles: true });
  act(() => { toggle.dispatchEvent(escape); });
  expect(escape.defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(toggle);
  expect(toggle.getAttribute("aria-disabled")).toBe("true");
  await click("合言葉を表示");
  expect(requests()).toHaveLength(2);
  act(() => vi.advanceTimersByTime(1000));
  const repeat = new KeyboardEvent("keydown", { key: "Enter", repeat: true, cancelable: true, bubbles: true });
  toggle.dispatchEvent(repeat);
  expect(repeat.defaultPrevented).toBe(true);
  await click("合言葉を表示");
  act(() => deliver(2));
  expect(text() === value).toBe(true);
  act(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    expect(text() === "").toBe(true);
  });
  expect(JSON.stringify([localStorage, sessionStorage, history.state, location.href]).includes(value)).toBe(false);
});

it.each([["k7m", 1, "k7m"], ["k7m", 0, ""], ["k7m", -1, ""], ["0il", 1, ""]] as const)(
  "only restores the verified code on its own step before expiry (%s, %i)", async (liveCode, remaining, expected) => {
    const url = location.href;
    history.replaceState({ liveStep: "check", liveCode, liveUntil: Date.now() + remaining }, "", "/live");
    try {
      await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
      expect(host.querySelector<HTMLInputElement>('input[name="code"]')?.value).toBe(expected);
      expect(host.querySelector<HTMLInputElement>('input[name="passcode"]')?.value).toBe("");
      await click("戻る");
      await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="参加する"]')!.click());
      expect(host.querySelector<HTMLInputElement>('input[name="code"]')?.value).toBe("");
    } finally { history.replaceState(null, "", url); }
  });

it("goes back to the chooser when returning from a room with no previous entry step", async () => {
  const url = location.href;
  history.replaceState({ liveStep: "check" }, "", "/live");
  try {
    await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
    await click("戻る");
    expect(document.activeElement?.textContent).toBe("一時ルームで全体練習");
    expect(location.pathname).toBe("/live");
  } finally { history.replaceState(null, "", url); }
});

it("keeps one host name form and blocks start only while the seat request is unresolved", async () => {
  const slug = "j".repeat(22);
  new TemporaryAccess(slug, "original");
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const round = { kind: "lobby" as const, id: "one", title: "日常", packId: "daily", number: 1, count: 2,
    expiresAt: Date.now() + 600000, seat: null, ready: false, readyCount: 2, canStart: true, roster: [] };
  const view = { owner: true, version: 1, temporary: { code: "k7m", expiresAt: Date.now() + 3600000, hasHistory: false }, round };
  const start = () => button("準備OKの人でスタート")!;
  const field = () => host.querySelector<HTMLInputElement>('input[name="nickname"]')!;
  const bars = () => Array.from(host.querySelectorAll('[role=progressbar]'), bar =>
    [bar.getAttribute("aria-valuenow"), bar.getAttribute("aria-valuemax")]);
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  expect(bars()).toEqual([["3", "3"]]);
  expect(start().disabled).toBe(false);
  await click("自分も打つ");
  expect(bars()).toEqual([["0", "1"]]);
  expect(start().disabled).toBe(false);
  const original = field();
  original.value = "かとう";
  original.focus();
  original.setSelectionRange(1, 2);
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(),
    view: { ...view, version: 2, round: { ...round, count: 20 } } }));
  expect(field()).toBe(original);
  expect([field().selectionStart, field().selectionEnd]).toEqual([1, 2]);
  expect(submitDisabled()).toBe(true);
  expect(start().disabled).toBe(false);
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: { ...view, version: 3 } }));
  expect(submitDisabled()).toBe(false);
  await click("参加して待機");
  expect(start().disabled).toBe(true);
  // A broadcast with a larger headcount is not an acknowledgement.
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(),
    view: { ...view, version: 4, round: { ...round, count: 3 } } }));
  expect(start().disabled).toBe(true);
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(),
    view: { ...view, nickname: "かとう", version: 5,
      round: { ...round, count: 3, seat: "here", ready: true, readyCount: 3, seatVersion: 4 } } }));
  expect(start().disabled).toBe(false);
  expect(bars()).toEqual([["1", "1"]]);
  expect(field()).toBeNull();
  function submitDisabled() { return button("参加して待機")?.disabled; }
});

it.each(["start", "collection"] as const)("closes the host draft while keeping the last round visible at %s", async stage => {
  const slug = "d".repeat(22);
  new TemporaryAccess(slug, "original");
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const round = { kind: "lobby" as const, id: "one", title: "日常", packId: "daily", number: 1, count: 2,
    expiresAt: Date.now() + 65000, seat: null, ready: false, readyCount: 2, canStart: true, roster: [] };
  const temporary = { expiresAt: Date.now() + 120000, hasHistory: false };
  const view = { owner: true, version: 1, temporary, round };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  await click("自分も打つ");
  const name = () => host.querySelector<HTMLInputElement>('input[name="nickname"]');
  name()!.value = "未送信";
  const game = { ...round, kind: "game" as const, participant: false, canPlay: false,
    startsAt: Date.now() + 4000, endsAt: Date.now() + 64000 };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(),
    view: { ...view, version: 2, temporary: { ...temporary, closed: stage === "start" }, round: game } }));
  if (stage === "collection") {
    expect(name()?.value).toBe("未送信");
    expect(button("参加して待機")?.disabled).toBe(true);
    await act(async () => PageSocket.current.deliver({ type: "state", now: game.endsAt,
      view: { ...view, version: 3, temporary: { ...temporary, closed: true }, round: { ...game, received: 1 } } }));
    expect(host.textContent).toContain("集計中");
  }
  expect(host.querySelector(".live-watch")).not.toBeNull();
  expect(name()).toBeNull();
  expect(host.textContent).toContain("このルームの参加受付は終了しました");
  expect(host.textContent).not.toMatch(/次の募集|待機を受け付けました|招待できます/);
  const bars = host.querySelectorAll('[role="progressbar"]');
  expect(bars).toHaveLength(1);
  expect(bars[0].getAttribute("aria-valuenow")).toBe("0");
  expect(bars[0].getAttribute("aria-valuemax")).toBe("1");
  expect(button("全体練習に戻る")).toBeUndefined();
  await click("進行だけに戻る");
  expect(host.querySelector(".live-watch")).not.toBeNull();
  expect(host.textContent).not.toContain("このルームの参加受付は終了しました");
});

it("preserves the participant's draft through a start and waits for an explicit new-round submission", async () => {
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug: "m".repeat(22), temporary: true })));
  const round = { kind: "lobby" as const, id: "one", title: "日常", packId: "daily", number: 1, count: 2,
    expiresAt: Date.now() + 600000, seat: null, ready: false, readyCount: 2, canStart: false };
  const view = { owner: false, version: 1, temporary: { expiresAt: Date.now() + 3600000, hasHistory: false }, round };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  const input = host.querySelector<HTMLInputElement>('input[name="nickname"]')!;
  input.value = "たなか";
  input.focus();
  input.setSelectionRange(1, 2);
  const game = { ...round, kind: "game" as const, participant: false, canPlay: false,
    startsAt: Date.now() + 4000, endsAt: Date.now() + 64000 };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(),
    view: { ...view, version: 2, round: game } }));
  expect(host.querySelector(".live-stage")).toBeNull();
  expect(button("参加して待機")?.disabled).toBe(true);
  expect(host.textContent).toContain("今回は始まっています");
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now() + 66000,
    view: { ...view, version: 3, round: { ...round, id: "two", number: 2, count: 0 } } }));
  expect(document.activeElement).toBe(input);
  expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(["たなか", 1, 2]);
  expect(button("参加して待機")?.disabled).toBe(false);
  expect(host.textContent).toContain("第2回の募集が始まりました");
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
  if (!nickname) expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuetext")).toBe("参加の確認、受付終了");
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

it.each([true, false])("keeps the missed-start reason when HTTP beats the socket (host %s)", async owner => {
  const slug = (owner ? "k" : "c").repeat(22);
  if (owner) new TemporaryAccess(slug, "host");
  const now = Date.now();
  const requests = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" })
    .mockRejectedValueOnce(new ApiError("終了しました", 410, "missed-start"));
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await act(async () => PageSocket.current.deliver({ type: "state", now, view: {
    owner, version: 2, temporary: { expiresAt: now + 121000, closesAt: now + 1000, hasHistory: false },
    round: { kind: "lobby", id: "one", title: "日常", packId: "daily", number: 1, count: 0,
      expiresAt: now + 1000, seat: null, ready: false, readyCount: 0, canStart: false },
  } }));
  await act(async () => vi.advanceTimersByTimeAsync(1200));
  expect(requests.mock.calls[1][0]).toBe(slug + "/status");
  expect(host.textContent).toContain("開始されないまま受付を終了しました");
  expect(host.querySelector("input")).toBeNull();
});

it.each(["guest", "host", "canceled", "director", "seated", "returning", "pending"] as const)(
  "keeps only interrupted applications at the rematch cutoff (%s)", async role => {
    const slug = "t".repeat(22);
    const owner = ["host", "canceled", "director", "pending"].includes(role);
    const now = Date.now();
    const cutoff = now + 34000;
    const closesAt = cutoff + 20000;
    const temporary = { expiresAt: cutoff + 120000, closesAt, hasHistory: true };
    const player = !owner || role === "pending";
    const result = { ...past(1), revealedAt: now, participant: player };
    const viewer = { owner, nickname: player ? "佐藤" : undefined, result };
    if (owner) new TemporaryAccess(slug, "original");
    else {
      const access = new TemporaryAccess(slug);
      access.grant({ id: slug, guest: "2".repeat(32), now, expiresAt: temporary.expiresAt }, "number", now);
      access.recordApplication(true);
    }
    vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
    await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
    const bars = () => Array.from(host.querySelectorAll('[role="progressbar"]'), bar =>
      [Number(bar.getAttribute("aria-valuenow")), Number(bar.getAttribute("aria-valuemax"))]);
    if (role !== "returning") {
      await act(async () => PageSocket.current.deliver({ type: "state", now, view: {
        ...viewer, version: 1, temporary,
        round: { kind: "lobby", id: "next", number: 2, title: result.title, packId: result.packId,
          count: 1, expiresAt: cutoff, seat: role === "seated" ? "here" : null, seatVersion: 2,
          ready: role === "seated", readyCount: 1, canStart: false, roster: [] },
      } }));
      if (role === "host" || role === "canceled") {
        await click("自分も打つ");
        host.querySelector<HTMLInputElement>('input[name="nickname"]')!.focus();
        if (role === "canceled") await click("進行だけに戻る");
      }
      if (role === "pending") await click("次も参加する");
      if (role === "guest") host.querySelector<HTMLAnchorElement>("header a")!.focus();
      if (role === "guest") expect(bars()).toEqual([[2, 3]]);
      if (role === "host" || role === "pending") expect(bars()).toEqual([[0, 1]]);
    }
    const expected = role === "guest" ? [[2, 3]] : role === "host" || role === "pending" ? [[0, 1]] : [];
    for (const version of [2, 3]) {
      await act(async () => PageSocket.current.deliver({ type: "state", now: cutoff + version - 1, view: {
        ...viewer, version, round: null, temporary: { ...temporary, expiresAt: closesAt, closed: true, missedStart: true },
      } }));
      expect(host.textContent).toContain("開始されないまま受付を終了しました");
      expect(button("このルームの履歴")).toBeDefined();
      expect(host.querySelector('input[name="nickname"]')).toBeNull();
      expect(bars()).toEqual(expected);
      if (role === "host") expect(document.activeElement).toBe(host.querySelector('h2[role="status"]'));
      if (role === "guest") expect(document.activeElement).toBe(host.querySelector("header a"));
    }
    await act(async () => PageSocket.current.deliver({ type: "deleted" }));
    expect(host.textContent).toContain("この一時ルームは終了しました");
    expect(button("このルームの履歴")).toBeUndefined();
    expect(bars()).toEqual(expected);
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

it.each([
  { type: "reload", elapsed: 0, refusalDelay: 0, retry: true },
  { type: "reload", elapsed: 0, refusalDelay: 1000, retry: true },
  { type: "reload", elapsed: 10999, refusalDelay: 0, retry: true },
  { type: "reload", elapsed: 11000, refusalDelay: 0, retry: false },
  { type: "navigate", elapsed: 0, refusalDelay: 0, retry: false },
  { type: "back_forward", elapsed: 0, refusalDelay: 0, retry: false },
])("allows only one retry for a departed host on $type after $elapsed ms (first refusal after $refusalDelay ms)", async scenario => {
  const { type, elapsed, refusalDelay, retry } = scenario;
  const slug = "k".repeat(22);
  const storageKey = "dakenbu_temporary_" + slug;
  const access = new TemporaryAccess(slug, "original");
  const retryAt = Date.now() + 11000;
  access.leavingPage();
  // A fresh document inherits the tab's storage, but not its in-memory permission.
  access.requireHostConfirmation();
  expect(JSON.parse(sessionStorage.getItem(storageKey)!)).toMatchObject({ host: "original", retryAt });
  vi.advanceTimersByTime(elapsed);
  const navigation = vi.fn(() => [{ type }]);
  Object.defineProperty(performance, "getEntriesByType", { configurable: true, value: navigation });
  const refusal = new ApiError("別タブ", 429, "tabs");
  const calls = vi.spyOn(api, "temporary").mockRejectedValue(refusal);
  if (refusalDelay) {
    calls.mockImplementationOnce(() => new Promise((_, reject) => {
      setTimeout(() => reject(refusal), refusalDelay);
    }));
  }
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  expect(calls).toHaveBeenCalledTimes(retry ? 1 : 0);
  if (retry) {
    expect(calls).toHaveBeenCalledWith(slug + "/ticket", expect.objectContaining({ host: "original" }), expect.any(AbortSignal));
    if (refusalDelay) {
      expect(host.textContent).not.toContain("再接続しています");
      await act(() => vi.advanceTimersByTimeAsync(refusalDelay));
    }
    expect(host.textContent).toContain("再接続しています");
    await act(() => vi.advanceTimersByTimeAsync(retryAt - Date.now() - 1));
    expect(calls).toHaveBeenCalledOnce();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(calls).toHaveBeenCalledTimes(2);
    expect(calls).toHaveBeenLastCalledWith(slug + "/ticket", expect.objectContaining({ host: "original" }), expect.any(AbortSignal));
  }
  expect(host.textContent).toContain("元のタブで続けてください");
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(calls).toHaveBeenCalledTimes(retry ? 2 : 0);
  const saved = JSON.parse(sessionStorage.getItem(storageKey)!);
  expect(saved).toMatchObject({ guest: access.proof.guest, host: "original" });
  expect(saved).not.toHaveProperty("retryAt");
  expect(new TemporaryAccess(slug).reloadRetryDelay()).toBeUndefined();
});

it("allows the authenticated host to reload during an outage but never extends the retry window", async () => {
  const slug = "q".repeat(22);
  new TemporaryAccess(slug, "host");
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial", nextHost: "rotated" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await act(async () => {
    PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
      owner: true, version: 1, round: null, temporary: { expiresAt: Date.now() + 60000, hasHistory: false },
    } });
    PageSocket.current.onclose?.({ code: 1006 });
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
  });
  Object.defineProperty(performance, "getEntriesByType", { configurable: true, value: () => [{ type: "reload" }] });
  const reloading = new TemporaryAccess(slug);
  expect(reloading.reloadRetryDelay()).toBe(11000);
  vi.setSystemTime(Date.now() + 1000);
  reloading.leavingPage();
  expect(reloading.reloadRetryDelay()).toBe(10000);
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

it.each(["expired", "disconnected"] as const)("restores host confirmation after the first seat is lost (%s)", async reason => {
  const slug = "y".repeat(22);
  new TemporaryAccess(slug, "original");
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const publish = (version: number, count: number) => act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: {
      version, owner: true, nickname: "佐藤",
      temporary: { expiresAt: Date.now() + 3600000, hasHistory: false, seatNotice: version === 1 ? undefined : reason },
      round: { kind: "lobby", id: "first", number: 1, title: "日常", packId: "daily", count, readyCount: count,
        seat: version === 1 ? "here" : null, seatVersion: version === 1 ? 5 : undefined, ready: version === 1,
        canStart: true, expiresAt: Date.now() + 600000, roster: [] },
    },
  }));
  await publish(1, 3);
  await publish(2, 20);
  expect(host.textContent).toContain("佐藤 さん");
  expect(host.textContent).toContain("空き待ち");
  expect(button("参加して待機")?.disabled).toBe(true);
  expect(button("準備OKの人でスタート")?.disabled).toBe(false);
  expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("0");
  await publish(3, 19);
  expect(button("参加して待機")?.disabled).toBe(false);
  await click("進行だけに戻る");
  await publish(4, 18);
  expect(button("参加して待機")).toBeUndefined();
  expect(button("自分も打つ")).toBeDefined();
  expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("3");
});

it("does not mistake a former director for a guest partway through entry", async () => {
  const slug = "g".repeat(22);
  new TemporaryAccess(slug, "old");
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "guest" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const temporary = { expiresAt: Date.now() + 90000, hasHistory: false, hostingElsewhere: true };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
    version: 1, owner: false, temporary,
    round: { kind: "lobby", id: "one", title: "日常", packId: "daily", number: 1, count: 0,
      expiresAt: Date.now() + 50000, seat: null, ready: false, readyCount: 0, canStart: false },
  } }));
  expect(host.textContent).toContain("別のタブで進行中です");
  expect(host.querySelector('[role="progressbar"]')).toBeNull();
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
    version: 2, owner: false, temporary: { ...temporary, closed: true }, round: null,
  } }));
  expect(host.textContent).toContain("参加受付は終了しました");
  expect(host.querySelector('[role="progressbar"]')).toBeNull();
  await act(async () => PageSocket.current.deliver({ type: "deleted" }));
  expect(host.querySelector('[role="progressbar"]')).toBeNull();
});

it.each(["disconnected", "expired", "removed", "unready"] as const)("explains both a lost seat and the start (%s)", async notice => {
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "guest" });
  await act(async () => root.render(createElement(RoomLivePage, { slug: "j".repeat(22), temporary: true })));
  const now = Date.now();
  await act(async () => PageSocket.current.deliver({ type: "state", now, view: {
    owner: false, nickname: "たなか", version: 1,
    temporary: { expiresAt: now + 3600000, hasHistory: false, seatNotice: notice },
    round: { kind: "game", id: "in-progress", number: 1, title: "日常", packId: "daily", count: 2,
      startsAt: now, endsAt: now + 60000, participant: false, canPlay: false },
  } }));
  expect(host.textContent).toContain(notice === "unready" ? "準備が終わる前に始まりました。" : "今回は始まっています。");
  expect(host.textContent).toContain("次の募集が始まると");
  if (notice === "unready") expect(host.textContent).not.toContain("今回は始まっています。");
  else expect(host.textContent).toMatch(/解放しました|取り消しました/);
});

it("keeps a non-playing temporary director's board free of personal play instructions", async () => {
  const slug = "p".repeat(22);
  new TemporaryAccess(slug, "director");
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const now = Date.now();
  await act(async () => PageSocket.current.deliver({ type: "state", now, view: {
    owner: true, version: 1, temporary: { expiresAt: now + 3600000, hasHistory: false },
    round: { kind: "game", id: "game", number: 1, title: "日常", packId: "daily", count: 2,
      startsAt: now - 2000, endsAt: now + 58000, participant: false, canPlay: false },
  } }));
  expect(host.textContent).toContain("練習中");
  expect(host.textContent).not.toMatch(/参加したタブ|打鍵を再開|結果発表をお待ち/);
});

it.each([false, true])("guides a second tab only while the original can still play (host %s)", async owner => {
  const slug = "k".repeat(22);
  if (owner) new TemporaryAccess(slug, "host");
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const now = Date.now();
  const show = (version: number) => act(async () => PageSocket.current.deliver({
    type: "state", now, view: {
      version, owner, nickname: "たなか", temporary: { expiresAt: now + 3600000, hasHistory: false },
      round: { kind: "game", id: "in-progress", number: 1, title: "日常", packId: "daily", count: 2,
        startsAt: now - 5000, endsAt: now + 55000, participant: true, canPlay: false,
        playingElsewhere: version === 1, receipt: version === 3 ? "withdrawn" : undefined },
    },
  }));
  await show(1);
  expect(host.textContent).toContain("参加したタブに戻ってください");
  await show(2);
  expect(host.textContent).not.toContain("参加したタブに戻ってください");
  expect(host.textContent).toContain("結果発表をお待ちください");
  await show(3);
  expect(host.textContent).toContain("今回は棄権しました");
  expect(host.textContent).not.toContain("結果発表をお待ちください");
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
  const release = () => host.querySelector<HTMLButtonElement>('[aria-label="自分の待機を取り消す"]');
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: { ...view, version: 15,
    round: { ...round, seat: "here", seatVersion: 11, canStart: false } } }));
  expect(release()).toBeNull();
  expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuemax")).toBe("1");
  expect(button("準備OKの人でスタート")?.disabled).toBe(true);
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: { ...view, version: 16,
    round: { ...round, seat: "elsewhere", canStart: false } } }));
  expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuemax")).toBe("3");
  expect(button("準備OKの人でスタート")?.disabled).toBe(true);
  expect(button("このタブに移す")).toBeDefined();
  expect(button("席を外して進行だけにする")).toBeDefined();
  calls.mockResolvedValueOnce({ now: Date.now(), view: { ...view, version: 17, temporary: { ...view.temporary, seatNotice: "released" },
    round: { ...round, count: 2, roster: roster.slice(1), seat: null, canStart: true } } });
  await act(async () => release()!.click());
  expect(calls).toHaveBeenLastCalledWith(slug + "/remove", expect.objectContaining({
    host: "rotated", id: "one", seatVersion: 11,
  }), expect.any(AbortSignal));
  expect(release()).toBeNull();
  expect(button("このタブに移す")).toBeUndefined();
  expect(button("準備OKの人でスタート")?.disabled).toBe(false);
  expect(host.textContent).toContain("自分の席を外しました。");
  await click("自分も打つ");
  expect(host.textContent).not.toContain("自分の席を外しました。");
  await click("参加して待機");
  await act(async () => PageSocket.current.deliver({ type: "error", id: round.id, version: 17, op: "join",
    phase: "lobby", message: "申込エラー" }));
  const alert = (selector: string) => host.querySelector(selector + ' [role="alert"]')?.textContent;
  expect(alert("form")).toBe("申込エラー");
  expect(alert(".live-stage")).toBeUndefined();
  calls.mockRejectedValueOnce(new ApiError("開始エラー", 409)).mockRejectedValueOnce(new Error());
  await click("準備OKの人でスタート");
  expect(alert("form")).toBeUndefined();
  expect(alert(".live-stage")).toBe("開始エラー");
});

it("stops a director starting during cancellation and keeps the controls until the seat is gone", async () => {
  const slug = "k".repeat(22);
  new TemporaryAccess(slug, "original");
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const display = (version: number, here: boolean) => act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: {
      owner: true, nickname: "田中", version, temporary: { expiresAt: Date.now() + 3600000, hasHistory: false },
      round: { kind: "lobby", id: "one", title: "日常", packId: "daily", number: 1, expiresAt: Date.now() + 600000,
        count: here ? 3 : 2, seat: here ? "here" : null, seatVersion: here ? 4 : undefined, ready: here,
        readyCount: here ? 3 : 2, canStart: true, roster: [] },
    },
  }));
  await display(1, true);
  await click("待機をやめる");
  await display(2, true);
  expect(host.textContent).toContain("待機の取り消しを確認しています…");
  expect(button("待機をやめる")?.disabled).toBe(true);
  expect(button("準備OKの人でスタート")?.disabled).toBe(true);
  await display(3, false);
  expect(host.textContent).not.toContain("待機の取り消しを確認しています…");
  expect(button("自分も打つ")?.disabled).toBe(false);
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
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="一時ルームを作る"]')!.click());
    await click("招待方法へ");
    await act(async () => host.querySelector<HTMLInputElement>('[value="link"]')!.click());
    await click("一時ルームを作る");
    const signal = create.mock.calls[0][2]!;
    await act(async () => { await vi.advanceTimersByTimeAsync(11_999); });
    expect(signal.aborted).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(signal.aborted).toBe(true);
    await act(async () => resolve({ id: "a".repeat(22), host: crypto.randomUUID(), now: Date.now() }));
    expect(location.pathname).toBe("/live");
    expect(seen).toEqual(["view"]);
    expect(button("一時ルームを作る")).toBeUndefined();
    expect(button("作成結果を確認する")?.disabled).toBe(false);
  } finally {
    history.replaceState(null, "", previous);
  }
});

it.each([
  ["number", "部屋番号＋合言葉"],
  ["link-phrase", "招待リンク＋合言葉"],
  ["link", "招待リンクだけ"],
] as const)("keeps the host's choice from creation to the lobby (%s)", async (choice, label) => {
  const previous = location.href;
  history.replaceState({ liveStep: "invite" }, "", "/live");
  const id = "m".repeat(22);
  const code = choice === "link" ? undefined : "k7m";
  const expiresAt = Date.now() + 3600000;
  vi.stubEnv("OFFER_PHRASE_REVEAL", "");
  const post = vi.spyOn(api, "temporary").mockResolvedValueOnce({
    id, host: crypto.randomUUID(), guest: "a".repeat(32), code, expiresAt, now: Date.now(),
  }).mockResolvedValueOnce({ ticket: "created" });
  try {
    await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
    const choices = Array.from(host.querySelectorAll<HTMLInputElement>('input[name="method"]'));
    expect(choices.map(input => input.checked)).toEqual([true, false, false]);
    const field = () => host.querySelector<HTMLInputElement>('[name="passcode"]');
    const input = field()!;
    input.value = "もみじ";
    await act(async () => choices.find(r => r.getAttribute("aria-label") === label)!.click());
    expect(field()).toBe(code ? input : null);
    expect(host.querySelector('input[name="method"]:checked')?.getAttribute("value")).toBe(choice);
    await click("一時ルームを作る");
    const body = JSON.parse(JSON.stringify(post.mock.calls[0][1]));
    expect(body.method).toBe(code ? "number" : "link");
    if (code) expect(body.passcode).toBe("もみじ");
    else expect(body).not.toHaveProperty("passcode");
    expect(JSON.stringify(sessionStorage)).not.toContain("もみじ");
    expect(location.pathname).toBe("/live/" + id);
    await act(async () => root.render(createElement(RoomLivePage, { slug: id, temporary: true })));
    await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
      version: 1, owner: true, temporary: { code, expiresAt, hasHistory: false },
      round: { kind: "lobby", id: "first", number: 1, title: "日常", packId: "preset-ja-daily",
        count: 0, readyCount: 0, seat: null, ready: false, canStart: false, expiresAt, roster: [] },
    } }));
    const share = host.querySelector('[aria-label="参加者に伝えるもの"]')!;
    expect(share.textContent).toContain(label);
    expect(share.querySelector("[data-room-code]")?.textContent).toBe(code);
    expect(share.querySelector("button")?.textContent).toBe("招待リンクをコピー");
    expect(share.textContent).not.toContain("もみじ");
    expect(share.textContent).toContain(!code ? "合言葉なし" : choice === "number" ?
      "リンクでも同じ合言葉が必要です" : "リンクとは別に合言葉を伝えてください");
  } finally { history.replaceState(null, "", previous); }
});

it("does not create an unusable temporary room when WebSocket is unavailable", async () => {
  vi.stubGlobal("WebSocket", undefined);
  const create = vi.spyOn(api, "temporary");
  await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
  expect(host.textContent).toContain("初回も再戦も、作成から60分後までスタートできます。");
  expect(host.textContent).toContain("残り2分を切って始めたときだけ、開始から2分後まで延長します。");
  expect(host.textContent).toContain("募集中に主催者との通信が2分間途絶えると、一時ルームは終了します。");
  expect(host.textContent).not.toContain("10分");
  expect(host.textContent).toMatch(/WebSocket.*トップページから一人で練習/);
  expect(button("一時ルームを作る")).toBeUndefined();
  for (const label of ["参加する", "一時ルームを作る"]) {
    const choice = host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
    expect(choice.disabled).toBe(true);
    await act(async () => choice.click());
  }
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
  expect(host.querySelector('a[href="/live"]')?.textContent).toContain("全体練習に戻る");
  expect(host.querySelector('[role="progressbar"]')).toBeNull();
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

it("requires an explicit host handover when a new document starts with only copied storage", async () => {
  const slug = "c".repeat(22);
  sessionStorage.setItem("dakenbu_temporary_" + slug, JSON.stringify({
    host: "copied", guest: "1".repeat(32), until: Date.now() + 50000,
  }));
  const calls = vi.spyOn(api, "temporary").mockResolvedValue({ ticket: "new", nextHost: "fresh" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  expect(host.textContent).toContain("元のタブで続けてください");
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(calls).not.toHaveBeenCalled();
  await click("接続し直す");
  expect(calls).toHaveBeenCalledExactlyOnceWith(slug + "/ticket", expect.objectContaining({ host: "copied" }), expect.any(AbortSignal));
});

it.each(["rejected", "lost"] as const)("does not auto-retry a failed handover in a copied tab (%s)", async mode => {
  const slug = ("copy-" + mode).padEnd(22, "a");
  sessionStorage.setItem("dakenbu_temporary_" + slug, JSON.stringify({
    host: "copied", guest: "1".repeat(32), until: Date.now() + 80000,
  }));
  const calls = vi.spyOn(api, "temporary")
    .mockRejectedValueOnce(mode === "rejected" ? new ApiError("別のタブ", 429, "tabs") : new TypeError("offline"))
    .mockResolvedValueOnce({ ticket: "confirmed", nextHost: "new" })
    .mockResolvedValueOnce({ ticket: "later", nextHost: "next" });
  const open = () => act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await open();
  expect(calls).not.toHaveBeenCalled();
  await click("接続し直す");
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(calls).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("元のタブで続けてください");
  await act(async () => root.render(null));
  await open();
  expect(calls).toHaveBeenCalledOnce();
  await click("接続し直す");
  expect(calls).toHaveBeenCalledTimes(2);
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
    owner: true, round: null, version: 1, temporary: { hasHistory: false, expiresAt: Date.now() + 50000 },
  } }));
  await act(async () => root.render(null));
  await open();
  expect(calls).toHaveBeenCalledTimes(3);
  expect(calls.mock.calls[2][1]).toMatchObject({ host: "new" });
});

it("discards a successful reply between Back and the browser's delayed popstate", async () => {
  const prior = location.href;
  history.replaceState({ liveStep: "check", liveParent: "choice" }, "", "/live");
  const previous = vi.spyOn(history, "back").mockImplementation(() => {});
  try {
    let resolve!: (value: object) => void;
    const enter = vi.spyOn(api, "temporary").mockReturnValueOnce(new Promise(done => { resolve = done; }));
    await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
    host.querySelector<HTMLInputElement>('input[name="code"]')!.value = "k7m";
    host.querySelector<HTMLInputElement>('input[name="passcode"]')!.value = "さくら";
    await click("部屋を確認する");
    await click("戻る");
    expect(previous).toHaveBeenCalledOnce();
    expect(enter.mock.calls[0][2]?.aborted).toBe(true);
    const id = "w".repeat(22);
    await act(async () => resolve({ id, guest: "2".repeat(32), now: Date.now(), expiresAt: Date.now() + 60000 }));
    expect(location.pathname).toBe("/live");
    expect(TemporaryAccess.hasAdmission(id)).toBe(false);
  } finally { history.replaceState(null, "", prior); }
});

it.each(["draft", "sent", "host"] as const)("handles Back before the initial snapshot in StrictMode (%s)", async state => {
  const slug = state[0].repeat(22);
  const access = new TemporaryAccess(slug, state === "host" ? "original" : undefined);
  if (state !== "host") {
    access.grant({ id: slug, guest: "1".repeat(32), now: Date.now(), expiresAt: Date.now() + 90000 }, "number", Date.now());
    access.recordApplication(state === "sent");
  }
  vi.spyOn(api, "temporary").mockImplementation(() => new Promise(() => {}));
  await act(async () => root.render(createElement(StrictMode, null, createElement(RoomLivePage, { slug, temporary: true }))));
  const saved = () => sessionStorage.getItem("dakenbu_temporary_" + slug);
  expect(saved()).not.toBeNull();
  if (state === "draft") {
    const steps = host.querySelector('[role="progressbar"]')!;
    expect(steps.getAttribute("aria-valuenow")).toBe("2");
    expect(steps.getAttribute("aria-valuetext")).toBe("参加の確認、接続を確認中");
    expect(host.textContent).toContain("全体練習に戻る");
  }
  await act(async () => root.render(null));
  expect(saved() === null).toBe(state === "draft");
});

it("forgets a verified number when leaving the draft before applying", async () => {
  const slug = "d".repeat(22);
  const access = new TemporaryAccess(slug);
  access.grant({ id: slug, guest: "1".repeat(32), now: Date.now(), expiresAt: Date.now() + 90000 }, "number", Date.now());
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
    owner: false, version: 1, temporary: { expiresAt: Date.now() + 90000, hasHistory: false },
    round: { kind: "lobby", id: "one", title: "日常", packId: "daily", number: 1, count: 0,
      expiresAt: Date.now() + 50000, seat: null, ready: false, readyCount: 0, canStart: false },
  } }));
  expect(host.querySelector('input[name="nickname"]')).not.toBeNull();
  await act(async () => root.render(null));
  expect(sessionStorage.getItem("dakenbu_temporary_" + slug)).toBeNull();
});

it.each(["retry", "gone"] as const)("does not guess the number of steps for an unchecked invitation (%s)", async mode => {
  const slug = "g".repeat(22);
  vi.spyOn(api, "temporary").mockRejectedValueOnce(mode === "gone" ? new ApiError("終了", 410) : new Error("offline"))
    .mockRejectedValueOnce(new ApiError("要確認", 401, "passcode"));
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  expect(host.textContent).toContain("全体練習に戻る");
  expect(host.querySelector('[role="progressbar"]')).toBeNull();
  if (mode === "gone") expect(host.textContent).toContain("この招待リンクは使えません");
  else {
    await click("接続し直す");
    expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuemax")).toBe("2");
    expect(host.querySelector('input[name="passcode"]')).not.toBeNull();
  }
});

it.each(["number", "passcode", "link"] as const)("retains verified progress when the room ends before signup (%s)", async route => {
  const slug = "r".repeat(22);
  const total = route === "number" ? 3 : route === "passcode" ? 2 : 1;
  if (route !== "link") {
    new TemporaryAccess(slug).grant({ id: slug, guest: "2".repeat(32), now: Date.now(), expiresAt: Date.now() + 90000 },
      route, Date.now());
  }
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const progress = () => Array.from(host.querySelectorAll('[role="progressbar"]'),
    bar => [Number(bar.getAttribute("aria-valuenow")), Number(bar.getAttribute("aria-valuemax"))]);
  expect(progress()).toEqual(route === "link" ? [] : [[total - 1, total]]);
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
    owner: false, version: 1, temporary: { expiresAt: Date.now() + 90000, hasHistory: false },
    round: { kind: "lobby", id: "one", title: "日常", packId: "daily", number: 1, count: 0,
      expiresAt: Date.now() + 50000, seat: null, ready: false, readyCount: 0, canStart: false },
  } }));
  expect(progress()).toEqual([[total - 1, total]]);
  await act(async () => PageSocket.current.deliver({ type: "deleted" }));
  expect(progress()).toEqual([[total - 1, total]]);
  expect(host.textContent).toContain("ルーム終了");
});

it("distinguishes a stale invitation from the end of recruitment", async () => {
  const slug = "i".repeat(22);
  vi.spyOn(api, "temporary").mockRejectedValueOnce(new ApiError("要確認", 401, "passcode"))
    .mockRejectedValueOnce(new ApiError("終了", 410));
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  host.querySelector<HTMLInputElement>('input[name="passcode"]')!.value = "さくら";
  await click("部屋を確認する");
  expect(host.textContent).toContain("この招待リンクは使えません");
  expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuetext")).toBe("合言葉、ルーム終了");
});

it.each([true, false])("only resumes an actual application after the final start (returning %s)", async returning => {
  const prior = location.href;
  history.replaceState({ liveStep: "check" }, "", "/live");
  try {
    const id = (returning ? "r" : "s").repeat(22);
    const guest = "2".repeat(32);
    const access = new TemporaryAccess(id);
    access.grant({ id, guest, now: Date.now(), expiresAt: Date.now() + 90000 }, "number", Date.now());
    if (returning) access.recordApplication(true);
    vi.spyOn(api, "temporary").mockResolvedValueOnce({ id, availability: "closed" });
    await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
    host.querySelector<HTMLInputElement>('input[name="code"]')!.value = "k7m";
    host.querySelector<HTMLInputElement>('input[name="passcode"]')!.value = "さくら";
    await click("部屋を確認する");
    if (returning) {
      expect(location.pathname).toBe("/live/" + id);
      expect(new TemporaryAccess(id).proof.guest).toBe(guest);
    } else {
      expect(location.pathname).toBe("/live");
      expect(host.textContent).toContain("参加受付は終了しました");
      expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("1");
      expect(TemporaryAccess.hasAdmission(id)).toBe(false);
      await click("全体練習に戻る");
      expect(host.querySelector('[aria-label="参加する"]')).not.toBeNull();
      expect(host.querySelector('[aria-label="一時ルームを作る"]')).not.toBeNull();
    }
  } finally { history.replaceState(null, "", prior); }
});

it.each(["full", "offline"] as const)("suppresses an obsolete prompt to join after a pack change (%s)", async mode => {
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug: "v".repeat(22), temporary: true })));
  const display = (version: number, title: string, count: number) => act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: {
      version, owner: false, temporary: { expiresAt: Date.now() + 3600000, hasHistory: false },
      round: { kind: "lobby", id: title, number: 1, title, packId: title, count, readyCount: 0, ready: false,
        canStart: false, seat: null, expiresAt: Date.now() + 600000 },
    },
  }));
  await display(1, "日常", 0);
  const field = host.querySelector<HTMLInputElement>('input[name="nickname"]')!;
  field.value = "　 ";
  await display(2, "論文", 0);
  expect(host.textContent).toContain("「参加して待機」を押してください");
  if (mode === "offline") await act(async () => PageSocket.current.onclose?.({ code: 1006 }));
  else await display(3, "論文", 20);
  expect(host.textContent).not.toContain("「参加して待機」を押してください");
  expect(host.textContent).toContain(mode === "full" ? "今回は満員です" : "再接続しています");
  expect(button("参加して待機")?.disabled).toBe(true);
  if (mode === "full") {
    await display(4, "論文", 19);
    expect(host.textContent).toContain("空きが出ました。名前を入力できます。");
    expect(host.textContent).not.toContain("「参加して待機」を押してください");
    expect(field.isConnected).toBe(true);
  }
});

it.each(["reconnect", "hidden"] as const)("announces both recruitment and pack changes even when already full (%s)", async mode => {
  const apiCall = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  await act(async () => root.render(createElement(RoomLivePage, { slug: "b".repeat(22), temporary: true })));
  const state = (version: number, count: number) => ({
    type: "state" as const, now: Date.now(), view: {
      version, owner: false, temporary: { expiresAt: Date.now() + 3600000, hasHistory: false },
      round: { kind: "lobby" as const, id: version === 1 ? "one" : "two", number: version === 1 ? 1 : 2,
        packId: version === 1 ? "daily" : "academic", title: version === 1 ? "日常" : "論文",
        count, readyCount: count, ready: false, canStart: false, seat: null, expiresAt: Date.now() + 600000 },
    },
  });
  const display = (version: number, count: number) => act(async () => PageSocket.current.deliver(state(version, count)));
  await display(1, 0);
  const field = host.querySelector<HTMLInputElement>('input[name="nickname"]')!;
  field.value = "さくら";
  if (mode === "reconnect") {
    apiCall.mockResolvedValueOnce({ ticket: "retry" });
    await act(async () => PageSocket.current.onclose?.({ code: 1006 }));
    await click("接続し直す");
    await display(3, 20);
  } else {
    hidden.mockReturnValue(true);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await display(2, 0);
    await display(3, 20);
    apiCall.mockResolvedValueOnce(state(3, 20));
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  }
  expect(host.textContent?.match(/今回は満員です/g)).toHaveLength(1);
  expect(host.textContent).toContain("問題集が「論文」に変わりました");
  expect(host.textContent).toContain("第2回の募集が始まりました");
  expect(host.textContent).not.toContain("「参加して待機」を押して");
  expect(button("参加して待機")?.disabled).toBe(true);
  await display(4, 19);
  expect(host.textContent).toContain("空きが出ました。「参加して待機」を押せます。");
  expect(host.textContent).not.toContain("満員");
  expect(field.isConnected && field.value).toBe("さくら");
});

it("distinguishes the earlier recruitment deadline from the later end of a read-only room", async () => {
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug: "h".repeat(22), temporary: true })));
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
    owner: false, version: 4, round: null,
    temporary: { expiresAt: Date.now() + 30000, hasHistory: false, closed: true, missedStart: true },
  } }));
  expect(host.textContent).toContain("開始されないまま受付を終了しました");
  expect(host.textContent).toContain("主催者の方へ");
  await act(async () => PageSocket.current.deliver({ type: "deleted" }));
  expect(host.textContent).toContain("この一時ルームは終了しました");
  expect(host.textContent).not.toContain("開始されないまま受付を終了しました");
});

it("does not announce a pack change when a reconnect skips a whole game on the same pack", async () => {
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug: "b".repeat(22), temporary: true })));
  const display = (number: number, packId: string, version = number) => act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: {
      version, owner: false, temporary: { expiresAt: Date.now() + 3600000, hasHistory: false },
      round: { kind: "lobby", id: String(version), number, title: packId, packId, count: 0, readyCount: 0, ready: false,
        canStart: false, seat: null, expiresAt: Date.now() + 600000 },
    },
  }));
  await display(1, "日常");
  await display(2, "日常");
  expect(host.textContent).toContain("第2回の募集が始まりました");
  expect(host.textContent).not.toContain("問題集が");
  await display(3, "論文");
  expect(host.textContent).toContain("第3回の募集が始まりました");
  expect(host.textContent).toContain("問題集が「論文」に変わりました");
  await display(3, "日常", 4);
  expect(host.textContent).not.toContain("第3回の募集が始まりました");
  expect(host.textContent).toContain("問題集が「日常」に変わりました");
});

it("keeps change notices consistent with a restored rematch and its expiry", async () => {
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug: "k".repeat(22), temporary: true })));
  const result = past(1);
  const display = (version: number, count = 0) => act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: {
      version, owner: false, nickname: "佐藤", result: version === 6 ? undefined : result,
      temporary: { expiresAt: Date.now() + 3600000, hasHistory: true },
      round: { kind: "lobby", id: String(Math.min(version, 3)), number: 2,
        title: version === 2 ? "論文" : result.title, packId: version === 2 ? "academic" : result.packId,
        count, readyCount: count, ready: false, canStart: false, seat: null, expiresAt: Date.now() + 900000 },
    },
  }));
  await display(1);
  await display(2);
  expect(button("参加して待機")).toBeDefined();
  await display(3);
  expect(host.textContent).toContain("問題集が「過去の問題集」に変わりました");
  expect(host.textContent).not.toContain("「参加して待機」");
  expect(button("次も参加する")).toBeDefined();
  await display(4, 20);
  await display(5, 19);
  expect(host.textContent).toContain("空きが出ました。「次も参加する」を押せます。");
  await display(6, 19);
  expect(button("参加して待機")).toBeDefined();
  expect(host.textContent).not.toContain("「次も参加する」");
});

it("uses a credential rotated in this tab before reconnecting a cached host page", async () => {
  const slug = "z".repeat(22);
  const access = new TemporaryAccess(slug, "first");
  const calls = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" })
    .mockResolvedValueOnce({ ticket: "fresh", nextHost: "after" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const lobby = () => act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
    owner: true, version: 1, temporary: { expiresAt: Date.now() + 90000, hasHistory: false },
    round: { kind: "lobby", id: "one", title: "日常", packId: "daily", number: 1, count: 0,
      expiresAt: Date.now() + 50000, seat: null, ready: false, readyCount: 0, canStart: false },
  } }));
  await lobby();
  act(() => { window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); });
  const otherPage = new TemporaryAccess(slug);
  otherPage.stage({ ticket: "rotated", nextHost: "second" });
  otherPage.confirm(true);
  await act(async () => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  expect(calls.mock.calls[1][1]).toMatchObject({ host: "second", guest: access.proof.guest });
  await lobby();
  expect(new TemporaryAccess(slug).proof.host).toBe("after");
});

it("refreshes host and creation options after returning from the page cache", async () => {
  const prior = location.href;
  history.replaceState({ liveStep: "choice" }, "", "/live");
  try {
    rememberCreation("5".repeat(32));
    await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
    expect(button("作成結果を確認する")).toBeDefined();
    expect(host.querySelector<HTMLButtonElement>('[aria-label="一時ルームを作る"]')?.disabled).toBe(true);
    const newer = "n".repeat(22);
    const older = "u".repeat(22);
    new TemporaryAccess(newer, "first", { expiresAt: Date.now() + 90000, now: Date.now() });
    new TemporaryAccess(older, "second", { expiresAt: Date.now() + 30000, now: Date.now() });
    sessionStorage.removeItem("dakenbu_live_receipt");
    await act(async () => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
    expect(button("作成結果を確認する")).toBeUndefined();
    expect(host.querySelector<HTMLButtonElement>('[aria-label="一時ルームを作る"]')?.disabled).toBe(false);
    await click("進行中のルームに戻る");
    expect(location.pathname).toBe("/live/" + newer);
  } finally { history.replaceState(null, "", prior); }
});

it.each(["ended", "absent", "expired"] as const)("returns a chooser receipt to pack selection (%s)", async outcome => {
  const prior = location.href;
  history.replaceState({ liveStep: "choice" }, "", "/live");
  try {
    rememberCreation("3".repeat(32));
    const calls = vi.spyOn(api, "temporary").mockResolvedValueOnce(outcome === "ended" ? { ended: true } : { absent: true });
    await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
    if (outcome === "expired") rememberCreation();
    await click("作成結果を確認する");
    if (outcome !== "expired") {
      expect(history.state).toMatchObject({ liveStep: "recover", liveParent: "choice" });
      expect(button("一時ルームを作る")).toBeUndefined();
      await click("作成結果を確認する");
      expect(host.textContent).toContain(outcome === "ended" ? "一時ルームはすでに終了しました" : "進行中のルームはありません");
    }
    expect(calls.mock.calls.map(([op]) => op)).toEqual(outcome === "expired" ? [] : ["recover"]);
    expect(history.state).toMatchObject({ liveStep: "pack", liveParent: "choice" });
    expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("1");
    expect(document.activeElement?.textContent).toBe("問題集を選ぶ");
    expect(button("一時ルームを作る")).toBeUndefined();
    const packs = Array.from(host.querySelectorAll<HTMLInputElement>('input[name="pack"]'));
    expect(packs.map(p => p.checked)).toEqual([true, false, false]);
    await act(async () => packs[1]!.click());
    expect(packs.map(p => p.checked)).toEqual([false, true, false]);
    expect(history.state).toMatchObject({ liveStep: "pack", livePack: "preset-ja-academic" });
    await click("招待方法へ");
    expect(host.textContent).toContain("論文・レポート");
    expect(history.state).toMatchObject({ liveStep: "invite", livePack: "preset-ja-academic", liveParent: "pack" });
    expect(host.querySelector<HTMLInputElement>('[name="passcode"]')?.value).toBe("");
  } finally { history.replaceState(null, "", prior); }
});

it.each([false, true])("only checks the initial creation when the page cache restores a pending form (ended %s)", async ended => {
  const prior = location.href;
  history.replaceState(null, "", "/live");
  try {
    const create = vi.spyOn(api, "temporary").mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(ended ? { ended: true } : { absent: true });
    await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="一時ルームを作る"]')!.click());
    expect(document.activeElement?.textContent).toBe("問題集を選ぶ");
    await click("招待方法へ");
    expect(document.activeElement?.textContent).toBe("参加者に何を伝えますか？");
    const passcode = host.querySelector<HTMLInputElement>('[name="passcode"]')!;
    expect(passcode.type).toBe("password");
    expect(host.textContent).toContain("日本語を入力するには「表示」を押してください");
    await click("表示");
    expect(passcode.type).toBe("text");
    passcode.value = "さくら";
    await click("隠す");
    expect(passcode.type).toBe("password");
    expect(passcode.value).toBe("さくら");
    await click("一時ルームを作る");
    await act(async () => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(create.mock.calls[0][2]?.aborted).toBe(true);
    expect(button("一時ルームを作る")).toBeUndefined();
    expect(host.querySelector('input[name="passcode"]')).toBeNull();
    await click("作成結果を確認する");
    expect(create.mock.calls.map(([op]) => op)).toEqual(["create", "recover"]);
    expect(host.textContent).toContain(ended ? "一時ルームはすでに終了しました" : "進行中のルームはありません");
    expect(sessionStorage.getItem("dakenbu_live_receipt")).toBeNull();
    expect(create.mock.calls[1][1]).toEqual({ key: (create.mock.calls[0][1] as { key: string }).key });
    expect(button("一時ルームを作る")?.disabled).toBe(false);
  } finally { history.replaceState(null, "", prior); }
});

it("retires the actual remove button with its seat even if another person takes the same row", async () => {
  const slug = "x".repeat(22);
  new TemporaryAccess(slug, "original");
  const calls = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "t" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  const roster = ["青木", "田中", "佐藤"].map((name, i) => ({ name, ready: true, me: false, seatVersion: i + 4 }));
  const publish = (version: number, rows: typeof roster) => act(async () => PageSocket.current.deliver({
    type: "state", now: Date.now(), view: {
      version, owner: true, temporary: { expiresAt: Date.now() + 3600000, hasHistory: false },
      round: { kind: "lobby", id: "active", number: 1, title: "日常", packId: "daily", count: rows.length,
        readyCount: rows.length, ready: false, canStart: true, seat: null, roster: rows, expiresAt: Date.now() + 600000 },
    },
  }));
  await publish(1, roster);
  const remove = (name: string) => host.querySelector<HTMLButtonElement>('[aria-label="' + name + 'を待機から外す"]')!;
  const pressed = remove("田中");
  const last = remove("佐藤");
  pressed.focus();
  pressed.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
  await publish(2, [roster[0], roster[2]]);
  expect(pressed.isConnected).toBe(false);
  expect(remove("佐藤")).toBe(last);
  pressed.click();
  expect(calls).toHaveBeenCalledTimes(1);
});

it.each([true, false])("announces the closed entry in place of the focused name only (editing %s)", async editing => {
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "original" });
  await act(async () => root.render(createElement(RoomLivePage, { slug: "c".repeat(22), temporary: true })));
  const round = { kind: "lobby" as const, id: "one", title: "日常", packId: "daily", number: 1, count: 2,
    expiresAt: Date.now() + 60000, seat: null, ready: false, readyCount: 2, canStart: false };
  const temporary = { expiresAt: Date.now() + 120000, hasHistory: false };
  const view = { owner: false, version: 1, round, temporary };
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view }));
  const link = host.querySelector<HTMLAnchorElement>("header a")!;
  host.querySelector<HTMLInputElement>('input[name="nickname"]')!.focus();
  if (!editing) link.focus();
  await act(async () => PageSocket.current.deliver({ type: "state", now: Date.now(), view: {
    ...view, version: 2, temporary: { ...temporary, closed: true },
    round: { ...round, kind: "game", participant: false, canPlay: false, startsAt: Date.now(), endsAt: Date.now() + 60000 },
  } }));
  if (editing) expect(document.activeElement?.textContent).toBe("このルームの参加受付は終了しました。");
  else expect(document.activeElement).toBe(link);
});

it.each(["director", "withdrawn", "elsewhere", "newcomer"] as const)(
  "shows only previously released history outside the active final board (%s)", async role => {
    const owner = role === "director";
    const slug = "u".repeat(22);
    if (owner) new TemporaryAccess(slug, "original");
    const result = past(1);
    const apiCall = vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" })
      .mockResolvedValue({ results: [result] });
    await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
    const now = Date.now();
    const temporary = { expiresAt: now + 120000, hasHistory: role !== "newcomer" };
    const info = { number: 2, id: "two", title: "日常", packId: "daily", count: 2 };
    const game = { ...info, kind: "game" as const, participant: !owner, canPlay: false,
      startsAt: now + 4000, endsAt: now + 64000 };
    const history = () => host.querySelector('section[aria-label="全体練習の履歴"]');
    const show = (version: number, round: typeof game & { receipt?: "withdrawn" }) =>
      act(async () => PageSocket.current.deliver({ type: "state", now, view: {
        version, owner, nickname: "佐藤", round, temporary: { ...temporary, closed: true },
      } }));
    await act(async () => PageSocket.current.deliver({ type: "state", now, view: {
      owner, version: 1, temporary, nickname: "佐藤",
      round: { ...info, kind: "lobby", seat: null, ready: false, readyCount: 2,
        expiresAt: now + 20000, canStart: owner },
    } }));
    if (temporary.hasHistory) {
      await click("このルームの履歴");
      expect(history()?.textContent).toContain("第1回");
    } else expect(history()).toBeNull();
    if (role === "withdrawn" || role === "newcomer") {
      // Still waiting for the order. Absence of a local run alone does not
      // make this a spectator page.
      await show(2, { ...game, canPlay: true });
      expect(history()).toBeNull();
      await show(3, { ...game, receipt: "withdrawn" });
    } else await show(2, game);
    if (temporary.hasHistory) {
      expect(button("このルームの履歴")?.getAttribute("aria-expanded")).toBe("true");
      expect(history()?.textContent).toContain("第1回");
      expect(history()?.textContent).not.toContain("第2回");
    } else {
      expect(history()).toBeNull();
      expect(apiCall).toHaveBeenCalledTimes(1);
    }
    await act(async () => PageSocket.current.onclose?.({ code: 1006 }));
    expect(history()).toBeNull();
    expect(host.textContent).not.toContain(result.title);
  });

it("shows only the returning guest's available history during a final round they skipped", async () => {
  vi.spyOn(api, "temporary").mockResolvedValueOnce({ ticket: "initial" }).mockResolvedValueOnce({ results: [past(1)] });
  await act(async () => root.render(createElement(RoomLivePage, { slug: "f".repeat(22), temporary: true })));
  const round = { kind: "game" as const, number: 2, id: "two", title: "日常", packId: "daily", count: 5,
    participant: false, canPlay: false, startsAt: Date.now(), endsAt: Date.now() + 60000 };
  for (const version of [1, 2]) {
    await act(async () => PageSocket.current.deliver({
      type: "state", now: Date.now(), view: { version, owner: false, round,
        temporary: { closed: true, expiresAt: Date.now() + 120000, hasHistory: version === 2 } },
    }));
    expect(host.textContent).toContain("参加受付は終了しました");
    expect(host.querySelector('input[name="nickname"]')).toBeNull();
    expect(!!button("このルームの履歴")).toBe(version === 2);
  }
  await click("このルームの履歴");
  expect(host.textContent).toContain("第1回");
  await act(async () => PageSocket.current.deliver({ type: "deleted" }));
  expect(host.textContent).not.toContain("第1回");
});

it.each([false, true])("ログイン終了時にメニューで使える操作だけを案内する（ログイン中 %s）", async initial => {
  vi.mocked(api.live).mockRejectedValue(new ApiError("ログインが終了しました。", 401, "signed-out"));
  for (const signedIn of [initial, !initial]) {
    await act(async () => root.render(createElement(RoomLivePage, { slug: room.slug, signedIn })));
    const notice = host.querySelector('[role="alert"]')!;
    expect(notice.textContent).toContain("全体練習の接続を閉じました");
    expect(notice.textContent?.includes("ログアウト")).toBe(signedIn);
    expect(!!notice.querySelector('a[href="/login"]')).toBe(!signedIn);
    expect(button("入室する")).toBeUndefined();
    expect(button("再読み込み")).toBeUndefined();
    expect(button("接続し直す")).toBeUndefined();
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(api.live).toHaveBeenCalledOnce();
  }
});
