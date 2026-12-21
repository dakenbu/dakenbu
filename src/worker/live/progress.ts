import { LIVE_MAX_KEYS } from "../../shared/room-live";
import type { Game, Viewer } from "./round";

type Sample = { seq: number; correct: number };
export interface ProgressSnapshot {
  id: string;
  sentAt: number;
  total: number;
  latest: [string, Sample][];
}

// Checkpoint the last published values together, at most once per second.
// These counters never enter scoring or the public per-player views.
export class Progress {
  private latest: Map<string, Sample>;
  private sentAt: number;
  total: number;

  constructor(saved?: ProgressSnapshot) {
    this.latest = new Map(saved?.latest);
    this.sentAt = saved?.sentAt ?? -Infinity;
    this.total = saved?.total ?? 0;
  }

  snapshot(id: string): ProgressSnapshot {
    return { id, latest: [...this.latest], total: this.total, sentAt: this.sentAt };
  }

  update(game: Game, viewer: Viewer, seq: number, correct: number, now: number) {
    if (game.players.length < 3 || now < game.startsAt || now >= game.endsAt ||
        !Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(correct) ||
        correct < 0 || correct > LIVE_MAX_KEYS) return false;
    const player = game.players.find(p => p.memberId === viewer.member?.id && p.tab === viewer.tab);
    if (!player || player.receipt) return false;
    const previous = this.latest.get(player.memberId);
    if (previous && (previous.seq >= seq || previous.correct > correct)) return false;
    this.latest.set(player.memberId, { seq, correct });
    if (now - this.sentAt < 1000) return false;
    const total = Math.floor([...this.latest.values()].reduce((sum, p) => sum + p.correct, 0) / 10) * 10;
    if (this.total === total) return false;
    this.total = total;
    this.sentAt = now;
    return true;
  }
}
