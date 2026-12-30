import type { ObserveLive } from "../live/metrics";
import type { ChallengeId } from "../../shared/challenges";

// A public registration can opt into a named notice. The internal reference
// identifies the winning score, never a player's session or browser token.
export interface OpenRankingUpdate {
  topic: ChallengeId;
  updatedAt: number;
  weekly: boolean;
  allTime: boolean;
  scoreId: string;
  nickname: string;
}

export interface AppBindings extends Omit<Env, "ASSETS" | "EMAIL" | "EMAIL_FROM" | "ORGANIZER_REVIEW_URL"> {
  observeLive?: ObserveLive;
  liveMeasuresPaused?: boolean;
  LIVE_PHRASE_REVEAL?: string;
  OPEN_V2_PAUSED?: string;
  onOpenRankingUpdate?: (update: OpenRankingUpdate) => Promise<void>;
  EMAIL_FROM?: string;
  PASSWORD_RESET_ENABLED?: string;
  ORGANIZER_REVIEW_URL?: string;
  ASSETS?: Fetcher;
  EMAIL?: SendEmail;
  SESSION_SECRET?: string;
  WEBHOOK_ENCRYPTION_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  SLACK_CLIENT_ID?: string;
  SLACK_CLIENT_SECRET?: string;
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  TEAMS_BOT_APP_ID?: string;
  TEAMS_BOT_APP_PASSWORD?: string;
  TEAMS_BOT_TENANT_ID?: string;
  TEAMS_APP_CATALOG_ID?: string;
}

export interface TeamsBotCredentials {
  appId: string;
  appPassword: string;
  tenantId: string;
  catalogAppId: string;
}

export function getTeamsBotCredentials(env: AppBindings): TeamsBotCredentials | null {
  const appId = env.TEAMS_BOT_APP_ID?.trim();
  const appPassword = env.TEAMS_BOT_APP_PASSWORD?.trim();
  const tenantId = env.TEAMS_BOT_TENANT_ID?.trim();
  if (!appId || !appPassword || !tenantId) {
    return null;
  }
  return {
    appId,
    appPassword,
    tenantId,
    catalogAppId: env.TEAMS_APP_CATALOG_ID?.trim() || appId,
  };
}

const DEV_FALLBACK_SESSION_SECRET = "dakenbu-local-dev-session-secret-not-for-prod";
const DEV_FALLBACK_WEBHOOK_KEY = "dakenbu-local-dev-webhook-key-not-for-prod";

function isLocalDev(env: AppBindings): boolean {
  return /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/?$/.test(env.APP_URL);
}

export function getSessionSecret(env: AppBindings): string {
  if (env.SESSION_SECRET && env.SESSION_SECRET.length >= 16) {
    return env.SESSION_SECRET;
  }
  if (isLocalDev(env)) {
    return DEV_FALLBACK_SESSION_SECRET;
  }
  throw new Error("SESSION_SECRET must be configured in production");
}

export function getWebhookEncryptionKey(env: AppBindings): string {
  if (env.WEBHOOK_ENCRYPTION_KEY && env.WEBHOOK_ENCRYPTION_KEY.length >= 16) {
    return env.WEBHOOK_ENCRYPTION_KEY;
  }
  if (isLocalDev(env)) {
    return DEV_FALLBACK_WEBHOOK_KEY;
  }
  throw new Error("WEBHOOK_ENCRYPTION_KEY must be configured in production");
}

export function getAppUrl(env: AppBindings, requestUrl?: string): string {
  if (env.APP_URL) return env.APP_URL.replace(/\/+$/, "");
  if (requestUrl) {
    const u = new URL(requestUrl);
    return u.origin;
  }
  throw new Error("APP_URL must be configured for scheduled tasks");
}
