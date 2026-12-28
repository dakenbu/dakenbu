import {
  RELAY_STALE_AFTER, relayStaleSince, relayTiming, type RelayNotice, type RelayScoreboard, type RelayView,
} from "../../shared/relay";
import type { LiveView } from "../../shared/room-live";

/** Stop locally at the scheduled boundary even if the room's next frame is late.
 * Only confirmed absence releases the restriction early, not a lost tab or a withdrawal. */
export function relayWatchAllowed(view: LiveView, now: number) {
  const { relay, temporary, owner } = view;
  if (!temporary || !relay?.watch || (!owner && !relay.me) ||
      now >= (temporary.closesAt ?? temporary.expiresAt) || now >= temporary.expiresAt) return false;
  if (!relay.me) return true;
  const turn = relayTiming(relay.firstStartsAt, relay.me.leg);
  // Only a snapshot covering this turn can restore access. A late frame
  // from a previous leg stays private even after the scheduled finish.
  return now < turn.countdownAt || (relay.leg >= relay.me.leg && (relay.me.absent === true || now >= turn.endsAt));
}

function noticeDeadline(notice: RelayNotice, relay: RelayView) {
  const { kind, leg, expiresAt, second } = notice;
  const { startsAt, endsAt } = relayTiming(relay.firstStartsAt, leg);
  if (kind === "start" || kind === "handoff") return Math.min(expiresAt, startsAt);
  if (kind === "next") return Math.min(expiresAt, endsAt);
  if ((kind === "lead" || kind === "resume") && second !== undefined) {
    return Math.min(expiresAt, endsAt, startsAt + second * 1000 + RELAY_STALE_AFTER);
  }
  return expiresAt;
}

function current(notice: RelayNotice, relay: RelayView, board: RelayScoreboard, now: number) {
  if (notice.output !== "common" || !(notice.at <= now && now < noticeDeadline(notice, relay))) return false;
  const { leg, kind } = notice;
  const timing = relayTiming(relay.firstStartsAt, leg);
  switch (kind) {
    case "start":
    case "handoff":
      return leg === relay.leg && timing.countdownAt <= now;
    case "next":
      return leg === relay.leg && leg < relay.teamSize && timing.startsAt <= now;
    case "lead":
    case "resume":
      return board.phase === "live" && leg === board.leg && notice.second !== undefined &&
        notice.second <= board.second && notice.leader === board.leader && notice.gap === board.gap;
    case "pause":
      return board.phase === "stale" && leg === board.leg;
    case "confirmed":
      return relay.watch?.results.at(-1)?.leg === leg && board.phase !== "final";
    case "result":
      return board.phase === "final" && leg === relay.teamSize && notice.outcome === board.outcome;
    default:
      return false;
  }
}

// An optional test sink represents queued or playing commentary. No external
// service is connected. Stopping invalidates both the queue and active caption.
type Replay = (notice: RelayNotice) => () => void;

export class RelayObservation {
  private id?: string;
  private version = -1;
  private seen = -1;
  private active?: RelayNotice;
  private stop?: () => void;
  private comparison?: { leg: number; limit: number };
  private source?: RelayScoreboard;
  private displayed?: RelayScoreboard;

  constructor(private replay?: Replay) {}

  get notice() { return this.active; }

  deadline(relay: RelayView) {
    const board = this.displayed;
    if (!board) return Infinity;
    const { leg, phase } = board;
    const limit = phase === "live" || phase === "waiting" ? this.comparison?.limit : undefined;
    // The last sample can still be fresh when the leg ends. A confirmed
    // lead also expires at the next start, even with no commentary.
    let change = Infinity;
    if (phase === "confirmed") change = relayTiming(relay.firstStartsAt, leg + 1).startsAt;
    else if (phase === "collecting") change = relayTiming(relay.firstStartsAt, relay.teamSize).endsAt;
    else if (phase !== "finalizing" && phase !== "final") change = relayTiming(relay.firstStartsAt, leg).endsAt;
    return Math.min(change, limit ?? Infinity, this.active ? noticeDeadline(this.active, relay) : Infinity);
  }

  private cancel() {
    const stop = this.stop;
    this.stop = undefined;
    this.active = undefined;
    try { stop?.(); } catch { /* An optional replay cannot interrupt observation. */ }
  }

  clear() {
    this.cancel();
    this.source = this.displayed = undefined;
  }

  update(view: LiveView | undefined, now: number, typing = false): RelayScoreboard | undefined {
    const relay = view?.relay;
    if (relay && this.id !== relay.id) {
      this.clear();
      this.id = relay.id;
      this.version = this.seen = -1;
      this.comparison = undefined;
    }
    // Losing the role may remove the whole relay from a later snapshot.
    if (view && this.id) this.version = Math.max(this.version, view.version);
    if (!view || !relay?.watch || view.version < this.version || !relayWatchAllowed(view, now)) {
      this.clear();
      return;
    }
    const { board } = relay.watch;
    // A post-leg frame can beat the typing component's last callback.
    // Retain the scores, but consume no cue until the keyboard closes.
    const notice = typing ? undefined : relay.watch.notice;
    const display = this.forClock(relay, board, now);
    if (notice && current(notice, relay, display, now)) {
      if (notice.version > this.seen) {
        this.cancel();
        this.active = notice;
        this.seen = notice.version;
        try { this.stop = this.replay?.(notice); } catch { /* Keep the live clock and scores running. */ }
      } else if (notice.id !== this.active?.id) this.cancel();
    } else {
      if (notice && notice.at <= now) this.seen = Math.max(this.seen, notice.version);
      this.cancel();
    }

    // Tick the local deadlines without re-rendering an unchanged snapshot.
    if (this.source === board && this.displayed?.phase === display.phase && this.displayed.leg === display.leg) {
      return this.displayed;
    }
    this.source = board;
    return this.displayed = display;
  }

  private forClock(relay: RelayView, board: RelayScoreboard, now: number): RelayScoreboard {
    if (board.phase === "final" || board.phase === "finalizing") return board;
    // A confirmed leg may be on screen during the three-second handoff.
    // Never carry its lead into a new leg before that leg's first comparison.
    if (board.phase === "confirmed") {
      const next = relayTiming(relay.firstStartsAt, board.leg + 1);
      if (now < next.startsAt) return board;
      board = { phase: "waiting", leg: next.leg, second: 0, values: board.values };
    }
    const last = relayTiming(relay.firstStartsAt, relay.teamSize);
    if (now >= last.endsAt) return { ...board, phase: "finalizing", gap: undefined, leader: undefined };
    if (board.phase === "collecting") return board;
    const { leg, second, phase } = board;
    const timing = relayTiming(relay.firstStartsAt, leg);
    if (now >= timing.endsAt) return { ...board, phase: "collecting", gap: undefined, leader: undefined };
    if (phase === "no-record") return board;
    const sampledAt = timing.startsAt + second * 1000;
    // A spectator still seeing an earlier leg (including its collection)
    // has been waiting since this leg started, even if no timer fired.
    // A fresh spectator has no local wait to carry over.
    const prior = this.comparison?.leg === leg ? this.comparison.limit :
      this.source && this.source.leg < leg ? timing.startsAt + RELAY_STALE_AFTER : Infinity;
    // The room orders simultaneous samples by whole millisecond. A
    // fractional clock bound must not put a tie into the next tick.
    const tick = Math.floor(now);
    const since = relayStaleSince(tick, sampledAt, prior);
    // A previous room pause may predate delivery of the stale frame.
    // Only a tie with the actual timeout can still avoid that pause.
    const roomLimit = phase === "stale" ? board.staleSince ?? -Infinity : Infinity;
    this.comparison = { leg, limit: Math.min(roomLimit, since ?? sampledAt + RELAY_STALE_AFTER) };
    if (phase === "stale" || since === undefined) return board;
    return { ...board, phase: "stale", gap: undefined, leader: undefined };
  }
}
