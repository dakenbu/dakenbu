import type {
  ExchangeConfig, ExchangePair, ExchangeRecord, ExchangeResult, ExchangeTeam, TeamNumbers,
} from "../../shared/exchange";
import { exchangeRules } from "../../shared/exchange-rules";
import type { LiveGame, LiveLobby } from "../../shared/room-live";
import type { FinishedRound, Game, RoomState, Viewer } from "./round";

type Lobby = Extract<RoomState["round"], { kind: "lobby" }>;
const changed = "名簿が変わりました。もう一度確認してください。";

function permutation(size: number) {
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
  private confirmations = new Set<string>();
  private hostConfirmed = false;
  private draws = new Map<string, ExchangePair[]>();
  private unranked = new Map<string, string>();
  private draw?: ExchangePair[];
  revision = 1;
  result?: ExchangeResult;

  constructor(readonly config: ExchangeConfig) {}

  get filled() { return this.teams.size === this.config.teamSize * 2; }

  private counts() {
    const counts: TeamNumbers = { blue: 0, white: 0 };
    for (const team of this.teams.values()) counts[team]++;
    return counts;
  }

  checkJoin(id: string, team?: ExchangeTeam) {
    if (!team) return { message: "青か白を選んでください。" };
    const current = this.teams.get(id);
    if (current) return current === team ? undefined : { message: "所属を変えるには、いったん参加を取り消してください。" };
    if (this.counts()[team] >= this.config.teamSize) {
      return { full: true, message: team === "blue" ? "青は満員です。" : "白は満員です。" };
    }
  }

  // A tab transfer or temporary disconnect does not change the roster.
  setTeam(id: string, team?: ExchangeTeam) {
    if (this.teams.get(id) === team) return;
    if (team) this.teams.set(id, team);
    else this.teams.delete(id);
    this.revision++;
    this.confirmations.clear();
    this.hostConfirmed = false;
    this.draw = undefined;
  }

  private entries(seats: { memberId: string; name: string }[]) {
    return seats.map(({ memberId, name }) => ({ memberId, name, team: this.teams.get(memberId)! }));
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
    if (!exchangeRules.complete(this.config, entries)) return changed;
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
    if (!exchangeRules.complete(this.config, this.entries(lobby.seats))) return changed;
    if (lobby.seats.some(s => s.unreadySince !== null)) return "全員の準備が整うまでお待ちください。";
  }

  lobbyView(lobby: Lobby, view: LiveLobby) {
    const { roster } = view;
    view.canStart &&= !this.startError(lobby, this.revision);
    view.exchange = {
      ...this.config, counts: this.counts(), revision: this.revision, hostConfirmed: !!roster && this.hostConfirmed,
    };
    if (!roster) return;
    const entries = this.entries(lobby.seats);
    for (const [i, row] of roster.entries()) {
      const entry = entries[i];
      entry.name = row.name; // Use the round's disambiguated labels in all outbound data.
      row.team = entry.team;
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
    else {
      view.exchange.notice = {
        id: game.id + ".start", kind: "start", at: game.startsAt, expiresAt: game.endsAt, output: "screen",
      };
    }
    if (viewer.member && view.participant) view.exchange.team = this.teams.get(viewer.member.id);
  }

  reveal(round: FinishedRound, closesAt: number) {
    const records = new Map<string, ExchangeRecord>();
    for (const { memberId, score, receipt, name } of round.players) {
      if (score) records.set(memberId, { status: "accepted", score: score.score });
      else {
        this.unranked.set(memberId, name);
        if (receipt === "withdrawn" || receipt === "empty") records.set(memberId, { status: receipt });
      }
    }
    this.result = {
      ...this.config, ...exchangeRules.score(this.config, this.entries(round.players), records, this.draw),
      notice: { id: round.id + ".result", kind: "result", at: round.revealedAt, expiresAt: closesAt, output: "screen" },
    };
    this.draws.clear();
  }

  // Only called after the round's standings have authorized this viewer.
  // Never mutate the shared result or identify a player by a raw nickname.
  resultFor(viewer: Viewer) {
    const unrankedName = viewer.member && this.unranked.get(viewer.member.id);
    return this.result && unrankedName ? { ...this.result, unrankedName } : this.result;
  }
}
