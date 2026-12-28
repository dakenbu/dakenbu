import { TEMP_LIFETIME } from "../../../shared/room-live";
import { sha256Base64Url } from "../../lib/crypto";
import { quotaRequest, type TournamentQuotaCommand } from "../protocol";
import type { Scope, Snapshot } from "../../tournament/ports";

// Reads that time out grant nothing. For writes, callers have to resolve the
// original operation against the authoritative record before proceeding.
export async function within<T>(work: Promise<T>, ms = 5000): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), ms);
    })]);
  } catch {
    return;
  } finally {
    clearTimeout(timer);
  }
}

type LeaseState = { state: "reserved" | "held" | "expired" | "throttled"; remainingMs: number };
export type LeaseScope = Pick<Scope, "tournamentId" | "generation">;
const leaseId = (scope: LeaseScope) => sha256Base64Url("tournament-lease-v1\0" + scope.tournamentId + "\0" + scope.generation);

async function request(exports: Cloudflare.Exports, scope: LeaseScope, command: TournamentQuotaCommand): Promise<LeaseState> {
  const res = await quotaRequest(exports, await leaseId(scope), command);
  if (res.status === 429) return { state: "throttled", remainingMs: 0 };
  if (!res.ok) throw new Error("quota unavailable");
  return res.json<LeaseState>();
}

export async function release(exports: Cloudflare.Exports, scope: LeaseScope, pendingReservation = false) {
  for (const tournament of ["release", "status", "release"] as const) {
    const command = tournament === "release" ? { tournament, pendingReservation } as const : { tournament } as const;
    const result = await within(request(exports, scope, command));
    if (result?.state === "expired") return true;
  }
  return false;
}

// A quota reservation belongs to one D1 generation. An ambiguous request is
// queried under that same key. Do not reserve again to recover a lost reply.
export class Lease {
  private until = 0;
  private nextCheck = 0;
  private capped = false;
  private requested = false;
  private checking?: Promise<void>;
  expired = false;

  constructor(private exports: Cloudflare.Exports, private scope: LeaseScope) {}

  get available() { return !this.expired && this.until > Date.now(); }

  private async call(command: TournamentQuotaCommand) {
    const sent = Date.now();
    const response = await within(request(this.exports, this.scope, command));
    if (!response) return;
    if (response.state === "held") {
      this.until = sent + response.remainingMs;
      if (!this.nextCheck || command.tournament === "renew") this.nextCheck = sent + 120_000;
    }
    if (response.state === "expired") this.expired = true;
    return response.state;
  }

  async reserve(bucket: string) {
    let state;
    if (!this.requested) {
      this.requested = true;
      state = await this.call({ tournament: "reserve", bucket });
    }
    if (!state) state = await this.call({ tournament: "status" });
    if (state === "reserved") {
      state = await this.call({ tournament: "confirm" }) ?? await this.call({ tournament: "status" });
    }
    return state;
  }

  check(snapshot: Snapshot) {
    if (!this.checking) {
      this.checking = this.refresh(snapshot).finally(() => { this.checking = undefined; });
    }
    return this.checking;
  }

  private async refresh(snapshot: Snapshot) {
    if (this.expired || snapshot.openedAt === null) return;
    if (!this.capped) {
      const remainingMs = snapshot.openedAt + TEMP_LIFETIME - snapshot.now;
      const result = await this.call({ tournament: "cap", remainingMs });
      this.capped = result === "held";
      if (!result) await this.call({ tournament: "status" });
    }
    if (!this.available && !this.expired) await this.call({ tournament: "status" });
    if (this.available && Date.now() >= this.nextCheck) {
      if (!await this.call({ tournament: "renew" })) {
        // The old deadline still applies until the confirming read arrives.
        await this.call({ tournament: "status" });
        this.nextCheck = Date.now() + 5000;
      }
    }
  }
}
