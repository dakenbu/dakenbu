import type { LiveReply } from "../../../shared/tournament/live";
import { constantTimeEqual } from "../../lib/crypto";
import type { Identity, Recipient } from "../../tournament/ports";
import { loginError, recipient, target, type Holder, type Lobby, type Player } from "./lobby";
import { deny, type Command } from "./protocol";

const MAX_WAITING = 100;
const RECEIPT_MS = 5 * 60_000;
const EXCHANGE_MS = 10 * 60_000;
type Receipt = {
  until: number;
  screenProof: string;
  login: Identity | null;
  holder?: Holder;
  informedVersion?: number;
  applied?: { operationId: string; player: Player; version: number; statusUntil: number };
};
type Exchange = { until: number; screenProof: string; used?: { operationId: string; receipt: string } };
export type AdmissionCommand = Extract<Command, { action: "self" | "info" | "invite" | "exchange" |
  "exchange-status" | "apply" | "apply-status" }>;
export interface Permission {
  authorize(who: Recipient, work: () => LiveReply): Promise<LiveReply>;
  register(identity: Identity): Promise<LiveReply | undefined>;
  inspect(work: () => LiveReply): Promise<LiveReply>;
  changed(): void;
}

const encoder = new TextEncoder();
function sameVerifier(expected?: string, actual?: string) {
  if (!expected || !actual) return expected === actual;
  return constantTimeEqual(encoder.encode(expected), encoder.encode(actual));
}

// Only the original page can exchange an invitation or use its receipt.
// Neither a valid login nor a match ID alone can fetch the entry notice.
export class Admission {
  private exchanges = new Map<string, Exchange>();
  private receipts = new Map<string, Receipt>();

  constructor(private lobby: Lobby, private permission: Permission, private verifier?: string) {}

  prune(login?: string | ((identity: Identity | null) => boolean)) {
    const invalid = typeof login === "function" ? login : (identity: Identity | null) =>
      login !== undefined && identity?.session.key === login;
    const now = Date.now();
    for (const [key, receipt] of this.receipts) {
      if ((receipt.applied?.statusUntil ?? receipt.until) <= now || invalid(receipt.login) ||
        (receipt.applied && !this.lobby.accepts(receipt.applied.player))) this.receipts.delete(key);
    }
    for (const [key, item] of this.exchanges) {
      if (item.until <= now || (item.used && !this.receipts.has(item.used.receipt))) this.exchanges.delete(key);
    }
  }

  private issue(screenProof: string, login: Identity | null, holder?: Holder): LiveReply {
    if (this.receipts.size >= MAX_WAITING) return deny("throttled");
    const receipt = crypto.randomUUID();
    this.receipts.set(receipt, { until: Date.now() + RECEIPT_MS, screenProof, login, holder });
    return { status: "admitted", ...this.lobby.scope, receipt };
  }

  // A signed owner cookie can remain after logout. Only a verified owner
  // must enter through the director page. A failed lookup never authorizes
  // a guest, and a login-bound receipt always retains its original identity.
  private async ownerRestriction(identity: Identity | null, allowGuest = false) {
    if (identity?.userId !== this.lobby.ownerId) return;
    const reply = await this.permission.register(identity) ??
      await this.permission.authorize(recipient(identity, "owner"), () => deny("owner"));
    if (allowGuest && reply.status === "denied" && reply.reason === "login-required") return;
    return reply;
  }

  async run(cmd: AdmissionCommand, identity: Identity | null): Promise<LiveReply> {
    this.prune();
    const { lobby, permission } = this;
    if (cmd.action === "self") {
      const holder = lobby.holder;
      if (lobby.resolve(cmd) !== holder) return deny("replaced");
      return loginError(holder, identity) ?? permission.authorize(target(holder), () =>
        lobby.directorUnavailable(holder) ?? this.issue(cmd.screenProof, identity, holder));
    }
    if (cmd.action === "invite") {
      if (cmd.invite !== lobby.invite) return deny();
      if (!lobby.info.tournament.loginRequired) {
        const restriction = await this.ownerRestriction(identity, true);
        if (restriction) return restriction;
        return permission.authorize(recipient(null, "invite"), () => this.issue(cmd.screenProof, null));
      }
      if (identity) {
        const reply = await this.ownerRestriction(identity) ?? await permission.register(identity) ??
          await permission.authorize(recipient(identity, "invite"), () => this.issue(cmd.screenProof, identity));
        // A signed cookie can outlive its login. Only a definitive refusal
        // permits a fresh login flow. Never downgrade a required seat.
        if (reply.status !== "denied" || reply.reason !== "login-required") return reply;
      }
      return permission.inspect(() => {
        if (this.exchanges.size >= MAX_WAITING) return deny("throttled");
        const exchange = lobby.scope.tournamentId + "." + crypto.randomUUID();
        this.exchanges.set(exchange, { until: Date.now() + EXCHANGE_MS, screenProof: cmd.screenProof });
        return { status: "login", exchange };
      });
    }
    if ("exchange" in cmd) {
      const item = this.exchanges.get(cmd.exchange);
      if (!item || item.screenProof !== cmd.screenProof) return deny("expired");
      if (!identity) return deny("login-required");
      const restriction = await this.ownerRestriction(identity);
      if (restriction) return restriction;
      if (cmd.action === "exchange-status") {
        const lookup = (): LiveReply => {
          const now = Date.now();
          if (this.exchanges.get(cmd.exchange) !== item || item.until <= now) return deny("expired");
          if (!item.used) {
            // Fence the original request only if it still hasn't issued a receipt.
            this.exchanges.delete(cmd.exchange);
            return deny("expired");
          }
          const { operationId, receipt } = item.used;
          if (operationId !== cmd.operationId) return deny();
          const saved = this.receipts.get(receipt);
          if (!saved || saved.applied || saved.until <= now) return deny("expired");
          return loginError(saved.login, identity) ?? { status: "admitted", ...lobby.scope, receipt };
        };
        // Reject known mismatches early, then read again after authorization.
        if (item.used) {
          const result = lookup();
          if (result.status !== "admitted") return result;
        } else {
          const refusal = await permission.register(identity);
          if (refusal) return refusal;
        }
        return permission.authorize(recipient(identity, "exchange"), lookup);
      }
      if (item.used) return deny("consumed");
      return await permission.register(identity) ?? permission.authorize(recipient(identity, "exchange"), () => {
        if (item.used || item.until <= Date.now() || this.exchanges.get(cmd.exchange) !== item) return deny("expired");
        const issued = this.issue(cmd.screenProof, identity);
        if (issued.status === "admitted") item.used = { operationId: cmd.operationId, receipt: issued.receipt };
        return issued;
      });
    }
    const receipt = this.receipts.get(cmd.receipt);
    if (!receipt || receipt.screenProof !== cmd.screenProof) return deny("expired");
    const { login, holder } = receipt;
    if (!holder) {
      const restriction = await this.ownerRestriction(identity, !login);
      if (restriction) return restriction;
    }
    const err = loginError(login, identity);
    if (err) return err;
    // A completed dual-role application belongs to the original player.
    // It may be queried even if another screen has taken over direction.
    const directing = holder && !receipt.applied;
    if (directing && holder !== lobby.holder) return deny("replaced");
    return permission.authorize(directing && holder ? target(holder) : recipient(login, "receipt"), () => {
      const until = cmd.action === "apply-status" && receipt.applied ? receipt.applied.statusUntil : receipt.until;
      if (until <= Date.now() || !this.receipts.has(cmd.receipt)) return deny("expired");
      if (directing && holder) {
        const unavailable = lobby.directorUnavailable(holder);
        if (unavailable) return unavailable;
      }
      if (cmd.action === "apply-status") {
        const used = receipt.applied;
        if (!used) {
          this.receipts.delete(cmd.receipt);
          return deny("expired");
        }
        return used.operationId === cmd.operationId && lobby.accepts(used.player) &&
          used.version === used.player.version && used.player.returnProof === cmd.returnProof ?
          lobby.seated(used.player) : deny();
      }
      if (receipt.applied) return deny("consumed");
      if (cmd.action === "info") {
        receipt.informedVersion = lobby.info.noticeVersion;
        return { status: "info", info: lobby.info };
      }
      if (!cmd.accepted || receipt.informedVersion !== lobby.info.noticeVersion ||
        cmd.noticeVersion !== receipt.informedVersion) return deny("changed");
      if (!sameVerifier(this.verifier, cmd.passcode)) return deny("wrong-passcode");
      const player = lobby.add(cmd, login);
      if ("status" in player) return player;
      // A lost acknowledgement must remain recoverable for the initial
      // connection window. Later disconnects must not extend that window.
      const statusUntil = Math.max(receipt.until, player.releaseAt ?? 0);
      receipt.applied = { operationId: cmd.operationId, player, version: player.version, statusUntil };
      permission.changed();
      return lobby.seated(player);
    });
  }
}
