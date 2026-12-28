import type { ExchangeEntry, ExchangeRecord } from "../../shared/exchange";
import { LIVE_HEARTBEAT, type LiveReceipt, type LiveView } from "../../shared/room-live";
import { SERIES_GAMES, SERIES_REST, type SeriesSummary } from "../../shared/series";
import { scoreSeries } from "../../shared/series-rules";
import type { RelayConnected } from "./relay-match";
import type { Game, RoomState, Viewer } from "./round";

// The first game's roster stays fixed, including the disambiguated names.
// Seats, however, express the decision to play a particular game. Every
// break begins with an empty lobby and a new round ID.
export class SeriesMatch {
  private records: ReadonlyMap<string, ExchangeRecord>[] = [];
  private receipts = new Map<string, { memberId: string; tab: string; receipt: LiveReceipt }[]>();
  private summary: SeriesSummary;
  private waiting?: { resumeAt: number; elapsed: boolean };
  private cancelled?: true;
  revealedAt?: number;

  constructor(private roster: ExchangeEntry[], private state: RoomState) {
    this.summary = scoreSeries(roster, []);
  }

  get game() { return Math.min(this.records.length + 1, SERIES_GAMES); }
  get pending() { return !!this.waiting; }
  get ended() { return this.records.length === SERIES_GAMES || !!this.cancelled; }

  entry(id: string) { return this.roster.find(player => player.memberId === id); }

  receipt(viewer: Viewer, id: string) {
    const row = this.receipts.get(id)?.find(r => r.memberId === viewer.member?.id && r.tab === viewer.tab);
    return row && { receipt: row.receipt };
  }

  reveal(game: Game, records: ReadonlyMap<string, ExchangeRecord>, now: number) {
    this.receipts.set(game.id, game.players.flatMap(({ memberId, tab, receipt }) => receipt ? [{ memberId, tab, receipt }] : []));
    this.records.push(records);
    this.summary = scoreSeries(this.roster, this.records);
    this.revealedAt = now;
    if (!this.ended) this.waiting = { resumeAt: now + SERIES_REST, elapsed: false };
  }

  get deadline() {
    const lobby = this.state.round;
    if (!this.waiting || lobby?.kind !== "lobby") return Infinity;
    return Math.min(this.waiting.elapsed ? Infinity : this.waiting.resumeAt,
      ...lobby.seats.map(s => s.unreadySince === null ? s.lastSeen + 2 * LIVE_HEARTBEAT : Infinity));
  }

  // The break is a minimum, not a signal to start automatically. Keep a
  // returning player's reservation even if they have to prepare again.
  advance(now: number, lastStart: number, connected?: RelayConnected) {
    const wait = this.waiting;
    if (!wait) return;
    if (now > lastStart || wait.resumeAt > lastStart) {
      this.cancelled = true;
      this.waiting = undefined;
      delete this.summary.chase;
      delete this.state.round;
      this.state.version++;
      return;
    }
    if (!wait.elapsed && now >= wait.resumeAt) {
      wait.elapsed = true;
      this.state.version++;
    }
    const lobby = this.state.round;
    if (lobby?.kind !== "lobby") return;
    for (const seat of lobby.seats) {
      if (seat.unreadySince === null && (seat.lastSeen + 2 * LIVE_HEARTBEAT <= now ||
          (connected && !connected(seat.memberId, seat.tab, now)))) {
        seat.unreadySince = now;
        this.state.version++;
      }
    }
  }

  canResume(now: number) { return !!this.waiting && now >= this.waiting.resumeAt; }

  resume() { this.waiting = undefined; }

  project(viewer: Viewer, view: LiveView) {
    const id = viewer.member?.id;
    const me = id && this.entry(id)?.name;
    if (!me && !viewer.owner) {
      view.round = null;
      delete view.result;
      return;
    }
    const lobby = this.state.round;
    if (view.round?.kind === "lobby") view.round.canStart &&= !!this.waiting?.elapsed;
    const { awards, ...scores } = this.summary;
    // As for standings(), having played grants access even without a score.
    // Check all three games before exposing names and individual records.
    const allGames = this.records.length === SERIES_GAMES &&
      (viewer.owner || (id && this.records.every(records => records.has(id))));
    view.series = {
      ...scores, me, resumeAt: this.waiting?.resumeAt, cancelled: this.cancelled,
      ...(allGames && awards && { awards }),
      roster: this.roster.map(({ memberId, name, team }) => {
        const seat = lobby?.kind === "lobby" && lobby.seats.find(s => s.memberId === memberId);
        return { name, team, state: !this.waiting ? "ready" : !seat ? "pending" : seat.unreadySince === null ? "ready" : "preparing" };
      }),
    };
  }
}
