import type { CupAnswer, CupConfig, CupRound, CupSlots } from "../../../shared/cup";
import { cupTies, scoreCup } from "../../../shared/cup-rules";
import type { ExchangeRecord } from "../../../shared/exchange";
import type { CupRow, CupStanding } from "../../../shared/tournament/cup";
import type { TournamentView } from "../../../shared/tournament/live";
import { labels } from "../round";
import { connected, type Actor, type Player } from "./lobby";
import { deny, ok, type Command } from "./protocol";
import type { Room } from "./room";
import type { TotalRound } from "./total";

type Announcement = { round: CupRound; rows: CupRow[]; next?: CupSlots; ranks?: string[][] };
type Waiting = { until: number; closed: boolean; declines: Set<Player>; explicit: Set<Player> };

// Keep the draw and the set of competitors distinct. Even a player with no
// opponent has to answer, but only a pair can receive the next word order.
export class Cup {
  private roster: Player[];
  private names: string[];
  private proposed: CupSlots;
  private slots: CupSlots;
  private rounds: CupRound[] = [];
  private rows: CupRow[] = [];
  private waiting?: Waiting;
  private staged?: Announcement;

  constructor(
    private room: Room,
    private config: CupConfig,
  ) {
    this.roster = room.lobby.players;
    this.names = labels(this.roster);
    this.proposed = this.slots = room.lobby.slots!;
  }

  get number() {
    return this.rounds.length + 1;
  }
  get final() {
    return this.number === Math.log2(this.config.size);
  }
  private name(player: Player) {
    return this.names[this.roster.indexOf(player)];
  }
  private player(name: string) {
    return this.roster[this.names.indexOf(name)];
  }

  private ready(player: Player, at = Date.now()) {
    return (
      player.confirmed &&
      !!player.inputProof &&
      !!player.socket &&
      player.seenUntil > at &&
      (player.connectedAt ?? 0) <= at &&
      (player.preparedAt ?? 0) < this.waiting!.until
    );
  }

  // Cut off missing answers only once. A reconnect after that instant
  // cannot make an unprepared player eligible.
  tick(now: number) {
    const wait = this.waiting;
    if (!wait || wait.closed) return Infinity;
    if (now < wait.until) return wait.until;
    for (const player of this.roster) if (!this.ready(player, wait.until)) wait.declines.add(player);
    wait.closed = true;
    this.room.changed();
    return Infinity;
  }

  answer(player: Player, cmd: Extract<Command, { action: "confirm" | "decline" }>) {
    const wait = this.waiting;
    if (!wait || !this.proposed.includes(this.name(player))) return deny("expired");
    if (cmd.action === "decline" && wait.explicit.has(player)) return ok;
    this.tick(Date.now());
    if (wait.closed || wait.declines.has(player)) return deny("expired");
    if (cmd.action === "decline") {
      wait.declines.add(player);
      wait.explicit.add(player);
      player.confirmed = false;
      player.inputProof = undefined;
      return ok;
    }
    return this.room.lobby.confirm(player, cmd);
  }

  private response(player: Player): CupAnswer {
    const wait = this.waiting!;
    if (wait.declines.has(player)) return "declined";
    if (this.ready(player)) return "ready";
    return player.confirmed ? "preparing" : "pending";
  }

  selection() {
    this.tick(Date.now());
    if (!this.waiting) return;
    const active: Player[] = [];
    for (const name of this.proposed) {
      if (name === null) continue;
      const player = this.player(name),
        answer = this.response(player);
      if (answer === "ready" && connected(player)) active.push(player);
      else if (!this.waiting.closed && answer !== "declined") return;
    }
    return active;
  }

  begin(ready: Player[]): Player[] {
    this.waiting = undefined;
    this.slots = this.proposed.map((name) => (name !== null && ready.includes(this.player(name)) ? name : null));
    return ready.filter((player) => this.slots[this.slots.indexOf(this.name(player)) ^ 1] !== null);
  }

  // Make all random decisions once, before either the break transaction
  // or the final publication. No view or retry draws a new lot.
  score(game: TotalRound): CupStanding | undefined {
    if (!this.staged) {
      const slots = this.slots,
        number = this.number;
      const records = new Map<string, ExchangeRecord>();
      const rows: CupRow[] = [];
      for (const [i, name] of this.proposed.entries()) {
        if (name === null) continue;
        const player = this.player(name);
        const row = { number: this.names.indexOf(name) + 1, name, round: number };
        if (slots[i] === null) rows.push({ ...row, status: "declined" });
        else if (slots[i ^ 1] === null) rows.push({ ...row, status: "bye" });
        else {
          const record = game.record(player);
          records.set(name, record);
          rows.push({ ...row, ...record });
        }
      }
      const picks = new Map<number, 0 | 1>();
      for (const pair of cupTies(number, slots, records)) {
        picks.set(pair, crypto.getRandomValues(new Uint8Array(1))[0] < 128 ? 0 : 1);
      }
      const { outcomes, next, ranks } = scoreCup(number, slots, records, picks);
      this.staged = { round: { number, slots, outcomes }, rows, next, ranks };
    }
    const { round, rows, ranks } = this.staged;
    if (ranks)
      return {
        mode: "cup",
        outcome: "ranked",
        size: this.config.size,
        rounds: [...this.rounds, round],
        ranks,
        players: [...this.rows, ...rows],
      };
  }

  pause(at: number) {
    const { round, rows, next } = this.staged!;
    this.rounds.push(round);
    this.rows.push(...rows);
    this.proposed = next!;
    this.staged = undefined;
    this.waiting = {
      until: at + this.config.replySeconds * 1000,
      closed: false,
      declines: new Set(),
      explicit: new Set(),
    };
    this.tick(Date.now());
  }

  private visible(actor: Actor, rows: CupRow[]) {
    if (actor.kind === "director") return this.roster.some((p) => p.login?.userId === actor.userId) ? [] : rows;
    const played = new Set(
      rows
        .filter((r) => r.name === this.name(actor) && r.status !== "declined" && r.status !== "bye")
        .map((r) => r.round),
    );
    return rows.filter((row) => played.has(row.round));
  }

  project(actor: Actor, view: TournamentView) {
    const wait = this.waiting;
    this.tick(Date.now());
    const slots = wait ? this.proposed : this.slots;
    const self = actor.kind === "player" ? actor : this.roster.find((p) => p.login?.userId === actor.userId);
    view.cup = {
      ...this.config,
      ...(self && { me: this.name(self) }),
      rounds: this.rounds,
      players: this.visible(actor, this.rows),
      current: {
        number: this.number,
        slots,
        ...(wait && {
          answers: slots.map((name) => (name === null ? null : this.response(this.player(name)))),
          replyBy: this.room.serverTime(wait.until),
          ...(wait.closed && { replyClosed: true as const }),
        }),
      },
    };
  }

  published(actor: Actor, result: CupStanding): CupStanding {
    const { players, ...summary } = result;
    const rows = this.visible(actor, players!);
    return rows.length ? { ...summary, players: rows } : summary;
  }
}
