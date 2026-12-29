import type { ExchangeEntry, ExchangeRecord } from "../../../shared/exchange";
import { SERIES_GAMES, SERIES_REST, type SeriesSummary } from "../../../shared/series";
import { LIVE_DURATION, LIVE_GRACE, LIVE_LEAD } from "../../../shared/room-live";
import { scoreSeries, seriesDeadline } from "../../../shared/series-rules";
import type { TournamentView } from "../../../shared/tournament/live";
import type { SeriesRow, SeriesStanding } from "../../../shared/tournament/series";
import { labels, roundRevealAt } from "../round";
import { connected, type Actor, type Player } from "./lobby";
import { deny, type Command } from "./protocol";
import type { Room } from "./room";
import type { TotalRound } from "./total";

type Game = { records: Map<string, ExchangeRecord>; rows: SeriesRow[] };

export function canSignalSeries(room: Room, number: number, signal: number) {
  if (number === SERIES_GAMES) return true;
  const endsAt = signal + LIVE_LEAD + LIVE_DURATION;
  // A missing input proof rules out both submission and withdrawal, even after reconnecting.
  const earliest = room.lobby.players.some(player => !player.inputProof)
    ? roundRevealAt(endsAt, [undefined], endsAt + LIVE_GRACE)
    : roundRevealAt(endsAt, [], endsAt);
  return earliest !== undefined &&
    room.d1UpperBound(earliest + SERIES_REST) <= seriesDeadline(room.snapshot.openedAt!, number + 1);
}

// Fixed first-game names and teams. A withdrawal affects one game only.
// Only announced games enter the running totals; the third game is held
// back with its awards until the publication transaction has succeeded.
export class Series {
  private roster: Player[];
  private entries: ExchangeEntry[];
  private games: Game[] = [];
  private staged?: Game;
  private summary: SeriesSummary;
  private waiting?: { resumeAt: number; elapsed: boolean };

  constructor(private room: Room) {
    this.roster = room.lobby.players;
    const names = labels(this.roster);
    this.entries = this.roster.map((p, i) => ({ name: names[i], memberId: names[i], team: p.team }));
    this.summary = scoreSeries(this.entries, []);
  }

  get number() {
    return this.games.length + 1;
  }
  get final() {
    return this.number === SERIES_GAMES;
  }

  tick(now: number) {
    const wait = this.waiting;
    if (!wait || wait.elapsed) return Infinity;
    const resume = this.room.localDeadline(wait.resumeAt);
    if (now < resume) return resume;
    wait.elapsed = true;
    this.room.changed();
    return Infinity;
  }

  answer(player: Player, cmd: Extract<Command, { action: "confirm" | "decline" }>) {
    if (!this.waiting || cmd.action !== "confirm") return deny("expired");
    return this.room.lobby.confirm(player, cmd);
  }

  selection() {
    this.tick(Date.now());
    if (!this.waiting?.elapsed || !this.roster.every((p) => connected(p) && p.confirmed && p.inputProof)) return;
    return [...this.roster];
  }

  begin(ready: Player[]) {
    this.waiting = undefined;
    return ready;
  }

  score(game: TotalRound): SeriesStanding | null | undefined {
    if (!this.staged) {
      const records = new Map<string, ExchangeRecord>();
      const rows = this.roster.map((player, i): SeriesRow => {
        const { team, name, memberId } = this.entries[i];
        if (!game.has(player) || (team !== "blue" && team !== "white")) throw new Error("Incomplete series roster");
        const record = game.record(player);
        records.set(memberId, record);
        return { name, team, round: this.number, number: i + 1, ...record };
      });
      this.staged = { records, rows };
    }
    if (this.number < SERIES_GAMES) return;
    const all = [...this.games, this.staged];
    const { outcome, rounds, values, noRecord, awards } = scoreSeries(
      this.entries,
      all.map((g) => g.records),
    );
    if (!outcome || outcome === "void") return null;
    return { mode: "series", outcome, rounds, values, noRecord, awards, players: all.flatMap((g) => g.rows) };
  }

  pause(at: number) {
    this.games.push(this.staged!);
    this.staged = undefined;
    this.summary = scoreSeries(
      this.entries,
      this.games.map((g) => g.records),
    );
    this.waiting = { resumeAt: at + SERIES_REST, elapsed: false };
  }

  private index(actor: Actor) {
    return this.roster.findIndex((p) => (actor.kind === "director" ? p.login?.userId === actor.userId : p === actor));
  }

  private allGames(index: number) {
    const entry = this.entries[index];
    return (
      !!entry &&
      this.number === SERIES_GAMES &&
      !!this.staged?.records.has(entry.memberId) &&
      this.games.every((g) => g.records.has(entry.memberId))
    );
  }

  get ownerAwards() {
    return this.allGames(this.index(this.room.lobby.holder));
  }

  project(actor: Actor, view: TournamentView) {
    const index = this.index(actor);
    const director = actor.kind === "director";
    const me = this.entries[index]?.name;
    const visible = this.games.filter((g) => (director ? !me : !!me && g.records.has(me)));
    view.series = {
      ...this.summary,
      me,
      ...(this.waiting && { resumeAt: this.waiting.resumeAt }),
      ...(this.waiting?.elapsed && { restElapsed: true }),
      players: visible.flatMap((g) => g.rows),
      roster: this.roster.map((p, i) => ({
        name: this.entries[i].name,
        team: this.entries[i].team,
        state: !p.confirmed ? "pending" : connected(p) && p.inputProof ? "ready" : "preparing",
      })),
    };
  }

  published(actor: Actor, result: SeriesStanding): SeriesStanding {
    const { players, awards, ...summary } = result;
    const index = this.index(actor);
    if (actor.kind === "director" && index < 0) return result;
    const eligible = this.allGames(index);
    return { ...summary, ...(eligible && { awards }), ...(actor.kind === "player" && eligible && { players }) };
  }
}
