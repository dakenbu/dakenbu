import { GAME_DURATION_SEC, getRankGrade } from "../../shared/scoring";
import type { GrowthEntry, RankingEntry } from "../../shared/types";

export interface BestScoreRow {
  id: string;
  memberId: string;
  nickname: string;
  score: number;
  keysPerSec: number;
  accuracy: number;
  completedWords: number;
  weekKey: string;
  createdAt: number;
}

// Keep the SQL order and expose only the fields intended for the in-app ranking.
export function toRankingEntries(rows: readonly BestScoreRow[]): RankingEntry[] {
  return rows.map((row, index) => ({
    rank: index + 1,
    memberId: row.memberId,
    nickname: row.nickname,
    score: row.score,
    rankGrade: getRankGrade(row.score),
    keysPerSec: row.keysPerSec,
    accuracy: row.accuracy,
    completedWords: row.completedWords,
    achievedAt: row.createdAt,
  }));
}

export async function fetchWeeklyGrowth(
  db: D1Database, roomId: string, weekKey: string,
): Promise<GrowthEntry[]> {
  const result = await db.prepare(`WITH prior AS (
      SELECT member_id, pack_id, MAX(score) AS previousBest FROM scores
      WHERE room_id = ?1 AND week_key <> ?2 GROUP BY member_id, pack_id
    ), current AS (
      SELECT member_id, pack_id, MAX(score) AS currentBest FROM scores
      WHERE room_id = ?1 AND week_key = ?2 GROUP BY member_id, pack_id
    ), gains AS (
      SELECT c.member_id AS memberId, m.nickname, p.previousBest, c.currentBest,
        c.currentBest - p.previousBest AS improvement,
        ROW_NUMBER() OVER (
          PARTITION BY c.member_id
          ORDER BY c.currentBest - p.previousBest DESC, c.pack_id ASC
        ) AS memberPosition
      FROM current c JOIN prior p ON p.member_id = c.member_id AND p.pack_id = c.pack_id
      JOIN room_members m ON m.id = c.member_id
      WHERE p.previousBest > 0 AND c.currentBest > p.previousBest
    ) SELECT memberId, nickname, previousBest, currentBest, improvement
      FROM gains WHERE memberPosition = 1
      ORDER BY improvement DESC, memberId ASC LIMIT 5`)
    .bind(roomId, weekKey)
    .all<Omit<GrowthEntry, "improvementPct">>();
  return result.results.map((row) => ({
    ...row,
    improvementPct: Math.round((row.improvement / row.previousBest) * 100),
  }));
}

export type PodiumEntry = { nickname: string; score: number };

export function podiumLines(top3: PodiumEntry[], escape: (text: string) => string) {
  return top3.map(({ nickname, score }, i) =>
    `${["🥇", "🥈", "🥉"][i]} ${escape(nickname.replace(/[\r\n]+/g, " "))}　${score.toLocaleString("ja-JP")} pt`
  );
}

export function challengeActions(event: { roomUrl: string; rankingUrl: string }) {
  return [
    { title: `${GAME_DURATION_SEC}秒で挑戦する`, url: event.roomUrl },
    { title: "番付を見る", url: event.rankingUrl },
  ];
}
