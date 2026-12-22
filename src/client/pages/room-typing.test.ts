// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../lib/api";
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
