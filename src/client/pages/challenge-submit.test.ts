// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { CHALLENGE_WORDS } from "../../shared/physics-words";
import { JapaneseTypingEngine } from "../../shared/typing-engine";
import ChallengePage from "./ChallengePage";

it.each(["retry", "timeout", "resume", "behind", "late-retry"] as const)("keeps the registration and displays the correct week across Monday (%s)", async mode => {
  const monday = mode === "retry" || mode === "late-retry";
  vi.stubEnv("VITE_X_ACCOUNT", "dakenbu");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T23:57:50+09:00"));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const ranking = { topic: "physics", weekKey: mode === "behind" ? "2026-W52" : "2026-W51", weeklyRanking: [], allTimeRanking: [],
    weeklyTotalKeys: 0, weeklyTotalPlays: 0, weeklyTotalPlayers: 0, allTimeTotalPlayers: 0 };
  let initial!: (res: typeof ranking) => void;
  const refresh = vi.spyOn(api, "getOpenRanking").mockImplementationOnce(() => new Promise(resolve => { initial = resolve; }))
    .mockResolvedValue({ ...ranking, weekKey: "2026-W52" });
  vi.spyOn(api, "startOpenSession").mockResolvedValue({ sessionId: "session", startedAt: 0 });
  let disconnect!: () => void;
  const submit = vi.spyOn(api, "submitOpenScore").mockImplementationOnce(() => new Promise((_, reject) => {
    disconnect = () => reject(new TypeError("offline"));
  })).mockResolvedValue({
    playerId: "player", nickname: "部員", playerToken: "saved-token", ranking: { ...ranking, weeklyTotalPlayers: 1, allTimeTotalPlayers: 1 },
    result: {
      id: "score", weekKey: ranking.weekKey, serverWeekKey: mode === "late-retry" ? "2026-W52" : ranking.weekKey,
      score: 100, rankGrade: "D", keysPerSec: 0.17, wpm: 2, accuracy: 100,
      correctKeys: 10, missKeys: 0, completedWords: 1, weeklyRank: 1, allTimeRank: 1, isPersonalBest: true,
      personalBestDiff: null, isNewWeeklyLeader: true, notifiedReason: null,
    },
  });
  try {
    localStorage.setItem("dakenbu_open_nickname", "部員");
    await act(async () => root.render(createElement(ChallengePage, { topic: "physics" })));
    await act(async () => host.querySelector<HTMLButtonElement>(".exercise-start")!.click());
    act(() => { vi.advanceTimersByTime(3000); });
    const word = new JapaneseTypingEngine(CHALLENGE_WORDS.physics[0].reading);
    await act(async () => {
      for (const key of word.getDisplayState().remainingRomaji) window.dispatchEvent(new KeyboardEvent("keydown", { key }));
      vi.advanceTimersByTime(60_000);
    });
    const send = () => act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
    const title = host.querySelector(".challenge-result h2")!;
    expect(document.activeElement).toBe(title);
    expect(title.textContent).toContain("記録票");
    expect(host.querySelector(".challenge-result button kbd")).toBeNull();
    const readCard = () => {
      for (const key of [" ", "Enter"]) {
        const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        act(() => { title.dispatchEvent(event); });
        expect(event.defaultPrevented).toBe(false);
        expect(host.querySelector(".challenge-result h2")).toBe(title);
      }
    };
    readCard();
    const boardOnly = host.querySelector<HTMLInputElement>('input[name="boardOnly"]')!;
    expect(boardOnly.checked).toBe(false);
    if (mode === "retry") act(() => boardOnly.closest("label")!.click());
    expect(submit).not.toHaveBeenCalled();
    await send();
    expect(submit.mock.calls[0][1].shareOnX).toBe(mode !== "retry");
    expect(boardOnly.disabled).toBe(true);
    expect(host.textContent).toContain("登録中");
    readCard();
    await act(async () => disconnect());
    expect(host.querySelector<HTMLInputElement>("#open-nickname-input")?.disabled).toBe(true);
    expect(host.textContent).toContain("同じ内容で再送");
    readCard();
    expect(host.textContent).toContain("再送せずに記録票を閉じる");
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][1].submissionId).toMatch(/^[0-9a-f]{32}$/);
    if (mode === "retry") vi.setSystemTime(new Date("2026-12-21T00:01:00+09:00"));
    await send();
    expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
    expect(localStorage.getItem("dakenbu_open_player_token")).toBe("saved-token");
    expect(host.textContent).toContain("公開番付に登録しました");
    readCard();
    expect(host.querySelector(".open-register-done")?.textContent).toContain((monday ? "記録した週" : "今週") + " 1位 / 1人");
    await act(async () => initial(ranking));
    const board = host.querySelector(".open-ranking-meta")?.textContent;
    expect(board).toContain(monday ? "2026-W52" : ranking.weekKey);
    expect(board).toContain(monday ? "0人参加" : "1人参加");
    expect(refresh).toHaveBeenCalledTimes(monday ? 2 : 1);
    const share = host.querySelector<HTMLAnchorElement>('a[href*="intent/tweet"]')!;
    expect(new URL(share.href).searchParams.get("text")?.includes("今週 1位")).toBe(!monday);
    if (mode === "behind") return;
    if (mode === "timeout") {
      await act(async () => { vi.advanceTimersByTime(70_000); });
    } else if (mode === "resume") {
      vi.setSystemTime(new Date("2026-12-21T00:01:00+09:00"));
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    }
    expect(host.textContent).toContain("記録した週 1位");
    expect(host.textContent).not.toContain("今週 1位");
    expect(new URL(share.href).searchParams.get("text")).not.toContain("今週 1位");
    expect(host.querySelector(".open-ranking-meta")?.textContent).toContain("2026-W52");
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(submit).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
