import { exchangeTeams, mapTeams, type ExchangeEntry, type ExchangeRecord, type ExchangeTeam, type TeamMap, type TeamNumbers } from "./exchange";
import { exchangeOutcome, exchangeRules } from "./exchange-rules";
import {
  RELAY_LEAD, RELAY_STALE_AFTER, relayTiming, type RelayCue, type RelayFocus, type RelayLegResult, type RelayScoreboard, type RelayTiming,
} from "./relay";
import { relayField, relayFocus } from "./relay-field";
import { relayProgress, type RelayProgress } from "./relay-progress";
import { LIVE_MAX_KEYS, TEMP_FINISH_WINDOW, TEMP_START_WINDOW } from "./room-live";
import { computeScoreMetrics } from "./scoring";

export { newRelayProgress, relayProgress, type RelayProgress } from "./relay-progress";

const warnBefore = 5_000;
const maxScore = computeScoreMetrics(LIVE_MAX_KEYS, 0).score;

export function relaySchedule(acceptedAt: number, teamSize: number): RelayTiming[] {
  return Array.from({ length: teamSize }, (_, i) => relayTiming(acceptedAt + RELAY_LEAD, i + 1));
}

export function relayDeadline(createdAt: number, teamSize: number) {
  return createdAt + TEMP_START_WINDOW - relayTiming(RELAY_LEAD, teamSize).startsAt;
}

export function relayClose(createdAt: number, anchorStartsAt: number) {
  return Math.max(createdAt + TEMP_START_WINDOW, anchorStartsAt + TEMP_FINISH_WINDOW);
}

export function relayOrder(entries: readonly ExchangeEntry[], teamSize: number, teamCount = 2) {
  if (!exchangeRules.complete({ mode: "relay", teamSize, teamCount, signupMinutes: 1 }, entries)) return;
  const teams = exchangeTeams(teamCount);
  const slots = mapTeams<(ExchangeEntry & { leg: number })[]>(teams, () => []);
  for (const { memberId, name, team, leg } of entries) {
    if (!leg || !Number.isInteger(leg) || leg < 1 || leg > teamSize || slots[team][leg - 1]) return;
    slots[team][leg - 1] = { memberId, name, team, leg };
  }
  return Array.from({ length: teamSize }, (_, i) => mapTeams(teams, team => slots[team][i]));
}

type RecordInput = ExchangeRecord | { status: "absent" | "failed" | "invalid" };

/** Only validated records and confirmed non-participation can decide a race.
 * A missing sample, or even a contradictory provisional score, is immaterial. */
export function relayLegResult(progress: RelayProgress, revealedAt: number,
  records: TeamMap<RecordInput>): RelayLegResult {
  const values = mapTeams(progress.teams, () => 0);
  const status = mapTeams(progress.teams, team => records[team].status);
  const recalculated: ExchangeTeam[] = [];
  for (const team of progress.teams) {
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

function scoreboard(legs: readonly Leg[], now: number, confirmed: number, progress?: RelayProgress): RelayScoreboard {
  const { teams } = legs[0].progress;
  const duel = teams.length === 2;
  const values = mapTeams(teams, () => 0);
  const recorded = mapTeams(teams, () => false);
  for (let i = 0; i < confirmed; ++i) {
    const result = legs[i].result!;
    for (const team of teams) {
      if (result.status[team] === "accepted") {
        recorded[team] = true;
        values[team] += result.values[team];
      }
    }
  }
  if (!progress) {
    const noRecord = teams.filter(team => !recorded[team]);
    const board: RelayScoreboard = { phase: "final", leg: confirmed, second: 0, values };
    if (noRecord.length) board.noRecord = noRecord;
    if (duel) {
      board.outcome = exchangeOutcome(recorded.blue ? values.blue : undefined, recorded.white ? values.white : undefined);
      if (!noRecord.length) Object.assign(board, compare(values));
    }
    return board;
  }

  // The first unconfirmed leg owns the displayed points, even if later legs
  // have started (or finished). They still process their own progress.
  const { timing, second, excluded } = progress;
  const noRecord = teams.filter(team => excluded[team]);
  const data = { leg: timing.leg, second, values, ...(noRecord.length && { noRecord }) };
  if (now < timing.startsAt && noRecord.length < teams.length) {
    return confirmed ? { phase: "confirmed", leg: confirmed, second: 0, values, ...(duel && compare(values)) }
      : { ...data, phase: "waiting" };
  }
  for (const team of teams) values[team] += progress.values[team];
  if (now >= timing.endsAt) {
    const final = now >= legs[legs.length - 1].progress.timing.endsAt;
    return { ...data, phase: final ? "finalizing" : "collecting" };
  }
  if (noRecord.length === teams.length) return { ...data, phase: "no-record" };
  if (progress.staleSince !== undefined) return { ...data, phase: "stale", staleSince: progress.staleSince };
  return second ? { ...data, phase: "live", ...(duel && compare(values)) } : { ...data, phase: "waiting" };
}

export interface RelayFrame {
  board: RelayScoreboard;
  /** Private. Project just one authorised team's comparisons per spectator. */
  focus?: Partial<Record<ExchangeTeam, RelayFocus>>;
  /** Publish results and individual tables only through this prefix. */
  confirmed: number;
  cues: RelayCue[];
  nextAt: number;
}

function sameBoard(a: RelayScoreboard, b: RelayScoreboard, teams: readonly ExchangeTeam[]) {
  // Ranks and leaders are derived entirely from these fields.
  return a.phase === b.phase && a.leg === b.leg && a.second === b.second && a.leader === b.leader &&
    a.gap === b.gap && a.staleSince === b.staleSince && a.outcome === b.outcome && a.noRecord?.join() === b.noRecord?.join() &&
    teams.every(team => a.values[team] === b.values[team] && a.multi?.seconds[team] === b.multi?.seconds[team] &&
      a.multi?.excluded[team] === b.multi?.excluded[team]);
}

// One short-lived common cue at a time. No names, inputs, or scores for an
// individual. The worker attaches an ID and authorises each actual recipient.
function commentary(board: RelayScoreboard, current: RelayTiming, anchor: boolean,
  confirmed: number, revealedAt: number, now: number, previous?: RelayFrame): RelayCue | undefined {
  const { leg, countdownAt, startsAt, endsAt } = current;
  if (now < countdownAt) return;
  if (board.phase === "final") {
    return { kind: "result", leg, at: revealedAt, expiresAt: revealedAt + 5000,
      ...(board.multi ? { leaders: board.multi.leaders } : { outcome: board.outcome }) };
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
    const leaders = board.multi?.leaders;
    if (lastPhase !== "live" || previous?.board.leader !== leader ||
        previous?.board.multi?.leaders?.join() !== leaders?.join()) {
      return { kind: lastPhase === "stale" ? "resume" : "lead", leg, at: now, second,
        ...(leaders ? { leaders } : { leader, gap }),
        expiresAt: Math.min(endsAt, startsAt + second * 1000 + RELAY_STALE_AFTER) };
    }
    if (old?.leader === leader && old?.gap === gap && old?.leaders?.join() === leaders?.join()) return old;
  }
  if (old?.kind === "confirmed" || (old?.kind === "pause" && board.phase === "stale")) return old;
}

/** Rebuild from the contiguous, published prefix each time. Call at nextAt even
 * if no player sends a packet. Unchanged visible data retain their identity. */
export function relayBoard(legs: readonly Leg[], now: number, previous?: RelayFrame): RelayFrame {
  let confirmed = 0, revealedAt = -Infinity, nextAt = Infinity;
  let current = legs[0].progress.timing;
  function wake(at: number) {
    if (at > now) nextAt = Math.min(nextAt, at);
  }
  const { teams } = legs[0].progress;
  let visible: RelayProgress | undefined;
  for (const { progress: stored, result } of legs) {
    const progress = relayProgress(stored, now);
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
    if (timing.leg === confirmed + 1) visible = progress;
  }
  let board = scoreboard(legs, now, confirmed, visible);
  if (teams.length > 2) board.multi = relayField(teams, board, visible);
  if (previous && sameBoard(board, previous.board, teams)) board = previous.board;
  const focus = board.multi && relayFocus(teams, board, visible, now, previous);
  const cue = commentary(board, current, current.leg === legs.length, confirmed, revealedAt, now, previous);
  const cues: RelayCue[] = [];
  if (cue && cue.expiresAt > now) {
    const old = previous?.cues[0];
    cues.push(old && cue.kind === old.kind && cue.leg === old.leg && cue.at === old.at &&
      cue.leader === old.leader && cue.gap === old.gap && cue.second === old.second &&
      cue.leaders?.join() === old.leaders?.join() ? old : cue);
    wake(cue.expiresAt);
  }
  return { board, ...(focus && { focus }), confirmed, cues, nextAt };
}
