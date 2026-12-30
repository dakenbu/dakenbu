import { Hono, type Context } from "hono";
import { z } from "zod";
import { LIVE_BUSY } from "../../shared/room-live";
import { type AccountLogin, getSignedLogin, LoginEnded, loginActive, retireLogoutCookie } from "../lib/auth";
import { type AppBindings, getAppUrl } from "../lib/env";
import { checkRateLimit, getClientIp, peekRateLimit } from "../lib/rate-limit";
import { checkLiveLogin, type RevokedLogin } from "../live/logins";
import { observeHttp } from "../live/metrics";
import { liveWordLogs, statusOnly } from "../live/protocol";
import { temporaryRoutes } from "./temporary";
import { readPack } from "../live/pack";
import type { LiveCommand } from "../live/object";
import type { Viewer } from "../live/round";

type Bindings = { Bindings: AppBindings };
export const liveRoutes = new Hono<Bindings>();
const identity = z.object({
  tab: z.string().regex(/^[a-f0-9]{32}$/),
  anonymousToken: z.string().min(8).max(128).optional(),
});
const createBody = identity.extend({ version: z.number().int().nonnegative(), packId: z.string().min(1).max(128),
  saveHistory: z.boolean().optional() });
const historyBody = identity.extend({ before: z.number().int().positive().optional() });
const roundBody = identity.extend({ id: z.uuid() });
const leaveBody = roundBody.extend({ seatVersion: z.number().int().positive() });
const scoreBody = roundBody.extend({ wordLogs: liveWordLogs });

type Room = { id: string; ownerId: string };
function findRoom(db: D1Database, slug: string) {
  return db.prepare("SELECT id, owner_id AS ownerId FROM rooms WHERE slug = ?1").bind(slug).first<Room>();
}

// Account ownership and room membership are independent. In particular, a
// remembered member token on a shared computer never confers owner rights.
async function authenticate(c: Context<Bindings>, room: Room, body: z.infer<typeof identity>,
  login: AccountLogin | null,
): Promise<Viewer | "signed-out" | "missing" | null> {
  const ownerLogin = login?.userId === room.ownerId;
  const owner = ownerLogin && (!body.anonymousToken || await loginActive(c.env.DB, login));
  const byUser = login && (owner || !body.anonymousToken);
  const key = byUser ? login.userId : body.anonymousToken;
  // Deleting a room also deletes its members. A missing room must not
  // look like an invitation to join, even for a first-time visitor.
  type Member = { id: string; nickname: string; userId: string | null };
  const row = await c.env.DB.prepare(`SELECT m.id, m.nickname, m.user_id AS userId FROM rooms r
    LEFT JOIN room_members m ON m.room_id = r.id AND m.${byUser ? "user_id" : "anonymous_token"} = ?2
    WHERE r.id = ?1 ORDER BY m.created_at LIMIT 1`)
    .bind(room.id, key ?? null).first<Member | { id: null }>();
  if (!row) return "missing";
  const member = row.id === null ? null : row;
  if (ownerLogin && !owner && (!member || member.userId === room.ownerId)) return "signed-out";
  // A browser also sends the saved room token immediately after a signed-in
  // join. Check revocation before showing a new member the entry form, but
  // register a connection only when the caller can actually get a ticket.
  let session: Viewer["session"];
  if (login && (owner || !member || member.userId === login.userId)) {
    if (!owner && !member && !await loginActive(c.env.DB, login)) return "signed-out";
    session = { key: login.key, expires: login.expires };
  }
  if (!member && !owner) return null;
  return { owner, tab: body.tab, member: member ? { id: member.id, nickname: member.nickname } : undefined, session };
}

function liveStub(ctx: Context<Bindings>["executionCtx"], roomId: string) {
  const exports: Cloudflare.Exports = ctx.exports;
  return exports.RoomLive.getByName(roomId);
}

function liveRequest(ctx: Context<Bindings>["executionCtx"], roomId: string, command: LiveCommand) {
  return liveStub(ctx, roomId).fetch("https://live.internal/command", {
    method: "POST", body: JSON.stringify(command),
  });
}

export async function revokeLiveSession(c: Context<Bindings>) {
  await notifyRevoked(c, await retireLogoutCookie(c));
}

// Revocation is already committed to D1. A room outage cannot keep the
// browser logged in. If delivery fails, the room also checks the login on
// socket authorization and during heartbeats.
export async function notifyRevoked(c: Context<Bindings>, affected: RevokedLogin[]) {
  if (!affected.length) return;
  const ctx = c.executionCtx;
  const notify = async ({ roomId, key, expires }: RevokedLogin) => {
    const response = await liveRequest(ctx, roomId, { op: "revoke", session: { key, expires } }).then(statusOnly);
    if (!response.ok && response.status !== 410) throw new Error("live_session_close_failed");
  };
  const deliveries = Promise.allSettled(affected.map(notify)).then(results => {
    const retry = affected.filter((_, i) => results[i].status === "rejected");
    return Promise.allSettled(retry.map(notify));
  });
  ctx.waitUntil(deliveries);
  await within(deliveries, 1500);
}

async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

// Pause delivery before D1 changes. A failed or interrupted delete must leave
// surviving rooms usable. Each paused object can reconcile via its own alarm.
export async function deleteWithLiveRooms<T>(ctx: Context<Bindings>["executionCtx"], rooms: string[],
  remove: () => Promise<T>) {
  const operation = crypto.randomUUID();
  const deadline = Date.now() + 5000;
  let committed = false;
  try {
    const requests = Promise.allSettled(rooms.map(async roomId =>
      liveRequest(ctx, roomId, { op: "pause", roomId, operation, deadline }).then(statusOnly)));
    ctx.waitUntil(requests);
    const paused = await within(requests, 5000);
    if (paused?.some(r => r.status === "fulfilled" && r.value.status === 409)) {
      return { ok: false, status: 409, error: "すでに削除処理中です。少し待ってから状態を確認してください。" } as const;
    }
    if (!paused || Date.now() >= deadline || paused.some(r => r.status === "rejected" || !r.value.ok)) {
      return { ok: false, status: 503, error: "全体練習の状態を確認できませんでした。少し待ってから削除をやり直してください。" } as const;
    }
    let value: T;
    try {
      value = await remove();
    } catch (error) {
      if (error instanceof LoginEnded) throw error;
      // D1 can fail before commit or lose the acknowledgement afterwards.
      // Reconcile against the actual room, without guessing which occurred.
      return { ok: false, status: 503,
        error: "削除の完了を確認できませんでした。画面を更新し、削除されていなければやり直してください。" } as const;
    }
    if (value === null) {
      return { ok: false, status: 409,
        error: "削除できませんでした。ログイン状態と管理しているルームを確認してから、もう一度お試しください。" } as const;
    }
    committed = true;
    return { ok: true, value } as const;
  } finally {
    const cleanup = Promise.allSettled(rooms.map(async roomId => liveRequest(ctx, roomId,
      committed ? { op: "delete" } : { op: "reconcile", operation }).then(statusOnly)));
    ctx.waitUntil(cleanup);
    // An unreachable object will check D1 itself. Do not let it prevent the
    // other rooms from resuming, or make a successful delete appear to hang.
    if (committed || Date.now() < deadline) await within(cleanup, 1500);
  }
}

liveRoutes.use("/r/:slug/live/*", liveGuard);
liveRoutes.use("/live/*", liveGuard);
liveRoutes.route("/live", temporaryRoutes);

async function liveGuard(c: Context<Bindings>, next: () => Promise<void>) {
  c.header("Cache-Control", "no-store");
  const url = new URL(c.req.url);
  const origin = c.req.header("Origin");
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (!origin || origin !== url.origin || (!local && origin !== getAppUrl(c.env, c.req.url))) {
    return c.json({ error: "同じサイトから接続してください。" }, 403);
  }
  // Leave headroom for a classroom behind a single NAT, including simultaneous retries.
  const path = c.req.path.split("/").at(-1);
  const bucket = path === "scores" ? "scores" : path === "socket" ? "socket" : "control";
  const ip = getClientIp(c);
  const policy = { limit: 300, windowMs: 60_000 };
  // Avoid issuing a ticket when the upgrade is already known to be blocked.
  const scope = c.req.path.startsWith("/api/live/") ? "temp" : "live";
  if ((path === "ticket" && !peekRateLimit({ key: `${scope}-socket:${ip}`, ...policy }).allowed) ||
      !checkRateLimit({ key: `${scope}-${bucket}:${ip}`, ...policy }).allowed) {
    if (c.env.observeLive && (path === "ticket" || path === "socket" || path === "create")) {
      observeHttp(c.executionCtx, c.env.observeLive, scope === "temp" ? "temporary" : "regular",
        path === "create" ? "creation" : "network");
    }
    // A limit can still be reached between the ticket and the upgrade.
    // Browsers hide the HTTP status of a failed WebSocket handshake. Send
    // only a close code, without looking up the room or opening a DO socket.
    if (c.req.method === "GET" && path === "socket" &&
        c.req.header("Upgrade")?.toLowerCase() === "websocket") {
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      server.close(LIVE_BUSY, "busy");
      return new Response(null, { status: 101, webSocket: client });
    }
    return c.json({ error: "少し待ってから接続し直してください。" }, 429);
  }
  if (c.env.observeLive) observeHttp(c.executionCtx, c.env.observeLive, scope === "temp" ? "temporary" : "regular");
  await next();
  // A raw response returned by a Durable Object replaces Hono's prepared
  // headers. Set this on the final HTTP response as well, never on upgrades.
  if (c.res.status !== 101) c.header("Cache-Control", "no-store");
}

liveRoutes.get("/r/:slug/live/socket", async c => {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") return c.json({ error: "接続方法を確認してください。" }, 400);
  const room = await findRoom(c.env.DB, c.req.param("slug"));
  if (!room) return c.json({ error: "ルームが見つかりません。" }, 404);
  return liveStub(c.executionCtx, room.id).fetch("https://live.internal/socket", {
    headers: { Upgrade: "websocket" },
  });
});

liveRoutes.post("/r/:slug/live/:operation", async c => {
  const op = c.req.param("operation");
  const body: unknown = await c.req.json().catch(() => null);
  const who = identity.safeParse(body);
  const invalid = () => c.json({ error: "送信内容を確認してください。" }, 400);
  if (!who.success) return invalid();
  const room = await findRoom(c.env.DB, c.req.param("slug"));
  if (!room) return c.json({ error: "ルームが見つかりません。" }, 404);
  const login = await getSignedLogin(c);
  const viewer = await authenticate(c, room, who.data, login);
  if (viewer === "missing") return c.json({ error: "ルームが見つかりません。" }, 404);
  if (viewer === "signed-out") return c.json({ error: "ログインが終了しました。", code: "signed-out" }, 401);
  if (!viewer) return c.json({ error: "ルームに入室してください。" }, 401);
  const send = async (command: LiveCommand) => {
    if (viewer.session && login) {
      const status = op === "ticket" ? await checkLiveLogin(c.env.DB, room.id, login)
        : await loginActive(c.env.DB, login) ? "ok" : "signed-out";
      if (status === "missing") return c.json({ error: "ルームが見つかりません。" }, 404);
      if (status === "signed-out") throw new LoginEnded();
    }
    return liveRequest(c.executionCtx, room.id, command);
  };
  if (op === "ticket" || op === "status") return send({ op, viewer });
  if (op === "history") {
    const history = historyBody.safeParse(body);
    return history.success ? send({ op, viewer, before: history.data.before }) : invalid();
  }
  if (op === "scores") {
    const log = scoreBody.safeParse(body);
    if (!log.success) return invalid();
    return send({ op, viewer, id: log.data.id, wordLogs: log.data.wordLogs });
  }
  if (op === "leave") {
    const leave = leaveBody.safeParse(body);
    return leave.success ? send({ op, viewer, id: leave.data.id, seatVersion: leave.data.seatVersion }) : invalid();
  }
  if (!viewer.owner) return c.json({ error: "管理者だけが操作できます。" }, 403);
  if (!login || !await loginActive(c.env.DB, login)) throw new LoginEnded();
  if (!checkRateLimit({ key: `live-owner:${room.id}`, limit: 30, windowMs: 60_000 }).allowed) {
    if (op === "create" && c.env.observeLive) observeHttp(c.executionCtx, c.env.observeLive, "regular", "creation");
    return c.json({ error: "しばらく待ってから操作してください。" }, 429);
  }
  if (op === "create") {
    const create = createBody.safeParse(body);
    if (!create.success) return invalid();
    const pack = await readPack(c.env.DB, room.id, create.data.packId);
    if (!pack) return c.json({ error: "公開中の問題集を選んでください。" }, 404);
    return send({ op, viewer, version: create.data.version, roomId: room.id, pack, saveHistory: create.data.saveHistory });
  }
  if (op === "start" || op === "close") {
    const round = roundBody.safeParse(body);
    return round.success ? send({ op, viewer, id: round.data.id }) : invalid();
  }
  return c.json({ error: "操作が見つかりません。" }, 404);
});
