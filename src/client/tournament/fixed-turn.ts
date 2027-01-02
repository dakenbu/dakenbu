import type { FixedRelayInput, FixedRelayView } from "../../shared/fixed-relay-live";
import type { Seat } from "../../shared/tournament/live";
import { ExchangePrompt } from "../live/ExchangePrompt";
import { FixedRelayAttempt } from "../live/fixed-relay-session";
import type { FixedResponse, Link } from "./connection";

type Submission = Extract<FixedRelayInput, {type:"fixed-submit"}>;
type Withdrawal = Extract<FixedRelayInput, {type:"fixed-withdraw"}>;
type Receipt = Pick<Submission, "id" | "leg" | "submission">;
type Status = "unsent" | "sent" | "checking" | "pending" | "missing" | "accepted" | "rejected";

// The authenticated state already bounds the start of the called turn.
// Pongs refine this time. A retry still needs a safe upper bound too.
export function hasFixedTurnTime(clock: Link["clock"]) {
  return Number.isFinite(clock.lowerBound());
}

// Owned by one SeatAccess and kept above both role-specific React trees.
// The server binds the called keyboard to the original screen + input proof,
// even when a verified return rotates the transport's seat version.
export class FixedTurn {
  play?: FixedRelayAttempt;
  match?: FixedRelayView;
  status?: Status;
  suspended = false;
  private owner?: Pick<Seat, "seatNumber" | "screenProof" | "inputProof">;
  private link?: Link;
  private receipt?: Receipt;
  private submission?: Submission;
  private withdrawal?: Withdrawal;
  private nextCheck?: number;
  private query = 0;
  private sender?: Link["race"];
  private withdrawalSync = 0;
  private heldReply?: FixedResponse;
  private revision = 0;
  private subscribers = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.subscribers.add(fn);
    return () => { this.subscribers.delete(fn); };
  };
  snapshot = () => this.revision;
  private changed = () => {
    this.revision++;
    this.subscribers.forEach(fn => fn());
  };

  get online() {
    return !!this.link?.fixed && !this.suspended && !this.link.reconnecting &&
      hasFixedTurnTime(this.link.clock) && !this.link.expired?.();
  }

  private get active() {
    const me = this.match?.me;
    return this.online && this.link?.view?.phase === "playing" && me?.phase === "active" &&
      !!me.turn && !!this.play && performance.now() < this.play.deadlineMs;
  }

  // A retry must arrive inside this leg. The estimate used to schedule
  // the last possible keypress cannot prove the deadline is still ahead.
  private get beforeDeadline() {
    if (!this.active || !this.link || !this.match) return false;
    const timing = this.link.gameTiming?.(this.match.deadline, performance.now());
    return !timing?.awaitingSample && (timing?.upper ?? this.link.clock.upperBound()) < this.match.deadline;
  }

  get canRetry() {
    return this.beforeDeadline && this.play?.phase === "rejected" && !this.match?.me?.checking;
  }
  get canRepeatWithdrawal() {
    return this.beforeDeadline && !!this.withdrawal && this.status === "pending";
  }
  get canCheck() {
    return this.online && !!this.receipt && this.status !== "unsent" &&
      (this.status !== "missing" || (this.beforeDeadline && !!this.submission));
  }

  private send = (input: FixedRelayInput) => this.online && !!this.link?.fixed?.(input);

  private begin = (input: Submission | Withdrawal) => {
    this.status = "unsent";
    this.heldReply = undefined;
    this.receipt = this.submission = this.withdrawal = undefined;
    if (input.type === "fixed-submit") {
      const {id, leg, submission} = input;
      this.receipt = {id, leg, submission};
      this.submission = input;
    } else this.withdrawal = input;
    this.transmit();
  };

  private transmit(resend = false) {
    const input = this.submission ?? this.withdrawal;
    if (!this.active || !input || (this.submission && this.match?.me?.checking)) return;
    // A closed socket has not queued the frame. Preserve the previous
    // state: an unsent finish can be sent on return, a resend needs a lookup.
    if (this.send(input)) {
      this.status = "sent";
      if (this.withdrawal) this.withdrawalSync = this.link?.syncId ?? 0;
      // After a confirmed missing receipt the player controls further checks.
      this.nextCheck = resend ? undefined : performance.now() + 1000;
    }
    this.changed();
  }

  check = () => {
    if (!this.canCheck || !this.receipt) return;
    const query = this.query + 1;
    if (this.send({type:"fixed-receipt", ...this.receipt, query})) {
      this.nextCheck = undefined;
      this.query = query;
      this.status = "checking";
    }
    this.changed();
  };

  reply = (message: FixedResponse, source?: Link["race"]) => {
    if (source && source !== this.sender) return;
    if (!this.receipt || message.id !== this.receipt.id) return;
    const {submission, leg} = this.receipt;
    if (message.type === "fixed-receipt") {
      if (message.receipt.id !== submission || message.receipt.leg !== leg) return;
    } else if (this.status !== "checking" || message.query !== this.query ||
               message.submission !== submission || message.leg !== leg) return;
    // A login check or a resync may temporarily hide this same socket.
    // Revalidate its answer after restoring the view. A final decision
    // takes precedence over a lookup for the same submission.
    if (!this.online) {
      if (source && this.heldReply?.type !== "fixed-receipt") this.heldReply = message;
      return;
    }
    if (message.type === "fixed-receipt") {
      const answer = message.receipt;
      this.status = answer.accepted ? "accepted" : "rejected";
      this.nextCheck = this.receipt = this.submission = undefined;
      this.play?.receipt(answer);
    } else {
      this.status = message.type === "fixed-pending" ? "pending" : "missing";
      // One missing reply permits one identical send. Silence or a pending
      // reply never does. A second loss requires the player's explicit check.
      if (this.status === "missing" && this.beforeDeadline && !this.match?.me?.checking && this.submission) {
        this.transmit(true);
        return;
      }
    }
    this.changed();
  };

  retry = () => { if (this.canRetry) this.play!.retry(); };
  repeatWithdrawal = () => {
    if (this.canRepeatWithdrawal) this.transmit();
  };

  tick = () => {
    if (this.suspended || !this.match) return;
    this.play?.tick();
    if (this.nextCheck === undefined || performance.now() < this.nextCheck) return;
    if (this.withdrawal) {
      if (this.online && this.link?.refresh?.()) this.nextCheck = undefined;
    } else this.check();
  };

  suspend() {
    if (!this.match || this.suspended) return;
    this.link = undefined;
    this.suspended = true;
    this.changed();
  }

  clear() {
    if (!this.match) return;
    this.match = this.link = this.owner = this.play = this.receipt = undefined;
    this.submission = this.withdrawal = this.nextCheck = this.status = undefined;
    this.sender = undefined;
    this.suspended = false;
    this.heldReply = undefined;
    this.withdrawalSync = 0;
    this.changed();
  }

  sync(seat: Seat, link: Link) {
    const {view} = link;
    if (!view) {
      if (this.link) {
        this.link = undefined;
        this.changed();
      }
      return;
    }
    const match = view.fixedRelay, me = match?.me;
    const self = view.roster.find(p => p.self && p.seatNumber === seat.seatNumber);
    if (!match || !me || view.role !== "player" || !self || !seat.inputProof ||
        me.seat !== "here" || me.seatVersion !== seat.seatVersion || me.team !== self.team || me.leg !== self.leg ||
        view.match.config.mode !== "relay" || view.match.config.wordsPerLeg !== match.config.wordsPerLeg ||
        (this.owner && (this.owner.screenProof !== seat.screenProof || this.owner.inputProof !== seat.inputProof ||
          this.owner.seatNumber !== seat.seatNumber || this.match?.id !== match.id ||
          this.match.me?.team !== me.team || this.match.me.leg !== me.leg))) return this.clear();
    if (!hasFixedTurnTime(link.clock)) return;
    // A state resync temporarily removes the view on the same socket.
    // The sender is stable for that socket, unlike the per-view Link.
    const reconnected = !!this.match && this.sender !== link.race;
    const left = !!this.play && !me.turn;
    // Handoff and login recovery can bring the first check forward,
    // but neither should replace a query already sent on this socket.
    const firstCheck = this.nextCheck !== undefined &&
      (left || this.suspended || performance.now() >= this.nextCheck);
    const held = reconnected ? undefined : this.heldReply;
    this.heldReply = undefined;
    this.sender = link.race;
    this.link = link;
    this.match = match;
    this.suspended = false;
    this.owner ??= {seatNumber:seat.seatNumber, inputProof:seat.inputProof, screenProof:seat.screenProof};
    if (me.phase === "active" && me.turn && view.phase === "playing") {
      const clock = link.fixedClock ?? link.clock;
      if (!this.play && !me.checking && !this.receipt && !this.status) {
        this.play = new FixedRelayAttempt(match, me, ExchangePrompt, clock, this.send, this.changed, this.begin);
      } else this.play?.useClock(clock);
    } else {
      // No further input after the deadline or handoff. Retain only the
      // original submission number for a delayed receipt or status check.
      this.play = this.submission = undefined;
      if (this.withdrawal) {
        this.withdrawal = this.nextCheck = this.status = undefined;
      }
    }
    if (held) this.reply(held);
    else if (this.status === "unsent") {
      if (this.beforeDeadline) this.transmit();
      else if (left) this.receipt = undefined;
    } else if (this.receipt && (reconnected || firstCheck)) this.check();
    // Rechecking login can resume on the exact same pre-withdrawal
    // view. Only a later acknowledged sync or a new socket is fresh.
    else if (this.withdrawal && (reconnected || (link.syncId ?? 0) > this.withdrawalSync)) {
      this.status = "pending";
      this.nextCheck = undefined;
    }
    this.changed();
  }
}
