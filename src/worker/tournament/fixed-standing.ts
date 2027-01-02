import { z } from "zod";
import { EXCHANGE_TEAMS, exchangeTeams } from "../../shared/exchange";
import { FIXED_RELAY_HANDOFF, FIXED_RELAY_MAX_CORRECTION, fixedRelayPlan } from "../../shared/fixed-relay";
import { TEMP_PACKS } from "../../shared/room-live";

const team = z.enum(EXCHANGE_TEAMS);
const leg = z.int().min(1).max(10);
const player = {
  team, leg, number: z.int().min(1).max(20),
  name: z.string().min(1).max(80).refine(name => !/\p{Cc}/u.test(name)),
};
const ms = z.int().nonnegative();

// Reconcile the first missing leg, the passage clock and the complete ranking
// before allowing any personal data into the immutable publication.
export const fixedStanding = z.strictObject({
  mode: z.literal("fixed-relay"), outcome: z.enum(["draw", "ranked"]),
  config: z.strictObject({
    teamCount: z.int(), teamSize: z.int(), wordsPerLeg: z.int(), signupMinutes: z.int(),
    packId: z.enum(TEMP_PACKS.map(p => p.id)),
  }),
  revision: z.literal("preset-word-typing-v1"), startsAt: ms, deadline: ms,
  players: z.array(z.discriminatedUnion("status", [
    z.strictObject({ ...player, status: z.literal("accepted"), elapsedMs: ms, cumulativeMs: ms, correctionMs: ms.max(FIXED_RELAY_MAX_CORRECTION) }),
    z.strictObject({ ...player, status: z.enum(["absent", "not-called", "missing", "rejected", "unable", "withdrawn"]) }),
  ])).min(4).max(20),
  standings: z.array(z.discriminatedUnion("status", [
    z.strictObject({ team, status: z.literal("finished"), timeMs: ms, rank: leg }),
    z.strictObject({ team, status: z.literal("dnf"), leg, reason: z.enum(["absent", "timeout", "unable", "withdrawn"]) }),
  ])).min(2).max(10),
  winners: z.array(team).max(10),
}).refine(({ config, startsAt, deadline, players, standings, winners, outcome }) => {
  const plan = fixedRelayPlan(config, 0);
  const { teamSize, teamCount } = config;
  if (!plan || deadline - startsAt !== plan.durationMs || players.length !== teamSize * teamCount ||
    standings.length !== teamCount || new Set(players.map(p => p.number)).size !== players.length ||
    new Set(players.map(p => p.name)).size !== players.length || players.some(p => p.number > players.length)) return false;
  const teams = exchangeTeams(teamCount);
  const first = [];
  for (const [i, row] of standings.entries()) {
    if (row.team !== teams[i]) return false;
    const lineup = players.filter(p => p.team === row.team).sort((a, b) => a.leg - b.leg);
    if (lineup.length !== teamSize || row.status === "dnf" && row.leg > teamSize) return false;
    let cumulative = 0, raw = 0;
    for (const [index, p] of lineup.entries()) {
      if (p.leg !== index + 1) return false;
      if (row.status === "dnf" && p.leg >= row.leg) {
        if (p.leg === row.leg) {
          // Pending attendance may consume extra time, never less than this minimum.
          if (p.status === "not-called" && index === 0) return false;
          if (index && p.status !== "not-called" && cumulative + raw + FIXED_RELAY_HANDOFF >= plan.durationMs) return false;
        }
        if (p.leg > row.leg ? p.status !== "not-called" : row.reason === "timeout" ?
          !["missing", "rejected", "not-called"].includes(p.status) : p.status !== row.reason) return false;
      } else {
        if (p.status !== "accepted") return false;
        cumulative += p.elapsedMs + (index ? FIXED_RELAY_HANDOFF : 0);
        raw += p.correctionMs;
        if (p.cumulativeMs !== cumulative || cumulative + raw >= plan.durationMs) return false;
      }
    }
    if (row.status === "finished") {
      if (row.timeMs !== cumulative ||
        row.rank !== 1 + standings.filter(s => s.status === "finished" && s.timeMs < row.timeMs).length) return false;
      if (row.rank === 1) first.push(row.team);
    }
  }
  if (!first.length) return false;
  if (teamCount === 2 && first.length === 2) return outcome === "draw" && winners.length === 0;
  return outcome === "ranked" && first.length === winners.length && first.every((t, i) => winners[i] === t);
});
