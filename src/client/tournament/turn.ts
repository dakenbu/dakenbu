import type { ExchangeTeam } from "../../shared/exchange";
import { LIVE_DURATION, LIVE_GRACE, type LiveReceipt } from "../../shared/room-live";
import type { LiveCommand, Seat } from "../../shared/tournament/live";
import type { WordItem } from "../../shared/types";
import type { TypingRunSummary } from "../components/TypingGame";
import type { Disconnect, Link } from "./connection";
import { disconnectReason, live, pause } from "./transport";

type Submission = Extract<LiveCommand, {action:"scores" | "withdraw"}>;
type Run = {
  startMs: number; count: number; words: WordItem[]; packId: string; wins: boolean; team?: ExchangeTeam; cup?: number; series?:number; leg?:number;
};
type Screen = {
  run?: Run;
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
  private state: Screen = {};
  private readonly subscribers = new Set<() => void>();
  private round?: { id:string; inputProof:string; screenProof:string; submitBy:number };
  private seat?: Seat;
  private pending?: Submission;
  private waiting?: TypingRunSummary["wordLogs"];
  private sending?: AbortController;
  private deadline?: number;
  private reported?: (cause: Disconnect) => void;
  private finished = false;
  private revision?: number;
  private prepared?: {revision:number; screen:string; input:string};
  private sample?: Link["race"];
  private sent = 0;
  private correct = 0;
  private misses = 0;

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
    this.sending?.abort();
    this.sending = undefined;
    this.seat = undefined;
    this.reported = undefined;
    if (this.round && !this.state.suspended) this.show({...this.state, suspended:true});
  }

  clear() {
    this.finished = true;
    this.prepared = undefined;
    this.sending?.abort();
    window.clearTimeout(this.deadline);
    this.waiting = this.round = this.pending = this.sending = this.seat = this.reported = undefined;
    this.show({});
  }

  private settle(notice: string) {
    this.sending?.abort();
    this.waiting = this.pending = this.sending = undefined;
    window.clearTimeout(this.deadline);
    this.show({notice, suspended:this.state.suspended});
  }

  sync(seat: Seat, link: Link, report: (cause: Disconnect) => void) {
    const {view, clock} = link;
    if (view && (view.match.config.mode === "cup" || view.match.config.mode === "series") && view.revision !== this.revision) {
      if (this.revision !== undefined && view.revision < this.revision) return;
      this.clear();
      this.finished = false;
      this.revision = view.revision;
    }
    if (this.finished) return;
    if (!view) {
      if (this.state.run) this.show({...this.state, reconnecting:true});
      return;
    }
    // A delayed game frame can still start this document's prepared
    // input, on the original clock. A different page never inherits it.
    const self = view.roster.find(p => p.seatNumber === seat.seatNumber);
    if (view.phase === "lobby" || view.phase === "break" ||
        (view.phase === "playing" && view.race && self?.leg && self.leg > view.race.leg)) {
      this.prepared = self?.confirmed && seat.inputProof ?
        {revision:view.revision,screen:seat.screenProof,input:seat.inputProof} : undefined;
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
    if (this.round) {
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
    if (!clock.ready) return;
    const startMs = clock.latestLocal(game.startsAt);
    const submitBy = clock.local(game.endsAt + LIVE_GRACE);
    const prompts = game.words;
    const words = game.order.map(index => prompts[index]);
    const prepared = this.prepared?.revision === view.revision && this.prepared.screen === seat.screenProof &&
      this.prepared.input === seat.inputProof;
    if (!(startMs + (prepared ? LIVE_DURATION : 0) > performance.now()) || !Number.isFinite(startMs) ||
        game.endsAt - game.startsAt !== LIVE_DURATION || words.some(word => !word)) {
      this.clear();
      this.show({notice:"開始の合図に間に合いませんでした。結果の発表をお待ちください。"});
      return;
    }
    this.round = {id:game.roundId, inputProof:seat.inputProof, screenProof:seat.screenProof, submitBy};
    this.deadline = window.setTimeout(() => this.settle("提出を確認できませんでした。結果の発表をお待ちください。"),
      Math.max(0, Math.ceil(submitBy - performance.now())));
    this.show({run:{startMs, count:view.race && view.match.config.mode === "relay" ? view.match.config.teamCount ?? 2 : view.roster.length,
      words, packId:view.match.packId, wins:view.match.config.mode === "wins", team:self.team, leg:self.leg, ...(view.cup && {cup:view.cup.current?.number}),
      ...(view.series && {series:view.series.rounds.length+1})}});
  }

  missed = () => this.settle("開始の合図を確認できませんでした。結果の発表をお待ちください。");
  abort = () => {
    if (!this.state.run || !this.round || !this.seat) return;
    this.show({notice:"棄権を確認しています。"});
    this.send({ ...this.seat, inputProof:this.round.inputProof, action:"withdraw", roundId:this.round.id });
  };
  complete = ({wordLogs}: TypingRunSummary) => {
    if (!this.state.run || !this.round) return;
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
      operationId:crypto.randomUUID(), wordLogs });
  };

  private send(command: Submission) {
    if (!this.round || this.state.suspended || this.sending) return;
    const until = this.round.submitBy - (command.action === "withdraw" ? LIVE_GRACE : 0);
    if (performance.now() >= until) return this.settle("期限を過ぎました。結果の発表をお待ちください。");
    this.pending = command;
    const controller = new AbortController();
    this.sending = controller;
    const signal = controller.signal;
    const sendOnce = async () => {
      const remaining = Math.ceil(until - performance.now());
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
      while (!signal.aborted && performance.now() < until) {
        await sendOnce();
        if (signal.aborted) break;
        await pause(delay, signal);
        delay = Math.min(600, delay * 2);
      }
    };
    void submit().catch(() => {}).finally(() => window.clearTimeout(backup));
  }
}
