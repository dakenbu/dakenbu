// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InputMethod, OpenRankingResponse, OpenReceipt, OpenSubmission } from "../../shared/types";
import { computeScoreMetrics, getJstWeekKey } from "../../shared/scoring";
import * as challenges from "../../shared/challenges";
import { OPEN_WEEKLY_ENABLED } from "../../shared/challenges";
import { api } from "../lib/api";
import ChallengePage from "./ChallengePage";

const flags: { readonly OPEN_WEEKLY_ENABLED: boolean } = challenges;

let root: Root, host: HTMLDivElement;
const methodKey = "dakenbu_training_method_v1";
const nicknameKey = "dakenbu_open_nickname";
const tokenKey = "dakenbu_open_player_token";
const topic = "quantum";
const key = "2026-W51";
const show = (standaloneIcon?: string) => act(async () => root.render(createElement(ChallengePage, { topic, standaloneIcon })));
const click = (name: string) => act(async () => {
  const btn = [...host.querySelectorAll("button")].find(el => el.textContent?.includes(name));
  expect(btn, name).toBeDefined();
  btn!.click();
});
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const share = () => new URL(host.querySelector<HTMLAnchorElement>('a[href*="intent/tweet"]')!.href).searchParams.get("text");
const boardOnly = () => host.querySelector<HTMLInputElement>('input[name="boardOnly"]')!;

function list(players = 1): OpenRankingResponse {
  const rows = Array.from({ length: Math.min(50, players) }, (_, i) => ({
    rank: i + 1, memberId: "id-" + i, nickname: "週間" + (i + 1) + "号", method: "kana" as InputMethod,
    keysPerSec: 1, score: 600, accuracy: 100, completedWords: 3, achievedAt: Date.now(), rankGrade: "D" as const,
  }));
  return { topic, weekKey: key, weeklyRanking: rows, allTimeRanking: rows.map((r, i) =>
    ({ ...r, nickname: "歴代" + (i + 1) + "号", method: "roman" })),
    weeklyTotalPlays: players, weeklyTotalPlayers: players, allTimeTotalPlayers: players, allTimeTotalKeys: players * 100, weeklyTotalKeys: players * 60 };
}

function receipt(sent: OpenSubmission): OpenReceipt {
  const { method, correctKeys, missKeys, completedWords, nickname } = sent;
  const metrics = computeScoreMetrics(correctKeys, missKeys);
  const best = { score: metrics.score, method, rank: 1, isThisScore: true };
  return { nickname, playerId: "id-0", playerToken: "stored-id", weeklyBest: best, allTimeBest: best,
    result: {
      ...metrics, method, topic, id: "score", correctKeys, missKeys, completedWords, weekKey: key, serverWeekKey: key,
      isPersonalBest: true, personalBestDiff: null,
    } };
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
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit) => {
    if (path.endsWith("/ranking")) return Response.json(list());
    if (path.endsWith("v2/sessions")) return Response.json({ ...JSON.parse(String(options.body)), sessionId: "s", seed: 0, startedAt: Date.now() });
    if (path.endsWith("v2/scores")) return Response.json(receipt(JSON.parse(String(options.body))));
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

async function finish(type = true) {
  await click("スタート");
  await advance(3000);
  if (type) {
    const first = host.querySelector(".prompt-guide")!.textContent![0];
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: first })); });
  }
  await advance(60000);
  expect(host.querySelector(".challenge-result")).not.toBeNull();
}

it("keeps the receipt if its GET fails and replaces both periods only on a manual refresh", async () => {
  const get = vi.spyOn(api, "getOpenRanking");
  const send = vi.spyOn(api, "submitOpenScore");
  await show();
  await finish();
  get.mockRejectedValueOnce(new Error("offline"));
  await click("番付に登録");
  expect(host.textContent).toContain("公開番付に登録しました");
  expect(host.textContent).toContain("番付を取得できません");
  expect(host.textContent).not.toMatch(/週間1号|まだ記録が/);
  expect(share()).toContain(OPEN_WEEKLY_ENABLED ? "ローマ字｜12月14日の週 1位" : "ローマ字｜歴代 1位");
  expect(share()).not.toContain("stored-id");
  get.mockResolvedValueOnce(list(51));
  await click("番付を再読み込み");
  expect(host.querySelectorAll("tbody tr")).toHaveLength(20);
  expect(host.textContent).toContain("51人参加");
  await click("上位50件");
  expect(host.querySelectorAll("tbody tr")).toHaveLength(50);
  if (OPEN_WEEKLY_ENABLED) {
    expect(host.querySelector("tbody")?.textContent).toContain("週間50号かな");
    await click("歴代ベスト");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(20);
  } else {
    expect(host.querySelector(".open-ranking [role]")).toBeNull();
    expect(host.textContent).not.toMatch(/今週|週間|対象週|日の週/);
    expect(host.textContent).toContain("歴代50号ローマ字");
  }
  expect(host.textContent).toContain("累計 5,100 打鍵");
  expect(host.querySelector("tbody")?.textContent).toContain("歴代1号ローマ字");
  expect(get).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenCalledOnce();
  expect(host.querySelector(".open-register-done")).not.toBeNull();
});

it.each(["method", "week", "topic", "count", "grade", "keys"])("hides both lists after an invalid %s instead of retrying or guessing", async kind => {
  const data = list();
  const old = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) =>
    String(input).endsWith("/ranking") ? Response.json(data) : old(input, init));
  if (kind === "week") data.weekKey = "2026-W50";
  if (kind === "topic") data.topic = "physics";
  if (kind === "keys") Reflect.deleteProperty(data, "allTimeTotalKeys");
  if (kind === "count") data.weeklyTotalPlayers++;
  if (kind === "grade") data.allTimeRanking[0].rankGrade = "S+";
  if (kind === "method") Reflect.deleteProperty(data.allTimeRanking[0], "method");
  const read = vi.spyOn(api, "getOpenRanking");
  await show();
  await advance(16000);
  if (kind === "week" && !OPEN_WEEKLY_ENABLED) {
    expect(host.textContent).toContain("歴代1号");
    expect(read).toHaveBeenCalledOnce();
    return;
  }
  if (OPEN_WEEKLY_ENABLED) await click("歴代ベスト");
  expect(host.textContent).toContain("番付を取得できません");
  expect(host.textContent).not.toMatch(/週間1号|歴代1号|0人参加/);
  expect(read).toHaveBeenCalledOnce();
  Object.assign(data, list());
  await click("番付を再読み込み");
  expect(host.textContent).toContain("歴代1号");
  if (OPEN_WEEKLY_ENABLED) {
    await click("今週");
    expect(host.textContent).toContain("週間1号");
  }
  await click("番付を更新");
  expect(read).toHaveBeenCalledTimes(3);
});

for (const weekly of [false, true]) {
  it.each([50, 51])(`shares confirmed rank %i with only 50 rows visible (weekly=${weekly})`, async rank => {
    vi.spyOn(flags, "OPEN_WEEKLY_ENABLED", "get").mockReturnValue(weekly);
    vi.spyOn(api, "getOpenRanking").mockResolvedValue(list(52));
    vi.spyOn(api, "submitOpenScore").mockImplementationOnce(async (_, sent) => {
      const data = receipt(sent);
      return {
        ...data,
        weeklyBest: { ...data.weeklyBest, rank: weekly ? rank : rank - 1 },
        allTimeBest: { ...data.allTimeBest, rank: weekly ? rank + 1 : rank },
      };
    });
    await show();
    await finish();
    await click("番付に登録");
    await click("上位50件");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(50);
    expect(host.querySelector("tbody")?.textContent).toContain(weekly ? "週間50号" : "歴代50号");
    expect(share()).toContain(weekly ? `12月14日の週 ${rank}位` : `歴代 ${rank}位`);
    expect(share()).not.toContain(weekly ? "歴代" : "日の週");
  });
}

it.each([false, true])("does not share an earlier tied best or its method (weekly=%s)", async weekly => {
  vi.spyOn(flags, "OPEN_WEEKLY_ENABLED", "get").mockReturnValue(weekly);
  await show();
  await finish();
  vi.spyOn(api, "submitOpenScore").mockImplementationOnce(async (_, sent) => {
    const data = receipt(sent);
    const earlier = { ...data.allTimeBest, method: "kana" as const, rank: 51, isThisScore: false };
    return { ...data, weeklyBest: earlier, allTimeBest: earlier, result: { ...data.result, isPersonalBest: false } };
  });
  await click("番付に登録");
  expect(host.textContent).toContain("（かな） 51位");
  expect(share()).toContain("ローマ字");
  expect(share()).not.toMatch(/位|かな/);
});

it("offers the original request after a malformed confirmation and rechecks manual copy on Monday", async () => {
  await show();
  await finish();
  const send = vi.spyOn(api, "submitOpenScore");
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ playerToken: "do-not-store", result: { id: "score" } }));
  act(() => { boardOnly().click(); });
  await click("番付に登録");
  expect(share()).not.toContain("位");
  expect(localStorage.getItem(tokenKey)).toBeNull();
  expect(boardOnly().disabled).toBe(true);
  await click("同じ内容で再送");
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
  expect(send.mock.calls[1][1].shareOnX).toBe(false);
  expect(localStorage.getItem(tokenKey)).toBe("stored-id");
  await click("結果をコピー");
  const area = host.querySelector("textarea")!;
  expect(area.value).toContain(OPEN_WEEKLY_ENABLED ? "12月14日の週 1位" : "歴代 1位");
  vi.setSystemTime(new Date("2026-12-21T00:00:00+09:00"));
  const setData = vi.fn();
  const copy = new Event("copy", { cancelable: true, bubbles: true });
  Object.defineProperty(copy, "clipboardData", { value: { setData } });
  area.dispatchEvent(copy);
  if (OPEN_WEEKLY_ENABLED) {
    expect(setData).toHaveBeenCalledWith("text/plain", expect.stringContaining("ローマ字"));
    expect(setData.mock.calls[0][1]).not.toContain("位");
  } else {
    expect(copy.defaultPrevented).toBe(false);
    expect(area.value).toContain("ローマ字｜歴代 1位");
  }
  await click("もう一度打つ");
  await finish();
  expect(boardOnly().checked).toBe(true);
});

it.each(["close", "unmount", "retry"])("discards an interrupted registration's response (%s)", async action => {
  let finishRequest!: () => void;
  const send = vi.spyOn(api, "submitOpenScore").mockImplementationOnce((_, sent) =>
    new Promise(resolve => { finishRequest = () => resolve({ ...receipt(sent), playerToken: "late-credential" }); }));
  await show();
  await finish();
  await click("番付に登録");
  if (action === "unmount") {
    await act(async () => root.render(null));
  } else {
    act(() => { window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); });
    act(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
    if (action === "retry") await click("同じ内容で再送");
    else await click("再送せずに記録票を閉じる");
  }
  await act(async () => finishRequest());
  expect(localStorage.getItem(tokenKey)).toBe(action === "retry" ? "stored-id" : null);
  expect(send).toHaveBeenCalledTimes(action === "retry" ? 2 : 1);
});

it.each(["revision_mismatch", "session_expired", "result_unavailable"])("closes registration on %s but leaves practice actions", async code => {
  await show();
  await finish();
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: "説明 " + code, code }, { status: 400 }));
  await click("番付に登録");
  expect(host.textContent).toContain("説明 " + code);
  expect(host.textContent).not.toContain("同じ内容で再送");
  expect(host.querySelector("form")).toBeNull();
  expect(share()).not.toContain("位");
  await click("もう一度打つ");
  expect(host.querySelector(".exercise-start")).not.toBeNull();
});

it("stops on a revision mismatch, but plays the selected method locally after a faulty echo", async () => {
  await show();
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ code: "revision_mismatch", error: "old" }, { status: 409 }));
  await click("スタート");
  expect(host.textContent).toContain("再読み込みしてください");
  expect(host.querySelector(".start-countdown")).toBeNull();
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ method: "kana", sessionId: "wrong" }));
  await finish();
  expect(host.textContent).toContain("今回の記録（ローマ字）");
  expect(host.textContent).toContain("番付に登録できません");
  expect(host.querySelector("form")).toBeNull();
});

it("does not rank a zero, restores history only at the selector and isolates the portable edition", async () => {
  vi.setSystemTime(new Date("2026-12-20T23:45:00+09:00"));
  await show();
  await finish(false);
  expect(host.textContent).toContain("0点の記録");
  await advance(360000);
  expect(host.textContent).toContain("0点の記録");
  sessionStorage.setItem(methodKey, "kana");
  act(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  expect(host.textContent).toContain("今回の記録（ローマ字）");
  await click("もう一度打つ");
  expect(host.querySelector(".practice-method [aria-pressed=true]")?.textContent).toBe("かな入力（JIS）");
  await act(async () => root.render(null));
  const read = vi.spyOn(Storage.prototype, "getItem");
  vi.mocked(fetch).mockClear();
  await show("test.png");
  expect(host.querySelector(".practice-method, .open-ranking")).toBeNull();
  expect(read).not.toHaveBeenCalledWith(methodKey);
  await finish();
  expect(fetch).not.toHaveBeenCalled();
  expect(host.querySelector(".open-register-box")).toBeNull();
  expect(getJstWeekKey()).toBe(key);
});

it.each([true, false])("expires only the unsubmitted form at 6 minutes plus 1 ms (pending %s)", async pending => {
  await show();
  await finish();
  const submit = vi.spyOn(api, "submitOpenScore");
  if (pending) {
    submit.mockRejectedValueOnce(new TypeError("offline"));
    await click("番付に登録");
  }
  await advance(360000 - 63000);
  expect(host.querySelector("form")).not.toBeNull();
  await advance(1);
  if (pending) {
    await click("同じ内容で再送");
    expect(host.textContent).toContain("公開番付に登録しました");
    expect(submit.mock.calls[0]).toEqual(submit.mock.calls[1]);
  } else {
    expect(host.querySelector("form")).toBeNull();
    expect(host.textContent).toContain("登録の有効期限が切れました");
    expect(submit).not.toHaveBeenCalled();
  }
});

it.each(["physics", "quantum"] as const)("rotates Q1 after an interrupted %s round, but not a cancelled countdown", async topic => {
  const start = vi.spyOn(api, "startOpenSession");
  const submit = vi.spyOn(api, "submitOpenScore");
  await act(async () => root.render(createElement(ChallengePage, { topic })));
  await click("スタート");
  act(() => host.querySelector<HTMLButtonElement>(".exercise-abort")!.click());
  await click("スタート");
  await advance(3000);
  expect(start.mock.calls[1][1].firstWordId).toBe(start.mock.calls[0][1].firstWordId);
  const first = host.querySelector(".prompt-japanese")!.textContent;
  act(() => host.querySelector<HTMLButtonElement>(".exercise-abort")!.click());
  await click("かな入力（JIS）");
  await click("スタート");
  await advance(3000);
  expect(start.mock.calls[2][1].firstWordId).not.toBe(start.mock.calls[0][1].firstWordId);
  expect(host.querySelector(".prompt-japanese")!.textContent).not.toBe(first);
  expect(submit).not.toHaveBeenCalled();
});

it("uses the first player token obtained by a newer document before BFCache restoration", async () => {
  await show();
  const send = vi.spyOn(api, "submitOpenScore");
  act(() => { window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); });
  localStorage.setItem(tokenKey, "newer-token");
  localStorage.setItem(nicknameKey, "復帰後");
  localStorage.setItem("dakenbu_open_player_id", "id-0");
  act(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  expect(host.querySelector(".open-ranking tbody")?.textContent).toContain("あなた");
  await finish();
  await click("番付に登録");
  expect(send.mock.calls[0][1]).toMatchObject({ playerToken: "newer-token", nickname: "復帰後" });
});

it.each(["sessions", "scores", "ranking", "revision"])("ignores a %s response after 15s even before the timer runs", async endpoint => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  const clock = performance.now.bind(performance);
  let offset = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock() + offset);
  const send = vi.spyOn(api, "submitOpenScore");
  const delay = (ms: number) => vi.mocked(fetch).mockImplementationOnce(async (input, init) => {
    const response = await original(input, init);
    offset += ms;
    return endpoint === "revision" ? Response.json({ code: "revision_mismatch", error: "old" }, { status: 409 }) : response;
  });
  if (endpoint === "ranking") {
    delay(15001);
    await show();
    expect(host.textContent).toContain("番付を取得できません");
    delay(14999);
    await click("番付を再読み込み");
    expect(host.textContent).toContain(OPEN_WEEKLY_ENABLED ? "週間1号" : "歴代1号");
    return;
  }
  await show();
  if (endpoint === "scores") {
    delay(14999);
    await finish();
    delay(15001);
    await click("番付に登録");
    expect(localStorage.getItem(tokenKey)).toBeNull();
    expect(share()).not.toContain("位");
    delay(14999);
    await click("同じ内容で再送");
    expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
    expect(host.textContent).toContain("公開番付に登録しました");
    return;
  }
  delay(15001);
  await click("スタート");
  expect(host.textContent).toContain("番付に登録できません");
  expect(host.querySelector(".start-countdown")).not.toBeNull();
  expect(host.textContent).not.toContain("再読み込みしてください");
});

it.each(["timer", "history", "in-flight"])("stops offering recovery only after minute 66 (%s)", async mode => {
  await show();
  await finish();
  const submit = vi.spyOn(api, "submitOpenScore").mockRejectedValueOnce(new TypeError("lost response"));
  await click("番付に登録");
  await advance(66 * 60000 - 63000);
  expect(host.textContent).toContain("同じ内容で再送");
  if (mode === "in-flight") {
    let confirm!: () => void;
    submit.mockImplementationOnce((_, sent) => new Promise(resolve => {
      confirm = () => resolve(receipt(sent));
    }));
    await click("同じ内容で再送");
    expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
    await advance(1);
    await act(async () => confirm());
    expect(host.textContent).toContain("公開番付に登録しました");
    return;
  }
  if (mode === "history") {
    vi.setSystemTime(Date.now() + 1);
    act(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  } else await advance(1);
  expect(host.textContent).toContain("この回の登録結果はこれ以上確認できません");
  expect(host.textContent).not.toMatch(/同じ内容で再送|登録の有効期限が切れ/);
  expect(host.querySelector("form")).toBeNull();
  expect(submit).toHaveBeenCalledOnce();
  expect(share()).not.toContain("位");
  await click("結果をコピー");
  await click("もう一度打つ");
  expect(host.querySelector(".exercise-start")).not.toBeNull();
});

it("keeps the starting method through a history restore while waiting for the session", async () => {
  await show();
  const original = vi.mocked(fetch).getMockImplementation()!;
  let release!: () => void;
  vi.mocked(fetch).mockImplementationOnce(async (input, init) => {
    await new Promise<void>(resolve => { release = resolve; });
    return original(input, init);
  });
  await click("スタート");
  sessionStorage.setItem(methodKey, "kana");
  act(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  await act(async () => release());
  await advance(3000);
  expect(host.querySelector(".prompt input")).not.toBeNull();
  expect(host.querySelector("[data-kana-board]")).toBeNull();
  await advance(60000);
  expect(host.textContent).toContain("今回の記録（ローマ字）");
  await click("もう一度打つ");
  expect(host.querySelector(".practice-method [aria-pressed=true]")?.textContent).toBe("かな入力（JIS）");
});
