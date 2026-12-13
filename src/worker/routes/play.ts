import { and, desc, eq, isNull, ne, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { z } from "zod";
import { PRESET_PACKS } from "../../shared/presets";
import {
  GAME_DURATION_SEC,
  MAX_PLAUSIBLE_KEYS_PER_SEC,
  computeScoreMetrics,
  getJstWeekKey,
  getRankGrade,
} from "../../shared/scoring";
import { estimateKeystrokeBounds } from "../../shared/typing-engine";
import type {
  GrowthEntry,
  RankingEntry,
  RoomPublicInfo,
  RoomRankingResponse,
  ScoreResultData,
  WordPackSummary,
} from "../../shared/types";
import * as schema from "../db/schema";
import { ensurePresetPacksSeeded } from "../db/seed";
import { getAuthenticatedUser } from "../lib/auth";
import { verifyPassword } from "../lib/crypto";
import { parseNotifyConfig } from "../lib/digest";
import { type AppBindings, getAppUrl, getWebhookEncryptionKey } from "../lib/env";
import { checkRateLimit, getClientIp, peekRateLimit, recordRateLimitHit } from "../lib/rate-limit";
import { canSendPersonalBestToday, dispatchRoomWebhook } from "../lib/webhook";

const playRoutes = new Hono<{ Bindings: AppBindings }>();

const joinSchema = z.object({
  nickname: z.string().trim().min(1, "ニックネームを入力してください").max(24),
  anonymousToken: z.string().trim().min(8).max(128).optional(),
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
  await ensurePresetPacksSeeded(db);

  const room = await db.query.rooms.findFirst({ where: eq(schema.rooms.slug, slug) });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const weekKey = getJstWeekKey();
  const [packRows, members, weekScores] = await Promise.all([
    db
      .select()
      .from(schema.wordPacks)
      .where(
        and(
          eq(schema.wordPacks.isActive, 1),
          or(isNull(schema.wordPacks.roomId), eq(schema.wordPacks.roomId, room.id)),
        ),
      )
      .orderBy(desc(schema.wordPacks.createdAt)),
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

  // Sort custom packs first, then presets
  packs.sort((a, b) => {
    if (a.roomId && !b.roomId) return -1;
    if (!a.roomId && b.roomId) return 1;
    return b.createdAt - a.createdAt;
  });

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
    limit: 60,
    windowMs: 60_000,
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

  const authUser = await getAuthenticatedUser(c);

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
    const rl = peekRateLimit({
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
    const ok = await verifyPassword(parsed.data.passcode, room.passcodeHash);
    if (!ok) {
      recordRateLimitHit({ key: rlKey, windowMs: rlWindowMs });
      return c.json({ error: "合言葉が正しくありません" }, 403);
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
      },
      anonymousToken: existing.anonymousToken,
    });
  }

  const memberId = crypto.randomUUID();
  // Always mint a fresh server-generated token for new memberships.
  const anonymousToken = crypto.randomUUID();

  await db.insert(schema.roomMembers).values({
    id: memberId,
    roomId: room.id,
    userId: authUser?.id ?? null,
    anonymousToken,
    nickname: parsed.data.nickname,
    createdAt: Date.now(),
  });

  return c.json(
    {
      member: {
        id: memberId,
        nickname: parsed.data.nickname,
        linkedUserId: authUser?.id ?? null,
      },
      anonymousToken,
    },
    201,
  );
});

playRoutes.get("/r/:slug/packs/:packId/words", async (c) => {
  const slug = c.req.param("slug");
  const packId = c.req.param("packId");
  const db = drizzle(c.env.DB, { schema });
  await ensurePresetPacksSeeded(db);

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
  const ipRl = checkRateLimit({
    key: `sessions-ip:${getClientIp(c)}`,
    limit: 60,
    windowMs: 60_000,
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

  const memberRl = checkRateLimit({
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
  const ipRl = checkRateLimit({
    key: `scores-ip:${getClientIp(c)}`,
    limit: 60,
    windowMs: 60_000,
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

  const memberRl = checkRateLimit({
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
      // Only the final in-progress word at time-up may be incomplete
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

  const weekKey = getJstWeekKey();

  // Query prior personal best & prior weekly leader BEFORE inserting new score
  const [priorMemberScores, priorWeekScores, packRow] = await Promise.all([
    db
      .select({ score: schema.scores.score })
      .from(schema.scores)
      .where(
        and(
          eq(schema.scores.roomId, room.id),
          eq(schema.scores.packId, session.packId),
          eq(schema.scores.memberId, member.id),
        ),
      ),
    db
      .select({
        memberId: schema.scores.memberId,
        score: schema.scores.score,
        nickname: schema.roomMembers.nickname,
      })
      .from(schema.scores)
      .innerJoin(schema.roomMembers, eq(schema.scores.memberId, schema.roomMembers.id))
      .where(
        and(
          eq(schema.scores.roomId, room.id),
          eq(schema.scores.packId, session.packId),
          eq(schema.scores.weekKey, weekKey),
        ),
      ),
    db.query.wordPacks.findFirst({ where: eq(schema.wordPacks.id, session.packId) }),
  ]);

  const previousPersonalBest =
    priorMemberScores.length > 0 ? Math.max(...priorMemberScores.map((s) => s.score)) : null;

  let previousLeader: { memberId: string; nickname: string; score: number } | null = null;
  for (const row of priorWeekScores) {
    if (!previousLeader || row.score > previousLeader.score) {
      previousLeader = row;
    }
  }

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
  const allPackScores = await db
    .select({
      memberId: schema.scores.memberId,
      score: schema.scores.score,
      weekKey: schema.scores.weekKey,
    })
    .from(schema.scores)
    .where(and(eq(schema.scores.roomId, room.id), eq(schema.scores.packId, session.packId)));

  const weeklyBestMap = new Map<string, number>();
  const allTimeBestMap = new Map<string, number>();

  for (const row of allPackScores) {
    const prevAll = allTimeBestMap.get(row.memberId) ?? -1;
    if (row.score > prevAll) allTimeBestMap.set(row.memberId, row.score);

    if (row.weekKey === weekKey) {
      const prevW = weeklyBestMap.get(row.memberId) ?? -1;
      if (row.score > prevW) weeklyBestMap.set(row.memberId, row.score);
    }
  }

  const weeklySorted = [...weeklyBestMap.entries()].sort((a, b) => b[1] - a[1]);
  const allTimeSorted = [...allTimeBestMap.entries()].sort((a, b) => b[1] - a[1]);

  const weeklyRank = weeklySorted.findIndex(([mid]) => mid === member.id) + 1;
  const allTimeRank = allTimeSorted.findIndex(([mid]) => mid === member.id) + 1;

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
  const roomUrl = `${getAppUrl(c.env, c.req.url)}/r/${room.slug}`;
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
          roomId: room.id,
          memberId: member.id,
          packId: session.packId,
          event: {
            type: "new_leader",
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

playRoutes.get("/r/:slug/ranking", async (c) => {
  const slug = c.req.param("slug");
  const requestedPackId = c.req.query("packId");
  const db = drizzle(c.env.DB, { schema });
  await ensurePresetPacksSeeded(db);

  const room = await db.query.rooms.findFirst({ where: eq(schema.rooms.slug, slug) });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const weekKey = getJstWeekKey();

  const availablePacks = await db
    .select()
    .from(schema.wordPacks)
    .where(
      and(
        eq(schema.wordPacks.isActive, 1),
        or(isNull(schema.wordPacks.roomId), eq(schema.wordPacks.roomId, room.id)),
      ),
    )
    .orderBy(desc(schema.wordPacks.createdAt));

  const targetPack =
    availablePacks.find((p) => p.id === requestedPackId) ?? availablePacks[0] ?? null;
  if (!targetPack) {
    return c.json({ error: "有効なお題パックがありません" }, 404);
  }

  const [packScores, allRoomWeekScores, allRoomPriorScores] = await Promise.all([
    db
      .select({
        memberId: schema.scores.memberId,
        nickname: schema.roomMembers.nickname,
        score: schema.scores.score,
        keysPerSec: schema.scores.keysPerSec,
        accuracy: schema.scores.accuracy,
        completedWords: schema.scores.completedWords,
        weekKey: schema.scores.weekKey,
        createdAt: schema.scores.createdAt,
      })
      .from(schema.scores)
      .innerJoin(schema.roomMembers, eq(schema.scores.memberId, schema.roomMembers.id))
      .where(and(eq(schema.scores.roomId, room.id), eq(schema.scores.packId, targetPack.id))),
    db
      .select({
        memberId: schema.scores.memberId,
        nickname: schema.roomMembers.nickname,
        packId: schema.scores.packId,
        score: schema.scores.score,
        correctKeys: schema.scores.correctKeys,
      })
      .from(schema.scores)
      .innerJoin(schema.roomMembers, eq(schema.scores.memberId, schema.roomMembers.id))
      .where(and(eq(schema.scores.roomId, room.id), eq(schema.scores.weekKey, weekKey))),
    db
      .select({
        memberId: schema.scores.memberId,
        packId: schema.scores.packId,
        score: schema.scores.score,
      })
      .from(schema.scores)
      .where(and(eq(schema.scores.roomId, room.id), ne(schema.scores.weekKey, weekKey))),
  ]);

  type RowShape = (typeof packScores)[number];
  const weekBestByMember = new Map<string, RowShape>();
  const allBestByMember = new Map<string, RowShape>();

  for (const row of packScores) {
    const prevAll = allBestByMember.get(row.memberId);
    if (!prevAll || row.score > prevAll.score) {
      allBestByMember.set(row.memberId, row);
    }
    if (row.weekKey === weekKey) {
      const prevW = weekBestByMember.get(row.memberId);
      if (!prevW || row.score > prevW.score) {
        weekBestByMember.set(row.memberId, row);
      }
    }
  }

  const toRankingEntries = (rows: RowShape[]): RankingEntry[] =>
    rows
      .sort((a, b) => b.score - a.score || a.createdAt - b.createdAt)
      .map((r, idx) => ({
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

  // Compute Weekly Growth leaderboard (across all packs in the room)
  const priorBestByMemberPack = new Map<string, number>();
  for (const row of allRoomPriorScores) {
    const key = `${row.memberId}:${row.packId}`;
    const prev = priorBestByMemberPack.get(key) ?? 0;
    if (row.score > prev) priorBestByMemberPack.set(key, row.score);
  }

  const weekBestByMemberPack = new Map<
    string,
    { memberId: string; nickname: string; score: number }
  >();
  let weeklyTotalKeys = 0;

  for (const row of allRoomWeekScores) {
    weeklyTotalKeys += row.correctKeys;
    const key = `${row.memberId}:${row.packId}`;
    const prev = weekBestByMemberPack.get(key);
    if (!prev || row.score > prev.score) {
      weekBestByMemberPack.set(key, {
        memberId: row.memberId,
        nickname: row.nickname,
        score: row.score,
      });
    }
  }

  const growthByMember = new Map<string, GrowthEntry>();
  for (const [key, curr] of weekBestByMemberPack.entries()) {
    const prevBest = priorBestByMemberPack.get(key);
    if (!prevBest || curr.score <= prevBest) continue;
    const improvement = curr.score - prevBest;
    const improvementPct = Math.round((improvement / prevBest) * 100);
    const existing = growthByMember.get(curr.memberId);
    if (!existing || improvement > existing.improvement) {
      growthByMember.set(curr.memberId, {
        memberId: curr.memberId,
        nickname: curr.nickname,
        previousBest: prevBest,
        currentBest: curr.score,
        improvement,
        improvementPct,
      });
    }
  }

  const weeklyGrowth = [...growthByMember.values()]
    .sort((a, b) => b.improvement - a.improvement)
    .slice(0, 5);

  const response: RoomRankingResponse = {
    weekKey,
    packId: targetPack.id,
    packTitle: targetPack.title,
    weeklyRanking: toRankingEntries([...weekBestByMember.values()]),
    allTimeRanking: toRankingEntries([...allBestByMember.values()]),
    weeklyGrowth,
    weeklyTotalKeys,
    weeklyTotalPlays: allRoomWeekScores.length,
  };

  return c.json(response);
});

export { playRoutes };
