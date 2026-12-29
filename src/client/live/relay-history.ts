import { relayTiming, type RelayScoreboard, type RelayView } from "../../shared/relay";
import { LIVE_DURATION } from "../../shared/room-live";

export const legSeconds = LIVE_DURATION / 1000;

// The batting order can arrive before the local clock catches up. A score,
// on the other hand, can belong to a much earlier leg during collection.
export function relayMoment({ firstStartsAt, leg, teamSize }: Pick<RelayView, "firstStartsAt" | "leg" | "teamSize">, now: number) {
  let timing = relayTiming(firstStartsAt, leg);
  now = Math.max(timing.countdownAt, now);
  while (timing.leg < teamSize && now >= timing.endsAt) timing = relayTiming(firstStartsAt, timing.leg + 1);
  const elapsed = Math.floor((now - timing.startsAt) / 1000);
  return {
    leg: timing.leg, startsAt: timing.startsAt, elapsed,
    remaining: elapsed < 0 ? -elapsed : Math.max(0, legSeconds - elapsed),
  };
}

export type RelayMoment = ReturnType<typeof relayMoment>;

// A signed difference is a plotting coordinate, never a decision about the
// winner. The room must supply a consistent comparison on this very frame.
export function signedGap({ phase, leader, gap, values, noRecord, outcome, second }: RelayScoreboard) {
  if (phase === "live") {
    if (!Number.isInteger(second) || second < 1 || second >= legSeconds || noRecord?.length === 2) return;
  } else {
    if (phase !== "confirmed" && phase !== "final") return;
    if (second !== 0 && second !== legSeconds) return;
    if (phase === "final" && (noRecord?.length || !outcome || outcome !== leader)) return;
  }
  if (gap === undefined || !Number.isSafeInteger(gap) || gap < 0 || !validTotals(values)) return;
  if (leader === "draw") return gap === 0 && values.blue === values.white ? 0 : undefined;
  if (!gap || (leader !== "blue" && leader !== "white")) return;
  const signed = leader === "blue" ? gap : -gap;
  return values.blue - values.white === signed ? signed : undefined;
}

function validTotals({ blue, white }: RelayScoreboard["values"]) {
  return Number.isSafeInteger(blue) && blue >= 0 && Number.isSafeInteger(white) && white >= 0;
}

export interface RelaySplit {
  leg: number;
  blue: number;
  white: number;
  gap?: number;
}

interface Sample {
  leg: number;
  second: number;
  gap: number;
  kind: "start" | "live" | "confirmed" | "final";
}

export interface RelayPoint extends Sample {
  joined: boolean;
  turn: boolean;
}

export interface RelayHistory {
  points: readonly RelayPoint[];
  paused: boolean;
  split?: RelaySplit;
}

export const emptyHistory: RelayHistory = { points: [], paused: false };

export function relaySample(board: RelayScoreboard, clock: RelayMoment, size: number, history = emptyHistory): Sample | undefined {
  const { phase, leg, second, values } = board;
  if (!Number.isInteger(leg) || leg < 1 || leg > size) return;
  // A clock tick usually precedes delivery of second one. Hold an observed
  // start over that tick, but never insert it for a spectator joining later.
  const opening = clock.elapsed === 0 || (!history.paused && history.points.at(-1)?.kind === "start");
  if (phase === "waiting" && leg === 1 && clock.leg === 1 && opening &&
      second === 0 && values.blue === 0 && values.white === 0 && !board.noRecord?.length) {
    return { leg, second, gap: 0, kind: "start" };
  }
  const gap = signedGap(board);
  if (gap === undefined) return;
  if (phase === "live" && leg === clock.leg && clock.elapsed >= 0 && clock.remaining > 0) {
    return { leg, second, gap, kind: phase };
  }
  if ((phase === "confirmed" && leg < clock.leg) || (phase === "final" && leg === size)) {
    return { leg, second: legSeconds, gap, kind: phase };
  }
}

// Only a received confirmation can supply this recap. In particular, a
// waiting frame with the same totals cannot reconstruct a missed handoff.
function nextSplit(previous: RelaySplit | undefined, board: RelayScoreboard, clock: RelayMoment) {
  if (clock.elapsed >= 5 || board.phase === "final" || clock.leg === 1) return;
  const leg = clock.leg - 1;
  const saved = previous?.leg === leg ? previous : undefined;
  if (board.phase !== "confirmed" || board.leg !== leg) return saved;
  if (!validTotals(board.values)) return;
  const { blue, white } = board.values;
  const gap = signedGap(board);
  return saved && saved.blue === blue && saved.white === white && saved.gap === gap
    ? saved : { leg, blue, white, gap };
}

// One entry per observed second, plus at most one opening and one isolated
// finish per leg. Replacing a second also replaces its lead-change marker.
export function observeRelay(history: RelayHistory, board: RelayScoreboard, clock: RelayMoment, size: number): RelayHistory {
  const sample = relaySample(board, clock, size, history);
  const { points } = history;
  const split = nextSplit(history.split, board, clock);
  const last = points.at(-1);
  const unchanged = (paused: boolean) => history.paused === paused && history.split === split
    ? history : { points, paused, split };
  if (!sample) return unchanged(!!last);
  const { leg, second, gap, kind } = sample;
  if (last && (leg < last.leg || leg === last.leg && second < last.second)) return unchanged(true);
  const replace = last?.leg === leg && last.second === second;
  if (replace && !history.paused && last.kind === kind && last.gap === gap) return unchanged(false);
  const before = replace ? points.slice(0, -1) : points;
  const previous = before.at(-1);
  const joined = !history.paused && kind === "live" && previous?.leg === leg && previous.second === second - 1 &&
    (!replace || last.joined);
  // A run of ties does not erase the last lead. A missing second does.
  let earlier = joined ? previous : undefined;
  for (let i = before.length - 2; earlier?.gap === 0; --i) earlier = earlier.joined ? before[i] : undefined;
  const turn = !!earlier && earlier.gap * gap < 0;
  return { points: [...before, { ...sample, joined, turn }], split, paused: false };
}

// A change over five seconds and a recent reversal both require uninterrupted
// observations. A correction to the current gap must not move the reversal.
export function relayTrend(points: readonly RelayPoint[]) {
  const last = points.at(-1);
  if (!last?.gap || last.kind !== "live") return;
  for (let ago = 0; ago <= 5; ++ago) {
    const point = points[points.length - 1 - ago];
    if (ago < 3 && point.turn && point.gap * last.gap > 0) return { turn: point.second };
    if (ago === 5 && point.kind === "live" && point.gap * last.gap > 0) {
      return { change: Math.abs(last.gap) - Math.abs(point.gap) };
    }
    if (!point.joined) return;
  }
}
