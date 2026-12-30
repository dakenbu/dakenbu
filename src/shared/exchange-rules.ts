import type {
  ExchangeConfig, ExchangeEntry, ExchangeOutcome, ExchangePair, ExchangeRecord, ExchangeRules,
  ExchangeScore, ExchangeStanding, TeamNumbers,
} from "./exchange";
import { EXCHANGE_TEAMS, exchangeTeams, mapTeams } from "./exchange";
import { LIVE_CAPACITY, LIVE_MAX_KEYS } from "./room-live";
import { computeScoreMetrics } from "./scoring";

const MAX_SCORE = computeScoreMetrics(LIVE_MAX_KEYS, 0).score;

function validSize(size: number, count = 2) {
  return Number.isInteger(size) && size >= 2 && Number.isInteger(count) &&
    count >= 2 && count <= EXCHANGE_TEAMS.length && size * count <= LIVE_CAPACITY;
}

// The tournament opening guard still calls validConfig, including on stored settings.
function validConfig(config: ExchangeConfig) {
  return config?.wordsPerLeg === undefined && validTemporaryExchange(config);
}

export function validTemporaryExchange(config: ExchangeConfig) {
  return (config?.mode === "total" || config?.mode === "wins" || config?.mode === "relay" || config?.mode === "series") &&
    (config.mode === "relay" || config.teamCount === undefined || config.teamCount === 2) &&
    (config.wordsPerLeg === undefined || (config.mode === "relay" && Number.isInteger(config.wordsPerLeg) &&
      config.wordsPerLeg >= 1 && config.wordsPerLeg <= 20)) &&
    validSize(config.teamSize, config.teamCount) &&
    Number.isInteger(config.signupMinutes) && config.signupMinutes >= 1 && config.signupMinutes <= 60;
}

function balanced(entries: readonly ExchangeEntry[], size = entries.length / 2, count = 2) {
  if (!validSize(size, count) || entries.length !== size * count) return false;
  const ids = new Set<string>();
  const teams = exchangeTeams(count);
  const counts = mapTeams(teams, () => 0);
  for (const { memberId, team } of entries) {
    if (typeof memberId !== "string" || !memberId || ids.has(memberId)) return false;
    ids.add(memberId);
    if (!teams.includes(team) || ++counts[team] > size) return false;
  }
  return true;
}

function complete(config: ExchangeConfig, entries: readonly ExchangeEntry[]) {
  return validConfig(config) && balanced(entries, config.teamSize, config.teamCount);
}

// Keep the draw attached to people even if their display names or seat order change.
function orderedIds(entries: readonly ExchangeEntry[]) {
  const blue: string[] = [], white: string[] = [];
  for (const { memberId, team } of entries) {
    if (team === "blue") blue.push(memberId);
    else if (team === "white") white.push(memberId);
    else throw new Error("Invalid exchange team");
  }
  return { blue: blue.sort(), white: white.sort() };
}

function draw(entries: readonly ExchangeEntry[], permutation: readonly number[]): ExchangePair[] {
  if (!balanced(entries) || permutation.length !== entries.length / 2 ||
      new Set(permutation).size !== permutation.length) throw new Error("Invalid exchange draw");
  const { blue, white } = orderedIds(entries);
  return blue.map((id, i) => {
    const index = permutation[i];
    if (!Number.isInteger(index) || index < 0 || index >= white.length) throw new Error("Invalid exchange draw");
    return { blue: id, white: white[index] };
  });
}

function displayPairs(entries: readonly ExchangeEntry[], pairs: readonly ExchangePair[]): ExchangePair[] {
  if (!balanced(entries, pairs.length)) throw new Error("Invalid exchange roster");
  const remaining = new Map(entries.map(entry => [entry.memberId, entry]));
  const names: ExchangePair[] = [];
  for (const pair of pairs) {
    const blue = remaining.get(pair.blue), white = remaining.get(pair.white);
    if (blue?.team !== "blue" || white?.team !== "white") throw new Error("Invalid exchange pairing");
    remaining.delete(pair.blue);
    remaining.delete(pair.white);
    names.push({ blue: blue.name, white: white.name });
  }
  return names;
}

// A validated record may round to zero. Keep absence distinct at both levels.
function outcome(blue?: number, white?: number): ExchangeOutcome {
  if (blue === undefined) return white === undefined ? "void" : "white";
  if (white === undefined) return "blue";
  return blue === white ? "draw" : blue > white ? "blue" : "white";
}

export { outcome as exchangeOutcome };

function score(config: ExchangeConfig, entries: readonly ExchangeEntry[],
  records: ReadonlyMap<string, ExchangeRecord>, pairs?: readonly ExchangePair[]): ExchangeScore {
  if (config.mode === "relay") throw new Error("Relay results require confirmed legs");
  if (!complete(config, entries)) throw new Error("Invalid exchange roster");
  const points = new Map<string, number>();
  const totals: Partial<TeamNumbers> = {};
  const players = entries.map(({ memberId, name, team }): ExchangeStanding => {
    const record = records.get(memberId);
    if (!record) return { name, team, status: "missing" };
    if (record.status !== "accepted") {
      if (record.status !== "withdrawn" && record.status !== "empty" && record.status !== "missing") {
        throw new Error("Invalid exchange record");
      }
      return { name, team, status: record.status };
    }
    const { score } = record;
    if (!Number.isInteger(score) || score < 0 || score > MAX_SCORE) throw new Error("Invalid exchange score");
    points.set(memberId, score);
    totals[team] = (totals[team] ?? 0) + score;
    return { name, team, status: "accepted", score };
  });
  if (config.mode === "total" || config.mode === "series") {
    return { players, values: { blue: totals.blue ?? 0, white: totals.white ?? 0 }, outcome: outcome(totals.blue, totals.white) };
  }

  if (!pairs) throw new Error("Missing exchange draw");
  const names = displayPairs(entries, pairs);
  const wins = { blue: 0, white: 0 };
  const matches = pairs.map(({ blue, white }, i) => {
    const winner = outcome(points.get(blue), points.get(white));
    if (winner === "blue" || winner === "white") wins[winner]++;
    return { ...names[i], outcome: winner };
  });
  return { players, pairs: matches, values: wins, outcome: points.size ? outcome(wins.blue, wins.white) : "void" };
}

export const exchangeRules: ExchangeRules = {
  validConfig, complete, rosterKey: entries => JSON.stringify(orderedIds(entries)), draw, displayPairs, score,
};
