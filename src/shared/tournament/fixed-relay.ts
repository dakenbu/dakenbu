import type { FixedPersonal, FixedResult } from "../fixed-relay-live";
import type { FixedRelayConfig } from "../fixed-relay";

export interface FixedStanding {
  mode: "fixed-relay";
  outcome: "draw" | "ranked";
  config: FixedRelayConfig;
  revision: string;
  startsAt: number;
  deadline: number;
  standings: FixedResult["standings"];
  winners: FixedResult["winners"];
  players?: (FixedPersonal & { number: number })[];
}
