import {
  exchangeTeamNames, exchangeTeams, mapTeams,
  type ExchangeConfig, type ExchangeEntry, type ExchangePair, type ExchangeRecord, type ExchangeResult, type ExchangeTeam,
} from "../../shared/exchange";
import { exchangeRules } from "../../shared/exchange-rules";
import { relayOrder } from "../../shared/relay-rules";
import type { LiveGame, LiveLobby } from "../../shared/room-live";
import type { FinishedRound, Game, RoomState, Viewer } from "./round";

type Lobby = Extract<RoomState["round"], { kind: "lobby" }>;
const changed = "名簿が変わりました。もう一度確認してください。";

export function permutation(size: number) {
  const order = Array.from({ length: size }, (_, i) => i);
  const sample = new Uint32Array(1);
  for (let i = size - 1; i > 0; --i) {
    const limit = Math.floor(2 ** 32 / (i + 1)) * (i + 1);
    do { crypto.getRandomValues(sample); } while (sample[0] >= limit);
    const j = sample[0] % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

// Kept only for the lifetime of this invitation. The existing round remains
// authoritative for seats, typing pages, clocks, submissions and visibility.
export class ExchangeMatch {
  private teams = new Map<string, ExchangeTeam>();
  private legs = new Map<string, number>();
  private confirmations = new Set<string>();
  private hostConfirmed = false;
  private draws = new Map<string, ExchangePair[]>();
  private results = new Map<string, { result: ExchangeResult; unranked: Map<string, string> }>();
  private draw?: ExchangePair[];
  revision = 1;
  result?: ExchangeResult;

  readonly sides: readonly ExchangeTeam[];
  constructor(readonly config: ExchangeConfig) {
    this.sides = exchangeTeams(config.teamCount);
  }

  get filled() { return this.teams.size === this.config.teamSize * this.sides.length; }

  private counts() {
    const counts = mapTeams(this.sides, () => 0);
    for (const team of this.teams.values()) counts[team]++;
    return counts;
  }

  checkJoin(id: string, team?: ExchangeTeam, leg?: number) {
    if (!team || !this.sides.includes(team)) {
      return { message: this.sides.length === 2 ? "青か白を選んでください。" : "出場するチームを選んでください。" };
    }
    if (this.config.mode === "relay") {
      if (!leg || !Number.isInteger(leg) || leg < 1 || leg > this.config.teamSize) return { message: "打順を選んでください。" };
    } else if (leg !== undefined) return { message: "この交流戦には打順がありません。" };
    const current = this.teams.get(id);
    if (current) return current === team && this.legs.get(id) === leg ? undefined :
      { message: this.config.mode === "relay" ? "所属や打順を変えるには、いったん参加を取り消してください。" :
        "所属を変えるには、いったん参加を取り消してください。" };
    if (this.counts()[team] >= this.config.teamSize) {
      return { full: true, message: exchangeTeamNames[team] + "は満員です。" };
    }
    if (leg !== undefined) {
      for (const [other, position] of this.legs) {
        if (this.teams.get(other) === team && position === leg) {
          return { message: "その打順にはすでに選手がいます。別の打順を選んでください。" };
        }
      }
    }
  }

  // A tab transfer or temporary disconnect does not change the roster.
  setTeam(id: string, team?: ExchangeTeam, leg?: number) {
    if (this.teams.get(id) === team && this.legs.get(id) === leg) return;
    if (team) this.teams.set(id, team);
    else this.teams.delete(id);
    if (leg !== undefined) this.legs.set(id, leg);
    else this.legs.delete(id);
    this.revision++;
    this.confirmations.clear();
    this.hostConfirmed = false;
    this.draw = undefined;
  }

  entries(seats: { memberId: string; name: string }[]) {
    return seats.map(({ memberId, name }) => ({
      memberId, name, team: this.teams.get(memberId)!, ...(this.config.mode === "relay" && { leg: this.legs.get(memberId) }),
    }));
  }

  relayLineup(players: Game["players"]) {
    return relayOrder(this.entries(players), this.config.teamSize, this.sides.length);
  }

  private complete(entries: ExchangeEntry[]) {
    return this.config.mode === "relay" ? !!relayOrder(entries, this.config.teamSize, this.sides.length)
      : exchangeRules.complete(this.config, entries);
  }

  private get confirmed() {
    return this.filled && this.hostConfirmed && this.confirmations.size === this.teams.size;
  }

  confirm(lobby: Lobby, viewer: Viewer, revision: number): string | true | undefined {
    const me = viewer.member?.id;
    if (revision !== this.revision || !this.filled) return changed;
    const seat = lobby.seats.find(s => s.memberId === me);
    if (!me || (!viewer.owner && !seat) || (seat && seat.tab !== viewer.tab)) return "参加したタブで名簿を確認してください。";
    // A retried HTTP confirmation needs its snapshot, not another broadcast.
    if ((!seat || this.confirmations.has(me)) && (!viewer.owner || this.hostConfirmed)) return;
    const entries = this.entries(lobby.seats);
    if (!this.complete(entries)) return changed;
    if (seat) this.confirmations.add(me);
    if (viewer.owner) this.hostConfirmed = true;
    if (this.config.mode === "wins" && this.confirmed && !this.draw) {
      // Key by identity and affiliation, never by visible name, tab or join
      // order. Revisiting an earlier roster must not buy a fresh draw.
      const key = exchangeRules.rosterKey(entries);
      this.draw = this.draws.get(key);
      if (!this.draw) {
        this.draw = exchangeRules.draw(entries, permutation(this.config.teamSize));
        this.draws.set(key, this.draw);
      }
    }
    return true;
  }

  startError(lobby: Lobby, revision?: number) {
    if (revision !== this.revision) return changed;
    if (!this.confirmed || (this.config.mode === "wins" && !this.draw)) return "全員の名簿確認を待ってください。";
    if (this.config.mode === "series" && lobby.seats.length !== this.teams.size) return "初戦の選手全員の参加を待ってください。";
    if (!this.complete(this.entries(lobby.seats))) return changed;
    if (lobby.seats.some(s => s.unreadySince !== null)) return "全員の準備が整うまでお待ちください。";
  }

  lobbyView(lobby: Lobby, view: LiveLobby) {
    const { roster } = view;
    view.canStart &&= !this.startError(lobby, this.revision);
    view.exchange = {
      ...this.config, counts: this.counts(), revision: this.revision, hostConfirmed: !!roster && this.hostConfirmed,
    };
    if (this.config.mode === "relay") {
      const occupied = mapTeams<number[]>(this.sides, () => []);
      for (const [id, leg] of this.legs) occupied[this.teams.get(id)!].push(leg);
      for (const legs of Object.values(occupied)) legs.sort((a, b) => a - b);
      view.exchange.occupied = occupied;
    }
    if (!roster) return;
    const entries = this.entries(lobby.seats);
    for (const [i, row] of roster.entries()) {
      const entry = entries[i];
      entry.name = row.name; // Use the round's disambiguated labels in all outbound data.
      row.team = entry.team;
      if (entry.leg) row.leg = entry.leg;
      row.confirmed = this.confirmations.has(entry.memberId);
    }
    if (this.draw) view.exchange.pairs = exchangeRules.displayPairs(entries, this.draw);
  }

  gameView(game: Game, view: LiveGame, viewer: Viewer) {
    delete view.total;
    delete view.received;
    view.exchange = { ...this.config };
    if (!viewer.owner && !view.participant) return;
    if (game.collecting) view.exchange.collecting = true;
    else if (this.config.mode !== "relay") {
      view.exchange.notice = {
        id: game.id + ".start", kind: "start", at: game.startsAt, expiresAt: game.endsAt, output: "screen",
      };
    }
    if (viewer.member && view.participant) view.exchange.team = this.teams.get(viewer.member.id);
  }

  reveal(round: FinishedRound, closesAt: number) {
    const records = new Map<string, ExchangeRecord>();
    const unranked = new Map<string, string>();
    for (const { memberId, score, receipt, name } of round.players) {
      if (score) records.set(memberId, { status: "accepted", score: score.score });
      else {
        unranked.set(memberId, name);
        records.set(memberId, { status: receipt === "withdrawn" || receipt === "empty" ? receipt : "missing" });
      }
    }
    this.result = {
      ...this.config, ...exchangeRules.score(this.config, this.entries(round.players), records, this.draw),
      notice: { id: round.id + ".result", kind: "result", at: round.revealedAt, expiresAt: closesAt, output: "screen" },
    };
    this.results.set(round.id, { result: this.result, unranked });
    this.draws.clear();
    return records;
  }

  // Only called after the round's standings have authorized this viewer.
  // Never mutate the shared result or identify a player by a raw nickname.
  resultFor(viewer: Viewer, id: string) {
    const round = this.results.get(id);
    if (!round) return;
    const unrankedName = viewer.member && round.unranked.get(viewer.member.id);
    return unrankedName ? { ...round.result, unrankedName } : round.result;
  }
}
