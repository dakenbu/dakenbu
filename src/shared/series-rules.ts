import { exchangeTeams, type ExchangeConfig, type ExchangeEntry, type ExchangeRecord, type ExchangeTeam } from "./exchange";
import { exchangeOutcome, exchangeRules } from "./exchange-rules";
import { LIVE_AFTER_COLLECTION, LIVE_DURATION, LIVE_GRACE, LIVE_LEAD, TEMP_START_WINDOW } from "./room-live";
import { SERIES_GAMES, SERIES_REST, type SeriesAward, type SeriesAwards, type SeriesSummary } from "./series";

// Leave time for the last possible reveal (one second after collection)
// and the entire rest even when a player does not submit.
const interval = LIVE_LEAD + LIVE_DURATION + LIVE_GRACE + LIVE_AFTER_COLLECTION + SERIES_REST;
export function seriesDeadline(createdAt: number, game: number) {
  if (!Number.isInteger(game) || game < 1 || game > SERIES_GAMES) throw new Error("Invalid series game");
  return createdAt + TEMP_START_WINDOW - (SERIES_GAMES - game) * interval;
}

type Games = readonly ReadonlyMap<string, ExchangeRecord>[];

function highest<T>(candidates: T[], value: (candidate: T) => number) {
  const best = Math.max(...candidates.map(value));
  return candidates.filter(candidate => value(candidate) === best);
}

// Called after the team outcome is final. Only these screen-only fields can
// contain individual points. No member IDs or raw records cross this boundary.
function awards(entries: readonly ExchangeEntry[], games: Games, comebackTeam?: ExchangeTeam): SeriesAwards {
  const finishers: SeriesAward[] = [];
  const improved: SeriesAwards["comebacks"] = [];
  for (const { memberId, name, team } of entries) {
    const [a, b, c] = games.map(game => game.get(memberId));
    if (a?.status !== "accepted" || b?.status !== "accepted" || c?.status !== "accepted") continue;
    const player: SeriesAward = {
      name, team, scores: [a.score, b.score, c.score], total: a.score + b.score + c.score,
    };
    finishers.push(player);
    const improvement = c.score - Math.max(a.score, b.score);
    if (team === comebackTeam && improvement > 0) improved.push({ ...player, improvement });
  }
  return { mvps: highest(finishers, p => p.total), comebacks: highest(improved, p => p.improvement) };
}

/** Rebuild the scoreboard from the fixed lineup and revealed games only. */
export function scoreSeries(entries: readonly ExchangeEntry[], records: Games): SeriesSummary {
  const config: ExchangeConfig = { mode: "series", teamSize: entries.length / 2, signupMinutes: 1 };
  if (!exchangeRules.complete(config, entries)) throw new Error("Invalid series roster");
  if (records.length > SERIES_GAMES) throw new Error("Too many series games");

  const teams = exchangeTeams();
  const values = { blue: 0, white: 0 };
  const rounds: SeriesSummary["rounds"] = [];
  let chase: SeriesSummary["chase"];
  for (const game of records) {
    const { players, values: points, outcome } = exchangeRules.score(config, entries, game);
    const noRecord = teams.filter(team => !players.some(p => p.team === team && p.status === "accepted"));
    rounds.push({ values: points, outcome, noRecord });
    values.blue += points.blue;
    values.white += points.white;
    // For the final awards we need the side that trailed after game two.
    if (rounds.length < SERIES_GAMES) {
      const gap = values.blue - values.white;
      chase = gap === 0 ? undefined : { team: gap < 0 ? "blue" : "white", needed: Math.abs(gap) + 1 };
    }
  }
  const noRecord = teams.filter(team => rounds.every(r => r.noRecord.includes(team)));
  const summary = { rounds, values, noRecord };
  if (rounds.length < SERIES_GAMES) return chase ? { ...summary, chase } : summary;
  const outcome = exchangeOutcome(noRecord.includes("blue") ? undefined : values.blue,
    noRecord.includes("white") ? undefined : values.white);
  const comeback = chase?.team === outcome ? chase.team : undefined;
  return { ...summary, outcome, awards: awards(entries, records, comeback) };
}
