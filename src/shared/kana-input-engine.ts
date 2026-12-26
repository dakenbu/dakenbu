import { isKanaCode, kanaKeys, type GuideKey, type Stroke } from "./kana-layout.ts";
import { kanaReadingParts, type ReadingPrompt } from "./reading-variants.ts";
import { normalizeReading } from "./typing-engine.ts";
import type { WordPlayLog } from "./types";

export type { GuideKey, Stroke } from "./kana-layout";
export const KANA_INPUT_VERSION = "jis-kana-v1";

export type KanaState = Readonly<{
  reading: string;
  kanaIndex: number;
  typed: readonly GuideKey[];
  remaining: readonly GuideKey[];
  choices: readonly Stroke[];
  isCompleted: boolean;
}>;

export interface KanaJudgment {
  kind: "hit" | "miss" | "ignored";
  completedNow: boolean;
  state: KanaState;
}

export interface KanaEngine {
  inputKey(stroke: Stroke): KanaJudgment;
  getDisplayState(): KanaState;
  isCompleted(): boolean;
}

export interface PreparedKanaPrompt {
  readonly version: typeof KANA_INPUT_VERSION;
  readonly display: string;
  readonly completionCounts: readonly number[];
  createEngine(): KanaEngine;
}

export type KanaProblem = {
  ok: false;
  step: 1 | 2 | 3 | 5 | 6;
  reason: "display" | "alternatives" | "reading" | "source-character" | "unsupported-reading" |
    "invalid-part" | "primary-mismatch" | "ambiguous-keys";
  /** 0 for the main reading, 1 for the first alternative, etc. */
  readingIndex?: number;
  partIndex?: number;
};

interface Candidate {
  reading: string;
  keys: GuideKey[];
  // Number of completed characters after each prefix of the physical keys.
  progress: number[];
}

function expand(reading: string): Candidate {
  const keys: GuideKey[] = [];
  const progress = [0];
  for (let i = 0; i < reading.length; i++) {
    const strokes = kanaKeys(reading[i])!;
    keys.push(...strokes);
    if (strokes.length === 2) progress.push(i);
    progress.push(i + 1);
  }
  return { reading, keys, progress };
}

function sameKey(a: Stroke, b: Stroke) {
  return a.code === b.code && a.shift === b.shift;
}

function isPrefix(a: Candidate, b: Candidate) {
  return a.keys.length <= b.keys.length && a.keys.every((key, i) => sameKey(key, b.keys[i]));
}

// Only combine lengths. Independent dictionary choices must never multiply
// the number of candidate strings we prepare.
function completionCounts(parts: Candidate[][]) {
  let counts = new Set([0]);
  for (const part of parts) {
    const next = new Set<number>();
    for (const count of counts) {
      for (const candidate of part) next.add(count + candidate.keys.length);
    }
    counts = next;
  }
  return Object.freeze([...counts].sort((a, b) => a - b));
}

const invalidSource = /[^\u0020-\u007e\u3000、。「」・ー\u3041-\u3096\u3099-\u309a\u30a1-\u30f6\uff01-\uff5e\uff61-\uff9f]/u;

function supported(reading: string) {
  return reading.length > 0 && [...reading].every(ch => kanaKeys(ch) !== undefined);
}

// Run each validation step across ALL readings before starting the next.
// For example a disallowed raw ① must not become an accepted 1 via NFKC.
export function prepareKanaPrompt(prompt: ReadingPrompt): KanaProblem | { ok: true; prompt: PreparedKanaPrompt } {
  if (!prompt || typeof prompt.display !== "string" || prompt.display.length > 256 || !prompt.display.trim()) {
    return { ok: false, step: 1, reason: "display" };
  }
  const { display, reading, alternatives } = prompt;
  if (alternatives !== undefined && (!Array.isArray(alternatives) || alternatives.length > 16)) {
    return { ok: false, step: 1, reason: "alternatives" };
  }
  const raw = [reading, ...(alternatives ?? [])];
  for (const [readingIndex, value] of raw.entries()) {
    if (typeof value !== "string" || !value.length || value.length > 256) {
      return { ok: false, step: 1, reason: "reading", readingIndex };
    }
  }
  for (const [readingIndex, value] of raw.entries()) {
    if (invalidSource.test(value)) return { ok: false, step: 2, reason: "source-character", readingIndex };
  }
  const normalized = raw.map(value => normalizeReading(value.normalize("NFKC")).toLowerCase());
  for (const [readingIndex, value] of normalized.entries()) {
    if (!supported(value)) return { ok: false, step: 3, reason: "unsupported-reading", readingIndex };
  }

  const readings = alternatives === undefined ? kanaReadingParts(display, normalized[0]) : [normalized];
  const sections = readings.map(section => [...new Set(section)]);
  for (const [partIndex, section] of sections.entries()) {
    if (!section.length || !section.every(supported)) return { ok: false, step: 5, reason: "invalid-part", partIndex };
  }
  if (!sections.length || sections.map(section => section[0]).join("") !== normalized[0]) {
    return { ok: false, step: 5, reason: "primary-mismatch" };
  }
  const parts = sections.map(section => section.map(expand));
  for (const [partIndex, part] of parts.entries()) {
    if (part.some(a => part.some(b => a !== b && isPrefix(a, b)))) {
      return { ok: false, step: 6, reason: "ambiguous-keys", partIndex };
    }
  }
  return {
    ok: true,
    prompt: Object.freeze({
      version: KANA_INPUT_VERSION, display, completionCounts: completionCounts(parts),
      createEngine: () => createKanaEngine(parts),
    }),
  };
}

export function prepareKanaPack(words: readonly ReadingPrompt[]):
  (KanaProblem & { wordIndex: number }) | { ok: true; prompts: readonly PreparedKanaPrompt[] } {
  const prompts: PreparedKanaPrompt[] = [];
  for (const [wordIndex, word] of words.entries()) {
    const result = prepareKanaPrompt(word);
    if (!result.ok) return { ...result, wordIndex };
    prompts.push(result.prompt);
  }
  return { ok: true, prompts: Object.freeze(prompts) };
}

function createKanaEngine(parts: Candidate[][]): KanaEngine {
  const guide = parts.map(part => part[0]);
  let partIndex = 0;
  let active = parts[0];
  let offset = 0;
  let hits = 0;
  let finishedChars = 0;

  function snapshot(): KanaState {
    const choices: Stroke[] = [];
    for (const candidate of active) {
      const { code, shift } = candidate.keys[offset];
      if (!choices.some(key => key.code === code && key.shift === shift)) {
        choices.push(Object.freeze({ code, shift }));
      }
    }
    // A shared prefix may have different labels and character boundaries
    // in the surviving reading. Re-split that guide at the same hit count.
    const keys = guide.flatMap(candidate => candidate.keys);
    return Object.freeze({
      reading: guide.map(candidate => candidate.reading).join(""),
      kanaIndex: finishedChars + (active[0]?.progress[offset] ?? 0),
      typed: Object.freeze(keys.slice(0, hits)),
      remaining: Object.freeze(keys.slice(hits)),
      choices: Object.freeze(choices),
      isCompleted: partIndex === parts.length,
    });
  }

  let state = snapshot();
  return {
    getDisplayState: () => state,
    isCompleted: () => state.isCompleted,
    inputKey(stroke) {
      if (state.isCompleted || !stroke || typeof stroke !== "object" || Array.isArray(stroke) ||
        typeof stroke.shift !== "boolean" || !isKanaCode(stroke.code)) {
        return { kind: "ignored", completedNow: false, state };
      }
      const matched = active.filter(candidate => sameKey(candidate.keys[offset], stroke));
      if (!matched.length) return { kind: "miss", completedNow: false, state };

      hits++;
      offset++;
      const selected = matched[0];
      guide[partIndex] = selected;
      // Preparation excludes prefix collisions. If one candidate ends here
      // it is the only survivor and this stroke cannot enter the next part.
      if (offset === selected.keys.length) {
        finishedChars += selected.reading.length;
        partIndex++;
        active = parts[partIndex] ?? [];
        offset = 0;
      } else {
        active = matched;
      }
      state = snapshot();
      return { kind: "hit", completedNow: state.isCompleted, state };
    },
  };
}

type KanaLog = Pick<WordPlayLog, "correctKeys" | "missKeys" | "completed">;

export function isValidKanaKeyCount(prompt: PreparedKanaPrompt, log: Pick<KanaLog, "correctKeys" | "completed">) {
  if (!log || typeof log.completed !== "boolean" || !Number.isSafeInteger(log.correctKeys) || log.correctKeys < 0) return false;
  const counts = prompt.completionCounts;
  return log.completed ? counts.includes(log.correctKeys) : log.correctKeys < counts[counts.length - 1];
}

// The caller supplies the actual play order, including any repeated words.
// Only a final, attempted word may be incomplete. This checks counts, not identity or timing.
export function isValidKanaLogs(order: readonly PreparedKanaPrompt[], logs: readonly KanaLog[]) {
  if (!Array.isArray(order) || !Array.isArray(logs) || logs.length > order.length) return false;
  for (const [index, log] of logs.entries()) {
    if (!order[index] || !isValidKanaKeyCount(order[index], log) || !Number.isSafeInteger(log.missKeys) || log.missKeys < 0) {
      return false;
    }
    if (!log.completed && (index !== logs.length - 1 || (log.correctKeys === 0 && log.missKeys === 0))) return false;
  }
  return true;
}
