import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { CAMPAIGN_CODE, VISIT_PAGES, VISIT_DEVICES, VISIT_SOURCES } from "../../shared/traffic";
import { type AppBindings, getAppUrl } from "../lib/env";
import { checkRateLimit, getClientIp } from "../lib/rate-limit";

const WINDOW_MS = 30 * 60_000;
const event = z.discriminatedUnion("event", [
  z.object({
    event: z.literal("view"), page: z.enum(VISIT_PAGES).default("home"),
    device: z.enum(VISIT_DEVICES), source: z.enum(VISIT_SOURCES),
    campaign: z.string().regex(CAMPAIGN_CODE).optional(),
  }).strict(),
  z.object({ event: z.enum(["start", "finish"]), id: z.string().uuid() }).strict(),
]);

export const trafficRoutes = new Hono<{ Bindings: AppBindings }>();

// Public write-only counter. Never accept scores, timestamps, user IDs or raw URLs.
// A client can only advance the stage of a recent, server-issued page ID.
trafficRoutes.post("/", bodyLimit({ maxSize: 256, onError: c => c.body(null, 413) }), async c => {
  c.header("Cache-Control", "no-store");
  const origin = c.req.header("Origin");
  const site = c.req.header("Sec-Fetch-Site");
  if (origin !== new URL(c.req.url).origin || origin !== getAppUrl(c.env, c.req.url) ||
      (site && site !== "same-origin")) return c.body(null, 403);
  if (c.req.header("DNT") === "1" || c.req.header("Sec-GPC") === "1" ||
      /bot\b|crawler|spider|preview|slurp/i.test(c.req.header("User-Agent") ?? "")) {
    return c.body(null, 204);
  }
  if (!/^application\/json(?:\s*;|$)/i.test(c.req.header("Content-Type") ?? "")) return c.body(null, 415);
  const result = event.safeParse(await c.req.json().catch(() => null));
  if (!result.success) return c.body(null, 400);
  const data = result.data;
  const now = Date.now();
  if (data.event === "view") {
    const rl = checkRateLimit({
      key: `visits-view:${getClientIp(c)}`,
      limit: 30,
      windowMs: 60_000,
      now,
    });
    if (!rl.allowed) {
      c.header("Retry-After", String(rl.retryAfterSec));
      return c.body(null, 429);
    }
    const id = crypto.randomUUID();
    if (data.campaign) {
      // The same 201 response for unknown, expired and mismatched codes prevents
      // this public endpoint from acting as a registry of issued links.
      await c.env.DB.prepare(`
        INSERT INTO home_visits (id, created_at, device, source, page, campaign)
        VALUES (?1, ?2, ?3, ?4, ?5, (SELECT code FROM visit_campaigns
          WHERE code = ?6 AND page = ?5 AND starts_at <= ?2 AND expires_at > ?2))
      `).bind(id, now, data.device, data.source, data.page, data.campaign).run();
    } else {
      await c.env.DB.prepare("INSERT INTO home_visits (id, created_at, device, source, page) VALUES (?, ?, ?, ?, ?)")
        .bind(id, now, data.device, data.source, data.page).run();
    }
    return c.json({ id }, 201);
  }
  const stage = data.event === "start" ? 1 : 2;
  await c.env.DB.prepare(`
    UPDATE home_visits SET stage = ?1
    WHERE id = ?2 AND created_at BETWEEN ?3 AND ?4 AND stage < ?1
  `).bind(stage, data.id, now - WINDOW_MS, now).run();
  return c.body(null, 204);
});

export async function pruneVisits(db: D1Database, now = Date.now()) {
  await db.prepare("DELETE FROM home_visits WHERE created_at < ?").bind(now - 30 * 86_400_000).run();
  await db.prepare("DELETE FROM visit_campaigns WHERE expires_at <= ?").bind(now).run();
}
