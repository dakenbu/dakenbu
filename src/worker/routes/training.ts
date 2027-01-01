import { and, eq, sql } from "drizzle-orm";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import { Hono } from "hono";
import { z } from "zod";
import exams, { kanaVersion, trainingVersion } from "virtual:training-exams";
import { includeRank, passesExam, rankName } from "../../shared/training-rank";
import type { RoomTraining, TrainingReceipt } from "../../shared/types";
import * as schema from "../db/schema";
import { parseNotifyConfig } from "../lib/digest";
import { type AppBindings, getAppUrl, getTeamsBotCredentials, getWebhookEncryptionKey } from "../lib/env";
import { checkRateLimit, checkSharedRateLimit, getClientIp } from "../lib/rate-limit";
import { dispatchRoomWebhook, trainingNotification } from "../lib/webhook";

type DB = DrizzleD1Database<typeof schema>;
type Room = typeof schema.rooms.$inferSelect;

export async function memberTraining(db: DB, room: Room, memberId: string, nickname: string): Promise<RoomTraining> {
  const [passes, hook] = await Promise.all([
    db.select({ examId: schema.roomTrainingPasses.examId, guided: schema.roomTrainingPasses.guided })
      .from(schema.roomTrainingPasses).where(eq(schema.roomTrainingPasses.memberId, memberId))
      .catch(async (error: unknown) => {
        // Only a missing 0011 may degrade to local practice. Check the schema
        // on failure so a normal room join never needs another query.
        const table = await db.get(sql`SELECT 1 FROM sqlite_master WHERE type='table' AND name='room_training_passes'`);
        if (table) throw error;
        return null;
      }),
    parseNotifyConfig(room.notifyConfigJson).onTrainingPass === true
      ? db.query.roomWebhooks.findFirst({
          columns: { enabled: true, provider: true, encryptedUrl: true },
          where: eq(schema.roomWebhooks.roomId, room.id),
        })
      : undefined,
  ]);
  if (!passes) return { unavailable: true, passes: [], bestGrade: null, notification: null };
  const passed = new Set(passes.map(p => p.examId));
  const best = exams.filter(exam => passed.has(exam.id))
    .reduce<Pick<RoomTraining, "bestGrade" | "bestDan">>(includeRank, { bestGrade: null });
  return { passes, ...best,
    notification: await trainingNotification(hook, memberId, nickname) };
}

const submission = z.strictObject({
  anonymousToken: z.string().min(8).max(128),
  examId: z.string().min(1).max(128),
  correctKeys: z.number().int().positive(),
  missKeys: z.number().int().nonnegative(),
  guided: z.boolean(),
  notifyTarget: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
});

export const trainingRoutes = new Hono<{ Bindings: AppBindings }>();

trainingRoutes.get("/training/version", c => {
  c.header("Cache-Control", "no-store");
  return c.json({ version: trainingVersion, kanaVersion });
});

// A lost reply must not trigger a second write, a new admission or a notification.
// Keep the participant token out of URLs and use only the matching room and member.
trainingRoutes.post("/r/:slug/training/passes/check", async c => {
  c.header("Cache-Control", "no-store");
  const limit = checkRateLimit({ key: `training-check:${getClientIp(c)}`, windowMs: 60_000, limit: 120 });
  if (!limit.allowed) return c.json({ error: "しばらく待ってからもう一度確認してください。" }, 429);
  const query = submission.pick({ anonymousToken: true, examId: true }).extend({ memberId: z.string().min(1).max(128) });
  const input = query.safeParse(await c.req.json().catch(() => null));
  if (!input.success || !exams.some(e => e.id === input.data.examId)) {
    return c.json({ error: "確認する力だめしを選び直してください。" }, 400);
  }
  const { memberId, anonymousToken, examId } = input.data;
  const { roomMembers: members, rooms, roomTrainingPasses: passes } = schema;
  const record = await drizzle(c.env.DB).select({ guided: passes.guided })
    .from(members).innerJoin(rooms, eq(rooms.id, members.roomId))
    .leftJoin(passes, and(eq(passes.memberId, members.id), eq(passes.examId, examId)))
    .where(and(eq(rooms.slug, c.req.param("slug")), eq(members.id, memberId), eq(members.anonymousToken, anonymousToken)))
    .get();
  if (!record) return c.json({ error: "もう一度ルームに入室してください。" }, 401);
  return c.json({ memberId, examId, guided: record.guided });
});

trainingRoutes.post("/r/:slug/training/passes", async c => {
  const limit = await checkSharedRateLimit(c.env.DB, {
    key: `training-ip:${getClientIp(c)}`, windowMs: 60_000, limit: 120,
  });
  if (!limit.allowed) {
    c.header("Retry-After", String(limit.retryAfterSec));
    return c.json({ error: "しばらく待ってからもう一度お試しください。" }, 429);
  }
  const input = submission.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "力だめしの記録を確認してください。" }, 400);
  const { anonymousToken, examId, correctKeys, missKeys, guided, notifyTarget } = input.data;
  const index = exams.findIndex(exam => exam.id === examId);
  const exam = exams[index];
  if (!exam || !passesExam(exam, correctKeys, missKeys, guided)) {
    return c.json({ error: "合格条件を満たしていません。" }, 400);
  }
  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({ where: eq(schema.rooms.slug, c.req.param("slug")) });
  if (!room) return c.json({ error: "ルームが見つかりません。" }, 404);
  const member = await db.query.roomMembers.findFirst({
    columns: { id: true, nickname: true },
    where: and(eq(schema.roomMembers.roomId, room.id), eq(schema.roomMembers.anonymousToken, anonymousToken)),
  });
  if (!member) return c.json({ error: "もう一度ルームに入室してください。" }, 401);
  const { passes, notification, unavailable } = await memberTraining(db, room, member.id, member.nickname);
  if (unavailable) return c.json({ error: "ルームへの保存を一時休止しています。しばらくしてからもう一度保存してください。" }, 503);
  const receipt = (status: TrainingReceipt) => c.json({ status });
  const passed = new Set(passes.map(p => p.examId));
  const known = passed.has(examId);
  const previous = exams.slice(0, index).filter(e => !e.branch).at(-1);
  if (!known && previous && !passed.has(previous.id)) {
    return c.json({ error: `先に${rankName(previous)}の合格をルームに記録してください。` }, 409);
  }

  // Only a new row can trigger a notification. The losing tab can still
  // improve a guided pass, even if both tabs saw an empty record.
  const table = schema.roomTrainingPasses;
  const inserted = !known && (await db.insert(table).values({ memberId: member.id, examId, guided })
    .onConflictDoNothing().run()).meta.changes === 1;
  if (!inserted) {
    if (!guided) {
      const updated = await db.update(table).set({ guided: false }).where(and(
        eq(table.memberId, member.id), eq(table.examId, examId), eq(table.guided, true),
      )).run();
      if (updated.meta.changes === 1) return receipt("upgraded");
    }
    return receipt("known");
  }
  if (!notifyTarget) return receipt("saved");
  if (notification?.target !== notifyTarget) return receipt("skipped");

  // Sending is independent of the local unlock. Report actual delivery status to the result screen.
  try {
    const sent = await dispatchRoomWebhook({
      db, roomId: room.id, memberId: member.id, trainingTarget: notifyTarget,
      notificationVersion: room.notificationVersion,
      encryptionKey: getWebhookEncryptionKey(c.env), teamsBot: getTeamsBotCredentials(c.env),
      event: {
        type: "training_pass", roomName: room.name, nickname: member.nickname, grade: exam.grade, dan: exam.dan,
        roomUrl: `${getAppUrl(c.env, c.req.url)}/r/${room.slug}/training`,
      },
    });
    return receipt(sent.ok ? "sent" : "failed");
  } catch {
    return receipt("failed");
  }
});
