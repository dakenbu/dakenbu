import { loadEnv } from "vite";

// Use the same public origin for Vite, Cloudflare and the standalone packages.
export function loadSiteConfig(mode = "production") {
  const env = loadEnv(mode, process.cwd(), ["APP_URL", "EMAIL_FROM", "ORGANIZER_REVIEW_URL", "LIVE_PHRASE_REVEAL"]);
  const appUrl = parseAppUrl(env.APP_URL);
  const emailFrom = env.EMAIL_FROM?.trim() ?? "";
  const organizerReviewUrl = env.ORGANIZER_REVIEW_URL?.replace(/^ +| +$/g, "") ?? "";
  if (emailFrom && !/^[^\s@<>]+@[^\s@<>]+$/.test(emailFrom)) {
    throw new Error("EMAIL_FROM must be a single email address");
  }
  // The server can accept the new method before we publish the new creation UI.
  const phase = env.LIVE_PHRASE_REVEAL;
  return {
    appUrl, emailFrom, organizerReviewUrl,
    acceptPhraseReveal: phase === "1" || phase === "server", offerPhraseReveal: phase === "1",
  };
}

export function parseAppUrl(value?: string): URL | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  if (
    !url || url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
    !url.hostname.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part)) ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && isLocal(url)))
  ) {
    throw new Error("APP_URL must be an HTTPS origin, or HTTP on localhost or 127.0.0.1");
  }
  return url;
}

function isLocal(url: URL) {
  return url.hostname === "localhost" || url.hostname === "127.0.0.1";
}

export function customDomains(url?: URL) {
  if (!url || isLocal(url) || url.hostname.endsWith(".workers.dev")) return [];
  return [url.hostname];
}
