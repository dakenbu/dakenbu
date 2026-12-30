import { DurableObject } from "cloudflare:workers";
import { LIVE_BUSY, LIVE_HEARTBEAT, LIVE_RETRY, type LivePack } from "../../shared/room-live";
import type { WordPlayLog } from "../../shared/types";
import type { AppBindings } from "../lib/env";
import { isLiveLoginActive, LOGIN_CHECK_TIMEOUT } from "./logins";
import { destroyHistory, readHistory, saveRound } from "./history";
import { freezePack, readPack } from "./pack";
import { LiveMeter } from "./metrics";
import { Progress, type ProgressSnapshot } from "./progress";
import { attached, close, connectionLimit, loginDeadline, makeHandshakeSpace, samePage, send, sendPack, socketInput, type Connection, type Ticket } from "./connections";
import {
  FULL, action, advance, closeLobby, disconnected, heartbeat, nextDeadline, openLobby,
  startRound, submit, viewFor, type RoomState, type Viewer,
} from "./round";

// Aim for every third ping. A slightly early third ping should not postpone
// verification until the fourth and squeeze out the single retry.
const LOGIN_CHECK_AFTER = LIVE_HEARTBEAT * 2.5;

function allowLoginRetry(data: Connection, now: number) {
  if (!data.viewer || data.checkedAt === undefined || data.retryLogin) return false;
  const deadline = loginDeadline(data);
  if (now >= deadline) return false;
  data.retryLogin = true;
  data.expires = Math.min(data.expires, deadline);
  return true;
}
type Revocation = { key: string; expires: number };
function matches(viewer: Viewer, key: string) {
  return viewer.session?.key === key;
}
interface Pause { roomId: string; operation: string; checkAt: number }

type UserCommand =
  | { op: "ticket" | "status"; viewer: Viewer }
  | { op: "history"; viewer: Viewer; before?: number }
  | { op: "create"; viewer: Viewer; version: number; pack: LivePack; roomId: string; saveHistory?: boolean }
  | { op: "start" | "close"; viewer: Viewer; id: string }
  | { op: "leave"; viewer: Viewer; id: string; seatVersion: number }
  | { op: "scores"; viewer: Viewer; id: string; wordLogs: WordPlayLog[] };

export type LiveCommand = UserCommand
  | { op: "delete" }
  | { op: "pause"; roomId: string; operation: string; deadline: number }
  | { op: "reconcile"; operation: string }
  | { op: "revoke"; session: Revocation };

function error(message: string, status = 409) {
  return Response.json({ error: message }, { status });
}

// Only the Worker can address this object, via ctx.exports.RoomLive. Persist the
// immutable pack separately so ordinary heartbeats never rewrite its contents.
export class RoomLive extends DurableObject<AppBindings> {
  private readonly meter?: LiveMeter;
  private readonly state: RoomState;
  private pack?: LivePack;
  private tickets: Ticket[];
  private scheduled?: number;
  private progress: Progress;
  private deleted: boolean;
  private pause?: Pause;
  private revoked: Revocation[];

  constructor(ctx: DurableObjectState, env: AppBindings) {
    super(ctx, env);
    const { kv } = ctx.storage;
    this.state = kv.get<RoomState>("state") ?? { version: 0 };
    if (env.observeLive) this.meter = new LiveMeter("regular", ctx, env.observeLive);
    else if (this.state.series) {
      this.state.interruptedSeries = this.state.series.games ? "played" : "waiting";
      delete this.state.series;
    }
    this.pack = kv.get<LivePack>("pack");
    this.tickets = kv.get<Ticket[]>("tickets") ?? [];
    this.deleted = kv.get<boolean>("deleted") ?? false;
    this.pause = kv.get<Pause>("pause");
    this.revoked = kv.get<Revocation[]>("revoked") ?? [];
    const saved = kv.get<ProgressSnapshot>("progress");
    this.progress = new Progress(saved?.id === this.state.round?.id ? saved : undefined);
  }

  fetch(request: Request): Promise<Response> | Response {
    const now = Date.now();
    if (this.deleted) return error("このルームは削除されました。", 410);
    if (request.headers.get("Upgrade") === "websocket") {
      if (this.pause) return error("ルームの状態を確認中です。", 503);
      if (makeHandshakeSpace(this.ctx.getWebSockets(), now)) this.meter?.count("socket", now);
      const { 0: client, 1: server } = new WebSocketPair();
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ since: now, expires: now + 8000, messages: 0, pings: 0 } satisfies Connection);
      this.run(now, () => {}, false, false);
      return new Response(null, { status: 101, webSocket: client });
    }

    // The public Worker has already read, bounded and validated the body.
    // Keep the receive time and validation in one turn with respect to alarms.
    return this.ctx.blockConcurrencyWhile(async () => {
      if (this.deleted) return error("このルームは削除されました。", 410);
      const command = await request.json<LiveCommand>();
      if (command.op === "delete") return this.destroy();
      if (command.op === "pause") {
        // A request delayed past recovery must never pause a live room again.
        if (Date.now() >= command.deadline) return error("削除の受付時間を過ぎました。", 503);
        if (this.pause && this.pause.operation !== command.operation) return error("削除処理中です。");
        this.pause = { roomId: command.roomId, operation: command.operation, checkAt: now + 60_000 };
        this.ctx.storage.kv.put("pause", this.pause);
        await this.ctx.storage.setAlarm(this.pause.checkAt);
        this.scheduled = this.pause.checkAt;
        return Response.json({ ok: true });
      }
      if (command.op === "reconcile") return this.reconcile(command.operation);
      if (command.op === "revoke") return this.revoke(command.session, now);
      if (this.pause) return error("ルームの状態を確認中です。", 503);
      // Give everyone the full countdown from the accepted signal. A
      // submission still belongs to the instant the request arrived.
      const at = command.op === "start" ? Date.now() : now;
      return this.run(at, () => this.command(command, at));
    });
  }

  private command(cmd: UserCommand, now: number) {
    const { viewer, op } = cmd;
    const { session } = viewer;
    if ((viewer.owner && !session) || (session && (now >= session.expires || this.revoked.some(s => matches(viewer, s.key))))) {
      return Response.json({ error: "ログインが終了しました。", code: "signed-out" }, { status: 401 });
    }
    const snapshot = () => ({ view: viewFor(this.state, viewer, this.progress.total), now });
    if (op === "ticket") {
      const others = this.tickets.filter(t => !samePage(t.viewer, viewer));
      const code = connectionLimit(this.state, viewer, others.map(t => t.viewer), 100);
      if (code) this.meter?.count(code === "tabs" ? "tabs" : "ticket", now);
      if (code) return Response.json({ code, error: code === "tabs" ? "タブの上限に達しました。" : "接続が混み合っています。" },
        { status: 429 });
      const ticket = crypto.randomUUID();
      this.tickets = others;
      this.tickets.push({ key: ticket, viewer, expires: Math.min(now + 15_000, session?.expires ?? Infinity) });
      this.ctx.storage.kv.put("tickets", this.tickets);
      return Response.json({ ticket, ...snapshot() });
    }
    if (op === "status") return Response.json(snapshot());
    if (op === "history") return Response.json(readHistory(this.ctx.storage, viewer, cmd.before));
    if (op === "scores") {
      const result = submit(this.state, cmd.id, viewer, this.pack, cmd.wordLogs, now);
      if ("error" in result) return error(result.error, result.status);
      return Response.json(result);
    }

    if (op !== "leave" && !viewer.owner) return error("管理者だけが操作できます。", 403);
    let problem: string | undefined;
    if (op === "create") {
      if (this.state.version !== cmd.version) return error("受付状況が変わりました。");
      const pack = freezePack(cmd.pack, now);
      problem = openLobby(this.state, pack, now, { saveHistory: cmd.saveHistory });
      if (!problem) {
        if (this.meter) this.meter.open(this.state, now, cmd.saveHistory);
        else if (this.env.liveMeasuresPaused) this.state.interruptedSeries = "waiting";
        else delete this.state.interruptedSeries;
        this.ctx.storage.kv.put("room", cmd.roomId);
        this.pack = pack;
      }
    } else if (op === "close") {
      problem = closeLobby(this.state, cmd.id);
    } else if (op === "start") {
      if (!this.pack) return error("募集を終了しました。");
      problem = startRound(this.state, cmd.id, this.pack, now);
      if (!problem) {
        this.meter?.start(this.state, now);
        if (this.state.interruptedSeries) this.state.interruptedSeries = "played";
      }
    } else if (op === "leave") {
      problem = action(this.state, cmd.id, viewer, "leave", now, cmd.seatVersion);
    }
    return problem ? error(problem) : Response.json(snapshot());
  }

  private async reconcile(operation: string) {
    if (!this.pause || operation !== this.pause.operation) return Response.json({ ok: true });
    const { roomId } = this.pause;
    try {
      const room = await this.env.DB.prepare("SELECT id FROM rooms WHERE id = ?1").bind(roomId).first();
      if (!room) return this.destroy();
    } catch {
      // Keep delivery paused until the database can confirm the outcome.
      this.pause.checkAt = Date.now() + 10_000;
      this.ctx.storage.kv.put("pause", this.pause);
      await this.ctx.storage.setAlarm(this.pause.checkAt);
      this.scheduled = this.pause.checkAt;
      return error("ルームの状態を確認中です。", 503);
    }
    this.pause = undefined;
    this.scheduled = undefined;
    this.ctx.storage.kv.delete("pause");
    this.run(Date.now(), () => { this.state.version++; });
    return Response.json({ ok: true });
  }

  private revoke(session: Revocation, now: number) {
    if (session.expires > now && !this.revoked.some(s => s.key === session.key)) {
      this.revoked.push(session);
      this.ctx.storage.kv.put("revoked", this.revoked);
    }
    this.tickets = this.tickets.filter(t => !matches(t.viewer, session.key));
    this.ctx.storage.kv.put("tickets", this.tickets);
    const retire = () => {
      for (const ws of this.ctx.getWebSockets()) {
        const viewer = attached(ws).viewer;
        if (viewer && matches(viewer, session.key)) this.signOut(ws, viewer, now);
      }
    };
    if (this.pause) {
      retire();
      this.ctx.storage.kv.put("state", this.state);
    } else this.run(now, retire, true);
    return Response.json({ ok: true });
  }

  private signOut(ws: WebSocket, viewer: Viewer, now: number) {
    send(ws, { type: "signed-out" });
    close(ws, 4003, "signed out");
    // Expiry and revocation are server events, not a new host heartbeat.
    this.disconnect(ws, viewer, now, true);
  }

  private destroy() {
    this.deleted = true;
    for (const ws of this.ctx.getWebSockets()) {
      if (attached(ws).viewer) send(ws, { type: "deleted" });
      close(ws, 4004, "deleted");
    }
    const { kv } = this.ctx.storage;
    destroyHistory(this.ctx.storage);
    for (const key of ["pack", "tickets", "state", "room", "progress", "pause", "revoked"]) kv.delete(key);
    // A late in-flight command must not be able to resurrect the deleted room.
    kv.put("deleted", true);
    this.ctx.waitUntil(this.ctx.storage.deleteAlarm());
    this.tickets = [];
    this.revoked = [];
    this.pause = undefined;
    delete this.state.round;
    delete this.state.result;
    this.pack = undefined;
    this.progress = new Progress();
    const now = Date.now();
    this.meter?.close(this.state, now);
    this.meter?.flush(now, true);
    return Response.json({ ok: true });
  }

  private push(ws: WebSocket, viewer: Viewer, now: number) {
    const view = viewFor(this.state, viewer, this.progress.total);
    const data = attached(ws);
    if (sendPack(ws, data, view, this.state, this.pack)) ws.serializeAttachment(data);
    send(ws, { type: "state", view, now }, data);
  }

  private authorize(ws: WebSocket, data: Connection, key: string, now: number) {
    const index = this.tickets.findIndex(t => t.key === key && t.expires > now);
    if (index < 0 || data.expires <= now || ws.readyState !== WebSocket.OPEN) return close(ws, 4001, "expired");
    const [{ viewer }] = this.tickets.splice(index, 1);
    this.ctx.storage.kv.put("tickets", this.tickets);
    // Reconnecting the same page supersedes its previous transport, not its seat.
    const others: Viewer[] = [];
    const replaced: WebSocket[] = [];
    for (const other of this.ctx.getWebSockets()) {
      const old = attached(other).viewer;
      if (!old || other.readyState !== WebSocket.OPEN) continue;
      if (samePage(old, viewer)) replaced.push(other);
      else others.push(old);
    }
    const limit = !replaced.length && connectionLimit(this.state, viewer, others, 80);
    if (limit) {
      this.meter?.count(limit === "tabs" ? "tabs" : "socket", now);
      return close(ws, LIVE_BUSY, limit);
    }
    for (const other of replaced) close(other, 4002, "reconnected");
    data.viewer = viewer;
    this.meter?.connected(viewer, now);
    data.expires = Math.min(now + 45_000, viewer.session?.expires ?? Infinity);
    ws.serializeAttachment(data);
    // A replacement transport must do its own clock measurements before it
    // inherits a ready seat. Locked games are unaffected.
    disconnected(this.state, viewer, now, false);
    heartbeat(this.state, viewer, now);
    this.push(ws, viewer, now);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (this.pause) {
      // Require a fresh snapshot instead of losing an unacknowledged ready
      // or cancellation when a database delete has to roll back.
      return this.retrySocket(ws);
    }
    if (this.deleted || typeof message !== "string" || message.length > 512) return ws.close(1008, "invalid");
    let data = attached(ws);
    let now = Date.now();
    if (data.viewer && now >= Math.min(data.expires, loginDeadline(data))) {
      return this.run(now, () => {}, true);
    }
    if (now - data.since >= 1000) {
      data.since = now;
      data.messages = 0;
    }
    if (++data.messages > 15) return ws.close(1008, "busy");
    let input: unknown;
    try { input = JSON.parse(message); } catch { return ws.close(1008, "invalid"); }
    const parsed = socketInput.safeParse(input);
    if (!parsed.success || now >= data.expires) return ws.close(1008, "invalid");
    const msg = parsed.data;
    // The attachment, unlike a pending D1 request, can survive a restart.
    if (data.checking && now - data.checking.started >= LOGIN_CHECK_TIMEOUT) {
      delete data.checking;
      if (!allowLoginRetry(data, now)) return this.retrySocket(ws);
    }
    ws.serializeAttachment(data);
    if (!data.viewer && data.checking) return;
    // A push can be lost. Verify before sending the first snapshot, then
    // periodically before renewing a signed-in connection. Do not hold up
    // the other players' messages, the start or the reveal during this read.
    const login = data.checking ? undefined : msg.type === "auth" && !data.viewer
      ? this.tickets.find(t => t.key === msg.ticket && t.expires > now)?.viewer.session
      : msg.type === "ping" && now - (data.checkedAt ?? 0) >= LOGIN_CHECK_AFTER ? data.viewer?.session : undefined;
    let lastPing = now;
    if (login) {
      const started = now;
      data.checking = { started, lastPing };
      const peer = data.viewer;
      if (peer) {
        // Persist receipt before the read, including a deadline in case
        // the object restarts before the timer fires. Do not renew yet.
        data.expires = Math.min(data.expires, loginDeadline(data));
        this.run(started, () => {
          ws.serializeAttachment(data);
          heartbeat(this.state, peer, started);
        }, true);
      } else ws.serializeAttachment(data);
      const active = await isLiveLoginActive(this.env.DB, login.key);
      if (this.deleted) return;
      now = Date.now();
      if (ws.readyState === WebSocket.OPEN) data = attached(ws);
      if (data.checking?.started !== started) return;
      // A negative result applies to every socket for this login, even if
      // the page which started the read has disconnected in the meantime.
      if (active === false) {
        this.revoke(login, now);
        if (!peer && ws.readyState === WebSocket.OPEN) close(ws, 4001, "expired");
        return;
      }
      if (ws.readyState !== WebSocket.OPEN) return;
      lastPing = data.checking.lastPing;
      delete data.checking;
      if (!this.pause && data.viewer && now >= login.expires) return this.run(now, () => {}, true);
      if (this.pause || now >= data.expires || (active === null && !allowLoginRetry(data, now))) {
        return this.retrySocket(ws);
      }
      if (active) {
        delete data.retryLogin;
        data.checkedAt = Math.max(data.checkedAt ?? 0, started);
      }
    }
    const viewer = data.viewer;
    if (!viewer) {
      if (msg.type !== "auth") return ws.close(4001, "unauthorized");
      return this.run(now, () => this.authorize(ws, data, msg.ticket, now), true, () => !!data.viewer);
    }
    if (msg.type === "auth") return ws.close(4001, "unauthorized");
    // Acquiring a seat requires a fresh read. Do not reserve it, block
    // other players or undo an intervening transfer while waiting on D1.
    const lobby = this.state.round;
    let seatCheck: { version?: number } | undefined;
    if (viewer.session && viewer.member && (msg.type === "join" || msg.type === "transfer") &&
        lobby?.kind === "lobby" && lobby.id === msg.id) {
      seatCheck = { version: lobby.seats.find(s => s.memberId === viewer.member!.id)?.seatVersion };
      const started = now;
      const active = await isLiveLoginActive(this.env.DB, viewer.session.key);
      if (this.deleted) return;
      now = Date.now();
      if (active === false) {
        this.revoke(viewer.session, now);
        return;
      }
      if (ws.readyState !== WebSocket.OPEN) return;
      data = attached(ws);
      if (data.viewer?.session?.key !== viewer.session.key ||
          !samePage(data.viewer, viewer)) return;
      if (this.pause || !active) return this.retrySocket(ws);
      if (now >= Math.min(data.expires, loginDeadline(data))) return this.run(now, () => {}, true);
      data.checkedAt = Math.max(data.checkedAt ?? 0, started);
      ws.serializeAttachment(data);
    }
    this.run(now, () => {
      if (msg.type === "ping") {
        data.pings++;
        if (data.checking) data.checking.lastPing = now;
        else if (!data.retryLogin) data.expires = Math.min(lastPing + 45_000, viewer.session?.expires ?? Infinity);
        ws.serializeAttachment(data);
        if (!login) heartbeat(this.state, viewer, now);
        send(ws, { type: "pong", sent: msg.sent, now }, data);
        return;
      }
      if (msg.type === "progress") {
        const round = this.state.round;
        if (round?.kind !== "game" || round.id !== msg.id ||
            !this.progress.update(round, viewer, msg.seq, msg.correctKeys, now)) return;
        this.ctx.storage.kv.put("progress", this.progress.snapshot(round.id));
        for (const peer of this.ctx.getWebSockets()) {
          const recipient = attached(peer);
          const who = recipient.viewer;
          if (who && (who.owner || round.players.some(p => p.memberId === who.member?.id))) {
            send(peer, { type: "total", total: this.progress.total, id: msg.id, at: now }, recipient);
          }
        }
        return;
      }
      const round = this.state.round;
      if (!round || round.id !== msg.id || (round.kind !== "lobby" && msg.type !== "leave") ||
          (seatCheck && (round !== lobby || round.kind !== "lobby" ||
            round.seats.find(s => s.memberId === viewer.member?.id)?.seatVersion !== seatCheck.version))) {
        this.push(ws, viewer, now);
        return;
      }
      const version = this.state.version;
      const problem = msg.type === "ready" && (data.pings < 3 || data.pack !== msg.id)
        ? "お題を読み込んで時計を合わせてください。"
        : action(this.state, msg.id, viewer, msg.type, now, msg.type === "leave" ? msg.seatVersion : undefined);
      if (problem === FULL) this.meter?.count("full", now);
      if (problem) send(ws, { type: "error", message: problem, id: msg.id, op: msg.type, phase: round.kind, version }, data);
      if (version === this.state.version) this.push(ws, viewer, now);
    }, msg.type === "ping" && !login);
  }

  private disconnect(ws: WebSocket, viewer: Viewer, now: number, lost: boolean) {
    const others = this.ctx.getWebSockets().filter(peer => peer !== ws && peer.readyState === WebSocket.OPEN)
      .map(peer => attached(peer).viewer);
    if (!others.some(other => other && samePage(viewer, other))) {
      // Neither a broken connection nor a delayed idle alarm is a heartbeat.
      disconnected(this.state, viewer, now, !lost && !others.some(other => other?.owner));
    }
  }

  private retrySocket(ws: WebSocket) {
    const { viewer } = attached(ws);
    // Mark the old connection closed before telling the remaining players
    // its seat is no longer ready. That broadcast includes the roster.
    close(ws, LIVE_RETRY, "retry");
    if (viewer) this.leaveSocket(ws, viewer, Date.now(), true);
  }

  webSocketClose(ws: WebSocket, code = 1006, _reason = "", wasClean = true) {
    if (this.deleted) return;
    const { viewer, expires } = attached(ws);
    if (!viewer) return;
    const now = Date.now();
    const lost = !wasClean || ![1000, 1001, 1005].includes(code) || now >= expires;
    if (lost && !this.pause && !(viewer.session && now >= viewer.session.expires) &&
        ![1008, 4001, 4002, 4003, 4004, LIVE_RETRY].includes(code)) {
      this.meter?.cut(ws, viewer, now, expires);
    }
    this.leaveSocket(ws, viewer, now, lost);
  }

  private leaveSocket(ws: WebSocket, viewer: Viewer, now: number, lost: boolean) {
    const leave = () => this.disconnect(ws, viewer, now, lost);
    if (this.pause) {
      leave();
      this.ctx.storage.kv.put("state", this.state);
      return;
    }
    this.run(now, leave, true);
  }

  webSocketError(ws: WebSocket) {
    this.webSocketClose(ws);
    // A later close can arrive after hibernation, when the in-memory
    // duplicate guard no longer exists. Retire this failed connection.
    if (this.meter && !this.deleted) {
      try { ws.serializeAttachment({ expires: 0, since: 0, messages: 0, pings: 0 } satisfies Connection); }
      catch { /* Some runtimes have already detached the socket. */ }
    }
  }

  alarm() {
    // Re-read the current state inside the same gate as deletion and D1
    // reconciliation. A queued alarm must never restore an obsolete pause.
    return this.ctx.blockConcurrencyWhile(async () => {
      if (this.deleted) return;
      this.scheduled = undefined;
      const now = Date.now();
      const pause = this.pause;
      if (!pause) return this.run(now, () => {});
      if (now >= pause.checkAt) {
        await this.reconcile(pause.operation);
        return;
      }
      await this.ctx.storage.setAlarm(pause.checkAt);
      this.scheduled = pause.checkAt;
    });
  }

  private run<T>(now: number, apply: () => T, heartbeatChanged = false, sample: boolean | (() => boolean) = true): T {
    const before = this.state.version;
    const ownerSeen = this.state.result?.ownerSeen;
    const oldPack = this.pack;
    const { storage } = this.ctx;
    advance(this.state, now, (result, game) => {
      saveRound(storage, result);
      if (game.measuredStart) this.meter?.reveal(game);
    });
    this.meter?.checkReady(this.state, now);
    if (this.revoked.some(s => s.expires <= now)) {
      this.revoked = this.revoked.filter(s => s.expires > now);
      if (this.revoked.length) storage.kv.put("revoked", this.revoked);
      else storage.kv.delete("revoked");
    }
    // Enforce login expiry before any event can trigger a broadcast, even if
    // the alarm for that exact instant has not yet run.
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const data = attached(ws);
      const { viewer, expires } = data;
      if (viewer?.session && (now >= viewer.session.expires || this.revoked.some(s => matches(viewer, s.key)))) {
        this.signOut(ws, viewer, now);
        heartbeatChanged = true;
      } else if (now >= expires) {
        close(ws, 4001, "expired");
        if (viewer) {
          this.meter?.cut(ws, viewer, now, expires);
          this.disconnect(ws, viewer, now, true);
          heartbeatChanged = true;
        }
      } else if (viewer && now >= loginDeadline(data)) {
        close(ws, LIVE_RETRY, "retry");
        this.disconnect(ws, viewer, now, true);
        heartbeatChanged = true;
      }
    }
    if (this.tickets.some(t => t.expires <= now)) {
      this.tickets = this.tickets.filter(t => t.expires > now);
      storage.kv.put("tickets", this.tickets);
    }
    const result = apply();
    this.meter?.checkReady(this.state, now);
    if (!this.state.round && !this.state.result?.reopen) this.endSeries(now);
    if (!this.state.round) this.pack = undefined;
    if (this.pack !== oldPack) {
      if (this.pack) storage.kv.put("pack", this.pack);
      else storage.kv.delete("pack");
      storage.kv.delete("progress");
      this.progress = new Progress();
    }
    const changed = this.state.version !== before;
    if (changed || ownerSeen !== this.state.result?.ownerSeen || (heartbeatChanged && this.state.round?.kind === "lobby")) {
      storage.kv.put("state", this.state);
    }

    let at = Math.min(...this.tickets.map(t => t.expires), ...this.revoked.map(s => s.expires));
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const data = attached(ws);
      const { viewer, expires } = data;
      at = Math.min(at, expires, loginDeadline(data));
      if (changed && viewer) this.push(ws, viewer, now);
    }
    // Publish first. Reading the next pack must not delay the shared reveal.
    this.reopen(now);
    at = Math.min(at, nextDeadline(this.state));
    if (at !== this.scheduled) {
      this.scheduled = at;
      this.ctx.waitUntil(Number.isFinite(at) ? storage.setAlarm(at) : storage.deleteAlarm());
    }
    if (this.meter) {
      const permitted = typeof sample === "function" ? sample() : sample;
      if (permitted && !(result instanceof Response && [401, 403].includes(result.status))) {
        this.meter.sample(this.state, now);
      }
      this.meter.flush(now);
    }
    return result;
  }

  private endSeries(now: number) {
    this.meter?.close(this.state, now);
    delete this.state.interruptedSeries;
  }

  private reopen(now: number) {
    const result = this.state.result;
    if (!result?.reopen || this.state.round || (result.retry && now < result.retry.at)) return;
    const attempts = (result.retry?.attempts ?? 0) + 1;
    if (attempts > 4) {
      result.reopen = false;
      delete result.retry;
      this.endSeries(now);
      this.state.version++;
      this.ctx.storage.kv.put("state", this.state);
      for (const ws of this.ctx.getWebSockets()) {
        const viewer = attached(ws).viewer;
        if (viewer) this.push(ws, viewer, now);
      }
      return;
    }
    // Persist a watchdog before starting the read. A restart, a slow read and
    // an ordinary exception all share the same bounded retry budget.
    const request = result.retry = { at: now + 10_000, attempts };
    const { kv } = this.ctx.storage;
    kv.put("state", this.state);
    const room = kv.get<string>("room")!;
    this.ctx.waitUntil(readPack(this.env.DB, room, result.packId).catch(() => undefined).then(source => {
      if (this.deleted || this.pause || this.state.result?.retry !== request) return;
      const opened = Date.now();
      this.run(opened, () => {
        if (this.state.result !== result || !result.reopen || this.state.round) return;
        if (source === undefined && attempts < 4) {
          request.at = opened + 1000 * 2 ** (attempts - 1);
          kv.put("state", this.state);
          return;
        }
        result.reopen = false;
        delete result.retry;
        if (source) {
          const ownerSeen = Math.max(result.revealedAt, result.ownerSeen ?? 0);
          const pack = freezePack(source, opened);
          if (!openLobby(this.state, pack, opened, { ownerSeen, saveHistory: result.saveHistory })) {
            this.pack = pack;
            advance(this.state, opened);
            return;
          }
        }
        // Inactive / removed packs are a final answer. The result remains.
        this.state.version++;
      });
    }));
  }
}
