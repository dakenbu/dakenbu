import type { TournamentRecords } from "../../tournament/ports";
import { release, within } from "./lease";

// The namespace identifies the tournament. Persist only a generation and a
// reason for an interrupted match. Never reconstruct a room from this entry.
type Failure = { generation: number; event: "lost" | "quota"; nextAt: number };

export class ForcedClosure {
  private work: Promise<unknown> = Promise.resolve();
  private stopped = false;
  constructor(private ctx: DurableObjectState, private records: TournamentRecords, private tournamentId: string) {}

  private serial<T>(fn: () => Promise<T>) {
    const next = this.work.then(fn, fn);
    this.work = next.then(() => undefined, () => undefined);
    return next;
  }

  record(generation: number, event: Failure["event"]) {
    return this.serial(async () => {
      if (this.stopped) return;
      const { storage } = this.ctx;
      const old = await storage.get<Failure>("close");
      if (old && old.generation >= generation) return;
      // The caller has observed a held lease expire or an active D1 room
      // with no matching instance. Preserve the fact even during a D1 outage.
      if (this.stopped) return;
      const fact: Failure = { generation, event, nextAt: Date.now() + 5000 };
      await storage.put("close", fact);
      await storage.setAlarm(fact.nextAt);
    });
  }

  async reason(generation: number) {
    const fact = await this.ctx.storage.get<Failure>("close");
    return fact?.generation === generation ? fact.event : undefined;
  }

  retry() {
    return this.serial(async () => {
      const { storage } = this.ctx;
      const fact = await storage.get<Failure>("close");
      if (this.stopped || !fact) return;
      const scope = { tournamentId: this.tournamentId, generation: fact.generation };
      const state = await within(this.records.inspect(scope));
      if (this.stopped) return;
      const ended = state?.status === "denied" || state?.status === "ok" && (state.phase === "closed" ||
        state.phase !== "opening" && (await within(this.records.close({
          ...scope, matchId: state.matchId, reason: fact.event,
        })))?.status === "ok");
      if (ended && await release(this.ctx.exports, scope)) {
        await storage.delete("close");
        await storage.deleteAlarm();
      } else if (!this.stopped) {
        const nextAt = Date.now() + 5000;
        if (state?.status === "ok") await storage.put("close", { ...fact, nextAt });
        await storage.setAlarm(nextAt);
      }
    });
  }

  // Serialize against every journal write and alarm callback. Check physical
  // removal before acknowledging the deletion outbox, including on retries.
  erase() {
    this.stopped = true;
    return this.serial(async () => {
      const { storage } = this.ctx;
      await storage.deleteAll();
      await storage.deleteAlarm();
      const contents = await storage.list({ limit: 1 });
      return !contents.size && await storage.getAlarm() === null;
    });
  }
}
