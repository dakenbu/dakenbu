import type { TournamentSession } from "../../shared/tournament";
import type { LiveCommand, LiveReply, LiveScope, Seat } from "../../shared/tournament/live";

import { playerSeatKey as prefix } from "../tournament-invite";
import { localSeatExpiry } from "./transport";
import { SeatWatch } from "./relay-watch";
import { sameRoom, Turn } from "./turn";

export { sameRoom };

type Seated = Extract<LiveReply, { status: "seated" }> & { [localSeatExpiry]?: number };
type ReturnCommand = Extract<LiveCommand, { action: "return" | "return-status" }>;
type Recovery = LiveScope & {
  loginRequired: boolean;
  expiresAt: number;
  returnProof: string;
  previous?: string;
  // Only while an organizer application awaits its first confirmed seat.
  applicantId?: string;
  confirmed?: { seatNumber: number; serverExpiry: number };
};

const storageKey = (organizer?: string) => organizer ? prefix + ":" + organizer : prefix;
const uuid = (value: unknown): value is string => typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);

function scopeOf({ tournamentId, matchId, generation }: LiveScope) {
  return { tournamentId, matchId, generation };
}

// Explicit allowlist both ways. In particular the screen, login, input,
// operator, invitation and reception credentials can never survive reload.
function read(now: number, key: string): Recovery | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (!value) return;
    const { tournamentId, matchId, generation, loginRequired, expiresAt, returnProof, previous } = value;
    if (uuid(tournamentId) && uuid(matchId) && Number.isSafeInteger(generation) && generation > 0 &&
      typeof loginRequired === "boolean" && Number.isFinite(expiresAt) && expiresAt > now && uuid(returnProof) &&
      (previous === undefined || uuid(previous))) {
      const { seatNumber, serverExpiry } = value.confirmed ?? {};
      const confirmed = Number.isSafeInteger(seatNumber) && Number.isSafeInteger(serverExpiry)
        ? { seatNumber, serverExpiry } : undefined;
      const applicantId = typeof value.applicantId === "string" && value.applicantId ? value.applicantId : undefined;
      return { tournamentId, matchId, generation, loginRequired, expiresAt, returnProof, previous, confirmed, applicantId };
    }
  } catch { /* Storage may be blocked or damaged. */ }
  try { sessionStorage.removeItem(key); } catch { /* Blocked. */ }
}

function removeMatching(data: Recovery, key: string, now: number) {
  const cached = read(now, key);
  if (cached && sameRoom(data, cached) &&
    (cached.returnProof === data.returnProof || cached.previous === data.returnProof)) {
    try { sessionStorage.removeItem(key); } catch { /* Blocked. */ }
  }
}

function write(data: Recovery, key: string) {
  const { loginRequired, expiresAt, returnProof, previous, confirmed, applicantId } = data;
  const now = Date.now();
  if (expiresAt <= now) {
    removeMatching(data, key, now);
    return false;
  }
  try {
    sessionStorage.setItem(key, JSON.stringify({ ...scopeOf(data), loginRequired, expiresAt, returnProof, previous, confirmed, applicantId }));
    return true;
  } catch {
    // A stale credential must not take precedence over an in-memory rotation.
    try { sessionStorage.removeItem(key); } catch { /* Blocked. */ }
    return false;
  }
}

export function pruneSeats(now = Date.now()) {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key && (key === prefix || key.startsWith(prefix + ":"))) read(now, key);
    }
  } catch { /* Storage may be blocked. */ }
}

export class SeatAccess {
  readonly turn = new Turn();
  readonly watch = new SeatWatch();
  private data?: Recovery;
  private readonly screenProof: string;
  private readonly key: string;
  private current?: Seat;
  private userId?: string;
  private loginId?: string;
  private pending?: ReturnCommand;
  private pendingExpiry?: { sessionId: string; seatNumber: number; serverExpiry: number; estimate: number };
  private suspended = true;
  canReload = false;

  private constructor(data: Recovery, screenProof: string, key: string) {
    this.key = key;
    this.data = data;
    this.screenProof = screenProof;
  }

  static issue(scope: LiveScope, loginRequired: boolean, expiresAt: number, screenProof: string, organizer = false, applicantId?: string) {
    pruneSeats();
    const key = storageKey(organizer ? scope.tournamentId : undefined);
    const data = { ...scopeOf(scope), loginRequired, expiresAt, returnProof: crypto.randomUUID(),
      applicantId: organizer ? applicantId : undefined };
    const access = new SeatAccess(data, screenProof, key);
    access.userId = data.applicantId;
    access.canReload = write(data, key);
    return access;
  }

  static restore(now = Date.now(), organizer?: string, expectedUserId?: string) {
    pruneSeats(now);
    const key = storageKey(organizer);
    const data = read(now, key);
    if (!data || (organizer && (organizer !== data.tournamentId || !data.loginRequired))) return;
    const access = new SeatAccess(data, crypto.randomUUID(), key);
    // History can retain the account restriction, never a login or input.
    if (organizer) access.userId = data.applicantId ?? expectedUserId;
    access.canReload = true;
    return access;
  }

  get scope() { return this.data && scopeOf(this.data); }

  get applicantId() { return this.data?.applicantId; }

  currentApplication(now = Date.now()) {
    if (!this.data || this.data.expiresAt <= now) return false;
    const cached = read(now, this.key);
    const expected = this.pending?.action === "return" ? this.pending.nextReturnProof : this.data.returnProof;
    return cached ? sameRoom(this.data, cached) && cached.returnProof === expected : !this.canReload;
  }

  get applicationProof() { return this.data?.returnProof; }
  get requiresLogin() { return this.data?.loginRequired ?? false; }
  get seat() { return this.suspended ? undefined : this.current; }

  validSession(login: TournamentSession) {
    return !this.requiresLogin || (this.userId === login.userId && this.loginId === login.sessionId);
  }

  otherAccount(login: TournamentSession) {
    return !!(this.requiresLogin && login.userId && this.userId && login.userId !== this.userId);
  }

  private preparedRevision?: number;

  prepareInput(revision?: number) {
    if (!this.seat) return;
    // The HTTP confirmation can finish before the roster frame arrives.
    // A second click must keep the proof already bound at the start signal.
    if (revision !== undefined && revision !== this.preparedRevision) {
      this.seat.inputProof = crypto.randomUUID();
      this.preparedRevision = revision;
    }
    this.seat.inputProof ??= crypto.randomUUID();
    if (revision !== undefined) this.turn.requestPreparation(this.seat, revision);
    return this.current;
  }

  // Retain the original document's input proof during a sign-out. It can
  // only become usable after an authenticated server-side return succeeds.
  signedOut() {
    if (!this.requiresLogin) return;
    this.suspended = true;
    this.turn.suspend();
    this.pendingExpiry = undefined;
    if (this.pending && this.data) {
      if (this.pending.action === "return") {
        this.data = { ...this.data, returnProof: this.pending.nextReturnProof, previous: this.pending.returnProof };
      }
      this.pending = undefined;
    }
  }

  private canUse(login: TournamentSession) {
    if (!this.data) return false;
    if (!this.requiresLogin) return true;
    if (!login.userId || !login.sessionId) {
      this.signedOut();
      return false;
    }
    if (this.userId && this.userId !== login.userId) {
      this.forget();
      return false;
    }
    this.userId = login.userId;
    return true;
  }

  // Unknown results are queried with the original operation. A different
  // document first tries the most recently staged proof, then the previous
  // one only if the server positively reports an invalid candidate.
  beginReturn(login: TournamentSession) {
    if (this.applicantId && !this.currentApplication()) return;
    if (!this.data || !this.canUse(login)) return;
    if (this.pendingExpiry?.sessionId !== login.sessionId) this.pendingExpiry = undefined;
    if (this.pending) return { ...this.pending, action: "return-status" as const };
    this.suspended = true;
    const { returnProof, previous } = this.data;
    const nextReturnProof = crypto.randomUUID();
    // A second reload must not evict the last usable proof. A status
    // request with a fresh operation ID can only verify the candidate,
    // never rotate it. Preserve both candidates until that reply arrives.
    this.pending = {
      ...scopeOf(this.data), action: previous ? "return-status" : "return", screenProof: this.screenProof,
      operationId: crypto.randomUUID(), returnProof, nextReturnProof,
      ...(this.current?.inputProof && { inputProof: this.current.inputProof }),
    };
    if (!previous) {
      this.canReload = write({ ...this.data, returnProof: nextReturnProof, previous: returnProof }, this.key);
    }
    return this.pending;
  }

  // A timed return can precede login verification. Keep only its clock
  // sample in memory while this rotation awaits an authenticated reply.
  observeReturn(command: ReturnCommand, reply: Seated, login: TournamentSession) {
    if (this.pending?.action !== "return" || this.pending.operationId !== command.operationId ||
      !this.requiresLogin || !reply.loginRequired || !sameRoom(command, reply) ||
      !login.sessionId || login.userId !== this.userId ||
      (this.current && this.current.seatNumber !== reply.seatNumber)) return;
    const estimate = reply[localSeatExpiry];
    if (estimate === undefined || reply.checkedAt === undefined || reply.checkedAt >= reply.expiresAt) return;
    const prior = this.pendingExpiry;
    if (prior && prior.sessionId === login.sessionId && prior.seatNumber === reply.seatNumber &&
      prior.serverExpiry === reply.expiresAt) return;
    this.pendingExpiry = { sessionId: login.sessionId, seatNumber: reply.seatNumber, serverExpiry: reply.expiresAt, estimate };
  }

  // Definitive disconnects (including a login change) are handled by
  // PlayerArea before considering whether a return can be retried.
  rejected(reason: string) {
    if (this.applicantId && !this.currentApplication()) return "lost";
    this.pendingExpiry = undefined;
    if (reason === "uncommitted" && this.pending) {
      // The server checked the candidate, then fenced this operation.
      // Only now can a new rotation replace the older fallback.
      if (this.pending.action === "return-status" && this.data?.previous) {
        this.data = { ...this.data, previous: undefined };
        this.canReload = write(this.data, this.key);
      } else if (this.applicantId && this.data) {
        this.canReload = write(this.data, this.key);
      }
      this.pending = undefined;
      return "retry";
    }
    if (reason === "invalid" && this.data?.previous) {
      this.data = { ...this.data, returnProof: this.data.previous, previous: undefined };
      this.pending = undefined;
      this.canReload = write(this.data, this.key);
      return "previous";
    }
    this.forget();
    return "lost";
  }

  seated(reply: Seated, login: TournamentSession) {
    if (this.applicantId && !this.currentApplication()) return false;
    if (this.pending?.action === "return-status") return false;
    if (!this.data || !sameRoom(this.data, reply) || reply.loginRequired !== this.data.loginRequired ||
      !this.canUse(login)) return false;
    if (this.current && (reply.seatNumber !== this.current.seatNumber || !this.pending)) return false;
    const returnProof = this.pending?.nextReturnProof ?? this.data.returnProof;
    // Each send-time estimate is a lower bound for the same local deadline.
    // Only a previous D1 sample for this seat can rule out outbound delay.
    const estimate = reply[localSeatExpiry];
    const prior = this.data.confirmed;
    const confirmed = estimate !== undefined && reply.checkedAt !== undefined && reply.checkedAt < reply.expiresAt
      ? { seatNumber: reply.seatNumber, serverExpiry: reply.expiresAt } : undefined;
    const unchanged = confirmed && prior && confirmed.seatNumber === prior.seatNumber &&
      confirmed.serverExpiry === prior.serverExpiry;
    const sample = this.pendingExpiry;
    this.pendingExpiry = undefined;
    const bound = confirmed && sample && sample.sessionId === login.sessionId &&
      sample.seatNumber === confirmed.seatNumber && sample.serverExpiry === confirmed.serverExpiry
      ? sample.estimate : estimate;
    const expiresAt = unchanged || bound === undefined
      ? this.data.expiresAt : Math.min(this.data.expiresAt, bound);
    this.data = { ...scopeOf(reply), loginRequired: reply.loginRequired, expiresAt, returnProof, confirmed };
    this.current = {
      ...scopeOf(reply), role: "player", seatNumber: reply.seatNumber, seatVersion: reply.seatVersion,
      returnProof, screenProof: this.screenProof, inputProof: this.current?.inputProof,
    };
    this.pending = undefined;
    if (this.requiresLogin) this.loginId = login.sessionId ?? undefined;
    this.suspended = false;
    this.canReload = write(this.data, this.key);
    return true;
  }

  forget() {
    const data = !this.applicantId || this.currentApplication() ? this.data : undefined;
    this.turn.clear();
    this.watch.clear();
    this.pendingExpiry = undefined;
    this.suspended = true;
    this.data = undefined;
    this.pending = this.current = this.userId = this.loginId = undefined;
    this.canReload = false;
    if (data) removeMatching(data, this.key, Date.now());
  }
}
