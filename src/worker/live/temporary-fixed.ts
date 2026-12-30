import { mapTeams, type ExchangeConfig } from "../../shared/exchange";
import { drawFixedRelay, fixedRelayPlan, fixedRelayTurn, startFixedRelay, type FixedRelayDraw } from "../../shared/fixed-relay";
import { FIXED_WATCH_WINDOW, type FixedRelayInput, type FixedRelayView, type FixedReply } from "../../shared/fixed-relay-live";
import { TEMP_PACKS, type LivePack } from "../../shared/room-live";
import type { ExchangeMatch } from "./exchange-match";
import { fixedPersonal, fixedRows } from "./fixed-relay-live";
import { FixedRelayMatch, type FixedRunner } from "./fixed-relay-match";
import { labels, type RoomState, type Viewer } from "./round";

type Lobby = Extract<RoomState["round"], { kind: "lobby" }>;
type Seat = FixedRunner & Pick<Lobby["seats"][number], "memberId" | "tab" | "seatVersion"> & { ready: boolean };
// Undefined means the selected screen isn't connected. Zero still qualifies.
export type FixedConnection = (member: string, tab: string, at: number) => number | undefined;

export function temporaryDraw(config: ExchangeConfig, pack: LivePack, openedAt: number) {
  const packId = TEMP_PACKS.find(p => p.id === pack.id)?.id;
  if (!packId || config.wordsPerLeg === undefined) return;
  const plan = fixedRelayPlan({
    teamCount: config.teamCount ?? 2, teamSize: config.teamSize, wordsPerLeg: config.wordsPerLeg,
    signupMinutes: config.signupMinutes, packId,
  }, openedAt);
  if (!plan) return;
  const random = new Uint32Array(1);
  return drawFixedRelay(plan, { ...pack, revision: "preset-word-typing-v1" },
    () => crypto.getRandomValues(random)[0] / 2 ** 32);
}

export class TemporaryFixed {
  private constructor(readonly match: FixedRelayMatch, private seats: Seat[], private state: RoomState) {}

  static start(draw: FixedRelayDraw, exchange: ExchangeMatch, lobby: Lobby, state: RoomState, now: number, connection: FixedConnection) {
    const names = labels(lobby.seats);
    const seats = exchange.entries(lobby.seats).map(({ memberId, team, leg }, i) => ({
      memberId, team, leg: leg!, name: names[i], tab: lobby.seats[i].tab, seatVersion: lobby.seats[i].seatVersion,
      ready: true, called: leg === 1,
      limitMs: leg === 1 ? connection(memberId, lobby.seats[i].tab, now) ?? 0 : 0,
    }));
    // The caller has synchronously checked every selected page, including all first runners.
    const start = startFixedRelay(draw, now, now, mapTeams(exchange.sides, () => "present" as const));
    if (start.status === "started") return new TemporaryFixed(new FixedRelayMatch(lobby.id, start.race), seats, state);
  }

  private seat(viewer: Viewer) { return this.seats.find(s => s.memberId === viewer.member?.id); }
  isPlayer(viewer: Viewer) { return !!this.seat(viewer); }
  hasSeat(viewer: Viewer) { return this.seat(viewer)?.tab === viewer.tab; }

  private phase(seat: Seat) {
    const turn = fixedRelayTurn(this.match.race, seat.team);
    return !turn || seat.leg < turn.leg ? "done" : seat.leg === turn.leg ? "active" : "waiting";
  }

  waiting(viewer: Viewer) {
    const seat = this.seat(viewer);
    return seat && this.phase(seat) === "waiting";
  }

  prepare(viewer: Viewer, op: "transfer" | "ready" | "away", version?: number) {
    const seat = this.seat(viewer);
    if (!seat || this.phase(seat) !== "waiting") return;
    // Only a local connection change can put the current page away without a version.
    if (seat.seatVersion !== version && !(op === "away" && version === undefined)) return;
    if (op === "transfer") {
      if (seat.tab === viewer.tab) return;
      seat.tab = viewer.tab;
      seat.seatVersion = ++this.state.version;
      seat.ready = false;
    } else if (seat.tab === viewer.tab && seat.ready !== (op === "ready")) {
      seat.ready = op === "ready";
      this.state.version++;
    }
  }

  receive(viewer: Viewer, input: FixedRelayInput, arrivedAt: number, connection: FixedConnection): FixedReply | undefined {
    const seat = this.seat(viewer);
    if (!seat || seat.tab !== viewer.tab || !seat.called) return;
    const before = this.match.race;
    const receipt = this.match.receive(seat, input, arrivedAt, (team, leg, at) => {
      const next = this.seats.find(s => s.team === team && s.leg === leg)!;
      const cap = next.ready ? connection(next.memberId, next.tab, at) : undefined;
      if (cap === undefined) return "absent";
      next.limitMs = cap;
      return "present";
    }, Date.now);
    if (before !== this.match.race) {
      const turn = fixedRelayTurn(this.match.race, seat.team);
      if (turn && turn.leg !== seat.leg) this.seats.find(s => s.team === seat.team && s.leg === turn.leg)!.called = true;
      this.state.version++;
    }
    if (receipt) return { type: "fixed-receipt", id: input.id, receipt };
    // During a live leg an unknown submission can still arrive. Only give
    // a definitive negative answer once the original leg has ended.
    if (input.type === "fixed-receipt" && input.id === this.match.id && input.leg === seat.leg &&
        this.phase(seat) === "done") {
      return { type: "fixed-missing", id: input.id, leg: input.leg, submission: input.submission };
    }
  }

  private readable(viewer: Viewer, director: boolean) {
    if (!this.match.result || this.match.result.status === "void") return;
    const seat = this.seat(viewer);
    if (seat) return seat.called && seat.tab === viewer.tab ? [seat] : undefined;
    if (director) return this.seats;
  }

  history(viewer: Viewer, director: boolean) {
    const seats = this.readable(viewer, director);
    if (seats) return { id: this.match.id, rows: seats.map(s => fixedPersonal(this.match, s)) };
  }

  project(viewer: Viewer, director: boolean, now: number): FixedRelayView | undefined {
    const seat = this.seat(viewer);
    if (!seat && !director) return;
    const { id, race, result } = this.match;
    const view: FixedRelayView = { id, config: race.draw.config, startsAt: race.startsAt, deadline: race.deadline };
    if (seat) {
      const phase = this.phase(seat);
      const here = seat.tab === viewer.tab;
      view.me = { team: seat.team, leg: seat.leg, seatVersion: seat.seatVersion,
        seat: here ? "here" : "elsewhere", ready: seat.ready, phase };
      if (phase === "active") {
        if (here) view.me.turn = {
          startsAt: fixedRelayTurn(race, seat.team)!.startsAt, words: race.draw.legs[seat.leg - 1],
        };
        return view;
      }
    }
    if (result) view.result = result;
    else view.watch = {
      issuedAt: now, expiresAt: Math.min(now + FIXED_WATCH_WINDOW, race.deadline),
      sampleVersion: this.match.sampleVersion, rows: fixedRows(this.match, this.seats, now),
    };
    return view;
  }
}
