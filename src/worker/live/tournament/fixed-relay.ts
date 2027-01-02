import { mapTeams, type ExchangeTeam } from "../../../shared/exchange";
import {
  confirmFixedRelay, fixedRelayResult, fixedRelayTurn, startFixedRelay, submitFixedRelay, withdrawFixedRelay,
  FIXED_RELAY_HANDOFF, type FixedAttendance, type FixedReceipt, type FixedRelayDraw,
} from "../../../shared/fixed-relay";
import { FIXED_WATCH_WINDOW, type FixedRelayInput, type FixedRelayView, type FixedResult } from "../../../shared/fixed-relay-live";
import { TEMP_FINISH_WINDOW, TEMP_START_WINDOW } from "../../../shared/room-live";
import type { FixedStanding } from "../../../shared/tournament/fixed-relay";
import type { TournamentView } from "../../../shared/tournament/live";
import type { Identity } from "../../tournament/ports";
import { checkFixedRelayResult } from "../../tournament/fixed-relay-result";
import { fixedPersonal, fixedRows } from "../fixed-relay-live";
import { FixedRelayMatch, type FixedRunner } from "../fixed-relay-match";
import { labels } from "../round";
import { connected, recipient, target, type Actor, type Player } from "./lobby";
import { ok } from "./protocol";
import type { Room } from "./room";

type Claim = {
  seatNumber: number; login: Identity | null; at: number;
  pin: ReturnType<Room["pinArrival"]>;
  input: Extract<FixedRelayInput, { type: "fixed-submit" | "fixed-withdraw" | "fixed-start" }>;

  checking?: boolean;
  retry?: ReturnType<typeof setTimeout>;
};
type Runner = FixedRunner & {
  player: Player; source: symbol; input?: string; screen?: string; queue: Claim[];
  replies?: { queries: Map<string, number | undefined>; retry?: ReturnType<typeof setTimeout> };
  marker?: Claim;
  progressReceived?: boolean;
};

function sameRegistration(a: Identity | null, b: Identity | null) {
  return a === b || !!a && !!b && a.userId === b.userId &&
    a.session.key === b.session.key && a.session.expires === b.session.expires;
}

// All race times use the continuous clock advertised by the room. D1 bounds
// are used only for admission, expiry and the absolute 60/62 minute limits.
export class FixedRace {
  private runners: Runner[];
  private match?: FixedRelayMatch;
  private noStart?: FixedResult;
  // Once a turn is sealed, later refusals must not change its personal row.
  private refused = new Map<Runner, Map<string, FixedReceipt>>();
  private checking = new Set<string>();
  private tick = 0;
  private cueTimer?: ReturnType<typeof setTimeout>;
  private extending = false;
  private extended = false;
  private checkExtension = false;
  private stopped = false;

  constructor(private room: Room, private draw: FixedRelayDraw, private acceptedAt: number, private wake: () => void) {
    const names = labels(room.lobby.players);
    this.runners = room.lobby.players.map((player, i) => ({
      player, source: Symbol(), name: names[i], team: player.team, leg: player.leg!, called: false, limitMs: 0, queue: [],
    }));
  }

  get finished() { return !!(this.noStart || this.match?.result); }
  get canClose() { return !this.finished && (!this.match || this.room.now() < this.match.race.deadline); }

  waiting(player: Player) {
    if (this.finished) return false;
    if (!this.match) return true;
    const turn = fixedRelayTurn(this.match.race, player.team);
    return !!turn && player.leg! > turn.leg && this.room.now() < this.match.race.deadline - FIXED_RELAY_HANDOFF;
  }

  private runner(team: ExchangeTeam, leg: number) {
    return this.runners.find(r => r.team === team && r.leg === leg)!;
  }

  private call(runner: Runner) {
    runner.called = true;
    runner.limitMs = this.room.sockets.latency(runner.player.socket!).limitMs;
    runner.input = runner.player.inputProof;
    runner.screen = runner.player.screenProof;
  }

  private original(runner: Runner) {
    return runner.called && !!runner.input && runner.input === runner.player.inputProof &&
      runner.screen === runner.player.screenProof;
  }

  // The queue belongs to the called screen. A grant for a replacement
  // screen cannot supply evidence for that queue.
  originalScreen(seat: string) {
    return this.runners.find(r => String(r.player.number) === seat && this.original(r))?.source;
  }

  // Only a committed return can restore the called screen. Readiness and
  // attendance are independent of a previously called runner's proof.
  restoreInput(player: Player, input?: string) {
    const runner = this.runners.find(r => r.player === player);
    if (runner?.called && input && runner.input === input && runner.screen === player.screenProof) {
      player.inputProof = input;
    }
  }

  private changed() {
    this.room.changed();
    this.wake();
  }

  private absent(player: Player, local: number, lower: number) {
    const session = player.login?.session;
    return !player.socket || player.seenUntil <= local || !player.confirmed || !player.inputProof ||
      !!session && (lower >= session.expires || !!this.room.revocation(session.key));
  }

  clockChanged() {
    if (this.match || this.finished || this.stopped) return;
    // A clock step can bring the last cue ahead of the next retry. Keep
    // the retry cadence unchanged and wake only if the limit is crossed.
    clearTimeout(this.cueTimer);
    const delay = this.draw.lastCueAt + 1 - this.room.attendanceBounds(Date.now()).upper;
    this.cueTimer = setTimeout(() => {
      if (this.room.attendanceBounds(Date.now()).upper > this.draw.lastCueAt) this.room.stop("lost");
    }, Math.max(0, delay));
  }

  disconnected(player: Player) {
    const runner = this.runners.find(r => r.player === player);
    if (runner) this.cancelReplies(runner);
    if (this.finished || !this.room.available) return;
    if (!this.match) {
      if (player.leg === 1) this.wake();
      return;
    }
    const turn = fixedRelayTurn(this.match.race, player.team);
    if (turn?.confirming && turn.leg + 1 === player.leg) this.confirm(player.team, turn.leg, "absent");
  }

  // One read for the whole first field. A reconnect while it is in flight
  // requires fresh evidence for the replacement socket, even for guests.
  private attendance(key: string, seats: Runner[]) {
    const at = Date.now();
    const bounds = this.room.attendanceBounds(at);
    if (this.room.available && seats.every(s => this.absent(s.player, at, bounds.lower))) {
      if (key === "first") this.begin(mapTeams(this.room.lobby.teams, () => "absent" as const), at, bounds);
      else this.confirm(seats[0].team, seats[0].leg - 1, "absent", this.room.serverTime(at));
      return;
    }
    if (this.checking.has(key)) return;
    this.checking.add(key);
    const checks = seats.map(({ player }) => ({
      samples: player.socket && this.room.sockets.latency(player.socket).attendance(),
      player, who: target(player), socket: player.socket, version: player.version, input: player.inputProof,
    }));
    void this.room.grant(checks.map(c => c.who), 10000).then(grant => {
      this.checking.delete(key);
      if (this.stopped || this.finished || !grant || !this.room.available || (key === "first" && this.match)) return;
      const local = Date.now();
      const current = this.room.attendanceBounds(local);
      const states = checks.map(({ player, who, socket, version, input, samples }): FixedAttendance => {
        if (this.absent(player, local, current.lower)) return "absent";
        if (player.version !== version || player.socket !== socket || player.inputProof !== input) return "pending";
        if (who.session && current.upper >= who.session.expires) return "pending";
        if (!grant.freshForPresence(who)) return "pending";
        if (!grant.allowed(who)) return "absent";
        samples?.();
        return "present";
      });
      if (states.includes("pending")) return;
      if (key === "first") {
        const field = mapTeams(this.room.lobby.teams, team => states[seats.findIndex(s => s.team === team)]);
        this.begin(field, local, current);
      } else {
        const { team, leg } = seats[0];
        this.confirm(team, leg - 1, states[0], this.room.serverTime(local));
      }
    }).catch(() => this.room.stop("lost"));
  }

  private begin(field: Partial<Record<ExchangeTeam, FixedAttendance>>, local: number,
    bounds: ReturnType<Room["attendanceBounds"]>) {
    clearTimeout(this.cueTimer);
    // The start write was confirmed before attendance, even if D1 stepped back.
    const upper = Math.max(this.acceptedAt, bounds.upper);
    const start = startFixedRelay(this.draw, this.acceptedAt, upper, field);
    if (start.status === "void") this.noStart = fixedRelayResult(start);
    else if (start.status === "started") {
      const race = start.race;
      const cue = this.room.serverTime(local);
      const delta = cue - upper;
      race.startsAt += delta;
      race.deadline += delta;
      // Freeze the D1 deadline with only the proven clock difference.
      // The uncertainty used for cue admission must not extend the room.
      const deadlineD1 = race.deadline + (bounds.lower - cue);
      race.closesAt = Math.max(this.draw.openedAt + TEMP_START_WINDOW, deadlineD1 + TEMP_FINISH_WINDOW);
      this.match = new FixedRelayMatch(crypto.randomUUID(), race);
      for (const team of this.match.teams) if (field[team] === "present") this.call(this.runner(team, 1));
      this.tick = race.startsAt;
      this.extend();
    } else return this.room.stop("lost");
    this.changed();
  }

  private extend() {
    if (!this.match || this.extended || this.extending) return;
    const { room } = this;
    const closesAt = this.match.race.closesAt;
    if (room.snapshot.roomDeadline === closesAt) {
      this.extended = true;
      return;
    }
    this.extending = true;
    const sent = Date.now();
    const request = this.checkExtension ? room.inspectRoom(sent)
      : room.waitSnapshot(room.records.fixedDeadline({ ...room.scope, startedAt: this.acceptedAt, closesAt }), sent);
    void request.then(info => {
      this.extending = false;
      if (this.stopped) return;
      this.checkExtension = info?.status !== "ok";
      if (info?.status !== "ok" || info.roomDeadline !== closesAt) return;
      this.extended = true;
      room.applySnapshot(info, sent);
      this.changed();
    });
  }

  // Timers never await a database operation. D-3 and D must be able to
  // overtake a pending attendance check, but never a prior input claim.
  advance() {
    if (!this.match) {
      if (this.noStart) return 0;
      const remaining = this.draw.lastCueAt - this.room.attendanceBounds(Date.now()).upper;
      if (remaining < 0) {
        this.room.stop("lost");
        return Infinity;
      }
      this.attendance("first", this.runners.filter(r => r.leg === 1));
      return Math.min(500, remaining + 1);
    }
    this.extend();
    const match = this.match;
    const now = this.room.now();
    const { deadline } = match.race;
    let next = Infinity;
    for (const team of match.teams) {
      const turn = fixedRelayTurn(match.race, team);
      if (!turn) continue;
      const runner = this.runner(team, turn.leg);
      if (turn.confirming) {
        this.confirm(team, turn.leg);
        if (match.race.teams[team].pending) {
          this.attendance(team, [this.runner(team, turn.leg + 1)]);
          next = Math.min(next, deadline - FIXED_RELAY_HANDOFF, now + 500);
        }
      } else if (now >= deadline && !runner.queue.length) this.confirm(team, turn.leg);
      else if (now < deadline) next = Math.min(next, deadline, turn.startsAt > now ? turn.startsAt : Infinity);
    }
    for (const runner of this.runners) {
      if (runner.marker && match.race.teams[runner.team].outcome) this.release(runner.marker);
    }
    if (this.finished) return this.extended ? 0 : 500;
    if (now >= this.tick) {
      this.tick = now + 1000;
      this.room.changed();
    }
    return Math.min(next, this.tick) - now;
  }

  private confirm(team: ExchangeTeam, leg: number, attendance: FixedAttendance = "pending", at = this.room.now()) {
    const match = this.match!;
    const before = match.race;
    match.race = confirmFixedRelay(before, team, leg, at, attendance);
    if (before === match.race) return;
    const turn = fixedRelayTurn(match.race, team);
    if (turn) this.call(this.runner(team, turn.leg));
    match.result = fixedRelayResult(match.race);
    this.changed();
  }

  receive(player: Player, input: FixedRelayInput, local: number) {
    const match = this.match;
    if (!match || this.stopped || !connected(player) || input.id !== match.id || input.leg !== player.leg) return;
    const runner = this.runner(player.team, input.leg);
    if (runner.player !== player || !this.original(runner)) return;
    const at = this.room.serverTime(local);
    const turn = fixedRelayTurn(match.race, runner.team);
    const state = match.race.teams[runner.team];
    if ("submission" in input) {
      const known = this.refused.get(runner)?.has(input.submission) ||
        state.receipts.some(r => r.leg === runner.leg && r.id === input.submission) ||
        runner.queue.some(c => "submission" in c.input && c.input.submission === input.submission);
      if (known || input.type === "fixed-receipt") {
        this.reply(runner, input.submission, input.type === "fixed-receipt" ? input.query : undefined);
        return;
      }
    }
    if (input.type === "fixed-withdraw") {
      const prior = runner.queue.find(c => c.input.type === "fixed-withdraw" && c.input.reason === input.reason &&
        sameRegistration(c.login, player.login));
      if (prior) {
        if (!prior.checking && !prior.retry) void this.verify(runner, prior, false);
        return;
      }
    }
    if (turn?.leg !== runner.leg || at < turn.cueAt || at >= match.race.deadline || turn.confirming) {
      if (input.type === "fixed-submit") this.refuse(runner, input.submission, at);
      if (input.type === "fixed-withdraw") this.room.changed();
      return;
    }
    if (input.type === "fixed-submit" && at < turn.startsAt) {
      // Keep the refusal in the active leg's personal history, without
      // occupying the queue or admitting a subsequent start marker.
      match.race = submitFixedRelay(match.race, runner.team, {
        leg: runner.leg, id: input.submission, arrivedAt: at, eligible: false, logs: [],
      }).race;
      this.reply(runner, input.submission);
      return;
    }
    if (input.type === "fixed-start") {
      // A later submission can prove the first marker, never create one.
      if (at < turn.startsAt || runner.marker || runner.progressReceived ||
          runner.queue.some(claim => claim.input.type === "fixed-submit") ||
          this.refused.has(runner) || state.receipts.some(r => r.leg === runner.leg)) return;
    }
    if (input.type === "fixed-progress") {
      if (at < turn.startsAt) return;
      // Receipt order, not completion of the SQL read, closes the marker window.
      runner.progressReceived = true;
      const socket = player.socket;
      void this.room.authorize(target(player), () => {
        if (!this.stopped && socket === player.socket && this.original(runner) && connected(player) &&
          this.room.now() < match.race.deadline && (!runner.sample || runner.sample.at <= at)) {
          match.sample(runner, input, at);
        }
        return ok;
      });
      return;
    }
    const claim: Claim = { seatNumber: player.number, login: player.login, at: local, input,
      pin: this.room.pinArrival(target(player), local) };
    if (input.type === "fixed-start") runner.marker = claim;
    else runner.queue.push(claim);
    this.room.pendingSubmissions.add(claim);
    claim.pin.evidence.resume = () => {
      if (!this.stopped) this.drain(runner);
    };
    if (input.type !== "fixed-start") this.room.changed();
    void this.verify(runner, claim, input.type !== "fixed-start");
    // A matching grant may already have completed in this millisecond.
    if (claim.pin.evidence.positive) this.drain(runner);
  }

  private async verify(runner: Runner, claim: Claim, retry: boolean) {
    if (this.stopped || !this.room.pendingSubmissions.has(claim)) return;
    claim.checking = true;
    claim.retry = undefined;
    const allowed = await this.room.checkArrival(recipient(claim.login, String(claim.seatNumber)), claim.pin);
    if (this.stopped || !this.room.pendingSubmissions.has(claim)) return;
    claim.checking = false;
    if (allowed === undefined && retry && this.room.arrivalVerdict(claim.pin) !== true) {
      claim.retry = setTimeout(() => void this.verify(runner, claim, false), 500);
    }
    this.drain(runner);
  }

  private verdict(claim: Claim, runner: Runner) {
    const { login, seatNumber, pin } = claim;
    const allowed = this.room.arrivalVerdict(pin);
    // A grant from a different eligible read can settle this input
    // even while its own check or retry is outstanding.
    if (allowed === true) return true;
    if (claim.checking || claim.retry) return;
    if (allowed === undefined || pin.revoked || !login) return allowed;
    // A later input already under review may still prove this earlier receipt.
    const mayProve = (other: Claim) => other.pin.sequence > pin.sequence &&
      (other.checking || other.retry) && !other.pin.revoked &&
      other.seatNumber === seatNumber && sameRegistration(other.login, login);
    if (runner.queue.some(mayProve) || (runner.marker && mayProve(runner.marker))) return;
    return false;
  }

  private release(claim: Claim) {
    clearTimeout(claim.retry);
    claim.pin.evidence.resume = undefined;
    this.room.pendingSubmissions.delete(claim);
  }

  private drain(runner: Runner) {
    const match = this.match!;
    const { team, leg, queue } = runner;
    const { packId } = this.draw.config;
    // The start is evidence for the eventual submission, not a queue
    // item. Keep collecting facts until the leg is sealed, even after a
    // denial. It never blocks an input, handoff or timeout.
    const marker = runner.marker;
    const previous = queue.length;
    while (queue.length) {
      const allowed = this.verdict(queue[0], runner);
      if (allowed === undefined) break;
      const claim = queue.shift()!;
      this.release(claim);
      const { input } = claim;
      const arrivedAt = this.room.serverTime(claim.at);
      if (input.type === "fixed-withdraw") {
        if (allowed) match.race = withdrawFixedRelay(match.race, team, leg, arrivedAt, input.reason);
      } else if (input.type === "fixed-submit") {
        // Freeze the correction from facts already known at commitment.
        // A pending start read must never move the handoff past D-3.
        const timing = marker && this.room.arrivalVerdict(marker.pin)
          ? { notifiedAt: this.room.serverTime(marker.at), limitMs: runner.limitMs } : undefined;
        const submitted = submitFixedRelay(match.race, team, {
          leg, id: input.submission, arrivedAt, eligible: allowed,
          logs: input.logs.map(([number, completed, correctKeys]) => ({
            wordId: packId + "-w-" + number, completed, correctKeys,
          })),
        }, timing);
        match.race = submitted.race;
        this.reply(runner, input.submission);
      }
      if (match.race.teams[team].pending || match.race.teams[team].outcome) {
        for (const later of queue) {
          if (later.input.type === "fixed-submit") this.refuse(runner, later.input.submission, this.room.serverTime(later.at));
        }
        this.clear(runner);
        this.confirm(team, leg);
        match.result = fixedRelayResult(match.race);
        break;
      }
    }
    if (queue.length !== previous) this.changed();
  }

  private refuse(runner: Runner, id: string, arrivedAt: number) {
    const refused = this.refused.get(runner) ?? new Map<string, FixedReceipt>();
    refused.set(id, { id, arrivedAt, leg: runner.leg, accepted: false });
    this.refused.set(runner, refused);
    this.reply(runner, id);
  }

  private reply(runner: Runner, submission: string, query?: number) {
    if (!connected(runner.player) || !this.original(runner)) return;
    if (runner.replies) {
      // Coalesce repeated lookups, keeping the latest request number
      // even when another copy of the submission arrives during the read.
      const { queries } = runner.replies;
      if (query !== undefined || !queries.has(submission)) queries.set(submission, query);
      return;
    }
    runner.replies = { queries: new Map([[submission, query]]) };
    void this.deliver(runner, runner.replies);
  }

  private cancelReplies(runner: Runner) {
    clearTimeout(runner.replies?.retry);
    runner.replies = undefined;
  }

  // One delivery loop per connection. Re-read the verdict inside each
  // authorized send: a pending submission may have settled during the read.
  private async deliver(runner: Runner, replies: NonNullable<Runner["replies"]>) {
    const { player, team, leg } = runner;
    const { socket, version } = player;
    const current = () => runner.replies === replies && player.socket === socket && player.version === version &&
      connected(player) && this.original(runner);
    for (const submission of replies.queries.keys()) {
      if (!current()) break;
      const result = await this.room.authorize(target(player), () => {
        if (!current()) return ok;
        const query = replies.queries.get(submission);
        replies.queries.delete(submission);
        const { id, race } = this.match!;
        const receipt = this.refused.get(runner)?.get(submission) ?? race.teams[team].receipts.find(r => r.leg === leg && r.id === submission);
        const claim = runner.queue.find(c => "submission" in c.input && c.input.submission === submission);
        this.room.sockets.send(player, receipt ? { type: "fixed-receipt", id, receipt } :
          { type: claim ? "fixed-pending" : "fixed-missing", id, leg, submission, query });
        // Only the original authorized screen may resume a stalled read.
        const head = runner.queue[0];
        if (claim && !head.checking && !head.retry) {
          void this.verify(runner, head, false);
        }
        return ok;
      });
      if (result.status === "pending" && current() && !replies.retry) {
        replies.retry = setTimeout(() => void this.deliver(runner, replies), result.retryMs);
        return;
      }
      if (result.status !== "ok") break;
    }
    if (runner.replies === replies) this.cancelReplies(runner);
  }

  project(actor: Actor, view: TournamentView) {
    const match = this.match;
    if (!match) {
      if (view.phase === "published") view.fixedVoid = this.noStart;
      return;
    }
    const { id, race, result } = match;
    const now = this.room.now();
    const fixed: FixedRelayView = { id, config: race.draw.config, startsAt: race.startsAt, deadline: race.deadline };
    view.fixedRelay = fixed;
    const runner = this.runners.find(r => actor.kind === "player" ? r.player === actor : r.player.login?.userId === actor.userId);
    if (runner) {
      const { team, leg, player } = runner;
      const turn = fixedRelayTurn(race, team);
      const phase = !turn || turn.leg > leg ? "done" : turn.leg === leg ? "active" : "waiting";
      if (actor.kind === "player") {
        const here = !runner.called || this.original(runner);
        fixed.me = { team, leg, phase, ready: player.confirmed, seatVersion: player.version, seat: here ? "here" : "elsewhere" };
        if (phase === "active" && (turn!.confirming || runner.queue.length)) {
          fixed.me.checking = turn!.confirming ? "next" : "submission";
        }
        if (here && phase === "active" && now < race.deadline && !turn!.confirming) {
          fixed.me.turn = { startsAt: turn!.startsAt, words: race.draw.legs[leg - 1] };
        }
      }
      if (phase === "active") return;
    }
    if (view.phase === "published") fixed.result = result;
    else if (!result) {
      const rows = fixedRows(match, this.runners, now);
      for (const row of rows) {
        if (row.phase === "confirming") row.checking = "next";
        else if (!row.outcome && this.runner(row.team, row.leg).queue.length) {
          row.phase = "confirming";
          row.checking = "submission";
        }
      }
      fixed.watch = { sampleVersion: match.sampleVersion, issuedAt: now, expiresAt: Math.min(now + FIXED_WATCH_WINDOW, view.closesAt), rows };
    }
  }

  result(): FixedStanding | null | undefined {
    const match = this.match;
    if (!match) return null;
    const { config, revision } = this.draw;
    const { startsAt, deadline } = match.race;
    const { status, standings, winners } = match.result!;
    const lineup = this.runners.map((runner, i) => ({ ...runner, number: i + 1 }));
    const players = lineup.map(r => ({ number: r.number, ...fixedPersonal(match, r) }));
    const verdict = checkFixedRelayResult(match, lineup, { status, standings, winners, players });
    if (verdict === "invalid") return undefined;
    if (verdict === "void") return null;
    return { mode: "fixed-relay", outcome: status === "draw" ? "draw" : "ranked",
      config, revision, startsAt, deadline, standings, winners, players };
  }

  published(actor: Actor, result: FixedStanding): FixedStanding {
    const { players, ...summary } = result;
    if (actor.kind === "director") {
      return this.runners.some(r => r.player.login?.userId === actor.userId) ? summary : result;
    }
    const index = this.runners.findIndex(r => r.player === actor && r.called);
    return index < 0 ? summary : { ...summary, players: [players![index]] };
  }

  private clear(runner: Runner) {
    if (runner.marker) this.release(runner.marker);
    for (const claim of runner.queue) this.release(claim);
    runner.queue.length = 0;
  }

  dispose() {
    this.stopped = true;
    clearTimeout(this.cueTimer);
    for (const runner of this.runners) {
      this.cancelReplies(runner);
      this.clear(runner);
    }
  }
}
