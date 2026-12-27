import { and, desc, eq, gte, isNull, lt, or } from "drizzle-orm";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { normalizeWordReading, wordReadingError, samePackWords, WORD_LIMITS, ROOM_PACK_LIMITS } from "../../shared/csv-import";
import { FREE_MAX_CUSTOM_PACKS, FREE_MAX_ROOMS } from "../../shared/room-limits";
import { DEFAULT_NOTIFY_CONFIG, webhookProvider, type RoomSummary } from "../../shared/types";
import { createRoomPack, deleteRoomPack, roomPackDetails, updateRoomPack } from "../db/room-packs";
import * as schema from "../db/schema";
import { ensurePresetPacksSeeded } from "../db/seed";
import { getAuthenticatedUser } from "../lib/auth";
import { encryptSecret, generateOpaqueToken, generateRandomSlug, hashPassword, sha256Base64Url } from "../lib/crypto";
import { parseNotifyConfig, sendWeeklyDigestForRoom } from "../lib/digest";
import { type AppBindings, getAppUrl, getTeamsBotCredentials, getWebhookEncryptionKey } from "../lib/env";
import { generateTeamsLinkCode } from "../lib/teams-bot";
import { dispatchRoomWebhook, validateWebhookUrl, webhookVersion } from "../lib/webhook";
import { deleteWithLiveRooms } from "./live";

const roomRoutes = new Hono<{ Bindings: AppBindings }>();

const createRoomSchema = z.object({
  name: z.string().trim().min(1, "ルーム名を入力してください").max(50),
  passcode: z.string().trim().max(32).optional(),
});

const updateRoomSchema = z.object({
  name: z.string().trim().min(1).max(50).optional(),
  passcode: z.string().trim().max(32).nullable().optional(),
  notifyConfig: z
    .object({
      onNewLeader: z.boolean(),
      onPersonalBest: z.boolean(),
      onTrainingPass: z.boolean().optional(),
      onNewPack: z.boolean(),
      onWeeklyDigest: z.boolean(),
      onEveryPlay: z.boolean(),
    })
    .optional(),
});

const webhookSchema = z.object({
  url: z.string().trim().optional(),
  enabled: z.boolean().optional(),
  remove: z.boolean().optional(),
});

const draftWordSchema = z.object({
  display: z.string().trim().min(1).max(WORD_LIMITS.display),
  reading: z.string().trim().min(1),
  hint: z.string().trim().max(WORD_LIMITS.hint).nullish().transform(value => value || null),
});

const wordInputSchema = draftWordSchema.extend({
  reading: z.string().transform(normalizeWordReading).superRefine((reading, ctx) => {
    const message = wordReadingError(reading);
    if (message) ctx.addIssue({ code: "custom", message });
  }),
});

const packInputSchema = z.object({
  title: z.string().trim().min(1, "パック名を入力してください").max(50),
  description: z.string().trim().max(160).optional().default(""),
  isActive: z.boolean().optional().default(true),
  notifyOnCreate: z.boolean().optional().default(true),
  words: z
    .array(wordInputSchema)
    .min(ROOM_PACK_LIMITS.min, `お題は${ROOM_PACK_LIMITS.min}問以上登録してください`)
    .max(ROOM_PACK_LIMITS.max, `1パックあたり最大${ROOM_PACK_LIMITS.max}問まで登録できます`),
});

const editPackSchema = z.object({
  editVersion: z.string().max(64).optional(),
  title: packInputSchema.shape.title,
  description: z.string().trim().max(160).optional(),
  isActive: z.boolean().optional(),
  words: z.array(draftWordSchema).max(ROOM_PACK_LIMITS.max).optional(),
});

// The list and detail endpoints expose the same fields. Count members and scores
// separately so a room with M members and N scores never produces M × N rows.
async function ownedRooms(db: DrizzleD1Database<typeof schema>, ownerId: string, roomId?: string) {
  const { rooms, roomWebhooks: hooks, roomMembers, scores } = schema;
  const rows = await db.select({
    room: rooms,
    provider: hooks.provider,
    enabled: hooks.enabled,
    urlHint: hooks.urlHint,
    ...(roomId === undefined ? {} : { encryptedUrl: hooks.encryptedUrl }),
    channelLabel: hooks.channelLabel,
    workspaceName: hooks.workspaceName,
    memberCount: db.$count(roomMembers, eq(roomMembers.roomId, rooms.id)).as("memberCount"),
    totalPlays: db.$count(scores, eq(scores.roomId, rooms.id)).as("totalPlays"),
  }).from(rooms).leftJoin(hooks, eq(hooks.roomId, rooms.id))
    .where(and(eq(rooms.ownerId, ownerId), roomId === undefined ? undefined : eq(rooms.id, roomId)))
    .orderBy(desc(rooms.createdAt));

  return rows.map(({ room, ...row }) => {
    const summary: RoomSummary = {
      id: room.id,
      slug: room.slug,
      name: room.name,
      hasPasscode: Boolean(room.passcodeHash),
      rankingApiEnabled: Boolean(room.rankingApiKeyHash),
      webhookProvider: webhookProvider(row.provider ?? undefined),
      webhookEnabled: Boolean(row.enabled),
      webhookUrlHint: row.urlHint,
      webhookChannelLabel: row.channelLabel,
      webhookWorkspaceName: row.workspaceName,
      notifyConfig: parseNotifyConfig(room.notifyConfigJson),
      memberCount: row.memberCount,
      totalPlays: row.totalPlays,
      createdAt: room.createdAt,
    };
    return { summary, rankingApiKeyHash: room.rankingApiKeyHash, encryptedUrl: row.encryptedUrl };
  });
}

roomRoutes.get("/", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const rows = await ownedRooms(drizzle(c.env.DB, { schema }), user.id);
  return c.json({ rooms: rows.map(row => row.summary) });
});

roomRoutes.post("/", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const body = await c.req.json().catch(() => null);
  const parsed = createRoomSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "入力内容を確認してください" }, 400);
  }

  const db = drizzle(c.env.DB, { schema });
  await ensurePresetPacksSeeded(db);

  if (user.plan === "free") {
    const count = await db.$count(schema.rooms, eq(schema.rooms.ownerId, user.id));
    if (count >= FREE_MAX_ROOMS) {
      return c.json(
        { error: `ルームは最大${FREE_MAX_ROOMS}個まで作成できます` },
        403,
      );
    }
  }

  const id = crypto.randomUUID();
  const slug = generateRandomSlug(10);
  const passcodeHash = parsed.data.passcode
    ? await hashPassword(parsed.data.passcode, getWebhookEncryptionKey(c.env))
    : null;
  const now = Date.now();

  await db.insert(schema.rooms).values({
    id,
    ownerId: user.id,
    slug,
    name: parsed.data.name,
    passcodeHash,
    notifyConfigJson: JSON.stringify(DEFAULT_NOTIFY_CONFIG),
    createdAt: now,
  });

  const room: RoomSummary = {
    id,
    slug,
    name: parsed.data.name,
    hasPasscode: Boolean(passcodeHash),
    rankingApiEnabled: false,
    webhookProvider: null,
    webhookEnabled: false,
    webhookUrlHint: null,
    webhookChannelLabel: null,
    webhookWorkspaceName: null,
    notifyConfig: { ...DEFAULT_NOTIFY_CONFIG },
    memberCount: 0,
    totalPlays: 0,
    createdAt: now,
  };

  return c.json({ room }, 201);
});

roomRoutes.get("/:roomId", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const roomId = c.req.param("roomId");
  const db = drizzle(c.env.DB, { schema });

  const [owned] = await ownedRooms(db, user.id, roomId);
  if (!owned) return c.json({ error: "ルームが見つかりません" }, 404);

  const packs = await roomPackDetails(db, roomId);
  const teamsBot = getTeamsBotCredentials(c.env);
  const integrations = {
    slack: Boolean(c.env.SLACK_CLIENT_ID && c.env.SLACK_CLIENT_SECRET),
    discord: Boolean(c.env.DISCORD_CLIENT_ID && c.env.DISCORD_CLIENT_SECRET),
    teamsApp: Boolean(teamsBot),
    teamsAppInstallUrl: teamsBot
      ? `https://teams.microsoft.com/l/app/${encodeURIComponent(teamsBot.catalogAppId)}`
      : null,
  };

  c.header("Cache-Control", "no-store");
  return c.json({
    room: {
      ...owned.summary,
      rankingKeyVersion: await keyVersion(owned.rankingApiKeyHash),
      webhookVersion: owned.encryptedUrl ? await webhookVersion(owned.encryptedUrl) : undefined,
    },
    packs, integrations,
  });
});

// A version identifies the key shown as active in the admin tab, without exposing its stored hash.
async function keyVersion(hash: string | null) {
  return hash ? sha256Base64Url(`ranking-version:${hash}`) : null;
}

function matchesRankingKey(hash: string | null) {
  return hash === null ? isNull(schema.rooms.rankingApiKeyHash) : eq(schema.rooms.rankingApiKeyHash, hash);
}

const rankingKeyAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("issue") }).strict(),
  z.object({ action: z.enum(["rotate", "revoke"]), version: z.string().length(43) }).strict(),
]);

roomRoutes.post("/:roomId/ranking-key", async (c) => {
  c.header("Cache-Control", "no-store");
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);
  const parsed = rankingKeyAction.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "操作を確認して画面を再読み込みしてください。" }, 400);

  const db = drizzle(c.env.DB, { schema });
  const rooms = schema.rooms;
  const owned = and(eq(rooms.id, c.req.param("roomId")), eq(rooms.ownerId, user.id));
  const room = await db.query.rooms.findFirst({
    columns: { rankingApiKeyHash: true }, where: owned,
  });
  if (!room) {
    return c.json({ error: "ルームが見つかりません" }, 404);
  }

  const conflict = () => c.json({ error: "別の画面で設定が変更されました。最新の状態を確認してください。" }, 409);
  const current = room.rankingApiKeyHash;
  const command = parsed.data;
  if (command.action === "issue" ? current !== null : command.version !== await keyVersion(current)) {
    return conflict();
  }

  const key = command.action === "revoke" ? null : generateOpaqueToken();
  const hash = key ? await sha256Base64Url(key) : null;
  // Check again inside the write so two requests reading the same state cannot both win.
  const [updated] = await db.update(rooms)
    .set({ rankingApiKeyHash: hash })
    .where(and(owned, matchesRankingKey(current)))
    .returning({ id: rooms.id });
  if (!updated) return conflict();
  return c.json({ key, version: await keyVersion(hash) });
});

roomRoutes.patch("/:roomId", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const roomId = c.req.param("roomId");
  const body = await c.req.json().catch(() => null);
  const parsed = updateRoomSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: "入力内容を確認してください" }, 400);
  }

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const updates: Partial<typeof schema.rooms.$inferInsert> = {};
  if (parsed.data.name !== undefined) updates.name = parsed.data.name;
  if (parsed.data.notifyConfig !== undefined) {
    updates.notifyConfigJson = JSON.stringify({
      onTrainingPass: parseNotifyConfig(room.notifyConfigJson).onTrainingPass,
      ...parsed.data.notifyConfig,
    });
  }
  if (parsed.data.passcode !== undefined) {
    updates.passcodeHash =
      parsed.data.passcode && parsed.data.passcode.length > 0
        ? await hashPassword(parsed.data.passcode, getWebhookEncryptionKey(c.env))
        : null;
  }

  if (Object.keys(updates).length > 0) {
    const [saved] = await db.update(schema.rooms).set(updates).where(and(
      eq(schema.rooms.id, roomId),
      eq(schema.rooms.ownerId, user.id),
    )).returning({ id: schema.rooms.id });
    if (!saved) return c.json({ error: "ルームが見つかりません" }, 404);
  }

  return c.json({ ok: true });
});

roomRoutes.delete("/:roomId", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const roomId = c.req.param("roomId");
  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const deletion = await deleteWithLiveRooms(c.executionCtx, [roomId],
    async () => db.delete(schema.rooms).where(eq(schema.rooms.id, roomId)));
  if (!deletion.ok) return c.json({ error: deletion.error }, deletion.status);
  return c.json({ ok: true });
});

roomRoutes.put("/:roomId/webhook", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const roomId = c.req.param("roomId");
  const body = await c.req.json().catch(() => null);
  const parsed = webhookSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: "入力内容を確認してください" }, 400);

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  if (parsed.data.remove) {
    await db.delete(schema.roomWebhooks).where(eq(schema.roomWebhooks.roomId, roomId));
    return c.json({ ok: true, webhook: null });
  }

  const existing = await db.query.roomWebhooks.findFirst({
    where: eq(schema.roomWebhooks.roomId, roomId),
  });

  const now = Date.now();
  if (parsed.data.url && parsed.data.url.length > 0) {
    const check = validateWebhookUrl(parsed.data.url);
    if (!check.valid || !check.provider || !check.urlHint) {
      return c.json({ error: check.error ?? "無効なWebhook URLです" }, 400);
    }

    const encryptedUrl = await encryptSecret(
      parsed.data.url.trim(),
      getWebhookEncryptionKey(c.env),
    );
    const enabled = parsed.data.enabled === undefined ? 1 : parsed.data.enabled ? 1 : 0;

    if (existing) {
      await db
        .update(schema.roomWebhooks)
        .set({
          provider: check.provider,
          encryptedUrl,
          urlHint: check.urlHint,
          channelLabel: null,
          workspaceName: null,
          externalTargetId: null,
          enabled,
          updatedAt: now,
        })
        .where(eq(schema.roomWebhooks.roomId, roomId));
    } else {
      await db.insert(schema.roomWebhooks).values({
        id: crypto.randomUUID(),
        roomId,
        provider: check.provider,
        encryptedUrl,
        urlHint: check.urlHint,
        channelLabel: null,
        workspaceName: null,
        externalTargetId: null,
        enabled,
        createdAt: now,
        updatedAt: now,
      });
    }

    return c.json({
      ok: true,
      webhook: {
        provider: check.provider,
        urlHint: check.urlHint,
        enabled: Boolean(enabled),
      },
    });
  }

  if (existing && parsed.data.enabled !== undefined) {
    await db
      .update(schema.roomWebhooks)
      .set({ enabled: parsed.data.enabled ? 1 : 0, updatedAt: now })
      .where(eq(schema.roomWebhooks.roomId, roomId));
    return c.json({
      ok: true,
      webhook: {
        provider: existing.provider,
        urlHint: existing.urlHint,
        enabled: parsed.data.enabled,
      },
    });
  }

  return c.json({ error: "Webhook URLを入力してください" }, 400);
});

roomRoutes.post("/:roomId/teams-link-code", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const teamsBot = getTeamsBotCredentials(c.env);
  if (!teamsBot) {
    return c.json({ error: "Teams アプリ連携はサーバー環境変数が未設定のため利用できません" }, 503);
  }

  const roomId = c.req.param("roomId");
  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const now = Date.now();
  const expiresAt = now + 10 * 60 * 1000; // 10 minutes

  // Replace the previous code in the same transaction. Two open admin
  // tabs must not leave two valid codes, even if a candidate collides.
  let code = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generateTeamsLinkCode();
    try {
      await db.batch([
        db.delete(schema.teamsLinkCodes)
          .where(or(eq(schema.teamsLinkCodes.roomId, roomId), lt(schema.teamsLinkCodes.expiresAt, now))),
        db.insert(schema.teamsLinkCodes).values({
          code: candidate, roomId, userId: user.id, expiresAt, consumedAt: null, createdAt: now,
        }),
      ]);
      code = candidate;
      break;
    } catch {
      // retry on unlikely collision
    }
  }

  if (!code) {
    return c.json({ error: "連携コードの発行に失敗しました。もう一度お試しください。" }, 500);
  }

  return c.json({
    code,
    command: `@打鍵部 link ${code}`,
    expiresAt,
    installUrl: `https://teams.microsoft.com/l/app/${encodeURIComponent(teamsBot.catalogAppId)}`,
  });
});

async function manualNotification(c: Context<{ Bindings: AppBindings }>, kind: "test" | "weekly_digest") {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const roomId = c.req.param("roomId");
  if (!roomId) return c.notFound();
  const db = drizzle(c.env.DB, { schema });
  const { rooms, roomWebhooks: hooks, notificationLogs: logs } = schema;
  const [room] = await db.select({ name: rooms.name, slug: rooms.slug, encryptedUrl: hooks.encryptedUrl })
    .from(rooms).leftJoin(hooks, eq(hooks.roomId, rooms.id))
    .where(and(eq(rooms.id, roomId), eq(rooms.ownerId, user.id)));
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);
  if (!room.encryptedUrl) return c.json({ error: "Webhookが設定されていません" }, 400);

  // Use the destination shown to the owner. For older clients, pin it at
  // request time. Dispatch checks the very row it will use after aggregation.
  const manualTarget = c.req.header("X-Webhook-Version") ?? await webhookVersion(room.encryptedUrl);
  const test = kind === "test";
  const limit = test ? 5 : 3;
  const recent = await db.$count(logs, and(eq(logs.roomId, roomId), eq(logs.eventType, kind),
    gte(logs.createdAt, Date.now() - 60_000)));
  if (recent >= limit) {
    c.header("Retry-After", "60");
    const label = test ? "テスト送信" : "ダイジェストの手動送信";
    return c.json({ error: `${label}は1分あたり${limit}回までです。少し待ってからお試しください。` }, 429);
  }

  const result = test
    ? await dispatchRoomWebhook({
        db, roomId, manualTarget, bypassRateLimit: true,
        encryptionKey: getWebhookEncryptionKey(c.env),
        teamsBot: getTeamsBotCredentials(c.env),
        event: { type: "test", roomName: room.name, roomUrl: `${getAppUrl(c.env, c.req.url)}/r/${room.slug}` },
      })
    : await sendWeeklyDigestForRoom(c.env, roomId, true, manualTarget);
  if (!result.ok) {
    return c.json({ error: result.error, code: result.code }, result.code === "destination_changed" ? 409 : 400);
  }
  return c.json({ ok: true });
}

roomRoutes.post("/:roomId/webhook/test", c => manualNotification(c, "test"));
roomRoutes.post("/:roomId/webhook/digest", c => manualNotification(c, "weekly_digest"));

roomRoutes.post("/:roomId/packs", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const roomId = c.req.param("roomId");
  const body = await c.req.json().catch(() => null);
  const parsed = packInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "入力内容を確認してください" }, 400);
  }

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const packId = crypto.randomUUID();
  const created = await createRoomPack(c.env.DB, roomId, packId, parsed.data,
    user.plan === "free" ? FREE_MAX_CUSTOM_PACKS : null);
  if (!created) {
    return c.json({ error: `カスタム問題集は1ルーム最大${FREE_MAX_CUSTOM_PACKS}件まで作成できます` }, 403);
  }

  const notifyCfg = parseNotifyConfig(room.notifyConfigJson);
  if (parsed.data.notifyOnCreate && parsed.data.isActive && notifyCfg.onNewPack) {
    c.executionCtx.waitUntil(
      dispatchRoomWebhook({
        db,
        encryptionKey: getWebhookEncryptionKey(c.env),
        teamsBot: getTeamsBotCredentials(c.env),
        roomId,
        packId,
        event: {
          type: "new_pack",
          roomName: room.name,
          roomUrl: `${getAppUrl(c.env, c.req.url)}/r/${room.slug}`,
          packTitle: parsed.data.title,
          wordCount: parsed.data.words.length,
        },
      }),
    );
  }

  return c.json({ packId }, 201);
});

roomRoutes.put("/:roomId/packs/:packId", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const roomId = c.req.param("roomId");
  const packId = c.req.param("packId");
  const body = await c.req.json().catch(() => null);
  const parsed = editPackSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? "入力内容を確認してください" }, 400);
  }

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const existingPack = await db.query.wordPacks.findFirst({
    where: and(eq(schema.wordPacks.id, packId), eq(schema.wordPacks.roomId, roomId)),
  });
  if (!existingPack) return c.json({ error: "編集可能なカスタムパックが見つかりません" }, 404);

  const { title, description, isActive, words, editVersion } = parsed.data;
  const conflict = "別の画面で問題集が更新されました。ページを再読み込みしてから編集してください。";
  // An editor opened before migration only knows the original, empty version.
  if ((editVersion ?? "") !== existingPack.editVersion) return c.json({ error: conflict }, 409);
  const publishing = isActive === true && !existingPack.isActive;
  const current = words || publishing
    ? await db.select().from(schema.words).where(eq(schema.words.packId, packId)).orderBy(schema.words.sortOrder)
    : [];
  // Older editors send the original words even on a title/visibility edit.
  // Leave legacy spellings and IDs alone. Recheck before publishing a draft.
  const changed = words && !samePackWords(current, words);
  let replacement;
  if (changed || publishing) {
    const checked = packInputSchema.shape.words.safeParse(words ?? current);
    if (!checked.success) return c.json({ error: checked.error.issues[0]?.message ?? "読みを確認してください" }, 400);
    if (changed && !samePackWords(current, checked.data)) replacement = checked.data;
  }
  const updated = await updateRoomPack(c.env.DB, roomId, packId, existingPack.editVersion, {
    title, description: description ?? existingPack.description, isActive: isActive ?? Boolean(existingPack.isActive),
  }, replacement);
  if (!updated) return c.json({ error: conflict }, 409);

  return c.json({ ok: true });
});

const deletePackSchema = z.object({
  editVersion: z.string().max(64), // Existing packs can have the initial empty version.
  scoreCount: z.number().int().nonnegative(),
});

roomRoutes.delete("/:roomId/packs/:packId", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const roomId = c.req.param("roomId");
  const packId = c.req.param("packId");
  const parsed = deletePackSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "ページを再読み込みしてから削除してください。" }, 409);
  const result = await deleteRoomPack(c.env.DB, user.id, roomId, packId, parsed.data.editVersion, parsed.data.scoreCount);
  if (result === "missing") return c.json({ error: "削除できる問題集が見つかりません。" }, 404);
  if (result === "changed") return c.json({ error: "問題集かスコアが更新されたため削除しませんでした。最新の一覧を確認してください。" }, 409);
  if (result === "playing") return c.json({
    error: "練習中またはスコアを再送できる間は削除できません。非公開にして、最後の練習開始から約1時間後にもう一度お試しください。",
  }, 409);
  return c.json({ ok: true });
});

export { roomRoutes };
