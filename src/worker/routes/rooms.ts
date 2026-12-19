import { and, desc, eq, gte, isNull, lt, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { z } from "zod";
import { WORD_LIMITS, ROOM_PACK_LIMITS } from "../../shared/csv-import";
import { normalizeReading } from "../../shared/typing-engine";
import { DEFAULT_NOTIFY_CONFIG, webhookProvider, type RoomSummary, type WordPackDetail } from "../../shared/types";
import * as schema from "../db/schema";
import { ensurePresetPacksSeeded } from "../db/seed";
import { getAuthenticatedUser } from "../lib/auth";
import { encryptSecret, generateOpaqueToken, generateRandomSlug, hashPassword, sha256Base64Url } from "../lib/crypto";
import { parseNotifyConfig, sendWeeklyDigestForRoom } from "../lib/digest";
import { type AppBindings, getAppUrl, getTeamsBotCredentials, getWebhookEncryptionKey } from "../lib/env";
import { generateTeamsLinkCode } from "../lib/teams-bot";
import { dispatchRoomWebhook, validateWebhookUrl } from "../lib/webhook";

const roomRoutes = new Hono<{ Bindings: AppBindings }>();

const FREE_MAX_ROOMS = 5;
const FREE_MAX_CUSTOM_PACKS = 30;

const createRoomSchema = z.object({
  name: z.string().trim().min(1, "ルーム名を入力してください").max(50),
  passcode: z.string().trim().max(32).optional(),
});

const updateRoomSchema = z.object({
  name: z.string().trim().min(1).max(50).optional(),
  passcode: z.string().trim().max(32).nullable().optional(),
  rankingKeyVersion: z.string().length(43).nullable().optional(),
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

const wordInputSchema = z.object({
  display: z.string().trim().min(1).max(WORD_LIMITS.display),
  reading: z.string().trim().min(1).max(WORD_LIMITS.reading),
  hint: z.string().trim().max(WORD_LIMITS.hint).optional().nullable(),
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

roomRoutes.get("/", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const db = drizzle(c.env.DB, { schema });

  const ownedRooms = await db
    .select()
    .from(schema.rooms)
    .where(eq(schema.rooms.ownerId, user.id))
    .orderBy(desc(schema.rooms.createdAt));

  const summaries: RoomSummary[] = [];

  for (const r of ownedRooms) {
    const [wh, members, scoreRows] = await Promise.all([
      db.query.roomWebhooks.findFirst({ where: eq(schema.roomWebhooks.roomId, r.id) }),
      db
        .select({ id: schema.roomMembers.id })
        .from(schema.roomMembers)
        .where(eq(schema.roomMembers.roomId, r.id)),
      db
        .select({ id: schema.scores.id })
        .from(schema.scores)
        .where(eq(schema.scores.roomId, r.id)),
    ]);

    summaries.push({
      id: r.id,
      slug: r.slug,
      name: r.name,
      hasPasscode: Boolean(r.passcodeHash),
      rankingApiEnabled: Boolean(r.rankingApiKeyHash),
      webhookProvider: webhookProvider(wh?.provider),
      webhookEnabled: Boolean(wh?.enabled),
      webhookUrlHint: wh?.urlHint ?? null,
      webhookChannelLabel: wh?.channelLabel ?? null,
      webhookWorkspaceName: wh?.workspaceName ?? null,
      notifyConfig: parseNotifyConfig(r.notifyConfigJson),
      memberCount: members.length,
      totalPlays: scoreRows.length,
      createdAt: r.createdAt,
    });
  }

  return c.json({ rooms: summaries });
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
    const existing = await db
      .select({ id: schema.rooms.id })
      .from(schema.rooms)
      .where(eq(schema.rooms.ownerId, user.id));
    if (existing.length >= FREE_MAX_ROOMS) {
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

  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const [wh, members, scoreRows, packRows] = await Promise.all([
    db.query.roomWebhooks.findFirst({ where: eq(schema.roomWebhooks.roomId, room.id) }),
    db
      .select({ id: schema.roomMembers.id })
      .from(schema.roomMembers)
      .where(eq(schema.roomMembers.roomId, room.id)),
    db
      .select({ id: schema.scores.id })
      .from(schema.scores)
      .where(eq(schema.scores.roomId, room.id)),
    db
      .select()
      .from(schema.wordPacks)
      .where(or(isNull(schema.wordPacks.roomId), eq(schema.wordPacks.roomId, room.id)))
      .orderBy(desc(schema.wordPacks.createdAt)),
  ]);

  const packs: WordPackDetail[] = [];
  for (const p of packRows) {
    const wordRows = await db
      .select()
      .from(schema.words)
      .where(eq(schema.words.packId, p.id))
      .orderBy(schema.words.sortOrder);

    packs.push({
      id: p.id,
      roomId: p.roomId,
      title: p.title,
      description: p.description,
      visibility: (p.visibility === "preset" || p.visibility === "public"
        ? p.visibility
        : "private") as WordPackDetail["visibility"],
      isActive: Boolean(p.isActive),
      wordCount: wordRows.length,
      createdAt: p.createdAt,
      words: wordRows.map((w) => ({
        id: w.id,
        display: w.display,
        reading: w.reading,
        hint: w.hint,
      })),
    });
  }

  const summary: RoomSummary = {
    id: room.id,
    slug: room.slug,
    name: room.name,
    hasPasscode: Boolean(room.passcodeHash),
    rankingApiEnabled: Boolean(room.rankingApiKeyHash),
    webhookProvider: webhookProvider(wh?.provider),
    webhookEnabled: Boolean(wh?.enabled),
    webhookUrlHint: wh?.urlHint ?? null,
    webhookChannelLabel: wh?.channelLabel ?? null,
    webhookWorkspaceName: wh?.workspaceName ?? null,
    notifyConfig: parseNotifyConfig(room.notifyConfigJson),
    memberCount: members.length,
    totalPlays: scoreRows.length,
    createdAt: room.createdAt,
  };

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
  return c.json({ room: { ...summary, rankingKeyVersion: await keyVersion(room.rankingApiKeyHash) }, packs, integrations });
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
    columns: { rankingApiKeyHash: true, passcodeHash: true }, where: owned,
  });
  if (!room || room.passcodeHash) {
    return c.json({ error: "対象のルームが見つかりません。合言葉の設定を確認してください。" }, 404);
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
    .where(and(
      owned, isNull(rooms.passcodeHash),
      matchesRankingKey(current),
    ))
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
  const settingPasscode = Boolean(parsed.data.passcode);
  const conflict = () => c.json({ error: "番付APIの設定が変更されたため、保存しませんでした。設定を確認してからもう一度保存してください。" }, 409);
  if (settingPasscode && (parsed.data.rankingKeyVersion ?? null) !== await keyVersion(room.rankingApiKeyHash)) {
    return conflict();
  }
  if (parsed.data.passcode !== undefined) {
    updates.passcodeHash =
      parsed.data.passcode && parsed.data.passcode.length > 0
        ? await hashPassword(parsed.data.passcode, getWebhookEncryptionKey(c.env))
        : null;
    if (updates.passcodeHash) updates.rankingApiKeyHash = null;
  }

  if (Object.keys(updates).length > 0) {
    // Issuance or rotation may have completed while the passcode was being hashed.
    const [saved] = await db.update(schema.rooms).set(updates).where(and(
      eq(schema.rooms.id, roomId),
      eq(schema.rooms.ownerId, user.id),
      settingPasscode ? matchesRankingKey(room.rankingApiKeyHash) : undefined,
    )).returning({ id: schema.rooms.id });
    if (!saved) return conflict();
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

  await db.delete(schema.rooms).where(eq(schema.rooms.id, roomId));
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

  // Clean up expired codes and any previous unconsumed codes for this room
  await db
    .delete(schema.teamsLinkCodes)
    .where(or(eq(schema.teamsLinkCodes.roomId, roomId), lt(schema.teamsLinkCodes.expiresAt, now)));

  let code = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generateTeamsLinkCode();
    try {
      await db.insert(schema.teamsLinkCodes).values({
        code: candidate,
        roomId: room.id,
        userId: user.id,
        expiresAt,
        consumedAt: null,
        createdAt: now,
      });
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

roomRoutes.post("/:roomId/webhook/test", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const roomId = c.req.param("roomId");
  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const oneMinuteAgo = Date.now() - 60_000;
  const recentTests = await db
    .select({ id: schema.notificationLogs.id })
    .from(schema.notificationLogs)
    .where(
      and(
        eq(schema.notificationLogs.roomId, roomId),
        eq(schema.notificationLogs.eventType, "test"),
        gte(schema.notificationLogs.createdAt, oneMinuteAgo),
      ),
    );
  if (recentTests.length >= 5) {
    c.header("Retry-After", "60");
    return c.json({ error: "テスト送信は1分あたり5回までです。少し待ってからお試しください。" }, 429);
  }

  const result = await dispatchRoomWebhook({
    db,
    encryptionKey: getWebhookEncryptionKey(c.env),
    teamsBot: getTeamsBotCredentials(c.env),
    roomId,
    bypassRateLimit: true,
    event: {
      type: "test",
      roomName: room.name,
      roomUrl: `${getAppUrl(c.env, c.req.url)}/r/${room.slug}`,
    },
  });

  if (!result.ok) {
    return c.json({ error: result.error ?? "テスト送信に失敗しました" }, 400);
  }
  return c.json({ ok: true });
});

roomRoutes.post("/:roomId/webhook/digest", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const roomId = c.req.param("roomId");
  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  const oneMinuteAgo = Date.now() - 60_000;
  const recentDigests = await db
    .select({ id: schema.notificationLogs.id })
    .from(schema.notificationLogs)
    .where(
      and(
        eq(schema.notificationLogs.roomId, roomId),
        eq(schema.notificationLogs.eventType, "weekly_digest"),
        gte(schema.notificationLogs.createdAt, oneMinuteAgo),
      ),
    );
  if (recentDigests.length >= 3) {
    c.header("Retry-After", "60");
    return c.json({ error: "ダイジェストの手動送信は1分あたり3回までです。少し待ってからお試しください。" }, 429);
  }

  const result = await sendWeeklyDigestForRoom(c.env, roomId, true);
  if (!result.ok) {
    return c.json({ error: result.error ?? "ダイジェスト送信に失敗しました" }, 400);
  }
  return c.json({ ok: true });
});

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

  if (user.plan === "free") {
    const customPacks = await db
      .select({ id: schema.wordPacks.id })
      .from(schema.wordPacks)
      .where(eq(schema.wordPacks.roomId, roomId));
    if (customPacks.length >= FREE_MAX_CUSTOM_PACKS) {
      return c.json(
        {
          error: `カスタム問題集は1ルーム最大${FREE_MAX_CUSTOM_PACKS}件まで作成できます`,
        },
        403,
      );
    }
  }

  const packId = crypto.randomUUID();
  const now = Date.now();

  await db.insert(schema.wordPacks).values({
    id: packId,
    roomId,
    title: parsed.data.title,
    description: parsed.data.description,
    visibility: "private",
    isActive: parsed.data.isActive ? 1 : 0,
    createdAt: now,
  });

  const wordRows = parsed.data.words.map((w, idx) => ({
    id: crypto.randomUUID(),
    packId,
    display: w.display,
    reading: normalizeReading(w.reading).toLowerCase(),
    hint: w.hint || null,
    sortOrder: idx,
  }));

  const chunkSize = 15;
  for (let i = 0; i < wordRows.length; i += chunkSize) {
    await db.insert(schema.words).values(wordRows.slice(i, i + chunkSize));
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
          wordCount: wordRows.length,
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
  const parsed = packInputSchema.safeParse(body);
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

  await db
    .update(schema.wordPacks)
    .set({
      title: parsed.data.title,
      description: parsed.data.description,
      isActive: parsed.data.isActive ? 1 : 0,
    })
    .where(eq(schema.wordPacks.id, packId));

  await db.delete(schema.words).where(eq(schema.words.packId, packId));

  const wordRows = parsed.data.words.map((w, idx) => ({
    id: crypto.randomUUID(),
    packId,
    display: w.display,
    reading: normalizeReading(w.reading).toLowerCase(),
    hint: w.hint || null,
    sortOrder: idx,
  }));

  const chunkSize = 15;
  for (let i = 0; i < wordRows.length; i += chunkSize) {
    await db.insert(schema.words).values(wordRows.slice(i, i + chunkSize));
  }

  return c.json({ ok: true });
});

roomRoutes.delete("/:roomId/packs/:packId", async (c) => {
  const user = await getAuthenticatedUser(c);
  if (!user) return c.json({ error: "ログインが必要です" }, 401);

  const roomId = c.req.param("roomId");
  const packId = c.req.param("packId");
  const db = drizzle(c.env.DB, { schema });

  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.json({ error: "ルームが見つかりません" }, 404);

  await db
    .delete(schema.wordPacks)
    .where(and(eq(schema.wordPacks.id, packId), eq(schema.wordPacks.roomId, roomId)));
  return c.json({ ok: true });
});

export { roomRoutes };
