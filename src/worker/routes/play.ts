import { and, desc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import { Hono } from "hono";
import { z } from "zod";
import { packLinks } from "../../shared/pack-links";
import { PRESET_PACKS } from "../../shared/presets";
import {
  GAME_DURATION_SEC,
  MAX_PLAUSIBLE_KEYS_PER_SEC,
  computeScoreMetrics,
  getJstWeekKey,
  getRankGrade,
} from "../../shared/scoring";
import { openingGreetingById } from "../../shared/room-greeting";
import { ROOM_IP_RATE } from "../../shared/room-limits";
import { isValidWordKeyCount, type WordKeyCountCache } from "../../shared/word-typing";
import type {
  GrowthEntry,
  RankingEntry,
  RoomPublicInfo,
  RoomRankingResponse,
  ScoreResultData,
  WordPackSummary,
} from "../../shared/types";
import * as schema from "../db/schema";
import { getAuthenticatedSession } from "../lib/auth";
import { isLiveLoginRevoked } from "../live/logins";
import { hashPassword, needsPasswordRehash, sha256Base64Url, verifyPassword } from "../lib/crypto";
import { parseNotifyConfig } from "../lib/digest";
import { type AppBindings, getAppUrl, getTeamsBotCredentials, getWebhookEncryptionKey } from "../lib/env";
import {
  checkRateLimit,
  checkSharedRateLimit,
  getClientIp,
  peekSharedRateLimit,
  recordSharedRateLimitHit,
} from "../lib/rate-limit";
import { canSendPersonalBestToday, dispatchRoomWebhook } from "../lib/webhook";
import { memberTraining } from "./training";

const playRoutes = new Hono<{ Bindings: AppBindings }>();

// The room entry page and both rankings must agree on the default pack.
function availableRoomPacks(db: DrizzleD1Database<typeof schema>, roomId: string) {
  const packs = schema.wordPacks;
  return db.select().from(packs)
    .where(and(eq(packs.isActive, 1), or(isNull(packs.roomId), eq(packs.roomId, roomId))))
    .orderBy(desc(isNotNull(packs.roomId)), desc(packs.createdAt), sql`rowid`);
}

interface RoomBestScoreRow {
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

async function fetchRoomPackBests(
  db: D1Database, roomId: string, packId: string, weekKey?: string,
): Promise<RoomBestScoreRow[]> {
  const weekFilter = weekKey ? "AND s.week_key = ?3" : "";
  const result = await db.prepare(`WITH best AS (
      SELECT s.id, s.member_id AS memberId, m.nickname, s.score,
        s.keys_per_sec AS keysPerSec, s.accuracy,
        s.completed_words AS completedWords, s.week_key AS weekKey,
        s.created_at AS createdAt,
        ROW_NUMBER() OVER (
          PARTITION BY s.member_id ORDER BY s.score DESC, s.created_at ASC, s.rowid ASC
        ) AS bestPosition
      FROM scores s JOIN room_members m ON m.id = s.member_id
      WHERE s.room_id = ?1 AND s.pack_id = ?2 ${weekFilter}
    ) SELECT id, memberId, nickname, score, keysPerSec, accuracy,
        completedWords, weekKey, createdAt
      FROM best WHERE bestPosition = 1
      ORDER BY score DESC, createdAt ASC, memberId ASC`)
    .bind(...(weekKey ? [roomId, packId, weekKey] : [roomId, packId]))
    .all<RoomBestScoreRow>();
  return result.results;
}

async function fetchPreviousRoomRecords(
  db: D1Database, roomId: string, packId: string, memberId: string,
  weekKey: string, scoreId: string,
): Promise<{
  previousPersonalBest: number | null;
  previousLeader: { memberId: string; nickname: string; score: number } | null;
}> {
  const [personal, leader] = await Promise.all([
    db.prepare(`SELECT MAX(score) AS score FROM scores
      WHERE room_id = ?1 AND pack_id = ?2 AND member_id = ?3 AND id <> ?4`)
      .bind(roomId, packId, memberId, scoreId).first<{ score: number | null }>(),
    db.prepare(`SELECT s.member_id AS memberId, m.nickname, s.score
      FROM scores s JOIN room_members m ON m.id = s.member_id
      WHERE s.room_id = ?1 AND s.pack_id = ?2 AND s.week_key = ?3 AND s.id <> ?4
      ORDER BY s.score DESC, s.created_at ASC, s.member_id ASC LIMIT 1`)
      .bind(roomId, packId, weekKey, scoreId)
      .first<{ memberId: string; nickname: string; score: number }>(),
  ]);
  return { previousPersonalBest: personal?.score ?? null, previousLeader: leader };
}

async function fetchWeeklyGrowth(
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

export async function pruneRoomSessions(db: D1Database, now = Date.now()): Promise<void> {
  await db.prepare("DELETE FROM play_sessions WHERE expires_at < ?1")
    .bind(now - 3_600_000)
    .run();
}

const joinSchema = z.object({
  nickname: z.string().trim().min(1, "ニックネームを入力してください").max(24),
  anonymousToken: z.string().trim().min(8).max(128).optional(),
  joinRequest: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  passcode: z.string().trim().max(32).optional(),
});

const startSessionSchema = z.object({
  anonymousToken: z.string().trim().min(8).max(128),
  packId: z.string().trim().min(1),
});

const submitScoreSchema = z.object({
  anonymousToken: z.string().trim().min(8).max(128),
  sessionId: z.string().trim().min(1),
  durationMs: z.number().int().min(5000).max(GAME_DURATION_SEC * 1000 + 10_000),
  correctKeys: z.number().int().min(0).max(3000),
  missKeys: z.number().int().min(0).max(3000),
  completedWords: z.number().int().min(0).max(500),
  missKeyCounts: z.record(z.string(), z.number().int().min(0)).optional().default({}),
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

/**
 * Public Demo Endpoint: lets visitors play built-in preset packs with zero setup.
 */
playRoutes.get("/demo/packs", (c) => {
  const packs = PRESET_PACKS.map((p) => ({
    id: p.id,
    roomId: null,
    title: p.title,
    description: p.description,
    visibility: "preset" as const,
    isActive: true,
    wordCount: p.words.length,
    createdAt: 0,
    words: p.words.map((w, i) => ({
      id: `${p.id}-w-${i + 1}`,
      display: w.display,
      reading: w.reading,
      hint: w.hint ?? null,
    })),
  }));
  return c.json({ packs });
});

playRoutes.get("/r/:slug", async (c) => {
  const slug = c.req.param("slug");
  const db = drizzle(c.env.DB, { schema });

  const room = await db.query.rooms.findFirst({ where: eq(schema.rooms.slug, slug) });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const weekKey = getJstWeekKey(new Date(Date.now()));
  const [packRows, members, weekScores] = await Promise.all([
    availableRoomPacks(db, room.id),
    db
      .select({ id: schema.roomMembers.id })
      .from(schema.roomMembers)
      .where(eq(schema.roomMembers.roomId, room.id)),
    db
      .select({ correctKeys: schema.scores.correctKeys })
      .from(schema.scores)
      .where(and(eq(schema.scores.roomId, room.id), eq(schema.scores.weekKey, weekKey))),
  ]);

  const packs: WordPackSummary[] = [];
  for (const p of packRows) {
    const wordRows = await db
      .select({ id: schema.words.id })
      .from(schema.words)
      .where(eq(schema.words.packId, p.id));

    packs.push({
      id: p.id,
      roomId: p.roomId,
      title: p.title,
      description: p.description,
      visibility: (p.visibility === "preset" || p.visibility === "public"
        ? p.visibility
        : "private") as WordPackSummary["visibility"],
      isActive: Boolean(p.isActive),
      wordCount: wordRows.length,
      createdAt: p.createdAt,
    });
  }

  const weeklyTotalKeys = weekScores.reduce((acc, s) => acc + s.correctKeys, 0);

  const info: RoomPublicInfo = {
    id: room.id,
    slug: room.slug,
    name: room.name,
    hasPasscode: Boolean(room.passcodeHash),
    packs,
    weeklyTotalKeys,
    memberCount: members.length,
  };

  return c.json({ room: info });
});

playRoutes.post("/r/:slug/join", async (c) => {
  const joinRl = checkRateLimit({
    key: `join-ip:${getClientIp(c)}`,
    ...ROOM_IP_RATE,
  });
  if (!joinRl.allowed) {
    c.header("Retry-After", String(joinRl.retryAfterSec));
    return c.json({ error: "リクエストが集中しています。少し待ってから再度お試しください。" }, 429);
  }

  const slug = c.req.param("slug");
  const body = await c.req.json().catch(() => null);
  const parsed = joinSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "入力内容を確認してください" }, 400);
  }

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({ where: eq(schema.rooms.slug, slug) });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const auth = await getAuthenticatedSession(c);
  const authUser = auth?.user;
  if (parsed.data.joinRequest && auth && await isLiveLoginRevoked(c.env.DB, await auth.liveSession())) {
    return c.json({ error: "ログインが終了しました。", code: "signed-out" }, 401);
  }

  // Check existing member by token or logged-in userId
  let existing = parsed.data.anonymousToken
    ? await db.query.roomMembers.findFirst({
        where: and(
          eq(schema.roomMembers.roomId, room.id),
          eq(schema.roomMembers.anonymousToken, parsed.data.anonymousToken),
        ),
      })
    : undefined;

  if (!existing && authUser) {
    existing = await db.query.roomMembers.findFirst({
      where: and(
        eq(schema.roomMembers.roomId, room.id),
        eq(schema.roomMembers.userId, authUser.id),
      ),
    });
  }

  // Require passcode only for new members (unless owner)
  if (!existing && room.passcodeHash && authUser?.id !== room.ownerId) {
    if (!parsed.data.passcode) {
      return c.json({ error: "このルームへの参加には合言葉が必要です" }, 403);
    }
    const rlKey = `join-passcode:${getClientIp(c)}:${room.id}`;
    const rlWindowMs = 10 * 60_000;
    const rl = await peekSharedRateLimit(c.env.DB, {
      key: rlKey,
      limit: 10,
      windowMs: rlWindowMs,
    });
    if (!rl.allowed) {
      c.header("Retry-After", String(rl.retryAfterSec));
      return c.json(
        { error: "合言葉の試行回数が上限（10回）に達しました。しばらく待ってから再度お試しください。" },
        429,
      );
    }
    const ok = await verifyPassword(parsed.data.passcode, room.passcodeHash, getWebhookEncryptionKey(c.env));
    if (!ok) {
      await recordSharedRateLimitHit(c.env.DB, { key: rlKey, windowMs: rlWindowMs });
      return c.json({ error: "合言葉が正しくありません" }, 403);
    }
    if (needsPasswordRehash(room.passcodeHash)) {
      await db.update(schema.rooms)
        .set({ passcodeHash: await hashPassword(parsed.data.passcode, getWebhookEncryptionKey(c.env)) })
        .where(and(eq(schema.rooms.id, room.id), eq(schema.rooms.passcodeHash, room.passcodeHash)));
    }
  }

  if (existing) {
    await db
      .update(schema.roomMembers)
      .set({
        nickname: parsed.data.nickname,
        userId: existing.userId ?? authUser?.id ?? null,
      })
      .where(eq(schema.roomMembers.id, existing.id));

    return c.json({
      member: {
        id: existing.id,
        nickname: parsed.data.nickname,
        linkedUserId: existing.userId ?? authUser?.id ?? null,
        training: await memberTraining(db, room, existing.id, parsed.data.nickname),
      },
      anonymousToken: existing.anonymousToken,
    });
  }

  // A live form can time out after the INSERT committed. Scope its random
  // request key to this room and identity. Concurrent retries then contend
  // on the same primary key, without storing or publishing the request key.
  const { joinRequest, nickname } = parsed.data;
  const userId = authUser?.id ?? null;
  const memberId = joinRequest
    ? await sha256Base64Url(JSON.stringify(["live-entry", room.id, userId, nickname, joinRequest]))
    : crypto.randomUUID();
  // Always mint a fresh server-generated token for new memberships.
  let anonymousToken: string = crypto.randomUUID();
  const insert = db.insert(schema.roomMembers).values({
    id: memberId, roomId: room.id, userId, anonymousToken, nickname, createdAt: Date.now(),
  });
  let created = true;
  if (joinRequest) {
    const rows = await insert.onConflictDoNothing({ target: schema.roomMembers.id })
      .returning({ id: schema.roomMembers.id });
    if (!rows.length) {
      // The normal passcode check above also applies on a retry. Never
      // recover another identity's token or accept a long-expired request.
      const prior = await db.query.roomMembers.findFirst({ where: eq(schema.roomMembers.id, memberId) });
      if (!prior || prior.roomId !== room.id || prior.userId !== userId || prior.nickname !== nickname ||
          Date.now() >= prior.createdAt + 10 * 60_000) {
        return c.json({ error: "前回の入室を確認できませんでした。もう一度入室してください。" }, 409);
      }
      anonymousToken = prior.anonymousToken;
      created = false;
    }
  } else await insert;

  return c.json(
    {
      member: {
        id: memberId,
        nickname,
        linkedUserId: userId,
        training: await memberTraining(db, room, memberId, nickname),
      },
      anonymousToken,
    },
    created ? 201 : 200,
  );
});

playRoutes.get("/r/:slug/packs/:packId/words", async (c) => {
  const slug = c.req.param("slug");
  const packId = c.req.param("packId");
  const db = drizzle(c.env.DB, { schema });

  const room = await db.query.rooms.findFirst({ where: eq(schema.rooms.slug, slug) });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const pack = await db.query.wordPacks.findFirst({
    where: and(
      eq(schema.wordPacks.id, packId),
      or(isNull(schema.wordPacks.roomId), eq(schema.wordPacks.roomId, room.id)),
    ),
  });
  if (!pack) return c.json({ error: "お題パックが見つかりません" }, 404);

  const wordRows = await db
    .select()
    .from(schema.words)
    .where(eq(schema.words.packId, pack.id))
    .orderBy(schema.words.sortOrder);

  return c.json({
    pack: {
      id: pack.id,
      title: pack.title,
      description: pack.description,
    },
    words: wordRows.map((w) => ({
      id: w.id,
      display: w.display,
      reading: w.reading,
      hint: w.hint,
    })),
  });
});

playRoutes.post("/r/:slug/sessions", async (c) => {
  const ipRl = await checkSharedRateLimit(c.env.DB, {
    key: `sessions-ip:${getClientIp(c)}`,
    ...ROOM_IP_RATE,
  });
  if (!ipRl.allowed) {
    c.header("Retry-After", String(ipRl.retryAfterSec));
    return c.json({ error: "リクエストが集中しています。少し待ってから再度お試しください。" }, 429);
  }

  const slug = c.req.param("slug");
  const body = await c.req.json().catch(() => null);
  const parsed = startSessionSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "不正なリクエストです" }, 400);

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({ where: eq(schema.rooms.slug, slug) });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const member = await db.query.roomMembers.findFirst({
    where: and(
      eq(schema.roomMembers.roomId, room.id),
      eq(schema.roomMembers.anonymousToken, parsed.data.anonymousToken),
    ),
  });
  if (!member) return c.json({ error: "先にニックネームを登録してください" }, 401);

  const memberRl = await checkSharedRateLimit(c.env.DB, {
    key: `sessions-member:${member.id}`,
    limit: 10,
    windowMs: 60_000,
  });
  if (!memberRl.allowed) {
    c.header("Retry-After", String(memberRl.retryAfterSec));
    return c.json({ error: "開始リクエストが多すぎます。少し待ってから再度お試しください。" }, 429);
  }

  const pack = await db.query.wordPacks.findFirst({
    where: and(
      eq(schema.wordPacks.id, parsed.data.packId),
      or(isNull(schema.wordPacks.roomId), eq(schema.wordPacks.roomId, room.id)),
    ),
  });
  if (!pack) return c.json({ error: "お題パックが見つかりません" }, 404);

  const sessionId = crypto.randomUUID();
  const now = Date.now();
  const expiresAt = now + (GAME_DURATION_SEC + 90) * 1000;

  await db.insert(schema.playSessions).values({
    id: sessionId,
    roomId: room.id,
    memberId: member.id,
    packId: pack.id,
    startedAt: now,
    expiresAt,
    consumed: 0,
  });

  return c.json({ sessionId, startedAt: now });
});

playRoutes.post("/r/:slug/scores", async (c) => {
  const ipRl = await checkSharedRateLimit(c.env.DB, {
    key: `scores-ip:${getClientIp(c)}`,
    ...ROOM_IP_RATE,
  });
  if (!ipRl.allowed) {
    c.header("Retry-After", String(ipRl.retryAfterSec));
    return c.json({ error: "リクエストが集中しています。少し待ってから再度お試しください。" }, 429);
  }

  const slug = c.req.param("slug");
  const body = await c.req.json().catch(() => null);
  const parsed = submitScoreSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "スコアデータの形式が不正です" }, 400);
  }

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({ where: eq(schema.rooms.slug, slug) });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const member = await db.query.roomMembers.findFirst({
    where: and(
      eq(schema.roomMembers.roomId, room.id),
      eq(schema.roomMembers.anonymousToken, parsed.data.anonymousToken),
    ),
  });
  if (!member) return c.json({ error: "メンバー認証に失敗しました" }, 401);

  const memberRl = await checkSharedRateLimit(c.env.DB, {
    key: `scores-member:${member.id}`,
    limit: 10,
    windowMs: 60_000,
  });
  if (!memberRl.allowed) {
    c.header("Retry-After", String(memberRl.retryAfterSec));
    return c.json({ error: "送信リクエストが多すぎます。少し待ってから再度お試しください。" }, 429);
  }

  const session = await db.query.playSessions.findFirst({
    where: and(
      eq(schema.playSessions.id, parsed.data.sessionId),
      eq(schema.playSessions.roomId, room.id),
      eq(schema.playSessions.memberId, member.id),
    ),
  });
  if (!session || session.consumed) {
    return c.json({ error: "セッションが無効または送信済みです" }, 400);
  }

  const now = Date.now();
  if (now > session.expiresAt) {
    return c.json({ error: "セッションの有効期限が切れました" }, 400);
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
  const packWords = await db
    .select()
    .from(schema.words)
    .where(eq(schema.words.packId, session.packId));
  const wordMap = new Map(packWords.map((w) => [w.id, w]));
  const keyCounts: WordKeyCountCache = new Map();

  let verifiedCorrectKeys = 0;
  let verifiedMissKeys = 0;
  let verifiedCompletedWords = 0;
  let prevCompletedAtMs = 0;
  const maxLogTimeMs = GAME_MS + 5_000;

  for (let i = 0; i < parsed.data.wordLogs.length; i++) {
    const log = parsed.data.wordLogs[i];
    const word = wordMap.get(log.wordId) ?? (i === 0 ? openingGreetingById(log.wordId) : undefined);
    if (!word) {
      return c.json({ error: "不正なお題IDが含まれています" }, 400);
    }
    if (log.completedAtMs < prevCompletedAtMs || log.completedAtMs > maxLogTimeMs) {
      return c.json({ error: "プレイ時刻に異常値が検出されました" }, 400);
    }
    prevCompletedAtMs = log.completedAtMs;

    // Only the final in-progress word at time-up may be incomplete.
    if (!log.completed && (i !== parsed.data.wordLogs.length - 1 || (log.correctKeys === 0 && log.missKeys === 0))) {
      return c.json({ error: "プレイログの形式が不正です" }, 400);
    }
    if (!isValidWordKeyCount(word, log, keyCounts)) {
      return c.json({ error: "打鍵数に異常値が検出されました" }, 400);
    }
    if (log.completed) verifiedCompletedWords += 1;

    verifiedCorrectKeys += log.correctKeys;
    verifiedMissKeys += log.missKeys;
  }

  // Always derive totals solely from verified word logs (empty logs -> 0)
  const finalCorrect = verifiedCorrectKeys;
  const finalMiss = verifiedMissKeys;
  const finalCompleted = verifiedCompletedWords;

  // Always compute speed against the fixed official 60s game duration (never client-inflated durationMs)
  const effectiveDurationMs = GAME_MS;
  const metrics = computeScoreMetrics(finalCorrect, finalMiss, effectiveDurationMs);

  // Anti-cheat sanity check 3: impossible superhuman speed
  if (metrics.keysPerSec > MAX_PLAUSIBLE_KEYS_PER_SEC) {
    return c.json({ error: "物理的に不可能な打鍵速度のため拒否しました" }, 400);
  }

  // Mark session consumed atomically to prevent concurrent replay (TOCTOU)
  const consumeRes = await c.env.DB.prepare(
    "UPDATE play_sessions SET consumed = 1 WHERE id = ?1 AND room_id = ?2 AND member_id = ?3 AND consumed = 0",
  )
    .bind(session.id, room.id, member.id)
    .run();
  if ((consumeRes.meta?.changes ?? 0) !== 1) {
    return c.json({ error: "セッションが無効または送信済みです" }, 400);
  }

  const weekKey = getJstWeekKey(new Date(Date.now()));

  const packRow = await db.query.wordPacks.findFirst({ where: eq(schema.wordPacks.id, session.packId) });

  // Insert verified score
  const scoreId = crypto.randomUUID();
  await db.insert(schema.scores).values({
    id: scoreId,
    roomId: room.id,
    memberId: member.id,
    packId: session.packId,
    score: metrics.score,
    keysPerSec: metrics.keysPerSec,
    accuracy: metrics.accuracy,
    correctKeys: finalCorrect,
    missKeys: finalMiss,
    completedWords: finalCompleted,
    weekKey,
    createdAt: now,
  });

  // Compute updated weekly & all-time ranks (distinct best per member)
  const [weeklySorted, allTimeSorted, { previousLeader, previousPersonalBest }] =
    await Promise.all([
      fetchRoomPackBests(c.env.DB, room.id, session.packId, weekKey),
      fetchRoomPackBests(c.env.DB, room.id, session.packId),
      fetchPreviousRoomRecords(c.env.DB, room.id, session.packId, member.id, weekKey, scoreId),
    ]);
  const weeklyRank = weeklySorted.findIndex(row => row.memberId === member.id) + 1;
  const allTimeRank = allTimeSorted.findIndex(row => row.memberId === member.id) + 1;
  const isPersonalBest = previousPersonalBest === null || metrics.score > previousPersonalBest;
  const personalBestDiff =
    previousPersonalBest !== null && metrics.score > previousPersonalBest
      ? metrics.score - previousPersonalBest
      : null;

  const isDethroningLeader =
    metrics.score > 0 &&
    previousLeader !== null &&
    metrics.score > previousLeader.score &&
    previousLeader.memberId !== member.id;

  const isFirstWeeklyLeader = metrics.score > 0 && previousLeader === null;
  const isNewWeeklyLeader = isDethroningLeader || isFirstWeeklyLeader;

  // Check if an enabled webhook actually exists before setting notifiedReason or dispatching
  const activeWebhook = await db.query.roomWebhooks.findFirst({
    where: and(eq(schema.roomWebhooks.roomId, room.id), eq(schema.roomWebhooks.enabled, 1)),
  });

  // Decide notification event (avoid spamming: pick single highest-priority event)
  const notifyCfg = parseNotifyConfig(room.notifyConfigJson);
  const packTitle = packRow?.title ?? "お題パック";
  const { play: roomUrl, ranking: rankingUrl } = packLinks(
    `${getAppUrl(c.env, c.req.url)}/r/${room.slug}`, session.packId,
  );
  let notifiedReason: string | null = null;

  if (metrics.score > 0 && activeWebhook) {
    if (isNewWeeklyLeader && notifyCfg.onNewLeader) {
      notifiedReason = isDethroningLeader
        ? "王座交代を通知しました！"
        : "今週の1位獲得を通知しました！";
      c.executionCtx.waitUntil(
        dispatchRoomWebhook({
          db,
          encryptionKey: getWebhookEncryptionKey(c.env),
          teamsBot: getTeamsBotCredentials(c.env),
          roomId: room.id,
          memberId: member.id,
          packId: session.packId,
          event: {
            type: "new_leader",
            rankingUrl,
            top3: weeklySorted.slice(0, 3).map(({ nickname, score }) => ({ nickname, score })),
            roomName: room.name,
            roomUrl,
            packTitle,
            nickname: member.nickname,
            previousLeader: previousLeader?.nickname ?? null,
            score: metrics.score,
            rankGrade: metrics.rankGrade,
            keysPerSec: metrics.keysPerSec,
            accuracy: metrics.accuracy,
          },
        }),
      );
    } else if (isPersonalBest && notifyCfg.onPersonalBest) {
      const isFirstRecord = previousPersonalBest === null;
      const isSignificantGain =
        previousPersonalBest !== null &&
        previousPersonalBest > 0 &&
        (metrics.score - previousPersonalBest) / previousPersonalBest >= 0.05;
      const withinDailyCooldown = await canSendPersonalBestToday(
        db,
        room.id,
        member.id,
        session.packId,
      );

      if (isFirstRecord || (isSignificantGain && withinDailyCooldown)) {
        notifiedReason = isFirstRecord
          ? "初記録の達成を通知しました！"
          : "自己ベスト更新を通知しました！";
        c.executionCtx.waitUntil(
          dispatchRoomWebhook({
            db,
            encryptionKey: getWebhookEncryptionKey(c.env),
            teamsBot: getTeamsBotCredentials(c.env),
            roomId: room.id,
            memberId: member.id,
            packId: session.packId,
            event: {
              type: "personal_best",
              roomName: room.name,
              roomUrl,
              packTitle,
              nickname: member.nickname,
              score: metrics.score,
              diff: personalBestDiff,
              rankGrade: metrics.rankGrade,
              keysPerSec: metrics.keysPerSec,
              accuracy: metrics.accuracy,
            },
          }),
        );
      }
    } else if (notifyCfg.onEveryPlay) {
      notifiedReason = "プレイ結果を通知しました";
      c.executionCtx.waitUntil(
        dispatchRoomWebhook({
          db,
          encryptionKey: getWebhookEncryptionKey(c.env),
          teamsBot: getTeamsBotCredentials(c.env),
          roomId: room.id,
          memberId: member.id,
          packId: session.packId,
          event: {
            type: "every_play",
            roomName: room.name,
            roomUrl,
            packTitle,
            nickname: member.nickname,
            score: metrics.score,
            rankGrade: metrics.rankGrade,
            keysPerSec: metrics.keysPerSec,
            accuracy: metrics.accuracy,
          },
        }),
      );
    }
  }

  const result: ScoreResultData = {
    id: scoreId,
    score: metrics.score,
    rankGrade: metrics.rankGrade,
    keysPerSec: metrics.keysPerSec,
    wpm: metrics.wpm,
    accuracy: metrics.accuracy,
    correctKeys: finalCorrect,
    missKeys: finalMiss,
    completedWords: finalCompleted,
    weeklyRank,
    allTimeRank,
    isPersonalBest,
    personalBestDiff,
    isNewWeeklyLeader,
    notifiedReason,
  };

  return c.json({ result });
});

const rankingPath = "/v1/rooms/:slug/ranking";
playRoutes.get(rankingPath, async (c) => {
  c.header("Cache-Control", "no-store");
  const limit = await checkSharedRateLimit(c.env.DB, {
    key: `ranking-v1:${getClientIp(c)}`, limit: 60, windowMs: 60_000,
  });
  if (!limit.allowed) {
    c.header("Retry-After", String(limit.retryAfterSec));
    return c.json({ error: "取得回数の上限に達しました" }, 429);
  }

  const params = new URL(c.req.url).searchParams;
  const scope = params.get("scope") ?? "weekly";
  const packId = params.get("packId");
  if ((scope !== "weekly" && scope !== "all") || packId === "" ||
      Array.from(params.keys()).some(key => (key !== "scope" && key !== "packId") || params.getAll(key).length > 1)) {
    return c.json({ error: "scope は weekly または all、packId は問題集の ID を指定してください" }, 400);
  }

  const token = /^Bearer ([a-zA-Z0-9_-]{43})$/i.exec(c.req.header("Authorization") ?? "")?.[1];
  const db = drizzle(c.env.DB, { schema });
  const room = token && await db.query.rooms.findFirst({
    columns: { id: true },
    where: and(
      eq(schema.rooms.slug, c.req.param("slug")),
      eq(schema.rooms.rankingApiKeyHash, await sha256Base64Url(token)),
    ),
  });
  if (!room) {
    c.header("WWW-Authenticate", 'Bearer realm="ranking"');
    return c.json({ error: "このルームで有効な番付APIキーが必要です" }, 401);
  }

  const packs = await availableRoomPacks(db, room.id);
  const pack = packId === null ? packs[0] : packs.find(p => p.id === packId);
  if (!pack) return c.json({ error: "対象の問題集が見つかりません" }, 404);

  const week = scope === "weekly" ? getJstWeekKey(new Date(Date.now())) : undefined;
  const rows = await fetchRoomPackBests(c.env.DB, room.id, pack.id, week);
  return c.json({
    scope, packId: pack.id, week,
    ranking: rows.map(({ nickname, score }, i) => ({ rank: i + 1, nickname, score })),
  });
});

playRoutes.all(rankingPath, (c) => {
  c.header("Allow", "GET, HEAD");
  return c.json({ error: "GET で取得してください" }, 405);
});

playRoutes.get("/r/:slug/ranking", async (c) => {
  const slug = c.req.param("slug");
  const requestedPackId = c.req.query("packId");
  const db = drizzle(c.env.DB, { schema });

  const room = await db.query.rooms.findFirst({ where: eq(schema.rooms.slug, slug) });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const weekKey = getJstWeekKey(new Date(Date.now()));

  const availablePacks = await availableRoomPacks(db, room.id);
  const targetPack =
    availablePacks.find((p) => p.id === requestedPackId) ?? availablePacks[0] ?? null;
  if (!targetPack) {
    return c.json({ error: "有効なお題パックがありません" }, 404);
  }

  const [weeklyBests, allTimeBests, weeklyGrowth, weeklyStats] = await Promise.all([
    fetchRoomPackBests(c.env.DB, room.id, targetPack.id, weekKey),
    fetchRoomPackBests(c.env.DB, room.id, targetPack.id),
    fetchWeeklyGrowth(c.env.DB, room.id, weekKey),
    c.env.DB.prepare(`SELECT COUNT(*) AS plays, COALESCE(SUM(correct_keys), 0) AS keys
      FROM scores WHERE room_id = ?1 AND week_key = ?2`)
      .bind(room.id, weekKey).first<{ plays: number; keys: number }>(),
  ]);

  const toRankingEntries = (rows: RoomBestScoreRow[]): RankingEntry[] =>
    rows.map((r, idx) => ({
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

  const response: RoomRankingResponse = {
    weekKey,
    packId: targetPack.id,
    packTitle: targetPack.title,
    weeklyRanking: toRankingEntries(weeklyBests),
    allTimeRanking: toRankingEntries(allTimeBests),
    weeklyGrowth,
    weeklyTotalKeys: weeklyStats?.keys ?? 0,
    weeklyTotalPlays: weeklyStats?.plays ?? 0,
  };

  return c.json(response);
});

export { playRoutes };
