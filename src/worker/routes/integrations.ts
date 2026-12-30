import { and, eq, gte, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { WebhookProvider } from "../../shared/types";
import * as schema from "../db/schema";
import { saveRoomNotifications } from "../db/room-notifications";
import { type AccountLogin, getAuthenticatedUser, loginActive } from "../lib/auth";
import {
  decryptSecret,
  encryptSecret,
  generateRandomSlug,
  signSessionToken,
  verifySessionToken,
} from "../lib/crypto";
import {
  type AppBindings,
  getAppUrl,
  getSessionSecret,
  getTeamsBotCredentials,
  getWebhookEncryptionKey,
} from "../lib/env";
import {
  buildHelpActivity,
  buildLinkSuccessActivity,
  buildPersonalWelcomeActivity,
  buildTeamWelcomeActivity,
  buildTextActivity,
  extractChannelConversationId,
  fetchTeamsChannelMeta,
  isAllowedTeamsServiceUrl,
  normalizeServiceUrl,
  parseTeamsBotCommand,
  sendTeamsBotActivity,
  type TeamsBotActivity,
  type TeamsBotTarget,
  verifyBotFrameworkJwt,
} from "../lib/teams-bot";
import { validateWebhookUrl } from "../lib/webhook";

const integrationRoutes = new Hono<{ Bindings: AppBindings }>();

const NONCE_COOKIE_NAME = "dakenbu_integration_nonce";
const STATE_TTL_MS = 1000 * 60 * 10; // 10 minutes

interface IntegrationState extends Record<string, unknown> {
  setup?: boolean;
  notificationVersion: string;
  nonce: string;
  roomId: string;
  userId: string;
  generation?: number;
  provider: WebhookProvider;
  exp: number;
}

function roomNotificationPath(roomId: string, setup = false) {
  return `/dashboard/rooms/${encodeURIComponent(roomId)}?${setup ? "setup=notify" : "tab=webhook"}`;
}

function integrationRedirect(state: IntegrationState | null, key: "integration_error" | "connected", value: string) {
  const path = state?.roomId ? roomNotificationPath(state.roomId, state.setup) : "/dashboard";
  return path + (path.includes("?") ? "&" : "?") + new URLSearchParams({ [key]: value });
}

async function saveOAuthWebhook(params: {
  env: AppBindings;
  login: AccountLogin;
  state: IntegrationState;
  webhookUrl: string;
  channelLabel: string | null;
  workspaceName: string | null;
}): Promise<{ ok: boolean; error?: string }> {
  const { env, state, webhookUrl, channelLabel, workspaceName } = params;
  const check = validateWebhookUrl(webhookUrl);
  if (!check.valid || check.provider !== state.provider || !check.urlHint) {
    return { ok: false, error: "invalid_webhook_url" };
  }

  const encryptedUrl = await encryptSecret(webhookUrl.trim(), getWebhookEncryptionKey(env));
  const saved = await saveRoomNotifications(env.DB, state.roomId, state.userId, state.notificationVersion, null, {
    kind: "replace", enabled: true, provider: state.provider, encryptedUrl, urlHint: check.urlHint,
    channelLabel, workspaceName,
  }, params.login);
  return saved ? { ok: true } : { ok: false, error: "notification_conflict" };
}

// ---------- SLACK APP OAUTH (incoming-webhook) ----------

integrationRoutes.get("/slack/connect", async (c) => {
  const clientId = c.env.SLACK_CLIENT_ID;
  const clientSecret = c.env.SLACK_CLIENT_SECRET;
  const roomId = c.req.query("roomId");

  if (!roomId) return c.redirect("/dashboard");
  if (!clientId || !clientSecret) {
    return c.redirect(`${roomNotificationPath(roomId, c.req.query("setup") === "notify")}&integration_error=slack_unconfigured`);
  }

  const user = await getAuthenticatedUser(c);
  if (!user) return c.redirect("/login");

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.redirect("/dashboard");

  if (room.notificationVersion !== c.req.query("version")) {
    return c.redirect(roomNotificationPath(roomId, c.req.query("setup") === "notify") + "&integration_error=notification_conflict");
  }
  const nonce = generateRandomSlug(24);
  const state = await signSessionToken(
    {
      nonce,
      setup: c.req.query("setup") === "notify",
      notificationVersion: room.notificationVersion,
      roomId: room.id,
      userId: user.id,
      generation: user.login.generation,
      provider: "slack",
      exp: Date.now() + STATE_TTL_MS,
    },
    getSessionSecret(c.env),
  );

  if (!await loginActive(c.env.DB, user.login)) return c.redirect("/login");
  const isHttps = new URL(c.req.url).protocol === "https:";
  setCookie(c, NONCE_COOKIE_NAME, nonce, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "Lax",
    path: "/",
    maxAge: 600,
  });

  const redirectUri = `${getAppUrl(c.env, c.req.url)}/api/integrations/slack/callback`;
  const params = new URLSearchParams({
    client_id: clientId,
    scope: "incoming-webhook",
    redirect_uri: redirectUri,
    state,
  });

  return c.redirect(`https://slack.com/oauth/v2/authorize?${params.toString()}`);
});

integrationRoutes.get("/slack/callback", async (c) => {
  const clientId = c.env.SLACK_CLIENT_ID;
  const clientSecret = c.env.SLACK_CLIENT_SECRET;
  const code = c.req.query("code");
  const rawState = c.req.query("state");
  const oauthError = c.req.query("error");
  const savedNonce = getCookie(c, NONCE_COOKIE_NAME);
  deleteCookie(c, NONCE_COOKIE_NAME, { path: "/" });

  const state = rawState
    ? await verifySessionToken<IntegrationState>(rawState, getSessionSecret(c.env))
    : null;

  if (oauthError) {
    return c.redirect(integrationRedirect(state, "integration_error", "cancelled"));
  }

  if (
    !clientId ||
    !clientSecret ||
    !code ||
    !state ||
    state.provider !== "slack" ||
    !savedNonce ||
    state.nonce !== savedNonce
  ) {
    return c.redirect(integrationRedirect(state, "integration_error", "invalid_state"));
  }

  const user = await getAuthenticatedUser(c);
  if (!user || user.id !== state.userId || user.login.generation !== (state.generation ?? 0)) {
    return c.redirect("/login");
  }

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, state.roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.redirect("/dashboard");
  if (room.notificationVersion !== state.notificationVersion) {
    return c.redirect(integrationRedirect(state, "integration_error", "notification_conflict"));
  }

  const redirectUri = `${getAppUrl(c.env, c.req.url)}/api/integrations/slack/callback`;
  if (!await loginActive(c.env.DB, user.login)) return c.redirect("/login");
  const tokenRes = await fetch("https://slack.com/api/oauth.v2.access", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
    }),
  });

  if (!tokenRes.ok) {
    return c.redirect(integrationRedirect(state, "integration_error", "token_exchange_failed"));
  }

  const tokenJson = (await tokenRes.json()) as {
    ok?: boolean;
    error?: string;
    team?: { name?: string };
    incoming_webhook?: {
      url?: string;
      channel?: string;
    };
  };

  if (!tokenJson.ok || !tokenJson.incoming_webhook?.url) {
    return c.redirect(integrationRedirect(state, "integration_error", "slack_no_webhook"));
  }

  const saved = await saveOAuthWebhook({
    env: c.env,
    login: user.login,
    state,
    webhookUrl: tokenJson.incoming_webhook.url,
    channelLabel: tokenJson.incoming_webhook.channel ?? null,
    workspaceName: tokenJson.team?.name ?? null,
  });

  if (!saved.ok) {
    return c.redirect(integrationRedirect(state, "integration_error", saved.error ?? "save_failed"));
  }

  return c.redirect(integrationRedirect(state, "connected", "slack"));
});

// ---------- DISCORD APP OAUTH (webhook.incoming) ----------

integrationRoutes.get("/discord/connect", async (c) => {
  const clientId = c.env.DISCORD_CLIENT_ID;
  const clientSecret = c.env.DISCORD_CLIENT_SECRET;
  const roomId = c.req.query("roomId");

  if (!roomId) return c.redirect("/dashboard");
  if (!clientId || !clientSecret) {
    return c.redirect(
      `${roomNotificationPath(roomId, c.req.query("setup") === "notify")}&integration_error=discord_unconfigured`,
    );
  }

  const user = await getAuthenticatedUser(c);
  if (!user) return c.redirect("/login");

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.redirect("/dashboard");

  if (room.notificationVersion !== c.req.query("version")) {
    return c.redirect(roomNotificationPath(roomId, c.req.query("setup") === "notify") + "&integration_error=notification_conflict");
  }
  const nonce = generateRandomSlug(24);
  const state = await signSessionToken(
    {
      nonce,
      setup: c.req.query("setup") === "notify",
      notificationVersion: room.notificationVersion,
      roomId: room.id,
      userId: user.id,
      generation: user.login.generation,
      provider: "discord",
      exp: Date.now() + STATE_TTL_MS,
    },
    getSessionSecret(c.env),
  );

  if (!await loginActive(c.env.DB, user.login)) return c.redirect("/login");
  const isHttps = new URL(c.req.url).protocol === "https:";
  setCookie(c, NONCE_COOKIE_NAME, nonce, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "Lax",
    path: "/",
    maxAge: 600,
  });

  const redirectUri = `${getAppUrl(c.env, c.req.url)}/api/integrations/discord/callback`;
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    scope: "webhook.incoming",
    redirect_uri: redirectUri,
    state,
  });

  return c.redirect(`https://discord.com/oauth2/authorize?${params.toString()}`);
});

integrationRoutes.get("/discord/callback", async (c) => {
  const clientId = c.env.DISCORD_CLIENT_ID;
  const clientSecret = c.env.DISCORD_CLIENT_SECRET;
  const code = c.req.query("code");
  const rawState = c.req.query("state");
  const oauthError = c.req.query("error");
  const savedNonce = getCookie(c, NONCE_COOKIE_NAME);
  deleteCookie(c, NONCE_COOKIE_NAME, { path: "/" });

  const state = rawState
    ? await verifySessionToken<IntegrationState>(rawState, getSessionSecret(c.env))
    : null;

  if (oauthError) {
    return c.redirect(integrationRedirect(state, "integration_error", "cancelled"));
  }

  if (
    !clientId ||
    !clientSecret ||
    !code ||
    !state ||
    state.provider !== "discord" ||
    !savedNonce ||
    state.nonce !== savedNonce
  ) {
    return c.redirect(integrationRedirect(state, "integration_error", "invalid_state"));
  }

  const user = await getAuthenticatedUser(c);
  if (!user || user.id !== state.userId || user.login.generation !== (state.generation ?? 0)) {
    return c.redirect("/login");
  }

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, state.roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.redirect("/dashboard");
  if (room.notificationVersion !== state.notificationVersion) {
    return c.redirect(integrationRedirect(state, "integration_error", "notification_conflict"));
  }

  const redirectUri = `${getAppUrl(c.env, c.req.url)}/api/integrations/discord/callback`;
  if (!await loginActive(c.env.DB, user.login)) return c.redirect("/login");
  const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
    }),
  });

  if (!tokenRes.ok) {
    return c.redirect(integrationRedirect(state, "integration_error", "token_exchange_failed"));
  }

  const tokenJson = (await tokenRes.json()) as {
    webhook?: {
      id?: string;
      token?: string;
      name?: string;
      url?: string;
    };
  };

  const wh = tokenJson.webhook;
  const webhookUrl =
    wh?.url ||
    (wh?.id && wh?.token ? `https://discord.com/api/webhooks/${wh.id}/${wh.token}` : null);

  if (!webhookUrl) {
    return c.redirect(integrationRedirect(state, "integration_error", "discord_no_webhook"));
  }

  const saved = await saveOAuthWebhook({
    env: c.env,
    login: user.login,
    state,
    webhookUrl,
    channelLabel: wh?.name || "Discord チャンネル",
    workspaceName: null,
  });

  if (!saved.ok) {
    return c.redirect(integrationRedirect(state, "integration_error", saved.error ?? "save_failed"));
  }

  return c.redirect(integrationRedirect(state, "connected", "discord"));
});

// ---------- MICROSOFT TEAMS BOT APP (Bot Framework Activity Endpoint) ----------

integrationRoutes.post("/teams/messages", async (c) => {
  const creds = getTeamsBotCredentials(c.env);
  if (!creds) {
    return c.json({ error: "Teams Bot is not configured" }, 503);
  }

  const activity = (await c.req.json().catch(() => null)) as TeamsBotActivity | null;
  if (!activity || !activity.type || !activity.serviceUrl || !activity.conversation?.id) {
    return c.json({ error: "Invalid activity payload" }, 400);
  }

  if (!isAllowedTeamsServiceUrl(activity.serviceUrl)) {
    return c.json({ error: "Disallowed serviceUrl" }, 400);
  }

  const jwtCheck = await verifyBotFrameworkJwt({
    authHeader: c.req.header("Authorization"),
    expectedAppId: creds.appId,
    expectedServiceUrl: activity.serviceUrl,
  });
  if (!jwtCheck.valid) {
    console.warn(
      JSON.stringify({
        level: "warn",
        msg: "teams_bot_jwt_rejected",
        reason: jwtCheck.reason,
      }),
    );
    return c.json({ error: "Unauthorized" }, 401);
  }

  const appUrl = getAppUrl(c.env, c.req.url);
  const serviceUrl = normalizeServiceUrl(activity.serviceUrl);
  const replyConversationId = activity.conversation.id;
  const replyToId = activity.id;
  const conversationType = activity.conversation.conversationType ?? "";
  const db = drizzle(c.env.DB, { schema });

  const reply = async (payload: Record<string, unknown>) => {
    try {
      await sendTeamsBotActivity({
        creds,
        serviceUrl,
        conversationId: replyConversationId,
        replyToId,
        activity: payload,
      });
    } catch (err) {
      console.error(
        JSON.stringify({
          level: "error",
          msg: "teams_bot_reply_failed",
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  };

  // App uninstalled from a team/chat -> clean up linked targets
  if (activity.type === "installationUpdate" && activity.action === "remove") {
    const teamId = activity.channelData?.team?.id?.trim();
    const channelConvId = extractChannelConversationId(activity);
    if (channelConvId) {
      await db
        .delete(schema.roomWebhooks)
        .where(
          and(
            eq(schema.roomWebhooks.provider, "teams_bot"),
            eq(schema.roomWebhooks.externalTargetId, channelConvId),
          ),
        );
    }
    if (teamId) {
      const botHooks = await db
        .select()
        .from(schema.roomWebhooks)
        .where(eq(schema.roomWebhooks.provider, "teams_bot"));
      const key = getWebhookEncryptionKey(c.env);
      for (const row of botHooks) {
        try {
          const parsed = JSON.parse(await decryptSecret(row.encryptedUrl, key)) as TeamsBotTarget;
          if (parsed.teamId === teamId) {
            // Replacement keeps the row ID. Only unlink the exact target
            // whose team we checked before the asynchronous decryption.
            const hooks = schema.roomWebhooks;
            await db.delete(hooks).where(and(
              eq(hooks.id, row.id), eq(hooks.provider, "teams_bot"), eq(hooks.encryptedUrl, row.encryptedUrl),
            ));
          }
        } catch {
          // ignore malformed rows
        }
      }
    }
    return c.json({ ok: true });
  }

  // Bot added to a personal chat or team -> AppSource-required welcome message
  if (activity.type === "conversationUpdate") {
    const botId = activity.recipient?.id;
    const botWasAdded =
      Boolean(botId) &&
      Array.isArray(activity.membersAdded) &&
      activity.membersAdded.some((m) => m.id === botId);

    if (botWasAdded) {
      if (conversationType === "personal") {
        await reply(buildPersonalWelcomeActivity(appUrl));
      } else if (conversationType === "channel") {
        await reply(buildTeamWelcomeActivity(appUrl));
      }
    }
    return c.json({ ok: true });
  }

  if (activity.type !== "message") {
    return c.json({ ok: true });
  }

  const cmd = parseTeamsBotCommand(activity.text);

  if (cmd.type === "help") {
    await reply(buildHelpActivity(appUrl));
    return c.json({ ok: true });
  }

  if (cmd.type === "link") {
    if (conversationType !== "channel") {
      await reply(
        buildTextActivity(
          "チャネル連携は、通知を受け取りたい Teams チャネル内で `@打鍵部 link 連携コード` と送信してください。",
        ),
      );
      return c.json({ ok: true });
    }

    if (!cmd.code) {
      await reply(
        buildTextActivity(
          "連携コードを指定してください（例: `@打鍵部 link DKB-123456`）。コードは打鍵部の管理画面「通知設定 → Teams に追加」から発行できます。",
        ),
      );
      return c.json({ ok: true });
    }

    const now = Date.now();
    const linkRow = await db.query.teamsLinkCodes.findFirst({
      where: and(
        eq(schema.teamsLinkCodes.code, cmd.code),
        isNull(schema.teamsLinkCodes.consumedAt),
        gte(schema.teamsLinkCodes.expiresAt, now),
      ),
    });

    if (!linkRow) {
      await reply(
        buildTextActivity(
          "連携コードが見つからないか、有効期限（10分）が切れています。打鍵部の管理画面で新しい連携コードを発行してからお試しください。",
        ),
      );
      return c.json({ ok: true });
    }

    const room = await db.query.rooms.findFirst({
      where: eq(schema.rooms.id, linkRow.roomId),
    });
    if (!room) {
      await reply(buildTextActivity("連携先のルームが見つかりませんでした。"));
      return c.json({ ok: true });
    }
    if (room.ownerId !== linkRow.userId || room.notificationVersion !== linkRow.notificationVersion) {
      await reply(buildTextActivity("通知設定が変わりました。管理画面で確認し、新しいコードを発行してください。"));
      return c.json({ ok: true });
    }

    const channelConversationId = extractChannelConversationId(activity);
    if (!channelConversationId) {
      await reply(buildTextActivity("チャネル情報の取得に失敗しました。もう一度お試しください。"));
      return c.json({ ok: true });
    }

    const tenantId =
      activity.channelData?.tenant?.id?.trim() || activity.conversation.tenantId?.trim() || "";
    const teamId = activity.channelData?.team?.id?.trim() || null;
    const channelId = activity.channelData?.channel?.id?.trim() || channelConversationId;

    const fetchedMeta = await fetchTeamsChannelMeta({
      creds,
      serviceUrl,
      teamId,
      channelId,
    });
    const workspaceName = fetchedMeta.workspaceName || activity.channelData?.team?.name?.trim() || null;
    const channelLabel = fetchedMeta.channelLabel || activity.channelData?.channel?.name?.trim() || null;

    const target: TeamsBotTarget = {
      serviceUrl,
      conversationId: channelConversationId,
      tenantId,
      teamId,
      channelId,
    };

    const encryptedTarget = await encryptSecret(
      JSON.stringify(target),
      getWebhookEncryptionKey(c.env),
    );

    // The metadata lookup can outlive the code or race another channel.
    // Link and consume together, only while the original code is still valid.
    const linkedAt = Date.now();
    const [linked] = await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO room_webhooks (id, room_id, provider, encrypted_url, url_hint,
          workspace_name, channel_label, external_target_id, enabled, created_at, updated_at)
        SELECT ?1, code.room_id, 'teams_bot', ?2, 'Microsoft Teams（アプリ）', ?3, ?4, ?5, 1, ?6, ?6
        FROM teams_link_codes code JOIN rooms r ON r.id = code.room_id AND r.owner_id = code.user_id
          AND r.notification_version = code.notification_version
        WHERE code.code = ?7 AND code.room_id = ?8 AND code.created_at = ?9 AND code.notification_version = ?10
          AND code.consumed_at IS NULL AND code.expires_at >= ?6
        ON CONFLICT(room_id) DO UPDATE SET
          provider = excluded.provider, encrypted_url = excluded.encrypted_url, url_hint = excluded.url_hint,
          workspace_name = excluded.workspace_name, channel_label = excluded.channel_label,
          external_target_id = excluded.external_target_id, enabled = 1, updated_at = excluded.updated_at
        RETURNING room_id`)
        .bind(crypto.randomUUID(), encryptedTarget, workspaceName, channelLabel, channelConversationId,
          linkedAt, linkRow.code, room.id, linkRow.createdAt, linkRow.notificationVersion),
      c.env.DB.prepare(`UPDATE teams_link_codes SET consumed_at = ?1
        WHERE code = ?2 AND room_id = ?3 AND created_at = ?4 AND consumed_at IS NULL AND expires_at >= ?1
          AND changes() = 1`)
        .bind(linkedAt, linkRow.code, room.id, linkRow.createdAt),
    ]);
    if (!linked.results.length) {
      await reply(buildTextActivity("連携コードは使用済みか、有効期限切れ、または通知設定が変更されています。管理画面で新しいコードを発行してください。"));
      return c.json({ ok: true });
    }

    await reply(
      buildLinkSuccessActivity({
        roomName: room.name,
        roomUrl: `${appUrl}/r/${room.slug}`,
        rankingUrl: `${appUrl}/r/${room.slug}/ranking`,
      }),
    );
    return c.json({ ok: true });
  }

  if (cmd.type === "status") {
    if (conversationType !== "channel") {
      await reply(
        buildTextActivity(
          "連携状態の確認は、通知先の Teams チャネル内で `@打鍵部 status` と送信してください。",
        ),
      );
      return c.json({ ok: true });
    }

    const channelConversationId = extractChannelConversationId(activity);
    if (!channelConversationId) {
      await reply(buildTextActivity("チャネル情報を取得できませんでした。"));
      return c.json({ ok: true });
    }

    const linkedHooks = await db
      .select()
      .from(schema.roomWebhooks)
      .where(
        and(
          eq(schema.roomWebhooks.provider, "teams_bot"),
          eq(schema.roomWebhooks.externalTargetId, channelConversationId),
        ),
      );

    if (linkedHooks.length === 0) {
      await reply(
        buildTextActivity(
          "このチャネルは現在、打鍵部のルームと連携されていません。管理画面で連携コードを発行し、`@打鍵部 link 連携コード` を送信してください。",
        ),
      );
      return c.json({ ok: true });
    }

    const lines: string[] = [];
    for (const hook of linkedHooks) {
      const room = await db.query.rooms.findFirst({
        where: eq(schema.rooms.id, hook.roomId),
      });
      if (room) {
        const stateLabel = hook.enabled ? "通知オン" : "一時停止中";
        lines.push(`・${room.name}（${stateLabel}） — ${appUrl}/r/${room.slug}`);
      }
    }

    await reply(
      buildTextActivity(
        lines.length > 0
          ? `このチャネルに連携中の打鍵部ルーム：\n${lines.join("\n")}`
          : "連携中のルーム情報を取得できませんでした。",
      ),
    );
    return c.json({ ok: true });
  }

  if (cmd.type === "unlink") {
    if (conversationType !== "channel") {
      await reply(
        buildTextActivity(
          "連携解除は、通知先の Teams チャネル内で `@打鍵部 unlink` と送信してください。",
        ),
      );
      return c.json({ ok: true });
    }

    const channelConversationId = extractChannelConversationId(activity);
    if (!channelConversationId) {
      await reply(buildTextActivity("チャネル情報を取得できませんでした。"));
      return c.json({ ok: true });
    }

    const linkedHooks = await db
      .select({ id: schema.roomWebhooks.id })
      .from(schema.roomWebhooks)
      .where(
        and(
          eq(schema.roomWebhooks.provider, "teams_bot"),
          eq(schema.roomWebhooks.externalTargetId, channelConversationId),
        ),
      );

    if (linkedHooks.length === 0) {
      await reply(buildTextActivity("このチャネルには現在、連携中のルームはありません。"));
      return c.json({ ok: true });
    }

    await db
      .delete(schema.roomWebhooks)
      .where(
        and(
          eq(schema.roomWebhooks.provider, "teams_bot"),
          eq(schema.roomWebhooks.externalTargetId, channelConversationId),
        ),
      );

    await reply(buildTextActivity("このチャネルの打鍵部通知連携を解除しました。"));
    return c.json({ ok: true });
  }

  // Graceful fallback for unrecognized input (AppSource requirement)
  await reply(
    buildTextActivity(
      "コマンドを認識できませんでした。使い方を見るには `help`（チャネルでは `@打鍵部 help`）と送信してください。",
    ),
  );
  return c.json({ ok: true });
});

export { integrationRoutes };
