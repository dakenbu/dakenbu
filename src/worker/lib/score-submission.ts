import { z } from "zod";
import type { ReadingPrompt } from "../../shared/reading-variants";
import { GAME_DURATION_SEC, MAX_PLAUSIBLE_KEYS_PER_SEC, MAX_SOLO_MISSES, SCORE_RECOVERY_MS, computeScoreMetrics, type ComputedScoreMetrics } from "../../shared/scoring";
import type { ScoreSubmissionPayload, WordPlayLog } from "../../shared/types";
import { isValidWordKeyCount, type WordKeyCountCache } from "../../shared/word-typing";
import { sha256Base64Url } from "./crypto";

// After the normal deadline, only an exact retry of a committed score can
// be recovered. Bound that lookup independently of the cleanup schedule.
export { SCORE_RECOVERY_MS };

export function scoreSessionExpired(session: { consumed: number; expiresAt: number }, now: number) {
  return now > session.expiresAt + (session.consumed ? SCORE_RECOVERY_MS : 0);
}

const gameMs = GAME_DURATION_SEC * 1000;
const maxDurationMs = gameMs + 10_000;
const toleranceMs = 5_000;
const maxCompleted = GAME_DURATION_SEC * MAX_PLAUSIBLE_KEYS_PER_SEC;

// Solo room and public challenge submissions share the same timing and log format.
// Live rounds validate their own fixed word order and stricter timing.
export const soloScoreFields = {
  submissionId: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  durationMs: z.number().int().min(5000).max(maxDurationMs),
  correctKeys: z.number().int().min(0).max(3000),
  missKeys: z.number().int().min(0).max(MAX_SOLO_MISSES),
  completedWords: z.number().int().min(0).max(maxCompleted),
  wordLogs: z.array(z.object({
    wordId: z.string(),
    completedAtMs: z.number().int().min(0),
    correctKeys: z.number().int().min(0),
    missKeys: z.number().int().min(0).max(MAX_SOLO_MISSES),
    completed: z.boolean(),
  })).max(maxCompleted + 1), // The final word may have only a miss.
};

// A retry must present the same random key, session, identity, logs and
// publication choices. Never return a player token based on a public score ID.
export function submissionScoreId(kind: "room" | "open" | "open-v2", scope: string, body: { submissionId?: string }) {
  return body.submissionId
    ? sha256Base64Url(JSON.stringify([kind, scope, body]))
    : crypto.randomUUID();
}

export function scoreTimingError(elapsedMs: number, durationMs: number) {
  if (elapsedMs < gameMs - toleranceMs) return "経過時間が不整合のためスコアを拒否しました";
  if (durationMs > Math.min(maxDurationMs, elapsedMs + toleranceMs)) return "プレイ時間が不整合のためスコアを拒否しました";
  return null;
}

export interface VerifiedScore {
  metrics: ComputedScoreMetrics;
  totals: Pick<ScoreSubmissionPayload, "correctKeys" | "missKeys" | "completedWords">;
}

// Only verified logs count toward a score. A caller can reuse the cache across
// requests for immutable public prompts. Custom room words use a fresh cache.
export function verifySoloScore(
  logs: readonly WordPlayLog[],
  findWord: (id: string, index: number) => ReadingPrompt | undefined,
  keyCounts: WordKeyCountCache = new Map(),
): VerifiedScore | { error: string } {
  return verifySoloLogs(logs, (log, index) => {
    const word = findWord(log.wordId, index);
    if (!word) return "不正なお題IDが含まれています";
    if (!isValidWordKeyCount(word, log, keyCounts)) return "打鍵数に異常値が検出されました";
  });
}

export function verifySoloLogs(
  logs: readonly WordPlayLog[],
  checkWord: (log: WordPlayLog, index: number) => string | undefined,
): VerifiedScore | { error: string } {
  let correctKeys = 0;
  let missKeys = 0;
  let completedWords = 0;
  let previousMs = 0;
  for (const [index, log] of logs.entries()) {
    if (log.completedAtMs < previousMs || log.completedAtMs > gameMs + toleranceMs) {
      return { error: "プレイ時刻に異常値が検出されました" };
    }
    previousMs = log.completedAtMs;
    if (!log.completed && (index !== logs.length - 1 || (log.correctKeys === 0 && log.missKeys === 0))) {
      return { error: "プレイログの形式が不正です" };
    }
    const error = checkWord(log, index);
    if (error) return { error };
    if (log.completed) completedWords++;
    correctKeys += log.correctKeys;
    missKeys += log.missKeys;
    if (missKeys > MAX_SOLO_MISSES) return { error: "ミス数が上限を超えています" };
  }

  const metrics = computeScoreMetrics(correctKeys, missKeys, gameMs);
  if (metrics.keysPerSec > MAX_PLAUSIBLE_KEYS_PER_SEC) {
    return { error: "物理的に不可能な打鍵速度のため拒否しました" };
  }
  return { metrics, totals: { correctKeys, missKeys, completedWords } };
}
