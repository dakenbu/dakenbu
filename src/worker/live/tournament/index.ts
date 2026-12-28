import { DurableObject } from "cloudflare:workers";
import type { LiveReply } from "../../../shared/tournament/live";
import type { AppBindings } from "../../lib/env";
import { tournamentRecords } from "../../tournament";
import type { Identity, Scope, TournamentNotice, TournamentRecords } from "../../tournament/ports";
import { ForcedClosure } from "./closure";
import { release, within, type LeaseScope } from "./lease";
import { sameScope } from "./lobby";
import { OpeningAttempt } from "./opening";
import { ARRIVAL, closed, deny, pending, reply, type Arrival, type RequestData } from "./protocol";
import { Room } from "./room";

export class TournamentLive extends DurableObject<AppBindings> {
  private records: TournamentRecords;
  private journal: ForcedClosure;
  private room?: Room;
  private opening?: OpeningAttempt;
  private recovery?: ReturnType<typeof setTimeout>;
  private erased = false;
  private tail: Promise<unknown> = Promise.resolve();
  private queued = 0;

  constructor(ctx: DurableObjectState, env: AppBindings) {
    super(ctx, env);
    this.records = tournamentRecords(env.DB);
    this.journal = new ForcedClosure(ctx, this.records, ctx.id.name!);
  }

  // Serialize control and roster decisions only. Revocation, the clock and
  // per-recipient delivery checks must be able to overtake slow D1 requests.
  private serial<T>(run: () => Promise<T>) {
    this.queued++;
    const work = this.tail.then(run, run);
    this.tail = work.then(() => { this.queued--; }, () => { this.queued--; });
    return work;
  }

  private free(scope: LeaseScope, pendingReservation = false) {
    this.ctx.waitUntil(release(this.ctx.exports, scope, pendingReservation));
  }

  private async advance(attempt: OpeningAttempt) {
    if (this.erased || this.opening !== attempt) return closed;
    clearTimeout(this.recovery);
    const result = await attempt.advance();
    if (this.erased || this.opening !== attempt) return closed;
    if (attempt.finished) this.opening = undefined;
    else this.recovery = setTimeout(() => {
      if (attempt === this.opening) void this.serial(() => this.advance(attempt));
    }, 5000);
    if ("status" in result) {
      if (attempt.finished && attempt.releaseOnFailure) this.free(attempt.scope, true);
      return result;
    }
    const room = new Room(attempt.scope, this.records, result.lease, result.snapshot, result.holder,
      result.invite, result.verifier, reason => {
        if (room === this.room) this.room = undefined;
        if (reason !== "ended" && !this.erased) this.ctx.waitUntil(this.force(room.scope, reason));
        else this.free(room.scope);
      });
    this.room = room;
    return room;
  }

  private async lookup(cmd: Extract<RequestData["command"], { action: "open-status" }>,
    identity: Identity): Promise<LiveReply> {
    const scope = { tournamentId: cmd.tournamentId, matchId: cmd.matchId, generation: cmd.generation + 1 };
    const info = await within(this.records.fenceOpening({ ...scope, ...identity,
      operationId: cmd.operationId, proofHash: cmd.controlProof }));
    if (this.erased) return closed;
    if (info?.status === "denied") return deny("changed");
    if (info?.status !== "ok") return pending();
    // An earlier instance disappeared with the invitation and quota lease.
    // Only cancel a matching reservation. Never rebuild a confirmed room.
    if (info.phase === "opening") {
      const cancelled = await within(this.records.cancel({ ...scope, operationId: cmd.operationId }));
      if (cancelled?.status !== "ok") return pending();
      this.free(scope, true);
      return deny("changed");
    }
    if (info.phase !== "closed") {
      const reason = await this.journal.reason(scope.generation) ?? "lost";
      this.ctx.waitUntil(this.force(scope, reason));
    }
    return closed;
  }

  private async handle(data: RequestData): Promise<LiveReply> {
    const { command: cmd, identity } = data;
    if (this.erased) return closed;
    if (cmd.action === "open-status" && this.room?.scope.generation !== cmd.generation + 1 &&
      this.opening?.scope.generation !== cmd.generation + 1) {
      return identity ? this.lookup(cmd, identity) : deny("login-required");
    }
    if (this.room) return this.room.run(data);
    if (cmd.action !== "open" && cmd.action !== "open-status") return this.opening ? pending() : closed;
    if (!identity) return deny("login-required");
    if (!this.opening) {
      if (cmd.action !== "open" || !data.bucket) return closed;
      this.opening = new OpeningAttempt(this.ctx.exports, this.records, cmd, identity, data.bucket);
    }
    if (!this.opening.matches(cmd, identity)) {
      // A reservation with a lost reply may still fail without consuming
      // the generation. Do not report another request as settled yet.
      return cmd.action === "open-status" ? pending() : deny("conflict");
    }
    const result = await this.advance(this.opening);
    return result instanceof Room ? result.opened(cmd, identity) : result;
  }

  private async notice(notice: TournamentNotice) {
    if (notice.tournamentId !== this.ctx.id.name) return new Response(null, { status: 400 });
    if (notice.kind === "revoke") {
      if (this.room?.scope.generation === notice.generation) this.room.revoke(notice.loginKey);
    } else {
      this.erased = true;
      clearTimeout(this.recovery);
      const current = this.room?.scope ?? this.opening?.scope;
      const reserving = !!this.opening;
      if (this.opening) this.opening.finished = true;
      this.opening = undefined;
      this.room?.stop();
      const erased = await this.journal.erase();
      const released = await release(this.ctx.exports, current ?? notice, reserving);
      if (!erased || !released) return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 204 });
  }

  private async force(scope: Scope, reason: "quota" | "lost") {
    if (this.erased) return;
    await this.journal.record(scope.generation, reason);
    await this.journal.retry();
  }

  private async status(scope: Scope) {
    if (scope.tournamentId !== this.ctx.id.name) return "unknown";
    if (this.erased) return "missing";
    if (this.opening?.scope.generation === scope.generation) return "unknown";
    if (this.room?.scope.generation === scope.generation) {
      if (!sameScope(this.room.scope, scope)) return "unknown";
      const room = this.room;
      await room.check();
      if (!room.stopped) return room.available ? "active" : "unknown";
    }
    const info = await within(this.records.inspect(scope));
    if (!info || info.status === "unknown") return "unknown";
    if (info.status === "ok" && info.phase === "opening") return "unknown";
    if (info.status === "ok" && info.phase !== "closed") {
      if (this.room && sameScope(this.room.scope, scope)) return "active";
      if (this.opening && sameScope(this.opening.scope, scope)) return "unknown";
      const reason = await this.journal.reason(scope.generation) ?? "lost";
      await this.force(scope, reason);
      if (reason === "quota") return "quota";
    } else this.free(scope);
    return "missing";
  }

  async alarm() { await this.journal.retry(); }

  async fetch(request: Request): Promise<Response> {
    const arrived = Date.now();
    const path = new URL(request.url).pathname;
    if (path === "/socket" && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const header = request.headers.get("X-Live-Identity");
      const identity: Identity | null = header ? JSON.parse(decodeURIComponent(header)) : null;
      return this.room?.sockets.accept(identity) ?? reply(closed);
    }
    if (request.method !== "POST") return new Response(null, { status: 405 });
    if (path === "/notice") return this.notice(await request.json<TournamentNotice>());
    if (path === "/status") return Response.json({ state: await this.status(await request.json<Scope>()) });
    if (path !== "/command") return new Response(null, { status: 404 });
    const arrival = request.headers.get(ARRIVAL);
    if (arrival) {
      const marker = JSON.parse(arrival) as Arrival;
      const round = this.room?.progress.inputRound(marker.roundId);
      if (!round) return reply(this.room ? deny("changed") : closed);
      const claim = round.pin(marker, arrived);
      const body = await request.json<RequestData>().catch(() => null);
      if (!body || (body.command.action !== "scores" && body.command.action !== "withdraw")) {
        if (claim) round.discard(claim);
        return reply(deny());
      }
      const receipt = round.submit(body.command, body.identity, arrived, claim);
      if (body.command.action === "scores") body.command.wordLogs.length = 0;
      return reply(await receipt);
    }
    if (this.queued >= 64) return reply(deny("throttled"));
    const data = await request.json<RequestData>();
    return this.serial(async () => reply(await this.handle(data)));
  }
}
