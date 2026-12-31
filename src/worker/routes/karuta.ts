import { Hono } from "hono";
import { z } from "zod";
import { ticketLifetimeMs } from "../../shared/karuta";
import { constantTimeEqual, generateOpaqueToken, temporaryKey, temporaryNetworkKey } from "../lib/crypto";
import { getSessionSecret, type AppBindings } from "../lib/env";
import { getClientIp } from "../lib/rate-limit";
import type { Command } from "../live/karuta-state";

const key = z.string().regex(/^[0-9a-f]{64}$/);
const code = z.string().regex(/^[\w-]{22}$/);
const request = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("issue"), key }),
  z.strictObject({ op: z.literal("create"), key, code, issued: z.int(), signature: z.string().regex(/^[\w-]{43}$/) }),
  z.strictObject({ op: z.literal("join"), key, code }),
  z.strictObject({ op: z.literal("sync"), key, code }),
  z.strictObject({ op: z.literal("answer"), key, code, round: z.int().min(1).max(3), answer: z.string().max(128) }),
]);
const encoder = new TextEncoder();

// Keep the ten-minute history independent of shorter windows on other routes.
const issueWindowMs = 600_000;
const issueLimit = 20;
// A signature may finish up to two minutes after its signed timestamp.
// Keep enough history to check that ticket against its own ten-minute window.
const historyMs = issueWindowMs + ticketLifetimeMs;
const issues = new Map<string, number[]>();
let nextCleanup = 0;
function recordIssue(sender: string, issued: number, now: number) {
  if (now >= nextCleanup) {
    for (const [id, times] of issues) {
      if (now - times[times.length - 1] >= historyMs) issues.delete(id);
    }
    nextCleanup = now + issueWindowMs;
  }
  const times = (issues.get(sender) ?? []).filter(time => now - time < historyMs);
  times.push(issued);
  times.sort((a, b) => a - b);
  // In signed order, no 21 consecutive tickets may fit in less than ten minutes.
  if (times.some((time, i) => i >= issueLimit && time - times[i - issueLimit] < issueWindowMs)) return false;
  issues.set(sender, times);
  return true;
}

export const karutaRoutes = new Hono<{ Bindings: AppBindings }>();
karutaRoutes.post("/", async c => {
  const parsed = request.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({}, 400);
  const body = parsed.data;
  try {
    const secret = getSessionSecret(c.env);
    const sign = (id: string, issued: number) =>
      temporaryKey("attempt", `karuta-ticket-v1:${id}:${issued}:${body.key}`, secret);
    if (body.op === "issue") {
      const ip = getClientIp(c);
      if (ip === "local") return c.json({}, 503);
      const sender = await temporaryNetworkKey("karuta:" + ip, secret);
      const code = generateOpaqueToken(16);
      const issued = Date.now();
      const signature = await sign(code, issued);
      const now = Date.now();
      if (now >= issued + ticketLifetimeMs) return c.json({}, 503);
      if (!recordIssue(sender, issued, now)) return c.json({}, 429);
      return c.json({ code, issued, signature });
    }
    if (body.op === "create" && !constantTimeEqual(encoder.encode(body.signature),
      encoder.encode(await sign(body.code, body.issued)))) return c.json({}, 403);

    const key = await temporaryKey("attempt", `karuta-seat-v1:${body.key}`, secret);
    const id = await temporaryKey("invite", "karuta-v1:" + body.code, secret);
    const command: Command = body.op === "create" ? { op: body.op, key, issued: body.issued }
      : body.op === "answer" ? { op: body.op, key, answer: body.answer, round: body.round }
      : { op: body.op, key };
    const objects: Cloudflare.Exports = c.executionCtx.exports;
    return await objects.Karuta.getByName(id).fetch("https://karuta.internal/", {
      method: "POST", body: JSON.stringify(command),
    });
  } catch {
    return c.json({}, 503);
  }
});
