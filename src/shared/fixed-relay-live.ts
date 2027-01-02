import type { ExchangeTeam } from "./exchange";
import type { FixedCompletion, FixedOutcome, FixedReceipt, FixedRelayConfig, fixedRelayResult } from "./fixed-relay";
import type { WordItem } from "./types";

// A last spectator update must expire before its recipient starts typing,
// even if the message announcing the handoff never arrives.
export const FIXED_WATCH_WINDOW = 3000;

// The pack is immutable. Encode preset IDs as the decimal part of <packId>-w-<n>.
// Even 20 complete records fit in the ordinary 512-character socket frame.
export type FixedLog = [wordNumber: number, completed: boolean, correctKeys: number];
export function fixedRelayLog(packId: FixedRelayConfig["packId"], log: FixedCompletion): FixedLog {
  const n = Number(log.wordId.slice(packId.length + 3));
  if (!Number.isInteger(n) || n < 1 || n > 300 || log.wordId !== packId + "-w-" + n) {
    throw new Error("固定題数リレーのお題IDが一致しません。");
  }
  return [n, log.completed, log.correctKeys];
}

export type FixedRelayInput = { id: string; leg: number } & (
  | { type: "fixed-start" }
  | { type: "fixed-progress"; seq: number; completed: number }
  | { type: "fixed-submit"; submission: string; logs: FixedLog[] }
  | { type: "fixed-receipt"; submission: string; query?: number }
  | { type: "fixed-withdraw"; reason: "unable" | "withdrawn" }
);
export type FixedReply =
  | { type: "fixed-receipt"; id: string; receipt: FixedReceipt }
  | { type: "fixed-missing"; id: string; leg: number; submission: string; query?: number };
export type FixedResult = NonNullable<ReturnType<typeof fixedRelayResult>>;
export interface FixedPersonal {
  team: ExchangeTeam;
  leg: number;
  name: string;
  status: "accepted" | "rejected" | "missing" | "absent" | "unable" | "withdrawn" | "not-called";
  elapsedMs?: number;
  cumulativeMs?: number;
  correctionMs?: number;
}

export interface FixedRow {
  team: ExchangeTeam;
  leg: number;
  current?: string;
  next?: string;
  startsAt?: number;
  phase: "countdown" | "typing" | "confirming" | "awaiting" | "finished" | "dnf";
  completed: number;
  total: number;
  at?: number;
  stale?: boolean;
  checking?: "submission" | "next";
  outcome?: FixedOutcome;
  passages: number[]; // Official cumulative milliseconds, excluding confirmation delays.
}

// Positive means the second team has the shorter cumulative time. Undefined is displayed as —.
export function fixedRelayGap(a: FixedRow, b: FixedRow) {
  const leg = Math.min(a.passages.length, b.passages.length);
  if (leg) return { leg, differenceMs: a.passages[leg - 1] - b.passages[leg - 1] };
}

export interface FixedRelayView {
  id: string;
  config: FixedRelayConfig;
  startsAt: number;
  deadline: number;
  me?: {
    team: ExchangeTeam; leg: number; seatVersion: number; seat: "here" | "elsewhere";
    ready: boolean; phase: "waiting" | "active" | "done";
    checking?: "submission" | "next";
    /** Only the selected screen. Do not render, announce or accept input before startsAt. */
    turn?: { startsAt: number; words: WordItem[] };
  };
  watch?: { issuedAt: number; expiresAt: number; sampleVersion: number; rows: FixedRow[] };
  result?: FixedResult;
}
