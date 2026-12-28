import { LIVE_HEARTBEAT } from "../../shared/room-live";

const windowSize = 6;
// Allow for a relative rate error of 100 ppm between observations.
const fastest = 1 + 100 / 1_000_000;
const slowest = 1 - 100 / 1_000_000;
type Bound = { local: number; room: number };

// A browser can wait in the lobby for almost an hour. Even a small rate
// difference between clocks invalidates bounds from the start of the wait.
function remember(values: Bound[], local: number, room: number) {
  values.push({ local, room });
  while (values.length > windowSize || local - values[0].local > LIVE_HEARTBEAT * 2) values.shift();
}

// Convert the server epoch directly to performance.now(), without ever using
// the local wall clock. Keep the least delayed of the most recent samples.
export class RoomClock {
  private samples: { offset: number; rtt: number }[] = [];
  private offset = 0;
  private lower: Bound[] = [];
  private upper: Bound[] = [];

  get ready() { return this.samples.length >= 3; }

  estimate(serverMs: number, receivedMs: number) {
    remember(this.lower, receivedMs, serverMs);
    if (!this.samples.length) this.offset = serverMs - receivedMs;
  }

  measure(sentMs: number, serverMs: number, receivedMs: number) {
    if (receivedMs < sentMs) return;
    remember(this.lower, receivedMs, serverMs);
    remember(this.upper, sentMs, serverMs);
    this.samples.push({ rtt: receivedMs - sentMs, offset: serverMs - (sentMs + receivedMs) / 2 });
    if (this.samples.length > windowSize) this.samples.shift();
    this.offset = this.samples.reduce((best, sample) => sample.rtt < best.rtt ? sample : best).offset;
  }

  reset(handshake?: { sentMs: number; serverMs: number }) {
    this.samples = [];
    this.lower = [];
    this.upper = [];
    if (handshake) remember(this.upper, handshake.sentMs, handshake.serverMs);
  }

  // The server stamped its reply between the send and receive times.
  // Close a spectator screen at the earliest possible handoff, and never
  // unlock a typing prompt before the latest possible start.
  lowerBound(localMs = performance.now()) {
    return Math.max(...this.lower.map(b => b.room + (localMs - b.local) / fastest));
  }
  upperBound(localMs = performance.now()) {
    return Math.min(...this.upper.map(b => b.room + (localMs - b.local) / slowest));
  }
  // Invert those same bounds for local timers targeting a future room time.
  earliestLocal(serverMs: number) {
    return Math.max(...this.upper.map(b => b.local + (serverMs - b.room) * slowest));
  }
  latestLocal(serverMs: number) {
    return Math.min(...this.lower.map(b => b.local + (serverMs - b.room) * fastest));
  }
  now() { return performance.now() + this.offset; }
  local(serverMs: number) { return serverMs - this.offset; }
}

export function durationLabel(ms: number) {
  const seconds = Math.floor(ms / 1000) % 60;
  return `${Math.floor(ms / 60000)}分${seconds ? seconds + "秒" : ""}`;
}
