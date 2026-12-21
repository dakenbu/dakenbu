import academic from "../../../data/endurance/academic.json";
import daily from "../../../data/endurance/daily.json";
import itAI from "../../../data/endurance/it-ai.json";
import { PRESET_PACKS } from "../../shared/presets";
import { readCheerStyle } from "../../shared/training-cheers";
import type { ReadingPrompt } from "../../shared/reading-variants";
import {
  corrections, gapBinMs, minuteMs, pauseMs, timingContexts,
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

const enduranceKey = "dakenbu_endurance_v1";
const cheerKey = "dakenbu_endurance_cheers_v1";
const keyHistory = "dakenbu_weakness_v1";

function load(key: string) {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function store(key: string, data: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export function readEnduranceCheers(voices: readonly { id: string }[]) {
  const data = load(cheerKey);
  return {
    cheer: data?.cheer === true,
    cheerStyle: readCheerStyle(data?.cheerStyle),
    time: data?.time === true,
    voiceId: voices.find(voice => voice.id === data?.voiceId)?.id ?? null,
  };
}

export function saveEnduranceCheers(settings: ReturnType<typeof readEnduranceCheers>) {
  return store(cheerKey, settings);
}

export function clearRecord(which: "endurance" | "keys") {
  try {
    if (which === "endurance") window.localStorage.removeItem(cheerKey);
    window.localStorage.removeItem(which === "endurance" ? enduranceKey : keyHistory);
    return true;
  } catch {
    return false;
  }
}

function isCount(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

export function readEndurance() {
  const data = load(enduranceKey);
  const lastMinutes = data?.conditions?.minutes;
  const conditions: Conditions = {
    minutes: retiredDurations.includes(lastMinutes) ? 10 : durations.includes(lastMinutes) ? lastMinutes : 5,
    pack: packs.some(pack => pack.id === data?.conditions?.pack) ? data.conditions.pack : "all",
  };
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

// Keep exactly one completed run for each duration and pack. A change of
// selection only updates the defaults; it never clears a previous result.
export function saveEndurance(conditions: Conditions, intervals?: Counts[]) {
  const { records } = readEndurance();
  const id = conditions.minutes + ":" + conditions.pack;
  const previous = records[id];
  if (intervals) records[id] = intervals;
  return { previous, saved: store(enduranceKey, { conditions, records }) };
}

function isKeyCounts(run: KeyCounts) {
  if (!run || typeof run !== "object" || Array.isArray(run)) return false;
  const entries = Object.entries(run);
  return entries.length > 0 && entries.every(([key, row]) => {
    if (!/^[a-z-]{1,2}$/.test(key) || !isCount(row?.count) || !row.count ||
      !row.firstMiss || typeof row.firstMiss !== "object" || Array.isArray(row.firstMiss)) return false;
    let sum = 0;
    for (const [wrong, n] of Object.entries(row.firstMiss)) {
      if ((wrong !== "other" && !/^[a-z-]$/.test(wrong)) || !isCount(n)) return false;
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
function orderedCounts(keys: KeyCounts): KeyCounts {
  return Object.fromEntries(Object.keys(keys).sort().map(key => {
    const { count, firstMiss } = keys[key];
    const timing = key.length === 2 ? cleanTiming(keys[key]) : undefined;
    return [key, { count, firstMiss: Object.fromEntries(Object.entries(firstMiss).sort()), timing }];
  }));
}

export function saveKeyHistory(keys: KeyCounts) {
  if (!Object.keys(keys).length) return true;
  const stored = load(keyHistory);
  const runs: KeyCounts[] = Array.isArray(stored?.runs) ? stored.runs.slice(-19).filter(isKeyCounts) : [];
  runs.push(keys);
  let count = 0;
  let start = runs.length;
  while (start > 0 && (count < 5000 || runs.length - start < 2)) {
    for (const row of Object.values(runs[--start])) count += row.count;
  }
  return store(keyHistory, { runs: runs.slice(start).map(orderedCounts) });
}

export interface EnduranceReport {
  completed: boolean;
  durationMs: number;
  intervals: Counts[];
  previous?: Counts[];
  corrections: ReturnType<typeof corrections>;
  conditionsSaved: boolean;
  storageError: boolean;
}

// The timer may fire late in a background tab. Always use the selected duration
// for a full run, and the actual elapsed time when the player stops early.
export function finishEndurance(
  conditions: Conditions, log: ReturnType<typeof enduranceLog>, elapsedMs?: number,
): EnduranceReport {
  const completed = elapsedMs === undefined;
  const durationMs = elapsedMs ?? conditions.minutes * minuteMs;
  const full = Math.floor(durationMs / minuteMs);
  const tail = log.intervals[full];
  // A judged key and Escape can share the same clock tick at a minute boundary.
  const hasTail = tail && (durationMs % minuteMs > 0 || tail.correct + tail.misses > 0);
  const intervals = log.intervals.slice(0, hasTail ? full + 1 : full);
  const saveRun = completed && intervals.some(row => row.correct + row.misses > 0);
  const history = saveRun ? saveEndurance(conditions, intervals) : undefined;
  const keysSaved = !saveRun || saveKeyHistory(log.keys);
  return {
    completed, durationMs, intervals, previous: history?.previous,
    corrections: corrections(log.keys), conditionsSaved: history?.saved === true,
    storageError: history?.saved === false || !keysSaved,
  };
}
