import type { ExchangeRecord } from "../../../shared/exchange";
import { exchangeRules } from "../../../shared/exchange-rules";
import { LIVE_DURATION, LIVE_GRACE, LIVE_LEAD, TEMP_LIFETIME, type LivePack, type LiveReceipt } from "../../../shared/room-live";
import type { TotalResult } from "../../../shared/tournament";
import type { LiveReply, TournamentView } from "../../../shared/tournament/live";
import type { Identity, Recipient } from "../../tournament/ports";
import { labels, roundRevealAt, scoreSubmission } from "../round";
import { drawOrder } from "../scoring";
import { preset } from "../temporary-practice";
import { loginError, recipient, sameScope, type Actor, type Player } from "./lobby";
import { closed, deny, ok, pending, type Arrival, type Submission } from "./protocol";
import type { Room } from "./room";

type Evidence = { receipt: LiveReceipt; score?: number };
type Entry = {
  player: Player;
  name: string;
  input?: string;
  screen: string;
  receivedAt?: number;
  evidence?: Evidence;
  queue: Claim[];
  revoked: Set<string>;
};
type Claim = {
  seatNumber: number;
  entry: Entry;
  action: Submission["action"];
  arrived: number;
  version: number;
  returnProof: string;
  login: Identity | null;
  proof?: Evidence;
  operation?: string;
  denied?: boolean;
};

// A single simultaneous typing window, also used by each leg of a relay.
export class TotalRound {
  readonly id = crypto.randomUUID();
  readonly startsAt: number;
  readonly endsAt: number;
  private pack: LivePack;
  private order: number[];
  private entries: Entry[];
  private retry?: ReturnType<typeof setTimeout>;
  private verifying?: Promise<void>;
  private frozen = false;

  constructor(private room: Room, signal: number, private serverSignal: number,
    private wake: () => void, participants = room.lobby.players, seed?: number,
    private onWithdrawal?: (player: Player, acceptedAt: number) => void) {
    this.startsAt = signal + LIVE_LEAD;
    this.endsAt = this.startsAt + LIVE_DURATION;
    const { lobby } = room;
    this.pack = preset(lobby.info.match.packId, seed ?? lobby.expiresAt - TEMP_LIFETIME);
    this.order = drawOrder(this.pack);
    const names = labels(lobby.players);
    this.entries = participants.map(player => ({
      player, name: names[lobby.players.indexOf(player)], input: player.inputProof, screen: player.screenProof, queue: [], revoked: new Set<string>(),
    }));
  }

  private original(entry: Entry) {
    // A reload can invalidate the input proof while the start write is
    // unresolved. Two missing proofs never identify the original page.
    return !!entry.input && entry.player.inputProof === entry.input && entry.player.screenProof === entry.screen;
  }

  view(actor: Actor): NonNullable<TournamentView["game"]> {
    const entry = this.entries.find(e => e.player === actor);
    const playing = entry && this.original(entry);
    return {
      roundId: this.id, startsAt: this.serverSignal + LIVE_LEAD, endsAt: this.serverSignal + LIVE_LEAD + LIVE_DURATION,
      ...(entry?.evidence && { receipt: entry.evidence.receipt }),
      ...(playing && !entry.evidence && Date.now() < this.endsAt && { words: this.pack.words, order: this.order }),
    };
  }

  // Capture the page and return credential before reading the internal body.
  // The claim remains bound to this login even if the seat is later restored.
  pin(marker: Arrival, arrived: number): Claim | undefined {
    if (this.room.stopped || this.frozen || marker.generation !== this.room.scope.generation ||
      marker.roundId !== this.id || (marker.action === "scores" ?
        arrived < this.endsAt || arrived >= this.endsAt + LIVE_GRACE : arrived >= this.endsAt)) return;
    const entry = this.entries.find(e => e.player.number === marker.seatNumber);
    if (!entry || !this.original(entry) || entry.evidence || entry.queue.length >= 32) return;
    const { login, version, returnProof } = entry.player;
    const claim: Claim = { seatNumber: entry.player.number, entry, arrived, action: marker.action, login, version, returnProof };
    entry.queue.push(claim);
    this.room.pendingSubmissions.add(claim);
    return claim;
  }

  discard(claim: Claim) {
    const queue = claim.entry.queue;
    const i = queue.indexOf(claim);
    if (i >= 0) queue.splice(i, 1);
    this.room.pendingSubmissions.delete(claim);
    this.wake();
    if (queue.length) void this.process();
  }

  submit(cmd: Submission, identity: Identity | null, arrived: number, claim?: Claim): LiveReply | Promise<LiveReply> {
    if (this.room.stopped) return closed;
    const entry = this.entries.find(e => e.player.number === cmd.seatNumber);
    const reject = (response: LiveReply) => {
      if (claim) this.discard(claim);
      return response;
    };
    if (!entry?.input || cmd.roundId !== this.id || !sameScope(this.room.scope, cmd) ||
      entry.input !== cmd.inputProof || entry.screen !== cmd.screenProof ||
      (claim ? claim.entry !== entry || claim.action !== cmd.action || claim.version !== cmd.seatVersion ||
        claim.returnProof !== cmd.returnProof : this.room.lobby.resolve(cmd) !== entry.player)) return reject(deny("replaced"));
    const login = claim ? claim.login : entry.player.login;
    const error = loginError(login, identity);
    if (error) return reject(error);
    const who = recipient(login, String(cmd.seatNumber));
    if (entry.evidence) return this.receipt(entry, who, cmd.action);
    if (cmd.action === "scores" && arrived < this.endsAt) return reject(deny("early"));
    if (cmd.action === "scores" && entry.revoked.has(cmd.operationId)) return reject(deny("expired"));
    if (cmd.action === "scores") {
      // Body parsing may finish out of order. Only an earlier arrival may
      // supersede this claim, even if the same operation was sent twice.
      const earlier = claim ? entry.queue.slice(0, entry.queue.indexOf(claim)) : entry.queue;
      if (earlier.some(other => other.operation === cmd.operationId)) return reject(pending(500));
    }
    if (!claim) return deny("expired");
    if (cmd.action === "withdraw") {
      claim.proof = { receipt: "withdrawn" };
    } else {
      const result = scoreSubmission(this.pack, this.order, cmd.wordLogs);
      if (!result) return reject(deny());
      claim.operation = cmd.operationId;
      claim.proof = { receipt: result.receipt, score: result.score?.score };
    }
    // No keystroke log or request body crosses this asynchronous boundary.
    return this.decide(claim, who);
  }

  private async decide(claim: Claim, who: Recipient) {
    await this.process();
    if (this.room.stopped) return closed;
    if (claim.denied) return deny("login-required");
    if (!claim.entry.evidence) return pending(500);
    return this.receipt(claim.entry, who, claim.action);
  }

  private receipt(entry: Entry, who: Recipient, action: Submission["action"]) {
    return this.room.authorize(who, () => {
      if (action === "withdraw") return entry.evidence?.receipt === "withdrawn" ? ok : deny("expired");
      return { status: "scores", receipt: entry.evidence!.receipt };
    });
  }

  private process() {
    if (!this.verifying) {
      clearTimeout(this.retry);
      this.verifying = this.verify().finally(() => {
        this.verifying = undefined;
        if (!this.room.stopped && this.entries.some(e => e.queue[0]?.proof)) {
          this.retry = setTimeout(() => { void this.process(); }, 500);
        }
        this.wake();
      });
    }
    return this.verifying;
  }

  // One head per seat, in room arrival order. A timeout is not a rejection,
  // and a more recent login is never substituted into the outstanding check.
  private async verify() {
    const heads = this.entries.flatMap(({ queue }) => queue[0]?.proof ?
      [{ claim: queue[0], who: recipient(queue[0].login, String(queue[0].seatNumber)) }] : []);
    if (!heads.length || this.room.stopped) return;
    const grant = await this.room.grant(heads.map(h => h.who));
    if (!grant) return;
    for (const { claim, who } of heads) {
      const { entry } = claim;
      if (claim !== entry.queue[0] || !grant.freshForSubmission(who)) continue;
      if (!grant.allowed(who) || (claim.operation && entry.revoked.has(claim.operation))) {
        claim.denied = true;
        if (claim.operation) entry.revoked.add(claim.operation);
        entry.queue.shift();
        this.room.pendingSubmissions.delete(claim);
        continue;
      }
      entry.evidence = claim.proof;
      entry.receivedAt = claim.arrived;
      this.clearQueue(entry);
      if (entry.evidence?.receipt === "withdrawn") this.onWithdrawal?.(entry.player, Date.now());
    }
    this.room.changed();
  }

  revealAt(now: number) {
    if (this.entries.some(e => e.queue.length)) return Infinity;
    const receipts = this.entries.map(e => e.evidence?.receipt);
    const settled = receipts.every(Boolean) ? Math.max(this.endsAt, ...this.entries.map(e => e.receivedAt!)) : now;
    return roundRevealAt(this.endsAt, receipts, settled) ?? this.endsAt + LIVE_GRACE;
  }

  get empty() { return !this.entries.length; }

  has(player: Player) { return this.entries.some(entry => entry.player === player); }

  canSample(player: Player) {
    return !this.frozen && this.entries.some(entry =>
      entry.player === player && !entry.evidence && this.original(entry));
  }

  record(player: Player): ExchangeRecord {
    const evidence = this.entries.find(entry => entry.player === player)?.evidence;
    return evidence?.receipt === "accepted" ? { status: "accepted", score: evidence.score! } :
      { status: evidence?.receipt ?? "missing" };
  }

  result(): TotalResult | null {
    this.frozen = true;
    const config = this.room.lobby.info.match.config;
    if (config.mode !== "total" && config.mode !== "wins") throw new Error("Unsupported tournament match");
    const records = new Map<string, ExchangeRecord>();
    const lineup = this.entries.map(({ name, player }) => {
      const memberId = name;
      records.set(memberId, this.record(player));
      if (player.team !== "blue" && player.team !== "white") throw new Error("Unexpected team");
      return { memberId, name, team: player.team as "blue" | "white" };
    });
    // The draw contains the unique, frozen labels produced by labels().
    const { outcome, values, pairs } = exchangeRules.score(config, lineup, records, this.room.lobby.pairs);
    if (outcome === "void") return null;
    return { outcome, values: { blue: values.blue, white: values.white }, ...(pairs && { pairs }),
      players: lineup.map(({ memberId, name, team }, i) => ({ number: i + 1, name, team, ...records.get(memberId)! })) };
  }

  private clearQueue(entry: Entry) {
    for (const claim of entry.queue) this.room.pendingSubmissions.delete(claim);
    entry.queue.length = 0;
  }

  dispose() {
    clearTimeout(this.retry);
    this.frozen = true;
    for (const entry of this.entries) this.clearQueue(entry);
  }
}
