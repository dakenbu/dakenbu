import type { ExchangeOutcome, ExchangeTeam, TeamMap, TeamNumbers } from "./exchange";
import { LIVE_DURATION, LIVE_GRACE } from "./room-live";

/** Leg numbers are one-based. All instants are on the room's clock, in ms. */
export const RELAY_LEAD = 10_000;
export const RELAY_HANDOFF = 3_000;
export const RELAY_STALE_AFTER = 3_000;
export const RELAY_RESUME_BELOW = 2_000;

/** The previous comparison can expire while either event loop is busy.
 * Include samples arriving exactly on that boundary before hiding the gap. */
export function relayStaleSince(now: number, sampledAt: number, priorLimit: number) {
  if (now < sampledAt + (priorLimit < now ? RELAY_RESUME_BELOW : RELAY_STALE_AFTER)) return;
  return Math.min(priorLimit, sampledAt + RELAY_STALE_AFTER);
}

export interface RelayTiming {
  leg: number;
  countdownAt: number;
  startsAt: number;
  endsAt: number;
  deadline: number;
}

export function relayTiming(firstStartsAt: number, leg: number): RelayTiming {
  const startsAt = firstStartsAt + (leg - 1) * (LIVE_DURATION + RELAY_HANDOFF);
  const endsAt = startsAt + LIVE_DURATION;
  return {
    leg, startsAt, endsAt, deadline: endsAt + LIVE_GRACE,
    countdownAt: startsAt - (leg === 1 ? RELAY_LEAD : RELAY_HANDOFF),
  };
}

export type RelayStatus = "accepted" | "empty" | "withdrawn" | "missing" | "invalid" | "absent" | "failed";

export interface RelayLegResult {
  leg: number;
  revealedAt: number;
  values: TeamNumbers;
  status: TeamMap<RelayStatus>;
  recalculated: ExchangeTeam[];
}

export type RelayExclusion = Extract<RelayStatus, "absent" | "withdrawn" | "failed">;
export interface RelayRanking {
  rank: number;
  gap: number; // to first place
}

export interface RelayField {
  /** Per-row time. Zero means no provisional sample or a fixed total. */
  seconds: TeamNumbers;
  excluded: Partial<Record<ExchangeTeam, RelayExclusion>>;
  /** Both omitted while waiting or collecting. No rank for a final non-finisher. */
  ranks?: Partial<Record<ExchangeTeam, RelayRanking>>;
  leaders?: ExchangeTeam[];
}

export interface RelayComparison {
  opponent: ExchangeTeam;
  /** Zero only for a comparison of fixed totals. */
  second: number;
  base: number;
  other: number;
  leader: ExchangeTeam | "draw";
  gap: number;
}

/** Sent only for the viewer's own team, or the director's approved selection.
 * Missing pairs have no current comparison. Never route these into common audio. */
export interface RelayFocus {
  output: "screen";
  team: ExchangeTeam;
  pairs: RelayComparison[];
  /** Race in progress only. A tie at the target rank can name multiple teams. */
  target?: { kind: "catch" | "ahead" | "tied"; rank: number; teams: ExchangeTeam[]; gap: number };
}

/** A single replacement, never deltas. During collection leg may precede the
 * active leg. second=0 means no in-leg sample. gap and leader travel together. */
export interface RelayScoreboard {
  phase: "waiting" | "live" | "stale" | "collecting" | "confirmed" | "no-record" | "finalizing" | "final";
  leg: number;
  second: number;
  values: TeamNumbers;
  /** Original room timeout, even when delayed frames arrive together. */
  staleSince?: number;
  gap?: number;
  leader?: ExchangeTeam | "draw";
  outcome?: ExchangeOutcome;
  noRecord?: ExchangeTeam[];
  /** Three or more teams. The public field and viewer-specific comparisons
   * are replaced together, never used to calculate ranks on a device. */
  multi?: RelayField;
  focus?: RelayFocus;
}

/** Only team facts eligible for all authorised spectators. No names, text,
 * per-player records or instructions to the next batter. */
export interface RelayCue {
  kind: "start" | "handoff" | "next" | "lead" | "pause" | "resume" | "confirmed" | "result";
  leg: number;
  at: number;
  expiresAt: number;
  second?: number;
  leader?: ExchangeTeam | "draw";
  gap?: number;
  outcome?: ExchangeOutcome;
  leaders?: ExchangeTeam[];
}

export interface RelayNotice extends RelayCue {
  id: string;
  version: number;
  output: "common";
}

export interface RelayView {
  /** Stable lobby ID. Each individual game has its own ID for play and submission. */
  id: string;
  leg: number;
  teamSize: number;
  firstStartsAt: number;
  teamCount?: number;
  lineup: TeamMap<string[]>;
  me?: {
    team: ExchangeTeam;
    leg: number;
    seat: "here" | "elsewhere";
    seatVersion: number;
    ready: boolean;
    /** Confirmed absence at the cutoff, never merely a lost connection. */
    absent?: true;
  };
  /** Missing during one's own turn on every tab. Personal tables are served
   * separately, after a fresh authorisation for the requested history. */
  watch?: {
    board: RelayScoreboard;
    results: Omit<RelayLegResult, "values">[];
    notice?: RelayNotice;
  };
}
