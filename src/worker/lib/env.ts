export interface AppBindings extends Env {
  EMAIL?: SendEmail;
  SESSION_SECRET?: string;
  WEBHOOK_ENCRYPTION_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  SLACK_CLIENT_ID?: string;
  SLACK_CLIENT_SECRET?: string;
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
}

const DEV_FALLBACK_SESSION_SECRET = "dakenbu-local-dev-session-secret-not-for-prod";
const DEV_FALLBACK_WEBHOOK_KEY = "dakenbu-local-dev-webhook-key-not-for-prod";

function isLocalDev(env: AppBindings): boolean {
  return !env.APP_URL || env.APP_URL.startsWith("http://localhost") || env.APP_URL.startsWith("http://127.0.0.1");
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
  return "http://localhost:5173";
}
