import { computeScoreMetrics, GAME_DURATION_SEC, getJstWeekKey, getRankGrade, MAX_PLAUSIBLE_KEYS_PER_SEC, MAX_SOLO_MISSES } from "../../shared/scoring";
import type { InputMethod, OpenBest, OpenRankingResponse, OpenReceipt, OpenSession, OpenStart, OpenSubmission, ScoreResultData } from "../../shared/types";

export const methodName = { roman: "ローマ字", kana: "かな" } as const;

export function registrationLimit(result: Pick<ScoreResultData, "score" | "correctKeys" | "missKeys">) {
  const maxKeys = GAME_DURATION_SEC * MAX_PLAUSIBLE_KEYS_PER_SEC;
  if (!result.score) return "0点の記録は番付に登録できません。";
  if (result.correctKeys > maxKeys) return `正打数が${maxKeys.toLocaleString("ja-JP")}を超えたため、番付に登録できません。`;
  if (result.missKeys > MAX_SOLO_MISSES) return `ミス数が${MAX_SOLO_MISSES.toLocaleString("ja-JP")}を超えたため、番付に登録できません。`;
}

function monday(key: string) {
  const date = new Date(Date.UTC(Number(key.slice(0, 4)), 0, 4));
  date.setUTCDate(5 - (date.getUTCDay() || 7) + (Number(key.slice(6)) - 1) * 7);
  return date;
}

function validWeek(key: string) {
  return typeof key === "string" && /^\d{4}-W\d{2}$/.test(key) && getJstWeekKey(monday(key)) === key;
}

export function weekLabel(key: string) {
  const date = monday(key);
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日の週`;
}

export function copyRank(receipt: OpenReceipt | null, knownWeek: string) {
  if (!receipt) return;
  const { result, weeklyBest } = receipt;
  const localWeek = getJstWeekKey();
  if (weeklyBest.isThisScore && result.weekKey === result.serverWeekKey &&
      result.weekKey === (localWeek > knownWeek ? localWeek : knownWeek)) {
    return weeklyBest.rank;
  }
}

function text(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 && value === value.trim();
}

function method(value: unknown): value is InputMethod {
  return value === "roman" || value === "kana";
}

function count(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function validStart(session: OpenSession, start: OpenStart) {
  return text(session?.sessionId) && session.sessionId.length <= 128 && count(session.startedAt) &&
    count(session.seed) && session.seed <= 0xffffffff && session.method === start.method &&
    session.firstWordId === start.firstWordId && session.revision === start.revision;
}

export function validReceipt(data: OpenReceipt, topic: string, sent: OpenSubmission) {
  if (!text(data?.playerId) || !text(data.playerToken) || data.playerToken.length < 8 || data.playerToken.length > 128 ||
      !text(data.nickname) || data.nickname !== sent.nickname.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim()) return false;
  const { result: r, weeklyBest: w, allTimeBest: a } = data;
  if (!text(r?.id) || r.topic !== topic || r.method !== sent.method ||
      !validWeek(r.weekKey) || !validWeek(r.serverWeekKey) || r.weekKey > r.serverWeekKey ||
      r.correctKeys !== sent.correctKeys || r.missKeys !== sent.missKeys || r.completedWords !== sent.completedWords) return false;
  const metrics = computeScoreMetrics(sent.correctKeys, sent.missKeys);
  if (r.score !== metrics.score || !r.score || r.rankGrade !== metrics.rankGrade || r.accuracy !== metrics.accuracy ||
      r.keysPerSec !== metrics.keysPerSec || r.wpm !== metrics.wpm || typeof r.isPersonalBest !== "boolean" ||
      !(r.personalBestDiff === null || (r.isPersonalBest && count(r.personalBestDiff) && r.personalBestDiff > 0))) return false;
  const valid = (best: OpenBest) => method(best?.method) && count(best.rank) && best.rank > 0 &&
    count(best.score) && typeof best.isThisScore === "boolean" &&
    (!best.isThisScore || (best.score === r.score && best.method === r.method));
  return valid(w) && valid(a) &&
    r.score <= w.score && w.score <= a.score && (!a.isThisScore || w.isThisScore) && (!r.isPersonalBest || a.isThisScore);
}

export function validRanking(data: OpenRankingResponse, topic: string) {
  const valid = (rows: OpenRankingResponse["weeklyRanking"], players: number) =>
    count(players) && Array.isArray(rows) && rows.length === Math.min(players, 50) &&
    rows.every((row, i) => method(row?.method) && row.rank === i + 1 && text(row.memberId) && text(row.nickname) &&
      count(row.score) && row.rankGrade === getRankGrade(row.score) && Number.isFinite(row.keysPerSec) &&
      Number.isFinite(row.accuracy) && count(row.completedWords) && count(row.achievedAt));
  return data?.topic === topic && validWeek(data.weekKey) && count(data.allTimeTotalKeys) && count(data.weeklyTotalKeys) && count(data.weeklyTotalPlays) &&
    valid(data.weeklyRanking, data.weeklyTotalPlayers) && valid(data.allTimeRanking, data.allTimeTotalPlayers);
}
