import type { FixedReceipt } from "../../shared/fixed-relay";
import { fixedRelayLog, type FixedRelayInput, type FixedRelayView } from "../../shared/fixed-relay-live";
import type { ScheduledStart, TypingRunSummary } from "../components/TypingGame";
import type { RoomClock } from "./clock";
import { randomLiveId } from "./connection";
import type { loadExchangePrompt } from "./exchange";

type TurnClock = Pick<RoomClock, "latestLocal">;
type Runner = NonNullable<FixedRelayView["me"]>;
type Submission = Extract<FixedRelayInput, { type: "fixed-submit" }>;
type Inquiry = Extract<FixedRelayInput, { type: "fixed-receipt" }>;
export interface FixedCheck {
  request: Inquiry;
  team: Runner["team"];
  seatVersion: number;
  status: "checking" | "accepted" | "rejected" | "missing";
}
type Withdrawal = Extract<FixedRelayInput, { type: "fixed-withdraw" }>;
type Phase = "playing" | "checking" | "accepted" | "rejected" | "withdrawing" | "expired";

// Owned by a single mounted document. A socket replacement can resume the
// same keyboard and frozen submission. Nothing is written to browser storage.
export class FixedRelayAttempt {
  schedule: ScheduledStart;
  private lastDeadlineMs: number;
  // The timer and the keyboard share one bound, even if a better reply
  // arrives after the cue or the clock resets during reconnection.
  get deadlineMs() { return Math.min(this.lastDeadlineMs, this.clock.latestLocal(this.match.deadline)); }
  get durationSec() { return Math.max(0, this.deadlineMs - this.schedule.startMs) / 1000; }
  readonly words;
  phase: Phase = "playing";
  private unlocked = false;
  private completed = 0;
  private seq = 0;
  private nextSample: number;
  private nextSend = 0;
  private query = false;
  private submission?: Submission;
  private withdrawal?: Withdrawal;

  constructor(
    private readonly match: FixedRelayView,
    private readonly runner: Runner,
    readonly prompt: Awaited<ReturnType<typeof loadExchangePrompt>>,
    private clock: TurnClock,
    private readonly send: (message: FixedRelayInput) => boolean,
    private readonly changed: () => void,
    // Tournament delivery has explicit pending/missing responses and a
    // read-before-retry policy. Temporary rooms keep their own tick loop.
    private readonly deliver?: (input: Submission | Withdrawal) => void,
  ) {
    const turn = runner.turn!;
    const startMs = clock.latestLocal(turn.startsAt);
    this.words = turn.words;
    this.nextSample = startMs;
    // A midpoint estimate can be ahead on an asymmetric link. Keep the
    // conservative bound for disconnected play. Fresh samples can tighten it.
    this.lastDeadlineMs = clock.latestLocal(match.deadline);
    this.schedule = {
      startMs, count: match.config.teamCount, fixedWords: true,
      // A late cue may still be played until the common deadline.
      confirmStart: () => {
        if (this.phase !== "playing" || this.ended()) return false;
        if (!this.unlocked) {
          // Do not wait for an acknowledgement or replay this on reconnect.
          this.unlocked = true;
          this.send({ type: "fixed-start", id: match.id, leg: runner.leg });
        }
        return true;
      },
      onMissed: this.expire, roomEnded: this.ended,
    };
  }

  useClock(clock: TurnClock) {
    this.lastDeadlineMs = this.deadlineMs;
    this.clock = clock;
  }

  matches(view: FixedRelayView) {
    const { me } = view;
    return view.id === this.match.id && me?.team === this.runner.team && me.leg === this.runner.leg &&
      me.seat === "here" && me.seatVersion === this.runner.seatVersion;
  }

  private ended = () => performance.now() >= this.deadlineMs;

  private expire = () => {
    if (this.phase === "expired" || this.phase === "accepted") return;
    this.phase = "expired";
    this.changed();
  };

  wordComplete = () => { this.completed++; };

  finish = (summary: TypingRunSummary) => {
    if (this.phase !== "playing") return;
    const { id, config } = this.match;
    const logs = summary.wordLogs;
    if (this.ended() || logs.length !== config.wordsPerLeg || summary.completedWords !== logs.length ||
        !logs.every((log, i) => log.completed && log.wordId === this.words[i]?.id)) return this.expire();
    this.submission = {
      type: "fixed-submit", id, leg: this.runner.leg, submission: randomLiveId(),
      logs: logs.map(log => fixedRelayLog(config.packId, log)),
    };
    this.phase = "checking";
    this.dispatch(this.submission);
  };

  receipt(receipt: FixedReceipt) {
    if (this.phase !== "checking" || this.submission?.submission !== receipt.id || this.runner.leg !== receipt.leg) return;
    this.phase = receipt.accepted ? "accepted" : "rejected";
    this.changed();
  }

  retry = () => {
    if (this.phase !== "rejected" || !this.submission || this.ended()) return;
    this.submission = { ...this.submission, submission: randomLiveId() };
    this.phase = "checking";
    this.query = false;
    this.nextSend = 0;
    this.dispatch(this.submission);
  };

  withdraw = (reason: Withdrawal["reason"]) => {
    if ((this.phase !== "playing" && this.phase !== "rejected") || this.ended()) return;
    this.withdrawal = { type: "fixed-withdraw", id: this.match.id, leg: this.runner.leg, reason };
    this.phase = "withdrawing";
    this.nextSend = 0;
    this.dispatch(this.withdrawal);
  };

  private dispatch(input: Submission | Withdrawal) {
    if (this.deliver) this.deliver(input);
    else this.tick();
    this.changed();
  }

  // After handoff keep only this receipt key. The keyboard, prompts and
  // recorded logs must not be retained for another submission.
  pendingCheck(): FixedCheck | undefined {
    if (this.phase !== "checking" || !this.submission) return;
    const { id, leg, submission } = this.submission;
    return { request: { type: "fixed-receipt", id, leg, submission },
      team: this.runner.team, seatVersion: this.runner.seatVersion, status: "checking" };
  }

  // A successful write to the old socket does not prove delivery. Once
  // the new room view confirms this same leg, resend the identical record
  // immediately. If the leg is over the session keeps only pendingCheck().
  reconnected() {
    if (this.phase !== "checking") return;
    this.query = false;
    this.nextSend = 0;
  }

  private inquire() {
    const pending = this.pendingCheck();
    return pending && this.send(pending.request);
  }

  tick() {
    const now = performance.now();
    if (this.phase === "accepted" || this.phase === "expired") return;
    this.lastDeadlineMs = this.deadlineMs;
    if (this.deliver && (this.phase === "checking" || this.phase === "withdrawing")) return;
    if (now >= this.lastDeadlineMs) {
      if (this.phase !== "checking") return this.expire();
      if (now >= this.nextSend && this.inquire()) this.nextSend = now + 2000;
      return;
    }
    // A faster reply during the cue can prove an earlier safe start. Replace
    // the schedule to re-arm the keyboard timer, but never restart a live run.
    if (this.phase === "playing" && !this.unlocked) {
      const startMs = this.clock.latestLocal(this.runner.turn!.startsAt);
      if (startMs < this.schedule.startMs) {
        this.schedule = { ...this.schedule, startMs };
        this.nextSample = startMs;
        this.changed();
      }
    }
    if (this.phase === "playing" && this.unlocked && now >= this.nextSample && !document.hidden) {
      if (this.send({ type: "fixed-progress", id: this.match.id, leg: this.runner.leg, seq: ++this.seq,
        completed: this.completed })) this.nextSample = now + 1000;
    }
    if (now < this.nextSend) return;
    if (this.phase === "withdrawing" && this.withdrawal && this.send(this.withdrawal)) this.nextSend = now + 1000;
    if (this.phase !== "checking" || !this.submission) return;
    // Alternate inquiries and identical retransmissions. A silent socket
    // never gives permission to create a new arrival under a different ID.
    if (this.query ? this.inquire() : this.send(this.submission)) {
      this.query = !this.query;
      this.nextSend = now + (this.query ? 1000 : 500);
    }
  }
}
