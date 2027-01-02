import { LIVE_AFTER_COLLECTION, LIVE_DURATION, LIVE_GRACE, LIVE_LEAD, TEMP_FINISH_WINDOW, TEMP_START_WINDOW } from "../../../shared/room-live";
import { RELAY_LEAD, relayTiming } from "../../../shared/relay";
import { seriesDeadline } from "../../../shared/series-rules";
import { Cup } from "./cup";
import { canSignalSeries, Series } from "./series";
import { FixedRace } from "./fixed-relay";
import { Race, type RelayDelivery } from "./relay";
import { teamsWithoutRecords, type MatchResult } from "../../../shared/tournament";
import type { LiveReply, TournamentView } from "../../../shared/tournament/live";
import type { Progress, Snapshot } from "../../tournament/ports";
import { SAVE_CHECK_MS } from "../../tournament/progress";
import { connected, directorOf, type Actor, type Holder, type Player } from "./lobby";
import { closed, deny, ok, pending, type Command } from "./protocol";
import type { Room } from "./room";
import { TotalRound } from "./total";

type Manual = Extract<Command, { action: "start" | "close" | "abort" | "retry" | "operation-status" }>;
type Decision = { step: Progress; controlGeneration: number; action: Exclude<Manual["action"], "operation-status">;
  choice?: number; revision?: number; phase?: "lobby" | "playing" | "break" | "published";
  ready?: Player[];
  uncertain?: boolean; resolving?: Promise<LiveReply> };
type History = { decision: Decision; reply: LiveReply };
function matches(cmd: Manual, decision: Decision) {
  return cmd.controlGeneration === decision.controlGeneration &&
    (cmd.action === "operation-status" ? cmd.operation : cmd.action) === decision.action &&
    (!("choice" in cmd) || cmd.choice === decision.choice) &&
    (!("revision" in cmd) || decision.revision === undefined || cmd.revision === decision.revision) &&
    (!("phase" in cmd) || cmd.phase === decision.phase);
}
function matchesStep(info: Snapshot, step: Progress) {
  return info.progressSeq === step.sequence && info.progressOperation === step.operationId;
}
type Attempt = { attempt: number; step: Progress; checkAt: number };
const REQUIRED = LIVE_LEAD + LIVE_DURATION + LIVE_GRACE + LIVE_AFTER_COLLECTION;

// The room owns the anonymous roster, input screens and one unpublished
// candidate. D1 alone decides progress, publication and official cutoffs.
export class TournamentProgress {
  round?: TotalRound;
  race?: Race;
  fixed?: FixedRace;
  private multi?: Cup | Series;
  private announcing?: Progress;

  inputRound(id: string) { return this.race ? this.race.round(id) : this.round; }

  private get anchorOffset() {
    const {config} = this.room.lobby.info.match;
    return config.mode === "relay" && config.wordsPerLeg === undefined ? relayTiming(RELAY_LEAD, config.teamSize).startsAt : 0;
  }
  private state: TournamentView["phase"] = "lobby";
  private decision?: Decision;
  private outcomes = new Map<string, History>();
  private collecting?: Progress;
  private saveSource?: { step: Progress; attempt: number };
  private candidate?: MatchResult | null;
  private saving?: Attempt;
  private timer?: ReturnType<typeof setTimeout>;
  private working = false;
  private again = false;

  constructor(private room: Room) {}

  get lobby() { return this.state === "lobby"; }
  // Seal eligibility before a socket handler can replace its evidence
  // of presence at the exact reply deadline.
  cutoff(dropping?: Actor) {
    const now = Date.now();
    if (this.state === "break") {
      this.multi?.tick(now);
      if (dropping?.kind === "player" && this.multi instanceof Cup) this.multi.dropping(dropping, now);
    } else this.race?.cutoff(now);
    return now;
  }

  extendPresence(actor: Actor, socket: WebSocket, until: number) {
    const at = this.cutoff();
    if (until <= actor.seenUntil) return;
    if (actor.kind === "player" && this.multi instanceof Cup) {
      this.multi.extending(socket, actor.seenUntil, at);
    }
    actor.seenUntil = until;
  }

  answer(actor: Player, cmd: Extract<Command,{action:"confirm"|"decline"}>) {
    if (this.decision || this.state !== "break" || !this.multi || cmd.revision !== this.room.lobby.revision) return deny("changed");
    const response = this.multi.answer(actor,cmd);
    this.room.changed();
    return response;
  }

  get signup() { return this.lobby && this.decision?.action !== "start"; }

  // Deliberately outside the manual command queue: the connection update
  // must race the start write in D1, not wait behind its response.
  async disconnected(connectionVersion: number) {
    const decision = this.decision;
    if (this.room.stopped || (!this.lobby && this.state !== "break") || decision?.action !== "start") return;
    const sent = Date.now();
    const status = await this.room.waitSnapshot(this.room.records.disconnected({ ...this.room.scope, connectionVersion }), sent);
    if (this.room.stopped) return;
    if (this.decision !== decision) return;
    if (status?.status === "ok") {
      this.decided(decision, status, sent);
      return;
    }
    decision.uncertain = true;
    await this.resolve();
  }

  view(actor: Actor, view: TournamentView, delivery?: RelayDelivery) {
    if (this.state === "lobby") {
      if (this.decision) view.canStart = false;
      const {config} = view.match;
      const {slots,ready} = this.room.lobby;
      if (config.mode === "cup" && slots && ready) {
        view.cup = {...config, rounds:[], players:[], current:{number:1,slots}};
      }
      return view;
    }
    view.phase = this.state;
    view.canStart = false;
    delete view.invite;
    delete view.pairs;
    if (this.fixed) this.fixed.project(actor, view);
    else if (this.multi && this.state !== "published") {
      this.multi.project(actor,view);
      if (this.state === "break") {
        const deadline = view.cup?.current?.replyBy ?? view.series?.resumeAt;
        if (deadline !== undefined) {
          view.breakTransition = this.room.serverTime(this.room.localDeadline(deadline));
        }
        const openedAt = this.room.snapshot.openedAt!;
        view.startBy = this.multi instanceof Series ? seriesDeadline(openedAt,this.multi.number) : openedAt + TEMP_START_WINDOW;
        view.canStart = actor.kind === "director" && !this.decision && !!this.multi.selection();
      } else if (this.round && !this.round.empty &&
          (actor.kind === "director" || this.round.has(actor))) view.game = this.round.view(actor);
    } else if (this.race) {
      if (this.state !== "published") this.race.project(actor, view, delivery);
    } else if (this.round && !this.multi) view.game = this.round.view(actor);
    if (this.state === "failed" && actor.kind === "director") view.choice = this.room.snapshot.choice;
    if (this.state === "published") view.result = this.published(actor);
    return view;
  }

  private published(actor: Actor): TournamentView["result"] {
    const result = this.candidate;
    if (!result) return {outcome:"void"};
    switch (result.mode) {
      case "cup": return this.multi instanceof Cup ? this.multi.published(actor,result) : undefined;
      case "series": return this.multi instanceof Series ? this.multi.published(actor,result) : undefined;
      case "fixed-relay": return this.fixed?.published(actor, result);
      case "relay": return this.race?.published(actor,result);
      default: {
        const dual = actor.kind === "director" && this.room.lobby.players.some(p => p.login?.userId === actor.userId);
        if (!dual) return result;
        return {outcome:result.outcome, values:result.values,
          ...(result.pairs ? {pairs:result.pairs} : {noRecord:teamsWithoutRecords(result)})};
      }
    }
  }

  private step(operationId: string): Progress {
    return { ...this.room.scope, sequence: this.room.snapshot.progressSeq + 1, operationId };
  }

  private setState(state: TournamentView["phase"]) {
    this.state = state;
    this.room.changed();
  }

  async manual(cmd: Manual, holder: Holder): Promise<LiveReply> {
    const { room } = this;
    const { lobby, records } = room;
    if (room.stopped) return closed;
    const unavailable = lobby.directorUnavailable(holder);
    if (unavailable) return unavailable;
    if (!room.available) return pending();
    const known = this.outcomes.get(cmd.operationId);
    if (known) return matches(cmd, known.decision) ? known.reply : deny("conflict");
    if (this.decision) {
      if (cmd.operationId !== this.decision.step.operationId) {
        return cmd.action === "operation-status" ? pending() : deny("conflict");
      }
      return matches(cmd, this.decision) ? this.resolve() : deny("conflict");
    }
    if (cmd.action === "operation-status") {
      const missing: Decision = { step: this.step(cmd.operationId), action: cmd.operation,
        controlGeneration: cmd.controlGeneration,
        ...("phase" in cmd && { phase: cmd.phase }), ...("choice" in cmd && { choice: cmd.choice }) };
      // There is no outstanding command in this serial queue. A late start
      // or close cannot survive loss of this room. Remember the negative
      // result for the entire generation, without issuing either operation.
      if (!("choice" in cmd) || this.state !== "failed" || cmd.choice !== room.snapshot.choice) {
        return this.rejected(missing);
      }
      // Retry and abort also invalidate the shared choice in D1 so that
      // a handoff cannot revive either of the old competing requests.
      this.decision = { ...missing, uncertain: true };
      return this.resolve();
    }
    let ready: Player[] | undefined;
    if (cmd.action === "start") {
      const {mode} = lobby.info.match.config;
      if (cmd.revision !== lobby.revision) return deny("changed");
      if (this.state === "break") {
        ready = this.multi?.selection();
        if (!ready) return deny("changed");
      } else if (!this.signup || !lobby.ready || (mode === "wins" && !lobby.pairs) ||
        (mode === "cup" && !lobby.slots)) return deny("changed");
    }
    if (cmd.action === "close" && (cmd.phase !== this.state ||
      (this.multi && this.multi.number > 1 && cmd.phase !== "published" && cmd.revision !== lobby.revision) ||
      cmd.phase === "playing" && (this.fixed ? !this.fixed.canClose : !this.round || (!this.race && this.round.empty) || Date.now() >= (this.race?.endsAt ?? this.round.endsAt)))) return deny("changed");
    if ("choice" in cmd && (this.state !== "failed" || this.candidate === undefined ||
      cmd.choice !== room.snapshot.choice || !cmd.confirmed)) return deny("changed");

    const step = this.step(cmd.operationId);
    const decision: Decision = { action: cmd.action, step, controlGeneration: cmd.controlGeneration, ready,
      ...("choice" in cmd && { choice: cmd.choice }),
      ...("revision" in cmd && { revision: cmd.revision }), ...("phase" in cmd && { phase: cmd.phase }) };
    this.decision = decision;
    const progress = { ...step, ...directorOf(holder) };
    const sent = Date.now();
    const connectedUntil = room.d1LowerBound(Math.min(holder.seenUntil,
      ...(ready ?? lobby.players).map(player => player.seenUntil)));
    const task = cmd.action === "start" && ready ? records.resume({
      ...progress, connectedUntil, roundNumber:this.multi!.number, rosterVersion:lobby.revision, connectionVersion:lobby.connectionVersion,
      playerKeys:ready.flatMap(p => p.login ? [p.login.session.key] : []), readyCount:ready.length,
      ownerPresent:ready.some(p => p.login?.userId === lobby.ownerId),
    }) : cmd.action === "start" ? records.start({
      ...progress, connectedUntil, rosterVersion: lobby.revision, connectionVersion: lobby.connectionVersion,
      playerKeys: lobby.players.flatMap(player => player.login ? [player.login.session.key] : []),
      ownerPlays: lobby.players.some(player => player.login?.userId === lobby.ownerId), closeAfterMs: lobby.fixedDraw ? 0 : TEMP_FINISH_WINDOW + this.anchorOffset,
    }) : cmd.action === "close" ? records.close({ ...progress, reason: "manual", phase: cmd.phase })
      : cmd.action === "retry" ? records.retry({ ...progress, choice: cmd.choice })
        : records.close({ ...progress, reason: "abort", choice: cmd.choice });
    const outcome = await room.waitSnapshot(task, sent);
    if (room.stopped) return closed;
    if (this.decision !== decision) {
      return this.outcomes.get(cmd.operationId)?.reply ?? deny("changed");
    }
    if (outcome?.status === "ok") return this.decided(decision, outcome, sent);
    if (outcome?.status === "denied") return this.rejected(decision);
    decision.uncertain = true;
    return this.resolve();
  }

  private rejected(decision: Decision) {
    if (this.decision === decision) {
      this.decision = undefined;
      if (decision.action === "start") {
        // Clear retained input on actual disconnects. Let expire() handle
        // silent sockets, including those still awaiting a ping grant.
        for (const actor of this.room.lobby.actors()) if (!actor.socket) this.room.sockets.drop(actor);
        this.room.sockets.expire();
      }
    }
    const response = deny("changed");
    this.outcomes.set(decision.step.operationId, { decision, reply: response });
    this.room.changed();
    return response;
  }

  private decided(decision: Decision, result: Snapshot, sent: number): LiveReply {
    if (this.room.stopped) return closed;
    if (this.decision !== decision) {
      return this.outcomes.get(decision.step.operationId)?.reply ?? deny("changed");
    }
    if (!this.room.applyProgress(result, sent)) {
      decision.uncertain = true;
      return pending();
    }
    if (!matchesStep(result, decision.step)) return this.rejected(decision);
    if (decision.action === "start" && result.phase === "playing") {
      const signal = Date.now();
      if (!this.room.available) {
        decision.uncertain = true;
        this.room.schedule(0);
        return pending();
      }
      const anchor = this.anchorOffset;
      const {config} = this.room.lobby.info.match;
      const draw = this.room.lobby.fixedDraw;
      if (!draw && ((config.mode === "series" && !canSignalSeries(this.room, result.roundNumber, signal)) ||
          (anchor > 0 && this.room.d1UpperBound(signal + anchor) > result.openedAt! + TEMP_START_WINDOW) ||
          result.remainingMs - (signal - sent) <= REQUIRED + Math.max(0, anchor - LIVE_LEAD))) {
        this.room.stop("lost");
        return closed;
      }
      for (const player of this.room.lobby.players) {
        player.releaseAt = undefined;
        // The initial start required everyone's confirmation. A disconnect
        // can clear it while D1's reply is pending. Race still checks presence.
        if (this.lobby && player.inputProof && (config.mode !== "relay" || (player.leg === 1 && connected(player)))) {
          player.confirmed = true;
        }
      }
      if (draw) {
        if (result.startedAt === null) {
          this.room.stop("lost");
          return closed;
        }
        this.fixed = new FixedRace(this.room, draw, result.startedAt, () => this.wake());
      } else if (config.mode === "relay") {
        this.race = new Race(this.room, signal, this.room.serverTime(signal) - signal, config.teamSize, () => this.wake());
        this.round = this.race.first;
      } else {
        if (config.mode === "cup") this.multi ??= new Cup(this.room,config);
        if (config.mode === "series") this.multi ??= new Series(this.room);
        const participants = this.multi?.begin(decision.ready ?? this.room.lobby.players, signal);
        this.round?.dispose();
        this.round = new TotalRound(this.room, signal, this.room.serverTime(signal), () => this.wake(),participants);
      }
      this.setState("playing");
      this.wake();
    } else if (decision.action === "retry" && result.phase === "saving") {
      this.saveSource = { step: decision.step, attempt: result.attempt };
      this.saving = undefined;
      this.setState("saving");
      this.wake();
    } else return this.rejected(decision);
    this.decision = undefined;
    this.outcomes.set(decision.step.operationId, { decision, reply: ok });
    return ok;
  }

  // A missing write response cannot be treated as failure. The compare-and-
  // set fence either returns the winning operation or invalidates the old one.
  resolve() {
    const decision = this.decision;
    if (!decision) return Promise.resolve(deny());
    if (!decision.resolving) {
      const sent = Date.now();
      decision.resolving = this.room.waitSnapshot(this.room.records.fence({ ...decision.step,
        ...(decision.choice !== undefined && { choice: decision.choice }) }), sent)
        .then(info => {
          if (this.room.stopped) return closed;
          return info?.status === "ok" ? this.decided(decision, info, sent) : pending();
        })
        .finally(() => { decision.resolving = undefined; });
    }
    return decision.resolving;
  }

  recover() {
    if (this.decision?.uncertain && !this.decision.resolving) {
      void this.resolve();
    }
    if (this.state === "checking" || this.state === "saving") this.wake();
  }

  private wake(delay = 0) {
    if (this.room.stopped || (!this.round && !this.fixed)) return;
    if (this.working) { this.again = true; return; }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.working = true;
      void this.advance().then(wait => {
        this.working = false;
        if (this.again || wait !== undefined && Number.isFinite(wait)) this.wake(this.again ? 0 : wait);
        this.again = false;
      }).catch(() => this.room.stop("lost"));
    }, Math.max(0, delay));
  }

  private async announce() {
    const {room,multi} = this;
    const uncertain = !!this.announcing;
    const step = this.announcing ??= this.step(crypto.randomUUID());
    const sent = Date.now();
    // A lost reply may follow a successful announcement. Resolve that
    // same sequence before issuing another break or opening the next round.
    const info = await room.waitSnapshot(uncertain ? room.records.fence(step) :
      room.records.intermission({...step,roundNumber:multi!.number}), sent);
    if (room.stopped) return;
    if (info?.status !== "ok") {
      if (info?.status === "denied" && room.snapshot.progressSeq >= step.sequence) this.announcing = undefined;
      return 1000;
    }
    if (!room.applyProgress(info, sent)) return 1000;
    if (info.phase !== "break" || !matchesStep(info, step) || info.breakAt === null) {
      if (info.progressSeq >= step.sequence) this.announcing = undefined;
      return 1000;
    }
    if (info.remainingMs <= Date.now()-sent) { room.schedule(0); return 1000; }
    this.announcing = undefined;
    room.lobby.revision++;
    for (const player of room.lobby.players) {
      player.confirmed = false;
      player.inputProof = player.preparedAt = undefined;
    }
    multi!.pause(info.breakAt);
    this.setState("break");
    return 0;
  }

  private async advance(): Promise<number | undefined> {
    const { room } = this;
    if (room.stopped || this.state === "published" || this.state === "failed") return;
    // A failed consistency check has no publishable candidate. A queued
    // wake-up or a late receipt must not start collection in this state.
    if (this.fixed && this.state === "checking" && this.candidate === undefined) return;
    if (this.fixed && this.state === "playing") {
      const wait = this.fixed.advance();
      if (wait !== 0 || !this.fixed.finished) return wait;
      if (this.decision) return 500;
      this.candidate = this.fixed.result();
      if (this.candidate === undefined) { this.setState("checking"); return; }
      this.setState("saving");
    }
    const round = this.round;
    const at = Date.now();
    if (this.state === "break") return this.multi!.tick(at) - at;
    const next = this.race && !this.race.finished ? this.race.advance(at) : Infinity;
    if (this.state === "playing" && round) {
      const end = this.race?.endsAt ?? round.endsAt;
      if ((this.race || !round.empty) && at < end) return Math.min(end, next) - at;
      // A scheduled final enters the saving phase at time-up, before
      // even the first submission. Earlier cup rounds may end the whole
      // event only once the last pair has been judged.
      if (this.multi && !this.multi.final) {
        if (!room.available || this.decision) return 1000;
        const reveal = round.empty ? at : round.revealAt(at);
        if (at < reveal) return reveal - at;
        this.candidate = this.multi.score(round);
        if (this.candidate === undefined) return this.announce();
      }
      this.setState("saving");
    }
    if (!room.available) return 1000;
    if (!this.saveSource) {
      const step = this.collecting ??= this.step(crypto.randomUUID());
      if (room.snapshot.phase === "saving" && matchesStep(room.snapshot, step)) {
        this.saveSource = { step, attempt: room.snapshot.attempt };
      } else {
        const sent = Date.now();
        const info = await room.waitSnapshot(room.records.collecting(step), sent);
        if (room.stopped) return;
        if (info?.status !== "ok") {
          if (info?.status === "denied" && room.snapshot.progressSeq >= step.sequence) this.collecting = undefined;
          return SAVE_CHECK_MS;
        }
        if (info.phase !== "saving" || !matchesStep(info, step)) return SAVE_CHECK_MS;
        // Keep the committed operation even if the room needs another read.
        this.saveSource = { step, attempt: info.attempt };
        if (!room.applyProgress(info, sent)) return SAVE_CHECK_MS;
      }
    }
    if (this.candidate === undefined) {
      if (this.race) {
        if (!this.race.finished) return next - Date.now();
        this.candidate = this.race.result();
      } else {
        if (!round) throw new Error("Missing final round");
        const now = Date.now();
        const revealAt = round.empty ? now : round.revealAt(now);
        if (revealAt > now) return revealAt - now;
        this.candidate = this.multi ? this.multi.score(round) : round.result();
        if (this.candidate === undefined) throw new Error("Missing final standings");
      }
    }
    if (!room.available) return 1000;
    if (!this.saving) {
      const { step: source, attempt } = this.saveSource;
      if (room.snapshot.phase !== "saving" || !matchesStep(room.snapshot, source) ||
        room.snapshot.attempt !== attempt) return SAVE_CHECK_MS;
      const step = this.step(crypto.randomUUID());
      const sent = Date.now();
      this.saving = { step, attempt, checkAt: sent + SAVE_CHECK_MS };
      const result = await room.waitSnapshot(room.records.publish({ ...step, attempt, result: this.candidate,
        ...(this.multi instanceof Series && {ownerAwards:this.multi.ownerAwards}) }), sent, SAVE_CHECK_MS);
      if (room.stopped) return;
      if (result?.status === "ok" && this.outcome(result, sent)) return;
      this.setState("checking");
    }
    const { saving } = this;
    const checked = Date.now();
    const status = await room.inspectRoom(checked);
    if (room.stopped) return;
    if (status?.status !== "ok") return SAVE_CHECK_MS;
    if (this.outcome(status, checked)) return;
    if (status.phase !== "saving" || !matchesStep(status, this.saveSource.step) ||
      status.attempt !== saving.attempt) return SAVE_CHECK_MS;
    // Do not fence a pending submission: only an actual publication attempt
    // starts this five-second wait, even when collection was unusually slow.
    const remaining = Math.max(saving.checkAt - Date.now(), (status.checkAt ?? status.now) - status.now);
    if (remaining > 0) return remaining;
    const sent = Date.now();
    const failed = await room.waitSnapshot(room.records.fail({ ...room.scope, attempt: saving.attempt }), sent);
    if (failed?.status === "ok" && this.outcome(failed, sent)) return;
    return SAVE_CHECK_MS;
  }

  private outcome(info: Snapshot, sent: number) {
    if (this.room.stopped) return true;
    if (!this.saving || info.attempt !== this.saving.attempt) return false;
    // Failure keeps the collection/retry sequence. Publication advances it.
    if (info.phase !== "failed" && info.phase !== "published") return false;
    const step = info.phase === "failed" ? this.saveSource?.step : this.saving.step;
    if (!step || !matchesStep(info, step) || !this.room.applyProgress(info, sent)) return false;
    this.setState(info.phase);
    return true;
  }

  dispose() {
    clearTimeout(this.timer);
    this.fixed?.dispose();
    if (this.race) this.race.dispose();
    else this.round?.dispose();
    this.candidate = undefined;
  }
}
