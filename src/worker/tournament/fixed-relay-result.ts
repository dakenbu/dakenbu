import { exchangeTeams } from "../../shared/exchange";
import { fixedRelayResult } from "../../shared/fixed-relay";
import type { FixedPersonal, FixedResult } from "../../shared/fixed-relay-live";
import { fixedPersonal } from "../live/fixed-relay-live";
import type { FixedRelayMatch, FixedRunner } from "../live/fixed-relay-match";

export type FixedTournamentRunner = FixedRunner & { number: number };
export type FixedTournamentResult = FixedResult & { players: (FixedPersonal & { number: number })[] };

// Both kinds of row contain only scalar fields. A DNF must have no rank or time.
function sameRow(expected: object, actual: object) {
  return Object.keys(expected).length === Object.keys(actual).length &&
    Object.entries(expected).every(([key, value]) => Object.hasOwn(actual, key) && Reflect.get(actual, key) === value);
}

// Internal candidates only. The server's race and numbered lineup are authoritative.
// "void" confirms consistency, but does not authorize publishing or storing personal rows.
export function checkFixedRelayResult(match: FixedRelayMatch, lineup: readonly FixedTournamentRunner[],
  candidate: FixedTournamentResult): "valid" | "void" | "invalid" {
  const { race } = match;
  const { teamCount, teamSize } = race.draw.config;
  const teams = exchangeTeams(teamCount);
  const { players, standings, winners } = candidate;
  if (lineup.length !== teamCount * teamSize || players.length !== lineup.length ||
      standings.length !== teamCount || Object.keys(race.teams).length !== teamCount ||
      new Set(lineup.map(r => r.number)).size !== lineup.length ||
      new Set(lineup.map(r => r.name)).size !== lineup.length) return "invalid";

  for (const team of teams) {
    const state = race.teams[team];
    const outcome = state?.outcome;
    if (!outcome || state.pending ||
        state.passes.length !== (outcome.status === "finished" ? teamSize : outcome.leg - 1) ||
        (outcome.status === "dnf" && outcome.leg > teamSize)) return "invalid";

    for (let leg = 1; leg <= teamSize; leg++) {
      const runner = lineup.find(r => r?.team === team && r.leg === leg);
      const player = players.find(p => p?.team === team && p.leg === leg);
      if (!runner || !player || !sameRow({ number: runner.number, ...fixedPersonal(match, runner) }, player))
        return "invalid";
    }
  }

  const expected = fixedRelayResult(race);
  if (!expected || candidate.status !== expected.status || winners.length !== expected.winners.length ||
      !expected.winners.every(team => winners.includes(team))) return "invalid";
  for (const row of expected.standings) {
    const actual = standings.find(s => s?.team === row.team);
    if (!actual || !sameRow(row, actual)) return "invalid";
  }
  return expected.status === "void" ? "void" : "valid";
}
