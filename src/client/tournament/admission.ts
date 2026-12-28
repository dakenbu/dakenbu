import type { TournamentSession } from "../../shared/tournament";
import type { LiveCommand, LiveReply, Reception as Proof } from "../../shared/tournament/live";

import { live, perform, sameLogin, tournamentSession } from "./transport";
type Exchange = { exchange: string; operationId: string; login?: TournamentSession };
type Receipt = Extract<LiveReply, {status: "admitted"}>;
type Reply = Extract<LiveReply, {status: "admitted" | "login" | "denied"}>;
type Action = Extract<LiveCommand, {action: "invite" | "exchange" | "exchange-status"}>;
export type ReceptionView = "loading" | "login" | "signed-out" | "unknown" | "admitted" | "invalid" | "owner";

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
  private screenProof: string = crypto.randomUUID();
  private exchange?: Exchange;
  private received?: Receipt;
  private guest = false;
  private readonly controller = new AbortController();
  private busy = false;
  private readonly show: (view: ReceptionView) => void;

  constructor(show: (view: ReceptionView) => void) {
    this.show = show;
  }

  proof(): Proof | undefined {
    if (!this.received || this.controller.signal.aborted) return;
    const { tournamentId, matchId, generation, receipt } = this.received;
    return { tournamentId, matchId, generation, receipt, screenProof: this.screenProof };
  }

  // Until the server notice confirms guest participation, a login may
  // still be required for this receipt or its unfinished exchange.
  confirmGuest = (receipt: string) => {
    if (this.received?.receipt === receipt) this.guest = true;
  };

  logout() {
    if (!this.guest && !this.controller.signal.aborted) this.invalidate();
  }

  dispose() {
    this.controller.abort();
    this.guest = false;
    this.received = undefined;
    this.exchange = undefined;
    this.screenProof = "";
  }

  invalidate(view: ReceptionView = "invalid") {
    this.dispose();
    this.show(view);
  }

  private receive(reply: Reply, allowLogin: boolean) {
    if (this.controller.signal.aborted) return;
    if (reply.status === "login" && allowLogin) {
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

  async enter(invite: string) {
    if (!invite || this.controller.signal.aborted || this.busy || this.received || this.exchange) return;
    this.busy = true;
    try {
      const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(15000)]);
      this.receive(await request({ action: "invite", invite, screenProof: this.screenProof }, signal), true);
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
