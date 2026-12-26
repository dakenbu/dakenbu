import type { KeyInputResult } from "../../shared/typing-engine";
import { isStrokeId } from "../lib/kana-keys";
import type { InputMethod } from "../training/input-method";
import { formatAccuracy, practiceMetrics } from "../lib/practice";

export const minuteMs = 60_000;
export interface Counts {
  correct: number;
  misses: number;
}

export const gapBinMs = 10;
export const pauseMs = 1500;
export const timingContexts = ["plain", "afterRepeat", "afterN"] as const;
export type KeyTiming = Partial<Record<typeof timingContexts[number], Record<number, number>>>;
interface KeyCount {
  count: number;
  firstMiss: Record<string, number>;
  timing?: KeyTiming;
}
export type KeyCounts = Record<string, KeyCount>;

// Classify the final transition only once: saki, sakki and tenki all end in KI.
function context(lead: string, previous: string, key: string): keyof KeyTiming {
  if (/^[bcdfghjklmpqrstvwxyz]$/.test(previous)) {
    if (lead === previous && previous !== key) return "afterRepeat";
    if (lead === "n") return "afterN";
  }
  return "plain";
}

// The accepted spelling is only known when the cursor advances. In particular,
// a guide showing "shi" can still accept "si" after a miss on the second key.
export function enduranceLog(minutes: number, method: InputMethod = "roman") {
  const kana = method === "kana";
  const intervals = Array.from({ length: minutes }, () => ({ correct: 0, misses: 0 }));
  const keys: KeyCounts = {};
  let previous = "";
  let firstMiss = "";
  let previousMs: number | null = null;
  let lead = "";

  // A break affects timing only. Keep the accepted spelling and pending correction.
  function interrupt() {
    previousMs = null;
  }

  function record(rawKey: string, result: KeyInputResult, elapsedMs: number, inputMs: number | null = elapsedMs) {
    const interval = intervals[Math.floor(elapsedMs / minuteMs)];
    if (!interval) return;
    const key = kana ? rawKey : rawKey.toLowerCase();
    const eligible = kana ? isStrokeId(key) : /^[a-z-]$/.test(key);
    if (!result.accepted) {
      interval.misses++;
      firstMiss ||= eligible ? key : "other";
      interrupt();
      return;
    }
    interval.correct++;
    const clean = eligible && !firstMiss && inputMs !== null && Number.isFinite(inputMs) && inputMs >= 0;
    const gap = clean && previousMs !== null ? inputMs - previousMs : 0;
    const consecutive = gap > 0 && gap < pauseMs;
    if (eligible) {
      const pair = kana && previous ? previous + "/" + key : previous + key;
      const row: KeyCount = keys[pair] ??= { count: 0, firstMiss: {} };
      row.count++;
      if (firstMiss) row.firstMiss[firstMiss] = (row.firstMiss[firstMiss] ?? 0) + 1;
      if (consecutive) {
        const timing: KeyTiming = row.timing ??= {};
        const bins = timing[kana ? "plain" : context(lead, previous, key)] ??= {};
        const bin = Math.floor(gap / gapBinMs) * gapBinMs;
        bins[bin] = (bins[bin] ?? 0) + 1;
      }
    }
    // The preceding gap can be invalid even when the current spelling is KKI or NKI.
    lead = previous;
    previousMs = clean && !result.wordCompleted ? inputMs : null;
    previous = eligible && !result.wordCompleted ? key : "";
    firstMiss = "";
  }

  return { method, intervals, keys, record, interrupt };
}

export function isPair(key: string, method: InputMethod) {
  return method === "kana" ? key.includes("/") : key.length === 2;
}

export function corrections(keys: KeyCounts, method: InputMethod = "roman") {
  return Object.entries(keys)
    .filter(([pair]) => isPair(pair, method))
    .map(([pair, { count, firstMiss }]) => {
      const entries = Object.entries(firstMiss);
      const retries = entries.reduce((sum, [, n]) => sum + n, 0);
      const common = entries.find(([key, n]) => key !== "other" && n > retries / 2);
      return { pair, count, retries, common };
    })
    .filter(row => row.retries >= 2)
    .sort((a, b) => b.retries - a.retries || a.count - b.count || a.pair.localeCompare(b.pair))
    .slice(0, 3);
}

export function totalCounts(intervals: Counts[]): Counts {
  return intervals.reduce((total, interval) => ({
    correct: total.correct + interval.correct,
    misses: total.misses + interval.misses,
  }), { correct: 0, misses: 0 });
}

export function accuracy({ correct, misses }: Counts) {
  return correct + misses ? practiceMetrics(correct, misses).accuracy : null;
}

export function accuracyLabel(interval: Counts) {
  const value = accuracy(interval);
  return value === null ? "—" : formatAccuracy(value) + "%";
}

export function timeLabel(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
}

export function changeOverRun(intervals: Counts[]) {
  if (intervals.length < 2) return null;
  const first = intervals[0];
  const last = intervals[intervals.length - 1];
  const start = accuracy(first);
  const end = accuracy(last);
  if (start === null || end === null) return null;
  // Compare the same rounded numbers as the graph.
  return { correct: last.correct - first.correct, points: Number((end - start).toFixed(2)) };
}
