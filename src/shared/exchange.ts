/** One competition in a temporary room. A relay has one round per leg. */
export const EXCHANGE_TEAMS = ["white", "blue", "red", "green", "orange", "purple", "aqua", "pink", "gold", "black"] as const;
export type ExchangeTeam = typeof EXCHANGE_TEAMS[number];
export const exchangeTeamNames = {
  white: "白", blue: "青", red: "赤", green: "緑", orange: "橙", purple: "紫", aqua: "水色", pink: "桃", gold: "金", black: "黒",
} as const satisfies Record<ExchangeTeam, string>;

/** Keep the original left/right order for a duel. Larger fields use the
 * fixed roster order, starting with white, throughout the match. */
export function exchangeTeams(teamCount = 2): readonly ExchangeTeam[] {
  return teamCount === 2 ? ["blue", "white"] : EXCHANGE_TEAMS.slice(0, teamCount);
}

/** Both original teams are present in every configuration. Only index
 * additional colours from the roster returned by exchangeTeams. */
export type TeamMap<T> = { blue: T; white: T; [key: string]: T };
export function mapTeams<T>(teams: readonly ExchangeTeam[], value: (team: ExchangeTeam) => T): TeamMap<T> {
  return Object.fromEntries(teams.map(team => [team, value(team)])) as TeamMap<T>;
}
export type ExchangeMode = "total" | "wins" | "relay" | "series";
export interface ExchangeConfig {
  mode: ExchangeMode;
  teamSize: number;
  /** Omitted for a two-team match. Only a relay can have more than two. */
  teamCount?: number;
  /** Relay only. Omit for the 60-second scoring format. */
  wordsPerLeg?: number;
  /** Minutes from room creation until the host must start, 1–60. */
  signupMinutes: number;
}

/** Temporary HTTP commands also carry the existing guest, tab and optional host proof. */
export type ExchangeCommand = { op: "confirm" | "start" | "practice"; id: string; revision: number };

export type ExchangeOutcome = "blue" | "white" | "draw" | "void";
export type ExchangePair = { blue: string; white: string };
export type TeamNumbers = TeamMap<number>;

export interface ExchangeLobby extends ExchangeConfig {
  counts: TeamNumbers;
  /** Taken relay slots only, without revealing names on the join screen. */
  occupied?: TeamMap<number[]>;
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
