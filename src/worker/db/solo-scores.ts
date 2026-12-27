import { computeScoreMetrics, getJstWeekKey, getRankGrade } from "../../shared/scoring";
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
  db: D1Database, session: OpenSession, scoreId: string,
  verified: VerifiedScore | undefined, canRetry: boolean,
  nickname: string, player?: typeof openPlayers.$inferSelect,
) {
  if (verified) {
    const { metrics, totals } = verified;
    const playerId = player?.id ?? crypto.randomUUID();
    const playerToken = player?.playerToken ?? crypto.randomUUID();
    // Claim the timestamp in D1, not before the batch waits for its turn.
    // 'now' is constant for the first statement. Close an expired claim in
    // the same transaction before it can create or rename a player.
    const [, closed, , insert] = await db.batch([
      db.prepare(`UPDATE open_play_sessions SET registered_at = CAST(round(unixepoch('subsec') * 1000) AS INTEGER)
        WHERE id = ?1 AND topic = ?2 AND consumed = 0`).bind(session.id, session.topic),
      db.prepare(`DELETE FROM open_play_sessions
        WHERE id = ?1 AND topic = ?2 AND consumed = 0 AND registered_at > expires_at`).bind(session.id, session.topic),
      player
        ? db.prepare(`UPDATE open_players SET nickname = ?1, updated_at = s.registered_at
            FROM open_play_sessions s
            WHERE open_players.id = ?2 AND s.id = ?3 AND s.topic = ?4 AND s.consumed = 0`)
          .bind(nickname, playerId, session.id, session.topic)
        : db.prepare(`INSERT INTO open_players (id, player_token, nickname, created_at, updated_at)
            SELECT ?1, ?2, ?3, registered_at, registered_at FROM open_play_sessions
            WHERE id = ?4 AND topic = ?5 AND consumed = 0`)
          .bind(playerId, playerToken, nickname, session.id, session.topic),
      db.prepare(`INSERT INTO open_scores (id, topic, player_id, score, keys_per_sec,
          accuracy, correct_keys, miss_keys, completed_words, week_key, created_at, method)
        SELECT ?1, topic, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
          strftime('%G-W%V', registered_at / 1000, 'unixepoch', '+9 hours'), registered_at, method
        FROM open_play_sessions WHERE id = ?9 AND topic = ?10 AND consumed = 0
        RETURNING week_key AS weekKey, created_at AS registeredAt`)
        .bind(scoreId, playerId, metrics.score, metrics.keysPerSec, metrics.accuracy,
          totals.correctKeys, totals.missKeys, totals.completedWords, session.id, session.topic),
      db.prepare("UPDATE open_play_sessions SET consumed = 1 WHERE id = ?1 AND topic = ?2 AND consumed = 0")
        .bind(session.id, session.topic),
    ]);
    if (closed.meta.changes === 1) return "expired" as const;
    if (insert.meta.changes === 1) {
      const { weekKey, registeredAt } = insert.results[0] as { weekKey: string; registeredAt: number };
      return { created: true as const, playerId, playerToken, weekKey, registeredAt, method: session.method, ...verified };
    }
  }
  if (!canRetry) return null;
  const row = await db.prepare(`SELECT s.player_id AS playerId, p.player_token AS playerToken, s.method, s.score,
      s.keys_per_sec AS keysPerSec, s.accuracy,
      s.correct_keys AS correctKeys, s.miss_keys AS missKeys, s.completed_words AS completedWords, s.week_key AS weekKey
    FROM open_scores s JOIN open_players p ON p.id = s.player_id WHERE s.id = ?1 AND s.topic = ?2`)
    .bind(scoreId, session.topic).first<SavedScore & {
      playerId: string; playerToken: string; method: OpenSession["method"]; score: number; keysPerSec: number; accuracy: number;
    }>();
  if (!row || row.method !== session.method) return null;
  const { playerId, playerToken, method, weekKey, correctKeys, missKeys, completedWords, score, keysPerSec, accuracy } = row;
  return {
    created: false as const, playerId, playerToken, method, weekKey,
    totals: { correctKeys, missKeys, completedWords },
    metrics: { score, keysPerSec, accuracy, wpm: Math.round(correctKeys / 5), rankGrade: getRankGrade(score) },
  };
}
