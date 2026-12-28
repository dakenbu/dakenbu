import type { LiveDown, LiveReply } from "../../../shared/tournament/live";
import type { Identity } from "../../tournament/ports";
import { connected, loginError, loginOf, RECONNECT_MS, target, type Actor } from "./lobby";
import { deny, liveUp, ok, reply, closed } from "./protocol";
import type { Room } from "./room";

type Stop = "replaced" | "signed-out" | "closed";
const stop = (socket: WebSocket, type?: Stop) => {
  try {
    if (type) socket.send(JSON.stringify({ type }));
    socket.close(1000);
  } catch { /* Already gone. */ }
};

// Logout and expiry also advance the generation, leaving the role empty.
export function controlTransferred(previous: number | undefined, held: number | null) {
  return previous !== undefined && held !== null && held > previous;
}

export class Connections {
  private waiting = new Set<WebSocket>();
  private revision = 0;
  private sequence = 0;
  private refresh?: ReturnType<typeof setTimeout>;

  constructor(private room: Room) {}

  ticket(actor: Actor): LiveReply {
    if (connected(actor)) return { status: "pending", retryMs: Math.max(200, actor.seenUntil - Date.now()) };
    const token = crypto.randomUUID();
    actor.ticket = { token, until: Date.now() + 10_000 };
    return { status: "ticket", ticket: token };
  }

  accept(identity: Identity | null) {
    if (this.waiting.size >= 32) return reply(deny("throttled"));
    if (this.room.stopped) return reply(closed);
    const { 0: client, 1: socket } = new WebSocketPair();
    socket.accept();
    this.waiting.add(socket);
    let actor: Actor | undefined;
    const until = Date.now() + 5000;
    const timer = setTimeout(() => {
      if (this.waiting.delete(socket)) stop(socket);
    }, 5000);
    const ended = () => {
      clearTimeout(timer);
      this.waiting.delete(socket);
      if (actor?.socket === socket) this.drop(actor);
    };
    socket.addEventListener("close", ended);
    socket.addEventListener("error", ended);
    let window = Date.now(), messages = 0, authenticating = false;
    socket.addEventListener("message", event => {
      const now = Date.now();
      if (now - window >= 5000) { window = now; messages = 0; }
      if (++messages > 12 || typeof event.data !== "string" || event.data.length > 512) {
        stop(socket);
        ended();
        return;
      }
      let raw: unknown;
      try { raw = JSON.parse(event.data); } catch { raw = null; }
      const parsed = liveUp.safeParse(raw);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.type === "auth" && !actor && !authenticating && this.waiting.has(socket)) {
        authenticating = true;
        const found = this.room.lobby.actors().find(x => x.ticket?.token === message.ticket);
        if (!found || !found.ticket || found.ticket.until <= now || loginError(loginOf(found), identity)) {
          ended();
          return stop(socket);
        }
        found.ticket = undefined;
        const version = found.kind === "player" ? found.version : found.controlGeneration;
        void this.room.authorize(target(found), () => {
          if (!this.waiting.delete(socket) || until <= Date.now() || !this.room.lobby.accepts(found) ||
            connected(found) || version !== (found.kind === "player" ? found.version : found.controlGeneration)) return deny();
          clearTimeout(timer);
          if (found.socket) this.drop(found, "replaced");
          this.room.progress.cutoff();
          actor = found;
          found.socket = socket;
          if (found.kind === "player") {
            found.connectedAt = Date.now();
            found.releaseAt = undefined;
          }
          found.seenUntil = Date.now() + RECONNECT_MS;
          this.room.lobby.connectionVersion++;
          this.changed();
          return ok;
        }).then(result => {
          if (result.status !== "ok") {
            ended();
            stop(socket, result.status === "closed" ? "closed" : undefined);
          }
        });
        return;
      }
      if (!actor || actor.socket !== socket || !connected(actor)) return;
      if (message.type === "sync") this.changed();
      if (message.type === "sample" || message.type === "focus") {
        const sender = actor;
        void this.room.authorize(target(sender), () => {
          if (sender.socket === socket && this.room.lobby.accepts(sender) && connected(sender)) {
            this.room.progress.race?.update(sender, message, now);
          }
          return ok;
        });
      }
      if (message.type === "ping") this.room.ping(actor, socket, message.sent, now);
    });
    return new Response(null, { status: 101, webSocket: client });
  }

  pong(actor: Actor, socket: WebSocket, sent: number, receivedAt: number, now: number) {
    if (actor.socket !== socket || !connected(actor)) return;
    actor.seenUntil = Math.max(actor.seenUntil, receivedAt + RECONNECT_MS);
    this.send(actor, { type: "pong", sent, now });
  }

  private send(actor: Actor, frame: LiveDown) {
    try { actor.socket?.send(JSON.stringify(frame)); }
    catch { this.drop(actor); }
  }

  dropDenied(actor: Actor, heldControlGeneration: number | null) {
    const replaced = actor.kind === "director" && controlTransferred(actor.controlGeneration, heldControlGeneration);
    this.drop(actor, replaced ? "replaced" : "signed-out");
  }

  drop(actor: Actor, type?: Stop) {
    if (!this.room.stopped) this.room.progress.cutoff();
    const socket = actor.socket;
    if (socket && actor.kind === "player" && this.room.progress.lobby && !this.room.stopped) {
      // Silence is detected at its original deadline even if a wake-up was
      // late. Repeated revocations cannot restart the reconnection window.
      actor.releaseAt = Math.min(actor.seenUntil, Date.now()) + RECONNECT_MS;
    }
    actor.socket = undefined;
    actor.seenUntil = 0;
    if (type) actor.ticket = undefined;
    // A pending start can still resolve either way. Reconfirm after a
    // disconnect if it fails, but keep the original input if it succeeded.
    if (this.room.progress.lobby) actor.confirmed = false;
    if (this.room.beforeStart && actor.kind === "player") actor.inputProof = undefined;
    if (socket) {
      stop(socket, type);
      this.room.lobby.connectionVersion++;
      void this.room.progress.disconnected(this.room.lobby.connectionVersion);
      this.changed();
    }
  }

  expire() {
    for (const actor of this.room.lobby.actors()) {
      if (actor.socket && !connected(actor)) this.drop(actor);
      if (this.room.beforeStart && actor.kind === "player" && !actor.socket &&
        actor.releaseAt !== undefined && actor.releaseAt <= Date.now()) {
        actor.ticket = undefined;
        this.room.lobby.remove(actor);
        this.changed();
      }
    }
  }

  close() {
    clearTimeout(this.refresh);
    for (const actor of this.room.lobby.actors()) this.drop(actor, "closed");
    for (const socket of this.waiting) stop(socket, "closed");
    this.waiting.clear();
  }

  // A newer state supersedes all pending sends. Batch only the authorization
  // query. Serialize each view for its own audience, with no intervening await.
  changed(delay = 0) {
    if (this.room.stopped) return;
    this.revision++;
    clearTimeout(this.refresh);
    this.refresh = setTimeout(() => { void this.broadcast(this.revision); }, delay);
    this.room.schedule();
  }

  private async broadcast(revision: number) {
    this.expire();
    const recipients = this.room.lobby.actors().filter(connected).map(actor =>
      ({ actor, socket: actor.socket!, who: target(actor) }));
    if (!recipients.length || revision !== this.revision || this.room.stopped) return;
    const grant = await this.room.grant(recipients.map(r => r.who), 500);
    if (this.room.stopped || revision !== this.revision) return;
    if (!grant) return this.changed(500);
    // Avoid showing a participant as connected after this very batch has
    // established that their login is no longer valid.
    for (const { actor, socket, who } of recipients) {
      if (actor.socket === socket && grant.fresh(who) && !grant.allowed(who)) {
        this.dropDenied(actor, grant.heldControlGeneration);
      }
    }
    if (revision !== this.revision) return;
    const sequence = ++this.sequence;
    let retry = false;
    for (const { actor, socket, who } of recipients) {
      if (revision !== this.revision || actor.socket !== socket || !connected(actor) || !this.room.lobby.accepts(actor)) continue;
      if (!grant.fresh(who)) { retry = true; continue; }
      if (!grant.allowed(who)) {
        this.dropDenied(actor, grant.heldControlGeneration);
        continue;
      }
      this.send(actor, { type: "state", sequence, now: grant.now, view: this.room.view(actor, grant.closesAt) });
    }
    if (retry && revision === this.revision) this.changed(500);
  }
}
