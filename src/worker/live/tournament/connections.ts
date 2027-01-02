import { FixedRelayLatency } from "../fixed-relay-latency";
import type { LiveDown, LiveReply } from "../../../shared/tournament/live";
import type { Identity } from "../../tournament/ports";
import { connected, loginError, loginOf, RECONNECT_MS, target, type Actor } from "./lobby";
import { deny, liveUp, ok, reply, closed } from "./protocol";
import type { RelayDelivery } from "./relay";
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

export type PresenceEvidence = { received: number; checkedAt: number; current: () => boolean };

export class Connections {
  private latencies = new WeakMap<WebSocket, FixedRelayLatency>();

  latency(socket: WebSocket) {
    let value = this.latencies.get(socket);
    if (!value) this.latencies.set(socket, value = new FixedRelayLatency());
    return value;
  }

  private waiting = new Set<WebSocket>();
  // Only the transport survives silence during authorization. Track each
  // deadline separately so a completed read cannot extend another one.
  private checks = new WeakMap<WebSocket, {
    pending: Set<{ until: number }>;
    deferred: PresenceEvidence[];
  }>();
  private revision = 0;
  private completed = 0;
  private delivered = new WeakMap<WebSocket, number>();
  private syncRevision = new WeakMap<WebSocket, { revision: number; syncId?: number }>();
  private sequence = 0;
  private refresh?: ReturnType<typeof setTimeout>;

  constructor(private room: Room) {}

  checkPing(actor: Actor, socket: WebSocket, until: number) {
    const handoff = actor.kind === "player" ? this.room.progress.race?.pendingHandoff(actor) : undefined;
    // Keep the original cutoff even after the leg starts, but another
    // approved ping may already have proved presence through that cutoff.
    const check = {
      get until() {
        return handoff !== undefined && actor.seenUntil <= handoff ? Math.min(until, handoff) : until;
      },
    };
    if (check.until <= actor.seenUntil) return;
    // Evidence lives only as long as the overlapping reads. It cannot
    // keep the transport open or authorize any outgoing frame.
    const batch = this.checks.get(socket) ?? { pending: new Set<typeof check>(), deferred: [] };
    batch.pending.add(check);
    this.checks.set(socket, batch);
    return () => {
      batch.pending.delete(check);
      if (!batch.pending.size) this.checks.delete(socket);
      if (Date.now() < check.until) return batch.deferred;
    };
  }

  wakeAt(socket: WebSocket, seenUntil: number, now: number) {
    const pending = this.checks.get(socket)?.pending;
    if (seenUntil > now || !pending) return seenUntil;
    let until = seenUntil;
    for (const check of pending) until = Math.max(until, check.until);
    return until;
  }

  ticket(actor: Actor): LiveReply {
    if (connected(actor)) return { status: "pending", retryMs: Math.max(200, actor.seenUntil - Date.now()) };
    if (actor.socket) this.drop(actor);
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
          // Attendance starts on approval, but silence starts at auth receipt.
          found.seenUntil = now + RECONNECT_MS;
          this.room.lobby.connectionVersion++;
          this.changed();
          return ok;
        }, "presence").then(result => {
          if (result.status !== "ok") {
            ended();
            // A refusal can overtake the first frame on a reconnect.
            const denied = found.kind === "director" && result.status === "denied";
            stop(socket, result.status === "closed" ? "closed" :
              denied && result.reason === "login-required" ? "signed-out" :
              denied && result.reason === "replaced" ? "replaced" : undefined);
          }
        });
        return;
      }
      if (!actor || actor.socket !== socket || !connected(actor)) return;
      if (message.type === "fixed-echo" && actor.kind === "player" && this.room.lobby.fixedDraw) {
        // Reserve the first echo before asynchronous grants can reorder duplicates.
        const settle = this.latencies.get(socket)?.reserve(message.probe, now);
        if (!settle) return;
        const player = actor;
        void this.room.authorize(target(player), () => {
          settle(player.socket === socket && connected(player));
          return ok;
        }).then(reply => {
          // An inconclusive read leaves the received echo available to a
          // later attendance check on this socket. A refusal discards it.
          if (reply.status !== "pending" || player.socket !== socket) settle(false);
        });
      }
      if (actor.kind === "player" && "leg" in message) {
        this.room.progress.fixed?.receive(actor, message, now);
      }
      if (message.type === "sync") {
        this.changed();
        this.syncRevision.set(socket, { revision: this.revision, syncId: message.syncId });
      }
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
    this.room.progress.extendPresence(actor, socket, receivedAt + RECONNECT_MS);
    const fixedProbe = actor.kind === "player" && this.room.lobby.fixedDraw
      ? this.latency(socket).probe(Date.now()) : undefined;
    this.send(actor, { type: "pong", sent, now, fixedProbe });
  }

  send(actor: Actor, frame: LiveDown) {
    if (!actor.socket) return false;
    try {
      actor.socket.send(JSON.stringify(frame));
      return true;
    } catch {
      this.drop(actor);
      return false;
    }
  }

  dropDenied(actor: Actor, heldControlGeneration: number | null) {
    const replaced = actor.kind === "director" && controlTransferred(actor.controlGeneration, heldControlGeneration);
    this.drop(actor, replaced ? "replaced" : "signed-out");
  }

  drop(actor: Actor, type?: Stop) {
    const socket = actor.socket;
    if (!this.room.stopped) this.room.progress.cutoff(socket ? actor : undefined);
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
      this.checks.delete(socket);
      stop(socket, type);
      this.room.lobby.connectionVersion++;
      if (actor.kind === "player") this.room.progress.fixed?.disconnected(actor);
      void this.room.progress.disconnected(this.room.lobby.connectionVersion);
      this.changed();
    }
  }

  expire() {
    for (const actor of this.room.lobby.actors()) {
      const now = Date.now();
      if (actor.socket && this.wakeAt(actor.socket, actor.seenUntil, now) <= now) this.drop(actor);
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

  // A redraw can use the pending check for the same audience and round.
  // Never carry it across a change in what that audience may see.
  private visibility({ phase, game, race, result, pairs, cup, fixedRelay }: ReturnType<Room["view"]>) {
    return JSON.stringify([phase, game?.roundId, !!game?.words, race?.leg,
      race?.watch?.board.leg, race?.watch?.results.length, !!result, !!pairs, !!cup,
      fixedRelay?.id, fixedRelay?.me?.phase, !!fixedRelay?.me?.turn, !!fixedRelay?.watch]);
  }

  changed(delay = 0) {
    if (this.room.stopped) return;
    this.revision++;
    clearTimeout(this.refresh);
    this.refresh = setTimeout(() => { void this.broadcast(this.revision); }, delay);
    this.room.schedule();
  }

  private async broadcast(revision: number) {
    this.expire();
    const { lobby, snapshot } = this.room;
    const roster = lobby.revision, connections = lobby.connectionVersion;
    const recipients = lobby.actors().filter(connected).map(actor => ({
      actor, socket: actor.socket!, who: target(actor), visibility: this.visibility(this.room.view(actor, 0, {})),
      version: actor.kind === "player" ? actor.version : actor.controlGeneration,
    }));
    if (!recipients.length || revision !== this.revision || this.room.stopped) return;
    const grant = await this.room.grant(recipients.map(r => r.who));
    if (this.room.stopped || revision <= this.completed ||
      recipients.every(({ socket }) => this.delivered.get(socket) === this.revision)) return;
    if (!grant) {
      if (revision === this.revision) this.changed(500);
      return;
    }
    const current = this.revision;
    if (snapshot.progressSeq !== this.room.snapshot.progressSeq ||
      snapshot.controlGeneration !== this.room.snapshot.controlGeneration ||
      roster !== lobby.revision || connections !== lobby.connectionVersion ||
      recipients.some(({ actor, socket, who, version }) =>
        actor.socket !== socket || who.id !== target(actor).id ||
        version !== (actor.kind === "player" ? actor.version : actor.controlGeneration) ||
        who.session?.key !== loginOf(actor)?.session.key)) {
      if (revision === current) this.changed();
      return;
    }
    // Avoid showing a participant as connected after this very batch has
    // established that their login is no longer valid.
    for (const { actor, socket, who } of recipients) {
      if (actor.socket === socket && grant.fresh(who) && !grant.allowed(who)) {
        this.dropDenied(actor, grant.heldControlGeneration);
      }
    }
    if (current !== this.revision) return;
    // A newer completed broadcast supersedes any slower read.
    const sequence = ++this.sequence;
    let retry = false;
    for (const { actor, socket, who, visibility } of recipients) {
      if (current !== this.revision || actor.socket !== socket || !connected(actor) || !this.room.lobby.accepts(actor)) continue;
      if (this.delivered.get(socket) === current) continue;
      // Only the requesting socket needs a grant started after its latest sync.
      const sync = this.syncRevision.get(socket);
      if (revision < (sync?.revision ?? 0)) continue;
      if (!grant.fresh(who)) { retry = true; continue; }
      if (!grant.allowed(who)) {
        this.dropDenied(actor, grant.heldControlGeneration);
        continue;
      }
      const delivery: RelayDelivery = {};
      const view = this.room.view(actor, grant.closesAt, delivery);
      if (visibility !== this.visibility(view)) { retry = true; continue; }
      if (this.send(actor, { type: "state", sequence, now: grant.now, view, syncId: sync?.syncId })) {
        this.syncRevision.delete(socket);
        this.delivered.set(socket, current);
        delivery.sent?.();
      }
    }
    // A timely ping can restore a socket without changing connectionVersion.
    // Only the original batch is complete. Its recipients may already have
    // seen the latest revision, but a restored socket needs its own grant.
    this.completed = revision;
    if (retry && revision === this.revision) this.changed(500);
  }
}
