import type { ChallengeId } from "../../shared/challenges";
import { getJstWeekKey } from "../../shared/scoring";
import type { InputMethod, OpenBest, OpenRankingResponse } from "../../shared/types";
import { toRankingEntries, type BestScoreRow } from "../lib/leaderboard";

const LIMIT = 50;
// Both the saved week and the current week use D1's clock, including the
// aggregate over an empty table. 'subsec' matches the registration statement.
const CURRENT_WEEK = "strftime('%G-W%V', unixepoch('subsec'), 'unixepoch', '+9 hours')";
type Ranked = BestScoreRow & { method: InputMethod; rank: number };

// Select the winning row before numbering players. The two tie breakers
// deliberately differ. Never group by method or rank only the first 50.
function standings(db: D1Database, topic: ChallengeId, week?: string, playerId?: string) {
  const args: string[] = [topic];
  if (week) args.push(week);
  if (playerId) args.push(playerId);
  return db.prepare(`WITH best AS (
      SELECT s.id, s.player_id AS memberId, s.method, p.nickname, s.score,
        s.keys_per_sec AS keysPerSec, s.accuracy, s.completed_words AS completedWords,
        s.week_key AS weekKey, s.created_at AS createdAt,
        ROW_NUMBER() OVER (
          PARTITION BY s.player_id ORDER BY s.score DESC, s.created_at ASC, s.rowid ASC
        ) AS bestPosition
      FROM open_scores s JOIN open_players p ON p.id = s.player_id
      WHERE s.topic = ? ${week ? "AND s.week_key = ?" : ""}
    ), ranked AS (
      SELECT *, ROW_NUMBER() OVER (ORDER BY score DESC, createdAt ASC, memberId ASC) AS rank
      FROM best WHERE bestPosition = 1
    )
    SELECT * FROM ranked ${playerId ? "WHERE memberId = ?" : "ORDER BY rank LIMIT " + LIMIT}`)
    .bind(...args);
}

function entries(results: unknown[]) {
  const rows = results as Ranked[];
  return toRankingEntries(rows).map((entry, i) => ({ ...entry, method: rows[i].method }));
}

export async function openRanking(db: D1Database, topic: ChallengeId, fixedWeek?: string): Promise<OpenRankingResponse> {
  // Guess the current week to avoid an extra DB round trip in the common case.
  // The legacy submission response always uses the score's fixed week.
  const weekKey = fixedWeek ?? getJstWeekKey(new Date(Date.now()));
  const [weekly, allTime, stats] = await db.batch([
    standings(db, topic, weekKey),
    standings(db, topic),
    db.prepare(`SELECT ${CURRENT_WEEK} AS currentWeek, COUNT(DISTINCT player_id) AS allTimeTotalPlayers,
      COALESCE(SUM(correct_keys), 0) AS allTimeTotalKeys,
      COUNT(DISTINCT CASE WHEN week_key = ?1 THEN player_id END) AS weeklyTotalPlayers,
      COALESCE(SUM(CASE WHEN week_key = ?1 THEN correct_keys ELSE 0 END), 0) AS weeklyTotalKeys,
      COALESCE(SUM(CASE WHEN week_key = ?1 THEN 1 ELSE 0 END), 0) AS weeklyTotalPlays
      FROM open_scores WHERE topic = ?2`).bind(weekKey, topic),
  ]);
  const { currentWeek, ...totals } = stats.results[0] as { currentWeek: string } & Pick<OpenRankingResponse,
    "allTimeTotalPlayers" | "allTimeTotalKeys" | "weeklyTotalPlayers" | "weeklyTotalKeys" | "weeklyTotalPlays">;
  // If the batch crossed midnight or the clocks disagree, read both periods
  // and all counters once more with the week observed in the same snapshot.
  if (fixedWeek === undefined && weekKey !== currentWeek) return openRanking(db, topic, currentWeek);
  return {
    topic, weekKey, ...totals,
    weeklyRanking: entries(weekly.results), allTimeRanking: entries(allTime.results),
  };
}

// A receipt reports this player's two best rows as of this confirmation.
// Compare against all OTHER attempts even on a replay of a winning tie.
export async function openBests(
  db: D1Database, topic: ChallengeId, weekKey: string, playerId: string, scoreId: string,
) {
  const [weekly, allTime, leader, previous] = await db.batch([
    standings(db, topic, weekKey, playerId),
    standings(db, topic, undefined, playerId),
    db.prepare(`SELECT player_id AS memberId, score FROM open_scores
      WHERE topic = ? AND week_key = ? AND id <> ?
      ORDER BY score DESC, created_at ASC, player_id ASC LIMIT 1`).bind(topic, weekKey, scoreId),
    db.prepare(`SELECT MAX(score) AS previousPersonalBest, ${CURRENT_WEEK} AS serverWeekKey
      FROM open_scores WHERE topic = ? AND player_id = ? AND id <> ?`).bind(topic, playerId, scoreId),
  ]);
  function best(row: Ranked): OpenBest {
    return { rank: row.rank, score: row.score, method: row.method, isThisScore: row.id === scoreId };
  }
  return {
    weeklyBest: best(weekly.results[0] as Ranked),
    allTimeBest: best(allTime.results[0] as Ranked),
    ...previous.results[0] as { previousPersonalBest: number | null; serverWeekKey: string },
    previousLeader: (leader.results[0] as { memberId: string; score: number } | undefined) ?? null,
  };
}
