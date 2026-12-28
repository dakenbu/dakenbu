import type { ExchangeEntry, ExchangeRecord, ExchangeTeam, TeamNumbers } from "./exchange";
import { exchangeOutcome, exchangeRules } from "./exchange-rules";
import {
  RELAY_STALE_AFTER, relayStaleSince, relayTiming, type RelayCue, type RelayLegResult, type RelayScoreboard, type RelayTiming,
} from "./relay";
import { LIVE_LEAD, LIVE_MAX_KEYS, TEMP_FINISH_WINDOW, TEMP_START_WINDOW } from "./room-live";
import { computeScoreMetrics } from "./scoring";

const sides = ["blue", "white"] as const;
const warnBefore = 5_000;
const maxScore = computeScoreMetrics(LIVE_MAX_KEYS, 0).score;

export function relaySchedule(acceptedAt: number, teamSize: number): RelayTiming[] {
  return Array.from({ length: teamSize }, (_, i) => relayTiming(acceptedAt + LIVE_LEAD, i + 1));
}

export function relayDeadline(createdAt: number, teamSize: number) {
  return createdAt + TEMP_START_WINDOW - relayTiming(LIVE_LEAD, teamSize).startsAt;
}

export function relayClose(createdAt: number, anchorStartsAt: number) {
  return Math.max(createdAt + TEMP_START_WINDOW, anchorStartsAt + TEMP_FINISH_WINDOW);
}

export function relayOrder(entries: readonly ExchangeEntry[], teamSize: number) {
  if (!exchangeRules.complete({ mode: "relay", teamSize, signupMinutes: 1 }, entries)) return;
  const slots: Record<ExchangeTeam, (ExchangeEntry & { leg: number })[]> = { blue: [], white: [] };
  for (const { memberId, name, team, leg } of entries) {
    if (!leg || !Number.isInteger(leg) || leg < 1 || leg > teamSize || slots[team][leg - 1]) return;
    slots[team][leg - 1] = { memberId, name, team, leg };
  }
  return slots.blue.map((blue, i) => ({ blue, white: slots.white[i] }));
}

type Exclusion = "absent" | "withdrawn" | "failed";
type Sample = { second: number; correctKeys: number; missKeys: number };
type Update = { team: ExchangeTeam } & (Sample | { status: Exclusion });
type Samples = Record<ExchangeTeam, readonly (Sample | undefined)[]>;

/** Private inputs of a single leg. Only the derived scoreboard goes on the wire. */
export interface RelayProgress {
  timing: RelayTiming;
  samples: Samples;
  excluded: Partial<Record<ExchangeTeam, Exclusion>>;
  second: number;
  values: TeamNumbers;
  staleSince?: number;
  nextAt: number;
}

export function newRelayProgress(timing: RelayTiming): RelayProgress {
  return { timing, samples: { blue: [], white: [] }, excluded: {}, second: 0,
    values: { blue: 0, white: 0 }, nextAt: timing.startsAt + RELAY_STALE_AFTER };
}

function insert(samples: Samples, team: ExchangeTeam, { second, correctKeys, missKeys }: Sample, elapsed: number) {
  const stream = samples[team];
  if (!Number.isInteger(second) || second < 1 || second * 1000 > elapsed || stream[second] ||
      !Number.isInteger(correctKeys) || correctKeys < 0 || correctKeys > LIVE_MAX_KEYS ||
      !Number.isInteger(missKeys) || missKeys < 0 || missKeys > 3000) return samples;
  // A missing packet can arrive after a later one. The two cumulative counts
  // must be monotone, but the actual score can fall when a player misses.
  for (const other of stream) {
    if (!other) continue;
    if (second > other.second ? correctKeys < other.correctKeys || missKeys < other.missKeys
      : correctKeys > other.correctKeys || missKeys > other.missKeys) return samples;
  }
  const next = stream.slice();
  next[second] = { second, correctKeys, missKeys };
  return { ...samples, [team]: next };
}

/** Run on a packet, a confirmed exclusion or a timer. Disconnects are not exclusions. */
export function relayProgress(state: RelayProgress, now: number, event?: Update): RelayProgress {
  const { timing } = state;
  if (now < timing.countdownAt || now >= timing.endsAt) return state;
  let { samples, excluded } = state;
  if (event && !excluded[event.team]) {
    if ("status" in event) {
      if (event.status !== "absent" || now === timing.countdownAt) excluded = { ...excluded, [event.team]: event.status };
    } else samples = insert(samples, event.team, event, now - timing.startsAt);
  }
  if (samples === state.samples && excluded === state.excluded && now < state.nextAt) return state;
  const active = sides.filter(team => !excluded[team]);
  if (!active.length) return { timing, samples, excluded, second: 0, values: { blue: 0, white: 0 }, nextAt: Infinity };

  // Keep the first packet for each team/second. If a withdrawal leaves only
  // one active batter, that side's latest sample immediately becomes usable.
  let second = Math.min(...active.map(team => samples[team].length - 1));
  while (second > state.second && !active.every(team => samples[team][second])) second--;
  second = Math.max(state.second, second);
  const values = { blue: 0, white: 0 };
  for (const team of active) {
    const point = samples[team][second];
    if (point) values[team] = computeScoreMetrics(point.correctKeys, point.missKeys).score;
  }

  // At the exact boundary, process samples of the same millisecond together,
  // even when a timer happened to run first. A later arrival must also account
  // for a timeout crossed while the timer itself was delayed.
  const priorLimit = state.staleSince ?? state.nextAt;
  const sampledAt = timing.startsAt + second * 1000;
  const staleSince = relayStaleSince(now, sampledAt, priorLimit);
  const nextAt = staleSince !== undefined ? Infinity : sampledAt + RELAY_STALE_AFTER;
  return { timing, samples, excluded, second, values, staleSince, nextAt };
}

type RecordInput = ExchangeRecord | { status: "absent" | "failed" | "invalid" };

/** Only validated records and confirmed non-participation can decide a race.
 * A missing sample, or even a contradictory provisional score, is immaterial. */
export function relayLegResult(progress: RelayProgress, revealedAt: number,
  records: Record<ExchangeTeam, RecordInput>): RelayLegResult {
  const values = { blue: 0, white: 0 };
  const status = { blue: records.blue.status, white: records.white.status };
  const recalculated: ExchangeTeam[] = [];
  for (const team of sides) {
    const record = records[team];
    const exclusion = progress.excluded[team];
    if (exclusion) status[team] = exclusion;
    else if (record.status === "accepted") {
      if (!Number.isInteger(record.score) || record.score < 0 || record.score > maxScore) throw new Error("Invalid relay score");
      values[team] = record.score;
      if (record.score !== progress.values[team]) recalculated.push(team);
    }
  }
  return { leg: progress.timing.leg, revealedAt, values, status, recalculated };
}

interface Leg {
  progress: RelayProgress;
  result?: RelayLegResult;
}

function compare({ blue, white }: TeamNumbers) {
  const leader: ExchangeTeam | "draw" = blue === white ? "draw" : blue > white ? "blue" : "white";
  return { gap: Math.abs(blue - white), leader };
}

function scoreboard(legs: readonly Leg[], now: number, confirmed: number): RelayScoreboard {
  const values = { blue: 0, white: 0 };
  const recorded = { blue: false, white: false };
  for (let i = 0; i < confirmed; ++i) {
    const result = legs[i].result!;
    for (const team of sides) {
      if (result.status[team] === "accepted") {
        recorded[team] = true;
        values[team] += result.values[team];
      }
    }
  }
  if (confirmed === legs.length) {
    const noRecord = sides.filter(team => !recorded[team]);
    const outcome = exchangeOutcome(recorded.blue ? values.blue : undefined, recorded.white ? values.white : undefined);
    return { phase: "final", leg: confirmed, second: 0, values, outcome,
      ...(noRecord.length ? { noRecord } : compare(values)) };
  }

  // The first unconfirmed leg owns the displayed points, even if later legs
  // have started (or finished). They still process their own progress.
  const progress = relayProgress(legs[confirmed].progress, now);
  const { timing, second, excluded } = progress;
  const noRecord = sides.filter(team => excluded[team]);
  const data = { leg: timing.leg, second, values, ...(noRecord.length && { noRecord }) };
  if (now < timing.startsAt && noRecord.length < 2) {
    return confirmed ? { phase: "confirmed", leg: confirmed, second: 0, values, ...compare(values) }
      : { ...data, phase: "waiting" };
  }
  for (const team of sides) values[team] += progress.values[team];
  if (now >= timing.endsAt) {
    const final = now >= legs[legs.length - 1].progress.timing.endsAt;
    return { ...data, phase: final ? "finalizing" : "collecting" };
  }
  if (noRecord.length === 2) return { ...data, phase: "no-record" };
  if (progress.staleSince !== undefined) return { ...data, phase: "stale", staleSince: progress.staleSince };
  return second ? { ...data, phase: "live", ...compare(values) } : { ...data, phase: "waiting" };
}

export interface RelayFrame {
  board: RelayScoreboard;
  /** Publish results and individual tables only through this prefix. */
  confirmed: number;
  cues: RelayCue[];
  nextAt: number;
}

function sameBoard(a: RelayScoreboard, b: RelayScoreboard) {
  return a.phase === b.phase && a.leg === b.leg && a.second === b.second && a.leader === b.leader &&
    a.gap === b.gap && a.values.blue === b.values.blue && a.values.white === b.values.white &&
    a.staleSince === b.staleSince && a.outcome === b.outcome && a.noRecord?.join() === b.noRecord?.join();
}

// One short-lived common cue at a time. No names, inputs, or scores for an
// individual. The worker attaches an ID and authorises each actual recipient.
function commentary(board: RelayScoreboard, current: RelayTiming, anchor: boolean,
  confirmed: number, revealedAt: number, now: number, previous?: RelayFrame): RelayCue | undefined {
  const { leg, countdownAt, startsAt, endsAt } = current;
  if (now < countdownAt) return;
  if (board.phase === "final") {
    return { kind: "result", leg, at: revealedAt, expiresAt: revealedAt + 5000, outcome: board.outcome };
  }
  if (now >= endsAt) return;
  if (now < startsAt) {
    if (confirmed && confirmed === leg - 1) return { kind: "confirmed", leg: confirmed, at: revealedAt, expiresAt: startsAt };
    return { kind: leg === 1 ? "start" : "handoff", leg, at: countdownAt, expiresAt: startsAt };
  }
  if (!anchor && now >= endsAt - warnBefore) return { kind: "next", leg, at: endsAt - warnBefore, expiresAt: endsAt };

  const old = previous?.cues[0];
  if (confirmed && confirmed > (previous?.confirmed ?? 0) && revealedAt >= startsAt) {
    return { kind: "confirmed", leg: confirmed, at: revealedAt, expiresAt: Math.min(endsAt, revealedAt + 3000) };
  }
  const lastPhase = previous?.board.leg === leg ? previous.board.phase : undefined;
  if (board.phase === "stale" && lastPhase !== "stale") {
    return { kind: "pause", leg, at: now, expiresAt: Math.min(endsAt, now + 3000) };
  }
  if (board.phase === "live") {
    const { leader, gap, second } = board;
    if (lastPhase !== "live" || previous?.board.leader !== leader) {
      return { kind: lastPhase === "stale" ? "resume" : "lead", leg, at: now, second, leader, gap,
        expiresAt: Math.min(endsAt, startsAt + second * 1000 + RELAY_STALE_AFTER) };
    }
    if (old?.leader === leader && old?.gap === gap) return old;
  }
  if (old?.kind === "confirmed" || (old?.kind === "pause" && board.phase === "stale")) return old;
}

/** Rebuild from the contiguous, published prefix each time. Call at nextAt even
 * if neither player sends a packet. Unchanged visible data retain their identity. */
export function relayBoard(legs: readonly Leg[], now: number, previous?: RelayFrame): RelayFrame {
  let confirmed = 0, revealedAt = -Infinity, nextAt = Infinity;
  let current = legs[0].progress.timing;
  function wake(at: number) {
    if (at > now) nextAt = Math.min(nextAt, at);
  }
  for (const { progress, result } of legs) {
    const { timing } = progress;
    if (timing.countdownAt <= now) current = timing;
    wake(timing.countdownAt);
    wake(timing.startsAt);
    wake(timing.endsAt);
    if (progress.nextAt < timing.endsAt) wake(progress.nextAt);
    if (timing.leg < legs.length) wake(timing.endsAt - warnBefore);
    if (result && result.leg === confirmed + 1 && result.leg === timing.leg) {
      wake(result.revealedAt);
      if (now >= timing.endsAt && now >= result.revealedAt) {
        confirmed++;
        revealedAt = Math.max(revealedAt, result.revealedAt);
      }
    }
  }
  let board = scoreboard(legs, now, confirmed);
  if (previous && sameBoard(board, previous.board)) board = previous.board;
  const cue = commentary(board, current, current.leg === legs.length, confirmed, revealedAt, now, previous);
  const cues: RelayCue[] = [];
  if (cue && cue.expiresAt > now) {
    const old = previous?.cues[0];
    cues.push(old && cue.kind === old.kind && cue.leg === old.leg && cue.at === old.at &&
      cue.leader === old.leader && cue.gap === old.gap && cue.second === old.second ? old : cue);
    wake(cue.expiresAt);
  }
  return { board, confirmed, cues, nextAt };
}
