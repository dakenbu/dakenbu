import { afterEach, expect, it, vi } from "vitest";
import { computeScoreMetrics } from "../../shared/scoring";
import type { OpenReceipt, OpenSession, OpenSubmission } from "../../shared/types";
import { api } from "./api";
import { copyRank, registrationLimit, validReceipt, validStart, weekLabel } from "./open-result";

const topic = "quantum";
const session: OpenSession = {
  method: "kana", sessionId: "abc", seed: 0, firstWordId: "word", revision: "test", startedAt: 10,
};
const sent: OpenSubmission = {
  method: "kana", nickname: "部員", sessionId: "abc", submissionId: "a".repeat(32), shareOnX: false,
  correctKeys: 300, missKeys: 0, completedWords: 32, durationMs: 60000, wordLogs: [],
};
const sample: OpenReceipt = {
  playerId: "member", playerToken: "t".repeat(32), nickname: sent.nickname,
  result: {
    ...computeScoreMetrics(300, 0), topic, method: "kana", id: "score", correctKeys: 300, missKeys: 0,
    completedWords: 32, weekKey: "2026-W51", serverWeekKey: "2026-W51",
    isPersonalBest: false, personalBestDiff: null,
  },
  weeklyBest: { score: 3000, method: "kana", isThisScore: true, rank: 2 },
  allTimeBest: { score: 3200, method: "roman", isThisScore: false, rank: 4 },
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("checks all echoed start fields and the uint32 seed including zero", () => {
  expect(validStart(session, session)).toBe(true);
  expect(validStart({ ...session, seed: 0xffffffff }, session)).toBe(true);
  for (const patch of [{ method: "roman" as const }, { revision: "other" }, { firstWordId: "other" },
    { seed: -1 }, { seed: 0x100000000 }, { seed: 1.25 }, { startedAt: NaN }, { sessionId: " " }]) {
    expect(validStart({ ...session, ...patch }, session)).toBe(false);
  }
});

it("requires a complete, self-consistent receipt for this particular attempt", () => {
  expect(validReceipt(sample, topic, sent)).toBe(true);
  for (const field of ["result", "weeklyBest", "allTimeBest", "playerId", "playerToken", "nickname"]) {
    expect(validReceipt({ ...sample, [field]: undefined }, topic, sent)).toBe(false);
  }
  for (const field of Object.keys(sample.result)) {
    expect(validReceipt({ ...sample, result: { ...sample.result, [field]: undefined } }, topic, sent), field).toBe(false);
  }
  for (const patch of [
    { topic: "physics" }, { method: "roman" }, { score: 3001 }, { isPersonalBest: true },
    { weekKey: "2026-W54" }, { weekKey: "2026-W52" }, { serverWeekKey: "2025-W53" },
    { correctKeys: 299 }, { missKeys: 1 }, { completedWords: 33 }, { isPersonalBest: 0 }, { keysPerSec: null },
  ]) {
    expect(validReceipt({ ...sample, result: { ...sample.result, ...patch } } as OpenReceipt, topic, sent)).toBe(false);
  }
  for (const patch of [
    { method: "other" }, { method: "roman" }, { method: undefined }, { rank: 0 }, { rank: 1.1 },
    { score: 2999 }, { score: 3001 }, { score: 3201, isThisScore: false }, { isThisScore: "true" },
  ]) {
    expect(validReceipt({ ...sample, weeklyBest: { ...sample.weeklyBest, ...patch } } as OpenReceipt, topic, sent)).toBe(false);
  }
  const tie = { ...sample, weeklyBest: { ...sample.weeklyBest, method: "roman" as const, isThisScore: false } };
  expect(validReceipt(tie, topic, sent)).toBe(true);
  const selected = { ...sample.weeklyBest, rank: 4 };
  expect(validReceipt({ ...tie, allTimeBest: selected }, topic, sent)).toBe(false);
  expect(validReceipt({ ...sample, allTimeBest: selected }, topic, sent)).toBe(true);
});

it("checks Monday again on copy, including a tie that belongs to another attempt", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-20T23:59:59.999+09:00"));
  expect(weekLabel("2026-W51")).toBe("12月14日の週");
  expect(weekLabel("2026-W53")).toBe("12月28日の週");
  expect(weekLabel("2025-W01")).toBe("12月30日の週");
  expect(copyRank(sample, "")).toBe(2);
  expect(copyRank(null, "")).toBeUndefined();
  expect(copyRank(sample, "2026-W52")).toBeUndefined();
  expect(copyRank({ ...sample, weeklyBest: { ...sample.weeklyBest, isThisScore: false } }, "")).toBeUndefined();
  expect(copyRank({ ...sample, result: { ...sample.result, serverWeekKey: "2026-W52" } }, "")).toBeUndefined();
  vi.advanceTimersByTime(1);
  expect(copyRank(sample, "2026-W51")).toBeUndefined();
});

it.each(["sessions", "scores", "ranking"])("ends the %s wait after 15 seconds, even if the late response ignores abort", async path => {
  vi.useFakeTimers();
  let respond!: (value: Response) => void;
  const send = vi.fn((_path: string, _options: RequestInit) => new Promise<Response>(resolve => { respond = resolve; }));
  vi.stubGlobal("fetch", send);
  const promise = path === "sessions" ? api.startOpenSession(topic, session)
    : path === "scores" ? api.submitOpenScore(topic, sent) : api.getOpenRanking(topic);
  const result = expect(promise).rejects.toThrow("unconfirmed");
  await vi.advanceTimersByTimeAsync(14999);
  const [url, options] = send.mock.calls[0];
  expect(url).toBe("/api/open/quantum/" + (path === "ranking" ? path : "v2/" + path));
  expect(options.signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(options.signal?.aborted).toBe(true);
  await result;
  respond(Response.json(path === "sessions" ? session : sample));
  await vi.advanceTimersByTimeAsync(1000);
  expect(send).toHaveBeenCalledOnce();
});

it("explains local limits before registration", () => {
  const eligible = { score: 1, correctKeys: 1080, missKeys: 3000 };
  expect(registrationLimit(eligible)).toBeUndefined();
  expect(registrationLimit({ ...eligible, missKeys: 3001 })).toContain("3,000");
  expect(registrationLimit({ ...eligible, correctKeys: 1081 })).toContain("1,080");
  expect(registrationLimit({ ...eligible, score: 0 })).toContain("0点");
});
