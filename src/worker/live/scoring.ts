import { LIVE_DURATION, LIVE_MAX_KEYS, type LivePack } from "../../shared/room-live";
import { computeScoreMetrics } from "../../shared/scoring";
import type { WordPlayLog } from "../../shared/types";
import { isValidWordKeyCount, type WordKeyCountCache } from "../../shared/word-typing";

// The greeting is a separate first item. A new permutation starts every lap.
export function drawOrder(pack: LivePack, random = Math.random) {
  const order = [0];
  const lap = pack.words.slice(1).map((_, i) => i + 1);
  if (!lap.length) throw new Error("Empty live pack");
  while (order.length < LIVE_MAX_KEYS + 2) {
    for (let i = lap.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [lap[i], lap[j]] = [lap[j], lap[i]];
    }
    if (lap.length > 1 && lap[0] === order.at(-1)) [lap[0], lap[1]] = [lap[1], lap[0]];
    order.push(...lap);
  }
  return order.slice(0, LIVE_MAX_KEYS + 2);
}

export interface LiveScore {
  correctKeys: number;
  score: number;
  accuracy: number;
}

// Only the Worker accepts external JSON. Validate the log against this particular
// round, including repeated appearances of a word and the final partial word.
export function scoreRound(pack: LivePack, order: number[], logs: WordPlayLog[]): LiveScore | null {
  if (logs.length > LIVE_MAX_KEYS + 1) return null;
  const cache: WordKeyCountCache = new Map();
  let correct = 0;
  let misses = 0;
  let previous = 0;
  for (const [i, log] of logs.entries()) {
    const word = pack.words[order[i]];
    if (!word || word.id !== log.wordId ||
        !Number.isSafeInteger(log.completedAtMs) || log.completedAtMs < previous || log.completedAtMs > LIVE_DURATION ||
        !Number.isSafeInteger(log.missKeys) || log.missKeys < 0 ||
        !isValidWordKeyCount(word, log, cache)) return null;
    if (!log.completed && (i !== logs.length - 1 || log.completedAtMs !== LIVE_DURATION ||
        log.correctKeys + log.missKeys === 0)) return null;
    correct += log.correctKeys;
    misses += log.missKeys;
    if (correct > LIVE_MAX_KEYS || misses > 3000) return null;
    previous = log.completedAtMs;
  }
  const { score, accuracy } = computeScoreMetrics(correct, misses, LIVE_DURATION);
  return { score, accuracy, correctKeys: correct };
}
