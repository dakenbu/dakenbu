/** One competition in a temporary room. A relay has one round per leg. */
export type ExchangeTeam = "blue" | "white";
export type ExchangeMode = "total" | "wins" | "relay";
export interface ExchangeConfig {
  mode: ExchangeMode;
  teamSize: number;
  /** Minutes from room creation until the host must start, 1–60. */
  signupMinutes: number;
}

/** Temporary HTTP commands also carry the existing guest, tab and optional host proof. */
export type ExchangeCommand = { op: "confirm" | "start" | "practice"; id: string; revision: number };

export type ExchangeOutcome = ExchangeTeam | "draw" | "void";
export type ExchangePair = { blue: string; white: string };
export type TeamNumbers = Record<ExchangeTeam, number>;

export interface ExchangeLobby extends ExchangeConfig {
  counts: TeamNumbers;
  /** Taken relay slots only, without revealing names on the join screen. */
  occupied?: Record<ExchangeTeam, number[]>;
  /** Changes whenever the roster changes, independently of pings and confirmations. */
  revision: number;
  hostConfirmed: boolean;
  /** Unique display names, never member IDs. Sent after confirmation to the roster and host. */
  pairs?: ExchangePair[];
}

export interface ExchangeNotice {
  id: string;
  kind: "start" | "result";
  at: number;
  expiresAt: number;
  /** Both notices are screen-only. Future commentary would need its own team-only data. */
  output: "screen";
}

export interface ExchangeGame extends ExchangeConfig {
  /** Omitted for visitors. */
  notice?: ExchangeNotice;
  /** The end signal carries no running submission count. */
  collecting?: true;
  team?: ExchangeTeam;
}

export type ExchangeRecord =
  | { status: "accepted"; score: number }
  | { status: "empty" | "withdrawn" | "missing" };

export type ExchangeStanding = { name: string; team: ExchangeTeam } & ExchangeRecord;

export interface ExchangeScore {
  outcome: ExchangeOutcome;
  /** Total points or wins, according to mode. */
  values: TeamNumbers;
  players: ExchangeStanding[];
  pairs?: (ExchangePair & { outcome: ExchangeOutcome })[];
}

export interface ExchangeResult extends ExchangeConfig, ExchangeScore {
  notice: ExchangeNotice;
  /** Disambiguated label for a participant who has no individual ranking row. */
  unrankedName?: string;
}

// Internal rule inputs. Only the display names may appear in the public draw.
export interface ExchangeEntry {
  memberId: string;
  name: string;
  team: ExchangeTeam;
  leg?: number;
}

export interface ExchangeRules {
  validConfig(config: ExchangeConfig): boolean;
  complete(config: ExchangeConfig, entries: readonly ExchangeEntry[]): boolean;
  rosterKey(entries: readonly ExchangeEntry[]): string;
  /** Pairs of member IDs, using the supplied permutation of white's canonical order. */
  draw(entries: readonly ExchangeEntry[], permutation: readonly number[]): ExchangePair[];
  /** Pairs of display names for a confirmed draw. */
  displayPairs(entries: readonly ExchangeEntry[], draw: readonly ExchangePair[]): ExchangePair[];
  score(config: ExchangeConfig, entries: readonly ExchangeEntry[],
    records: ReadonlyMap<string, ExchangeRecord>, draw?: readonly ExchangePair[]): ExchangeScore;
}
