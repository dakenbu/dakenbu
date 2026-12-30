import { exchangeTeams, mapTeams, type ExchangeTeam, type TeamMap } from "./exchange";
import { LIVE_LEAD, TEMP_FINISH_WINDOW, TEMP_PACKS, TEMP_START_WINDOW } from "./room-live";
import type { WordItem, WordPlayLog } from "./types";
import { isValidWordKeyCount, wordKeystrokeRanges } from "./word-typing";

export const FIXED_RELAY_HANDOFF = 3_000;
export const FIXED_RELAY_MAX_CORRECTION = 100;
export const FIXED_RELAY_MIN_SAMPLES = 3;
export const FIXED_RELAY_SAMPLE_WINDOW = 5;

export interface FixedRelayConfig {
  teamCount: number;
  teamSize: number;
  wordsPerLeg: number;
  signupMinutes: number;
  packId: typeof TEMP_PACKS[number]["id"];
}

export const FIXED_RELAY_DEFAULTS: Readonly<FixedRelayConfig> = {
  teamCount: 2, teamSize: 3, wordsPerLeg: 10, signupMinutes: 15, packId: "preset-ja-daily",
};

function between(value: number, min: number, max: number) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

export function fixedRelayPlan(config: FixedRelayConfig, openedAt: number) {
  const { teamCount, teamSize, wordsPerLeg, signupMinutes, packId } = config;
  if (!between(teamCount, 2, 10) || !between(teamSize, 2, 10) || teamCount * teamSize > 20 ||
      !between(wordsPerLeg, 1, 20) || !between(signupMinutes, 1, 60) ||
      !TEMP_PACKS.some(pack => pack.id === packId) || !Number.isSafeInteger(openedAt)) return;

  const durationMs = teamSize * Math.max(60_000, 15_000 * wordsPerLeg) + FIXED_RELAY_HANDOFF * (teamSize - 1);
  const lastCueAt = openedAt + TEMP_START_WINDOW - durationMs - LIVE_LEAD;
  return {
    config: { ...config }, openedAt, durationMs, lastCueAt, wordCount: teamSize * wordsPerLeg,
    startBy: Math.min(openedAt + signupMinutes * 60_000, lastCueAt),
  };
}

export type FixedRelayPlan = NonNullable<ReturnType<typeof fixedRelayPlan>>;

function shuffled<T>(items: readonly T[], random: () => number) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Supply the original preset before the room greeting is inserted. Keep one
// snapshot for the entire match, including the pack/input rules revision.
export function drawFixedRelay(plan: FixedRelayPlan, pack: {
  id: string; revision: string; words: readonly WordItem[];
}, random: () => number) {
  if (pack.id !== plan.config.packId) return;
  const pool = [...new Map(pack.words.map(word => [word.id, word])).values()];
  if (pool.length < plan.wordCount) return;
  const { teamSize } = plan.config;
  // Stable sort preserves the random sample order for equal lengths.
  const sample = shuffled(pool, random).slice(0, plan.wordCount)
    .map(word => ({ word: structuredClone(word), length: wordKeystrokeRanges(word)[0].min }))
    .sort((a, b) => b.length - a.length);
  const legs = Array.from({ length: teamSize }, () => ({ total: 0, words: [] as WordItem[] }));
  for (let offset = 0; offset < sample.length; offset += teamSize) {
    const order = shuffled(legs, random).sort((a, b) => a.total - b.total);
    order.forEach((leg, i) => {
      const { word, length } = sample[offset + i];
      leg.words.push(word);
      leg.total += length;
    });
  }
  return { ...plan, revision: pack.revision, legs: legs.map(leg => shuffled(leg.words, random)) };
}

export type FixedRelayDraw = NonNullable<ReturnType<typeof drawFixedRelay>>;
export type FixedAttendance = "present" | "absent" | "pending";
export type FixedCompletion = Pick<WordPlayLog, "wordId" | "completed" | "correctKeys">;

export interface FixedSubmission {
  leg: number; // 1-based, scoped to the team's fixed seat and screen
  id: string;
  arrivedAt: number;
  eligible: boolean;
  logs: readonly FixedCompletion[];
}

export type FixedReceipt = Pick<FixedSubmission, "leg" | "id" | "arrivedAt"> & {
  accepted: boolean;
  correctionMs?: number; // Only on accepted records. Frozen with the first valid arrival.
};
export interface FixedPass {
  leg: number;
  startsAt: number;
  arrivedAt: number;
  confirmedAt: number;
  correctionMs: number;
  elapsedMs: number;
  cumulativeMs: number;
}

export type FixedOutcome =
  | { status: "finished"; timeMs: number }
  | { status: "dnf"; leg: number; reason: "absent" | "timeout" | "withdrawn" | "unable" };

export interface FixedTeamState {
  passes: FixedPass[];
  receipts: FixedReceipt[];
  pending?: FixedReceipt;
  outcome?: FixedOutcome;
}

export interface FixedRelayRace {
  draw: FixedRelayDraw;
  startsAt: number;
  deadline: number;
  closesAt: number;
  teams: TeamMap<FixedTeamState>;
}

type FixedRelayNoStart = { status: "void"; teams: TeamMap<FixedTeamState> };

export type FixedRelayStart =
  | { status: "expired" | "cancelled" | "waiting" }
  | FixedRelayNoStart
  | { status: "started"; race: FixedRelayRace };

// Recheck all first batters together. now is the room clock at the cue,
// acceptedAt the already established start, including any required write.
export function startFixedRelay(draw: FixedRelayDraw, acceptedAt: number, now: number,
  attendance: Partial<Record<ExchangeTeam, FixedAttendance>>): FixedRelayStart {
  if (!between(acceptedAt, draw.openedAt, draw.startBy)) return { status: "expired" };
  if (!between(now, acceptedAt, draw.lastCueAt)) return { status: "cancelled" };
  const field = exchangeTeams(draw.config.teamCount);
  if (field.some(team => attendance[team] !== "present" && attendance[team] !== "absent")) {
    return { status: now === draw.lastCueAt ? "cancelled" : "waiting" };
  }
  const teams = mapTeams<FixedTeamState>(field, team => attendance[team] === "absent"
    ? { passes: [], receipts: [], outcome: { status: "dnf", leg: 1, reason: "absent" } }
    : { passes: [], receipts: [] });
  if (field.every(team => teams[team].outcome)) return { status: "void", teams };
  const startsAt = now + LIVE_LEAD;
  const deadline = startsAt + draw.durationMs;
  return { status: "started", race: {
    draw, startsAt, deadline, teams,
    closesAt: Math.max(draw.openedAt + TEMP_START_WINDOW, deadline + TEMP_FINISH_WINDOW),
  } };
}

function turn(race: FixedRelayRace, state: FixedTeamState) {
  const previous = state.passes.at(-1);
  const cueAt = previous ? previous.confirmedAt : race.startsAt - LIVE_LEAD;
  return { cueAt, startsAt: previous ? cueAt + FIXED_RELAY_HANDOFF : race.startsAt, leg: state.passes.length + 1 };
}

export function fixedRelayTurn(race: FixedRelayRace, team: ExchangeTeam) {
  const state = race.teams[team];
  if (state.outcome) return;
  return { ...turn(race, state), confirming: !!state.pending };
}

function update(race: FixedRelayRace, team: ExchangeTeam, state: FixedTeamState): FixedRelayRace {
  return { ...race, teams: { ...race.teams, [team]: state } };
}

// Process submissions and declarations in receipt order, even within a ms.
// Retain rejected IDs as well. Never replace A while attendance is pending.
export function submitFixedRelay(race: FixedRelayRace, team: ExchangeTeam, input: FixedSubmission,
  timing?: { notifiedAt?: number; limitMs: number }) {
  const state = race.teams[team];
  const { leg, id, arrivedAt, logs } = input;
  const prior = state.receipts.find(r => r.leg === leg && r.id === id);
  if (prior) return { race, receipt: prior };
  const current = turn(race, state);
  const words = race.draw.legs[leg - 1];
  const accepted = !state.outcome && !state.pending && input.eligible === true && leg === current.leg &&
    between(arrivedAt, current.startsAt, race.deadline - 1) &&
    Array.isArray(logs) && logs.length === words.length && words.every((word, i) => {
      const log = logs[i];
      return log?.wordId === word.id && log.completed === true && isValidWordKeyCount(word, log);
    });
  // Both times and the frozen bound come from the room. Never move the
  // actual start, arrival, handoff or cutoff when scoring a split.
  const correctionMs = timing?.notifiedAt !== undefined && between(timing.notifiedAt, current.startsAt, arrivedAt) &&
    between(timing.limitMs, 0, Number.MAX_SAFE_INTEGER)
    ? Math.min(timing.notifiedAt - current.startsAt, timing.limitMs, FIXED_RELAY_MAX_CORRECTION) : 0;
  const receipt: FixedReceipt = { leg, id, arrivedAt, accepted, ...(accepted && { correctionMs }) };
  const next = { ...state, receipts: [...state.receipts, receipt] };
  if (accepted) next.pending = receipt;
  return { race: update(race, team, next), receipt };
}

export function withdrawFixedRelay(race: FixedRelayRace, team: ExchangeTeam, leg: number,
  arrivedAt: number, reason: "withdrawn" | "unable") {
  const state = race.teams[team];
  const current = turn(race, state);
  if (state.outcome || state.pending || leg !== current.leg ||
      !between(arrivedAt, current.cueAt, race.deadline - 1)) return race;
  return update(race, team, { ...state, outcome: { status: "dnf", leg, reason } });
}

// Invoke after validation, on attendance changes and at D-3000. At D or
// later, expire an empty turn only after draining earlier arrivals.
export function confirmFixedRelay(race: FixedRelayRace, team: ExchangeTeam, leg: number,
  now: number, attendance: FixedAttendance = "pending"): FixedRelayRace {
  const state = race.teams[team];
  const current = turn(race, state);
  if (state.outcome || leg !== current.leg || !Number.isSafeInteger(now)) return race;
  if (!state.pending) {
    if (now < race.deadline) return race;
    return update(race, team, { ...state, outcome: { status: "dnf", leg, reason: "timeout" } });
  }

  const { arrivedAt } = state.pending;
  if (now < arrivedAt) return race;
  const correctionMs = state.pending.correctionMs ?? 0;
  const elapsedMs = arrivedAt - current.startsAt - correctionMs;
  const previous = state.passes.at(-1);
  const cumulativeMs = elapsedMs + (previous ? previous.cumulativeMs + FIXED_RELAY_HANDOFF : 0);
  const next: FixedTeamState = {
    receipts: state.receipts,
    passes: [...state.passes, { leg, startsAt: current.startsAt, arrivedAt, confirmedAt: now,
      correctionMs, elapsedMs, cumulativeMs }],
  };
  if (leg === race.draw.config.teamSize) {
    next.outcome = { status: "finished", timeMs: cumulativeMs };
  } else if (now + FIXED_RELAY_HANDOFF >= race.deadline) {
    next.outcome = { status: "dnf", leg: leg + 1, reason: "timeout" };
  } else if (attendance === "absent") {
    next.outcome = { status: "dnf", leg: leg + 1, reason: "absent" };
  } else if (attendance !== "present") {
    return race;
  }
  return update(race, team, next);
}

export function fixedRelayResult(race: FixedRelayRace | FixedRelayNoStart) {
  const field = exchangeTeams("draw" in race ? race.draw.config.teamCount : Object.keys(race.teams).length);
  const outcomes = field.map(team => race.teams[team].outcome);
  if (outcomes.some(outcome => !outcome)) return;
  const times = outcomes.flatMap(outcome => outcome?.status === "finished" ? [outcome.timeMs] : []);
  const standings = field.map(team => {
    const outcome = race.teams[team].outcome!;
    if (outcome.status === "dnf") return { team, ...outcome };
    return { team, ...outcome, rank: 1 + times.filter(time => time < outcome.timeMs).length };
  });
  const winners = standings.flatMap(row => row.status === "finished" && row.rank === 1 ? [row.team] : []);
  const draw = field.length === 2 && winners.length === 2;
  return { status: !times.length ? "void" : draw ? "draw" : "decided", standings, winners: draw ? [] : winners } as const;
}
