import { Hono } from "hono";
import { z } from "zod";
import { CUP_SIZES } from "../../shared/cup";
import { validCupConfig } from "../../shared/cup-rules";
import { validTemporaryExchange } from "../../shared/exchange-rules";
import { roomCode, roomPhrase, validPhrase, validRoomCode, WRONG_ENTRY, type EntryCheck } from "../../shared/temporary-entry";
import { sha256Base64Url, temporaryKey, temporaryNetworkKey } from "../lib/crypto";
import { getSessionSecret, getWebhookEncryptionKey, type AppBindings } from "../lib/env";
import { getClientIp } from "../lib/rate-limit";
import { observeHttp } from "../live/metrics";
import {
  directoryRequest, presetChoice, quotaRequest, SCORE_PAGE, scorePage, statusOnly, temporaryCommand, temporarySecret,
  type NumberedEntry, type TempAdmit, type TempCancel, type TempCommand, type TempConfirmed, type TempCreate, type TempRecover,
} from "../live/protocol";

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

function send(exports: Cloudflare.Exports, id: string,
  command: TempCommand | TempCreate | TempCancel | TempConfirmed | TempAdmit | TempRecover): Promise<Response> {
  const room = exports.TemporaryLive.getByName(id);
  if (command.op === "leave" || command.op === "decline") return room.withdraw(command);
  return room.fetch("https://temporary.internal/command", {
    method: "POST", body: JSON.stringify(command),
    headers: command.op === "scores" ? { [SCORE_PAGE]: scorePage(command) } : undefined,
  });
}

const phrase = z.string().transform(roomPhrase).refine(validPhrase);
const intent = z.object({ key: temporarySecret, wordsPerLeg: z.never().optional() });
const exchange = z.strictObject({
  wordsPerLeg: z.number().optional(),
  mode: z.enum(["total", "wins", "relay", "series"]), teamSize: z.number(), teamCount: z.number().optional(), signupMinutes: z.number(),
}).refine(validTemporaryExchange).optional();
const cup = z.strictObject({
  size: z.literal(CUP_SIZES), signupMinutes: z.number(), replySeconds: z.number(),
}).refine(validCupConfig).optional();
const createInput = z.discriminatedUnion("method", [
  presetChoice.extend({ ...intent.shape, exchange, cup, method: z.enum(["number", "number-v2"]), passcode: phrase }),
  presetChoice.extend({ ...intent.shape, exchange, cup, method: z.literal("link"), passcode: z.never().optional() }),
]).refine(value => !value.cup || !value.exchange);
const admitInput = z.union([
  z.object({ code: z.string().transform(roomCode).refine(validRoomCode), passcode: phrase, guest: temporarySecret }).strict(),
  z.object({ id: z.string().regex(/^[\w-]{22}$/), passcode: phrase, guest: temporarySecret }).strict(),
]);

// A random, single-operation credential never travels in an invitation.
// Only its digest goes to quota. A new lease time always gives a new URL.
const leaseOf = (key: string) => sha256Base64Url("temporary-create-v1\0" + key);
async function roomId(lease: string, expiresAt: number, secret: string) {
  return (await temporaryKey("invite", lease + ":" + expiresAt, secret)).slice(0, 22);
}
const verifier = (id: string, passcode: string, env: AppBindings) =>
  temporaryKey("phrase", id + "\0" + passcode, getWebhookEncryptionKey(env));

async function abandon(exports: Cloudflare.Exports, lease: string, roomId?: string, assignment?: string) {
  // An ambiguous reply must not free another operation's slot or a room
  // whose creation the client has already recovered.
  if (roomId && !(await send(exports, roomId, { op: "cancel", lease }).then(statusOnly)).ok) return;
  await Promise.all([
    assignment && directoryRequest(exports, { op: "release", assignment }).then(statusOnly),
    quotaRequest(exports, lease, { cancel: true }).then(statusOnly),
  ]);
}

temporaryRoutes.post("/create", async c => {
  const parsed = createInput.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return invalid();
  const input = parsed.data;
  if (input.method === "number-v2" && c.env.LIVE_PHRASE_REVEAL !== "1") {
    return c.json({ error: "作成できませんでした。時間をおいてもう一度お試しください。" }, 400);
  }
  const exports: Cloudflare.Exports = c.executionCtx.exports;
  const secret = getSessionSecret(c.env);
  const lease = await leaseOf(input.key);
  const bucket = await temporaryNetworkKey(networkBucket(getClientIp(c)), secret);
  let sent: string | undefined;
  let assignment: string | undefined;
  let reserved = false;
  try {
    const reservation = await quotaRequest(exports, lease, { bucket });
    if (!reservation.ok) {
      if (reservation.status === 429 && c.env.observeLive) observeHttp(c.executionCtx, c.env.observeLive, "temporary", "creation");
      return reservation;
    }
    reserved = true;
    const { expiresAt } = z.object({ expiresAt: z.number().int().gt(Date.now()) }).parse(await reservation.json());
    const id = await roomId(lease, expiresAt, secret);
    let entry: NumberedEntry | undefined;
    if (input.method !== "link") {
      assignment = crypto.randomUUID();
      const result = await directoryRequest(exports, { op: "assign", id, assignment, expiresAt });
      if (!result.ok) throw new Error("assignment unavailable");
      const { code } = z.object({ code: z.string().refine(validRoomCode) }).parse(await result.json());
      entry = { code, assignment, verifier: await verifier(id, input.passcode, c.env) };
    }
    sent = id;
    const guest = crypto.randomUUID().replaceAll("-", "");
    const created = await send(exports, id, {
      op: "create", lease, packId: input.packId, expiresAt, guest, entry, exchange: input.exchange, cup: input.cup,
      displayPhrase: input.method === "number-v2" ? input.passcode : undefined,
    });
    if (!created.ok) {
      c.executionCtx.waitUntil(abandon(exports, lease, undefined, assignment).catch(() => undefined));
      return created;
    }
    const { host, startBy } = z.object({ host: z.uuid(), startBy: z.int().optional() }).parse(await created.json());
    const now = Date.now();
    if (c.env.observeLive) {
      observeHttp(c.executionCtx, c.env.observeLive, "temporary", "open", now);
      try {
        c.executionCtx.waitUntil(Promise.resolve().then(() =>
          send(exports, id, { op: "confirmed", lease, openedAt: now }).then(statusOnly)).catch(() => {}));
      } catch { /* An unconfirmed room may still be used by its host. */ }
    }
    return c.json({ id, host, guest, code: entry?.code, expiresAt, startBy, now }, 201);
  } catch {
    // A failed reservation may have been a duplicate. Never release an
    // unacknowledged lease: an unconfirmed slot expires in 30 seconds.
    if (reserved) c.executionCtx.waitUntil(abandon(exports, lease, sent, assignment).catch(() => undefined));
    return c.json({ error: "一時ルームの作成結果を確認してください。" }, 503);
  }
});

temporaryRoutes.post("/recover", async c => {
  const input = intent.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return invalid();
  const exports: Cloudflare.Exports = c.executionCtx.exports;
  const secret = getSessionSecret(c.env);
  const lease = await leaseOf(input.data.key);
  const bucket = await temporaryNetworkKey(networkBucket(getClientIp(c)), secret);
  const result = await quotaRequest(exports, lease, { bucket, resolve: true });
  if (!result.ok || result.status === 202) return result;
  const { expiresAt, absent, ended } = await result.json<{ expiresAt?: number; absent?: boolean; ended?: boolean }>();
  if (ended) return c.json({ ended: true });
  if (absent) return c.json({ absent: true });
  if (!expiresAt) return c.json({ pending: true }, 202);
  const id = await roomId(lease, expiresAt, secret);
  const receipt = await send(exports, id, { op: "recover", lease });
  if (receipt.status === 410) return c.json({ ended: true });
  if (!receipt.ok) return receipt;
  const { guest, host, code, startBy } = await receipt.json<{ guest: string; host: string; code?: string; startBy?: number }>();
  return c.json({ id, guest, host, code, expiresAt, startBy, now: Date.now() });
});

temporaryRoutes.post("/enter", async c => {
  const input = admitInput.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return invalid();
  const data = input.data;
  const exports: Cloudflare.Exports = c.executionCtx.exports;
  const secret = getSessionSecret(c.env);
  const network = networkBucket(getClientIp(c));
  const code = "code" in data ? data.code : undefined;
  const target = "id" in data ? data.id : data.code;
  const bucket = await temporaryKey("attempt", network + ":target:" + target, secret);
  const device = await temporaryKey("attempt", network + ":device:" + data.guest, secret);
  const lookup = await directoryRequest(exports, { op: "lookup", code, bucket, device });
  if (!lookup.ok) return lookup;
  const resolved = await lookup.json<{ id?: string; assignment?: string; window: number }>();
  const id = "id" in data ? data.id : resolved.id;
  const hash = await verifier(id ?? "", data.passcode, c.env);
  const denied = () => c.json({ error: code ? WRONG_ENTRY : "合言葉を確認してください。" }, 401);
  if (!id || (code && !resolved.assignment)) return denied();
  const admitted = await send(exports, id, {
    op: "admit", guest: data.guest, assignment: resolved.assignment, verifier: hash,
  });
  if (!admitted.ok) {
    if (admitted.status === 410 && !code) return admitted;
    if (admitted.status >= 500) return admitted;
    return denied();
  }
  c.executionCtx.waitUntil(directoryRequest(exports, { op: "accepted", bucket, device, window: resolved.window })
    .then(statusOnly).catch(() => {}));
  const result = await admitted.json<EntryCheck>();
  const { availability } = result;
  if (availability === "closed") return c.json({ id, availability });
  const { guest, expiresAt, now } = result;
  return c.json({ id, guest, expiresAt, now, availability });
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
