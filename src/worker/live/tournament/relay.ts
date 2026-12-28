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
import { connected, type Actor, type Player } from "./lobby";
import type { Room } from "./room";
import { TotalRound } from "./total";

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
  waiting(player: Player) {
    const leg = this.legs[player.leg! - 1];
    return leg && !leg.round && Date.now() < leg.progress.timing.countdownAt;
  }

  private begin(leg: Leg) {
    const { startsAt, countdownAt, leg: number } = leg.progress.timing;
    const participants = leg.lineup.filter((player) => {
      // The first roster was already checked by the atomic D1 start.
      if (
        number === 1 ||
        (connected(player) &&
          player.confirmed &&
          player.inputProof &&
          (player.connectedAt ?? 0) <= countdownAt &&
          (player.preparedAt ?? 0) < countdownAt &&
          (!player.login || player.login.session.expires > countdownAt + this.epochOffset))
      )
        return true;
      leg.progress = relayProgress(leg.progress, countdownAt, { team: player.team, status: "absent" });
      return false;
    });
    this.current = leg;
    leg.round = new TotalRound(
      this.room,
      startsAt - LIVE_LEAD,
      startsAt - LIVE_LEAD + this.epochOffset,
      this.wake,
      participants,
      startsAt,
    );
  }

  private runner(actor: Actor) {
    return actor.kind === "player" ? actor : this.room.lobby.players.find((p) => p.login?.userId === actor.userId);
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
      now >= leg.round.endsAt
    )
      return;
    const { second, correctKeys, missKeys } = message;
    leg.progress = relayProgress(leg.progress, now, { team: actor.team, second, correctKeys, missKeys });
    this.wake();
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
    let next = Infinity,
      changed = false;
    for (const leg of this.legs) {
      const { timing } = leg.progress;
      if (timing.countdownAt > now) {
        next = Math.min(next, timing.countdownAt);
        break;
      }
      if (!leg.round) {
        this.begin(leg);
        changed = true;
      }
      if (leg.result) continue;
      const round = leg.round!;
      for (const player of leg.lineup) {
        if (round.record(player).status === "withdrawn" && !leg.progress.excluded[player.team]) {
          leg.progress = relayProgress(leg.progress, Math.min(now, timing.endsAt - 1), {
            team: player.team,
            status: "withdrawn",
          });
        }
      }
      leg.progress = relayProgress(leg.progress, now);
      if (now < timing.endsAt) next = Math.min(next, timing.endsAt);
      else {
        const due = round.revealAt(now);
        if (due > now) next = Math.min(next, due);
        else {
          this.resolveLeg(leg, now);
          changed = true;
        }
      }
    }
    // Do not even construct a public final frame before publication.
    const previous = this.frame;
    const publicLegs = this.legs.map((leg, i) => (i === this.legs.length - 1 ? { progress: leg.progress } : leg));
    this.frame = relayBoard(publicLegs, now, previous);
    if (changed || this.frame.board !== previous.board || this.frame.focus !== previous.focus) this.room.changed();
    return Math.min(next, this.frame.nextAt);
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

  project(actor: Actor, view: TournamentView) {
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
    const { board, focus, confirmed } = this.frame;
    const past = this.legs.slice(0, confirmed);
    view.race.watch = {
      board: focus ? { ...board, focus: focus[runner?.team ?? this.focus] } : board,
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
    for (const leg of this.legs) leg.round?.dispose();
  }
}
