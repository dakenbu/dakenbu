import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { matchedRoutes } from "hono/route";
import { getMimeType } from "hono/utils/mime";
import { canonicalPath } from "../shared/seo";
import { robotsTxt, sitemapXml } from "./lib/seo";
import { legacyChallengeRedirect } from "../shared/challenges";
import { homeDescription, homeTitle } from "../shared/search-copy";
import { notFoundHtml, pageHtml } from "./lib/page-html";
import { fixedPages, oguraPath } from "../shared/page-routes";
import { isTrainingPath } from "../shared/training-page";
import { maintainTournaments, TOURNAMENT_CRON } from "./lib/tournament-maintenance";
import { runWeeklyDigestCron } from "./lib/digest";
import { type AppBindings, getAppUrl } from "./lib/env";
import { passwordResetMail } from "./lib/email";
import { LoginEnded } from "./lib/auth";
import { ensurePresetPacksSeeded } from "./db/seed";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "./db/schema";
import { pageOgp, rewriteHomeOgp, rewriteHtmlOgp, rewriteSearch, rewriteSeo } from "./lib/ogp";
import { pruneLiveLogins } from "./live/logins";
import { pruneRateLimits } from "./lib/rate-limit";
import { authRoutes, prunePendingRegistrations } from "./routes/auth";
import { passwordResetRoutes, prunePasswordResets } from "./routes/password-reset";
import { integrationRoutes } from "./routes/integrations";
import { karutaRoutes } from "./routes/karuta";
import { liveRoutes } from "./routes/live";
import { openRoutes, pruneOpenSessions } from "./routes/open";
import { playRoutes, pruneRoomSessions } from "./routes/play";
import { roomRoutes } from "./routes/rooms";
import { pruneRoomCreationRequests } from "./db/room-creation";
import { tournamentLiveRoutes } from "./routes/tournament-live";
import { tournamentRoutes } from "./routes/tournaments";
import { trainingRoutes } from "./routes/training";
import { pruneVisits, trafficRoutes } from "./routes/traffic";

export const app = new Hono<{ Bindings: AppBindings }>();

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const CSRF_EXEMPT_PATHS = new Set(["/api/integrations/teams/messages"]);

function maxApiBodyBytes(path: string): number | null {
  // /api/visits enforces its own stricter 256-byte limit with empty 413 response.
  if (path === "/api/visits" || path === "/api/visits/") return null;
  if (path === "/api/tournaments/live" || path === "/api/tournaments/live/") return 256 * 1024;
  if (path.startsWith("/api/auth/")) return 16 * 1024;
  if (/^\/api\/r\/[^/]+\/(?:join|sessions|training\/passes)$/.test(path)) return 16 * 1024;
  if (/^\/api\/r\/[^/]+\/(?:live\/)?scores$/.test(path)) return 256 * 1024;
  if (/^\/api\/live\/[\w-]{22}\/scores$/.test(path)) return 256 * 1024;
  if (path.startsWith("/api/open/")) return 256 * 1024;
  if (/^\/api\/rooms\/[^/]+\/packs(?:\/[^/]+)?$/.test(path)) return 256 * 1024;
  if (path.startsWith("/api/integrations/")) return 128 * 1024;
  return 32 * 1024;
}

function karutaApi(path: string) {
  return path === "/api/karuta" || path === "/api/karuta/";
}

function tournamentApi(path: string) {
  return path === "/api/tournaments" || path.startsWith("/api/tournaments/") || path.startsWith("/api/auth/tournament-session");
}

function resetApi(path: string) {
  return path.startsWith("/api/auth/password-reset/");
}

function tournamentPage(path: string) {
  return /^\/(dashboard\/tournaments|tournaments\/join)(\/|$)/.test(path);
}

app.use("/api/*", async (c, next) => {
  // Raw Durable Object responses replace Hono's prepared headers. Apply
  // the policy to the final HTTP response, leaving socket upgrades intact.
  await next();
  if (c.res.status === 101) return;
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  const privateApi = tournamentApi(c.req.path) || resetApi(c.req.path) || karutaApi(c.req.path);
  if (privateApi) c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", privateApi ? "no-referrer" : "strict-origin-when-cross-origin");
  c.header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  if (new URL(c.req.url).protocol === "https:") {
    c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
});

app.use("/api/*", async (c, next) => {
  if (tournamentApi(c.req.path) || karutaApi(c.req.path)) {
    const origin = c.req.header("Origin");
    const url = new URL(c.req.url);
    const from = c.req.header("Sec-Fetch-Site");
    if ((origin && origin !== url.origin) || (from && from !== "same-origin" && from !== "none") ||
        (STATE_CHANGING_METHODS.has(c.req.method) && !origin)) {
      return c.json({ error: "同じサイトから操作してください。" }, 403);
    }
    if (url.search) return c.json({ error: "リクエストを確認してください。" }, 400);
  }
  if (STATE_CHANGING_METHODS.has(c.req.method) && !CSRF_EXEMPT_PATHS.has(c.req.path)) {
    const secFetchSite = c.req.header("Sec-Fetch-Site");
    if (secFetchSite && secFetchSite !== "same-origin") {
      return c.json({ error: "不正なクロスサイトリクエストです" }, 403);
    }

    const origin = c.req.header("Origin");
    if (origin) {
      const requestUrl = new URL(c.req.url);
      const requestOrigin = requestUrl.origin;
      const isLocalRequest =
        requestUrl.hostname === "localhost" || requestUrl.hostname === "127.0.0.1";
      const appOrigin = resetApi(c.req.path) ? passwordResetMail(c.env)?.site.origin : getAppUrl(c.env, c.req.url);
      if (origin !== requestOrigin || (!isLocalRequest && appOrigin && origin !== appOrigin)) {
        return c.json({ error: "不正なオリジンからのリクエストです" }, 403);
      }
    }

    const contentType = c.req.header("Content-Type") ?? "";
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
      return c.json({ error: "Content-Type は application/json を指定してください" }, 415);
    }
  }

  if (STATE_CHANGING_METHODS.has(c.req.method)) {
    const maxSize = maxApiBodyBytes(c.req.path);
    if (maxSize !== null) {
      return bodyLimit({
        maxSize,
        onError: (ctx) => ctx.json({ error: "リクエストサイズが大きすぎます" }, 413),
      })(c, next);
    }
  }

  await next();
});

app.onError((err, c) => {
  if (err instanceof LoginEnded) {
    if (c.req.path.startsWith("/api/integrations/")) return c.redirect("/login");
    return c.json({ error: "ログインが終了しました。", code: "signed-out" }, 401);
  }
  if (resetApi(c.req.path)) {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    return c.json({ code: "reset_unknown", error: "処理結果を確認できませんでした。" }, 500);
  }
  const isTournament = tournamentApi(c.req.path) || tournamentPage(c.req.path);
  const browserPage = !c.req.path.startsWith("/api/");
  if (isTournament || matchedRoutes(c).some(route => route.handler === handlePublicPage)) {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Robots-Tag", "noindex");
  }
  console.error(
    JSON.stringify({
      level: "error",
      msg: "unhandled_worker_error",
      path: isTournament ? "/api/tournaments" : c.req.path.startsWith("/api/live/") ? "/api/live" : browserPage ? "/page" : c.req.path,
      method: c.req.method,
      error: karutaApi(c.req.path) ? "karuta_error" : isTournament ? "tournament_error" : c.req.path.startsWith("/api/live/") ? "temporary_room_error"
        : browserPage ? "page_error" : c.req.path.startsWith("/api/auth/") ? "auth_error" : err.message,
    }),
  );
  return c.json({ error: "サーバー内部エラーが発生しました" }, 500);
});

app.get("/api/health", (c) => {
  return c.json({ ok: true, service: "dakenbu", timestamp: Date.now() });
});

app.route("/api/auth", authRoutes);
app.route("/api/auth/password-reset", passwordResetRoutes);
app.route("/api/tournaments/live", tournamentLiveRoutes);
app.route("/api/tournaments", tournamentRoutes);
app.route("/api/integrations", integrationRoutes);
app.route("/api/rooms", roomRoutes);
app.route("/api/visits", trafficRoutes);
app.route("/api/open", openRoutes);
app.route("/api/karuta", karutaRoutes);
app.route("/api", liveRoutes);
app.route("/api", playRoutes);
app.route("/api", trainingRoutes);

app.all("/api/*", (c) => c.json({ error: "APIエンドポイントが見つかりません" }, 404));

// Serve public links with route-specific OGP / X cards.
async function handlePublicPage(c: Context<{ Bindings: AppBindings }>) {
  const path = new URL(c.req.url).pathname;
  const redirectTarget = legacyChallengeRedirect(path);
  if (redirectTarget) {
    return c.redirect(redirectTarget, 301);
  }

  const canonical = canonicalPath(path);
  const meta = pageOgp(path);
  if (path !== "/" && !meta) return pageNotFound(c);

  const asset = await c.env.ASSETS?.fetch(new Request(new URL("/", c.req.url), {
    headers: { Accept: "text/html" },
  }));
  if (asset?.status !== 200) throw new Error("Page unavailable");

  const origin = getAppUrl(c.env, c.req.url);
  let html = await asset.text();
  if (isTrainingPath(path)) {
    html = html.replace(/<template id="training-preload">([\s\S]*?)<\/template>/, "$1");
  }
  html = meta ? rewriteHtmlOgp(html, meta, origin) : rewriteHomeOgp(html, origin);
  if (canonical === "/") html = rewriteSearch(html, homeTitle, homeDescription);
  if (canonical) {
    html = html.replace('<div id="root"></div>', () => `<div id="root">${pageHtml(canonical, meta)}</div>`);
  }
  const headers = new Headers(asset.headers);
  headers.set("Content-Type", "text/html; charset=UTF-8");
  if (!canonical) headers.set("X-Robots-Tag", "noindex");
  if (meta?.path === "/live" || tournamentPage(path) || meta?.path === "/login") {
    headers.set("Cache-Control", "no-store");
    headers.set("Referrer-Policy", "no-referrer");
  }
  headers.delete("ETag");
  headers.delete("Content-Length");
  headers.delete("Content-Encoding");
  const manageReferrer = headers.get("Referrer-Policy") !== "no-referrer";
  return new Response(rewriteSeo(html, origin, canonical, manageReferrer), { headers });
}

app.get("/robots.txt", c => robotsTxt(getAppUrl(c.env, c.req.url)));
app.get("/sitemap.xml", c => sitemapXml(getAppUrl(c.env, c.req.url)));

for (const route of [
  "/",
  ...fixedPages.flatMap(path => [path, path + "/"]),
  "/practice/long-text/*",
  oguraPath + "/*",
  "/dashboard/rooms/*",
  "/dashboard/tournaments/*",
  "/tournaments/join/*",
  "/live/*",
  "/r/*",
  "/quantum",
  "/quantum/",
  "/physics",
  "/physics/",
  "/often",
  "/often/",
  "/open",
  "/open/",
  "/open/*",
]) {
  app.get(route, handlePublicPage);
}

function standardNotFound(c: Context<{ Bindings: AppBindings }>) {
  return c.text("404 Not Found", 404);
}

function pageNotFound(c: Context<{ Bindings: AppBindings }>) {
  const path = c.req.path;
  if (!["GET", "HEAD"].includes(c.req.method) || /^\/(api|assets)(\/|$)/.test(path) || getMimeType(path) || /\.(?:wav|ogg)$/i.test(path)) {
    return standardNotFound(c);
  }
  c.header("X-Robots-Tag", "noindex");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Cache-Control", "no-store");
  return c.html(notFoundHtml, 404);
}

app.get("*", async (c, next) => {
  // Keep explicit c.notFound() calls in later routes standard for this request.
  // Hono calls app.notFound directly when next() exhausts the route chain.
  Object.defineProperty(c, "notFound", { value: () => standardNotFound(c), configurable: true });
  await next();
});
app.notFound(pageNotFound);

export default {
  fetch: app.fetch,
  async scheduled(controller: ScheduledController, env: AppBindings, ctx: ExecutionContext) {
    if (controller.cron === TOURNAMENT_CRON) {
      ctx.waitUntil(maintainTournaments(env.DB, ctx.exports));
      return;
    }
    // Friday 12:00 JST is 03:00 UTC. Cloudflare numbers weekdays from Sunday = 1.
    if (controller.cron === "0 3 * * FRI") {
      ctx.waitUntil(runWeeklyDigestCron(env));
      return;
    }
    if (controller.cron !== "0 9 * * *") return;
    ctx.waitUntil((async () => {
      await ensurePresetPacksSeeded(drizzle(env.DB, { schema }))
        .catch(() => console.error("preset_seed_failed"));
      await pruneVisits(env.DB).catch(() => console.error("visit_cleanup_failed"));
      await prunePendingRegistrations(env.DB)
        .catch(() => console.error("pending_registration_cleanup_failed"));
      await prunePasswordResets(env.DB).catch(() => console.error("password_reset_cleanup_failed"));
      await pruneOpenSessions(env.DB).catch(() => console.error("open_session_cleanup_failed"));
      await pruneRoomSessions(env.DB).catch(() => console.error("room_session_cleanup_failed"));
      await pruneRoomCreationRequests(env.DB).catch(() => console.error("room_request_cleanup_failed"));
      await pruneLiveLogins(env.DB).catch(() => console.error("live_login_cleanup_failed"));
      await pruneRateLimits(env.DB).catch(() => console.error("rate_limit_cleanup_failed"));
    })());
  },
};
