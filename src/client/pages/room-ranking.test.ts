// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RoomRankingResponse } from "../../shared/types";
import { App } from "../App";
import { api } from "../lib/api";
import ChallengePage from "./ChallengePage";
import { RoomRankingPage } from "./RoomRankingPage";

const room = {
  id: "room", slug: "lab", name: "研究室", hasPasscode: false, weeklyTotalKeys: 0, memberCount: 1,
  packs: ["A", "B"].map(id => ({
    id, title: id, roomId: "room", description: "", isActive: true, visibility: "private" as const,
    wordCount: 3, createdAt: 0,
  })),
};

function ranking(id: string): RoomRankingResponse {
  const row = { memberId: "m", nickname: id + "の部員", rank: 1, score: 100, keysPerSec: 1,
    accuracy: 100, completedWords: 3, achievedAt: 1, rankGrade: "D" as const };
  return {
    packId: id, packTitle: id, weekKey: "2026-W51", weeklyTotalKeys: 10, weeklyTotalPlays: 1,
    weeklyRanking: [row], allTimeRanking: [row], weeklyGrowth: [{
      memberId: "m", nickname: id + "の成長", previousBest: 90, currentBest: 100, improvement: 10, improvementPct: 11,
    }],
  };
}

let root: Root;
let host: HTMLDivElement;
const click = (label: string) => act(async () => {
  Array.from(host.querySelectorAll("button")).find(b => b.textContent === label)!.click();
});
const show = () => act(async () => root.render(createElement(RoomRankingPage, { slug: "lab" })));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T12:00:00+09:00"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(api, "getRoomPublic").mockResolvedValue({ room });
  vi.spyOn(api, "getRanking").mockImplementation(async (_, id) => ranking(id!));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  history.replaceState({}, "", "/");
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("clears stale rows and growth on failure, then retries the selected pack", async () => {
  await show();
  expect(host.textContent).toContain("Aの部員");
  vi.mocked(api.getRanking).mockRejectedValueOnce(new Error("offline"));
  await click("B");
  expect(host.textContent).not.toMatch(/Aの部員|Aの成長/);
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  await click("再読み込み");
  expect(api.getRanking).toHaveBeenLastCalledWith("lab", "B");
  expect(host.textContent).toContain("Bの部員");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("uses the returned pack for every link and tab when the server falls back", async () => {
  await show();
  vi.mocked(api.getRanking).mockResolvedValueOnce(ranking("A"));
  await click("B");
  expect(host.querySelector('[aria-pressed="true"]')?.textContent).toBe("A");
  expect(host.querySelectorAll('a[href*="packId=A"]')).toHaveLength(3);
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Aの番付");
  await click("B");
  expect(host.textContent).toContain("Bの部員");
});

it("discards out-of-order responses and retries a failed room lookup", async () => {
  vi.mocked(api.getRoomPublic).mockRejectedValueOnce(new Error("offline"));
  await show();
  await click("再読み込み");
  let finish!: (value: RoomRankingResponse) => void;
  vi.mocked(api.getRanking).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await click("B");
  expect(host.querySelector("table")).toBeNull();
  await click("A");
  await act(async () => finish(ranking("B")));
  expect(host.textContent).toContain("Aの部員");
  expect(host.textContent).not.toContain("Bの部員");
});

it("accepts a trailing slash and preserves the pack query on the room ranking route", async () => {
  history.replaceState({}, "", "/r/lab/ranking/?packId=B");
  vi.spyOn(api, "getMe").mockResolvedValue({ user: null, googleEnabled: false });
  await act(async () => root.render(createElement(App)));
  expect(api.getRanking).toHaveBeenCalledWith("lab", "B");
  expect(host.querySelector("table")?.textContent).toContain("Bの部員");
});

it("reports a fallback when a linked pack was hidden before the page opened", async () => {
  history.replaceState({}, "", "/r/lab/ranking?packId=gone");
  await show();
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Aの番付");
  expect(host.querySelector('[aria-pressed="true"]')?.textContent).toBe("A");
  expect(host.querySelector('a[href*="packId=gone"]')).toBeNull();
});

it("refreshes the chosen ranking only once at JST Monday and clears the past week if offline", async () => {
  vi.setSystemTime(new Date("2026-12-20T23:59:59.500+09:00"));
  await show();
  await click("B");
  expect(host.textContent).toContain("Bの部員");
  vi.mocked(api.getRanking).mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(499);
  });
  expect(api.getRanking).toHaveBeenCalledTimes(2);
  await act(async () => { vi.advanceTimersByTime(1); });
  expect(api.getRanking).toHaveBeenCalledTimes(3);
  expect(api.getRoomPublic).toHaveBeenCalledTimes(2);
  expect(api.getRanking).toHaveBeenLastCalledWith("lab", "B");
  expect(host.textContent).not.toMatch(/Bの部員|Bの成長|2026-W51/);
  vi.mocked(api.getRanking).mockResolvedValueOnce({ ...ranking("B"), weekKey: "2026-W52" });
  await click("再読み込み");
  expect(host.textContent).toContain("2026-W52");
});

it("keeps the latest ranking title on the tab even after switching packs", async () => {
  vi.mocked(api.getRanking).mockResolvedValueOnce({ ...ranking("A"), packTitle: "新しい名前" });
  await show();
  expect(host.querySelector('[aria-pressed="true"]')?.textContent).toBe("新しい名前");
  await click("B");
  expect(host.querySelector('[aria-pressed="false"]')?.textContent).toBe("新しい名前");
});

it.each(['{"room":', '{}', 'null'])("rejects incomplete room and ranking responses (%s)", async body => {
  vi.mocked(api.getRoomPublic).mockRestore();
  vi.mocked(api.getRanking).mockRestore();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body)));
  await expect(api.getRoomPublic("lab")).rejects.toThrow();
  await expect(api.getPackWords("lab", "A")).rejects.toThrow();
  await expect(api.getRanking("lab", "A")).rejects.toThrow();
  await expect(api.getOpenRanking("physics")).rejects.toThrow();
});

it.each(["ranking", "open"])("reads a weekly GET once more when the browser crosses Monday first (%s)", async kind => {
  vi.setSystemTime(new Date("2026-12-21T00:00:00+09:00"));
  vi.mocked(api.getRanking).mockRestore();
  const make = (weekKey: string) => ({ ...ranking("A"), weekKey, weeklyTotalPlayers: 1, allTimeTotalPlayers: 1 });
  const send = vi.fn().mockResolvedValueOnce(Response.json(make("2026-W51")))
    .mockResolvedValueOnce(Response.json(make("2026-W52")));
  vi.stubGlobal("fetch", send);
  const data = kind === "open" ? api.getOpenRanking("physics") : api.getRanking("lab", "A");
  await vi.advanceTimersByTimeAsync(2_000);
  expect(await data).toMatchObject({ weekKey: "2026-W52" });
  expect(send).toHaveBeenCalledTimes(2);
});

it.each([404, 503])("only retains the first ranking after a transient refresh failure (HTTP %s)", async status => {
  vi.setSystemTime(new Date("2026-12-21T00:00:00+09:00"));
  vi.mocked(api.getRanking).mockRestore();
  const send = vi.fn().mockResolvedValueOnce(Response.json(ranking("A")))
    .mockResolvedValueOnce(new Response("", { status }));
  vi.stubGlobal("fetch", send);
  await show();
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(send).toHaveBeenCalledTimes(2);
  expect(host.textContent).not.toMatch(/Aの部員|Aの成長|2026-W51/);
  await click("歴代ベスト");
  if (status === 404) {
    expect(host.textContent).not.toContain("Aの部員");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("再読み込み");
  } else {
    expect(host.textContent).toContain("Aの部員");
  }
});

it.each(["room", "open"])("keeps all-time standings available when the browser is ahead by more than two seconds (%s)", async kind => {
  vi.setSystemTime(new Date("2026-12-21T00:00:00+09:00"));
  vi.mocked(api.getRanking).mockRestore();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const response = { ...ranking("A"), allTimeRanking: ranking("B").allTimeRanking, weeklyTotalPlayers: 1, allTimeTotalPlayers: 1 };
  const send = vi.fn(async (url: string) => url.includes("/ranking") ? Response.json(response) : new Response("{}"));
  vi.stubGlobal("fetch", send);
  if (kind === "room") await show();
  else await act(async () => root.render(createElement(ChallengePage, { topic: "physics" })));
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(send.mock.calls.filter(([url]) => url.includes("/ranking"))).toHaveLength(2);
  expect(host.textContent).not.toMatch(/Aの部員|Aの成長|2026-W51/);
  expect(host.textContent).toContain("再読み込み");
  await click("歴代ベスト");
  expect(host.textContent).toContain("Bの部員");
  expect(host.textContent).not.toMatch(/Aの部員|Aの成長|2026-W51/);
  await click("今週");
  expect(host.textContent).not.toContain("Bの部員");
  response.weekKey = "2026-W52";
  await click("再読み込み");
  expect(host.textContent).toContain("Aの部員");
});

it("returns the room without delaying admission for its weekly total", async () => {
  vi.setSystemTime(new Date("2026-12-21T00:00:00+09:00"));
  vi.mocked(api.getRoomPublic).mockRestore();
  const send = vi.fn(async () => Response.json({ room: { ...room, weekKey: "2026-W51" } }));
  vi.stubGlobal("fetch", send);
  await expect(api.getRoomPublic("lab")).resolves.toMatchObject({ room: { slug: "lab", weekKey: "2026-W51" } });
  await vi.advanceTimersByTimeAsync(2000);
  expect(send).toHaveBeenCalledOnce();
});

it("does not accept or repeat a cancelled room request after the week changes", async () => {
  vi.setSystemTime(new Date("2026-12-21T00:00:00+09:00"));
  vi.mocked(api.getRoomPublic).mockRestore();
  const controller = new AbortController();
  const send = vi.fn(async () => Response.json({ room: { ...room, weekKey: "2026-W51" } }));
  vi.stubGlobal("fetch", send);
  const rejected = expect(api.getRoomPublic("lab", controller.signal)).rejects.toThrow();
  controller.abort();
  await vi.advanceTimersByTimeAsync(2000);
  await rejected;
  expect(send).toHaveBeenCalledOnce();
});
