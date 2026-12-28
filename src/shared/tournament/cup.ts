import type { CupRound, CupSize, CupView } from "../cup";
import type { ExchangeRecord } from "../exchange";

export type CupRow = { number: number; name: string; round: number } & (
  ExchangeRecord | { status: "bye" | "declined" }
);

export type CupStanding = {
  mode: "cup";
  outcome: "ranked";
  size: CupSize;
  rounds: CupRound[];
  ranks: string[][];
  // Only the rounds this viewer actually played. A bye isn't a typing turn.
  players?: CupRow[];
};

export type CupProgress = CupView & { players: CupRow[] };
