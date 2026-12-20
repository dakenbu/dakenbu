import { computeScoreMetrics } from "../../shared/scoring";
import type { ScoreResultData } from "../../shared/types";
import type { TypingRunSummary } from "../components/TypingGame";
import { siteOrigin } from "./site";

// Keep the usual tenth of a percent unless it would hide a miss. Even for
// very long runs, reserve 100% for a perfect run. Scoring uses the raw ratio.
export function practiceMetrics(correct: number, misses: number, durationMs?: number) {
  const metrics = computeScoreMetrics(correct, misses, durationMs);
  if (misses > 0 && metrics.accuracy === 100) {
    metrics.accuracy = Math.min(99.99, Math.round(correct * 10_000 / (correct + misses)) / 100);
  }
  return metrics;
}

export function formatAccuracy(value: number) {
  return value.toFixed(2).replace(/0$/, "");
}

export function practiceResult(summary: TypingRunSummary) {
  const { correctKeys, missKeys, durationMs, completedWords, maxCombo, missKeyCounts, completedHints } = summary;
  const result: ScoreResultData = {
    id: "practice",
    ...practiceMetrics(correctKeys, missKeys, durationMs),
    correctKeys,
    missKeys,
    completedWords,
    weeklyRank: 1,
    allTimeRank: 1,
    isPersonalBest: false,
    personalBestDiff: null,
    isNewWeeklyLeader: false,
    notifiedReason: null,
  };
  return { result, maxCombo, missKeyCounts, completedHints };
}

export type PracticeResult = ReturnType<typeof practiceResult>;

export function resultText(
  title: string,
  result: ScoreResultData,
  seconds: number,
  options?: { path?: string; weeklyRank?: number },
) {
  const rankSuffix = options?.weeklyRank ? `｜今週 ${options.weeklyRank}位` : "";
  const origin = siteOrigin();
  return [
    `「${title}」${seconds}秒で${result.completedWords}問${rankSuffix}`,
    `${result.score.toLocaleString("ja-JP")} pt（${result.rankGrade}）｜${result.keysPerSec} 打/秒｜正確率 ${result.accuracy}%`,
    "#打鍵部",
    ...(origin ? [`${origin}${options?.path ?? "/"}`] : []),
  ].join("\n");
}
