import type { CupAnswer, CupConfig, CupRound, CupSlots } from "../../../shared/cup";
import { cupTies, scoreCup } from "../../../shared/cup-rules";
import type { ExchangeRecord } from "../../../shared/exchange";
import type { CupRow, CupStanding } from "../../../shared/tournament/cup";
import type { TournamentView } from "../../../shared/tournament/live";
import { labels } from "../round";
import { connected, type Actor, type Player } from "./lobby";
import { deny, ok, pending, type Command } from "./protocol";
import type { Room } from "./room";
import type { TotalRound } from "./total";

type Announcement = { round: CupRound; rows: CupRow[]; next?: CupSlots; ranks?: string[][] };
type Extension = { at: number; previous: number };
type Dropped = { from: number; at: number; seenUntil: number; extensions?: Extension[]; loginKey?: string };
type Waiting = {
  until: number;
  closed: boolean;
  declines: Set<Player>;
  explicit: Set<Player>;
  extensions: WeakMap<WebSocket, Extension[]>;
  dropped: Map<Player, Dropped[]>;
};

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

  private preparedFrom(p: Player, until: number) {
    if (!p.confirmed || !p.inputProof || p.preparedAt === undefined ||
      (p.login && p.login.session.expires <= until)) return;
    return Math.max(p.preparedAt, p.connectedAt ?? 0);
  }

  private preparedBefore(p: Player, until: number) {
    const from = this.preparedFrom(p, until);
    return from !== undefined && this.room.beforeDeadline(until, from);
  }

  // If approval precedes expiry, the old grant covers cutoffs through
  // approval itself and the new one covers later cutoffs. Keep only gaps,
  // including equality, until D1 bounds rule them out.
  extending(socket: WebSocket, previous: number, at: number) {
    const wait = this.waiting;
    if (!wait || wait.closed || previous > at || this.room.beforeDeadline(wait.until, at)) return;
    const extensions = wait.extensions.get(socket) ?? [];
    extensions.push({ at, previous });
    wait.extensions.set(socket, extensions);
  }

  private attendanceUntil(wait: Waiting, seenUntil: number, extensions?: Extension[]) {
    return extensions?.find(e => !this.room.beforeDeadline(wait.until, e.at))?.previous ?? seenUntil;
  }

  // A later D1 read can prove that a socket lost during the uncertainty
  // interval covered the cutoff. Never extend it with a replacement socket.
  dropping(p: Player, now: number) {
    const wait = this.waiting;
    if (!wait || wait.closed || !p.socket || wait.declines.has(p)) return;
    const from = this.preparedFrom(p, wait.until);
    if (from === undefined || from >= this.room.localDeadline(wait.until) ||
      this.room.d1UpperBound(now) < wait.until || this.room.d1UpperBound(p.seenUntil) <= wait.until) return;
    const intervals = wait.dropped.get(p) ?? [];
    intervals.push({ from, at: now, seenUntil: p.seenUntil,
      extensions: wait.extensions.get(p.socket), loginKey: p.login?.session.key });
    wait.dropped.set(p, intervals);
  }

  private validAtCutoff(key: string | undefined, until: number, cutoff: number) {
    if (!key) return true;
    const revoked = this.room.revocation(key);
    // A notification dates only local receipt. A delayed D1 denial can
    // establish invalidity earlier, even after the original socket is gone.
    return !revoked || (revoked.observedAt > cutoff && (revoked.checkedAt ?? Infinity) > until);
  }

  // Cut off missing answers only once. A reconnect after that instant
  // cannot make an unprepared player eligible.
  tick(now: number) {
    const wait = this.waiting;
    if (!wait || wait.closed) return Infinity;
    const cutoff = this.room.localDeadline(wait.until);
    if (now < cutoff) return cutoff;
    for (const p of this.roster) {
      if (p.socket && this.preparedBefore(p, wait.until) &&
        this.attendanceUntil(wait, p.seenUntil, wait.extensions.get(p.socket)) > cutoff &&
        this.validAtCutoff(p.login?.session.key, wait.until, cutoff)) continue;
      // An explicit close at the cutoff still covers it. Silence expires at it.
      if (!wait.dropped.get(p)?.some(prior =>
        this.room.beforeDeadline(wait.until, prior.from) && prior.at >= cutoff &&
        this.attendanceUntil(wait, prior.seenUntil, prior.extensions) > cutoff &&
        this.validAtCutoff(prior.loginKey, wait.until, cutoff)
      )) wait.declines.add(p);
    }
    wait.dropped.clear();
    wait.closed = true;
    this.room.changed();
    return Infinity;
  }

  answer(player: Player, cmd: Extract<Command, { action: "confirm" | "decline" }>) {
    const wait = this.waiting;
    if (!wait || !this.proposed.includes(this.name(player))) return deny("expired");
    if (cmd.action === "decline" && wait.explicit.has(player)) return ok;
    this.tick(Date.now());
    if (wait.declines.has(player) || (wait.closed && cmd.action === "decline")) return deny("expired");
    if (!wait.closed && !this.room.beforeDeadline(wait.until)) return pending();
    if (cmd.action === "decline") {
      wait.declines.add(player);
      wait.explicit.add(player);
      wait.dropped.delete(player);
      player.confirmed = false;
      player.inputProof = undefined;
      return ok;
    }
    return this.room.lobby.confirm(player, cmd);
  }

  private response(player: Player): CupAnswer {
    const wait = this.waiting!;
    if (wait.declines.has(player)) return "declined";
    if (player.confirmed && player.inputProof && connected(player)) return "ready";
    return wait.closed || player.confirmed ? "preparing" : "pending";
  }

  selection() {
    this.tick(Date.now());
    if (!this.waiting || (!this.waiting.closed && !this.room.beforeDeadline(this.waiting.until))) return;
    const active: Player[] = [];
    for (const name of this.proposed) {
      if (name === null) continue;
      const player = this.player(name),
        answer = this.response(player);
      if (answer === "ready") active.push(player);
      else if (!this.waiting.closed && answer !== "declined") return;
    }
    return active;
  }

  begin(candidates: Player[], signal: number): Player[] {
    const wait = this.waiting;
    // D1 settles the first draw. On resume, seal the cutoff even when the
    // write or its fence overtakes the timer, then narrow the sent roster.
    this.tick(signal);
    let ready = candidates;
    if (wait) {
      // If the clock bounds straddle the cutoff, the current connection
      // must already cover it. A late reconnect cannot fill a gap.
      const uncertain = !wait.closed && !this.room.beforeDeadline(wait.until, signal);
      ready = candidates.filter(p =>
        !wait.declines.has(p) && p.confirmed && p.inputProof && p.socket && p.seenUntil > signal &&
        (!p.login || this.room.beforeDeadline(p.login.session.expires, signal)) &&
        (!uncertain || (this.preparedBefore(p, wait.until) &&
          this.attendanceUntil(wait, p.seenUntil, wait.extensions.get(p.socket)) > signal))
      );
    }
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
      extensions: new WeakMap(),
      dropped: new Map(),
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
          replyBy: wait.until,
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
