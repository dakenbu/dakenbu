import { exchangeTeams, mapTeams, type ExchangeTeam, type TeamMap, type TeamNumbers } from "./exchange";
import { RELAY_RESUME_BELOW, RELAY_STALE_AFTER, relayStaleSince, type RelayExclusion, type RelayTiming } from "./relay";
import { LIVE_MAX_KEYS } from "./room-live";
import { computeScoreMetrics } from "./scoring";

type Sample = { second: number; correctKeys: number; missKeys: number };
type Update = { team: ExchangeTeam } & (Sample | { status: RelayExclusion });
type Samples = TeamMap<readonly (Sample & { score: number } | undefined)[]>;
type PairClock = { a: ExchangeTeam; b: ExchangeTeam; second: number; limit: number };

/** Private inputs of a single leg. Only the derived scoreboard goes on the wire. */
export interface RelayProgress {
  timing: RelayTiming;
  teams: readonly ExchangeTeam[];
  samples: Samples;
  excluded: Partial<Record<ExchangeTeam, RelayExclusion>>;
  /** Latest common second, and the individual rows actually shown. */
  second: number;
  seconds: TeamNumbers;
  values: TeamNumbers;
  staleSince?: number;
  /** During recovery accept newer packets, but stop advancing rows here. */
  hold?: number;
  pairs: PairClock[];
  nextAt: number;
}

export function newRelayProgress(timing: RelayTiming, teamCount = 2): RelayProgress {
  const teams = exchangeTeams(teamCount);
  return {
    timing, teams, samples: mapTeams(teams, () => []), excluded: {}, second: 0,
    seconds: mapTeams(teams, () => 0), values: mapTeams(teams, () => 0), pairs: [],
    nextAt: timing.startsAt + RELAY_STALE_AFTER,
  };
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
  next[second] = { second, correctKeys, missKeys, score: computeScoreMetrics(correctKeys, missKeys).score };
  return { ...samples, [team]: next };
}

// A gap in one stream must not make a later, unmatched second comparable.
function common(samples: Samples, teams: readonly ExchangeTeam[], cap = Infinity) {
  let second = Math.min(cap, ...teams.map(team => samples[team].length - 1));
  while (second > 0 && !teams.every(team => samples[team][second])) --second;
  return Math.max(0, second);
}

function step(state: RelayProgress, now: number, event?: Update): RelayProgress {
  const { timing, teams } = state;
  const { startsAt } = timing;
  let { samples, excluded } = state;
  if (event && teams.includes(event.team) && !excluded[event.team]) {
    if ("status" in event) {
      if (event.status !== "absent" || now === timing.countdownAt) excluded = { ...excluded, [event.team]: event.status };
    } else samples = insert(samples, event.team, event, now - startsAt);
  }
  if (samples === state.samples && excluded === state.excluded && now < state.nextAt) return state;

  const active = teams.filter(team => !excluded[team]);
  if (!active.length) return {
    timing, teams, samples, excluded, second: 0, pairs: [], nextAt: Infinity,
    seconds: mapTeams(teams, () => 0), values: mapTeams(teams, () => 0),
  };

  const second = common(samples, active);
  const priorLimit = state.staleSince ?? startsAt + state.second * 1000 + RELAY_STALE_AFTER;
  let staleSince = relayStaleSince(now, startsAt + second * 1000, priorLimit);
  let nextAt = staleSince === undefined ? startsAt + second * 1000 + RELAY_STALE_AFTER : Infinity;
  let hold: number | undefined;
  let cap = second;
  // Duels always keep both rows on the common second. In a larger field
  // unfreeze individual rows on timeout, then test recovery BEFORE moving
  // them again, so one consistently slower team can actually catch up.
  if (teams.length > 2 && (state.staleSince !== undefined || staleSince !== undefined)) {
    const ahead = Math.max(...active.map(team => state.seconds[team]));
    if (staleSince === undefined && ahead > second) {
      staleSince = state.staleSince;
      hold = ahead;
    } else if (staleSince !== undefined && state.hold === ahead &&
        now < startsAt + state.hold * 1000 + RELAY_RESUME_BELOW) {
      // A withdrawal only cancels this wait if no remaining row needs it.
      hold = state.hold;
    }
    if (hold !== undefined) {
      cap = hold;
      nextAt = startsAt + hold * 1000 + RELAY_RESUME_BELOW;
    } else if (staleSince === now) {
      // At 33.000 s an arriving 31st sample can still continue a 30 s
      // board. Do not expose 32 s and then jump back to 31 in that tick.
      cap = second + 1;
      nextAt = now + 1;
    } else if (staleSince !== undefined) cap = Infinity;
  }
  const seconds = mapTeams(teams, team => excluded[team] ? 0 : common(samples, [team], cap));
  const values = mapTeams(teams, team => samples[team][seconds[team]]?.score ?? 0);

  // While the whole field is comparable, every pair has the same clock.
  // Only a split field needs independent clocks (at most 45). A pair's
  // limit records either its next timeout, or its first missed timeout.
  const pairs: PairClock[] = [];
  if (teams.length > 2 && staleSince !== undefined) {
    for (let i = 0; i < teams.length; i++) for (let j = i + 1; j < teams.length; j++) {
      const a = teams[i], b = teams[j];
      const playing = [a, b].filter(team => !excluded[team]);
      if (!playing.length) {
        pairs.push({ a, b, second: 0, limit: Infinity });
        continue;
      }
      const at = common(samples, playing, Math.min(...playing.map(team => seconds[team])));
      const sampledAt = startsAt + at * 1000;
      const prior = state.pairs[pairs.length]?.limit ?? priorLimit;
      const limit = relayStaleSince(now, sampledAt, prior) ?? sampledAt + RELAY_STALE_AFTER;
      if (limit > now) nextAt = Math.min(nextAt, limit);
      pairs.push({ a, b, second: at, limit });
    }
  }
  return { timing, teams, samples, excluded, second, seconds, values, staleSince, hold, pairs, nextAt };
}

/** Run on a packet, a confirmed exclusion or a timer. Disconnects are not
 * exclusions. A delayed callback must still cross earlier timer boundaries
 * in order, leaving an exact tie for the sample in this same millisecond. */
export function relayProgress(state: RelayProgress, now: number, event?: Update): RelayProgress {
  const { countdownAt, endsAt } = state.timing;
  if (now < countdownAt) return state;
  while (state.nextAt < Math.min(now, endsAt)) state = step(state, state.nextAt);
  return now < endsAt ? step(state, now, event) : state;
}
