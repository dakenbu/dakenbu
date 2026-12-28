import { mapTeams, type ExchangeTeam, type TeamNumbers } from "./exchange";
import type { RelayField, RelayFocus, RelayRanking, RelayScoreboard } from "./relay";
import type { RelayProgress } from "./relay-progress";
import type { RelayFrame } from "./relay-rules";

/** Rankings travel with the public rows. A team without a valid leg only
 * drops out of contention at the final announcement. */
export function relayField(teams: readonly ExchangeTeam[], board: RelayScoreboard, progress?: RelayProgress): RelayField {
  const { phase, values } = board;
  const showing = phase === "confirmed" ? undefined : progress;
  const field: RelayField = {
    seconds: showing?.seconds ?? mapTeams(teams, () => 0), excluded: showing?.excluded ?? {},
  };
  if (phase !== "live" && phase !== "confirmed" && phase !== "final") return field;
  const eligible = phase === "final" ? teams.filter(team => !board.noRecord?.includes(team)) : teams;
  const first = Math.max(...eligible.map(team => values[team]));
  field.leaders = eligible.filter(team => values[team] === first);
  field.ranks = {};
  for (const team of eligible) {
    const rank = 1 + eligible.filter(other => values[other] > values[team]).length;
    field.ranks[team] = { rank, gap: first - values[team] };
  }
  return field;
}

function target(teams: readonly ExchangeTeam[], values: TeamNumbers,
  ranks: Partial<Record<ExchangeTeam, RelayRanking>>, team: ExchangeTeam): RelayFocus["target"] {
  const others = teams.filter(other => other !== team);
  const points = values[team];
  const higher = others.filter(other => values[other] > points);
  const goal = higher.length ? Math.min(...higher.map(other => values[other])) : Math.max(...others.map(other => values[other]));
  const tied = teams.filter(other => values[other] === goal);
  return {
    kind: higher.length ? "catch" : goal === points ? "tied" : "ahead",
    rank: ranks[tied[0]]!.rank, teams: tied, gap: Math.abs(points - goal),
  };
}

/** No names, raw samples or unseen future rows enter these projections.
 * Each projection is private to the spectators following that team. */
export function relayFocus(teams: readonly ExchangeTeam[], board: RelayScoreboard, progress: RelayProgress | undefined,
  now: number, previous?: RelayFrame) {
  if (board === previous?.board && board.phase !== "stale") return previous.focus;
  const focus = mapTeams<RelayFocus>(teams, team => ({ team, output: "screen", pairs: [] }));
  function compare(a: ExchangeTeam, b: ExchangeTeam, second: number, left: number, right: number) {
    const leader = left === right ? "draw" : left > right ? a : b;
    const gap = Math.abs(left - right);
    focus[a].pairs.push({ opponent: b, second, base: left, other: right, gap, leader });
    focus[b].pairs.push({ opponent: a, second, base: right, other: left, gap, leader });
  }

  const { phase, values } = board;
  const { ranks, excluded } = board.multi!;
  if (ranks) {
    for (const team of teams) {
      if (phase !== "final") focus[team].target = target(teams, values, ranks, team);
    }
    for (let i = 0; i < teams.length; i++) for (let j = i + 1; j < teams.length; j++) {
      const a = teams[i], b = teams[j];
      if (ranks[a] && ranks[b]) {
        compare(a, b, excluded[a] && excluded[b] ? 0 : board.second, values[a], values[b]);
      }
    }
  } else if (phase === "stale" && progress) {
    // Each row can be ahead of its comparison. Subtract that row's own
    // provisional addend before applying its sample at the matched time.
    const at = (team: ExchangeTeam, second: number) => values[team] - progress.values[team] +
      (excluded[team] ? 0 : progress.samples[team][second]!.score);
    for (const { a, b, second, limit } of progress.pairs) {
      if (now < limit) compare(a, b, second, at(a, second), at(b, second));
    }
  }

  // A late sample filling a hole can change a private comparison alone,
  // as can its timeout. Never use just the public rows to suppress a push.
  if (previous?.focus && teams.every(team => {
    const before = previous.focus![team]!, after = focus[team];
    return before.pairs.length === after.pairs.length &&
      after.pairs.every(({ opponent, second, base, other }, index) => {
        const prior = before.pairs[index];
        return prior.opponent === opponent && prior.second === second && prior.base === base && prior.other === other;
      }) && JSON.stringify(before.target) === JSON.stringify(after.target);
  })) return previous.focus;
  return focus;
}
