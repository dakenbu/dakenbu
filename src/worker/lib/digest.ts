import { and, asc, desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { getJstWeekKey } from "../../shared/scoring";
import { DEFAULT_NOTIFY_CONFIG, type NotifyConfig } from "../../shared/types";
import * as schema from "../db/schema";
import { type AppBindings, getAppUrl, getTeamsBotCredentials, getWebhookEncryptionKey } from "./env";
import { fetchWeeklyGrowth } from "./leaderboard";
import { dispatchRoomWebhook, type DeliveryResult } from "./webhook";

export function parseNotifyConfig(json: string): NotifyConfig {
  try {
    const parsed = JSON.parse(json) as Partial<NotifyConfig>;
    return { ...DEFAULT_NOTIFY_CONFIG, ...parsed };
  } catch {
    return { ...DEFAULT_NOTIFY_CONFIG };
  }
}

export async function sendWeeklyDigestForRoom(
  env: AppBindings,
  roomId: string,
  bypassConfigCheck = false,
  manualTarget?: string,
  authorize?: () => Promise<boolean>,
): Promise<DeliveryResult> {
  const db = drizzle(env.DB, { schema });
  const room = await db.query.rooms.findFirst({ where: eq(schema.rooms.id, roomId) });
  if (!room) return { ok: false, error: "ルームが見つかりません" };

  const config = parseNotifyConfig(room.notifyConfigJson);
  if (!bypassConfigCheck && !config.onWeeklyDigest) {
    return { ok: false, error: "週次ダイジェストが無効です" };
  }

  const weekKey = getJstWeekKey();

  const { scores, roomMembers, wordPacks } = schema;
  const partition = sql`PARTITION BY ${scores.memberId}, ${scores.packId}`;
  const perPack = db.select({
    memberId: scores.memberId,
    packId: scores.packId,
    score: scores.score,
    createdAt: scores.createdAt,
    keys: sql<number>`sum(${scores.correctKeys}) OVER (${partition})`.as("keys"),
    plays: sql<number>`count(*) OVER (${partition})`.as("plays"),
    position: sql<number>`row_number() OVER (${partition}
      ORDER BY ${scores.score} DESC, ${scores.createdAt}, ${scores.id})`.as("position"),
  }).from(scores).where(and(eq(scores.roomId, roomId), eq(scores.weekKey, weekKey))).as("per_pack");

  // One row per member and pack. Order equal scores just like the room ranking.
  const weekScores = await db.select({
    memberId: perPack.memberId, packId: perPack.packId, score: perPack.score,
    keys: perPack.keys, plays: perPack.plays, nickname: roomMembers.nickname,
    packTitle: sql<string>`CASE WHEN ${wordPacks.isActive} = 1 THEN ${wordPacks.title} ELSE '非公開の問題集' END`,
  }).from(perPack)
    .innerJoin(roomMembers, eq(perPack.memberId, roomMembers.id))
    .innerJoin(wordPacks, eq(perPack.packId, wordPacks.id))
    .where(eq(perPack.position, 1))
    .orderBy(desc(perPack.score), asc(perPack.createdAt), asc(perPack.memberId), asc(perPack.packId));

  let weeklyTotalKeys = 0;
  let weeklyTotalPlays = 0;
  const playCountByMember = new Map<string, { nickname: string; playCount: number }>();
  const top3: { rank: number; nickname: string; score: number; packTitle: string }[] = [];
  for (const row of weekScores) {
    weeklyTotalKeys += row.keys;
    weeklyTotalPlays += row.plays;
    const current = playCountByMember.get(row.memberId);
    if (current) current.playCount += row.plays;
    else {
      playCountByMember.set(row.memberId, { nickname: row.nickname, playCount: row.plays });
      if (top3.length < 3) {
        top3.push({ rank: top3.length + 1, nickname: row.nickname, score: row.score, packTitle: row.packTitle });
      }
    }
  }
  const mostActive = [...playCountByMember.values()].sort((a, b) => b.playCount - a.playCount)[0] ?? null;

  const [topGrowth] = weekScores.length ? await fetchWeeklyGrowth(env.DB, roomId, weekKey) : [];
  const growthMvp = topGrowth ? {
    nickname: topGrowth.nickname, improvement: topGrowth.improvement, improvementPct: topGrowth.improvementPct,
  } : null;

  const roomUrl = `${getAppUrl(env)}/r/${room.slug}/ranking`;

  return dispatchRoomWebhook({
    db,
    encryptionKey: getWebhookEncryptionKey(env),
    teamsBot: getTeamsBotCredentials(env),
    roomId,
    manualTarget,
    authorize,
    notificationVersion: bypassConfigCheck ? undefined : room.notificationVersion,
    bypassRateLimit: true,
    event: {
      type: "weekly_digest",
      roomName: room.name,
      roomUrl,
      weekKey,
      top3,
      growthMvp,
      mostActive,
      weeklyTotalKeys,
      weeklyTotalPlays,
    },
  });
}

export async function runWeeklyDigestCron(env: AppBindings): Promise<void> {
  const db = drizzle(env.DB, { schema });
  const allRooms = await db.select({ id: schema.rooms.id, notifyConfigJson: schema.rooms.notifyConfigJson }).from(schema.rooms);

  for (const room of allRooms) {
    const cfg = parseNotifyConfig(room.notifyConfigJson);
    if (!cfg.onWeeklyDigest) continue;
    try {
      await sendWeeklyDigestForRoom(env, room.id, false);
    } catch {
      // Continue with other rooms. Never log a webhook URL or service response.
      console.error("weekly_digest_failed", room.id);
    }
  }
}
