import type { TournamentSession } from "../../shared/tournament";
import type { LiveCommand, LiveReply, LiveScope, Seat } from "../../shared/tournament/live";

import { playerSeatKey as prefix } from "../tournament-invite";
import { Turn } from "./turn";

type Seated = Extract<LiveReply, { status: "seated" }>;
type ReturnCommand = Extract<LiveCommand, { action: "return" | "return-status" }>;
type Recovery = LiveScope & {
  loginRequired: boolean;
  expiresAt: number;
  returnProof: string;
  previous?: string;
};

const storageKey = (organizer?: string) => organizer ? prefix + ":" + organizer : prefix;
const uuid = (value: unknown): value is string => typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);

export function sameRoom(a: LiveScope, b: LiveScope) {
  return a.tournamentId === b.tournamentId && a.matchId === b.matchId && a.generation === b.generation;
}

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
      return { tournamentId, matchId, generation, loginRequired, expiresAt, returnProof, previous };
    }
  } catch { /* Storage may be blocked or damaged. */ }
  try { sessionStorage.removeItem(key); } catch { /* Blocked. */ }
}

function write(data: Recovery, key: string) {
  const { loginRequired, expiresAt, returnProof, previous } = data;
  try {
    sessionStorage.setItem(key, JSON.stringify({ ...scopeOf(data), loginRequired, expiresAt, returnProof, previous }));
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
  private data?: Recovery;
  private readonly screenProof: string;
  private readonly key: string;
  private current?: Seat;
  private userId?: string;
  private loginId?: string;
  private pending?: ReturnCommand;
  private suspended = true;
  canReload = false;

  private constructor(data: Recovery, screenProof: string, key: string) {
    this.key = key;
    this.data = data;
    this.screenProof = screenProof;
  }

  static issue(scope: LiveScope, loginRequired: boolean, expiresAt: number, screenProof: string, organizer = false) {
    pruneSeats();
    const key = storageKey(organizer ? scope.tournamentId : undefined);
    const data = { ...scopeOf(scope), loginRequired, expiresAt, returnProof: crypto.randomUUID() };
    const access = new SeatAccess(data, screenProof, key);
    access.canReload = write(data, key);
    return access;
  }

  static restore(now = Date.now(), organizer?: string) {
    pruneSeats(now);
    const key = storageKey(organizer);
    const data = read(now, key);
    if (!data || (organizer && organizer !== data.tournamentId)) return;
    const access = new SeatAccess(data, crypto.randomUUID(), key);
    access.canReload = true;
    return access;
  }

  get scope() { return this.data && scopeOf(this.data); }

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
    return this.current;
  }

  // Retain the original document's input proof during a sign-out. It can
  // only become usable after an authenticated server-side return succeeds.
  signedOut() {
    if (!this.requiresLogin) return;
    this.suspended = true;
    this.turn.suspend();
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
    if (!this.data || !this.canUse(login)) return;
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

  // Definitive disconnects (including a login change) are handled by
  // PlayerArea before considering whether a return can be retried.
  rejected(reason: string) {
    if (reason === "uncommitted" && this.pending) {
      // The server checked the candidate, then fenced this operation.
      // Only now can a new rotation replace the older fallback.
      if (this.pending.action === "return-status" && this.data?.previous) {
        this.data = { ...this.data, previous: undefined };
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
    if (this.pending?.action === "return-status") return false;
    if (!this.data || !sameRoom(this.data, reply) || reply.loginRequired !== this.data.loginRequired ||
      !this.canUse(login)) return false;
    if (this.current && (reply.seatNumber !== this.current.seatNumber || !this.pending)) return false;
    const returnProof = this.pending?.nextReturnProof ?? this.data.returnProof;
    this.data = { ...scopeOf(reply), loginRequired: reply.loginRequired, expiresAt: reply.expiresAt, returnProof };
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
    const data = this.data;
    this.turn.clear();
    this.suspended = true;
    this.data = undefined;
    this.pending = this.current = this.userId = this.loginId = undefined;
    this.canReload = false;
    const cached = read(Date.now(), this.key);
    if (data && cached && sameRoom(data, cached) &&
      (cached.returnProof === data.returnProof || cached.previous === data.returnProof)) {
      try { sessionStorage.removeItem(this.key); } catch { /* Blocked. */ }
    }
  }
}
