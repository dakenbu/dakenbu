import { LIVE_LEAD } from "../../shared/room-live";
import { canStart, type Game, type RoomState, type Viewer } from "./round";

// Optional deployment extension. Only fixed counts and time buckets cross
// this boundary. No viewer, room, command, score or socket is passed through.
export type RoomKind = "temporary" | "regular";
export type Quality = "cut" | "back" | "full" | "ticket" | "socket" | "network" | "tabs" | "creation";
export type LiveMeasure =
  | { type: "open"; day: number; save: boolean }
  | { type: "close"; day: number; games: 0 | 1 | 2; ready: boolean }
  | { type: "untrackedClose"; day: number }
  | { type: "start"; day: number; seats: number; first?: true; wait?: number; readyWait?: number }
  | { type: "reveal"; day: number; seats: number; accepted: number; empty: number; withdrawn: number; missing: number }
  | { type: "invite"; day: number }
  | { type: "quality"; day: number; reason: Quality; count: number }
  | { type: "sample"; at: number; phase: "lobby" | "game"; players: number };
export type ObserveLive = ((kind: RoomKind, measures: LiveMeasure[]) => Promise<void>) & {
  // Use the event's JST day, even when discovering a timeout on the next day.
  minutesForDay?: (day: number) => number;
};

// Restored with the normal room. Temporary rooms never persist this state.
export interface Series {
  opened: number;
  waitingForConfirmation?: true;
  firstReady?: number;
  games: 0 | 1 | 2;
}

export const DAY = 86_400_000;
const JST = 9 * 3_600_000;
export const dayAt = (now: number) => Math.floor((now + JST) / DAY);
export const midnight = (day: number) => day * DAY - JST;
export const closeAt = (day: number, minutes = 120) => midnight(day + 1) + (minutes + 30) * 60_000;
export const SAMPLE = 30_000;
export const WAIT_SECONDS = [30, 60, 180, 300, 600, 1800] as const;
const waitBin = (ms: number) => WAIT_SECONDS.filter(seconds => ms >= seconds * 1000).length;

type Context = Pick<ExecutionContext, "waitUntil">;

function deliver(ctx: Context, observe: ObserveLive, kind: RoomKind, events: LiveMeasure[]) {
  if (!events.length) return;
  // Defer even creating DB statements until the game has finished its turn.
  // A failed or ambiguous delivery is never replayed.
  try {
    ctx.waitUntil(Promise.resolve().then(() => observe(kind, events)).catch(() => {}));
  } catch { /* A stopped context must not change the response. */ }
}

class QualityBuffer {
  private bins = new Map<string, { day: number; reason: Quality; sent?: number; count: number; until: number }>();

  add(reason: Quality, now: number, observe: ObserveLive) {
    const day = dayAt(now);
    const key = day + reason;
    const bin = this.bins.get(key) ?? { day, reason, count: 0, until: closeAt(day, observe.minutesForDay?.(day)) };
    bin.count++;
    this.bins.set(key, bin);
  }

  drain(now: number, closing: boolean, events: LiveMeasure[]) {
    for (const [key, bin] of this.bins) {
      const { day, reason, sent, count } = bin;
      if (day < dayAt(now) - 1 || now >= bin.until) {
        this.bins.delete(key);
        continue;
      }
      if (!count || (!closing && sent !== undefined && now < sent + 10_000)) continue;
      events.push({ type: "quality", day, reason, count });
      bin.sent = now;
      bin.count = 0;
    }
  }
}

// HTTP refusals occur before reaching a room. Keep only two sets of fixed
// counters per isolate, never a rate-limit key or a request-bound handle.
const httpCounts = { temporary: new QualityBuffer(), regular: new QualityBuffer() };
export function observeHttp(ctx: Context, observe: ObserveLive, kind: RoomKind,
  outcome?: "network" | "creation" | "open", now = Date.now()) {
  const events: LiveMeasure[] = [];
  if (outcome === "open") events.push({ type: "open", day: dayAt(now), save: false });
  else if (outcome) httpCounts[kind].add(outcome, now, observe);
  httpCounts[kind].drain(now, false, events);
  deliver(ctx, observe, kind, events);
}

// One instance per live object, never per connection. Only the series fields
// belong in normal room storage. Sampling and reconnect matching are best effort.
export class LiveMeter {
  private events: LiveMeasure[] = [];
  private quality = new QualityBuffer();
  private lastSample = -1;
  private readonly boot = Date.now();
  private readonly lost = new WeakSet<WebSocket>();
  private pending: { tab: string; member?: string; owner: boolean; at: number }[] = [];
  private erase?: ReturnType<typeof setTimeout>;
  private eraseAt = Infinity;

  constructor(private kind: RoomKind, private ctx: Context, private observe: ObserveLive) {}

  open(state: RoomState, now: number, save = false) {
    this.close(state, now);
    state.series = { opened: now, games: 0 };
    if (this.kind === "temporary") state.series.waitingForConfirmation = true;
    // Temporary creation is counted by the public API only after confirmation.
    if (this.kind === "regular") this.events.push({ type: "open", day: dayAt(now), save });
  }

  confirm({ series }: RoomState, openedAt?: number) {
    if (!series?.waitingForConfirmation || openedAt === undefined || !Number.isSafeInteger(openedAt)) return;
    // The API has now committed to delivering the invitation. A host
    // connection alone cannot tell us when this happened.
    series.opened = openedAt;
    delete series.waitingForConfirmation;
  }

  checkReady(state: RoomState, now: number) {
    const { series, round } = state;
    if (series && series.firstReady === undefined && round?.kind === "lobby" && canStart(round)) {
      series.firstReady = now;
    }
  }

  start({ round, series, interruptedSeries }: RoomState, now: number) {
    if (round?.kind !== "game" || round.measuredStart) return;
    // A recruitment may predate measurement. Observe new rounds without
    // reconstructing the series, its first wait, or a past start.
    round.measuredStart = true;
    const first = series && !series.games;
    if (series) series.games = first ? 1 : 2;
    this.events.push({ type: "start", day: dayAt(now), seats: round.players.length,
      ...((first || interruptedSeries === "waiting") && { first: true }),
      ...(first && !series.waitingForConfirmation && { wait: waitBin(now - series.opened) }),
      ...(first && series.firstReady !== undefined && { readyWait: waitBin(now - series.firstReady) }),
    });
  }

  reveal(game: Game, lead = LIVE_LEAD) {
    const counts = { accepted: 0, empty: 0, withdrawn: 0, missing: 0 };
    for (const p of game.players) counts[p.receipt ?? "missing"]++;
    this.events.push({
      type: "reveal", day: dayAt(game.startsAt - lead), seats: game.players.length, ...counts,
    });
  }

  close(state: RoomState, now: number) {
    if (state.interruptedSeries) {
      delete state.interruptedSeries;
      this.events.push({ type: "untrackedClose", day: dayAt(now) });
    }
    const { series } = state;
    if (!series) return;
    delete state.series;
    this.events.push({ type: "close", day: dayAt(now), games: series.games, ready: series.firstReady !== undefined });
  }

  invited(now: number) {
    this.events.push({ type: "invite", day: dayAt(now) });
  }

  count(reason: Quality, now: number) {
    this.quality.add(reason, now, this.observe);
  }

  private expire(now: number) {
    if (this.pending.length) this.pending = this.pending.filter(p => now <= p.at + 30_000);
  }

  // One disposable timer solely to forget idle matches. It never sends
  // measurements, samples a room, updates a game or moves a DO alarm.
  private scheduleErase() {
    const next = this.pending.reduce((t, p) => Math.min(t, p.at + 30_001), Infinity);
    if (this.eraseAt === next) return;
    clearTimeout(this.erase);
    this.eraseAt = next;
    if (next === Infinity) return;
    try {
      this.erase = setTimeout(() => {
        this.eraseAt = Infinity;
        this.expire(Date.now());
        this.scheduleErase();
      }, Math.max(0, next - Date.now()));
    } catch {
      this.pending = [];
      this.eraseAt = Infinity;
    }
  }

  cut(ws: WebSocket, viewer: Viewer, now: number, deadline = now) {
    if (this.lost.has(ws)) return;
    this.lost.add(ws);
    // Alarms and close callbacks may arrive late, even on the next JST day.
    const at = Math.min(now, deadline);
    this.count("cut", at);
    this.expire(now);
    if (now > at + 30_000) {
      this.scheduleErase();
      return;
    }
    if (this.pending.length >= 512) this.pending.shift();
    this.pending.push({ tab: viewer.tab, member: viewer.member?.id, owner: viewer.owner, at });
    this.scheduleErase();
  }

  connected(viewer: Viewer, now: number) {
    this.expire(now);
    const i = this.pending.findIndex(p => p.tab === viewer.tab && p.member === viewer.member?.id && p.owner === viewer.owner);
    if (i >= 0) {
      this.pending.splice(i, 1);
      this.count("back", now);
    }
    this.scheduleErase();
  }

  // Called only from existing deadlines and authenticated traffic. A
  // restart inside the sampling window must not count the same room twice.
  sample({ series, round }: RoomState, now: number) {
    const at = Math.floor(now / SAMPLE) * SAMPLE;
    if (this.boot >= at || (this.kind === "temporary" && series && series.opened >= at) ||
        this.lastSample >= at || now >= at + 10_000) return;
    this.lastSample = at;
    if (!round) return;
    const players = round.kind === "game" ? round.players.filter(p => p.receipt !== "withdrawn").length : 0;
    this.events.push({ type: "sample", at, phase: round.kind, players });
  }

  flush(now: number, closing = false) {
    // Only closure of the room itself ends the reconnect window. A
    // regular room survives closing or replacing its recruitment.
    if (closing) {
      this.pending = [];
      this.scheduleErase();
    } else if (now >= this.eraseAt) {
      this.expire(now);
      this.scheduleErase();
    }
    this.quality.drain(now, closing, this.events);
    if (!this.events.length) return;
    const events = this.events;
    this.events = [];
    deliver(this.ctx, this.observe, this.kind, events);
  }
}
