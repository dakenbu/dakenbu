import type { ExchangeOutcome, ExchangeTeam, TeamNumbers } from "./exchange";

/** The first two starts reserve a full collection and break for each remaining gap. */
export const SERIES_REST = 5 * 60_000;
export const SERIES_GAMES = 3;

export interface SeriesRound {
  values: TeamNumbers;
  outcome: ExchangeOutcome;
  noRecord: ExchangeTeam[];
}

export interface SeriesAward {
  name: string;
  team: ExchangeTeam;
  scores: [number, number, number];
  total: number;
}

export interface SeriesAwards {
  mvps: SeriesAward[];
  comebacks: (SeriesAward & { improvement: number })[];
}

/** Confirmed results only. No individual data is needed to announce team scores. */
export interface SeriesSummary {
  rounds: SeriesRound[];
  values: TeamNumbers;
  noRecord: ExchangeTeam[];
  /** Present only after the third result. */
  outcome?: ExchangeOutcome;
  /** A strictly trailing side and the margin it needs in the remaining game(s). */
  chase?: { team: ExchangeTeam; needed: number };
  /** Screen only. Never attach these to a team announcement or round history. */
  awards?: SeriesAwards;
}

export interface SeriesView extends SeriesSummary {
  /** The frozen names of the first game, with the current preparation state. */
  roster: { name: string; team: ExchangeTeam; state: "pending" | "preparing" | "ready" }[];
  me?: string;
  /** Earliest signal time during the break. The latest is LiveLobby.expiresAt. */
  resumeAt?: number;
  cancelled?: true;
}
