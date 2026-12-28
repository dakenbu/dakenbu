import type { ExchangeTeam, TeamNumbers } from "../exchange";
import type { RelayLegResult, RelayScoreboard, RelayStatus } from "../relay";

export type Runner = {
  number: number;
  name: string;
  team: ExchangeTeam;
  leg: number;
} & ({ status: "accepted"; score: number } | { status: Exclude<RelayStatus, "accepted"> });

export type RaceResult = {
  mode: "relay";
  values: TeamNumbers;
  noRecord: ExchangeTeam[];
  outcome: "blue" | "white" | "draw" | "ranked";
  ranks?: Partial<Record<ExchangeTeam, number>>;
  players?: Runner[];
};

export type RaceView = {
  leg: number;
  firstStartsAt: number;
  absent?: boolean;
  watch?: {
    board: RelayScoreboard;
    results: Omit<RelayLegResult, "values">[];
    // Each runner may see the individual table for their own leg only.
    rows: Runner[];
  };
};

export type RelayMessage =
  | { type: "sample"; roundId: string; second: number; correctKeys: number; missKeys: number }
  | { type: "focus"; team: ExchangeTeam };
