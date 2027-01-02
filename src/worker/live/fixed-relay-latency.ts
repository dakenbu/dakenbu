import { FIXED_RELAY_MAX_CORRECTION, FIXED_RELAY_MIN_SAMPLES, FIXED_RELAY_SAMPLE_WINDOW } from "../../shared/fixed-relay";

// One sampler per authenticated socket. Echo the room's single outstanding
// probe, not a client-supplied clock reading. Old sockets take no samples
// into a new connection. Called runners keep only a copy of the numeric cap.
export class FixedRelayLatency {
  private pending?: { id: string; sentAt: number };
  private samples: { order: number; ms: number }[] = [];
  private order = 0;
  private waiting = new Set<(allowed: boolean) => void>();

  probe(now: number) {
    const id = crypto.randomUUID();
    this.pending = { id, sentAt: now };
    return id;
  }

  echo(id: string, now: number) {
    this.reserve(id, now)?.(true);
  }

  reserve(id: string, now: number) {
    const sent = this.pending;
    if (!sent || id !== sent.id) return;
    this.pending = undefined;
    const ms = now - sent.sentAt;
    if (!Number.isSafeInteger(ms) || ms < 0) return;
    const order = ++this.order;
    const settle = (allowed: boolean) => {
      if (!this.waiting.delete(settle) || !allowed) return;
      this.samples.push({ order, ms });
      this.samples.sort((a, b) => a.order - b.order);
      if (this.samples.length > FIXED_RELAY_SAMPLE_WINDOW) this.samples.shift();
    };
    this.waiting.add(settle);
    return settle;
  }

  // Only echoes already received on this socket at attendance dispatch.
  attendance() {
    const received = [...this.waiting];
    return () => received.forEach(settle => settle(true));
  }

  get limitMs() {
    if (this.samples.length < FIXED_RELAY_MIN_SAMPLES) return 0;
    const sorted = this.samples.map(sample => sample.ms).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[mid] : Math.floor((sorted[mid - 1] + sorted[mid]) / 2);
    return Math.min(median, FIXED_RELAY_MAX_CORRECTION);
  }
}
