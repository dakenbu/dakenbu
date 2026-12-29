import { exchangeTeams, mapTeams } from "../../shared/exchange";
import {
  RELAY_STALE_AFTER, relayStaleSince, relayTiming, type RelayComparison, type RelayNotice, type RelayScoreboard, type RelayView,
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
  if (board.multi && (kind === "lead" || kind === "resume" || kind === "result")) {
    // Only the room-wide leader group can be announced. A director's
    // comparison against a particular team is screen-only.
    if (notice.gap !== undefined || notice.leader !== undefined || !notice.leaders ||
        notice.leaders.join() !== board.multi.leaders?.join()) return false;
  }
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
  private timing = new RelayBoardTiming("temporary");
  private source?: RelayScoreboard;
  private displayed?: RelayScoreboard;

  constructor(private replay?: Replay) {}

  get notice() { return this.active; }

  deadline(relay: RelayView) {
    const board = this.displayed;
    if (!board) return Infinity;
    return Math.min(this.timing.deadline(relay, board), this.active ? noticeDeadline(this.active, relay) : Infinity);
  }

  private cancel() {
    const stop = this.stop;
    this.stop = undefined;
    this.active = undefined;
    try { stop?.(); } catch { /* An optional replay cannot interrupt observation. */ }
  }

  clear() {
    this.cancel();
    this.timing.clearSource();
    this.source = this.displayed = undefined;
  }

  update(view: LiveView | undefined, now: number, typing = false, switching = false): RelayScoreboard | undefined {
    const relay = view?.relay;
    if (relay && this.id !== relay.id) {
      this.clear();
      this.id = relay.id;
      this.version = this.seen = -1;
      this.timing = new RelayBoardTiming("temporary");
    }
    // Losing the role may remove the whole relay from a later snapshot.
    if (view && this.id) this.version = Math.max(this.version, view.version);
    if (!view || !relay?.watch || view.version < this.version || !relayWatchAllowed(view, now)) {
      this.clear();
      return;
    }
    const { board } = relay.watch;
    // A snapshot can beat the last keyboard callback or a focus change.
    // Cancel the old cue but only consume a new one after the transition,
    // if it is still present, timely and consistent with the latest board.
    const notice = typing || switching ? undefined : relay.watch.notice;
    // A switch hides the comparison but still advances its deadlines.
    const field = this.timing.update(relay, board, now);
    const display = switching && field.focus ? { ...field, focus: undefined } : field;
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
    // Between snapshots the set of comparisons can only shrink.
    if (this.source === board && this.displayed?.phase === display.phase && this.displayed.leg === display.leg &&
        this.displayed.focus?.team === display.focus?.team && this.displayed.focus?.pairs.length === display.focus?.pairs.length) {
      return this.displayed;
    }
    this.source = board;
    return this.displayed = display;
  }
}

type BoardContext = Pick<RelayView, "teamSize" | "teamCount" | "firstStartsAt" | "me">;

type ComparisonTime = { limit: number; paused?: boolean };

// Once hidden, only the original timeout tick can still be a tie.
// A corrected clock must not reopen that tick after we have left it.
function comparisonLimit(time: ComparisonTime, tick: number) {
  return time.paused && tick !== time.limit ? -Infinity : time.limit;
}

function advanceComparison(time: ComparisonTime, tick: number) {
  if (time.paused || tick >= time.limit) {
    if (tick !== time.limit) time.limit = -Infinity;
    time.paused = true;
  }
}

function comparisonTime(tick: number, sampledAt: number, since: number | undefined, roomLimit = Infinity): ComparisonTime {
  if (since === undefined) return { limit: Math.min(roomLimit, sampledAt + RELAY_STALE_AFTER) };
  return { limit: Math.min(roomLimit, since) === tick ? tick : -Infinity, paused: true };
}

// Only comparison timing is retained. Access and snapshot ordering
// belong to the caller, independently of any commentary.
export class RelayBoardTiming {
  private comparison?: ComparisonTime & { leg: number };
  private comparisons?: { leg: number; commonLimit?: ComparisonTime; limits: Map<string, ComparisonTime> };
  private pairDeadline = Infinity;
  private sourceLeg?: number;

  constructor(private readonly scope: "tournament" | "temporary" = "tournament") {}

  clearSource() { this.sourceLeg = undefined; }

  update(relay: BoardContext, board: RelayScoreboard, now: number): RelayScoreboard {
    const timed = this.forClock(relay, board, now);
    this.pairDeadline = Infinity;
    const field = timed.multi ? this.forField(relay, timed, Math.floor(now)) : timed;
    this.sourceLeg = board.leg;
    return field;
  }

  deadline(relay: BoardContext, board: RelayScoreboard) {
    const { leg, phase } = board;
    const limit = phase === "live" || phase === "waiting" ? this.comparison?.limit : undefined;
    // The last sample can still be fresh when the leg ends. A confirmed
    // lead also expires at the next start, even with no commentary.
    let change = Infinity;
    if (phase === "confirmed") change = relayTiming(relay.firstStartsAt, leg + 1).startsAt;
    else if (phase === "collecting") change = relayTiming(relay.firstStartsAt, relay.teamSize).endsAt;
    else if (phase !== "finalizing" && phase !== "final") change = relayTiming(relay.firstStartsAt, leg).endsAt;
    return Math.min(change, limit ?? Infinity, this.pairDeadline);
  }

  private forField(relay: BoardContext, board: RelayScoreboard, tick: number): RelayScoreboard {
    const { phase, focus, leg } = board;
    const field = board.multi!;
    const ranked = phase === "live" || phase === "confirmed" || phase === "final";
    const multi = ranked ? field : { seconds: field.seconds, excluded: field.excluded };
    const teams = exchangeTeams(relay.teamCount);
    const startsAt = relayTiming(relay.firstStartsAt, leg).startsAt;
    if (this.comparisons?.leg !== leg) this.comparisons = { leg, limits: new Map() };
    // Tournament rankings refresh every pair, even outside the current focus.
    // Temporary rooms seed only the comparisons in the approved focus below.
    if (phase === "live" && this.scope === "tournament") {
      this.comparisons.commonLimit = { limit: startsAt + board.second * 1000 + RELAY_STALE_AFTER };
      this.comparisons.limits.clear();
    } else if (this.scope === "tournament") {
      // Even an off-screen pair can pass its deadline before the next
      // clock correction. Only age comparisons we actually observed.
      const { commonLimit, limits } = this.comparisons;
      if (commonLimit) advanceComparison(commonLimit, tick);
      for (const time of limits.values()) advanceComparison(time, tick);
    }
    if (focus?.output !== "screen" || !teams.includes(focus.team) || (relay.me && relay.me.team !== focus.team)) {
      return { ...board, multi, focus: undefined };
    }
    if (phase === "confirmed" || phase === "final") return board;

    // Each comparison carries its own sample time. Freeze or resume it
    // independently of the other rows, without recomputing any scores.
    // A director can switch sides or return to a team during a timeout.
    // Keep one deadline per unordered pair for this leg (at most 45).
    const { limits, commonLimit } = this.comparisons;
    if (phase === "live" && this.scope === "temporary") limits.clear();
    const visible = phase === "live" || phase === "stale";
    const pairs: RelayComparison[] = [];
    for (const opponent of teams) {
      if (opponent === focus.team) continue;
      const key = focus.team < opponent ? focus.team + "/" + opponent : opponent + "/" + focus.team;
      const pair = visible && focus.pairs.find(p => p.opponent === opponent);
      const previous = limits.get(key) ?? commonLimit;
      const limit = previous ? comparisonLimit(previous, tick) :
        (this.sourceLeg !== undefined && this.sourceLeg < leg ? startsAt + RELAY_STALE_AFTER : Infinity);
      if (!pair) {
        if (phase === "waiting") limits.set(key, { limit: startsAt + RELAY_STALE_AFTER });
        if (phase === "stale") {
          // Delivery time is not a timeout. Only the actual deadline
          // allows another sample in this same millisecond.
          if (this.scope === "tournament") {
            const deadline = previous?.limit ?? startsAt + board.second * 1000 + RELAY_STALE_AFTER;
            limits.set(key, { limit: deadline === tick ? tick : -Infinity, paused: true });
          } else {
            limits.set(key, { limit: Math.min(limit, tick), paused: previous?.paused });
          }
        }
        continue;
      }
      if (pair.second) {
        const at = startsAt + pair.second * 1000;
        const since = relayStaleSince(tick, at, limit);
        limits.set(key, comparisonTime(tick, at, since));
        if (since !== undefined) continue;
        this.pairDeadline = Math.min(this.pairDeadline, at + RELAY_STALE_AFTER);
      }
      pairs.push(pair);
    }
    const target = ranked && focus.target?.teams.every(team => team === focus.team || pairs.some(p => p.opponent === team))
      ? focus.target : undefined;
    return { ...board, multi, focus: { ...focus, pairs, target } };
  }

  private forClock(relay: BoardContext, board: RelayScoreboard, now: number): RelayScoreboard {
    if (board.phase === "final" || board.phase === "finalizing") return board;
    // A confirmed leg may be on screen during the three-second handoff.
    // Never carry its lead into a new leg before that leg's first comparison.
    if (board.phase === "confirmed") {
      const next = relayTiming(relay.firstStartsAt, board.leg + 1);
      if (now < next.startsAt) return board;
      // Keep the approved team, but not the old leg's fixed pairs. Those
      // would otherwise survive the timeout if this next leg stayed silent.
      board = { phase: "waiting", leg: next.leg, second: 0, values: board.values,
        ...(board.multi && { multi: { seconds: mapTeams(exchangeTeams(relay.teamCount), () => 0), excluded: {} },
          focus: board.focus && { output: board.focus.output, team: board.focus.team, pairs: [] } }) };
    }
    const last = relayTiming(relay.firstStartsAt, relay.teamSize);
    if (now >= last.endsAt) return { ...board, phase: "finalizing", gap: undefined, leader: undefined };
    if (board.phase === "collecting") return board;
    const { leg, second, phase } = board;
    const timing = relayTiming(relay.firstStartsAt, leg);
    if (now >= timing.endsAt) return { ...board, phase: "collecting", gap: undefined, leader: undefined };
    if (phase === "no-record") return board;
    const sampledAt = timing.startsAt + second * 1000;
    // The room orders simultaneous samples by whole millisecond. A
    // fractional clock bound must not put a tie into the next tick.
    const tick = Math.floor(now);
    // A spectator still seeing an earlier leg (including its collection)
    // has been waiting since this leg started, even if no timer fired.
    // A fresh spectator has no local wait to carry over.
    const prior = this.comparison?.leg === leg ? comparisonLimit(this.comparison, tick) :
      this.sourceLeg !== undefined && this.sourceLeg < leg ? timing.startsAt + RELAY_STALE_AFTER : Infinity;
    const since = relayStaleSince(tick, sampledAt, prior);
    // A previous room pause may predate delivery of the stale frame.
    // Only a tie with the actual timeout can still avoid that pause.
    const roomLimit = phase === "stale" ? board.staleSince ?? -Infinity : Infinity;
    this.comparison = { leg, ...comparisonTime(tick, sampledAt, since, roomLimit) };
    if (phase === "stale" || since === undefined) return board;
    return { ...board, phase: "stale", gap: undefined, leader: undefined };
  }
}
