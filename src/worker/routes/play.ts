import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { z } from "zod";
import { packLinks } from "../../shared/pack-links";
import { PRESET_PACKS } from "../../shared/presets";
import { GAME_DURATION_SEC, getJstWeekKey } from "../../shared/scoring";
import { openingGreetingById } from "../../shared/room-greeting";
import { ROOM_IP_RATE } from "../../shared/room-limits";
import type {
  RoomPublicInfo,
  RoomRankingResponse,
  ScoreResultData,
} from "../../shared/types";
import { activeRoomPackFilter, rankingPacks, roomPackSummaries, sessionWords } from "../db/room-packs";
import * as schema from "../db/schema";
import { saveRoomScore } from "../db/solo-scores";
import { getSignedLogin, loginActive, LoginEnded, loginWrite } from "../lib/auth";
import { hashPassword, needsPasswordRehash, sha256Base64Url, verifyPassword } from "../lib/crypto";
import { parseNotifyConfig } from "../lib/digest";
import { type AppBindings, getAppUrl, getTeamsBotCredentials, getWebhookEncryptionKey } from "../lib/env";
import { fetchWeeklyGrowth, toRankingEntries, type BestScoreRow } from "../lib/leaderboard";
import {
  checkRateLimit,
  checkSharedRateLimit,
  getClientIp,
  peekSharedRateLimit,
  recordSharedRateLimitHit,
} from "../lib/rate-limit";
import {
  SCORE_RECOVERY_MS, scoreSessionExpired, scoreTimingError, soloScoreFields, submissionScoreId, verifySoloScore,
} from "../lib/score-submission";
import { canSendPersonalBestToday, dispatchRoomWebhook, type WebhookEventPayload } from "../lib/webhook";
import { memberTraining } from "./training";

const playRoutes = new Hono<{ Bindings: AppBindings }>();

async function fetchRoomPackBests(
  db: D1Database, roomId: string, packId: string, weekKey?: string,
): Promise<BestScoreRow[]> {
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
    .all<BestScoreRow>();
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

export async function pruneRoomSessions(db: D1Database, now = Date.now()): Promise<void> {
  await db.prepare("DELETE FROM play_sessions WHERE expires_at < ?1")
    .bind(now - SCORE_RECOVERY_MS)
    .run();
}

const joinSchema = z.object({
  nickname: z.string().trim().min(1, "ニックネームを入力してください").max(24),
  anonymousToken: z.string().trim().min(8).max(128).optional(),
  expectedNickname: z.string().trim().min(1).max(24).optional(),
  joinRequest: z.string().regex(/^[0-9a-f]{32}$/).optional(),
  passcode: z.string().trim().max(32).optional(),
});

const startSessionSchema = z.object({
  anonymousToken: z.string().trim().min(8).max(128),
  packId: z.string().trim().min(1),
  firstWordId: z.string().min(1).optional(),
});

const submitScoreSchema = z.object({
  anonymousToken: z.string().trim().min(8).max(128),
  sessionId: z.string().trim().min(1),
  ...soloScoreFields,
  missKeyCounts: z.record(z.string(), z.number().int().min(0)).optional().default({}),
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
  const [packs, stats] = await Promise.all([
    roomPackSummaries(db, room.id),
    c.env.DB.prepare(`SELECT
        (SELECT COUNT(*) FROM room_members WHERE room_id = ?1) AS memberCount,
        COALESCE(SUM(correct_keys), 0) AS weeklyTotalKeys
      FROM scores WHERE room_id = ?1 AND week_key = ?2`)
      .bind(room.id, weekKey).first<{ memberCount: number; weeklyTotalKeys: number }>(),
  ]);

  const info: RoomPublicInfo = {
    id: room.id,
    slug: room.slug,
    name: room.name,
    hasPasscode: Boolean(room.passcodeHash),
    packs,
    weekKey,
    weeklyTotalKeys: stats?.weeklyTotalKeys ?? 0,
    memberCount: stats?.memberCount ?? 0,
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

  // Check existing member by token or logged-in userId
  let existing = parsed.data.anonymousToken
    ? await db.query.roomMembers.findFirst({
        where: and(
          eq(schema.roomMembers.roomId, room.id),
          eq(schema.roomMembers.anonymousToken, parsed.data.anonymousToken),
        ),
      })
    : undefined;

  const signed = await getSignedLogin(c);
  const login = signed && await loginActive(c.env.DB, signed) ? signed : null;
  const endedUserId = login ? undefined : signed?.userId;
  if (endedUserId && (!existing || existing.userId === endedUserId)) throw new LoginEnded();
  const userId = login?.userId ?? null;
  if (!existing && userId) {
    existing = await db.query.roomMembers.findFirst({
      where: and(
        eq(schema.roomMembers.roomId, room.id),
        eq(schema.roomMembers.userId, userId),
      ),
    });
  }

  // Require passcode only for new members (unless owner)
  if (!existing && room.passcodeHash && userId !== room.ownerId) {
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

  const { joinRequest, nickname } = parsed.data;
  const requestedId = joinRequest
    ? await sha256Base64Url(JSON.stringify(["live-entry", room.id, userId, nickname, joinRequest]))
    : undefined;
  if (existing && existing.id !== requestedId) {
    // A restore or rename can reach D1 after another tab renamed this
    // participant. Compare and return the actual name in the same update.
    // Older clients and live forms omit the precondition.
    const { expectedNickname } = parsed.data;
    const { nickname: names, nicknameRevision: revision, userId: linked } = schema.roomMembers;
    // A first entry may find a logged-in member even without a saved
    // browser token. Recover the actual name instead of undoing a rename.
    const next = joinRequest && !parsed.data.anonymousToken ? names : expectedNickname === undefined ? nickname
      : sql`case when ${names} = ${expectedNickname} then ${nickname} else ${names} end`;
    // Another join can link this member after the lookup. Only fill an
    // empty link in the guarded write, and return what SQLite actually saved.
    const rename = db.update(schema.roomMembers).set({
      nickname: next,
      nicknameRevision: sql`${revision} + case when ${names} <> ${next} then 1 else 0 end`,
      userId: login && existing.userId === null ? sql`coalesce(${linked}, ${login.userId})` : undefined,
    }).where(and(
      eq(schema.roomMembers.id, existing.id),
      // With an ended login, the room token must still belong to an
      // independent member at write time. An unlinked member counts too.
      endedUserId ? sql`${linked} IS NOT ${endedUserId}` : undefined,
    )).returning({ nickname: names, nickname_revision: revision, user_id: linked });
    const [row] = login && (!existing.userId || existing.userId === userId)
      ? await loginWrite(c.env.DB, login, rename) as Awaited<typeof rename>
      : await rename;
    if (!row && endedUserId) throw new LoginEnded();
    if (!row) return c.json({ error: "もう一度ルームに入室してください。" }, 401);

    return c.json({
      member: {
        id: existing.id,
        nickname: row.nickname,
        nicknameRevision: row.nickname_revision,
        linkedUserId: row.user_id,
        training: await memberTraining(db, room, existing.id, row.nickname),
      },
      anonymousToken: existing.anonymousToken,
    });
  }

  // An entry form can time out after the INSERT committed. Scope its random
  // request key to this room and identity. Concurrent retries then contend
  // on the same primary key, without storing or publishing the request key.
  const memberId = requestedId ?? crypto.randomUUID();
  // Always mint a fresh server-generated token for new memberships.
  let anonymousToken: string = crypto.randomUUID();
  const insert = db.insert(schema.roomMembers).values({
    id: memberId, roomId: room.id, userId, anonymousToken, nickname, createdAt: Date.now(),
  });
  let created = true;
  let nicknameRevision = 0;
  if (joinRequest) {
    const create = insert.onConflictDoNothing({ target: schema.roomMembers.id })
      .returning({ id: schema.roomMembers.id });
    const rows = login ? await loginWrite(c.env.DB, login, create) : await create;
    if (!rows.length) {
      // The normal passcode check above also applies on a retry. Never
      // recover another identity's token or accept a long-expired request.
      const prior = await db.query.roomMembers.findFirst({ where: eq(schema.roomMembers.id, memberId) });
      if (!prior || prior.roomId !== room.id || prior.userId !== userId || prior.nickname !== nickname ||
          Date.now() >= prior.createdAt + 10 * 60_000) {
        return c.json({ error: "前回の入室を確認できませんでした。もう一度入室してください。" }, 409);
      }
      anonymousToken = prior.anonymousToken;
      nicknameRevision = prior.nicknameRevision;
      created = false;
    }
  } else if (login) await loginWrite(c.env.DB, login, insert);
  else await insert;

  return c.json(
    {
      member: {
        id: memberId,
        nickname,
        nicknameRevision,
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

  const { wordPacks: packs, words } = schema;
  const rows = await db.select({
    pack: { id: packs.id, title: packs.title, description: packs.description },
    word: { id: words.id, display: words.display, reading: words.reading, hint: words.hint },
  }).from(packs).leftJoin(words, eq(words.packId, packs.id))
    .where(and(eq(packs.id, packId), activeRoomPackFilter(room.id))).orderBy(words.sortOrder);
  if (!rows.length) return c.json({ error: "お題パックが見つかりません" }, 404);
  return c.json({ pack: rows[0].pack, words: rows.flatMap(row => row.word ? [row.word] : []) });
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

  const { packId, firstWordId } = parsed.data;
  const sessionId = crypto.randomUUID();
  const now = Date.now();
  const expiresAt = now + (GAME_DURATION_SEC + 90) * 1000;

  // Content edits assign a new set of word IDs. Do not start with an old
  // preview, or with a pack that was disabled after the preview loaded.
  const started = await c.env.DB.prepare(`
    INSERT INTO play_sessions (id, room_id, member_id, pack_id, started_at, expires_at)
    SELECT ?1, ?2, ?3, id, ?4, ?5 FROM word_packs
    WHERE id = ?6 AND is_active = 1 AND (room_id = ?2 OR room_id IS NULL)
      AND (?7 IS NULL OR EXISTS (SELECT 1 FROM words WHERE pack_id = ?6 AND id = ?7))
    RETURNING id
  `).bind(sessionId, room.id, member.id, now, expiresAt, packId, firstWordId ?? null).first();
  if (!started) {
    const pack = await db.query.wordPacks.findFirst({
      where: and(eq(schema.wordPacks.id, packId), activeRoomPackFilter(room.id)),
    });
    if (!pack) return c.json({ error: "お題パックが見つかりません" }, 404);
    return c.json({ error: "問題集が更新されました。もう一度開始してください。" }, 409);
  }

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
  if (!session || (session.consumed && !parsed.data.submissionId)) {
    return c.json({ error: "セッションが無効または送信済みです" }, 400);
  }

  const now = Date.now();
  if (scoreSessionExpired(session, now)) {
    return c.json({ error: "セッションの有効期限が切れました" }, 400);
  }

  const timingError = scoreTimingError(now - session.startedAt, parsed.data.durationMs);
  if (timingError) return c.json({ error: timingError }, 400);

  const scoreId = await submissionScoreId("room", room.id, parsed.data);
  let verified;
  if (!session.consumed) {
    const packWords = await sessionWords(c.env.DB, session.id, session.packId);
    const wordMap = new Map(packWords.map((w) => [w.id, w]));
    verified = verifySoloScore(parsed.data.wordLogs, (id, index) =>
      wordMap.get(id) ?? (index === 0 ? openingGreetingById(id) : undefined));
  }
  // An identical request may have committed after we read the session. An
  // intervening edit then replaces the IDs without archiving a consumed run.
  // Never insert an invalid log, but still allow a matching committed receipt.
  const writable = verified && "metrics" in verified ? verified : undefined;
  const saved = await saveRoomScore(c.env.DB, session, scoreId, now, writable, Boolean(parsed.data.submissionId));
  if (!saved) {
    if (verified && "error" in verified) return c.json(verified, 400);
    return c.json({ error: "セッションが無効または送信済みです" }, 400);
  }
  const { metrics, totals, weekKey } = saved;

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

  let notifiedReason: string | null = null;
  // A session can finish after its owner makes the pack a draft.
  // Save the score, but never publish the draft title or send a dead link.
  const pack = saved.created && metrics.score > 0 && await db
    .select({ title: schema.wordPacks.title }).from(schema.wordPacks)
    .innerJoin(schema.roomWebhooks, eq(schema.roomWebhooks.roomId, room.id))
    .where(and(eq(schema.wordPacks.id, session.packId), activeRoomPackFilter(room.id),
      eq(schema.roomWebhooks.enabled, 1))).get();
  if (pack) {
    const config = parseNotifyConfig(room.notifyConfigJson);
    const { play: roomUrl, ranking: rankingUrl } = packLinks(
      `${getAppUrl(c.env, c.req.url)}/r/${room.slug}`, session.packId,
    );
    const common = {
      roomName: room.name, roomUrl, packTitle: pack.title, nickname: member.nickname,
      score: metrics.score, rankGrade: metrics.rankGrade, keysPerSec: metrics.keysPerSec, accuracy: metrics.accuracy,
    };
    let event: WebhookEventPayload | undefined;
    // The leaderboard can finish loading after the saved week has ended.
    if (isNewWeeklyLeader && config.onNewLeader && weekKey === getJstWeekKey(new Date(Date.now()))) {
      notifiedReason = isDethroningLeader ? "王座交代" : "週間1位獲得";
      event = {
        ...common, type: "new_leader", rankingUrl, previousLeader: previousLeader?.nickname ?? null,
        top3: weeklySorted.slice(0, 3).map(({ nickname, score }) => ({ nickname, score })),
      };
    } else if (isPersonalBest && config.onPersonalBest && (
      previousPersonalBest === null ||
      (previousPersonalBest > 0 && (metrics.score - previousPersonalBest) / previousPersonalBest >= 0.05 &&
        await canSendPersonalBestToday(db, room.id, member.id, session.packId))
    )) {
      notifiedReason = previousPersonalBest === null ? "初記録" : "自己ベスト更新";
      event = { ...common, type: "personal_best", diff: personalBestDiff };
    } else if (config.onEveryPlay) {
      notifiedReason = "プレイ結果";
      event = { ...common, type: "every_play" };
    }
    if (event) {
      c.executionCtx.waitUntil(dispatchRoomWebhook({
        db, encryptionKey: getWebhookEncryptionKey(c.env), teamsBot: getTeamsBotCredentials(c.env),
        notificationVersion: room.notificationVersion,
        roomId: room.id, memberId: member.id, packId: session.packId, event,
      }));
    }
  }

  const result: ScoreResultData = {
    id: scoreId,
    ...metrics,
    ...totals,
    weekKey,
    serverWeekKey: getJstWeekKey(new Date(Date.now())),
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

  const packs = await rankingPacks(db, room.id);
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

  const availablePacks = await rankingPacks(db, room.id);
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
