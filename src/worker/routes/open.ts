import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono, type Handler } from "hono";
import { z } from "zod";
import { mapChallenges, canAnnounceNickname, isChallengeId, OPEN_NOTICE_LIMIT, OPEN_WEEKLY_ENABLED } from "../../shared/challenges";
import { CHALLENGE_REVISIONS, CHALLENGE_WORDS } from "../../shared/physics-words";
import { GAME_DURATION_SEC, OPEN_SESSION_MS } from "../../shared/scoring";
import type { WordKeyCountCache } from "../../shared/word-typing";
import type {
  OpenReceipt,
  OpenStart,
  OpenScoreSubmitResponse,
} from "../../shared/types";
import * as schema from "../db/schema";
import { saveOpenScore } from "../db/solo-scores";
import { openBests, openRanking } from "../db/open-ranking";
import type { AppBindings } from "../lib/env";
import { firstIndex, verifyOpenPlay } from "../lib/open-play";
import { checkSharedRateLimit, getClientIp } from "../lib/rate-limit";
import {
  SCORE_RECOVERY_MS, scoreSessionExpired, scoreTimingError, soloScoreFields, submissionScoreId, verifySoloScore,
} from "../lib/score-submission";

const openRoutes = new Hono<{ Bindings: AppBindings }>();

type OpenHandler = Handler<{ Bindings: AppBindings }>;

const WORD_MAPS = mapChallenges(id => new Map(CHALLENGE_WORDS[id].map(word => [word.id, word])));
const keyCounts: WordKeyCountCache = new Map();

const submitOpenScoreSchema = z.object({
  nickname: z
    .string()
    .transform((s) => s.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim())
    .refine((s) => s.length >= 1, "ニックネームを入力してください")
    .refine((s) => s.length <= 24, "ニックネームは24文字以内で入力してください"),
  playerToken: z.string().trim().min(8).max(128).optional(),
  // Older forms only disclosed publication on the site's leaderboard.
  shareOnX: z.boolean().default(false),
  // No default: omitted fields must stay absent from the original submission ID.
  shareWeeklyOnX: z.boolean().optional(),
  sessionId: z.string().trim().min(1).max(128),
  ...soloScoreFields,
});

const method = z.enum(["roman", "kana"]);
const startSchema = z.object({
  method,
  revision: z.string().min(1).max(128),
  firstWordId: z.string().min(1).max(128),
});
const v2ScoreSchema = submitOpenScoreSchema.extend({
  method,
  submissionId: soloScoreFields.submissionId.unwrap(),
});
const mismatch = { code: "revision_mismatch", error: "お題が更新されました。ページを再読み込みしてください。" };
const expiredSession = { code: "session_expired", error: "登録の有効期限が切れました。もう一度プレイしてください。" };
const unavailable = { code: "result_unavailable", error: "この回の登録結果はこれ以上確認できません。" };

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
    consumed INTEGER NOT NULL DEFAULT 0,
    method TEXT NOT NULL DEFAULT 'roman' CHECK (method IN ('roman', 'kana')),
    revision TEXT, first_word_id TEXT, seed INTEGER, registered_at INTEGER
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
    created_at INTEGER NOT NULL,
    method TEXT NOT NULL DEFAULT 'roman' CHECK (method IN ('roman', 'kana'))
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
    .bind(now - SCORE_RECOVERY_MS)
    .run();
}

const startSession = (v2: boolean): OpenHandler => async c => {
  const topic = c.req.param("topic") ?? "";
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
  const raw = await c.req.text();
  let body: unknown;
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch {
    return c.json({ error: "開始データの形式が不正です" }, 400);
  }
  let start: (OpenStart & { seed: number }) | undefined;
  if (v2) {
    if (c.env.OPEN_V2_PAUSED === "1") return c.json({ error: "番付の受付を停止しています" }, 503);
    const parsed = startSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: "開始データの形式が不正です" }, 400);
    const { method, revision, firstWordId } = parsed.data;
    if (revision !== CHALLENGE_REVISIONS[topic][method]) return c.json(mismatch, 409);
    if (firstIndex(topic, firstWordId) === undefined) return c.json({ error: "第1問が見つかりません" }, 400);
    start = { method, revision, firstWordId, seed: crypto.getRandomValues(new Uint32Array(1))[0] };
  } else if (!z.object({}).strict().safeParse(body).success) {
    return c.json({ error: "開始データの形式が不正です" }, 400);
  }
  const sessionId = crypto.randomUUID();
  const now = Date.now();
  const expiresAt = now + OPEN_SESSION_MS;

  await db.insert(schema.openPlaySessions).values({
    id: sessionId,
    topic,
    startedAt: now,
    expiresAt,
    consumed: 0,
    ...start,
  });

  return c.json({ sessionId, startedAt: now, ...start });
};

const submitScore = (v2: boolean): OpenHandler => async c => {
  const topic = c.req.param("topic") ?? "";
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
  if (!v2 && body && typeof body === "object" && "method" in body) {
    return c.json({ error: "この入口では入力方式を指定できません" }, 400);
  }
  const parsed = (v2 ? v2ScoreSchema : submitOpenScoreSchema).safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "スコアデータの形式が不正です" }, 400);
  }

  await ensureOpenTables(c.env.DB);
  const db = drizzle(c.env.DB, { schema });
  const data = parsed.data;
  const readSession = () => db.query.openPlaySessions.findFirst({
    where: and(
      eq(schema.openPlaySessions.id, data.sessionId),
      eq(schema.openPlaySessions.topic, topic),
    ),
  });
  let session = await readSession();
  if (!session) return c.json(unavailable, 400);
  const { method, revision, firstWordId, seed } = session;
  const legacy = method === "roman" && revision === null && firstWordId === null && seed === null;
  const current = revision && firstWordId && seed !== null && Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff;
  if ("method" in data ? !current || data.method !== method : !legacy) {
    return c.json({ error: "開始時の入力方式と一致しません" }, 400);
  }

  // Look up existing anonymous player if token was provided
  const existingPlayer = data.playerToken
    ? await db.query.openPlayers.findFirst({
        where: eq(schema.openPlayers.playerToken, data.playerToken),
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

  const scoreId = await submissionScoreId(v2 ? "open-v2" : "open", topic, data);
  // Reject known failures early. D1 checks the deadline again at the write.
  const checkedAt = Date.now();
  if (!session.consumed) {
    const expired = scoreSessionExpired(session, checkedAt);
    if (expired || (v2 && revision !== CHALLENGE_REVISIONS[topic][method])) {
      // A delayed submission may already be committing. Only declare failure
      // if we really closed the unused session before that writer.
      const closed = await c.env.DB.prepare("DELETE FROM open_play_sessions WHERE id = ?1 AND topic = ?2 AND consumed = 0")
        .bind(session.id, topic).run();
      if (closed.meta.changes) {
        if (!expired) return c.json(mismatch, 409);
        return c.json(expiredSession, 400);
      }
      session = await readSession();
      if (!session?.consumed) return c.json(unavailable, 400);
    }
  }
  if (session.consumed && (!data.submissionId || scoreSessionExpired(session, checkedAt))) return c.json(unavailable, 400);

  let verified;
  if (!session.consumed) {
    const elapsed = checkedAt - session.startedAt;
    const timingError = scoreTimingError(elapsed, data.durationMs);
    if (timingError) return c.json({ error: timingError }, 400);
    if ("method" in data) {
      if (data.durationMs !== GAME_DURATION_SEC * 1000 || elapsed < data.durationMs ||
          data.wordLogs.some(log => log.completedAtMs > data.durationMs)) {
        return c.json({ error: "60秒間の記録だけを登録できます" }, 400);
      }
      const first = firstIndex(topic, firstWordId!);
      if (first === undefined) return c.json({ error: "第1問が見つかりません" }, 400);
      verified = verifyOpenPlay(topic, first, seed!, { ...data, method });
    } else {
      verified = verifySoloScore(data.wordLogs, id => WORD_MAPS[topic].get(id), keyCounts);
    }
    if ("error" in verified) return c.json(verified, 400);
    if (verified.metrics.score <= 0) return c.json({ error: "0点の記録は登録できません" }, 400);
  }

  const saved = await saveOpenScore(c.env.DB, session, scoreId, verified,
    Boolean(data.submissionId), data.nickname, existingPlayer);
  if (!saved) return c.json(unavailable, 400);
  if (saved === "expired") return c.json(expiredSession, 400);
  const { playerId, playerToken, weekKey, metrics, totals } = saved;

  const { weeklyBest, allTimeBest, previousPersonalBest, previousLeader, serverWeekKey } =
    await openBests(c.env.DB, topic, weekKey, playerId, scoreId);
  const weekly = OPEN_WEEKLY_ENABLED && data.shareWeeklyOnX !== false &&
    weeklyBest.isThisScore && weeklyBest.rank <= OPEN_NOTICE_LIMIT;
  const allTime = allTimeBest.isThisScore && allTimeBest.rank <= OPEN_NOTICE_LIMIT;
  const notify = c.env.onOpenRankingUpdate;
  if (saved.created && data.shareOnX && canAnnounceNickname(data.nickname) && (weekly || allTime) && notify) {
    const update = { topic, updatedAt: saved.registeredAt, weekly, allTime, scoreId, nickname: data.nickname };
    c.executionCtx.waitUntil(Promise.resolve().then(() => notify(update))
      .catch(() => console.error("open_ranking_notification_failed")));
  }
  const isPersonalBest = previousPersonalBest === null || metrics.score > previousPersonalBest;
  const personalBestDiff =
    previousPersonalBest !== null && metrics.score > previousPersonalBest
      ? metrics.score - previousPersonalBest
      : null;
  const isNewWeeklyLeader =
    previousLeader === null ||
    (metrics.score > previousLeader.score && previousLeader.memberId !== playerId);

  const result = {
    id: scoreId,
    ...metrics,
    ...totals,
    weekKey,
    serverWeekKey,
    isPersonalBest,
    personalBestDiff,
  };

  const player = { playerId, playerToken, nickname: data.nickname };
  if (v2) {
    return c.json({
      ...player, result: { ...result, topic, method: saved.method }, weeklyBest, allTimeBest,
    } satisfies OpenReceipt);
  }
  return c.json({
    ...player,
    result: { ...result, weeklyRank: weeklyBest.rank, allTimeRank: allTimeBest.rank, isNewWeeklyLeader, notifiedReason: null },
    ranking: await openRanking(c.env.DB, topic, weekKey),
  } satisfies OpenScoreSubmitResponse);
};

openRoutes.post("/:topic/sessions", startSession(false));
openRoutes.post("/:topic/scores", submitScore(false));
openRoutes.post("/:topic/v2/sessions", startSession(true));
openRoutes.post("/:topic/v2/scores", submitScore(true));

openRoutes.get("/:topic/ranking", async (c) => {
  const topic = c.req.param("topic");
  if (!isChallengeId(topic)) {
    return c.json({ error: "お題が見つかりません" }, 404);
  }

  c.header("Cache-Control", "no-store");
  await ensureOpenTables(c.env.DB);
  return c.json(await openRanking(c.env.DB, topic));
});

export { openRoutes };
