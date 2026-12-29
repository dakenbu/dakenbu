import { relayTiming } from "../../shared/relay";
import type { TournamentView } from "../../shared/tournament/live";
import { RelayBoardTiming } from "../live/relay-commentary";
import type { RoomClock } from "../live/clock";

// Socket updates and React paints share the same cutoff, even when an
// old frame is rendered again. Wall time can only shorten visibility.
// Keep this separate from the room clock used to authorize play.
const cutoffs = new WeakMap<RoomClock, Map<number, {local: number; wall: number}>>();

// Each reply was stamped after its request. Use the elapsed wall time
// since that request as a second upper bound, even before the first
// watch arrives. A new socket starts new samples, not new cutoffs.
const wallOffsets = new WeakMap<RoomClock, number>();

export function startWatchTiming(clock: RoomClock) {
  wallOffsets.delete(clock);
  projections.set(clock, {wall: Date.now(), local: performance.now()});
  return Date.now();
}

export function sampleWatchTiming(clock: RoomClock, sentWall: number, server: number) {
  wallOffsets.set(clock, Math.min(wallOffsets.get(clock) ?? Infinity, server - sentWall));
}

function watchRemaining(clock: RoomClock, countdownAt: number, bounded: boolean) {
  const now = performance.now();
  const wall = Date.now();
  const local = bounded ? clock.earliestLocal(countdownAt) : undefined;
  let windows = cutoffs.get(clock);
  if (!windows) {
    windows = new Map();
    cutoffs.set(clock, windows);
  }
  let cutoff = windows.get(countdownAt);
  // A slow handshake can overlap the handoff provisionally. Keep any
  // existing deadline running even while the room clock is reset.
  if (!cutoff) {
    if (local === undefined || !(local > now)) return 0;
    cutoff = {local, wall: wall + (local - now)};
    windows.set(countdownAt, cutoff);
  }
  if (local !== undefined && (local > now || clock.ready || clock.lowerBound() >= countdownAt)) {
    if (local < cutoff.local) {
      cutoff.local = local;
      cutoff.wall = Math.min(cutoff.wall, wall + (local - now));
    }
    const offset = wallOffsets.get(clock);
    if (offset !== undefined) cutoff.wall = Math.min(cutoff.wall, countdownAt - offset);
  }
  // Carry sleep over to the monotonic deadline before a wall-clock rollback.
  cutoff.local = Math.min(cutoff.local, now + (cutoff.wall - wall));
  return cutoff.local - now;
}

// The room fixes the lineup at start. A director may own a seat in a
// different tab, where the director's roster has no "self" marker.
export function watchWindow(view: TournamentView, clock: RoomClock) {
  const {race, role, roster} = view;
  if (!race || race.absent || view.match.config.mode !== "relay") return;
  const runner = roster.find(p => role === "director" ? p.organizer : p.self);
  if (!runner?.leg) return;
  const {countdownAt, endsAt} = relayTiming(race.firstStartsAt, runner.leg);
  const lower = clock.lowerBound();
  const upper = clock.upperBound();
  // A retained React frame can render between reset and the first state.
  // Unknown bounds must hide it without recording a permanent expiry.
  const bounded = Number.isFinite(lower) && Number.isFinite(upper);
  if (bounded && race.leg >= runner.leg && lower >= endsAt) return;
  const remaining = watchRemaining(clock, countdownAt, bounded);
  const before = bounded && remaining > 0 && Math.max(upper, lower) < countdownAt;
  return {countdownAt, remaining, before};
}

// A second screen inherits the first screen's wait until it has its own
// observations. After that neither feed may advance or rewind the other.
class WatchHistory {
  private feeds = {
    director: { timing: new RelayBoardTiming(), seen: false },
    player: { timing: new RelayBoardTiming(), seen: false },
  };

  update(role: TournamentView["role"], ...args: Parameters<RelayBoardTiming["update"]>) {
    const current = this.feeds[role];
    const other = this.feeds[role === "director" ? "player" : "director"];
    current.seen = true;
    if (!other.seen) other.timing.update(...args);
    const board = current.timing.update(...args);
    return { board, deadline: current.timing.deadline(args[0], board) };
  }
}

function watchKey(view: TournamentView) {
  const runner = view.roster.find(p => view.role === "director" ? p.organizer : p.self);
  return JSON.stringify([view.tournamentId, view.matchId, view.generation, view.race!.firstStartsAt,
    runner?.organizer ? "organizer" : view.role, runner?.seatNumber]);
}

const sessions = new Map<string, {history: WatchHistory; users: number}>();
const histories = new WeakMap<RoomClock, Map<string, WatchHistory>>();

// One in-memory slot per SeatAccess. Credentials can rotate while the
// same seat waits for login. Never keep a view, socket or clock here.
export class SeatWatch {
  private saved?: { key: string; leg: number; history: WatchHistory };
  private timer?: number;

  resume(key: string, leg: number) {
    if (this.saved?.key === key && this.saved.leg === leg) return this.saved.history;
  }

  remember(key: string, leg: number, history: WatchHistory, remaining: number) {
    if (this.resume(key, leg) === history) return;
    this.clear();
    if (!(remaining > 0 && Number.isFinite(remaining))) return;
    this.saved = { key, leg, history };
    this.timer = window.setTimeout(() => this.clear(), Math.ceil(remaining));
  }

  clear() {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = undefined;
    this.saved = undefined;
  }
}

// Bind on authenticated state, not on render. A socket retry keeps its
// binding. Only a matching organizer seat can join the director's history.
export function attachWatch(clock: RoomClock, signal: AbortSignal, seat?: SeatWatch) {
  let key: string | undefined;
  const release = () => {
    if (key === undefined) return;
    const session = sessions.get(key)!;
    if (!--session.users) sessions.delete(key);
    histories.delete(clock);
    key = undefined;
  };
  signal.addEventListener("abort", release, {once: true});
  return (view: TournamentView) => {
    if (signal.aborted) return;
    const race = view.race;
    if (!race) {
      release();
      seat?.clear();
      return;
    }
    const next = watchKey(view);
    if (next !== key) {
      release();
      key = next;
      const session = sessions.get(key) ?? {
        history: seat?.resume(key, race.leg) ?? new WatchHistory(), users: 0,
      };
      sessions.set(key, session);
      session.users++;
      histories.set(clock, new Map([[key, session.history]]));
    }
    if (seat) {
      const { endsAt } = relayTiming(race.firstStartsAt, race.leg);
      seat.remember(next, race.leg, sessions.get(next)!.history, Math.min(endsAt, view.closesAt) - clock.lowerBound());
    }
  };
}

export function boardTiming(clock: RoomClock, view: TournamentView) {
  let history = histories.get(clock);
  if (!history) histories.set(clock, history = new Map());
  const key = watchKey(view);
  let timing = history.get(key);
  if (!timing) history.set(key, timing = new WatchHistory());
  return timing;
}

// Use the room estimate inside its measured bounds. Before sync only
// the upper bound is safe. Project sleep from the request, never add it
// a second time to a room estimate that has already caught up.
const projections = new WeakMap<RoomClock, {wall: number; local: number}>();
export function boardNow(clock: RoomClock) {
  const local = performance.now();
  const wall = Date.now();
  const upper = clock.upperBound(local);
  const lower = clock.lowerBound(local);
  if (!Number.isFinite(upper) || !Number.isFinite(lower)) return Infinity;
  let base = projections.get(clock);
  if (!base) projections.set(clock, base = {wall, local});
  const sleep = (wall - base.wall) - (local - base.local);
  const offset = wallOffsets.get(clock);
  const estimate = Math.max(lower, clock.ready ? Math.min(upper, clock.now()) : upper);
  if (sleep <= 1) return estimate;
  return offset === undefined ? estimate + sleep : Math.max(estimate, wall + offset);
}
