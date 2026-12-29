import type { TournamentSession } from "../../shared/tournament";
import type { LiveCommand, LiveReply, Reception as Proof } from "../../shared/tournament/live";

import type { SeatAccess } from "./seat-access";
import { live, pause, perform, sameLogin, tournamentSession } from "./transport";
type Exchange = { exchange: string; operationId: string; login?: TournamentSession };
type Receipt = Extract<LiveReply, {status: "admitted"}>;
type Reply = Extract<LiveReply, {status: "admitted" | "login" | "denied"}>;
type Action = Extract<LiveCommand, {action: "invite" | "exchange" | "exchange-status"}>;
export type ReceptionView = "loading" | "login" | "signed-out" | "unknown" | "admitted" | "invalid" | "owner"
  | "checking-login" | "check-failed" | "relogin";

// A renewed session interrupts admission but does not require another login.
function recoveryView(userId: string | null, current?: TournamentSession): ReceptionView {
  if (!current) return "check-failed";
  return current.userId === userId ? "invalid" : "relogin";
}

async function request(action: Action, signal: AbortSignal): Promise<Reply> {
  const data = action.action === "exchange-status"
    ? await perform(action, signal, () => {})
    : await live(action, signal);
  if (data.status === "closed") return {status:"denied", reason:"closed"};
  if (data?.status === "login" && typeof data.exchange === "string" && data.exchange) return data;
  if (data?.status === "denied") return data;
  if (data?.status === "admitted" && typeof data.receipt === "string" && data.receipt &&
    data.tournamentId && data.matchId && Number.isSafeInteger(data.generation)) return data;
  throw new Error("unconfirmed");
}

// Only this instance holds the exchange and screen proof. A reload, a new
// invitation or a navigation invalidates the entire instance, including
// replies in transit. The UI receives no credential or server error text.
export class Reception {
  // Keep the submitted application available to the invalid view of this reception only.
  pendingApplication?: {access: SeatAccess; expiresAt: number};
  private recovery?: {userId: string; check?: AbortController};
  private screenProof: string = crypto.randomUUID();
  private exchange?: Exchange;
  private received?: Receipt;
  private guest = false;
  private parent?: string;
  private expiredParent?: string;
  private changed = false;
  private applicant?: TournamentSession;
  private initial?: Promise<TournamentSession | undefined>;
  private readonly controller = new AbortController();
  private busy = false;
  private readonly show: (view: ReceptionView) => void;

  constructor(show: (view: ReceptionView) => void) {
    this.show = show;
  }

  // Before info we cannot tell a direct guest admission from a login-bound
  // one. Remember changes, but only enforce them for a required login.
  observeParent(id?: string | null) {
    if (id === undefined) return;
    if (this.recovery && id !== this.recovery.userId) return this.logout();
    if (this.guest || this.controller.signal.aborted) return;
    if (this.expiredParent && id === null) this.changed = true;
    if (this.parent && this.parent !== id) this.changed = true;
    if (id) this.parent = id;
    if (this.applicant && !this.accepts(this.applicant)) this.invalidate("relogin");
  }

  // Only an untouched login prompt may carry the server's anonymous
  // observation across a new invitation in this tab.
  awaitingFirstLogin(id?: string | null) {
    return !!id && this.expiredParent === id && !this.parent && !this.changed &&
      !!this.exchange && !this.exchange.login && !this.busy;
  }

  accepts(login: TournamentSession) {
    return !this.controller.signal.aborted && !this.changed && !!login.userId &&
      (!this.parent || this.parent === login.userId) && !!this.applicant && sameLogin(this.applicant, login);
  }

  async recheck() {
    if (this.guest || this.controller.signal.aborted || (!this.applicant && !this.initial)) return;
    const initial = this.initial ?? this.applicant;
    const current = await tournamentSession(this.controller.signal).catch(() => undefined);
    const login = await initial;
    if (!current || !login || this.controller.signal.aborted || this.guest ||
        initial !== (this.initial ?? this.applicant) || sameLogin(login, current)) return;
    this.changed = true;
    if (this.applicant) this.invalidate(recoveryView(login.userId, current));
  }

  async verify(login: TournamentSession, signal: AbortSignal, seated?: {checking: () => void}) {
    // Only a seated reply starts this deadline. It covers both requests and the pause.
    const timeout = seated && setTimeout(() => {
      if (!signal.aborted && this.accepts(login)) this.invalidate("check-failed");
    }, 10_000);
    try {
      for (let attempt = 0; !signal.aborted && this.accepts(login); attempt++) {
        const latest = await tournamentSession(signal).catch(() => undefined);
        if (signal.aborted || !this.accepts(login)) return false;
        if (latest && sameLogin(login, latest)) return true;
        // A missing response permits a retry. A different login never does.
        if (latest || (seated && attempt > 0)) {
          this.invalidate(recoveryView(login.userId, latest));
          return false;
        }
        seated?.checking();
        await pause(1000, signal);
      }
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  async confirmApplicant(reload: () => void) {
    const recovery = this.recovery;
    if (!recovery || recovery.check) return;
    const check = new AbortController();
    recovery.check = check;
    this.show("checking-login");
    const login = await tournamentSession(check.signal).catch(() => undefined);
    if (check.signal.aborted) return;
    // A new session is fine for a manual return, but it must belong to the applicant.
    if (login?.userId !== recovery.userId) {
      recovery.check = undefined;
      return this.show(recoveryView(recovery.userId, login));
    }
    reload();
  }

  async identify() {
    const login = this.applicant ?? await this.initial;
    if (!login || this.controller.signal.aborted) return;
    this.applicant = login;
    if (this.accepts(login)) return login;
  }

  proof(): Proof | undefined {
    if (!this.received || this.controller.signal.aborted) return;
    const { tournamentId, matchId, generation, receipt } = this.received;
    return { tournamentId, matchId, generation, receipt, screenProof: this.screenProof };
  }

  // Until the server notice confirms guest participation, a login may
  // still be required for this receipt or its unfinished exchange.
  confirmGuest = (receipt: string) => {
    if (this.received?.receipt === receipt) {
      this.guest = true;
      this.initial = undefined;
    }
  };

  observeSignedOut() {
    if (this.recovery) return this.logout();
    if (this.guest || this.controller.signal.aborted) return;
    if (this.parent || this.expiredParent || this.applicant || (this.exchange && this.busy)) return this.invalidate("relogin");
    // getMe also reports null on a fresh tab. Keep a guest receipt or an
    // idle login prompt, but never accept a direct login from before this check.
    if (this.initial) this.changed = true;
  }

  logout() {
    if (this.recovery) {
      this.recovery.check?.abort();
      this.recovery.check = undefined;
      return this.show("relogin");
    }
    if (!this.guest && !this.controller.signal.aborted) this.invalidate("relogin");
  }

  dispose() {
    this.recovery?.check?.abort();
    this.recovery = undefined;
    this.controller.abort();
    this.guest = false;
    this.applicant = this.initial = undefined;
    this.received = undefined;
    this.exchange = undefined;
    this.screenProof = "";
  }

  invalidate(view: ReceptionView = "invalid") {
    const userId = this.pendingApplication?.access.requiresLogin && (this.applicant?.userId ?? this.recovery?.userId);
    this.dispose();
    if (userId) this.recovery = {userId};
    this.show(view);
  }

  private receive(reply: Reply, allowLogin: boolean) {
    if (this.controller.signal.aborted) return;
    if (reply.status === "login" && allowLogin) {
      this.initial = undefined;
      this.changed = false;
      this.exchange = { exchange: reply.exchange, operationId: crypto.randomUUID() };
      this.show("login");
    } else if (reply.status === "admitted") {
      this.received = reply;
      this.exchange = undefined;
      this.show("admitted");
    } else {
      this.invalidate(reply.status === "denied" && reply.reason === "owner" ? "owner" : "invalid");
    }
  }

  async enter(invite: string, page?: {parentId?: string | null; awaitingLogin?: boolean}) {
    if (!invite || this.controller.signal.aborted || this.busy || this.received || this.exchange) return;
    this.busy = true;
    try {
      const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(15000)]);
      // Start before sending the invitation. Guest notices never wait for it.
      if (page) {
        if (page.awaitingLogin && page.parentId) this.expiredParent = page.parentId;
        else this.observeParent(page.parentId);
        this.initial = tournamentSession(signal).catch(() => undefined);
      }
      const reply = await request({ action: "invite", invite, screenProof: this.screenProof }, signal);
      // A login prompt binds no one. Retire only the parent present before
      // the request, preserving any new identity observed while it ran.
      if (reply.status === "login" && this.parent === page?.parentId && !this.changed) {
        this.expiredParent = this.parent;
        this.parent = undefined;
      }
      this.receive(reply, true);
    } catch {
      if (!this.controller.signal.aborted) this.invalidate();
    } finally {
      this.busy = false;
    }
  }

  async confirm() {
    const pending = this.exchange;
    if (!pending || this.controller.signal.aborted || this.busy) return;
    this.busy = true;
    this.show("loading");
    try {
      const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(15000)]);
      const login = await tournamentSession(signal);
      if (this.controller.signal.aborted) return;
      if (pending.login && !sameLogin(pending.login, login)) return this.invalidate();
      if (login.userId === null) return this.show("signed-out");
      const action = pending.login ? "exchange-status" : "exchange";
      pending.login = login;
      this.applicant = login;
      if (!this.accepts(login)) return this.invalidate();
      const reply = await request({
        action, screenProof: this.screenProof, exchange: pending.exchange, operationId: pending.operationId,
      }, signal);
      if (this.controller.signal.aborted) return;
      // A reused HTTP connection may be reset after the server committed.
      // A transport-level replay must never trigger a fresh exchange.
      if (action === "exchange" && reply.status === "denied" &&
        (reply.reason === "consumed" || reply.reason === "throttled")) {
        return this.show("unknown");
      }
      if (reply.status === "admitted" && !sameLogin(login, await tournamentSession(signal))) {
        if (!this.controller.signal.aborted) this.invalidate();
        return;
      }
      this.receive(reply, false);
    } catch {
      if (!this.controller.signal.aborted) this.show(pending.login ? "unknown" : "login");
    } finally {
      this.busy = false;
    }
  }
}
