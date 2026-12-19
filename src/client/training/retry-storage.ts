import { ranked } from "./lessons";

export const retryKey = (memberId: string, examId: string) => `dakenbu_training_retry:${memberId}:${examId}`;

// Another tab may win the first save, or the page may close while waiting
// for the lock. Only adopt this tab's provisional scores from the same
// generation. Never revive an old submission or recreate a deleted one.
export function bindPendingRetries(memberId: string, pendingId: string, generation?: string, historyId?: string) {
  if (pendingId === historyId) return;
  for (const { id } of ranked) {
    try {
      const key = retryKey(memberId, id);
      const raw = window.sessionStorage.getItem(key);
      if (!raw) continue;
      const score = JSON.parse(raw);
      if (score.historyId !== pendingId || score.generation !== generation) continue;
      window.sessionStorage.setItem(key, JSON.stringify({ ...score, historyId }));
    } catch { /* Other scores may still be recoverable. */ }
  }
}
