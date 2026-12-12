import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { WebhookProvider } from "../../shared/types";
import * as schema from "../db/schema";
import { getAuthenticatedUser } from "../lib/auth";
import {
  encryptSecret,
  generateRandomSlug,
  signSessionToken,
  verifySessionToken,
} from "../lib/crypto";
import {
  type AppBindings,
  getAppUrl,
  getSessionSecret,
  getWebhookEncryptionKey,
} from "../lib/env";
import { validateWebhookUrl } from "../lib/webhook";

const integrationRoutes = new Hono<{ Bindings: AppBindings }>();

const NONCE_COOKIE_NAME = "dakenbu_integration_nonce";
const STATE_TTL_MS = 1000 * 60 * 10; // 10 minutes

interface IntegrationState extends Record<string, unknown> {
  nonce: string;
  roomId: string;
  userId: string;
  provider: WebhookProvider;
  exp: number;
}

async function saveOAuthWebhook(params: {
  env: AppBindings;
  roomId: string;
  provider: WebhookProvider;
  webhookUrl: string;
  channelLabel: string | null;
  workspaceName: string | null;
}): Promise<{ ok: boolean; error?: string }> {
  const { env, roomId, provider, webhookUrl, channelLabel, workspaceName } = params;
  const check = validateWebhookUrl(webhookUrl);
  if (!check.valid || check.provider !== provider || !check.urlHint) {
    return { ok: false, error: "invalid_webhook_url" };
  }

  const encryptedUrl = await encryptSecret(webhookUrl.trim(), getWebhookEncryptionKey(env));
  const db = drizzle(env.DB, { schema });
  const now = Date.now();

  const existing = await db.query.roomWebhooks.findFirst({
    where: eq(schema.roomWebhooks.roomId, roomId),
  });

  if (existing) {
    await db
      .update(schema.roomWebhooks)
      .set({
        provider,
        encryptedUrl,
        urlHint: check.urlHint,
        channelLabel,
        workspaceName,
        enabled: 1,
        updatedAt: now,
      })
      .where(eq(schema.roomWebhooks.roomId, roomId));
  } else {
    await db.insert(schema.roomWebhooks).values({
      id: crypto.randomUUID(),
      roomId,
      provider,
      encryptedUrl,
      urlHint: check.urlHint,
      channelLabel,
      workspaceName,
      enabled: 1,
      createdAt: now,
      updatedAt: now,
    });
  }

  return { ok: true };
}

// ---------- SLACK APP OAUTH (incoming-webhook) ----------

integrationRoutes.get("/slack/connect", async (c) => {
  const clientId = c.env.SLACK_CLIENT_ID;
  const clientSecret = c.env.SLACK_CLIENT_SECRET;
  const roomId = c.req.query("roomId");

  if (!roomId) return c.redirect("/dashboard");
  if (!clientId || !clientSecret) {
    return c.redirect(`/dashboard/rooms/${roomId}?tab=webhook&integration_error=slack_unconfigured`);
  }

  const user = await getAuthenticatedUser(c);
  if (!user) return c.redirect("/login");

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.redirect("/dashboard");

  const nonce = generateRandomSlug(24);
  const state = await signSessionToken(
    {
      nonce,
      roomId: room.id,
      userId: user.id,
      provider: "slack",
      exp: Date.now() + STATE_TTL_MS,
    },
    getSessionSecret(c.env),
  );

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

  const fallbackRoomPath = state?.roomId
    ? `/dashboard/rooms/${state.roomId}?tab=webhook`
    : "/dashboard";

  if (oauthError) {
    return c.redirect(`${fallbackRoomPath}&integration_error=cancelled`);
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
    return c.redirect(`${fallbackRoomPath}&integration_error=invalid_state`);
  }

  const user = await getAuthenticatedUser(c);
  if (!user || user.id !== state.userId) {
    return c.redirect("/login");
  }

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, state.roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.redirect("/dashboard");

  const redirectUri = `${getAppUrl(c.env, c.req.url)}/api/integrations/slack/callback`;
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
    return c.redirect(`${fallbackRoomPath}&integration_error=token_exchange_failed`);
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
    return c.redirect(`${fallbackRoomPath}&integration_error=slack_no_webhook`);
  }

  const saved = await saveOAuthWebhook({
    env: c.env,
    roomId: room.id,
    provider: "slack",
    webhookUrl: tokenJson.incoming_webhook.url,
    channelLabel: tokenJson.incoming_webhook.channel ?? null,
    workspaceName: tokenJson.team?.name ?? null,
  });

  if (!saved.ok) {
    return c.redirect(`${fallbackRoomPath}&integration_error=${saved.error ?? "save_failed"}`);
  }

  return c.redirect(`/dashboard/rooms/${room.id}?tab=webhook&connected=slack`);
});

// ---------- DISCORD APP OAUTH (webhook.incoming) ----------

integrationRoutes.get("/discord/connect", async (c) => {
  const clientId = c.env.DISCORD_CLIENT_ID;
  const clientSecret = c.env.DISCORD_CLIENT_SECRET;
  const roomId = c.req.query("roomId");

  if (!roomId) return c.redirect("/dashboard");
  if (!clientId || !clientSecret) {
    return c.redirect(
      `/dashboard/rooms/${roomId}?tab=webhook&integration_error=discord_unconfigured`,
    );
  }

  const user = await getAuthenticatedUser(c);
  if (!user) return c.redirect("/login");

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.redirect("/dashboard");

  const nonce = generateRandomSlug(24);
  const state = await signSessionToken(
    {
      nonce,
      roomId: room.id,
      userId: user.id,
      provider: "discord",
      exp: Date.now() + STATE_TTL_MS,
    },
    getSessionSecret(c.env),
  );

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

  const fallbackRoomPath = state?.roomId
    ? `/dashboard/rooms/${state.roomId}?tab=webhook`
    : "/dashboard";

  if (oauthError) {
    return c.redirect(`${fallbackRoomPath}&integration_error=cancelled`);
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
    return c.redirect(`${fallbackRoomPath}&integration_error=invalid_state`);
  }

  const user = await getAuthenticatedUser(c);
  if (!user || user.id !== state.userId) {
    return c.redirect("/login");
  }

  const db = drizzle(c.env.DB, { schema });
  const room = await db.query.rooms.findFirst({
    where: and(eq(schema.rooms.id, state.roomId), eq(schema.rooms.ownerId, user.id)),
  });
  if (!room) return c.redirect("/dashboard");

  const redirectUri = `${getAppUrl(c.env, c.req.url)}/api/integrations/discord/callback`;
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
    return c.redirect(`${fallbackRoomPath}&integration_error=token_exchange_failed`);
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
    return c.redirect(`${fallbackRoomPath}&integration_error=discord_no_webhook`);
  }

  const saved = await saveOAuthWebhook({
    env: c.env,
    roomId: room.id,
    provider: "discord",
    webhookUrl,
    channelLabel: wh?.name || "Discord チャンネル",
    workspaceName: null,
  });

  if (!saved.ok) {
    return c.redirect(`${fallbackRoomPath}&integration_error=${saved.error ?? "save_failed"}`);
  }

  return c.redirect(`/dashboard/rooms/${room.id}?tab=webhook&connected=discord`);
});

export { integrationRoutes };
