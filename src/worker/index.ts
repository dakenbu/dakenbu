import { Hono } from "hono";
import { runWeeklyDigestCron } from "./lib/digest";
import { type AppBindings, getAppUrl } from "./lib/env";
import { authRoutes, prunePendingRegistrations } from "./routes/auth";
import { integrationRoutes } from "./routes/integrations";
import { playRoutes } from "./routes/play";
import { roomRoutes } from "./routes/rooms";

const app = new Hono<{ Bindings: AppBindings }>();

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const CSRF_EXEMPT_PATHS = new Set(["/api/integrations/teams/messages"]);

app.use("/api/*", async (c, next) => {
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  if (new URL(c.req.url).protocol === "https:") {
    c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }

  if (STATE_CHANGING_METHODS.has(c.req.method) && !CSRF_EXEMPT_PATHS.has(c.req.path)) {
    const secFetchSite = c.req.header("Sec-Fetch-Site");
    if (secFetchSite && secFetchSite !== "same-origin") {
      return c.json({ error: "不正なクロスサイトリクエストです" }, 403);
    }

    const origin = c.req.header("Origin");
    if (origin) {
      const requestOrigin = new URL(c.req.url).origin;
      const appOrigin = getAppUrl(c.env, c.req.url);
      if (origin !== requestOrigin || (c.env.APP_URL && origin !== appOrigin)) {
        return c.json({ error: "不正なオリジンからのリクエストです" }, 403);
      }
    }

    const contentType = c.req.header("Content-Type") ?? "";
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
      return c.json({ error: "Content-Type は application/json を指定してください" }, 415);
    }
  }

  await next();
});

app.onError((err, c) => {
  console.error(
    JSON.stringify({
      level: "error",
      msg: "unhandled_worker_error",
      path: c.req.path,
      method: c.req.method,
      error: err.message,
    }),
  );
  return c.json({ error: "サーバー内部エラーが発生しました" }, 500);
});

app.get("/api/health", (c) => {
  return c.json({ ok: true, service: "dakenbu", timestamp: Date.now() });
});

app.route("/api/auth", authRoutes);
app.route("/api/integrations", integrationRoutes);
app.route("/api/rooms", roomRoutes);
app.route("/api", playRoutes);

app.all("/api/*", (c) => c.json({ error: "APIエンドポイントが見つかりません" }, 404));

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: AppBindings, ctx: ExecutionContext) {
    ctx.waitUntil(runWeeklyDigestCron(env));
    ctx.waitUntil(
      prunePendingRegistrations(env.DB).catch(() =>
        console.error("pending_registration_cleanup_failed"),
      ),
    );
  },
};
