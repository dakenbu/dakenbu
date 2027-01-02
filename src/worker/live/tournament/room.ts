import { LIVE_HEARTBEAT } from "../../../shared/room-live";
import { HOST_GRACE } from "../../../shared/tournament";
import type { LiveReply } from "../../../shared/tournament/live";
import type { HeldControl, Identity, Recipient, RegistrationReply, Scope, Snapshot, TournamentRecords } from "../../tournament/ports";
import { arrivalVerdict, observeArrival, type ArrivalEvidence } from "./fixed-arrival";
import { Admission, type Permission } from "./admission";
import type { RelayDelivery } from "./relay";
import { TournamentProgress } from "./progress";
import { Connections, controlTransferred, type PresenceEvidence } from "./connections";
import { within, type Lease } from "./lease";
import { Lobby, RECONNECT_MS, connected, directorOf, loginError, loginOf, recipient, sameScope, target,
  type Actor, type Holder, type Restore } from "./lobby";
import { closed, deny, ok, pending, type Command, type RequestData } from "./protocol";

type ControlRequest = Extract<Command, { action: "open" | "open-status" | "takeover" | "takeover-status" }>;
type Takeover = Extract<Command, { action: "takeover" | "takeover-status" }>;

function matchesLogin(login: Identity | null, userId: Recipient["userId"], session: Identity["session"]) {
  return login !== null && login.userId === userId &&
    login.session.key === session.key && login.session.expires === session.expires;
}

function admissionTarget(id: string) {
  return id === "receipt" || id === "invite" || id === "exchange" || id === "owner";
}

function sameProgress(a: Snapshot, b: Snapshot) {
  return a.progressSeq === b.progressSeq && a.progressOperation === b.progressOperation &&
    a.phase === b.phase && a.attempt === b.attempt && a.choice === b.choice;
}

// A failed publication changes the choice and absence deadline without
// advancing progressSeq. An older poll may still be in flight.
function superseded(info: Snapshot, current: Snapshot) {
  return info.progressSeq < current.progressSeq || info.controlGeneration < current.controlGeneration ||
    (current.match.config.mode === "relay" && current.match.config.wordsPerLeg !== undefined &&
      info.phase === "playing" && current.phase === "playing" && (info.roomDeadline ?? 0) < (current.roomDeadline ?? 0)) ||
    info.attempt < current.attempt || info.choice < current.choice ||
    info.controlGeneration === current.controlGeneration && info.presenceSeq < current.presenceSeq ||
    info.progressSeq === current.progressSeq && current.absentAt !== null &&
      (info.absentAt === null || info.absentAt < current.absentAt);
}

type ClockSample = { sent: number; received: number; now: number; order: number };
type RelayClock = { lower: number; upper: number; sample: ClockSample };
type PlayerProof = { screen: symbol; login: Identity | null; local: number; now: number };
type PendingEvidence = ArrivalEvidence & { resume?: () => void; scheduled?: boolean };

// A single SQL reply may change the clock, revoke a session and also
// establish the original registration. Never drain halfway through it.
function recordArrival(evidence: PendingEvidence, facts: Partial<Pick<ArrivalEvidence, "clock" | "denied" | "positive" | "expired">>) {
  const before = arrivalVerdict(evidence);
  Object.assign(evidence, facts);
  if (!evidence.resume || evidence.scheduled || arrivalVerdict(evidence) === before) return;
  evidence.scheduled = true;
  queueMicrotask(() => {
    evidence.scheduled = false;
    evidence.resume?.();
  });
}

export class Room implements Permission {
  readonly lobby: Lobby;
  readonly sockets: Connections;
  private admission: Admission;
  private sequence = 0;
  private readonly clock: { opened: number; epoch: number };
  private earliestOffset: number;
  private latestOffset = Infinity;
  private relayClock?: RelayClock;
  private observation = 0;
  private playerProofs = new Map<string, PlayerProof[]>();
  private timer?: ReturnType<typeof setTimeout>;
  private nextWake = Infinity;
  private deadline = 0;
  private deadlineState: Snapshot;
  readonly pendingSubmissions = new Set<{ seatNumber: number; login: Identity | null; pin?: ReturnType<Room["pinArrival"]> }>();
  private pendingEntries = new Map<Recipient | symbol, { login: Identity; invalid: boolean }>();
  private revoked = new Map<string, { observedAt: number; checkedAt?: number }>();
  private control: { generation: number; held: number | null; denied: boolean };
  private roomDenied = false;
  private maintenance?: Promise<void>;
  readonly progress = new TournamentProgress(this);
  stopped = false;

  constructor(readonly scope: Scope, readonly records: TournamentRecords,
    private lease: Lease, public snapshot: Snapshot, holder: Holder, invite: string, verifier: string | undefined,
    private finish: (reason: "ended" | "quota" | "lost") => void) {
    this.deadlineState = snapshot;
    this.control = { generation: snapshot.controlGeneration, held: snapshot.heldControlGeneration, denied: !!snapshot.controlVacant };
    this.clock = { opened: Date.now(), epoch: snapshot.now };
    this.earliestOffset = snapshot.now - this.clock.opened;
    this.lobby = new Lobby(scope, snapshot.ownerId, holder, snapshot, invite);
    // Opening provides a receipt time but no dispatch time. Its lower
    // bound participates in detecting jumps from the very first read.
    if (this.lobby.fixedDraw) {
      this.relayClock = { lower: this.earliestOffset, upper: Infinity,
        sample: { sent: -Infinity, received: this.clock.opened, now: snapshot.now, order: this.observation } };
    }
    this.sockets = new Connections(this);
    this.admission = new Admission(this.lobby, this, verifier);
    this.schedule(0);
  }

  get beforeStart() { return this.progress.signup; }
  get available() { return !this.stopped && !this.roomDenied && this.deadlineState.remainingMs > 0 && this.lease.available; }
  changed() { this.sockets.changed(); }

  // Keep a single browser clock from the first lobby ping through the last
  // result. A delayed start reply cannot move the signal into the past.
  serverTime(at: number) { return this.clock.epoch + (at - this.clock.opened); }
  now() { return this.serverTime(Date.now()); }

  // With a steady offset, each D1 timestamp lies between send and receipt.
  // Intersect those bounds across reads. A slow open or a delayed fence
  // cannot undo better evidence or change the browser's running clock.
  private observeTime(now: number, sent: number, after: number) {
    if (!Number.isFinite(now) || !Number.isFinite(sent)) return false;
    const received = Date.now();
    const lower = now - received, upper = now - sent;
    this.earliestOffset = Math.max(this.earliestOffset, lower);
    this.latestOffset = Math.min(this.latestOffset, upper);
    const sample = { sent, received, now, order: ++this.observation };
    if (!this.lobby.fixedDraw) return sample;
    const previous = this.relayClock;
    if (!previous) {
      this.relayClock = { lower, upper, sample };
    } else if (lower <= previous.upper && upper >= previous.lower) {
      previous.lower = Math.max(previous.lower, lower);
      previous.upper = Math.min(previous.upper, upper);
      if (now >= previous.sample.now) previous.sample = sample;
    } else {
      // 'after' counts replies already received at dispatch, including
      // those in the same millisecond. Overlapping reads have no such
      // ordering, so keep the later D1 observation for current decisions.
      const prior = previous.sample;
      const ordered = sent > prior.received || (sent === prior.received && after >= prior.order);
      if (ordered || now > prior.now) {
        this.relayClock = { lower, upper, sample };
        this.progress.fixed?.clockChanged();
      }
    }
    // The current delivery clock can ignore an overtaken reading. An
    // earlier input still needs that possible time, even from another seat.
    // After an expiry reply, unrelated reads cannot narrow a straddling
    // interval. A clock step always adds a possibility.
    const expired = new Set<string>();
    const checkExpiry = (session?: Identity["session"]) => {
      if (session && session.expires <= now && !this.revoked.has(session.key)) expired.add(session.key);
    };
    for (const actor of this.lobby.actors()) checkExpiry(loginOf(actor)?.session);
    for (const { pin, login } of this.pendingSubmissions) {
      if (!pin) continue;
      checkExpiry(login?.session); // A verified return may have replaced this login.
      recordArrival(pin.evidence, { clock: observeArrival(pin.evidence.clock, {
        lower: pin.arrived + lower, upper: pin.arrived + upper,
      }, !pin.evidence.expired) });
    }
    if (expired.size) this.revokeAll([...expired], now);
    return sample;
  }

  // Preserve the original intersection for other formats and historical
  // diagnostics. After a jump only the current relay interval is usable.
  private get correctedClock() {
    return this.earliestOffset > this.latestOffset ? this.relayClock : undefined;
  }

  attendanceBounds(at: number) {
    const corrected = this.correctedClock;
    if (corrected) {
      return { lower: at + corrected.lower, upper: at + corrected.upper };
    }
    return { lower: this.d1LowerBound(at), upper: this.d1UpperBound(at) };
  }

  // Local instant by which D1 has definitely reached the target.
  localDeadline(target: number) { return target - this.earliestOffset; }
  // Convert a local socket expiry to the earliest possible D1 expiry.
  d1LowerBound(at: number) {
    // The start write projects a future socket deadline. Never project
    // a correction backwards onto an instant before its observation.
    const corrected = this.correctedClock;
    return at + (corrected && at >= corrected.sample.received ? corrected.lower : this.earliestOffset);
  }
  d1UpperBound(at: number) { return at + this.latestOffset; }
  beforeDeadline(target: number, at = Date.now()) { return this.d1UpperBound(at) < target; }

  view(actor: Actor, closesAt: number, delivery?: RelayDelivery) {
    return this.progress.view(actor, this.lobby.view(actor, closesAt), delivery);
  }

  stop(reason: "ended" | "quota" | "lost" = "ended") {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    this.progress.dispose();
    this.sockets.close();
    this.finish(reason);
  }

  // Local receipt and D1 observation are distinct, especially across a cup deadline.
  revocation(loginKey: string): Readonly<{ observedAt: number; checkedAt?: number }> | undefined {
    return this.revoked.get(loginKey);
  }

  revoke(loginKey: string, checkedAt?: number) {
    // Direct logout notices have no read to match. SQL denials stop
    // delivery too, but only an eligible read can decide past receipts.
    for (const { login, pin } of this.pendingSubmissions) {
      if (pin && login?.session.key === loginKey &&
          (checkedAt === undefined || checkedAt < login.session.expires)) {
        recordArrival(pin.evidence, { denied: true });
      }
    }
    this.revokeAll([loginKey], checkedAt);
  }

  // Dropping even one socket may seal attendance for the entire bracket.
  private revokeAll(keys: string[], checkedAt?: number) {
    const observedAt = Date.now();
    const added = new Set<string>();
    for (const key of keys) {
      const first = this.revoked.get(key);
      if (first) {
        // An untimed logout cannot become evidence of expiry on a retry.
        if (this.lobby.fixedDraw && (first.checkedAt === undefined || checkedAt === undefined)) {
          first.checkedAt = undefined;
        } else if (checkedAt !== undefined) first.checkedAt = Math.min(first.checkedAt ?? Infinity, checkedAt);
      } else {
        this.revoked.set(key, { observedAt, checkedAt });
        added.add(key);
      }
    }
    if (!added.size) return;
    for (const key of added) this.admission.prune(key);
    for (const actor of this.lobby.actors()) {
      const login = loginOf(actor);
      if (login && added.has(login.session.key)) this.sockets.drop(actor, "signed-out");
    }
  }

  schedule(delay = LIVE_HEARTBEAT) {
    if (this.stopped) return;
    const now = Date.now();
    let at = now + delay;
    if (this.deadline > now) at = Math.min(at, this.deadline);
    for (const actor of this.lobby.actors()) {
      if (actor.socket) at = Math.min(at, this.sockets.wakeAt(actor.socket, actor.seenUntil, now));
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

  // Block outstanding grants immediately. Poll still owns deadline closure and notification.
  private denyRoom() {
    this.roomDenied = true;
    this.schedule(0);
  }

  // An unconditional inspection can establish absence from a plain denial.
  // Observe it on receipt even if the caller has already timed out.
  inspectRoom(sent: number) {
    const scope = { ...this.scope };
    const after = this.observation;
    return within(this.records.inspect(scope).then(info => {
      if (!sameScope(this.scope, scope)) return;
      if (info.status === "denied") this.stop();
      if (info.status === "ok" && this.observeSnapshot(info, sent, after)) return info;
    }));
  }

  private async poll() {
    if (this.stopped) return;
    this.admission.prune();
    const sent = Date.now();
    const info = await this.inspectRoom(sent);
    if (this.stopped) return;
    if (info?.status !== "ok") {
      // Quota expiry must still stop the room while D1 is unreachable.
      await this.lease.check(this.snapshot);
      if (this.lease.expired) this.stop("quota");
      return;
    }
    if (this.deadlineState.remainingMs <= 0) {
      const started = Date.now();
      const result = await this.waitSnapshot(this.records.close({ ...this.scope, reason: "deadline" }), started);
      if (result?.status === "ok") this.stop();
      return;
    }
    if (info.remainingMs <= 0) return; // An extension overtook this poll.
    this.applySnapshot(info, sent);
    await this.lease.check(this.snapshot);
    if (this.lease.expired) return this.stop("quota");
    this.progress.recover();
    if (this.lobby.actors().some(connected)) this.changed();
  }

  // A player-only read can precede the takeover response or logout notice.
  // It may retire a director, never install one. Approval alone can be
  // inconclusive, but a vacant or expired login cannot recover in this generation.
  private observeControl(info: HeldControl, refused = false) {
    const generation = info.controlGeneration;
    if (generation < this.control.generation) return;
    const denied = !!info.controlVacant || refused;
    if (generation > this.control.generation || (!this.control.denied && (denied || info.heldControlGeneration !== null))) {
      this.control = { generation, held: info.heldControlGeneration, denied };
    }
    const { holder } = this.lobby;
    if (!this.controls(holder.controlGeneration) && (holder.socket || holder.ticket)) {
      this.sockets.dropDenied(holder, this.control.held);
    }
  }

  private controls(generation: number) {
    return generation === this.control.generation && !this.control.denied;
  }

  // Superseded snapshots still bound the clock and can invalidate old grants.
  observeSnapshot(info: Snapshot, sent: number, after = this.observation) {
    if (this.stopped || !sameScope(this.scope, info) || !this.observeTime(info.now, sent, after)) return false;
    // Closure is final for this room generation, even after the waiter
    // timed out. Deleting the control row can reset controlGeneration to 0.
    if (info.phase === "closed") {
      this.stop();
      return false;
    }
    // Observe D1 expiry before a waiter resumes, including late write replies.
    // Only a later stage or an extended absence deadline can reopen delivery.
    // A slow positive read alone proves neither expiry nor an extension.
    const previous = this.deadlineState;
    if (!superseded(info, previous) && (previous.remainingMs > 0 || info.remainingMs <= 0 ||
      info.progressSeq > previous.progressSeq || (info.absentAt ?? 0) > (previous.absentAt ?? 0))) {
      this.deadlineState = info;
      if (previous.remainingMs > 0 && info.remainingMs <= 0) this.schedule(0);
    }
    this.observeControl(info);
    return true;
  }

  // Observe at receipt even after the wait ends. Only the waiting caller
  // can apply state or act on a positive reply.
  waitSnapshot(work: Promise<RegistrationReply>, sent: number, timeout?: number, registration?: { login: Identity; bound: boolean; scope: Scope }) {
    const after = this.observation;
    const eligible = registration && !this.revoked.has(registration.login.session.key);
    return within(work.then(info => {
      if (registration && !sameScope(this.scope, registration.scope)) return;
      if (info.status === "ok" && !this.observeSnapshot(info, sent, after)) return;
      if (!this.stopped && info.status === "denied") {
        if ("roomUnavailable" in info && info.roomUnavailable) this.denyRoom();
        // Record both facts before dropping a socket can seal attendance.
        if (registration && "loginInvalidAt" in info && this.observeTime(info.loginInvalidAt, sent, after)) {
          if (eligible) this.revokeAll(this.invalidLogin(registration), info.loginInvalidAt);
        }
      }
      return info;
    }), timeout);
  }

  update(info: Snapshot, sent: number) {
    if (this.observeSnapshot(info, sent)) return this.applySnapshot(info, sent);
  }

  // For replies already observed by waitSnapshot or update.
  applySnapshot(info: Snapshot, sent: number) {
    const current = this.snapshot;
    if (info.controlGeneration < this.control.generation || superseded(info, current)) return;
    this.snapshot = info;
    this.deadline = sent + info.remainingMs;
    for (const actor of this.lobby.actors()) {
      const login = loginOf(actor);
      if (login && (actor.socket || actor.ticket)) {
        const until = sent + (login.session.expires - info.now);
        if (login.session.expires <= info.now) this.revoke(login.session.key, info.now);
        else if (until <= Date.now()) this.schedule(100);
        else this.deadline = Math.min(this.deadline, until);
      }
    }
    this.schedule();
    return true;
  }

  // A player grant may retire control before the write reply arrives.
  // Only consume a superseded reply if its progress is already installed.
  applyProgress(info: Snapshot, sent: number) {
    if (this.applySnapshot(info, sent)) return true;
    if (sameProgress(this.snapshot, info)) return true;
    this.schedule(0);
    return false;
  }

  // With consistent samples, use the tightest upper bound at the instant
  // of use. Otherwise only the full round trip bounds this read's age.
  private authorizationTime() {
    if (this.lobby.fixedDraw) return this.attendanceBounds(Date.now()).upper;
    if (this.earliestOffset <= this.latestOffset) return this.d1UpperBound(Date.now());
  }

  private boundLogin({ userId, session }: Identity, seat?: string) {
    const matches = (number: number, login: Identity | null) =>
      (seat === undefined || seat === String(number)) && matchesLogin(login, userId, session);
    if (seat === undefined && matchesLogin(this.lobby.holder, userId, session)) return true;
    if (this.lobby.players.some(player => matches(player.number, player.login))) return true;
    for (const claim of this.pendingSubmissions) {
      if (matches(claim.seatNumber, claim.login)) return true;
    }
    return false;
  }

  // A login may acquire control, a seat or a pending score after the read starts.
  // Before seating, invalidate only live requests and receipts. Never keep
  // a room-long record of every login that tried an invitation.
  private invalidLogin({ login, bound }: { login: Identity; bound: boolean }) {
    if (bound || this.boundLogin(login)) return [login.session.key];
    const matches = (other: Identity | null) => matchesLogin(other, login.userId, login.session);
    for (const entry of this.pendingEntries.values()) {
      if (matches(entry.login)) entry.invalid = true;
    }
    this.admission.prune(matches);
    return [];
  }

  // A timeout ends the caller's wait, not observation of definitive refusals.
  // Only the waiting caller can use a positive result for delivery.
  private async readAuthorization(targets: Recipient[], sequence: number, sent: number, arrival?: ReturnType<Room["pinArrival"]>, fromScreen = true) {
    const arrivalAt = arrival?.upper;
    const checks = targets.flatMap(who => {
      const { role, id, session, userId } = who;
      if (role !== "player" || !session || !userId) return [];
      const login = { userId, session };
      // Admission and return have already verified registration. An
      // arbitrary numbered target alone cannot establish that fact.
      const entry = this.pendingEntries.has(who);
      const bound = this.boundLogin(login, entry || admissionTarget(id) ? undefined : id);
      // Freeze eligibility before the read for both grants and denials.
      return bound || entry ? [{ id, login, bound, eligible: !this.revoked.has(session.key) }] : [];
    });
    // Capture the source before SQL. A return or ticket must prove the
    // called screen itself, even while the original socket is connected.
    const sources = targets.flatMap(who => {
      if (!fromScreen || who.role === "director" || arrival?.revoked) return [];
      const screen = arrival ? arrival.screen : this.progress.fixed?.originalScreen(who.id);
      if (!screen) return [];
      const login = checks.find(check => check.id === who.id && check.bound && check.eligible)?.login ?? null;
      if (!login && who.role !== "guest") return [];
      return [{ id: who.id, screen, login }];
    });
    const scope = { ...this.scope };
    const after = this.observation;
    const result = await this.records.authorize({ ...scope, targets, sequence, ...(arrivalAt !== undefined && { arrivalAt }) });
    if (this.stopped || !sameScope(this.scope, scope)) return;
    if (result?.status === "denied") {
      this.denyRoom();
      return;
    }
    if (this.roomDenied || result?.status !== "ok" || result.sequence !== sequence) return;
    const sample = this.observeTime(result.now, sent, after);
    if (!sample) return;
    // Record the denial even if the initiating ping or broadcast was superseded.
    const denied = checks.flatMap(check => !check.eligible || result.allowed.includes(check.id) ? [] : this.invalidLogin(check));
    if (denied.length) this.revokeAll(denied, result.now);
    this.observeControl(result, targets.some(who => who.role === "director" &&
      who.controlGeneration === result.controlGeneration && !result.allowed.includes(who.id)));
    for (const { id, login, screen } of sources) {
      const positive = result.allowed.includes(id) && (!login || sample.now < login.session.expires);
      // Only a single-target arrival read can return an otherwise matching
      // expired registration. It shares the dispatch fence with positive reads.
      const expiry = arrival && login && !positive ? result.expiredAt : undefined;
      // Missing after expiry may just mean cleanup. Apply a definitive
      // denial to exactly the same receipts as a grant from this read.
      const rejected = !positive && expiry === undefined &&
        (result.retired || !login || sample.now < login.session.expires);
      const revoked = login && this.revocation(login.session.key);
      if (positive && !revoked) {
        // Another read in this millisecond may narrow or replace the
        // clock. Only pinArrival knows which proofs match the final bound.
        const proof = { screen, login, local: sample.received, now: sample.now };
        const proofs = this.playerProofs.get(id);
        if (proofs?.[0].local === proof.local) proofs.push(proof);
        else this.playerProofs.set(id, [proof]);
      }
      for (const { seatNumber, login: original, pin } of this.pendingSubmissions) {
        if (!pin || pin.screen !== screen || pin.revoked || pin.sequence > sequence || id !== String(seatNumber) ||
            (login ? !matchesLogin(original, login.userId, login.session) : original !== null)) continue;
        const evidence = pin.evidence;
        // After an expiry proof only an eligible read can narrow this
        // interval. Even a ping without registration data has a clock.
        // Earlier observations were already applied by observeTime.
        const clock = evidence.expired ? observeArrival(evidence.clock, {
          lower: pin.arrived + (sample.now - sample.received),
          upper: pin.arrived + (sample.now - sample.sent),
        }, true) : evidence.clock;
        if (positive) recordArrival(evidence, { clock, positive: true });
        else if (expiry !== undefined && expiry === evidence.expires) recordArrival(evidence, { clock, expired: true });
        else if (rejected) recordArrival(evidence, { clock, denied: true });
        else if (clock !== evidence.clock) recordArrival(evidence, { clock });
      }
    }
    return result;
  }

  pinArrival(who: Recipient, arrived: number) {
    const screen = this.progress.fixed?.originalScreen(who.id);
    const { lower, upper } = this.attendanceBounds(arrived);
    const confirmed = this.playerProofs.get(who.id)?.find(proof =>
      proof.local === arrived && proof.screen === screen && proof.now === upper &&
      (who.session ? matchesLogin(proof.login, who.userId, who.session) : !proof.login && who.role === "guest")
    )?.now;
    // Observed revocation is final. An estimated lower bound is clock
    // evidence and cannot prevent a matching check from being issued.
    const revoked = !!who.session && this.revoked.has(who.session.key);
    const evidence: PendingEvidence = {
      clock: { initial: { lower, upper } }, revoked, expires: who.session?.expires, positive: confirmed !== undefined,
    };
    return { screen, arrived, lower, upper, confirmed, sequence: ++this.sequence, revoked, evidence };
  }

  arrivalVerdict(pin: ReturnType<Room["pinArrival"]>) {
    return arrivalVerdict(pin.evidence);
  }

  async checkArrival(who: Recipient, pin: ReturnType<Room["pinArrival"]>) {
    if (!this.available) return;
    const answer = await within(this.readAuthorization([who], ++this.sequence, Date.now(), pin), 3000);
    if (!answer || !this.available) return;
    return this.arrivalVerdict(pin);
  }

  // Authorization is per HTTP reply / socket frame, never cached. Measure
  // remaining time from the start of the query, not when the reply arrives.
  async grant(targets: Recipient[], timeout = 3000, fromScreen = true) {
    if (!this.available) return;
    const sequence = ++this.sequence;
    const sent = Date.now();
    const result = await within(this.readAuthorization(targets, sequence, sent, undefined, fromScreen), timeout);
    if (!result || !this.available || Date.now() - sent >= timeout) return;
    const held = result.heldControlGeneration;
    const valid = () => this.available && Date.now() - sent < result.remainingMs;
    // A read can finish after a takeover or logout, even before lobby.holder changes.
    const allowed = ({ id, session, role, controlGeneration }: Recipient) =>
      this.available && result.allowed.includes(id) &&
      (role !== "director" || controlGeneration === this.snapshot.controlGeneration && this.controls(controlGeneration)) &&
      (!session || !this.revoked.has(session.key));
    // A positive read whose transit time used up the conservative lifetime
    // grants nothing, but is not evidence of a definitive logout either.
    const freshFromSend = (who: Recipient) => valid() && (!allowed(who) || !who.session ||
      Date.now() - sent < who.session.expires - result.now);
    // Fixed relay uses the same current evidence for presence and delivery.
    // Other formats retain the full transit allowance for outgoing frames.
    const freshAtUse = (who: Recipient) => {
      if (!this.available || !targets.includes(who)) return false;
      const upper = this.authorizationTime();
      if (upper === undefined) return freshFromSend(who);
      return upper < result.now + result.remainingMs &&
        (!allowed(who) || !who.session || upper < who.session.expires);
    };
    const ttl = Math.min(result.remainingMs, ...targets.flatMap(t =>
      t.session && result.allowed.includes(t.id) ? [t.session.expires - result.now] : []));
    const left = ttl - (Date.now() - sent);
    if (left > 0 && left < LIVE_HEARTBEAT) this.schedule(left);
    const now = this.now();
    const room = this;
    return { now, checkedAt: result.now, closesAt: now + result.remainingMs - (Date.now() - sent),
      fresh: this.lobby.fixedDraw ? freshAtUse : freshFromSend,
      freshForPresence: (who: Recipient) => Date.now() - sent < timeout && freshAtUse(who),
      freshForSubmission: freshAtUse, allowed,
      get heldControlGeneration() {
        const latest = room.control;
        return latest.generation > result.controlGeneration || latest.denied ? latest.held : held;
      } };
  }

  async authorize(who: Recipient, work: (now: number) => LiveReply, purpose?: "presence" | "return", fromScreen = true) {
    const { id, session, userId } = who;
    const entry = session && userId &&
      (who.role === "director" || purpose === "return" || admissionTarget(id))
      ? { login: { userId, session }, invalid: false } : undefined;
    if (entry) this.pendingEntries.set(who, entry);
    let grant;
    try {
      grant = await this.grant([who], 3000, fromScreen);
    } finally {
      if (entry) this.pendingEntries.delete(who);
    }
    if (this.stopped) return closed;
    if (!grant) return pending();
    const fresh = purpose ? grant.freshForPresence : grant.fresh;
    if (!fresh(who)) return pending();
    if (entry?.invalid || !grant.allowed(who)) {
      const replaced = who.role === "director" && controlTransferred(who.controlGeneration, grant.heldControlGeneration);
      return deny(replaced ? "replaced" : "login-required");
    }
    this.sockets.expire();
    const reply = work(grant.now);
    // Seat expiry uses D1's opening timestamp, not the presentation clock.
    // Each status lookup has its own D1 check, even for an earlier success.
    return reply.status === "seated" ? { ...reply, checkedAt: grant.checkedAt } : reply;
  }

  async register(identity: Identity) {
    if (this.revoked.has(identity.session.key)) return deny("login-required");
    const sent = Date.now();
    // Bind before waiting: the seat and director can use different logins,
    // and either can change while registration or a score is pending.
    const scope = { ...this.scope };
    const registration = { scope, login: identity, bound: this.boundLogin(identity) };
    const request = { ...scope, userId: identity.userId, session: identity.session };
    const result = await this.waitSnapshot(this.records.register(request), sent, undefined, registration);
    if (this.stopped) return closed;
    if (result?.status === "denied") {
      if ("loginInvalidAt" in result) return deny("login-required");
      return "roomUnavailable" in result ? closed : deny();
    }
    if (result?.status !== "ok") return pending();
  }

  async inspect(work: () => LiveReply) {
    const sent = Date.now();
    const result = await this.inspectRoom(sent);
    if (this.stopped) return closed;
    if (result?.status !== "ok" || !this.available) return pending();
    if (result.phase !== "lobby" || !result.remainingMs) return closed;
    return Date.now() - sent < result.remainingMs ? work() : pending();
  }

  ping(actor: Actor, socket: WebSocket, sent: number, received: number) {
    if (actor.socket !== socket || received >= actor.seenUntil) return;
    if (actor.kind === "director" && this.snapshot.absentAt !== null) {
      void this.heartbeat(actor, socket, sent, received, ++actor.pingSequence, this.snapshot.progressSeq, true);
      return;
    }
    const who = target(actor);
    const stage = this.snapshot;
    const version = actor.kind === "player" ? actor.version : actor.controlGeneration;
    const current = () => actor.socket === socket && loginOf(actor)?.session.key === who.session?.key &&
      (actor.kind === "player" ? actor.version === version :
        actor === this.lobby.holder && actor.controlGeneration === version &&
        this.snapshot.absentAt === null && sameProgress(this.snapshot, stage));
    const timeout = 3000;
    const finish = this.sockets.checkPing(actor, socket, received + timeout);
    void this.grant([who], timeout).then(grant => {
      const deferred = finish?.();
      if (actor.socket !== socket) return;
      if (!grant?.freshForPresence(who)) {
        if (finish) this.sockets.expire();
        return;
      }
      if (!grant.allowed(who)) return this.sockets.dropDenied(actor, grant.heldControlGeneration);
      if (!current() || Date.now() >= received + timeout) return this.sockets.expire();
      this.approvedPing(actor, socket, sent, received, grant.now, grant.checkedAt, current, deferred);
    });
  }

  private approvedPing(actor: Actor, socket: WebSocket, sent: number, received: number,
    now: number, checkedAt: number, current: () => boolean, deferred?: PresenceEvidence[]) {
    if (deferred && !connected(actor)) {
      const expiry = this.attendanceBounds(actor.seenUntil).lower;
      if (!Number.isFinite(expiry) || !Number.isFinite(checkedAt)) return this.sockets.expire();
      if (checkedAt >= expiry) {
        deferred.push({ received, checkedAt, current });
        return this.sockets.expire();
      }
      // Only this approval bridges silence. Apply later receipts in order
      // before extending once, so past attendance stays sealed.
      let until = received + RECONNECT_MS;
      for (const later of deferred.sort((a, b) => a.received - b.received)) {
        if (later.received > received && later.current() && later.checkedAt < this.attendanceBounds(until).lower) {
          until = later.received + RECONNECT_MS;
        }
      }
      deferred.length = 0;
      this.progress.extendPresence(actor, socket, until);
      if (this.progress.lobby) this.lobby.drawIfReady();
      this.changed();
    }
    this.sockets.expire();
    this.sockets.pong(actor, socket, sent, received, now);
  }

  private async heartbeat(holder: Holder, socket: WebSocket, sent: number, received: number,
    sequence: number, progressSeq: number, firstAttempt: boolean): Promise<void> {
    const stage = this.snapshot;
    if (stage.progressSeq !== progressSeq) return;
    const generation = holder.controlGeneration;
    const current = () => this.available && holder === this.lobby.holder && holder.socket === socket &&
      holder.controlGeneration === generation && this.snapshot.controlGeneration === generation &&
      this.controls(generation) && !this.revoked.has(holder.session.key) &&
      sameProgress(this.snapshot, stage);
    if (!current() || !connected(holder)) return;
    const started = Date.now();
    const timeout = 2200;
    const finish = this.sockets.checkPing(holder, socket, started + timeout);
    const info = await this.waitSnapshot(this.records.heartbeat({
      ...this.scope, ...directorOf(holder), progressSeq, choice: stage.choice, sequence,
    }), started, timeout);
    const deferred = finish?.();
    if (current()) {
      if (info?.status === "ok") {
        const accepted = this.applySnapshot(info, started);
        const upper = this.authorizationTime();
        const age = upper === undefined ? Date.now() - started : upper - info.now;
        // A poll or a later ping can install a newer absence deadline first.
        // Keep the older permission only for this socket in the same stage.
        const latest = this.snapshot;
        const superseded = info.presenceSeq < latest.presenceSeq && info.heldControlGeneration === generation &&
          sameProgress(info, latest) && info.absentAt !== null && latest.absentAt !== null &&
          info.absentAt <= latest.absentAt;
        if ((accepted || superseded) && current() && info.controlGeneration === generation && sameProgress(info, stage) &&
          Date.now() - started < timeout && age < Math.min(info.remainingMs, holder.session.expires - info.now)) {
          // Only the first attempt's own UPDATE dates this ping. A replay can
          // return the same absence deadline, but proves presence only at the read.
          const checkedAt = firstAttempt && info.heartbeatUpdated &&
            info.presenceSeq === sequence && info.absentAt !== null && info.heldControlGeneration === generation
            ? info.absentAt - HOST_GRACE : info.now;
          return this.approvedPing(holder, socket, sent, received, this.now(), checkedAt, current, deferred);
        }
      } else if (info?.status === "denied") {
        this.schedule(0);
      } else if (firstAttempt && sequence === holder.pingSequence && connected(holder)) {
        // Only a still-present director may start another 2.2 s check.
        return this.heartbeat(holder, socket, sent, received, sequence, progressSeq, false);
      }
    }
    if (finish) this.sockets.expire();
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
    // Until authorize tracks the new director, there is no holder or
    // recipient for this login. Track each concurrent attempt separately.
    const attempt = Symbol();
    const entry = { login: identity, invalid: false };
    this.pendingEntries.set(attempt, entry);
    let info;
    try {
      info = await this.waitSnapshot(cmd.action === "takeover" ?
        this.records.takeover(request) : this.records.fenceTakeover(request), sent);
    } finally {
      this.pendingEntries.delete(attempt);
    }
    if (this.stopped) return closed;
    if (entry.invalid) return deny("login-required");
    if (info?.status === "denied") return deny("changed");
    if (info?.status !== "ok") return pending();
    if (info.controlGeneration !== cmd.controlGeneration + 1) {
      return deny("changed");
    }
    this.applySnapshot(info, sent);
    const next: Holder = { kind: "director", source: "takeover", ...identity, operationId: cmd.operationId,
      proofHash: cmd.controlProof, controlGeneration: info.controlGeneration,
      confirmed: false, seenUntil: 0, pingSequence: info.presenceSeq };
    return this.authorize(target(next), () => {
      if (this.lobby.holder.controlGeneration >= next.controlGeneration) return deny("replaced");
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
    return this.authorize(recipient(login, String(player.number)), () => {
      const current = this.lobby.recovery(cmd);
      if ("status" in current) return current;
      if (player !== current) return deny();
      this.progress.cutoff();
      // An unresolved start freezes signup, but a rejected start can reopen the same draw.
      const version = player.version;
      const result = this.lobby.restore(player, cmd, login, this.beforeStart, this.progress.lobby, () => {
        if (player.socket) this.sockets.drop(player, "replaced");
      });
      if (result.status === "seated") {
        if (version !== player.version) this.progress.fixed?.restoreInput(player, cmd.inputProof);
        this.changed();
      }
      return result;
    }, "return", !!cmd.inputProof && cmd.inputProof === player.inputProof && cmd.screenProof === player.screenProof);
  }

  async run({ command: cmd, identity }: RequestData): Promise<LiveReply> {
    this.sockets.expire();
    if (this.stopped || this.roomDenied) return closed;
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
        if (cmd.action === "confirm" && actor.kind === "player" && (this.progress.race?.waiting(actor) || this.progress.fixed?.waiting(actor))) {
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
    }, cmd.action === "ticket" || cmd.action === "confirm" || cmd.action === "decline" ? "presence" : undefined,
      actor.kind === "player" && "inputProof" in cmd && !!cmd.inputProof && cmd.inputProof === actor.inputProof);
    if (result.status !== "ok" || actor.kind !== "director" || !("operationId" in cmd)) return result;
    const decision = await this.progress.manual(cmd, actor);
    if (decision.status !== "ok") return decision;
    return this.authorize(target(actor), () => this.lobby.directorUnavailable(actor) ?? ok);
  }
}
