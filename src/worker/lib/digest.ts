import { and, eq, ne } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { getJstWeekKey } from "../../shared/scoring";
import { DEFAULT_NOTIFY_CONFIG, type NotifyConfig } from "../../shared/types";
import * as schema from "../db/schema";
import { type AppBindings, getAppUrl, getTeamsBotCredentials, getWebhookEncryptionKey } from "./env";
import { dispatchRoomWebhook } from "./webhook";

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
): Promise<{ ok: boolean; error?: string }> {
  const db = drizzle(env.DB, { schema });
  const room = await db.query.rooms.findFirst({ where: eq(schema.rooms.id, roomId) });
  if (!room) return { ok: false, error: "ルームが見つかりません" };

  const config = parseNotifyConfig(room.notifyConfigJson);
  if (!bypassConfigCheck && !config.onWeeklyDigest) {
    return { ok: false, error: "週次ダイジェストが無効です" };
  }

  const weekKey = getJstWeekKey();

  const weekScores = await db
    .select({
      memberId: schema.scores.memberId,
      packId: schema.scores.packId,
      score: schema.scores.score,
      correctKeys: schema.scores.correctKeys,
      nickname: schema.roomMembers.nickname,
      packTitle: schema.wordPacks.title,
    })
    .from(schema.scores)
    .innerJoin(schema.roomMembers, eq(schema.scores.memberId, schema.roomMembers.id))
    .innerJoin(schema.wordPacks, eq(schema.scores.packId, schema.wordPacks.id))
    .where(and(eq(schema.scores.roomId, roomId), eq(schema.scores.weekKey, weekKey)));

  let weeklyTotalKeys = 0;
  const playCountByMember = new Map<string, { nickname: string; playCount: number }>();
  const bestByMember = new Map<string, { nickname: string; score: number; packTitle: string }>();
  const weekBestByMemberPack = new Map<string, { memberId: string; nickname: string; packId: string; score: number }>();

  for (const row of weekScores) {
    weeklyTotalKeys += row.correctKeys;

    const pc = playCountByMember.get(row.memberId);
    if (pc) pc.playCount += 1;
    else playCountByMember.set(row.memberId, { nickname: row.nickname, playCount: 1 });

    const bm = bestByMember.get(row.memberId);
    if (!bm || row.score > bm.score) {
      bestByMember.set(row.memberId, {
        nickname: row.nickname,
        score: row.score,
        packTitle: row.packTitle,
      });
    }

    const mpKey = `${row.memberId}:${row.packId}`;
    const curMp = weekBestByMemberPack.get(mpKey);
    if (!curMp || row.score > curMp.score) {
      weekBestByMemberPack.set(mpKey, {
        memberId: row.memberId,
        nickname: row.nickname,
        packId: row.packId,
        score: row.score,
      });
    }
  }

  const top3 = [...bestByMember.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((item, i) => ({ rank: i + 1, ...item }));

  const mostActive =
    [...playCountByMember.values()].sort((a, b) => b.playCount - a.playCount)[0] ?? null;

  // Compute Growth MVP comparing this week's best vs prior weeks' best
  const priorScores = await db
    .select({
      memberId: schema.scores.memberId,
      packId: schema.scores.packId,
      score: schema.scores.score,
    })
    .from(schema.scores)
    .where(and(eq(schema.scores.roomId, roomId), ne(schema.scores.weekKey, weekKey)));

  const priorBestMap = new Map<string, number>();
  for (const row of priorScores) {
    const mpKey = `${row.memberId}:${row.packId}`;
    const prev = priorBestMap.get(mpKey) ?? 0;
    if (row.score > prev) priorBestMap.set(mpKey, row.score);
  }

  let growthMvp: { nickname: string; improvement: number; improvementPct: number } | null = null;
  for (const [mpKey, curr] of weekBestByMemberPack.entries()) {
    const prev = priorBestMap.get(mpKey);
    if (!prev || curr.score <= prev) continue;
    const improvement = curr.score - prev;
    const improvementPct = Math.round((improvement / prev) * 100);
    if (!growthMvp || improvement > growthMvp.improvement) {
      growthMvp = { nickname: curr.nickname, improvement, improvementPct };
    }
  }

  const roomUrl = `${getAppUrl(env)}/r/${room.slug}/ranking`;

  return dispatchRoomWebhook({
    db,
    encryptionKey: getWebhookEncryptionKey(env),
    teamsBot: getTeamsBotCredentials(env),
    roomId,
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
      weeklyTotalPlays: weekScores.length,
    },
  });
}

export async function runWeeklyDigestCron(env: AppBindings): Promise<void> {
  const db = drizzle(env.DB, { schema });
  const allRooms = await db.select({ id: schema.rooms.id, notifyConfigJson: schema.rooms.notifyConfigJson }).from(schema.rooms);

  for (const room of allRooms) {
    const cfg = parseNotifyConfig(room.notifyConfigJson);
    if (!cfg.onWeeklyDigest) continue;
    await sendWeeklyDigestForRoom(env, room.id, false);
  }
}
