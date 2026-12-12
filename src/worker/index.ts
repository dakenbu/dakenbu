import { Hono } from "hono";
import { runWeeklyDigestCron } from "./lib/digest";
import type { AppBindings } from "./lib/env";
import { authRoutes } from "./routes/auth";
import { integrationRoutes } from "./routes/integrations";
import { playRoutes } from "./routes/play";
import { roomRoutes } from "./routes/rooms";

const app = new Hono<{ Bindings: AppBindings }>();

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
  },
};
