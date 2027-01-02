import type { ExchangeTeam } from "../../shared/exchange";
import { RELAY_HANDOFF, relayTiming } from "../../shared/relay";
import { LIVE_DURATION, LIVE_GRACE, type LiveReceipt } from "../../shared/room-live";
import type { LiveCommand, LiveScope, Seat } from "../../shared/tournament/live";
import type { WordItem } from "../../shared/types";
import type { RunnerNotice } from "../live/relay-notice";
import type { TypingRunSummary } from "../components/TypingGame";
import type { Disconnect, Link } from "./connection";
import { disconnectReason, live, pause } from "./transport";
import { FixedTurn } from "./fixed-turn";

type Submission = Extract<LiveCommand, {action:"scores" | "withdraw"}>;

function preparation(seat: Seat, revision: number) {
  const {tournamentId, matchId, generation, seatNumber, screenProof, inputProof} = seat;
  return {tournamentId, matchId, generation, seatNumber, screenProof, inputProof, revision};
}

export function sameRoom(a: LiveScope, b: LiveScope) {
  return a.tournamentId === b.tournamentId && a.matchId === b.matchId && a.generation === b.generation;
}

// Keep event timestamps and the start on the performance timeline. Only
// advance the current time by gaps observed since this reservation.
function turnClock(start: number, room: Finish, onGap: (now: number) => void) {
  const wall = Date.now();
  let paused = 0;
  return (sample?: number) => {
    const elapsed = Date.now() - wall;
    // A callback may have stalled since collecting its timestamp. Only
    // count wall time still missing after the wall read as sleep.
    const raw = Math.max(sample ?? -Infinity, performance.now());
    // The room clock may already account for sleep through a pong.
    room.ended ||= reachedFinish(room, raw);
    const gap = elapsed - (raw - start);
    // As in startRequestClock, retain the largest observed gap through
    // rollback. Date's millisecond rounding alone must not end a turn.
    if (gap > paused + 1) {
      paused = gap;
      onGap(raw + paused);
    }
    return raw + paused;
  };
}

type Finish = { clock: Link["clock"]; end: number; ended: boolean; previous: number; bound?: Link["gameFinish"] };

function reachedFinish(finish: Finish, now = performance.now()) {
  return now >= Math.min(finish.previous, finish.bound?.at ?? Infinity) ||
    finish.clock.lowerBound(now) >= finish.end;
}

function updateFinish(finish: Finish, link: Link) {
  finish.clock = link.clock;
  const bound = link.gameFinish;
  if (bound?.end === finish.end && bound.roundId === link.view?.game?.roundId) {
    finish.previous = Math.min(finish.previous, finish.bound?.at ?? Infinity);
    finish.bound = bound;
  }
}

type Run = {
  runner?: RunnerNotice;
  roomEnded: () => boolean;
  now: ReturnType<typeof turnClock>;
  startMs: number; count: number; words: WordItem[]; packId: string; wins: boolean; team?: ExchangeTeam; cup?: number; series?:number; leg?:number;
};
type Screen = {
  run?: Run;
  relayCue?: Omit<Run, "words" | "now" | "roomEnded">;
  activeStage?: symbol;
  suspended?: boolean;
  reconnecting?: boolean;
  notice?: string;
};
const receiptNotice: Record<LiveReceipt, string> = {
  accepted:"提出を受け付けました。", empty:"正打がなかったため記録は残りません。", withdrawn:"棄権しました。",
};
const checking = "提出を確認しています。";
const unavailable = "この画面では打鍵を再開できません。結果の発表をお待ちください。";

// One attempt per seat, in this document only. Short-lived connections
// (including the director's connection) do not own the typing engine.
export class Turn {
  readonly fixed = new FixedTurn();
  private state: Screen = {};
  // A login recheck may keep the keyboard alive while showing recovery controls.
  private checkingLogin = false;
  setCheckingLogin(checking: boolean) {
    if (checking === this.checkingLogin) return;
    this.checkingLogin = checking;
    if (this.state.run?.runner) this.show({ ...this.state });
  }
  get showRelayNotice() { return !this.checkingLogin; }
  relayNow = () => {
    const clock = this.reservation?.link.clock;
    return clock ? Math.max(clock.now(), clock.lowerBound()) : Infinity;
  };
  private readonly subscribers = new Set<() => void>();
  private round?: { finish: Finish; id:string; inputProof:string; screenProof:string; submitBy:number; withdrawBy:number; now:Run["now"] };
  // Only an unstarted reservation can be checked again. Once consumed,
  // even a newly mounted GameStage cannot start this round a second time.
  private reservation?: {
    link: Link; owner: ReturnType<typeof preparation>; waiting: boolean;
    end: number; countdownUntil?: number; offset: number;
  };
  private seat?: Seat;
  private pending?: Submission;
  private waiting?: TypingRunSummary["wordLogs"];
  private sending?: AbortController;
  private deadline?: number;
  private reported?: (cause: Disconnect) => void;
  private finished = false;
  private revision?: number;
  private prepared?: ReturnType<typeof preparation>;
  private requested?: ReturnType<typeof preparation>;

  private sample?: Link["race"];
  private sent = 0;
  private correct = 0;
  private misses = 0;

  // Keep the candidate, not an acknowledgement. A waiting snapshot can
  // predate the request even when delivered after it.
  requestPreparation(seat: Seat, revision: number) {
    if (seat.inputProof) this.requested = preparation(seat, revision);
  }

  // Freeze each completed second before counting the next keystroke.
  // The animation also invokes this while the player is idle.
  sampleAt = (elapsedMs: number) => {
    const second = Math.floor(elapsedMs / 1000);
    if (!this.state.run?.leg || !this.round || !this.sample || this.state.suspended ||
        second <= this.sent || second >= 60) return;
    this.sent = second;
    this.sample({type:"sample", roundId:this.round.id, second, correctKeys:this.correct, missKeys:this.misses});
  };
  judge = (_key: string, result:{accepted:boolean}, elapsedMs:number) => {
    this.sampleAt(elapsedMs);
    if (result.accepted) this.correct++;
    else this.misses++;
  };

  subscribe = (fn: () => void) => {
    this.subscribers.add(fn);
    return () => { this.subscribers.delete(fn); };
  };
  snapshot = () => this.state;
  private show(next: Screen) {
    this.state = next;
    this.subscribers.forEach(fn => fn());
  }

  suspend() {
    this.fixed.suspend();
    this.sending?.abort();
    this.sending = undefined;
    this.seat = undefined;
    this.reported = undefined;
    if (this.state.relayCue) this.show({suspended:true});
    else if (this.round && !this.state.suspended) this.show({...this.state, suspended:true});
  }

  clear() {
    this.fixed.clear();
    this.finished = true;
    this.reservation = undefined;
    this.prepared = this.requested = undefined;
    this.sending?.abort();
    window.clearTimeout(this.deadline);
    this.waiting = this.round = this.pending = this.sending = this.seat = this.reported = undefined;
    this.show({});
  }

  private settle(notice: string) {
    this.reservation = undefined;
    this.sending?.abort();
    this.waiting = this.pending = this.sending = undefined;
    window.clearTimeout(this.deadline);
    this.show({notice, suspended:this.state.suspended});
  }

  sync(seat: Seat, link: Link, report: (cause: Disconnect) => void) {
    const {view, clock} = link;
    if (view && (!sameRoom(seat, view) || link.expired?.())) return;
    if (view && (view.match.config.mode === "cup" || view.match.config.mode === "series") && view.revision !== this.revision) {
      if (this.revision !== undefined && view.revision < this.revision) return;
      if (this.revision !== undefined) this.clear();
      this.finished = false;
      this.revision = view.revision;
    }
    if (this.finished) return;
    if (this.fixed.match || (view?.match.config.mode === "relay" && view.match.config.wordsPerLeg !== undefined)) {
      this.fixed.sync(seat, link);
      return;
    }
    if (!view) {
      if (this.state.relayCue) this.show({});
      else if (this.state.run) this.show({...this.state, reconnecting:true});
      return;
    }
    // A delayed game frame can still start this document's prepared
    // input, on the original clock. A different page never inherits it.
    const self = view.roster.find(p => p.seatNumber === seat.seatNumber);
    if (this.reservation && view.phase !== "playing" && !view.game?.receipt) return this.clear();
    if (view.phase === "lobby" || view.phase === "break" ||
        (!this.reservation && view.phase === "playing" && view.race && self?.leg && self.leg > view.race.leg)) {
      this.prepared = view.role === "player" && self?.self && self.confirmed && seat.inputProof ?
        preparation(seat, view.revision) : undefined;
      return;
    }
    if (view.cup && view.phase === "playing" && !view.game && !this.round) return;
    this.sample = link.race;
    if (view.race && view.phase === "playing" && !view.game && !this.round) return;
    // The room enters saving at time-up, before clients necessarily
    // receive their last tick. Accept only the attempt already in progress.
    const collecting = this.round && (view.phase === "saving" || view.phase === "checking");
    if (view.phase !== "playing" && !collecting) return this.clear();
    const game = view.game;
    if (this.round && (game?.roundId !== this.round.id || seat.inputProof !== this.round.inputProof ||
        seat.screenProof !== this.round.screenProof)) return this.clear();
    if (game?.receipt) {
      this.clear();
      this.show({notice:receiptNotice[game.receipt]});
      return;
    }
    if (!self || !game || !seat.inputProof) {
      this.clear();
      this.show({notice:unavailable});
      return;
    }
    this.reported = report;
    this.seat = seat;
    if (this.round && !this.reservation) {
      const {finish} = this.round;
      updateFinish(finish, link);
      finish.ended ||= !!collecting || (!!view.race && !!this.state.run?.leg && view.race.leg > this.state.run.leg) ||
        reachedFinish(finish);
      // A positive resync after reauthentication can restore this exact
      // screen only. Never move its start, deadline, input or word order.
      if (this.state.suspended || this.state.reconnecting) this.show({...this.state, suspended:false, reconnecting:false});
      if (this.waiting) {
        const wordLogs = this.waiting;
        this.waiting = undefined;
        this.send({ ...seat, inputProof:seat.inputProof, action:"scores", roundId:this.round.id,
          operationId:crypto.randomUUID(), wordLogs });
      } else if (this.pending && !this.sending) {
        const newer = this.pending.seatVersion !== seat.seatVersion;
        this.pending = {...this.pending, ...seat, inputProof:seat.inputProof};
        if (newer && this.pending.action === "scores") this.pending.operationId = crypto.randomUUID();
        this.send(this.pending);
      }
      return;
    }
    // New snapshots after the first submission omit the prompts. Do not
    // discard the original page's pending upload or its final timer tick.
    if (!game.words?.length || !game.order?.length) {
      this.clear();
      this.show({notice:unavailable});
      return;
    }
    const reservation = this.reservation;
    const previous = reservation?.link.view?.game;
    if (reservation && (!previous || previous.startsAt !== game.startsAt || previous.endsAt !== game.endsAt ||
        JSON.stringify(previous.words) !== JSON.stringify(game.words) ||
        JSON.stringify(previous.order) !== JSON.stringify(game.order))) return this.clear();
    const prompts = game.words;
    const words = game.order.map(index => prompts[index]);
    // A request can replace a missed waiting acknowledgement only when
    // the room sends this screen the current player's unsubmitted prompts.
    const prepared = reservation?.owner ?? this.requested ?? this.prepared;
    const reject = () => { if (reservation) this.clear(); };
    if (view.role !== "player" || !self.self || !self.confirmed ||
        (prepared && (!sameRoom(prepared, seat) || prepared.revision !== view.revision ||
          prepared.seatNumber !== seat.seatNumber || prepared.screenProof !== seat.screenProof ||
          prepared.inputProof !== seat.inputProof))) return reject();
    if (view.match.config.mode === "relay") {
      const {race} = view;
      if (!race || race.absent || !self.leg || race.leg !== self.leg ||
          relayTiming(race.firstStartsAt, self.leg).startsAt !== game.startsAt) return reject();
    }
    if (view.match.config.mode === "cup") {
      const current = view.cup?.current;
      const index = current?.slots.indexOf(self.name) ?? -1;
      if (!current || index < 0 || !current.slots[index ^ 1] || current.answers ||
          (view.cup?.me !== undefined && view.cup.me !== self.name)) return reject();
    }
    if (view.series?.me !== undefined && view.series.me !== self.name) return reject();
    if (reservation) {
      reservation.link = link;
      if (this.round) updateFinish(this.round.finish, link);
      if (!reservation.waiting) {
        if (this.state.suspended || this.state.reconnecting) this.show({...this.state, suspended:false, reconnecting:false});
        return;
      }
    }
    if (!clock.ready || link.expired?.()) return;
    const startMs = clock.latestLocal(game.startsAt);
    // A midpoint can fall on either side of time-up. Keep the preparation
    // while the bounds straddle it, then recheck the current frame in full.
    const now = performance.now();
    const timing = link.gameTiming?.(game.endsAt, now);
    const lower = timing?.lower ?? clock.lowerBound(now);
    if (lower >= game.endsAt) return this.tooLate();
    if (timing?.awaitingSample || !((timing?.upper ?? clock.upperBound(now)) < game.endsAt)) return;
    const run = {startMs, count:view.race && view.match.config.mode === "relay" ? view.match.config.teamCount ?? 2 : view.roster.length,
      words, packId:view.match.packId, wins:view.match.config.mode === "wins", team:self.team, leg:self.leg, ...(view.cup && {cup:view.cup.current?.number}),
      ...(view.match.config.mode === "relay" && self.team && self.leg && {
        runner: { id:view.matchId, team:self.team, leg:self.leg, teamSize:view.match.config.teamSize,
          name:self.name, startsAt:game.startsAt },
      }),
      ...(view.series && {series:view.series.rounds.length+1})};
    this.reserve(run, seat, link, !!prepared, now, lower, timing);
  }

  private tooLate() {
    this.clear();
    this.show({notice:"開始の合図に間に合いませんでした。結果の発表をお待ちください。"});
  }

  private reserve(run: Omit<Run,"now" | "roomEnded">, seat: Seat, link: Link, prepared: boolean, now: number, lower: number,
      timing?: ReturnType<NonNullable<Link["gameTiming"]>>) {
    const {clock} = link;
    const game = link.view?.game;
    if (!link.view || !game || !seat.inputProof) return this.clear();
    let startMs = run.startMs;
    const midpointDeadline = timing ? timing.midpointEnd + LIVE_GRACE : clock.local(game.endsAt + LIVE_GRACE);
    // A backwards projection can expire before the first render. Once
    // play has definitely begun, preserve all guaranteed time on first sync.
    const guaranteedUntil = timing?.earliestEnd ?? clock.earliestLocal(game.endsAt);
    const lateStart = prepared && lower >= game.startsAt;
    if (lateStart) {
      startMs = Math.max(startMs, guaranteedUntil - LIVE_DURATION);
    }
    if (!(startMs + (prepared ? LIVE_DURATION : 0) > now) || !Number.isFinite(startMs) ||
        game.endsAt - game.startsAt !== LIVE_DURATION || run.words.some(word => !word)) {
      return this.tooLate();
    }
    // Even before the start, asymmetric probes can put the midpoint
    // deadline before the frozen finish. Allow for the final interval tick.
    // Round the projected finish down so the start timer's
    // fractional drift allowance cannot round an exact cutoff up a tick.
    // The room still decides whether the score arrived in time.
    const finish = startMs + LIVE_DURATION;
    const submitBy = Math.max(midpointDeadline, Math.floor(finish) + LIVE_GRACE);
    this.reservation = {link, owner:preparation(seat,link.view.revision), waiting:false,
      end:game.endsAt, countdownUntil:startMs > now ? guaranteedUntil : undefined, offset:timing?.clockOffset ?? Date.now() - performance.now()};
    const arm = (at: number) => {
      window.clearTimeout(this.deadline);
      this.deadline = window.setTimeout(() => this.settle("提出を確認できませんでした。結果の発表をお待ちください。"),
        Math.max(0, Math.ceil(submitBy - at)));
    };
    // sync has verified the seat, screen, round, prompts and times. A fresh
    // start estimate must not discard a cutoff learned before login.
    const room: Finish = this.round ? {...this.round.finish} :
      {clock, end:game.endsAt, ended:false, previous:Infinity};
    updateFinish(room, link);
    const read = turnClock(now, room, at => {
      if (this.round?.now === read && !this.reservation) arm(at);
    });
    this.round = {finish:room, id:game.roundId, inputProof:seat.inputProof, screenProof:seat.screenProof,
      submitBy, withdrawBy:midpointDeadline - LIVE_GRACE, now:read};
    arm(now);
    this.show({run:{...run,startMs,now:read,roomEnded:()=>room.ended}});
  }

  private begin(stage: symbol) {
    this.reservation = undefined;
    this.show({...this.state, activeStage:stage});
    return true;
  }

  confirmStart(run: Run, stage: symbol, now = performance.now()) {
    const reservation = this.reservation;
    if (!reservation || this.state.run !== run || this.state.suspended) return false;
    const {link, end} = reservation;
    const {clock} = link;
    const wait = (awaitingSample = false) => {
      reservation.waiting = true;
      // Preserve only the pre-start display. No active run or prompts while
      // the clock sample is pending, and no carryover on disconnect or expiry.
      const left = run.startMs - now;
      const untilTwo = left - (RELAY_HANDOFF - 1000);
      if (awaitingSample && run.runner && untilTwo > 0 && left <= RELAY_HANDOFF) {
        const {runner, startMs, count, packId, wins, team, leg} = run;
        const screen = {relayCue:{runner, startMs, count, packId, wins, team, leg}};
        this.show(screen);
        // A delayed sample must not advance an unconfirmed countdown.
        window.setTimeout(() => {
          if (this.state === screen) this.show({});
        }, Math.ceil(untilTwo));
      } else this.show({});
      return false;
    };
    if (this.state.reconnecting || link.expired?.()) return wait();
    // Resetting the estimator alone does not invalidate an on-time
    // countdown. Only rely on its previous bound if neither clock jumped.
    if (!clock.ready) {
      if (link.gameTiming || reservation.countdownUntil === undefined || now >= reservation.countdownUntil ||
          now >= run.startMs + LIVE_DURATION || Math.abs(Date.now() - now - reservation.offset) > 1) return wait();
      return this.begin(stage);
    }
    const timing = link.gameTiming?.(end, now);
    const lower = timing?.lower ?? clock.lowerBound(now);
    if (lower >= end) {
      this.missed(run);
      return false;
    }
    if (timing?.awaitingSample || !((timing?.upper ?? clock.upperBound(now)) < end)) return wait(timing?.awaitingSample);
    // A heartbeat may already have measured the time spent asleep.
    // Reproject the unconsumed reservation before giving it to the engine.
    // An observed gap can trigger a check early, never a start on its own.
    if (now < run.startMs || now >= run.startMs + LIVE_DURATION ||
        (timing?.clockOffset !== undefined && timing.clockOffset !== reservation.offset)) {
      if (!this.seat) return wait();
      this.reserve({...run,startMs:clock.latestLocal(end - LIVE_DURATION)}, this.seat, link, true, now, lower, timing);
      return false;
    }
    return this.begin(stage);
  }

  missed = (run = this.state.run) => {
    if (run && run === this.state.run && this.reservation)
      this.settle("開始の合図を確認できませんでした。結果の発表をお待ちください。");
  };
  abort = (_elapsed?: number, at?: number) => {
    if (!this.state.run || !this.round || !this.seat || this.state.suspended || this.sending) return false;
    // The midpoint can precede the engine's finish. Only consume the
    // attempt if the first withdrawal can use this same clock sample.
    const first = at ?? this.round.now();
    if (first >= this.round.withdrawBy) return false;
    this.reservation = undefined;
    this.show({notice:"棄権を確認しています。"});
    this.send({ ...this.seat, inputProof:this.round.inputProof, action:"withdraw", roundId:this.round.id }, first);
    return true;
  };
  complete = ({wordLogs}: TypingRunSummary, at?: number) => {
    if (!this.state.run || !this.round) return;
    this.reservation = undefined;
    const suspended = this.state.suspended;
    this.show({notice:checking, suspended});
    const seat = this.seat;
    if (!seat) {
      // Authentication expired before time ran out. Keep the final logs
      // only until the original deadline, for this same screen.
      this.waiting = wordLogs;
      return;
    }
    this.send({ ...seat, inputProof:this.round.inputProof, action:"scores", roundId:this.round.id,
      operationId:crypto.randomUUID(), wordLogs }, at);
  };

  private send(command: Submission, at?: number) {
    if (!this.round || this.state.suspended || this.sending) return;
    const until = command.action === "withdraw" ? this.round.withdrawBy : this.round.submitBy;
    const {now} = this.round;
    const first = at ?? now();
    if (first >= until) return this.settle("期限を過ぎました。結果の発表をお待ちください。");
    this.pending = command;
    const controller = new AbortController();
    this.sending = controller;
    const signal = controller.signal;
    const sendOnce = async (sample = now()) => {
      const remaining = Math.ceil(until - sample);
      if (signal.aborted || remaining <= 0) return;
      try {
        const response = await live(command, AbortSignal.any([signal, AbortSignal.timeout(remaining)]));
        if (signal.aborted) return;
        if (response.status === "scores") return this.settle(receiptNotice[response.receipt]);
        if (response.status === "ok" && command.action === "withdraw") return this.settle(receiptNotice.withdrawn);
        const cause = disconnectReason(response);
        if (cause) return this.reported?.(cause);
        if (response.status === "denied") {
          if (response.reason !== "early" && response.reason !== "throttled") {
            this.settle("受付を確認できませんでした。結果の発表をお待ちください。");
          }
        }
      } catch { /* Retry only the same submission, before the frozen cutoff. */ }
    };
    // Leave a slow upload in flight and hedge once, as in a temporary room.
    const backup = window.setTimeout(() => void sendOnce(), LIVE_GRACE / 2);
    const submit = async () => {
      let delay = 100;
      for (let sample = first; !signal.aborted && sample < until; sample = now()) {
        await sendOnce(sample);
        if (signal.aborted) break;
        await pause(delay, signal);
        delay = Math.min(600, delay * 2);
      }
    };
    void submit().catch(() => {}).finally(() => window.clearTimeout(backup));
  }
}
