import { GAME_DURATION_SEC, getRankGrade } from "../../shared/scoring";
import type { RankingEntry } from "../../shared/types";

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
