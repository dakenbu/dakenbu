import type { SeriesSummary, SeriesView } from "../series";
import type { TotalPlayer } from "./index";

export type SeriesRow = TotalPlayer & { round: number };
export type SeriesStanding = Omit<SeriesSummary, "outcome" | "chase"> & {
  mode: "series";
  outcome: "blue" | "white" | "draw";
  players?: SeriesRow[];
};
export type SeriesProgress = SeriesView & { players: SeriesRow[]; restElapsed?: true };
