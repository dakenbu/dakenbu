import type { TeamsBotCredentials } from "./env";
import { buildTeamsPayload } from "./teams";
import type { WebhookEventPayload } from "./webhook";

const BOT_FRAMEWORK_OPENID_CONFIG_URL =
  "https://login.botframework.com/v1/.well-known/openidconfiguration";
const BOT_FRAMEWORK_ISSUER = "https://api.botframework.com";
const JWKS_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 300;
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

export interface TeamsBotTarget {
  serviceUrl: string;
  conversationId: string;
  tenantId: string;
  teamId?: string | null;
  channelId?: string | null;
}

export interface TeamsBotActivity {
  type?: string;
  id?: string;
  action?: string;
  text?: string;
  serviceUrl?: string;
  channelId?: string;
  from?: { id?: string; name?: string; aadObjectId?: string };
  recipient?: { id?: string; name?: string };
  conversation?: {
    id?: string;
    name?: string;
    conversationType?: string;
    tenantId?: string;
    isGroup?: boolean;
  };
  membersAdded?: Array<{ id?: string; name?: string }>;
  channelData?: {
    tenant?: { id?: string };
    team?: { id?: string; name?: string };
    channel?: { id?: string; name?: string };
    eventType?: string;
  };
}

export type TeamsBotCommand =
  | { type: "help" }
  | { type: "link"; code: string }
  | { type: "status" }
  | { type: "unlink" }
  | { type: "unknown"; text: string };

interface JwkEntry {
  kid?: string;
  kty?: string;
  n?: string;
  e?: string;
}

let cachedJwks: { keys: JwkEntry[]; fetchedAt: number } | null = null;
const tokenCache = new Map<string, { accessToken: string; expiresAt: number }>();

function base64UrlToBytes(input: string): Uint8Array {
  const pad = input.length % 4 === 0 ? "" : "=".repeat(4 - (input.length % 4));
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const bytes = base64UrlToBytes(segment);
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

export function normalizeServiceUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, "");
}

/**
 * Strict allowlist for Bot Framework / Microsoft Teams Connector service URLs.
 */
export function isAllowedTeamsServiceUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.port ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return (
    host === "smba.trafficmanager.net" ||
    /^[a-z0-9-]+\.botframework\.com$/.test(host)
  );
}

/**
 * Extracts the top-level channel conversation ID (without `;messageid=...` thread suffix).
 */
export function extractChannelConversationId(activity: TeamsBotActivity): string | null {
  const fromChannelData = activity.channelData?.channel?.id?.trim();
  if (fromChannelData) return fromChannelData;
  const raw = activity.conversation?.id?.trim();
  if (!raw) return null;
  return raw.split(";")[0] || null;
}

export function parseTeamsBotCommand(rawText?: string): TeamsBotCommand {
  const stripped = (rawText ?? "")
    .replace(/<at>.*?<\/at>/gis, " ")
    .replace(/\u3000/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!stripped) {
    return { type: "unknown", text: "" };
  }

  const parts = stripped.split(" ");
  const cmd = parts[0].toLowerCase();

  if (cmd === "help" || cmd === "ヘルプ" || cmd === "?" || cmd === "？") {
    return { type: "help" };
  }

  if (cmd === "status" || cmd === "状態") {
    return { type: "status" };
  }

  if (cmd === "unlink" || cmd === "解除") {
    return { type: "unlink" };
  }

  if (cmd === "link" || cmd === "連携") {
    const code = (parts[1] ?? "").trim().toUpperCase();
    return { type: "link", code };
  }

  // Also allow pasting just the code (e.g. `@打鍵部 DKB-123456`)
  if (/^DKB-[0-9]{6}$/i.test(cmd)) {
    return { type: "link", code: cmd.toUpperCase() };
  }

  return { type: "unknown", text: stripped };
}

export function generateTeamsLinkCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let digits = "";
  for (let i = 0; i < 6; i++) {
    digits += String(bytes[i] % 10);
  }
  return `DKB-${digits}`;
}

export function clearTeamsBotCaches(): void {
  cachedJwks = null;
  tokenCache.clear();
}

async function fetchJwksKeys(
  fetchImpl: typeof fetch,
  openIdConfigUrl: string,
  forceRefresh: boolean,
  nowMs: number,
): Promise<JwkEntry[]> {
  if (!forceRefresh && cachedJwks && nowMs - cachedJwks.fetchedAt < JWKS_CACHE_TTL_MS) {
    return cachedJwks.keys;
  }

  const configRes = await fetchImpl(openIdConfigUrl);
  if (!configRes.ok) {
    throw new Error(`OpenID config fetch failed (${configRes.status})`);
  }
  const config = (await configRes.json()) as { jwks_uri?: string };
  if (!config.jwks_uri) {
    throw new Error("OpenID config missing jwks_uri");
  }

  const jwksRes = await fetchImpl(config.jwks_uri);
  if (!jwksRes.ok) {
    throw new Error(`JWKS fetch failed (${jwksRes.status})`);
  }
  const jwks = (await jwksRes.json()) as { keys?: JwkEntry[] };
  const keys = Array.isArray(jwks.keys) ? jwks.keys : [];
  cachedJwks = { keys, fetchedAt: nowMs };
  return keys;
}

export async function verifyBotFrameworkJwt(params: {
  authHeader: string | undefined;
  expectedAppId: string;
  expectedServiceUrl?: string;
  nowMs?: number;
  fetchImpl?: typeof fetch;
  openIdConfigUrl?: string;
}): Promise<{ valid: boolean; reason?: string }> {
  const {
    authHeader,
    expectedAppId,
    expectedServiceUrl,
    nowMs = Date.now(),
    fetchImpl = fetch,
    openIdConfigUrl = BOT_FRAMEWORK_OPENID_CONFIG_URL,
  } = params;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { valid: false, reason: "missing_bearer_token" };
  }

  const token = authHeader.slice("Bearer ".length).trim();
  const segments = token.split(".");
  if (segments.length !== 3) {
    return { valid: false, reason: "malformed_jwt" };
  }

  const [headerSeg, payloadSeg, sigSeg] = segments;
  let header: { alg?: string; kid?: string };
  let payload: {
    iss?: string;
    aud?: string | string[];
    exp?: number;
    nbf?: number;
    serviceurl?: string;
  };

  try {
    header = decodeBase64UrlJson(headerSeg);
    payload = decodeBase64UrlJson(payloadSeg);
  } catch {
    return { valid: false, reason: "invalid_jwt_json" };
  }

  if (header.alg !== "RS256" || !header.kid) {
    return { valid: false, reason: "unsupported_alg_or_missing_kid" };
  }

  if (payload.iss !== BOT_FRAMEWORK_ISSUER) {
    return { valid: false, reason: "invalid_issuer" };
  }

  const audMatch = Array.isArray(payload.aud)
    ? payload.aud.includes(expectedAppId)
    : payload.aud === expectedAppId;
  if (!audMatch) {
    return { valid: false, reason: "invalid_audience" };
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (typeof payload.exp !== "number" || nowSec > payload.exp + CLOCK_SKEW_SECONDS) {
    return { valid: false, reason: "token_expired" };
  }
  if (typeof payload.nbf === "number" && nowSec < payload.nbf - CLOCK_SKEW_SECONDS) {
    return { valid: false, reason: "token_not_yet_valid" };
  }

  if (expectedServiceUrl) {
    if (typeof payload.serviceurl !== "string" || !payload.serviceurl.trim()) {
      return { valid: false, reason: "missing_service_url" };
    }
    if (
      normalizeServiceUrl(payload.serviceurl).toLowerCase() !==
      normalizeServiceUrl(expectedServiceUrl).toLowerCase()
    ) {
      return { valid: false, reason: "service_url_mismatch" };
    }
  }

  let keys: JwkEntry[];
  try {
    keys = await fetchJwksKeys(fetchImpl, openIdConfigUrl, false, nowMs);
  } catch {
    return { valid: false, reason: "jwks_fetch_failed" };
  }

  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    try {
      keys = await fetchJwksKeys(fetchImpl, openIdConfigUrl, true, nowMs);
      jwk = keys.find((k) => k.kid === header.kid);
    } catch {
      return { valid: false, reason: "jwks_refresh_failed" };
    }
  }

  if (!jwk || jwk.kty !== "RSA" || !jwk.n || !jwk.e) {
    return { valid: false, reason: "signing_key_not_found" };
  }

  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const signingInput = new TextEncoder().encode(`${headerSeg}.${payloadSeg}`);
    const signature = base64UrlToBytes(sigSeg);
    const verified = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      signature,
      signingInput,
    );
    return verified ? { valid: true } : { valid: false, reason: "invalid_signature" };
  } catch {
    return { valid: false, reason: "signature_verify_error" };
  }
}

export async function getTeamsBotAccessToken(
  creds: TeamsBotCredentials,
  fetchImpl: typeof fetch = fetch,
  nowMs = Date.now(),
): Promise<string> {
  const cacheKey = `${creds.tenantId}:${creds.appId}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && nowMs < cached.expiresAt - TOKEN_REFRESH_MARGIN_MS) {
    return cached.accessToken;
  }

  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(creds.tenantId)}/oauth2/v2.0/token`;
  const form = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: creds.appId,
    client_secret: creds.appPassword,
    scope: "https://api.botframework.com/.default",
  });

  const res = await fetchImpl(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });

  if (!res.ok) {
    throw new Error(`Teams Bot トークン取得に失敗しました (HTTP ${res.status})`);
  }

  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error("Teams Bot トークン応答が不正です");
  }

  const expiresInSec = typeof data.expires_in === "number" ? data.expires_in : 3600;
  tokenCache.set(cacheKey, {
    accessToken: data.access_token,
    expiresAt: nowMs + expiresInSec * 1000,
  });

  return data.access_token;
}

export class TeamsBotAuthError extends Error {}

export async function sendTeamsBotActivity(params: {
  creds: TeamsBotCredentials;
  serviceUrl: string;
  conversationId: string;
  replyToId?: string;
  activity: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status: number }> {
  const { creds, serviceUrl, conversationId, replyToId, activity, fetchImpl = fetch } = params;
  if (!isAllowedTeamsServiceUrl(serviceUrl)) {
    throw new Error("許可されていない Teams Service URL です");
  }

  const token = await getTeamsBotAccessToken(creds, fetchImpl).catch(() => {
    throw new TeamsBotAuthError("Teams アプリの認証に失敗しました。認証設定を確認してください。");
  });
  const base = normalizeServiceUrl(serviceUrl);
  const endpoint = replyToId
    ? `${base}/v3/conversations/${encodeURIComponent(conversationId)}/activities/${encodeURIComponent(replyToId)}`
    : `${base}/v3/conversations/${encodeURIComponent(conversationId)}/activities`;

  const res = await fetchImpl(endpoint, {
    method: "POST",
    redirect: "manual",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(activity),
  });

  return { ok: res.ok, status: res.status };
}

export async function sendTeamsBotProactive(params: {
  creds: TeamsBotCredentials;
  target: TeamsBotTarget;
  event: WebhookEventPayload;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status: number }> {
  const { creds, target, event, fetchImpl = fetch } = params;
  const payload = buildTeamsPayload(event);
  return sendTeamsBotActivity({
    creds,
    serviceUrl: target.serviceUrl,
    conversationId: target.conversationId,
    activity: {
      type: "message",
      attachments: payload.attachments.map((att) => ({
        contentType: att.contentType,
        content: att.content,
      })),
    },
    fetchImpl,
  });
}

export async function fetchTeamsChannelMeta(params: {
  creds: TeamsBotCredentials;
  serviceUrl: string;
  teamId?: string | null;
  channelId?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<{ workspaceName: string | null; channelLabel: string | null }> {
  const { creds, serviceUrl, teamId, channelId, fetchImpl = fetch } = params;
  if (!teamId || !isAllowedTeamsServiceUrl(serviceUrl)) {
    return { workspaceName: null, channelLabel: null };
  }

  try {
    const token = await getTeamsBotAccessToken(creds, fetchImpl);
    const base = normalizeServiceUrl(serviceUrl);
    const headers = { Authorization: `Bearer ${token}` };

    const [teamRes, channelsRes] = await Promise.all([
      fetchImpl(`${base}/v3/teams/${encodeURIComponent(teamId)}`, { headers }),
      fetchImpl(`${base}/v3/teams/${encodeURIComponent(teamId)}/conversations`, { headers }),
    ]);

    let workspaceName: string | null = null;
    if (teamRes.ok) {
      const teamData = (await teamRes.json()) as { name?: string };
      workspaceName = teamData.name?.trim() || null;
    }

    let channelLabel: string | null = null;
    if (channelsRes.ok && channelId) {
      const chData = (await channelsRes.json()) as {
        conversations?: Array<{ id?: string; name?: string }>;
      };
      const matched = chData.conversations?.find((ch) => ch.id === channelId);
      channelLabel = matched?.name?.trim() || (matched ? "一般" : null);
    }

    return { workspaceName, channelLabel };
  } catch {
    return { workspaceName: null, channelLabel: null };
  }
}

export function buildCardActivity(params: {
  title: string;
  lines: string[];
  actions?: Array<{ title: string; url: string }>;
}) {
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          type: "AdaptiveCard",
          version: "1.2",
          body: [
            {
              type: "TextBlock",
              text: params.title,
              weight: "Bolder",
              wrap: true,
              spacing: "Small",
            },
            ...params.lines.map((text) => ({
              type: "TextBlock",
              text,
              wrap: true,
              spacing: "Small",
            })),
          ],
          ...(params.actions && params.actions.length > 0
            ? {
                actions: params.actions.map((a) => ({
                  type: "Action.OpenUrl",
                  title: a.title,
                  url: a.url,
                })),
              }
            : {}),
        },
      },
    ],
  };
}

export function buildPersonalWelcomeActivity(appUrl: string) {
  return buildCardActivity({
    title: "打鍵部へようこそ",
    lines: [
      "「打鍵部」は、研究室や開発チームでタイピングの週間番付をつけ、王座交代・自己ベスト更新・週次まとめを Microsoft Teams チャネルへ自動通知するアプリです。",
      "【チャネル連携の手順】\n1. 打鍵部の管理画面で「Teams に追加」を押し、連携コード（例: DKB-123456）を発行します。\n2. 通知したいチームに「打鍵部」を追加し、対象チャネルで `@打鍵部 link 連携コード` と送信します。",
      "困ったときは `help` と送信してください。",
    ],
    actions: [
      { title: "打鍵部の管理画面を開く", url: `${appUrl}/dashboard` },
      { title: "Teams 連携ガイドを見る", url: `${appUrl}/guide/teams` },
    ],
  });
}

export function buildTeamWelcomeActivity(appUrl: string) {
  return buildCardActivity({
    title: "打鍵部を追加いただきありがとうございます",
    lines: [
      "このチームのチャネルに、打鍵部の週間番付や記録更新を自動通知できます。",
      "通知を受け取りたいチャネルで `@打鍵部 link DKB-123456`（管理画面で発行した連携コード）を送信してください。",
      "コマンド一覧は `@打鍵部 help` で確認できます。",
    ],
    actions: [
      { title: "管理画面で連携コードを発行", url: `${appUrl}/dashboard` },
      { title: "Teams 連携ガイドを見る", url: `${appUrl}/guide/teams` },
    ],
  });
}

export function buildHelpActivity(appUrl: string) {
  return buildCardActivity({
    title: "打鍵部｜コマンド一覧",
    lines: [
      "`@打鍵部 link <連携コード>` — このチャネルを打鍵部のルームと連携します（チャネル内で実行）",
      "`@打鍵部 status` — このチャネルに連携中のルームを確認します",
      "`@打鍵部 unlink` — このチャネルの通知連携を解除します",
      "`@打鍵部 help` — このヘルプを表示します",
    ],
    actions: [
      { title: "打鍵部の管理画面を開く", url: `${appUrl}/dashboard` },
      { title: "Teams 連携ガイドを見る", url: `${appUrl}/guide/teams` },
    ],
  });
}

export function buildLinkSuccessActivity(params: {
  roomName: string;
  roomUrl: string;
  rankingUrl: string;
}) {
  return buildCardActivity({
    title: "打鍵部｜連携が完了しました",
    lines: [
      `ルーム「${params.roomName}」の通知をこのチャネルに届けます。`,
      "打鍵部の管理画面から通知イベントの設定や「テスト送信」を行えます。",
    ],
    actions: [
      { title: "プレイする", url: params.roomUrl },
      { title: "今週の番付を見る", url: params.rankingUrl },
    ],
  });
}

export function buildTextActivity(text: string) {
  return { type: "message", text };
}
