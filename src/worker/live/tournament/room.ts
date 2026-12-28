import { LIVE_HEARTBEAT } from "../../../shared/room-live";
import type { LiveReply } from "../../../shared/tournament/live";
import type { Identity, Recipient, Scope, Snapshot, TournamentRecords } from "../../tournament/ports";
import { Admission, type Permission } from "./admission";
import { TournamentProgress } from "./progress";
import { Connections, controlTransferred } from "./connections";
import { within, type Lease } from "./lease";
import { Lobby, connected, directorOf, loginError, loginOf, recipient, sameScope, target,
  type Actor, type Holder, type Restore } from "./lobby";
import { closed, deny, ok, pending, type Command, type RequestData } from "./protocol";

type ControlRequest = Extract<Command, { action: "open" | "open-status" | "takeover" | "takeover-status" }>;
type Takeover = Extract<Command, { action: "takeover" | "takeover-status" }>;

export class Room implements Permission {
  readonly lobby: Lobby;
  readonly sockets: Connections;
  private admission: Admission;
  private sequence = 0;
  private readonly clock: { opened: number; epoch: number };
  private timer?: ReturnType<typeof setTimeout>;
  private nextWake = Infinity;
  private deadline = 0;
  private revoked = new Set<string>();
  private maintenance?: Promise<void>;
  readonly progress = new TournamentProgress(this);
  stopped = false;

  constructor(readonly scope: Scope, readonly records: TournamentRecords,
    private lease: Lease, public snapshot: Snapshot, holder: Holder, invite: string, verifier: string | undefined,
    private finish: (reason: "ended" | "quota" | "lost") => void) {
    this.clock = { opened: Date.now(), epoch: snapshot.now };
    this.lobby = new Lobby(scope, snapshot.ownerId, holder, snapshot, invite);
    this.sockets = new Connections(this);
    this.admission = new Admission(this.lobby, this, verifier);
    this.schedule(0);
  }

  get beforeStart() { return this.progress.signup; }
  get available() { return !this.stopped && this.lease.available; }
  changed() { this.sockets.changed(); }

  // Keep a single browser clock from the first lobby ping through the last
  // result. A delayed start reply cannot move the signal into the past.
  serverTime(at: number) { return this.clock.epoch + (at - this.clock.opened); }
  now() { return this.serverTime(Date.now()); }

  view(actor: Actor, closesAt: number) {
    return this.progress.view(actor, this.lobby.view(actor, closesAt));
  }

  stop(reason: "ended" | "quota" | "lost" = "ended") {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    this.progress.dispose();
    this.sockets.close();
    this.finish(reason);
  }

  revoke(loginKey: string) {
    this.revoked.add(loginKey);
    this.admission.prune(loginKey);
    for (const actor of this.lobby.actors()) {
      if (loginOf(actor)?.session.key === loginKey) this.sockets.drop(actor, "signed-out");
    }
  }

  schedule(delay = LIVE_HEARTBEAT) {
    if (this.stopped) return;
    const now = Date.now();
    let at = now + delay;
    if (this.deadline > now) at = Math.min(at, this.deadline);
    for (const actor of this.lobby.actors()) {
      if (actor.socket) at = Math.min(at, actor.seenUntil);
      else if (this.beforeStart && actor.kind === "player" && actor.releaseAt !== undefined) at = Math.min(at, actor.releaseAt);
    }
    if (this.nextWake <= at) return;
    clearTimeout(this.timer);
    this.nextWake = at;
    this.timer = setTimeout(() => {
      this.nextWake = Infinity;
      this.sockets.expire();
      // Keep the next socket deadline armed even if the maintenance read
      // or quota check takes longer than the remaining heartbeat window.
      this.schedule();
      void this.check();
    }, Math.max(0, at - now));
  }

  check() {
    if (!this.maintenance) {
      this.maintenance = this.poll().finally(() => { this.maintenance = undefined; this.schedule(); });
    }
    return this.maintenance;
  }

  private async poll() {
    if (this.stopped) return;
    this.admission.prune();
    const sent = Date.now();
    const info = await within(this.records.inspect(this.scope));
    if (this.stopped) return;
    if (info?.status === "denied" || info?.status === "ok" && info.phase === "closed") return this.stop();
    if (info?.status !== "ok") {
      // Quota expiry must still stop the room while D1 is unreachable.
      await this.lease.check(this.snapshot);
      if (this.lease.expired) this.stop("quota");
      return;
    }
    if (info.remainingMs <= 0) {
      const result = await within(this.records.close({ ...this.scope, reason: "deadline" }));
      if (result?.status === "ok") this.stop();
      return;
    }
    this.update(info, sent);
    const { holder } = this.lobby;
    if (holder.controlGeneration < this.snapshot.controlGeneration && (holder.socket || holder.ticket)) {
      this.sockets.dropDenied(holder, this.snapshot.heldControlGeneration);
    }
    await this.lease.check(this.snapshot);
    if (this.lease.expired) return this.stop("quota");
    this.progress.recover();
    if (this.lobby.actors().some(connected)) this.changed();
  }

  update(info: Snapshot, sent: number) {
    const current = this.snapshot;
    // A failed publication changes the choice and absence deadline without
    // advancing progressSeq. An older poll may still be in flight.
    if (info.progressSeq < current.progressSeq || info.controlGeneration < current.controlGeneration ||
      info.attempt < current.attempt || info.choice < current.choice ||
      info.controlGeneration === current.controlGeneration && info.presenceSeq < current.presenceSeq ||
      info.progressSeq === current.progressSeq && current.absentAt !== null &&
        (info.absentAt === null || info.absentAt < current.absentAt)) return;
    this.snapshot = info;
    this.deadline = sent + info.remainingMs;
    for (const actor of this.lobby.actors()) {
      const login = loginOf(actor);
      if (login && (actor.socket || actor.ticket)) {
        const until = sent + (login.session.expires - info.now);
        if (login.session.expires <= info.now) this.revoke(login.session.key);
        else if (until <= Date.now()) this.schedule(100);
        else this.deadline = Math.min(this.deadline, until);
      }
    }
    this.schedule();
  }

  // Authorization is per HTTP reply / socket frame, never cached. Measure
  // remaining time from the start of the query, not when the reply arrives.
  async grant(targets: Recipient[], timeout = 3000) {
    if (!this.available) return;
    const sequence = ++this.sequence;
    const sent = Date.now();
    const result = await within(this.records.authorize({ ...this.scope, targets, sequence }), timeout);
    if (result?.status === "denied") this.schedule(0);
    if (result?.status !== "ok" || result.sequence !== sequence) return;
    const valid = () => this.available && Date.now() - sent < result.remainingMs;
    const allowed = ({ id, session }: Recipient) => result.allowed.includes(id) &&
      (!session || !this.revoked.has(session.key));
    // A positive read whose transit time used up the conservative lifetime
    // grants nothing, but is not evidence of a definitive logout either.
    const fresh = (who: Recipient) => valid() && (!allowed(who) || !who.session ||
      Date.now() - sent < who.session.expires - result.now);
    const ttl = Math.min(result.remainingMs, ...targets.flatMap(t =>
      t.session && result.allowed.includes(t.id) ? [t.session.expires - result.now] : []));
    const left = ttl - (Date.now() - sent);
    if (left > 0 && left < LIVE_HEARTBEAT) this.schedule(left);
    const now = this.now();
    return { now, closesAt: now + result.remainingMs - (Date.now() - sent), fresh, allowed,
      heldControlGeneration: result.heldControlGeneration };
  }

  async authorize(who: Recipient, work: (now: number) => LiveReply) {
    const grant = await this.grant([who]);
    if (this.stopped) return closed;
    if (!grant?.fresh(who)) return pending();
    if (!grant.allowed(who)) {
      const replaced = who.role === "director" && controlTransferred(who.controlGeneration, grant.heldControlGeneration);
      return deny(replaced ? "replaced" : "login-required");
    }
    this.sockets.expire();
    return work(grant.now);
  }

  async register(identity: Identity) {
    if (this.revoked.has(identity.session.key)) return deny("login-required");
    const result = await within(this.records.register({ ...this.scope, ...identity }));
    if (this.stopped) return closed;
    if (result?.status === "denied") return deny("login-required");
    if (result?.status !== "ok") return pending();
  }

  async inspect(work: () => LiveReply) {
    const sent = Date.now();
    const result = await within(this.records.inspect(this.scope));
    if (this.stopped || result?.status === "denied") return closed;
    if (result?.status !== "ok" || !this.available) return pending();
    if (result.phase !== "lobby" || !result.remainingMs) return closed;
    return Date.now() - sent < result.remainingMs ? work() : pending();
  }

  ping(actor: Actor, socket: WebSocket, sent: number, received: number) {
    if (actor.kind === "director" && this.snapshot.absentAt !== null) {
      void this.heartbeat(actor, socket, sent, received, ++actor.pingSequence, this.snapshot.progressSeq, true);
      return;
    }
    const who = target(actor);
    void this.grant([who]).then(grant => {
      if (actor.socket !== socket || !grant?.fresh(who)) return;
      if (!grant.allowed(who)) return this.sockets.dropDenied(actor, grant.heldControlGeneration);
      this.sockets.expire();
      this.sockets.pong(actor, socket, sent, received, grant.now);
    });
  }

  private async heartbeat(holder: Holder, socket: WebSocket, sent: number, received: number,
    sequence: number, progressSeq: number, retry: boolean) {
    const current = () => this.available && holder === this.lobby.holder && connected(holder) && holder.socket === socket &&
      !this.revoked.has(holder.session.key) && this.snapshot.progressSeq === progressSeq;
    if (!current()) return;
    const started = Date.now();
    const info = await within(this.records.heartbeat({
      ...this.scope, ...directorOf(holder), progressSeq, sequence,
    }), 2200);
    if (!current()) return;
    if (info?.status === "ok") {
      this.update(info, started);
      if (current() && Date.now() - started < Math.min(info.remainingMs, holder.session.expires - info.now)) {
        this.sockets.pong(holder, socket, sent, received, this.now());
      }
    } else if (info?.status === "denied") {
      this.schedule(0);
    } else if (retry && sequence === holder.pingSequence) {
      void this.heartbeat(holder, socket, sent, received, sequence, progressSeq, false);
    }
  }

  opened(cmd: ControlRequest, identity: Identity | null) {
    const { holder } = this.lobby;
    if (cmd.action === "open-status" && this.scope.generation !== cmd.generation + 1) return deny("changed");
    if (cmd.action === "open" && (this.scope.generation !== cmd.generation + 1 ||
      holder.opening?.matchVersion !== cmd.matchVersion || holder.opening.tournamentVersion !== cmd.tournamentVersion ||
      holder.opening.verifier !== cmd.passcode)) return deny("conflict");
    if (cmd.matchId !== this.scope.matchId || holder.operationId !== cmd.operationId ||
      holder.proofHash !== cmd.controlProof || holder.source !== (cmd.action.startsWith("open") ? "open" : "takeover") ||
      ("controlGeneration" in cmd && holder.controlGeneration !== cmd.controlGeneration + 1)) return deny("replaced");
    return loginError(holder, identity) ?? this.authorize(target(holder), () => holder === this.lobby.holder ?
      { status: "opened", ...this.scope, controlGeneration: holder.controlGeneration } : deny("replaced"));
  }

  private async takeover(cmd: Takeover, identity: Identity | null) {
    if (!identity || identity.userId !== this.lobby.ownerId) return deny("login-required");
    if (this.lobby.holder.operationId === cmd.operationId) return this.opened(cmd, identity);
    const request = { ...this.scope, ...identity, operationId: cmd.operationId,
      controlGeneration: cmd.controlGeneration, proofHash: cmd.controlProof };
    const sent = Date.now();
    const info = await within(cmd.action === "takeover" ?
      this.records.takeover(request) : this.records.fenceTakeover(request));
    if (this.stopped) return closed;
    if (info?.status === "denied") return deny("changed");
    if (info?.status !== "ok") return pending();
    if (info.controlGeneration !== cmd.controlGeneration + 1) return deny("changed");
    this.update(info, sent);
    const next: Holder = { kind: "director", source: "takeover", ...identity, operationId: cmd.operationId,
      proofHash: cmd.controlProof, controlGeneration: info.controlGeneration,
      confirmed: false, seenUntil: 0, pingSequence: info.presenceSeq };
    return this.authorize(target(next), () => {
      if (this.lobby.holder.controlGeneration >= next.controlGeneration) return deny("replaced");
      this.sockets.drop(this.lobby.holder, "replaced");
      this.lobby.holder = next;
      this.changed();
      return { status: "opened", ...this.scope, controlGeneration: next.controlGeneration };
    });
  }

  private async restore(cmd: Restore, identity: Identity | null) {
    const player = this.lobby.recovery(cmd);
    if ("status" in player) return player;
    const err = loginError(player.login, identity, false);
    if (err) return err;
    const login = player.login ? identity : null;
    if (login) {
      const failure = await this.register(login);
      if (failure) return failure;
    }
    return this.authorize(recipient(login, "return"), () => {
      const current = this.lobby.recovery(cmd);
      if ("status" in current) return current;
      if (player !== current) return deny();
      if (player.socket && !connected(player)) this.sockets.drop(player, "replaced");
      const result = this.lobby.restore(player, cmd, login, this.beforeStart);
      if (result.status === "seated") this.changed();
      return result;
    });
  }

  async run({ command: cmd, identity }: RequestData): Promise<LiveReply> {
    this.sockets.expire();
    if (this.stopped) return closed;
    if (!this.available) return pending();
    if (cmd.action === "open" || cmd.action === "open-status") return this.opened(cmd, identity);
    if ("generation" in cmd && !sameScope(this.scope, cmd)) return closed;
    if (cmd.action === "takeover" || cmd.action === "takeover-status") return this.takeover(cmd, identity);
    if (cmd.action === "return" || cmd.action === "return-status") return this.restore(cmd, identity);
    if (cmd.action === "self" || cmd.action === "invite" || cmd.action === "info" || cmd.action === "apply" ||
      cmd.action === "apply-status" || cmd.action === "exchange" || cmd.action === "exchange-status") {
      return this.beforeStart ? this.admission.run(cmd, identity) : deny("expired");
    }
    if (!("role" in cmd) || cmd.action === "scores" || cmd.action === "withdraw") return deny();
    const actor = this.lobby.resolve(cmd);
    if (!actor) return deny("replaced");
    const error = loginError(loginOf(actor), identity);
    if (error) return error;
    const result = await this.authorize(target(actor), () => {
      if (this.lobby.resolve(cmd) !== actor) return deny("replaced");
      if (cmd.action === "ticket") {
        if (cmd.role === "player" && actor.kind === "player" && !this.beforeStart &&
          actor.inputProof && actor.inputProof !== cmd.inputProof) return deny("replaced");
        return this.sockets.ticket(actor);
      }
      if (actor.kind === "director") {
        const unavailable = this.lobby.directorUnavailable(actor);
        if (unavailable) return unavailable;
      } else if (!connected(actor)) {
        // The seat is still theirs. A stale click during a brief socket
        // outage must not tell the browser to discard its return proof.
        return pending();
      }
      if ("operationId" in cmd) return ok;
      if (cmd.action === "decline") return actor.kind === "player" ? this.progress.answer(actor,cmd) : deny();
      if (!this.beforeStart) {
        if (cmd.action === "confirm" && actor.kind === "player" && this.progress.race?.waiting(actor)) {
          const response = this.lobby.confirm(actor, cmd);
          this.changed();
          return response;
        }
        if (cmd.action === "confirm" && actor.kind === "player") return this.progress.answer(actor,cmd);
        return deny("expired");
      }
      if (cmd.action === "confirm") {
        const response = this.lobby.confirm(actor, cmd);
        this.changed();
        return response;
      }
      if (cmd.action === "remove" && this.lobby.revision !== cmd.revision) return deny("changed");
      const player = cmd.action === "remove" ? this.lobby.players.find(p => p.number === cmd.seatNumber) : actor;
      if (!player || player.kind !== "player") return deny("changed");
      this.sockets.drop(player, "replaced");
      const response = this.lobby.remove(player);
      this.admission.prune();
      this.changed();
      return response;
    });
    if (result.status !== "ok" || actor.kind !== "director" || !("operationId" in cmd)) return result;
    const decision = await this.progress.manual(cmd, actor);
    if (decision.status !== "ok") return decision;
    return this.authorize(target(actor), () => this.lobby.directorUnavailable(actor) ?? ok);
  }
}
