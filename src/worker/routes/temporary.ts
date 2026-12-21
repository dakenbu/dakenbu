import { Hono } from "hono";
import { z } from "zod";
import { generateOpaqueToken, temporaryNetworkKey } from "../lib/crypto";
import { getSessionSecret, type AppBindings } from "../lib/env";
import { getClientIp } from "../lib/rate-limit";
import { observeHttp } from "../live/metrics";
import { presetChoice, quotaRequest, statusOnly, temporaryCommand, type TempCancel, type TempCommand, type TempConfirmed, type TempCreate } from "../live/protocol";

export const temporaryRoutes = new Hono<{ Bindings: AppBindings }>();
const invalid = () => Response.json({ error: "送信内容を確認してください。" }, { status: 400 });
const ipv4 = z.ipv4();

export function networkBucket(address: string) {
  if (!address.includes(":")) return ipv4.safeParse(address).success ? address : "unknown";
  if (!/^[0-9a-f:.]+$/i.test(address)) return "unknown";
  try {
    const normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1);
    const [left, right] = normalized.split("::");
    const a = left ? left.split(":") : [];
    const b = right ? right.split(":") : [];
    const words: string[] = [...a, ...Array(8 - a.length - b.length).fill("0"), ...b];
    if (words.slice(0, 6).join(":") === "0:0:0:0:0:ffff") {
      return words.slice(6).flatMap(word => {
        const value = parseInt(word, 16);
        return [value >> 8, value & 255];
      }).join(".");
    }
    return words.slice(0, 4).join(":");
  } catch { return "unknown"; }
}

function send(exports: Cloudflare.Exports, id: string, command: TempCommand | TempCreate | TempCancel | TempConfirmed) {
  return exports.TemporaryLive.getByName(id).fetch("https://temporary.internal/command", {
    method: "POST", body: JSON.stringify(command),
  });
}

async function abandon(exports: Cloudflare.Exports, lease: string, roomId?: string) {
  // A failed response is ambiguous. Cancel exactly this creation before
  // returning its slot. If unreachable, an unconfirmed slot expires in 30s.
  if (roomId && !(await send(exports, roomId, { op: "cancel", lease }).then(statusOnly)).ok) return;
  await quotaRequest(exports, lease).then(statusOnly);
}

temporaryRoutes.post("/create", async c => {
  const pack = presetChoice.safeParse(await c.req.json().catch(() => null));
  if (!pack.success) return invalid();
  const exports: Cloudflare.Exports = c.executionCtx.exports;
  const lease = crypto.randomUUID();
  const bucket = await temporaryNetworkKey(networkBucket(getClientIp(c)), getSessionSecret(c.env));
  let id: string | undefined;
  try {
    const reservation = await quotaRequest(exports, lease, { bucket });
    if (!reservation.ok) {
      if (reservation.status === 429 && c.env.observeLive) observeHttp(c.executionCtx, c.env.observeLive, "temporary", "creation");
      return reservation;
    }
    const { expiresAt } = z.object({ expiresAt: z.number().int().gt(Date.now()) }).parse(await reservation.json());
    id = generateOpaqueToken(16);
    const created = await send(exports, id, { op: "create", lease, packId: pack.data.packId, expiresAt });
    if (!created.ok) {
      c.executionCtx.waitUntil(abandon(exports, lease).catch(() => undefined));
      return created;
    }
    // Count only after the public API has validated a successful creation.
    // Share this instant with the first wait, independent of the lease clock.
    const { host } = z.object({ host: z.uuid() }).parse(await created.json());
    const now = Date.now();
    if (c.env.observeLive) {
      observeHttp(c.executionCtx, c.env.observeLive, "temporary", "open", now);
      // An orphaned lease must not become a confirmed, unplayed invite.
      // This one-way receipt is independent of delivering the invitation.
      const roomId = id;
      try {
        c.executionCtx.waitUntil(Promise.resolve().then(() =>
          send(exports, roomId, { op: "confirmed", lease, openedAt: now }).then(statusOnly)).catch(() => {}));
      } catch { /* An unconfirmed room may still be used by its host. */ }
    }
    return c.json({ id, host, expiresAt, now }, 201);
  } catch {
    c.executionCtx.waitUntil(abandon(exports, lease, id).catch(() => undefined));
    return c.json({ error: "一時ルームを作れませんでした。少し待ってからもう一度お試しください。" }, 503);
  }
});

temporaryRoutes.get("/:id/socket", c => {
  const id = c.req.param("id");
  if (!/^[\w-]{22}$/.test(id) || c.req.header("Upgrade")?.toLowerCase() !== "websocket") return invalid();
  const exports: Cloudflare.Exports = c.executionCtx.exports;
  return exports.TemporaryLive.getByName(id).fetch("https://temporary.internal/socket", { headers: { Upgrade: "websocket" } });
});

temporaryRoutes.post("/:id/:operation", async c => {
  const id = c.req.param("id");
  if (!/^[\w-]{22}$/.test(id)) return invalid();
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return invalid();
  // Never accept a client-supplied owner flag, room lifetime or create operation.
  const cmd = temporaryCommand.safeParse({ ...body, op: c.req.param("operation") });
  if (!cmd.success) return invalid();
  return send(c.executionCtx.exports, id, cmd.data);
});
