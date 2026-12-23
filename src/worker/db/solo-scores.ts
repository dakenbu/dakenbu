import { computeScoreMetrics, getJstWeekKey } from "../../shared/scoring";
import type { VerifiedScore } from "../lib/score-submission";
import type { openPlayers, openPlaySessions, playSessions } from "./schema";

type RoomSession = typeof playSessions.$inferSelect;
type OpenSession = typeof openPlaySessions.$inferSelect;
type SavedScore = VerifiedScore["totals"] & { weekKey: string };

function recovered({ correctKeys, missKeys, completedWords, weekKey }: SavedScore) {
  return {
    created: false, weekKey,
    metrics: computeScoreMetrics(correctKeys, missKeys),
    totals: { correctKeys, missKeys, completedWords },
  };
}

// D1 serializes a batch and rolls it back on failure. Guard every write with
// the unused session, then consume it last. Concurrent losers write nothing.
export async function saveRoomScore(
  db: D1Database, session: RoomSession, scoreId: string, now: number,
  verified: VerifiedScore | undefined, canRetry: boolean,
) {
  if (verified) {
    const { metrics, totals } = verified;
    const weekKey = getJstWeekKey(new Date(now));
    const [insert] = await db.batch([
      db.prepare(`INSERT INTO scores (id, room_id, member_id, pack_id, score, keys_per_sec,
          accuracy, correct_keys, miss_keys, completed_words, week_key, created_at)
        SELECT ?1, room_id, member_id, pack_id, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
        FROM play_sessions WHERE id = ?10 AND room_id = ?11 AND member_id = ?12 AND consumed = 0`)
        .bind(scoreId, metrics.score, metrics.keysPerSec, metrics.accuracy,
          totals.correctKeys, totals.missKeys, totals.completedWords, weekKey, now,
          session.id, session.roomId, session.memberId),
      db.prepare(`UPDATE play_sessions SET consumed = 1
        WHERE id = ?1 AND room_id = ?2 AND member_id = ?3 AND consumed = 0`)
        .bind(session.id, session.roomId, session.memberId),
    ]);
    if (insert.meta.changes === 1) return { created: true, weekKey, ...verified };
  }
  if (!canRetry) return null;
  const row = await db.prepare(`SELECT correct_keys AS correctKeys, miss_keys AS missKeys,
      completed_words AS completedWords, week_key AS weekKey
    FROM scores WHERE id = ?1 AND room_id = ?2 AND member_id = ?3 AND pack_id = ?4`)
    .bind(scoreId, session.roomId, session.memberId, session.packId).first<SavedScore>();
  return row && recovered(row);
}

export async function saveOpenScore(
  db: D1Database, session: OpenSession, scoreId: string, now: number,
  verified: VerifiedScore | undefined, canRetry: boolean,
  nickname: string, player?: typeof openPlayers.$inferSelect,
) {
  if (verified) {
    const { metrics, totals } = verified;
    const weekKey = getJstWeekKey(new Date(now));
    const playerId = player?.id ?? crypto.randomUUID();
    const playerToken = player?.playerToken ?? crypto.randomUUID();
    const [, insert] = await db.batch([
      player
        ? db.prepare(`UPDATE open_players SET nickname = ?1, updated_at = ?2 WHERE id = ?3
            AND EXISTS (SELECT 1 FROM open_play_sessions WHERE id = ?4 AND topic = ?5 AND consumed = 0)`)
          .bind(nickname, now, playerId, session.id, session.topic)
        : db.prepare(`INSERT INTO open_players (id, player_token, nickname, created_at, updated_at)
            SELECT ?1, ?2, ?3, ?4, ?4 FROM open_play_sessions
            WHERE id = ?5 AND topic = ?6 AND consumed = 0`)
          .bind(playerId, playerToken, nickname, now, session.id, session.topic),
      db.prepare(`INSERT INTO open_scores (id, topic, player_id, score, keys_per_sec,
          accuracy, correct_keys, miss_keys, completed_words, week_key, created_at)
        SELECT ?1, topic, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10 FROM open_play_sessions
        WHERE id = ?11 AND topic = ?12 AND consumed = 0`)
        .bind(scoreId, playerId, metrics.score, metrics.keysPerSec, metrics.accuracy,
          totals.correctKeys, totals.missKeys, totals.completedWords, weekKey, now, session.id, session.topic),
      db.prepare("UPDATE open_play_sessions SET consumed = 1 WHERE id = ?1 AND topic = ?2 AND consumed = 0")
        .bind(session.id, session.topic),
    ]);
    if (insert.meta.changes === 1) return { created: true, playerId, playerToken, weekKey, ...verified };
  }
  if (!canRetry) return null;
  const row = await db.prepare(`SELECT s.player_id AS playerId, p.player_token AS playerToken,
      s.correct_keys AS correctKeys, s.miss_keys AS missKeys, s.completed_words AS completedWords, s.week_key AS weekKey
    FROM open_scores s JOIN open_players p ON p.id = s.player_id WHERE s.id = ?1 AND s.topic = ?2`)
    .bind(scoreId, session.topic).first<SavedScore & { playerId: string; playerToken: string }>();
  return row && { ...recovered(row), playerId: row.playerId, playerToken: row.playerToken };
}
