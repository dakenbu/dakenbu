import type { RankGrade } from "./types";

export const GAME_DURATION_SEC = 60;
export const MAX_PLAUSIBLE_KEYS_PER_SEC = 18;

export interface ComputedScoreMetrics {
  score: number;
  rankGrade: RankGrade;
  keysPerSec: number;
  wpm: number;
  accuracy: number;
}

/**
 * Compute official LabType score and derived metrics.
 * Formula: round(correctKeys * accuracyRatio^2 * 10)
 */
export function computeScoreMetrics(
  correctKeys: number,
  missKeys: number,
  durationMs: number = GAME_DURATION_SEC * 1000,
): ComputedScoreMetrics {
  const safeCorrect = Math.max(0, Math.floor(correctKeys));
  const safeMiss = Math.max(0, Math.floor(missKeys));
  const totalAttempts = safeCorrect + safeMiss;
  const accuracyRatio = totalAttempts > 0 ? safeCorrect / totalAttempts : 0;
  const accuracy = Math.round(accuracyRatio * 1000) / 10; // e.g. 96.4

  const score = Math.round(safeCorrect * accuracyRatio * accuracyRatio * 10);
  const seconds = Math.max(1, durationMs / 1000);
  const keysPerSec = Math.round((safeCorrect / seconds) * 100) / 100;
  const wpm = Math.round((safeCorrect / 5) * (60 / seconds));
  const rankGrade = getRankGrade(score);

  return {
    score,
    rankGrade,
    keysPerSec,
    wpm,
    accuracy,
  };
}

export function getRankGrade(score: number): RankGrade {
  if (score >= 3800) return "S+";
  if (score >= 3000) return "S";
  if (score >= 2200) return "A";
  if (score >= 1500) return "B";
  if (score >= 900) return "C";
  return "D";
}

/**
 * Returns ISO week key in JST (UTC+9), e.g. "2026-W50".
 * Resets every Monday 00:00 JST.
 */
export function getJstWeekKey(date: Date = new Date()): string {
  const jstMs = date.getTime() + 9 * 60 * 60 * 1000;
  const d = new Date(jstMs);
  // Compute whole calendar days so the time cannot advance the week number.
  d.setUTCHours(0, 0, 0, 0);
  // Set to nearest Thursday (ISO week rule) in UTC coordinates of shifted date
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

export function getJstDayKey(date: Date = new Date()): string {
  const jstMs = date.getTime() + 9 * 60 * 60 * 1000;
  const d = new Date(jstMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
