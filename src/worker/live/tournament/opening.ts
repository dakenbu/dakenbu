import { PRESET_PACKS } from "../../../shared/presets";
import { validMatchConfig } from "../../../shared/tournament/settings";
import type { LiveReply } from "../../../shared/tournament/live";
import type { Identity, Opening, Reserve, Scope, Snapshot, TournamentRecords } from "../../tournament/ports";
import { Lease, within } from "./lease";
import { loginError, type Holder } from "./lobby";
import { closed, deny, pending, type Command } from "./protocol";

type Open = Extract<Command, { action: "open" }>;
type Query = Open | Extract<Command, { action: "open-status" }>;
export type Ready = { snapshot: Snapshot; holder: Holder; invite: string; lease: Lease; verifier?: string };

// This object may finish an in-flight opening. A new instance created after
// eviction has no prepared invitation and must never revive an open match.
export class OpeningAttempt {
  readonly scope: Scope;
  private readonly request: Opening;
  private lease: Lease;
  private reserved = false;
  private requested = false;
  private invite?: string;
  private refusal?: LiveReply;
  finished = false;

  constructor(exports: Cloudflare.Exports, private records: TournamentRecords, private command: Open,
    identity: Identity, private bucket: string) {
    const { tournamentId, matchId, generation, operationId, controlProof } = command;
    this.scope = { tournamentId, matchId, generation: generation + 1 };
    this.request = { ...this.scope, ...identity, operationId, proofHash: controlProof };
    this.lease = new Lease(exports, this.scope);
  }

  matches(cmd: Query, identity: Identity | null) {
    const original = this.command;
    return cmd.matchId === original.matchId && cmd.operationId === original.operationId &&
      cmd.controlProof === original.controlProof && !loginError(this.request, identity) &&
      cmd.generation === original.generation && (cmd.action === "open-status" ||
        cmd.tournamentVersion === original.tournamentVersion && cmd.matchVersion === original.matchVersion &&
        cmd.passcode === original.passcode);
  }

  private ready(snapshot: Snapshot): Ready | LiveReply {
    if (this.finished || !this.invite || snapshot.phase !== "lobby") return closed;
    const { userId, session, proofHash, operationId } = this.request;
    const holder: Holder = { kind: "director", source: "open", userId, session, proofHash, operationId,
      controlGeneration: 1, confirmed: false, seenUntil: 0, pingSequence: 0,
      opening: { tournamentVersion: this.command.tournamentVersion, matchVersion: this.command.matchVersion,
        verifier: this.command.passcode } };
    this.finished = true;
    return { snapshot, holder, lease: this.lease, invite: this.invite, verifier: this.command.passcode };
  }

  private async cancel(error: LiveReply) {
    this.refusal = error;
    const result = await within(this.records.cancel({ ...this.scope, operationId: this.request.operationId }));
    if (result?.status === "ok") {
      this.finished = true;
      return error;
    }
    // A confirmation may have won the race with cancellation.
    const info = await within(this.records.inspect(this.scope));
    if (info?.status === "ok" && info.phase === "lobby" && this.invite) return this.ready(info);
    if (info?.status === "ok" && info.phase === "closed") {
      this.finished = true;
      return closed;
    }
    return pending();
  }

  get releaseOnFailure() { return this.reserved; }

  async advance(): Promise<Ready | LiveReply> {
    if (this.finished) return closed;
    if (this.refusal) return this.cancel(this.refusal);
    if (!this.reserved) {
      const reserve: Reserve = { ...this.request, previousGeneration: this.scope.generation - 1,
        version: this.command.tournamentVersion, matchVersion: this.command.matchVersion };
      // Resolve a lost response without issuing a second reservation. The
      // fence consumes a missing ID even if the first request reaches D1 late.
      const first = !this.requested;
      this.requested = true;
      const info = await within(first ? this.records.reserve(reserve) : this.records.fenceOpening(this.request));
      if (info?.status === "denied" || info?.status === "ok" && info.phase !== "opening") {
        this.finished = true;
        return deny("changed");
      }
      if (info?.status !== "ok" || this.finished) return pending();
      this.reserved = true;
      const { config, packId } = info.match;
      if (config.mode === "relay" && config.wordsPerLeg !== undefined &&
        !PRESET_PACKS.some(pack => pack.id === packId && pack.words.length >= config.teamSize * config.wordsPerLeg!)) {
        return this.cancel(deny("changed"));
      }
      if (!validMatchConfig(info.match.config) || info.match.passcodeRequired !== !!this.command.passcode) {
        return this.cancel(deny("changed"));
      }
    }
    if (!this.invite) {
      const state = await this.lease.reserve(this.bucket);
      if (this.finished) return closed;
      if (state === "throttled") return this.cancel(deny("throttled"));
      // A lost confirmation can leave a valid reservation. On the next
      // advance, Lease checks this same key before confirming it again.
      if (state === "reserved") return pending();
      if (state === "expired" || !this.lease.available) return this.cancel(deny("expired"));
      this.invite = this.scope.tournamentId + "." + crypto.randomUUID();
    } else {
      const info = await within(this.records.inspect(this.scope));
      if (info?.status === "ok" && info.phase === "lobby") return this.ready(info);
      if (info?.status !== "ok" || info.phase !== "opening" || !this.lease.available || !info.remainingMs) {
        return this.cancel(deny("expired"));
      }
    }
    if (this.finished) return closed;
    const result = await within(this.records.confirm({ ...this.request, quotaConfirmed: true }));
    if (result?.status === "ok") return this.ready(result);
    if (result?.status === "denied") return this.cancel(deny("changed"));
    return pending();
  }
}
