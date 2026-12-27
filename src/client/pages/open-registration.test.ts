// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InputMethod, OpenRankingResponse } from "../../shared/types";
import { api } from "../lib/api";
import ChallengePage from "./ChallengePage";

let root: Root, host: HTMLDivElement;
const nicknameKey = "dakenbu_open_nickname";
const topic = "quantum";
const key = "2026-W51";
const show = (standaloneIcon?: string) => act(async () => root.render(createElement(ChallengePage, { topic, standaloneIcon })));
const click = (name: string) => act(async () => {
  const btn = [...host.querySelectorAll("button")].find(el => el.textContent?.includes(name));
  expect(btn, name).toBeDefined();
  btn!.click();
});
function list(players = 1): OpenRankingResponse {
  const rows = Array.from({ length: Math.min(50, players) }, (_, i) => ({
    rank: i + 1, memberId: "id-" + i, nickname: "週間" + (i + 1) + "号", method: "kana" as InputMethod,
    keysPerSec: 1, score: 600, accuracy: 100, completedWords: 3, achievedAt: Date.now(), rankGrade: "D" as const,
  }));
  return { topic, weekKey: key, weeklyRanking: rows, allTimeRanking: rows.map((r, i) =>
    ({ ...r, nickname: "歴代" + (i + 1) + "号", method: "roman" })),
    weeklyTotalPlays: players, weeklyTotalPlayers: players, allTimeTotalPlayers: players, weeklyTotalKeys: players * 60 };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T23:55:00+09:00"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("VITE_X_ACCOUNT", "dakenbu");
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  localStorage.setItem(nicknameKey, "参加者");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/ranking")) return Response.json(list());
    return Response.json({});
  }));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("shows the winning input for both periods and supports manual updates", async () => {
  const read = vi.spyOn(api, "getOpenRanking");
  await show();
  expect(host.querySelector("tbody")?.textContent).toContain("週間1号かな");
  await click("歴代ベスト");
  expect(host.querySelector("tbody")?.textContent).toContain("歴代1号ローマ字");
  await click("番付を更新");
  expect(read).toHaveBeenCalledTimes(2);
});
