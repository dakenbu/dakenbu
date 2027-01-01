// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, api } from "../lib/api";
import { RoomPlayPage } from "./RoomPlayPage";

const packs = ["甲", "乙"].map(id => ({
  id, roomId: null, title: id + "の問題集", description: "", visibility: "preset" as const,
  isActive: true, wordCount: 1, createdAt: 0,
}));
const pack = (i: number) => ({
  pack: packs[i], words: [{ id: packs[i].id, display: i ? "北" : "南", reading: i ? "きた" : "みなみ" }],
});
let root: Root;
let host: HTMLDivElement;
const button = (label: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes(label));
const click = (label: string) => act(async () => { button(label)!.click(); });
function expectNoOpening() {
  expect(host.textContent).not.toMatch(/おはようございます|こんにちは|ohayou|konnichi|南|北/);
  expect(host.querySelector(".tracking-wider")).toBeNull();
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-19T10:59:59+09:00"));
  localStorage.setItem("dakenbu_member_lab", JSON.stringify({ anonymousToken: "member", nickname: "部員" }));
  vi.spyOn(api, "getRoomPublic").mockResolvedValue({ room: {
    id: "lab", slug: "lab", name: "研究室", hasPasscode: false, packs, weeklyTotalKeys: 0, memberCount: 1,
  } });
  vi.spyOn(api, "joinRoom").mockResolvedValue({
    member: { id: "me", nickname: "部員", linkedUserId: null, training: {
      bestGrade: 1, bestDan: 1, passes: [{ examId: "test1", guided: true }, { examId: "dan1", guided: false }],
      notification: null,
    } },
    anonymousToken: "member",
  });
  vi.spyOn(api, "getPackWords").mockResolvedValueOnce(pack(0)).mockResolvedValue(pack(1));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => { root.render(createElement(RoomPlayPage, { slug: "lab" })); });
  expect(button("で開始")?.disabled).toBe(false);
  expectNoOpening();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.removeItem("dakenbu_member_lab");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("shows the highest dan ahead of the grade on the room's training link", () => {
  const link = host.querySelector('a[href^="/r/lab/training"]');
  expect(link?.textContent).toContain("腕前 初段");
  expect(link?.textContent).not.toContain("1級");
});

it("keeps the greeting across the JST boundary but reveals it and the selected pack only at the signal", async () => {
  vi.spyOn(api, "startSession").mockResolvedValue({ sessionId: "first", startedAt: 0 });
  vi.advanceTimersByTime(1000);
  await click("で開始");
  for (const seconds of [3, 2, 1]) {
    expect(host.textContent).toContain(`開始まで${seconds}秒`);
    expectNoOpening();
    act(() => { vi.advanceTimersByTime(seconds === 1 ? 999 : 1000); });
  }
  expectNoOpening();
  act(() => { vi.advanceTimersByTime(1); });
  expect(host.textContent).toContain("おはようございます");
  expect(host.querySelector(".tracking-wider")?.textContent).toBe("ohayougozaimasu");
  expect(host.textContent).toContain("南");
});

it("keeps a delayed start for the previous pack out of the current score", async () => {
  let finish!: (value: { sessionId: string; startedAt: number }) => void;
  vi.spyOn(api, "startSession").mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ sessionId: "second", startedAt: 0 });
  const submit = vi.spyOn(api, "submitScore").mockImplementation(() => new Promise(() => {}));
  await click("で開始");
  expect(host.textContent).toContain("準備中");
  expectNoOpening();
  await click("乙の問題集");
  expectNoOpening();
  await click("で開始");
  await act(async () => { finish({ sessionId: "first", startedAt: 0 }); });
  expectNoOpening();
  act(() => { vi.advanceTimersByTime(3000); });
  act(() => {
    for (const key of "ohayougozaimasukita") window.dispatchEvent(new KeyboardEvent("keydown", { key }));
    vi.advanceTimersByTime(60_000);
  });
  expect(submit).toHaveBeenCalledOnce();
  expect(submit.mock.calls[0][1]).toMatchObject({ sessionId: "second", durationMs: 60_000, correctKeys: "ohayougozaimasukita".length,
    completedWords: 2, wordLogs: [{ wordId: "room-greeting:morning", completedAtMs: 0 }, { wordId: "乙" }] });
  expect(button("甲の問題集")?.disabled).toBe(true);
});

it("keeps the new pack ready when an old start succeeds before the next attempt", async () => {
  let finish!: (value: { sessionId: string; startedAt: number }) => void;
  vi.spyOn(api, "startSession").mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await click("で開始");
  await click("乙の問題集");
  await act(async () => { finish({ sessionId: "first", startedAt: 0 }); });
  expect(button("甲の問題集")?.disabled).toBe(false);
  expect(button("乙の問題集")?.disabled).toBe(false);
  expect(button("で開始")?.disabled).toBe(false);
  expectNoOpening();
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("ignores a delayed start error from a previous pack", async () => {
  let fail!: (error: Error) => void;
  vi.spyOn(api, "startSession").mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
    .mockResolvedValueOnce({ sessionId: "second", startedAt: 0 });
  await click("で開始");
  await click("乙の問題集");
  await click("で開始");
  await act(async () => { fail(new Error("offline")); });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(button("終了")).toBeTruthy();
});

it("removes stale words on load failure and retries when the pack is selected again", async () => {
  vi.mocked(api.getPackWords).mockRejectedValueOnce(new Error("offline"));
  vi.advanceTimersByTime(1000);
  await click("乙の問題集");
  expect(host.textContent).not.toContain("おはようございます");
  expect(button("で開始")).toBeUndefined();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("読み込めませんでした");
  await click("乙の問題集");
  expectNoOpening();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  vi.spyOn(api, "startSession").mockResolvedValue({ sessionId: "retry", startedAt: 0 });
  await click("で開始");
  expectNoOpening();
  act(() => { vi.advanceTimersByTime(3000); });
  expect(host.textContent).toContain("こんにちは");
  expect(host.textContent).toContain("北");
});

it.each(["offline", "empty"])("shows a failed start and permits a fresh attempt (%s)", async failure => {
  const start = vi.spyOn(api, "startSession");
  if (failure === "offline") start.mockRejectedValueOnce(new Error("offline"));
  else start.mockResolvedValueOnce({ sessionId: "", startedAt: 0 });
  start.mockResolvedValueOnce({ sessionId: "retry", startedAt: 0 });
  await click("で開始");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("開始できませんでした");
  expectNoOpening();
  await click("で開始");
  expectNoOpening();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(button("終了")).toBeTruthy();
});

async function finishRun() {
  vi.spyOn(api, "startSession").mockResolvedValue({ sessionId: "run", startedAt: 0 });
  await click("で開始");
  act(() => { vi.advanceTimersByTime(3000); });
  await act(async () => {
    for (const key of "ohayougozaimasuminami") window.dispatchEvent(new KeyboardEvent("keydown", { key }));
    vi.advanceTimersByTime(60_000);
  });
}

const storedScore: Awaited<ReturnType<typeof api.submitScore>> = {
  result: {
    id: "record", score: 210, rankGrade: "D", keysPerSec: 0.35, wpm: 4, accuracy: 100,
    correctKeys: 21, missKeys: 0, completedWords: 2, weeklyRank: 3, allTimeRank: 4, isPersonalBest: true,
    personalBestDiff: null, isNewWeeklyLeader: false, notifiedReason: "初記録",
  },
};

it.each([
  new TypeError("offline"),
  new ApiError("エラーが発生しました (502)", 502, "response_unreadable"),
])("keeps the local score after a lost or unreadable response (%s) and retries only on request", async error => {
  const send = vi.spyOn(api, "submitScore").mockRejectedValueOnce(error).mockResolvedValue(storedScore);
  await finishRun();
  expect(send).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("スコアの登録を確認できませんでした。期限内なら同じ内容で再送できます。");
  expect(host.textContent).toContain("画面を離れると再送できません");
  expect(host.textContent).toContain("この記録票は端末で計算したものです");
  expect(host.textContent).not.toContain("エラーが発生しました");
  expect(host.textContent).not.toContain("送信に失敗");
  expect(send.mock.calls[0][1].submissionId).toMatch(/^[0-9a-f]{32}$/);
  expect(host.textContent).toContain("210pt");
  expect(host.textContent).not.toContain("今週 1位");
  expect(button("で開始")).toBeUndefined();
  act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: " " })); });
  expect(button("記録を再送")).toBeTruthy();
  await click("記録を再送");
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  expect(host.textContent).not.toContain("スコアの登録を確認できませんでした");
  expect(host.textContent).toContain("今週 3位");
  expect(host.textContent).toContain("初記録の通知を依頼しました");
  expect(host.textContent).not.toContain("通知送信済み");
  expect(button("記録を再送")).toBeUndefined();
});

it.each(["synced", "behind", "stale-room"])("names the week of the saved result when a room retry crosses Monday midnight (%s)", async mode => {
  vi.setSystemTime(new Date("2026-12-20T23:57:50+09:00"));
  vi.spyOn(api, "submitScore").mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue({
    result: { ...storedScore.result, weekKey: "2026-W51", serverWeekKey: "2026-W52", isNewWeeklyLeader: true, weeklyRank: 1 },
  });
  await finishRun();
  if (mode === "synced") vi.setSystemTime(new Date("2026-12-21T00:01:00+09:00"));
  const room = mode === "stale-room" ? sundayRoom : { ...sundayRoom, weekKey: "2026-W52", weeklyTotalKeys: 3 };
  vi.mocked(api.getRoomPublic).mockResolvedValueOnce({ room });
  await click("記録を再送");
  expect(host.textContent).toContain(mode === "stale-room" ? "今週合計を再取得" : "今週合計 3 打鍵");
  expect(host.textContent).toContain("記録した週 1位");
  expect(host.textContent).toContain("記録した週の1位を更新");
  expect(host.textContent).not.toContain("今週 1位");
});

it.each(["もう一度打つ", "乙の問題集", "名前変更"])("keeps the new server week after leaving the receipt via %s", async action => {
  vi.setSystemTime(new Date("2026-12-20T23:57:50+09:00"));
  const send = vi.spyOn(api, "submitScore").mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue({
    result: { ...storedScore.result, weekKey: "2026-W51", serverWeekKey: "2026-W52" },
  });
  await finishRun();
  let finishRead!: (data: Awaited<ReturnType<typeof api.getRoomPublic>>) => void;
  const lookup = vi.mocked(api.getRoomPublic).mockClear()
    .mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
  if (action === "名前変更") lookup.mockResolvedValueOnce({ room: sundayRoom });
  lookup.mockResolvedValueOnce({ room: { ...sundayRoom, weekKey: "2026-W52", weeklyTotalKeys: 3 } });
  await click("記録を再送");
  expect(host.textContent).toContain("記録した週 3位");
  expect(button("今週合計を再取得")).toBeTruthy();
  await click(action);
  if (action === "名前変更") await click("入室する");
  expect(host.textContent).not.toContain("記録票");
  expect(button("今週合計を再取得")).toBeTruthy();
  await act(async () => finishRead({ room: sundayRoom }));
  expect(host.textContent).not.toContain("今週合計 21");
  expect(button("今週合計を再取得")).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(host.textContent).toContain("今週合計 3 打鍵");
  expect(lookup).toHaveBeenCalledTimes(action === "名前変更" ? 3 : 2);
  expect(send).toHaveBeenCalledTimes(2);
});

it.each(["auto", "manual"])("uses Monday's room total to date a Sunday receipt even when the device is behind (%s)", async refresh => {
  vi.setSystemTime(new Date("2026-12-20T23:57:50+09:00"));
  vi.spyOn(api, "submitScore").mockResolvedValue({
    result: { ...storedScore.result, weekKey: "2026-W51", serverWeekKey: "2026-W51", isNewWeeklyLeader: true, weeklyRank: 1 },
  });
  const lookup = vi.mocked(api.getRoomPublic);
  if (refresh === "manual") lookup.mockRejectedValueOnce(new Error("offline"));
  lookup.mockResolvedValueOnce({ room: { ...sundayRoom, weekKey: "2026-W52", weeklyTotalKeys: 3 } });
  await finishRun();
  if (refresh === "manual") {
    expect(host.textContent).toContain("今週 1位");
    await click("今週合計を再取得");
  }
  expect(host.textContent).toContain("今週合計 3 打鍵");
  expect(host.textContent).toContain("記録した週 1位");
  expect(host.textContent).toContain("記録した週の1位を更新");
  expect(host.textContent).not.toContain("今週 1位");
  expect(api.submitScore).toHaveBeenCalledOnce();
});

it.each(["failed", "stale"])("keeps the newest week but not a superseded list when the second refresh is %s", async outcome => {
  vi.setSystemTime(new Date("2026-12-20T23:57:50+09:00"));
  vi.spyOn(api, "submitScore").mockResolvedValue({
    result: { ...storedScore.result, weekKey: "2026-W51", serverWeekKey: "2026-W51" },
  });
  const monday = { ...sundayRoom, weekKey: "2026-W52", weeklyTotalKeys: 3 };
  let first!: () => void, second!: () => void;
  const lookup = vi.mocked(api.getRoomPublic).mockClear()
    .mockRejectedValueOnce(new Error("offline"))
    .mockImplementationOnce(() => new Promise(resolve => {
      first = () => resolve({ room: { ...monday, name: "古い一覧" } });
    }))
    .mockImplementationOnce(() => new Promise((resolve, reject) => {
      second = () => outcome === "failed" ? reject(new Error("offline")) : resolve({ room: sundayRoom });
    }))
    .mockResolvedValue({ room: monday });
  await finishRun();
  expect(host.textContent).toContain("今週 3位");
  await click("今週合計を再取得");
  await click("今週合計を再取得");
  const replies = outcome === "failed" ? [first, second] : [second, first];
  for (const reply of replies) await act(async () => reply());
  expect(host.textContent).not.toContain("古い一覧");
  expect(host.textContent).toContain("記録した週 3位");
  expect(button("今週合計を再取得")).toBeTruthy();
  if (outcome === "failed") await click("今週合計を再取得");
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(host.textContent).toContain("今週合計 3 打鍵");
  expect(lookup).toHaveBeenCalledTimes(4);
  expect(api.submitScore).toHaveBeenCalledOnce();
});

it("updates the room score label and weekly header when an open tab crosses JST Monday", async () => {
  vi.setSystemTime(new Date("2026-12-20T23:57:50+09:00"));
  act(() => { window.dispatchEvent(new Event("pageshow")); });
  vi.spyOn(api, "submitScore").mockResolvedValue({ result: { ...storedScore.result, weekKey: "2026-W51" } });
  vi.mocked(api.getRoomPublic).mockResolvedValueOnce({ room: sundayRoom })
    .mockResolvedValueOnce({ room: { ...sundayRoom, weekKey: "2026-W52", weeklyTotalKeys: 3 } });
  await finishRun();
  expect(host.textContent).toContain("今週 3位");
  const before = vi.mocked(api.getRoomPublic).mock.calls.length;
  const untilMonday = Date.parse("2026-12-21T00:00:00+09:00") - Date.now();
  await act(async () => { vi.advanceTimersByTime(untilMonday - 1); });
  expect(host.textContent).toContain("今週 3位");
  expect(host.textContent).toContain("今週合計 21 打鍵");
  expect(api.getRoomPublic).toHaveBeenCalledTimes(before);
  await act(async () => { vi.advanceTimersByTime(1); });
  expect(host.textContent).toContain("記録した週 3位");
  expect(host.textContent).toContain("今週合計 3 打鍵");
  expect(host.textContent).not.toContain("今週合計 21 打鍵");
  await act(async () => { vi.advanceTimersByTime(3000); });
  expect(api.getRoomPublic).toHaveBeenCalledTimes(before + 1);
});

it("keeps the completed run title and uses a renamed pack on the next run", async () => {
  vi.mocked(api.getRoomPublic).mockResolvedValue({ room: {
    id: "lab", slug: "lab", name: "研究室", hasPasscode: false, packs: [{ ...packs[0], title: "改訂版" }],
    weeklyTotalKeys: 21, memberCount: 1,
  } });
  vi.spyOn(api, "submitScore").mockResolvedValue(storedScore);
  await finishRun();
  expect(host.textContent).toContain("記録票　甲の問題集");
  await click("もう一度打つ");
  expect(host.querySelector(".stage-title")?.textContent).toBe("改訂版");
  await finishRun();
  expect(host.textContent).toContain("記録票　改訂版");
});

it("ignores an older room refresh arriving after the next score's refresh", async () => {
  let stale!: (res: Awaited<ReturnType<typeof api.getRoomPublic>>) => void;
  const directory = { id: "lab", slug: "lab", name: "研究室", hasPasscode: false, memberCount: 1 };
  vi.mocked(api.getRoomPublic).mockImplementationOnce(() => new Promise(resolve => { stale = resolve; }))
    .mockResolvedValueOnce({ room: {
      ...directory, packs: [{ ...packs[0], title: "最新版" }], weeklyTotalKeys: 42,
    } });
  vi.spyOn(api, "submitScore").mockResolvedValue(storedScore);
  await finishRun();
  await click("もう一度打つ");
  await finishRun();
  await click("もう一度打つ");
  expect(host.querySelector(".stage-title")?.textContent).toBe("最新版");
  await act(async () => stale({ room: { ...directory, packs, weeklyTotalKeys: 21 } }));
  expect(host.querySelector(".stage-title")?.textContent).toBe("最新版");
  expect(host.textContent).toContain("今週合計 42 打鍵");
  expect(button("乙の問題集")).toBeUndefined();
});

it("does not apply a pending older title over a selected pack's newer word response", async () => {
  let stale!: (res: Awaited<ReturnType<typeof api.getRoomPublic>>) => void;
  vi.mocked(api.getRoomPublic).mockImplementationOnce(() => new Promise(resolve => { stale = resolve; }));
  vi.spyOn(api, "submitScore").mockResolvedValue(storedScore);
  await finishRun();
  vi.mocked(api.getPackWords).mockResolvedValue({ ...pack(1), pack: { ...packs[1], title: "新版の乙" } });
  await click("乙の問題集");
  expect(host.querySelector(".stage-title")?.textContent).toBe("新版の乙");
  await act(async () => stale({ room: {
    id: "lab", slug: "lab", name: "研究室", hasPasscode: false, packs, weeklyTotalKeys: 21, memberCount: 1,
  } }));
  expect(host.querySelector(".stage-title")?.textContent).toBe("新版の乙");
  expect(button("新版の乙")).toBeTruthy();
  expect(host.textContent).toContain("今週合計 21 打鍵");
  vi.mocked(api.getPackWords).mockResolvedValue(pack(0));
  await click("甲の問題集");
  expect(button("新版の乙")).toBeTruthy();
  expect(button("乙の問題集")).toBeUndefined();
});

it("再送できる応答の案内を残し、期限切れ後は未登録と断定しない", async () => {
  const send = vi.spyOn(api, "submitScore").mockRejectedValueOnce(new ApiError("しばらくお待ちください。", 429))
    .mockRejectedValueOnce(new ApiError("有効期限が切れました", 400));
  await finishRun();
  expect(host.textContent).toContain("しばらくお待ちください");
  expect(host.textContent).toContain("同じ内容で再送できます");
  await click("記録を再送");
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  expect(host.textContent).not.toContain("しばらくお待ちください");
  expect(host.textContent).toContain("登録結果をこれ以上確認できません");
  expect(button("記録を再送")).toBeUndefined();
});

it("keeps results visible without offering a retry after a permanent rejection", async () => {
  vi.spyOn(api, "submitScore").mockRejectedValue(new ApiError("有効期限が切れました", 400));
  await finishRun();
  expect(host.textContent).toContain("210pt");
  expect(host.textContent).toContain("有効期限が切れました");
  expect(host.textContent).toContain("スコアの登録結果をこれ以上確認できません");
  expect(host.textContent).not.toContain("同じ内容で再送できます");
  expect(button("記録を再送")).toBeUndefined();
  await click("記録票を閉じる");
  expect(button("で開始")).toBeTruthy();
});

it.each(["conflict", "reselect"])("keeps a newer word response title across interruption (%s)", async mode => {
  vi.mocked(api.getPackWords).mockResolvedValue({
    pack: { ...packs[0], title: "新しい題名" }, words: [{ ...pack(0).words[0], id: "新しい語" }],
  });
  const start = vi.spyOn(api, "startSession").mockResolvedValue({ sessionId: "run", startedAt: 0 });
  if (mode === "conflict") {
    start.mockRejectedValueOnce(new ApiError("問題集が更新されました", 409));
    await click("で開始");
    expect(start.mock.calls[0][1].firstWordId).toBe("甲");
  } else {
    await click("甲の問題集");
  }
  expect(api.getPackWords).toHaveBeenCalledTimes(2);
  expectNoOpening();
  expect(host.querySelector(".stage-title")?.textContent).toBe("新しい題名");
  await click("で開始");
  expect(start.mock.calls.at(-1)?.[1].firstWordId).toBe("新しい語");
  expectNoOpening();
  await click("終了");
  expect(host.querySelector(".stage-title")?.textContent).toBe("新しい題名");
  expect(button("新しい題名")).toBeTruthy();
  vi.spyOn(api, "submitScore").mockResolvedValue(storedScore);
  await finishRun();
  expect(host.textContent).toContain("記録票　新しい題名");
});

it.each(["idle", "playing"])("handles a delayed room refresh that removes the selected pack while %s", async phase => {
  let refresh!: (res: Awaited<ReturnType<typeof api.getRoomPublic>>) => void;
  vi.mocked(api.getRoomPublic).mockImplementationOnce(() => new Promise(resolve => { refresh = resolve; }));
  vi.spyOn(api, "submitScore").mockResolvedValue(storedScore);
  await finishRun();
  await click("もう一度打つ");
  if (phase === "playing") {
    await click("で開始");
    act(() => { vi.advanceTimersByTime(3000); });
    expect(host.textContent).toContain("南");
  }
  await act(async () => refresh({ room: {
    id: "lab", slug: "lab", name: "研究室", hasPasscode: false, packs: [packs[1]], weeklyTotalKeys: 21, memberCount: 1,
  } }));
  if (phase === "playing") {
    expect(host.textContent).toContain("南");
    expect(api.getPackWords).toHaveBeenCalledTimes(1);
    await click("終了");
  }
  expect(api.getPackWords).toHaveBeenLastCalledWith("lab", "乙");
  expect(button("で開始")?.disabled).toBe(false);
});

it.each(["timeout", "truncated"])("keeps the record for a manual retry after a %s score response", async failure => {
  const send = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (failure === "truncated") return new Response('{"result":');
    return new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener("abort", () => reject(new DOMException("Abort", "AbortError")));
    });
  });
  vi.stubGlobal("fetch", send);
  await finishRun();
  if (failure === "timeout") {
    expect(host.textContent).toContain("記録を集計中");
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  }
  expect(send).toHaveBeenCalledOnce();
  expect(button("記録を再送")?.disabled).toBe(false);
  expect(host.textContent).toContain("210pt");
});

it("hides the previous week's room total if the refresh fails and supports a fresh read", async () => {
  const info = { id: "lab", slug: "lab", name: "研究室", hasPasscode: false, packs, memberCount: 1 };
  vi.spyOn(api, "submitScore").mockResolvedValue({ result: { ...storedScore.result, weekKey: "2026-W51" } });
  vi.mocked(api.getRoomPublic).mockResolvedValueOnce({ room: { ...info, weeklyTotalKeys: 21 } })
    .mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ room: { ...info, weeklyTotalKeys: 3 } });
  await finishRun();
  expect(host.textContent).toContain("今週合計 21 打鍵");
  vi.setSystemTime(new Date("2026-12-21T01:00:00+09:00"));
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(host.textContent).not.toContain("今週合計 21 打鍵");
  expect(host.textContent).toContain("記録した週 3位");
  await click("今週合計を再取得");
  expect(host.textContent).toContain("今週合計 3 打鍵");
  expect(host.textContent).toContain("記録した週 3位");
});

it("does not keep a stale total when the post-score room read fails within the same week", async () => {
  vi.spyOn(api, "submitScore").mockResolvedValue(storedScore);
  vi.mocked(api.getRoomPublic).mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce({ room: sundayRoom });
  await finishRun();
  expect(host.textContent).not.toContain("今週合計 0");
  expect(host.textContent).toContain("今週 3位");
  await click("今週合計を再取得");
  expect(host.textContent).toContain("今週合計 21 打鍵");
  expect(api.submitScore).toHaveBeenCalledOnce();
});

it("trusts the newer week returned by the Worker when the browser clock is behind", async () => {
  vi.setSystemTime(new Date("2026-12-20T23:58:54+09:00"));
  vi.spyOn(api, "submitScore").mockResolvedValue({ result: { ...storedScore.result, weekKey: "2026-W52" } });
  vi.mocked(api.getRoomPublic).mockResolvedValue({ room: { ...sundayRoom, weekKey: "2026-W52" } });
  await finishRun();
  expect(host.textContent).toContain("今週 3位");
  expect(host.textContent).toContain("今週合計 21 打鍵");
});

it("clears the previous selection's error when the directory falls back to a visible pack", async () => {
  vi.mocked(api.getPackWords).mockRejectedValueOnce(new ApiError("非公開", 404)).mockResolvedValue(pack(0));
  await click("乙の問題集");
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  vi.mocked(api.getRoomPublic).mockResolvedValue({ room: { ...sundayRoom, packs: [packs[0]], weekKey: "2026-W52" } });
  vi.setSystemTime(new Date("2026-12-21T00:00:05+09:00"));
  await act(async () => { window.dispatchEvent(new Event("pageshow")); });
  expect(host.querySelector(".stage-title")?.textContent).toBe("甲の問題集");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it.each(["late", "offline"])("uses Monday's room to restore membership without waiting for Sunday (%s)", async outcome => {
  const info = { id: "lab", slug: "lab", name: "研究室", hasPasscode: false, packs, memberCount: 1 };
  let sunday!: (res: Awaited<ReturnType<typeof api.getRoomPublic>>) => void;
  vi.mocked(api.joinRoom).mockClear();
  vi.mocked(api.getRoomPublic).mockImplementationOnce(() => new Promise((resolve, reject) => {
    sunday = outcome === "late" ? resolve : () => reject(new Error("offline"));
  }))
    .mockResolvedValueOnce({ room: { ...info, packs: [packs[1]], weeklyTotalKeys: 3 } });
  vi.setSystemTime(new Date("2026-12-20T23:59:59+09:00"));
  await act(async () => root.render(createElement(RoomPlayPage, { slug: "lab", key: "sunday" })));
  await act(async () => { vi.advanceTimersByTime(1000); });
  expect(api.joinRoom).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("今週合計 3 打鍵");
  await act(async () => sunday({ room: { ...info, weeklyTotalKeys: 21 } }));
  expect(api.joinRoom).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain("失敗");
  expect(host.textContent).toContain("今週合計 3 打鍵");
  expect(button("甲の問題集")).toBeUndefined();
  expect(api.getPackWords).toHaveBeenLastCalledWith("lab", "乙");
});

const sundayRoom = {
  id: "lab", slug: "lab", name: "研究室", hasPasscode: false, memberCount: 1, packs,
  weekKey: "2026-W51", weeklyTotalKeys: 21,
};

it("does not suggest checking the invitation after a temporary room lookup failure", async () => {
  vi.mocked(api.joinRoom).mockClear();
  vi.mocked(api.getRoomPublic)
    .mockRejectedValueOnce(new ApiError("ルームの情報を取得できませんでした。", 500))
    .mockRejectedValueOnce(new TypeError("offline"));
  await act(async () => root.render(createElement(RoomPlayPage, { slug: "lab", key: "unavailable" })));
  expect(host.textContent).toContain("ルームの情報を取得できませんでした。");
  expect(host.textContent).not.toMatch(/ルームが見つかりません|招待元/);
  await click("ルームを再読み込み");
  expect(host.textContent).toContain("ルームの読み込みに失敗しました");
  expect(host.textContent).not.toMatch(/ルームが見つかりません|招待元/);
  expect(button("ルームを再読み込み")).toBeTruthy();
  expect(api.joinRoom).not.toHaveBeenCalled();
});

it("keeps a failed room lookup distinct from a missing total and allows a fresh lookup", async () => {
  vi.mocked(api.joinRoom).mockClear();
  vi.mocked(api.getRoomPublic).mockRejectedValueOnce(new ApiError("ルームが見つかりません", 404));
  vi.mocked(api.getPackWords).mockResolvedValue(pack(0));
  await act(async () => root.render(createElement(RoomPlayPage, { slug: "lab", key: "missing" })));
  expect(host.textContent).toContain("ルームが見つかりません");
  expect(host.textContent).toContain("招待元にルームのURL");
  expect(api.joinRoom).not.toHaveBeenCalled();
  await click("ルームを再読み込み");
  expect(api.joinRoom).toHaveBeenCalledOnce();
  expect(button("で開始")?.disabled).toBe(false);
});

it("cancels the delayed total refresh after a successful manual refresh or unmount", async () => {
  vi.setSystemTime(new Date("2026-12-21T00:00:00+09:00"));
  const lookup = vi.mocked(api.getRoomPublic).mockClear().mockResolvedValue({ room: sundayRoom });
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  lookup.mockResolvedValueOnce({ room: { ...sundayRoom, weekKey: "2026-W52", weeklyTotalKeys: 5 } });
  await click("今週合計を再取得");
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(host.textContent).toContain("今週合計 5 打鍵");
  expect(lookup).toHaveBeenCalledTimes(2);
  await act(async () => root.render(createElement(RoomPlayPage, { slug: "lab", key: "new" })));
  expect(button("今週合計を再取得")).toBeTruthy();
  await act(async () => root.render(null));
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(lookup).toHaveBeenCalledTimes(3);
});

it.each(["offline", "previous"])("lets members play immediately even if the weekly refresh returns %s", async outcome => {
  vi.setSystemTime(new Date("2026-12-21T00:00:00+09:00"));
  vi.mocked(api.getRoomPublic).mockRestore();
  vi.mocked(api.getPackWords).mockResolvedValue(pack(0));
  const send = vi.fn().mockResolvedValueOnce(Response.json({ room: sundayRoom }))
    .mockResolvedValueOnce(outcome === "previous" ? Response.json({ room: sundayRoom }) : new Response("", { status: 503 }));
  vi.stubGlobal("fetch", send);
  await act(async () => root.render(createElement(RoomPlayPage, { slug: "lab", key: "monday" })));
  expect(button("で開始")?.disabled).toBe(false);
  expect(host.textContent).not.toContain("今週合計 21");
  expect(send).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(send).toHaveBeenCalledTimes(2);
  expect(button("で開始")?.disabled).toBe(false);
  expect(button("今週合計を再取得")).toBeTruthy();
  expect(host.textContent).not.toContain("今週合計 21");
});

it("gives the second weekly GET its own order after a selection during the wait", async () => {
  vi.setSystemTime(new Date("2026-12-21T00:00:00+09:00"));
  vi.mocked(api.getRoomPublic).mockRestore();
  const send = vi.fn().mockResolvedValueOnce(Response.json({ room: sundayRoom }))
    .mockResolvedValueOnce(Response.json({ room: {
      ...sundayRoom, weekKey: "2026-W52", weeklyTotalKeys: 3, packs: [packs[0], { ...packs[1], title: "新版の乙" }],
    } }));
  vi.stubGlobal("fetch", send);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  await click("乙の問題集");
  expect(host.querySelector(".stage-title")?.textContent).toBe("乙の問題集");
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(send).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("今週合計 3 打鍵");
  expect(host.querySelector(".stage-title")?.textContent).toBe("新版の乙");
});

it("keeps a pending score after a truncated room response at the start of a new week", async () => {
  const send = vi.fn<(init: RequestInit) => Promise<Response>>()
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce(Response.json({
      result: { ...storedScore.result, weekKey: "2026-W51", serverWeekKey: "2026-W52" },
    }));
  const lookup = vi.fn().mockResolvedValueOnce(new Response('{"room":'))
    .mockResolvedValueOnce(Response.json({ room: { ...sundayRoom, weekKey: "2026-W52", weeklyTotalKeys: 3 } }));
  vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
    url === "/api/r/lab/scores" ? send(init) : lookup(url, init));
  await finishRun();
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: "POST", body: expect.any(String) }));
  const body = send.mock.calls[0][0].body;
  const original = JSON.parse(String(body));
  expect(original).toMatchObject({ sessionId: "run", submissionId: expect.stringMatching(/^[0-9a-f]{32}$/), correctKeys: 21 });
  expect(original.wordLogs.length).toBeGreaterThan(0);
  vi.mocked(api.getRoomPublic).mockRestore();
  vi.setSystemTime(new Date("2026-12-21T00:00:05+09:00"));
  await act(async () => { window.dispatchEvent(new Event("pageshow")); });
  expect(lookup).toHaveBeenCalledExactlyOnceWith("/api/r/lab", expect.anything());
  expect(button("今週合計を再取得")).toBeTruthy();
  expect(send).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("210pt");
  expect(host.textContent).toContain("この記録票は端末で計算したものです");
  expect(button("記録を再送")?.disabled).toBe(false);
  await click("記録を再送");
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenNthCalledWith(2, expect.objectContaining({ method: "POST", body }));
  expect(button("記録を再送")).toBeUndefined();
  expect(host.textContent).not.toContain("この記録票は端末で計算したものです");
  expect(host.textContent).toContain("記録票　甲の問題集");
  expect(host.textContent).toContain("記録した週 3位");
  expect(host.textContent).toContain("今週合計 3 打鍵");
});
