export interface AppBindings extends Env {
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

export function getSessionSecret(env: AppBindings): string {
  return env.SESSION_SECRET || DEV_FALLBACK_SESSION_SECRET;
}

export function getWebhookEncryptionKey(env: AppBindings): string {
  return env.WEBHOOK_ENCRYPTION_KEY || DEV_FALLBACK_WEBHOOK_KEY;
}

export function getAppUrl(env: AppBindings, requestUrl?: string): string {
  if (env.APP_URL) return env.APP_URL.replace(/\/+$/, "");
  if (requestUrl) {
    const u = new URL(requestUrl);
    return u.origin;
  }
  return "http://localhost:5173";
}
