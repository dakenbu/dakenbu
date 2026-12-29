import { mapTeams, type ExchangeTeam } from "../../../shared/exchange";
import { type RelayLegResult } from "../../../shared/relay";
import {
  newRelayProgress,
  relayBoard,
  relayLegResult,
  relayProgress,
  relaySchedule,
  type RelayFrame,
  type RelayProgress,
} from "../../../shared/relay-rules";
import { LIVE_LEAD } from "../../../shared/room-live";
import type { TournamentView } from "../../../shared/tournament/live";
import type { RaceResult, RelayMessage, Runner } from "../../../shared/tournament/relay";
import { labels } from "../round";
import type { Actor, Player } from "./lobby";
import type { Room } from "./room";
import { TotalRound } from "./total";

export type RelayDelivery = { sent?: () => void };

type ProgressEvent = NonNullable<Parameters<typeof relayProgress>[2]>;
type DisplayedRows = Pick<RelayProgress, "seconds" | "staleSince">;
type Checkpoint = RelayProgress & { tieAt?: number };
type TimedEvent = { at: number; before: Checkpoint } & (
  | { event: ProgressEvent }
  | { displayed: DisplayedRows; tieAt: number | undefined }
);

function replay(state: Checkpoint, at: number, event?: ProgressEvent): Checkpoint {
  const { tieAt } = state;
  // Cross timer boundaries on the arrival clock, but do not count split
  // rows computed along the way as seen. Only preserveRows can pin a
  // published lead. Leave the common and pair deadlines untouched.
  if (event && state.teams.length > 2) {
    while (state.nextAt < Math.min(at, state.timing.endsAt)) state = relayProgress(state, state.nextAt);
    if (state.staleSince !== undefined && state.hold === undefined) {
      state = { ...state, seconds: mapTeams(state.teams, () => state.second) };
    }
  }
  const next = relayProgress(state, at, event);
  // A display hold does not cancel the original clock's exact-ms tie.
  // Keep that deadline fixed even when several packets share the tick.
  if (tieAt === undefined || at > tieAt || next.staleSince === undefined) return next;
  if (at === tieAt && next.second > state.second && next.hold === undefined) {
    return relayProgress({ ...state, staleSince: undefined, nextAt: at }, at, event);
  }
  return { ...next, tieAt };
}

function preserveRows(next: Checkpoint, previous: DisplayedRows, now: number, tieAt: number | undefined): Checkpoint {
  // A split field may already have shown a row beyond the reconstructed
  // common second. Reuse the shared recovery hold until the field catches up.
  if (previous.staleSince !== undefined && next.teams.some(team =>
    !next.excluded[team] && previous.seconds[team] > next.seconds[team])) {
    next = relayProgress({
      ...next,
      seconds: previous.seconds,
      // A recovered clock is still comparable at this instant. A field
      // already split before this tick must not re-enter its first-ms cap.
      staleSince: next.staleSince === undefined ? now : previous.staleSince,
      nextAt: now,
    }, now);
    if (next.hold !== undefined) next = { ...next, staleSince: previous.staleSince, tieAt };
  }
  return next;
}

type Leg = {
  progress: RelayProgress;
  lineup: Player[];
  round?: TotalRound;
  result?: RelayLegResult;
  rows?: Runner[];
};

// A turn begins at the scheduled handoff, independently of the time taken
// to verify the previous turn. Each input window retains its own claim queue.
export class Race {
  readonly endsAt: number;
  private legs: Leg[];
  private current: Leg;
  // Only the current leg accepts samples. Keep its event clock separate
  // from timer ticks, which can run ahead while D1 is authorizing a packet.
  private history: TimedEvent[] = [];
  private latest!: Checkpoint;
  private publishedHold?: { at: number; progress: RelayProgress };
  private frame: RelayFrame;
  private focus: ExchangeTeam;
  private names: string[];

  constructor(
    private room: Room,
    signal: number,
    private epochOffset: number,
    size: number,
    private wake: () => void,
  ) {
    const { players, teams } = room.lobby;
    this.names = labels(players);
    this.legs = relaySchedule(signal, size).map((timing) => ({
      progress: newRelayProgress(timing, teams.length),
      lineup: players.filter((player) => player.leg === timing.leg),
    }));
    this.endsAt = this.legs.at(-1)!.progress.timing.endsAt;
    this.focus = teams[0];
    this.current = this.legs[0];
    this.begin(this.current);
    this.frame = relayBoard(this.legs, signal);
  }

  get first() {
    return this.legs[0].round!;
  }
  round(id: string) {
    return this.legs.find((l) => l.round?.id === id)?.round;
  }
  // A socket event may run ahead of the timer. Capture the original screen
  // before changing any evidence, without waiting for previous submissions.
  private beginDue(now: number) {
    let changed = false;
    for (const leg of this.legs) {
      if (leg.progress.timing.countdownAt > now) break;
      if (!leg.round) {
        this.begin(leg);
        changed = true;
      }
    }
    return changed;
  }

  cutoff(now: number) {
    if (this.beginDue(now)) {
      this.room.changed();
      this.wake();
    }
  }

  pendingHandoff(player: Player) {
    const leg = this.legs[player.leg! - 1];
    return leg && !leg.round ? leg.progress.timing.countdownAt : undefined;
  }

  waiting(player: Player) {
    const now = Date.now();
    this.cutoff(now);
    return now < (this.pendingHandoff(player) ?? 0);
  }

  private eligibleAt(player: Player, at: number) {
    const session = player.login?.session;
    if (!session) return true;
    if (!this.room.beforeDeadline(session.expires, at)) return false;
    // A denial can trigger the cutoff before the socket is removed. Keep
    // attendance only when the denial is provably later than the signal.
    const revoked = this.room.revocation(session.key);
    if (!revoked) return true;
    return revoked.checkedAt === undefined
      ? revoked.observedAt > at
      : this.room.beforeDeadline(revoked.checkedAt, at);
  }

  private begin(leg: Leg) {
    const { startsAt, countdownAt, leg: number } = leg.progress.timing;
    const participants = leg.lineup.filter((player) => {
      // First confirmation precedes the D1 write even in the same millisecond.
      // For later turns preparation must strictly precede the handoff.
      const prepared = player.preparedAt;
      if (
        player.socket && player.seenUntil > countdownAt &&
        player.confirmed && player.inputProof &&
        player.connectedAt !== undefined && player.connectedAt <= countdownAt &&
        prepared !== undefined &&
        (number === 1 ? prepared <= countdownAt : prepared < countdownAt) &&
        this.eligibleAt(player, countdownAt)
      )
        return true;
      leg.progress = relayProgress(leg.progress, countdownAt, { team: player.team, status: "absent" });
      return false;
    });
    this.current = leg;
    this.history = [];
    this.latest = leg.progress;
    this.publishedHold = undefined;
    leg.round = new TotalRound(
      this.room,
      startsAt - LIVE_LEAD,
      startsAt - LIVE_LEAD + this.epochOffset,
      this.wake,
      participants,
      startsAt,
      (player, acceptedAt) => {
        // Multi-team comparison can resume when a lagging team withdraws.
        // Record the verified decision before a broadcast or timer can cross the deadline.
        if (leg === this.current && leg.progress.teams.length > 2 && acceptedAt < leg.progress.timing.endsAt)
          this.record({ team: player.team, status: "withdrawn" }, acceptedAt, acceptedAt);
      },
    );
  }

  private runner(actor: Actor) {
    return actor.kind === "player" ? actor : this.room.lobby.players.find((p) => p.login?.userId === actor.userId);
  }

  private record(event: ProgressEvent, at: number, now: number) {
    const { history, latest } = this;
    if ("second" in event && latest.samples[event.team][event.second]) return;
    let i = history.length;
    while (i && history[i - 1].at > at) --i;
    const before = history[i]?.before ?? latest;
    // Check a backfill against later approved counts too. Neither duplicates
    // nor rejected values may displace a sample or grow the replay window.
    if ("second" in event && before !== latest &&
        relayProgress(latest, now, event).samples === latest.samples) return;
    let progress = replay(before, at, event);
    if (progress.samples === before.samples && progress.excluded === before.excluded) return;
    history.splice(i, 0, { at, event, before });
    // Immutable checkpoints let in-order arrivals take a single step.
    for (++i; i < history.length; ++i) {
      const item = history[i];
      item.before = progress;
      progress = "event" in item
        ? replay(progress, item.at, item.event)
        : preserveRows(replay(progress, item.at), item.displayed, item.at, item.tieAt);
    }
    this.latest = progress;
    const next = replay(progress, now);
    const previous = this.publishedHold?.progress;
    this.current.progress = previous ? preserveRows(next, previous, now, next.tieAt) : next;
    if ("second" in event) this.wake();
  }

  private rememberHold(displayed: DisplayedRows, now: number) {
    const before = this.latest;
    const next = replay(before, now);
    // Freeze the continuity deadline when the hold is first shown. An
    // earlier arrival approved later must not extend it during replay.
    const tieAt = next.staleSince === undefined ? next.nextAt : next.tieAt;
    const adjusted = preserveRows(next, displayed, now, tieAt);
    if (adjusted === next) return;
    const { seconds, staleSince } = displayed;
    this.history.push({ at: now, before, tieAt, displayed: { seconds, staleSince } });
    this.latest = adjusted;
  }

  update(actor: Actor, message: RelayMessage, arrived: number) {
    if (message.type === "focus") {
      if (actor.kind === "director" && !this.runner(actor) && this.room.lobby.teams.includes(message.team)) {
        this.focus = message.team;
        this.room.changed();
      }
      return;
    }
    const leg = this.current;
    const now = Date.now();
    if (
      actor.kind !== "player" ||
      leg.round?.id !== message.roundId ||
      !leg.round.canSample(actor) ||
      arrived < leg.round.startsAt + message.second * 1000 ||
      arrived > now || now >= leg.round.endsAt
    )
      return;
    const { second, correctKeys, missKeys } = message;
    this.record({ team: actor.team, second, correctKeys, missKeys }, arrived, now);
  }

  private resolveLeg(leg: Leg, now: number) {
    const round = leg.round!;
    const { teams, players } = this.room.lobby;
    const participants = mapTeams(teams, (team) => leg.lineup.find((p) => p.team === team)!);
    leg.result = relayLegResult(
      leg.progress,
      now,
      mapTeams(teams, (team) => round.record(participants[team])),
    );
    const { status, values } = leg.result;
    leg.rows = teams.map((team) => {
      const number = players.indexOf(participants[team]) + 1;
      const item = { team, leg: leg.progress.timing.leg, number, name: this.names[number - 1] };
      const state = status[team];
      return state === "accepted" ? { ...item, status: state, score: values[team] } : { ...item, status: state };
    });
  }

  advance(now: number) {
    let next = Infinity;
    let changed = this.beginDue(now);
    for (const leg of this.legs) {
      const { timing } = leg.progress;
      if (timing.countdownAt > now) {
        next = Math.min(next, timing.countdownAt);
        break;
      }
      if (leg.result) continue;
      const round = leg.round!;
      for (const player of leg.lineup) {
        if (round.record(player).status === "withdrawn" && !leg.progress.excluded[player.team]) {
          const event = { team: player.team, status: "withdrawn" } as const;
          if (now < timing.endsAt) this.record(event, now, now);
          else leg.progress = relayProgress(leg.progress, timing.endsAt - 1, event);
        }
      }
      leg.progress = relayProgress(leg.progress, now);
      if (now < timing.endsAt) next = Math.min(next, timing.endsAt);
      else {
        if (leg === this.current) this.history = [];
        const due = round.revealAt(now);
        if (due > now) next = Math.min(next, due);
        else {
          this.resolveLeg(leg, now);
          changed = true;
        }
      }
    }
    const previous = this.frame;
    const { frame, progress } = this.publicFrame(now, this.current.progress);
    this.current.progress = progress;
    this.frame = frame;
    if (changed || this.frame.board !== previous.board || this.frame.focus !== previous.focus) this.room.changed();
    return Math.min(next, this.frame.nextAt);
  }

  private publicFrame(now: number, next: RelayProgress) {
    // Arrival replay can restore continuity while a grant is pending. Once
    // spectators have seen a timeout, check recovery on the display clock
    // until a comparable frame is actually shown. Keep same-ms ties intact.
    const held = this.publishedHold;
    if (held && held.progress !== next && now < next.timing.endsAt) {
      const prior = held.progress;
      // A pair that stayed comparable keeps its own arrival deadline.
      const pairs = prior.pairs.map((pair, i) => pair.limit <= held.at
        ? pair
        : next.pairs[i] ?? { ...pair, limit: next.nextAt });
      // Keep a later timeout crossed during replay, without treating this
      // tick as a new tie while an older public hold is still in effect.
      const staleSince = next.staleSince !== undefined && next.staleSince < now
        ? next.staleSince : prior.staleSince;
      next = relayProgress({
        ...next, seconds: prior.seconds, staleSince, pairs, nextAt: now,
      }, now);
    }
    // Do not even construct a public final frame before publication.
    const publicLegs = this.legs.map((leg, i) => {
      const progress = leg === this.current ? next : leg.progress;
      if (i === this.legs.length - 1) return { progress };
      return progress === leg.progress ? leg : { ...leg, progress };
    });
    return { frame: relayBoard(publicLegs, now, this.frame), progress: next };
  }

  get finished() {
    return this.legs.every((leg) => !!leg.result);
  }

  result(): RaceResult | null {
    const { board } = relayBoard(this.legs, Date.now());
    if (board.phase !== "final") throw new Error("Relay still in progress");
    const noRecord = board.noRecord ?? [];
    if (noRecord.length === this.room.lobby.teams.length) return null;
    const outcome = board.outcome && board.outcome !== "void" ? board.outcome : "ranked";
    const ranks = board.multi?.ranks;
    return {
      mode: "relay",
      outcome,
      values: board.values,
      noRecord,
      ...(ranks && { ranks: Object.fromEntries(Object.entries(ranks).map(([team, row]) => [team, row.rank])) }),
      players: this.legs.flatMap((l) => l.rows!),
    };
  }

  private visibleTo(actor: Actor, leg: Leg) {
    return actor.kind === "director" ? !this.runner(actor) : !!leg.round?.has(actor);
  }

  project(actor: Actor, view: TournamentView, delivery?: RelayDelivery) {
    const runner = this.runner(actor);
    const own = runner && this.legs[runner.leg! - 1];
    const now = Date.now();
    const current = this.legs.find((l) => now < l.progress.timing.endsAt) ?? this.legs.at(-1)!;
    const { leg } = current.progress.timing;
    if (actor.kind === "player" && own?.round?.has(actor)) view.game = own.round.view(actor);
    view.race = {
      leg,
      firstStartsAt: this.first.startsAt + this.epochOffset,
      ...(own?.round && runner && !own.round.has(runner) && { absent: true }),
    };
    // A delayed timer may not let a runner see a previous leg's scoreboard
    // in the countdown for their own leg. This includes a director on another tab.
    if (runner && own === current && now < current.progress.timing.endsAt && (!own.round || own.round.has(runner)))
      return;
    // A grant may finish after a sample or deadline but before the timer.
    // Keep the displayed seconds for preserveRows without consuming the
    // timer's frame change or advancing handoffs and settlement.
    const next = this.current.progress;
    const due = current === this.current && now < next.timing.endsAt && now >= next.nextAt;
    const { frame, progress } = this.publicFrame(now, due ? relayProgress(next, now) : next);
    const { board, focus, confirmed } = frame;
    if (current === this.current && board.leg === leg) {
      const shown = () => {
        if (board.phase === "stale" && progress.teams.length > 2) this.rememberHold(progress, now);
        current.progress = progress;
        this.publishedHold = board.phase === "stale" ? { at: now, progress } : undefined;
      };
      // Direct viewers observe immediately. A socket preview may be discarded.
      if (delivery) delivery.sent = shown;
      else shown();
    }
    const past = this.legs.slice(0, confirmed);
    view.race.watch = {
      // Keep replay and cached frames on the room clock. Only wire timestamps use D1.
      board: {
        ...board,
        ...(board.staleSince !== undefined && { staleSince: board.staleSince + this.epochOffset }),
        ...(focus && { focus: focus[runner?.team ?? this.focus] }),
      },
      results: past.map((l) => {
        const { leg, status, recalculated, revealedAt } = l.result!;
        return { leg, status, recalculated, revealedAt: revealedAt + this.epochOffset };
      }),
      rows: past.flatMap((l) => (this.visibleTo(actor, l) ? l.rows! : [])),
    };
  }

  published(actor: Actor, result: RaceResult): RaceResult {
    const { players, ...summary } = result;
    if (actor.kind === "director") return this.runner(actor) ? summary : result;
    const leg = this.legs[actor.leg! - 1];
    return this.visibleTo(actor, leg)
      ? { ...summary, players: players?.filter((p) => p.leg === actor.leg) }
      : summary;
  }

  dispose() {
    this.history = [];
    for (const leg of this.legs) leg.round?.dispose();
  }
}
