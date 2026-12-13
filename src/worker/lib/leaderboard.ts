import { GAME_DURATION_SEC } from "../../shared/scoring";

interface Score {
  memberId: string;
  score: number;
  createdAt: number;
  weekKey: string;
}

// A tied score belongs to the first player to reach it.
function compare(a: Score, b: Score) {
  return b.score - a.score || a.createdAt - b.createdAt || a.memberId.localeCompare(b.memberId);
}

export function rankedBests<T extends Score>(scores: T[], weekKey?: string): T[] {
  const best = new Map<string, T>();
  for (const row of scores) {
    if (weekKey !== undefined && row.weekKey !== weekKey) continue;
    const previous = best.get(row.memberId);
    if (!previous || compare(row, previous) < 0) best.set(row.memberId, row);
  }
  return [...best.values()].sort(compare);
}

export function priorRecords<T extends Score & { id: string }>(
  scores: T[], scoreId: string, memberId: string, weekKey: string,
) {
  let previousLeader: T | null = null;
  let previousPersonalBest: number | null = null;
  for (const row of scores) {
    if (row.id === scoreId) continue;
    if (row.memberId === memberId && (previousPersonalBest === null || row.score > previousPersonalBest)) {
      previousPersonalBest = row.score;
    }
    if (row.weekKey === weekKey && (!previousLeader || compare(row, previousLeader) < 0)) {
      previousLeader = row;
    }
  }
  return { previousLeader, previousPersonalBest };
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
