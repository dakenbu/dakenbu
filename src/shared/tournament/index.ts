import { validMatchConfig } from "./settings";
import type { FixedStanding } from "./fixed-relay";
import type { CupStanding } from "./cup";
import type { SeriesStanding } from "./series";
import type { RaceResult } from "./relay";
import type { CupConfig } from "../cup";
import type { ExchangeConfig, ExchangeRecord, ExchangeScore } from "../exchange";
import { TEMP_LIFETIME } from "../room-live";

const DAY = 86_400_000;
export const DRAFT_LIFETIME = 90 * DAY;
export const TOURNAMENT_LIFETIME = DAY;
export const RESULT_LIFETIME = 31 * DAY;
export const ERASE_WITHIN = DAY;
export const HOST_GRACE = 120_000;
export const RESERVATION_MS = 30_000;
export const TOURNAMENT_NOTICE_VERSION = 2;

export interface TournamentInput {
  name: string;
  organizerName: string;
  scheduledAt: number | null;
  loginRequired: boolean;
}

export interface TournamentCreation {
  expectedUserId: string;
  input: TournamentInput;
}

export type MatchConfig = ExchangeConfig | ({ mode: "cup" } & CupConfig);
export interface MatchInput {
  name: string;
  packId: string;
  passcodeRequired: boolean;
  config: MatchConfig;
}

export type MatchOutcome = "unplayed" | "expired" | "cancelled" | "void" | "completed";
export type MatchStatus = "pending" | "opening" | "open" | "closed";
export type TournamentStatus = "draft" | "active" | "ended";
export type TotalPlayer = { number: number; name: string; team: "blue" | "white" } & ExchangeRecord;
export type MatchResult = TotalResult | FixedStanding | RaceResult | CupStanding | SeriesStanding;

export interface TotalResult {
  mode?: "total" | "wins";
  outcome: "blue" | "white" | "draw";
  values: { blue: number; white: number };
  // A restricted view carries only the absence of a team total. A
  // genuine zero is a score, including when the other side has no record.
  noRecord?: TotalPlayer["team"][];
  players?: TotalPlayer[];
  // In a wins match values are wins, never points. Only display names cross the room boundary.
  pairs?: ExchangeScore["pairs"];
}

export function teamsWithoutRecords({ players, noRecord }: TotalResult) {
  return players ? (["blue", "white"] as const).filter(team =>
    !players.some(p => p.team === team && p.status === "accepted")) : noRecord ?? [];
}

export function tournamentDeadlines(createdAt: number, firstOpenedAt: number | null) {
  return {
    lastOpenAt: firstOpenedAt === null ? null : firstOpenedAt + TOURNAMENT_LIFETIME - TEMP_LIFETIME,
    endsAt: firstOpenedAt === null ? null : firstOpenedAt + TOURNAMENT_LIFETIME,
    expiresAt: firstOpenedAt === null ? createdAt + DRAFT_LIFETIME : firstOpenedAt + RESULT_LIFETIME,
  };
}

export const matchOutcomeLabel: Record<MatchOutcome, string> = {
  unplayed: "未開催",
  expired: "不成立（開始前）",
  cancelled: "中止",
  void: "不成立（競技終了）",
  completed: "完了",
};

export const enabledForTournament = validMatchConfig;

export interface TournamentSummary extends TournamentInput {
  id: string;
  status: TournamentStatus;
  version: number;
  listVersion: number;
  generation: number;
  createdAt: number;
  openedAt: number | null;
  endedAt: number | null;
  expiresAt: number;
  matchCount: number;
  currentMatch: string | null;
  currentMatchName?: string | null;
}

export interface TournamentMatch extends MatchInput {
  id: string;
  status: MatchStatus;
  version: number;
  generation: number | null;
  openedAt: number | null;
  closedAt: number | null;
  startDeadline: number | null;
  outcome: MatchOutcome | null;
  reason: string | null;
  publishedAt: number | null;
  result: MatchResult | null;
  controlGeneration: number | null;
  phase: "lobby" | "playing" | "break" | "saving" | "checking" | "failed" | "published" | null;
}

export interface TournamentDetail extends TournamentSummary {
  matches: TournamentMatch[];
}

export type TournamentCommand =
  | { op: "edit"; version: number; input: TournamentInput }
  | { op: "add"; listVersion: number; input: MatchInput }
  | { op: "editMatch"; matchId: string; version: number; input: MatchInput }
  | { op: "remove"; matchId: string; version: number; listVersion: number }
  | { op: "reorder"; listVersion: number; matchIds: string[] }
  | { op: "end"; listVersion: number; pendingCount: number }
  | { op: "delete"; confirmed: true };

export interface TournamentSession {
  userId: string | null;
  sessionId: string | null;
}

export type TournamentListResponse = { tournaments: TournamentSummary[]; now: number };
export type TournamentResponse = { tournament: TournamentDetail; now: number };
