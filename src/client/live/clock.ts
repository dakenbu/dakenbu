// Convert the server epoch directly to performance.now(), without ever using
// the local wall clock. Keep the least delayed of the most recent samples.
export class RoomClock {
  private samples: { offset: number; rtt: number }[] = [];
  private offset = 0;

  get ready() { return this.samples.length >= 3; }

  estimate(serverMs: number, receivedMs: number) {
    if (!this.samples.length) this.offset = serverMs - receivedMs;
  }

  measure(sentMs: number, serverMs: number, receivedMs: number) {
    if (receivedMs < sentMs) return;
    this.samples.push({ rtt: receivedMs - sentMs, offset: serverMs - (sentMs + receivedMs) / 2 });
    if (this.samples.length > 6) this.samples.shift();
    this.offset = this.samples.reduce((best, sample) => sample.rtt < best.rtt ? sample : best).offset;
  }

  reset() { this.samples = []; }
  now() { return performance.now() + this.offset; }
  local(serverMs: number) { return serverMs - this.offset; }
}
