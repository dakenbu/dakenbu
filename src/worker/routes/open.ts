import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { z } from "zod";
import { type ChallengeId, canAnnounceNickname, isChallengeId, OPEN_NOTICE_LIMIT } from "../../shared/challenges";
import { CHALLENGE_WORDS } from "../../shared/physics-words";
import {
  GAME_DURATION_SEC,
  MAX_PLAUSIBLE_KEYS_PER_SEC,
  computeScoreMetrics,
  getJstWeekKey,
  getRankGrade,
} from "../../shared/scoring";
import { estimateKeystrokeBounds } from "../../shared/typing-engine";
import type {
  OpenRankingResponse,
  OpenScoreSubmitResponse,
  RankingEntry,
  ScoreResultData,
  WordItem,
} from "../../shared/types";
import * as schema from "../db/schema";
import type { AppBindings, OpenRankingUpdate } from "../lib/env";
import { checkSharedRateLimit, getClientIp } from "../lib/rate-limit";

const openRoutes = new Hono<{ Bindings: AppBindings }>();

// Give players up to 5 minutes after the 60s run to review their notes and decide to submit.
const OPEN_SESSION_GRACE_SEC = 300;
const RANKING_LIMIT = 50;

const WORD_MAPS: Record<ChallengeId, Map<string, WordItem>> = {
  quantum: new Map(CHALLENGE_WORDS.quantum.map((w) => [w.id, w])),
  physics: new Map(CHALLENGE_WORDS.physics.map((w) => [w.id, w])),
};

const submitOpenScoreSchema = z.object({
  nickname: z
    .string()
    .transform((s) => s.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim())
    .refine((s) => s.length >= 1, "ニックネームを入力してください")
    .refine((s) => s.length <= 24, "ニックネームは24文字以内で入力してください"),
  playerToken: z.string().trim().min(8).max(128).optional(),
  // Older forms only disclosed publication on the site's leaderboard.
  shareOnX: z.boolean().default(false),
  sessionId: z.string().trim().min(1).max(128),
  durationMs: z.number().int().min(5000).max(GAME_DURATION_SEC * 1000 + 10_000),
  correctKeys: z.number().int().min(0).max(3000),
  missKeys: z.number().int().min(0).max(3000),
  completedWords: z.number().int().min(0).max(500),
  wordLogs: z
    .array(
      z.object({
        wordId: z.string(),
        completedAtMs: z.number().int().min(0),
        correctKeys: z.number().int().min(0),
        missKeys: z.number().int().min(0),
        completed: z.boolean(),
      }),
    )
    .max(500),
});

interface OpenScoreRow {
  id: string;
  memberId: string;
  nickname: string;
  score: number;
  keysPerSec: number;
  accuracy: number;
  correctKeys: number;
  completedWords: number;
  weekKey: string;
  createdAt: number;
}

function toRankingEntries(rows: OpenScoreRow[]): RankingEntry[] {
  return rows.slice(0, RANKING_LIMIT).map((r, idx) => ({
    rank: idx + 1,
    memberId: r.memberId,
    nickname: r.nickname,
    score: r.score,
    rankGrade: getRankGrade(r.score),
    keysPerSec: r.keysPerSec,
    accuracy: r.accuracy,
    completedWords: r.completedWords,
    achievedAt: r.createdAt,
  }));
}

async function buildRankingSnapshot(
  db: D1Database,
  topic: ChallengeId,
  weekKey: string,
  submitted?: { id: string; updatedAt: number; nickname: string },
): Promise<{
  ranking: OpenRankingResponse;
  update?: OpenRankingUpdate;
}> {
  const [weeklySorted, allTimeSorted, stats] = await Promise.all([
    fetchTopicBestScores(db, topic, weekKey),
    fetchTopicBestScores(db, topic),
    db.prepare(`SELECT COUNT(DISTINCT player_id) AS allTimePlayers,
        COUNT(DISTINCT CASE WHEN week_key = ?1 THEN player_id END) AS weeklyPlayers,
        COALESCE(SUM(CASE WHEN week_key = ?1 THEN correct_keys ELSE 0 END), 0) AS weeklyKeys,
        COALESCE(SUM(CASE WHEN week_key = ?1 THEN 1 ELSE 0 END), 0) AS weeklyPlays
      FROM open_scores WHERE topic = ?2`)
      .bind(weekKey, topic)
      .first<{ allTimePlayers: number; weeklyPlayers: number; weeklyKeys: number; weeklyPlays: number }>(),
  ]);

  // The same score ID must actually win one of the displayed positions.
  // An existing player's rank alone also matches ties and worse attempts.
  const weekly = !!submitted && weeklySorted.slice(0, OPEN_NOTICE_LIMIT).some(row => row.id === submitted.id);
  const allTime = !!submitted && allTimeSorted.slice(0, OPEN_NOTICE_LIMIT).some(row => row.id === submitted.id);
  return {
    update: submitted && (weekly || allTime)
      ? { topic, updatedAt: submitted.updatedAt, weekly, allTime, scoreId: submitted.id, nickname: submitted.nickname }
      : undefined,
    ranking: {
      topic,
      weekKey,
      weeklyRanking: toRankingEntries(weeklySorted),
      allTimeRanking: toRankingEntries(allTimeSorted),
      weeklyTotalKeys: stats?.weeklyKeys ?? 0,
      weeklyTotalPlays: stats?.weeklyPlays ?? 0,
      weeklyTotalPlayers: stats?.weeklyPlayers ?? 0,
      allTimeTotalPlayers: stats?.allTimePlayers ?? 0,
    },
  };
}

async function fetchTopicBestScores(
  db: D1Database,
  topic: ChallengeId,
  weekKey?: string,
): Promise<OpenScoreRow[]> {
  const weekFilter = weekKey ? "AND s.week_key = ?2" : "";
  const result = await db.prepare(`WITH best AS (
      SELECT s.id, s.player_id AS memberId, p.nickname, s.score,
        s.keys_per_sec AS keysPerSec, s.accuracy, s.correct_keys AS correctKeys,
        s.completed_words AS completedWords, s.week_key AS weekKey,
        s.created_at AS createdAt,
        ROW_NUMBER() OVER (
          PARTITION BY s.player_id ORDER BY s.score DESC, s.created_at ASC, s.rowid ASC
        ) AS bestPosition
      FROM open_scores s JOIN open_players p ON p.id = s.player_id
      WHERE s.topic = ?1 ${weekFilter}
    )
    SELECT id, memberId, nickname, score, keysPerSec, accuracy, correctKeys,
      completedWords, weekKey, createdAt
    FROM best WHERE bestPosition = 1
    ORDER BY score DESC, createdAt ASC, memberId ASC LIMIT ${RANKING_LIMIT}`)
    .bind(...(weekKey ? [topic, weekKey] : [topic]))
    .all<OpenScoreRow>();
  return result.results;
}

async function fetchTopicPlayerRank(
  db: D1Database, topic: ChallengeId, playerId: string, weekKey?: string,
): Promise<number> {
  const weekFilter = weekKey ? "AND week_key = ?2" : "";
  const playerParam = weekKey ? "?3" : "?2";
  const row = await db.prepare(`WITH best AS (
      SELECT player_id, score, created_at,
        ROW_NUMBER() OVER (
          PARTITION BY player_id ORDER BY score DESC, created_at ASC, rowid ASC
        ) AS bestPosition
      FROM open_scores WHERE topic = ?1 ${weekFilter}
    ), ordered AS (
      SELECT player_id,
        ROW_NUMBER() OVER (ORDER BY score DESC, created_at ASC, player_id ASC) AS position
      FROM best WHERE bestPosition = 1
    ) SELECT position FROM ordered WHERE player_id = ${playerParam}`)
    .bind(...(weekKey ? [topic, weekKey, playerId] : [topic, playerId]))
    .first<{ position: number }>();
  return row?.position ?? 0;
}

async function fetchPreviousOpenRecords(
  db: D1Database, topic: ChallengeId, playerId: string, weekKey: string, scoreId: string,
): Promise<{ previousPersonalBest: number | null; previousLeader: { memberId: string; score: number } | null }> {
  const [personal, leader] = await Promise.all([
    db.prepare("SELECT MAX(score) AS score FROM open_scores WHERE topic = ?1 AND player_id = ?2 AND id <> ?3")
      .bind(topic, playerId, scoreId).first<{ score: number | null }>(),
    db.prepare(`SELECT player_id AS memberId, score FROM open_scores
      WHERE topic = ?1 AND week_key = ?2 AND id <> ?3
      ORDER BY score DESC, created_at ASC, player_id ASC LIMIT 1`)
      .bind(topic, weekKey, scoreId).first<{ memberId: string; score: number }>(),
  ]);
  return { previousPersonalBest: personal?.score ?? null, previousLeader: leader };
}

const OPEN_TABLES_DDL = [
  `CREATE TABLE IF NOT EXISTS open_players (
    id TEXT PRIMARY KEY NOT NULL,
    player_token TEXT NOT NULL UNIQUE,
    nickname TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS open_play_sessions (
    id TEXT PRIMARY KEY NOT NULL,
    topic TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    consumed INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_open_play_sessions_expires
    ON open_play_sessions (expires_at)`,
  `CREATE TABLE IF NOT EXISTS open_scores (
    id TEXT PRIMARY KEY NOT NULL,
    topic TEXT NOT NULL,
    player_id TEXT NOT NULL REFERENCES open_players(id) ON DELETE CASCADE,
    score INTEGER NOT NULL,
    keys_per_sec REAL NOT NULL,
    accuracy REAL NOT NULL,
    correct_keys INTEGER NOT NULL,
    miss_keys INTEGER NOT NULL,
    completed_words INTEGER NOT NULL,
    week_key TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_open_scores_topic_week
    ON open_scores (topic, week_key, score DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_open_scores_topic_player
    ON open_scores (topic, player_id)`,
] as const;

const initializedDbs = new WeakSet<D1Database>();

async function ensureOpenTables(d1: D1Database): Promise<void> {
  if (initializedDbs.has(d1)) return;
  for (const sql of OPEN_TABLES_DDL) {
    await d1.prepare(sql).run();
  }
  initializedDbs.add(d1);
}

export async function pruneOpenSessions(db: D1Database, now = Date.now()): Promise<void> {
  await ensureOpenTables(db);
  await db
    .prepare("DELETE FROM open_play_sessions WHERE expires_at < ?1")
    .bind(now - 3_600_000)
    .run();
}

openRoutes.post("/:topic/sessions", async (c) => {
  const topic = c.req.param("topic");
  if (!isChallengeId(topic)) {
    return c.json({ error: "お題が見つかりません" }, 404);
  }

  const ipRl = await checkSharedRateLimit(c.env.DB, {
    key: `open-sessions-ip:${getClientIp(c)}`,
    limit: 30,
    windowMs: 60_000,
  });
  if (!ipRl.allowed) {
    c.header("Retry-After", String(ipRl.retryAfterSec));
    return c.json({ error: "リクエストが集中しています。少し待ってから再度お試しください。" }, 429);
  }

  await ensureOpenTables(c.env.DB);
  const db = drizzle(c.env.DB, { schema });
  const sessionId = crypto.randomUUID();
  const now = Date.now();
  const expiresAt = now + (GAME_DURATION_SEC + OPEN_SESSION_GRACE_SEC) * 1000;

  await db.insert(schema.openPlaySessions).values({
    id: sessionId,
    topic,
    startedAt: now,
    expiresAt,
    consumed: 0,
  });

  return c.json({ sessionId, startedAt: now });
});

openRoutes.post("/:topic/scores", async (c) => {
  const topic = c.req.param("topic");
  if (!isChallengeId(topic)) {
    return c.json({ error: "お題が見つかりません" }, 404);
  }

  const ipRl = await checkSharedRateLimit(c.env.DB, {
    key: `open-scores-ip:${getClientIp(c)}`,
    limit: 20,
    windowMs: 60_000,
  });
  if (!ipRl.allowed) {
    c.header("Retry-After", String(ipRl.retryAfterSec));
    return c.json({ error: "リクエストが集中しています。少し待ってから再度お試しください。" }, 429);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = submitOpenScoreSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "スコアデータの形式が不正です" }, 400);
  }

  await ensureOpenTables(c.env.DB);
  const db = drizzle(c.env.DB, { schema });
  const session = await db.query.openPlaySessions.findFirst({
    where: and(
      eq(schema.openPlaySessions.id, parsed.data.sessionId),
      eq(schema.openPlaySessions.topic, topic),
    ),
  });
  if (!session || session.consumed) {
    return c.json({ error: "セッションが無効または登録済みです" }, 400);
  }

  const now = Date.now();
  if (now > session.expiresAt) {
    return c.json(
      { error: "登録の有効期限が切れました。もう一度プレイしてから登録してください。" },
      400,
    );
  }

  // Anti-cheat sanity check 1: elapsed server wall-clock time & durationMs consistency
  const GAME_MS = GAME_DURATION_SEC * 1000;
  const elapsedServerMs = now - session.startedAt;
  if (elapsedServerMs < (GAME_DURATION_SEC - 5) * 1000) {
    return c.json({ error: "経過時間が不整合のためスコアを拒否しました" }, 400);
  }
  if (parsed.data.durationMs > Math.min(GAME_MS + 10_000, elapsedServerMs + 5_000)) {
    return c.json({ error: "プレイ時間が不整合のためスコアを拒否しました" }, 400);
  }

  // Anti-cheat sanity check 2: verify word IDs, timeline, & exact keystroke bounds
  const wordMap = WORD_MAPS[topic];
  let verifiedCorrectKeys = 0;
  let verifiedMissKeys = 0;
  let verifiedCompletedWords = 0;
  let prevCompletedAtMs = 0;
  const maxLogTimeMs = GAME_MS + 5_000;

  for (let i = 0; i < parsed.data.wordLogs.length; i++) {
    const log = parsed.data.wordLogs[i];
    const word = wordMap.get(log.wordId);
    if (!word) {
      return c.json({ error: "不正なお題IDが含まれています" }, 400);
    }
    if (log.completedAtMs < prevCompletedAtMs || log.completedAtMs > maxLogTimeMs) {
      return c.json({ error: "プレイ時刻に異常値が検出されました" }, 400);
    }
    prevCompletedAtMs = log.completedAtMs;

    const bounds = estimateKeystrokeBounds(word.reading);
    if (log.completed) {
      if (log.correctKeys < bounds.min || log.correctKeys > bounds.max) {
        return c.json({ error: "打鍵数に異常値が検出されました" }, 400);
      }
      verifiedCompletedWords += 1;
    } else {
      if (i !== parsed.data.wordLogs.length - 1) {
        return c.json({ error: "プレイログの形式が不正です" }, 400);
      }
      if (log.correctKeys === 0 && log.missKeys === 0) {
        return c.json({ error: "プレイログの形式が不正です" }, 400);
      }
      if (bounds.max > 0 ? log.correctKeys >= bounds.max : log.correctKeys > 0) {
        return c.json({ error: "打鍵数に異常値が検出されました" }, 400);
      }
    }

    verifiedCorrectKeys += log.correctKeys;
    verifiedMissKeys += log.missKeys;
  }

  const metrics = computeScoreMetrics(verifiedCorrectKeys, verifiedMissKeys, GAME_MS);

  // Anti-cheat sanity check 3: impossible superhuman speed
  if (metrics.keysPerSec > MAX_PLAUSIBLE_KEYS_PER_SEC) {
    return c.json({ error: "物理的に不可能な打鍵速度のため拒否しました" }, 400);
  }

  if (metrics.score <= 0) {
    return c.json({ error: "1文字以上入力した記録のみ登録できます" }, 400);
  }

  // Look up existing anonymous player if token was provided
  const existingPlayer = parsed.data.playerToken
    ? await db.query.openPlayers.findFirst({
        where: eq(schema.openPlayers.playerToken, parsed.data.playerToken),
      })
    : undefined;

  if (existingPlayer) {
    const playerRl = await checkSharedRateLimit(c.env.DB, {
      key: `open-scores-player:${existingPlayer.id}`,
      limit: 10,
      windowMs: 60_000,
    });
    if (!playerRl.allowed) {
      c.header("Retry-After", String(playerRl.retryAfterSec));
      return c.json({ error: "登録リクエストが多すぎます。少し待ってから再度お試しください。" }, 429);
    }
  }

  // Atomically mark session consumed to prevent concurrent replay (TOCTOU)
  const consumeRes = await c.env.DB.prepare(
    "UPDATE open_play_sessions SET consumed = 1 WHERE id = ?1 AND topic = ?2 AND consumed = 0",
  )
    .bind(session.id, topic)
    .run();
  if ((consumeRes.meta?.changes ?? 0) !== 1) {
    return c.json({ error: "セッションが無効または登録済みです" }, 400);
  }

  let playerId: string;
  let playerToken: string;

  if (existingPlayer) {
    playerId = existingPlayer.id;
    playerToken = existingPlayer.playerToken;
    await db
      .update(schema.openPlayers)
      .set({ nickname: parsed.data.nickname, updatedAt: now })
      .where(eq(schema.openPlayers.id, existingPlayer.id));
  } else {
    // Always mint a fresh server-generated token for new players
    playerId = crypto.randomUUID();
    playerToken = crypto.randomUUID();
    await db.insert(schema.openPlayers).values({
      id: playerId,
      playerToken,
      nickname: parsed.data.nickname,
      createdAt: now,
      updatedAt: now,
    });
  }

  const weekKey = getJstWeekKey(new Date(now));
  const scoreId = crypto.randomUUID();
  await db.insert(schema.openScores).values({
    id: scoreId,
    topic,
    playerId,
    score: metrics.score,
    keysPerSec: metrics.keysPerSec,
    accuracy: metrics.accuracy,
    correctKeys: verifiedCorrectKeys,
    missKeys: verifiedMissKeys,
    completedWords: verifiedCompletedWords,
    weekKey,
    createdAt: now,
  });

  const shareOnX = parsed.data.shareOnX && canAnnounceNickname(parsed.data.nickname);
  const { ranking, update } = await buildRankingSnapshot(c.env.DB, topic, weekKey,
    shareOnX ? { id: scoreId, updatedAt: now, nickname: parsed.data.nickname } : undefined);
  const notify = c.env.onOpenRankingUpdate;
  if (update && typeof notify === "function") {
    c.executionCtx.waitUntil(Promise.resolve().then(() => notify(update))
      .catch(() => console.error("open_ranking_notification_failed")));
  }
  const [weeklyRank, allTimeRank, { previousLeader, previousPersonalBest }] =
    await Promise.all([
      fetchTopicPlayerRank(c.env.DB, topic, playerId, weekKey),
      fetchTopicPlayerRank(c.env.DB, topic, playerId),
      fetchPreviousOpenRecords(c.env.DB, topic, playerId, weekKey, scoreId),
    ]);
  const isPersonalBest = previousPersonalBest === null || metrics.score > previousPersonalBest;
  const personalBestDiff =
    previousPersonalBest !== null && metrics.score > previousPersonalBest
      ? metrics.score - previousPersonalBest
      : null;
  const isNewWeeklyLeader =
    previousLeader === null ||
    (metrics.score > previousLeader.score && previousLeader.memberId !== playerId);

  const result: ScoreResultData = {
    id: scoreId,
    score: metrics.score,
    rankGrade: metrics.rankGrade,
    keysPerSec: metrics.keysPerSec,
    wpm: metrics.wpm,
    accuracy: metrics.accuracy,
    correctKeys: verifiedCorrectKeys,
    missKeys: verifiedMissKeys,
    completedWords: verifiedCompletedWords,
    weeklyRank,
    allTimeRank,
    isPersonalBest,
    personalBestDiff,
    isNewWeeklyLeader,
    notifiedReason: null,
  };

  const payload: OpenScoreSubmitResponse = {
    result,
    playerId,
    playerToken,
    nickname: parsed.data.nickname,
    ranking,
  };
  return c.json(payload);
});

openRoutes.get("/:topic/ranking", async (c) => {
  const topic = c.req.param("topic");
  if (!isChallengeId(topic)) {
    return c.json({ error: "お題が見つかりません" }, 404);
  }

  c.header("Cache-Control", "no-store");
  await ensureOpenTables(c.env.DB);
  const { ranking } = await buildRankingSnapshot(c.env.DB, topic, getJstWeekKey(new Date(Date.now())));
  return c.json(ranking);
});

export { openRoutes };
