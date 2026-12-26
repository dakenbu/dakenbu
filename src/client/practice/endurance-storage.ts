import academic from "../../../data/endurance/academic.json";
import daily from "../../../data/endurance/daily.json";
import itAI from "../../../data/endurance/it-ai.json";
import { PRESET_PACKS } from "../../shared/presets";
import { isStrokeId } from "../lib/kana-keys";
import type { InputMethod } from "../training/input-method";
import { eraseRecords, recordWrites } from "./record-erasure";
import { cheerKey, load, store } from "./endurance-local";
import type { ReadingPrompt } from "../../shared/reading-variants";
import {
  corrections, gapBinMs, isPair, minuteMs, pauseMs, timingContexts,
  type Counts, type enduranceLog, type KeyCounts, type KeyTiming,
} from "./endurance-stats";

export const durations = [3, 5, 10];
const retiredDurations = [15, 30];
// Extend only the local endurance packs. Shared presets and their IDs stay unchanged.
const additions: Record<string, ReadingPrompt[]> = {
  "preset-ja-daily": daily,
  "preset-ja-academic": academic,
  "preset-ja-it-ai": itAI,
};
const presets = PRESET_PACKS.map(({ id, title, words }) => ({
  id, title, words: [
    ...words.map((word, index) => ({ ...word, id: id + "-w-" + (index + 1) })),
    ...additions[id].map((word, index) => ({ ...word, id: id + "-endurance-" + (index + 1) })),
  ],
}));
export const packs = [...presets, { id: "all", title: "すべて", words: presets.flatMap(pack => pack.words) }];
export interface Conditions {
  minutes: number;
  pack: string;
}

// Older tabs rewrite the whole shared entry with only the record IDs they
// recognize. Keep JIS results in their own entry across an app update.
export const enduranceWrites = recordWrites();
const enduranceKey = "dakenbu_endurance_v1";
const kanaEnduranceKey = "dakenbu_endurance_jis_kana_v1";
const keyHistory = "dakenbu_weakness_v1";
const kanaKeyHistory = "dakenbu_weakness_jis_kana_v1";

export { readEnduranceCheers, saveEnduranceCheers } from "./endurance-local";

// Selections, completions (including key histories) and erasure must read the
// latest state *inside* the same lock. Without Web Locks use one synchronous
// turn. A denied lock is not permission to overwrite an ongoing update.
export function updateEndurance<T>(change: () => T, done: (value: T | undefined) => void) {
  let value: T | undefined;
  try {
    if (window.navigator?.locks) {
      void enduranceWrites.track(window.navigator.locks.request(enduranceKey, change)).then(done, () => done(undefined));
      return;
    }
    value = change();
  } catch { /* report storage errors to the caller */ }
  done(value);
}

export function clearRecord(which: "endurance" | "keys") {
  return which === "endurance"
    ? eraseRecords(enduranceKey, kanaEnduranceKey, cheerKey)
    : eraseRecords(keyHistory, kanaKeyHistory);
}

function isCount(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

export function readEndurance() {
  return enduranceData(load(enduranceKey));
}

export function loadConditions() {
  const data = load(enduranceKey);
  return { conditions: restoredConditions(data), unavailable: data === undefined };
}

function restoredConditions(data: ReturnType<typeof load>): Conditions {
  const lastMinutes = data?.conditions?.minutes;
  return {
    minutes: retiredDurations.includes(lastMinutes) ? 10 : durations.includes(lastMinutes) ? lastMinutes : 5,
    pack: packs.some(pack => pack.id === data?.conditions?.pack) ? data.conditions.pack : "all",
  };
}

function enduranceData(data: ReturnType<typeof load>) {
  const conditions = restoredConditions(data);
  const records: Record<string, Counts[]> = {};
  // Keep older completions under their original duration, separate from 10-minute runs.
  for (const minutes of [...durations, ...retiredDurations]) {
    for (const pack of packs) {
      const id = minutes + ":" + pack.id;
      const rows = data?.records?.[id];
      if (Array.isArray(rows) && rows.length === minutes &&
        rows.every(row => isCount(row?.correct) && isCount(row?.misses))) {
        records[id] = rows.map(({ correct, misses }) => ({ correct, misses }));
      }
    }
  }
  return { conditions, records };
}

// Keep exactly one completed run for each duration, pack and method. A change of
// selection only updates the defaults; it never clears a previous result.
export function saveEndurance(conditions: Conditions, intervals?: Counts[], method: InputMethod = "roman") {
  const shared = load(enduranceKey);
  const kana = method === "kana" && !!intervals;
  const data = kana ? load(kanaEnduranceKey) : shared;
  const { records } = enduranceData(data);
  const id = conditions.minutes + ":" + conditions.pack;
  const previous = records[id];
  if (intervals) records[id] = intervals;
  // The last duration and pack are common. A failure in one store must
  // neither overwrite unread records nor hide a failure in the other.
  const conditionsSaved = shared !== undefined && store(enduranceKey, {
    conditions, records: kana ? enduranceData(shared).records : records,
  });
  const saved = !kana || (data !== undefined && store(kanaEnduranceKey, { records }));
  return { previous, saved: saved && conditionsSaved, conditionsSaved };
}

function isKeyCounts(run: KeyCounts, method: InputMethod) {
  const validKey = (value: string) => method === "kana" ? isStrokeId(value) : /^[a-z-]$/.test(value);
  if (!run || typeof run !== "object" || Array.isArray(run)) return false;
  const entries = Object.entries(run);
  return entries.length > 0 && entries.every(([key, row]) => {
    const strokes = method === "kana" ? key.split("/") : [...key];
    if (!strokes.length || strokes.length > 2 || !strokes.every(validKey) || !isCount(row?.count) || !row.count ||
      !row.firstMiss || typeof row.firstMiss !== "object" || Array.isArray(row.firstMiss)) return false;
    let sum = 0;
    for (const [wrong, n] of Object.entries(row.firstMiss)) {
      if ((wrong !== "other" && !validKey(wrong)) || !isCount(n)) return false;
      sum += n;
    }
    return sum <= row.count;
  });
}

// Older runs have no timing. A bad histogram must not cost the user their miss counts.
function cleanTiming({ timing, count, firstMiss }: KeyCounts[string]): KeyTiming | undefined {
  if (!timing || typeof timing !== "object" || Array.isArray(timing)) return;
  let remaining = count - Object.values(firstMiss).reduce((a, b) => a + b, 0);
  const clean: KeyTiming = {};
  for (const context of timingContexts) {
    const bins = timing[context];
    if (bins === undefined) continue;
    if (!bins || typeof bins !== "object" || Array.isArray(bins)) return;
    for (const [label, n] of Object.entries(bins)) {
      const ms = Number(label);
      if (String(ms) !== label || !isCount(ms) || ms >= pauseMs || ms % gapBinMs !== 0 ||
        !isCount(n) || !n || n > remaining) return;
      (clean[context] ??= {})[ms] = n;
      remaining -= n;
    }
  }
  return Object.keys(clean).length ? clean : undefined;
}

// Canonical ordering also removes the order in which pairs, misses and contexts appeared.
function orderedCounts(keys: KeyCounts, method: InputMethod): KeyCounts {
  return Object.fromEntries(Object.keys(keys).sort().map(key => {
    const { count, firstMiss } = keys[key];
    const timing = isPair(key, method) ? cleanTiming(keys[key]) : undefined;
    return [key, { count, firstMiss: Object.fromEntries(Object.entries(firstMiss).sort()), timing }];
  }));
}

export function saveKeyHistory(keys: KeyCounts, method: InputMethod = "roman") {
  if (!Object.keys(keys).length) return true;
  const storageKey = method === "kana" ? kanaKeyHistory : keyHistory;
  const stored = load(storageKey);
  if (stored === undefined) return false;
  const runs: KeyCounts[] = Array.isArray(stored?.runs) ? stored.runs.slice(-19).filter((run: KeyCounts) => isKeyCounts(run, method)) : [];
  runs.push(keys);
  let count = 0;
  let start = runs.length;
  while (start > 0 && (count < 5000 || runs.length - start < 2)) {
    for (const row of Object.values(runs[--start])) count += row.count;
  }
  return store(storageKey, { runs: runs.slice(start).map(run => orderedCounts(run, method)) });
}

export interface EnduranceReport {
  completed: boolean;
  durationMs: number;
  intervals: Counts[];
  previous?: Counts[];
  method?: InputMethod;
  corrections: ReturnType<typeof corrections>;
  saving?: boolean;
  conditionsSaved: boolean;
  storageError: boolean;
}

// The timer may fire late in a background tab. Always use the selected duration
// for a full run, and the actual elapsed time when the player stops early.
export function enduranceResult(
  conditions: Conditions, log: ReturnType<typeof enduranceLog>, elapsedMs?: number,
) {
  const completed = elapsedMs === undefined;
  const durationMs = elapsedMs ?? conditions.minutes * minuteMs;
  const full = Math.floor(durationMs / minuteMs);
  const tail = log.intervals[full];
  // A judged key and Escape can share the same clock tick at a minute boundary.
  const hasTail = tail && (durationMs % minuteMs > 0 || tail.correct + tail.misses > 0);
  const intervals = log.intervals.slice(0, hasTail ? full + 1 : full);
  const saveRun = completed && intervals.some(row => row.correct + row.misses > 0);
  const report: EnduranceReport = {
    completed, durationMs, intervals, previous: undefined, method: log.method, corrections: corrections(log.keys, log.method),
    conditionsSaved: false, storageError: false, saving: saveRun,
  };
  function save(): EnduranceReport {
    const history = saveEndurance(conditions, intervals, log.method);
    const keysSaved = saveKeyHistory(log.keys, log.method);
    return {
      ...report, saving: false, previous: history.previous, conditionsSaved: history.conditionsSaved,
      storageError: !history.saved || !keysSaved,
    };
  }
  return { report, save: saveRun ? save : undefined };
}
