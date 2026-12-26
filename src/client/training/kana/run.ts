import {
  isValidKanaLogs, prepareKanaPack, type GuideKey, type KanaEngine, type KanaProblem,
  type KanaState, type PreparedKanaPrompt, type Stroke,
} from "../../../shared/kana-input-engine";
import { kanaKeys } from "../../../shared/kana-layout";
import { examOrder, guideLocked, nextAttempt, type Attempt, type KanaWord } from "../../../shared/kana-training";
import type { Entry, Preferences, Stamp } from "./progress";

export interface Plan {
  entry: Entry;
  hits: number;
  threshold?: number;
  words: KanaWord[];
  prompts: readonly PreparedKanaPrompt[];
  attempt?: Attempt;
}

const reasons: Record<KanaProblem["reason"], string> = {
  display: "表記の不備", reading: "読みの不備", alternatives: "別読みの不備",
  "source-character": "原文の未対応文字", "unsupported-reading": "読みの未対応文字",
  "invalid-part": "読みの区切りの不備", "primary-mismatch": "読みと区切りの不一致",
  "ambiguous-keys": "打鍵の重複",
};

export function preparePlan(entry: Entry, previous?: Attempt, random = Math.random) {
  const { task } = entry;
  // Preview, visible prompts and scoring share the same snapshot, even
  // if the source word bank is replaced while the round is in progress.
  const words = structuredClone(task.kind === "exam" ? examOrder(task, previous, random) : task.words);
  const pack = prepareKanaPack(words);
  if (!pack.ok) return {
    error: task.id + "　第" + (pack.wordIndex + 1) + "問　検査手順" + pack.step + "　" + reasons[pack.reason],
  };
  if (task.kind === "exam") {
    const count = task.stage <= 5 ? 8 : 6;
    const short = task.roster ? words.findIndex(w => [...w.reading].length !== 5) : -1;
    if (words.length !== count || short >= 0) {
      const index = short >= 0 ? short : Math.min(count, words.length);
      return { error: task.id + "　第" + (index + 1) + "問　検査手順1　お題の数または長さの不備" };
    }
  }
  const plan: Plan = {
    entry, words, prompts: pack.prompts, hits: task.hits,
    threshold: task.kind === "exam" ? task.threshold : undefined,
    attempt: task.kind === "exam" ? nextAttempt(task, words, previous) : undefined,
  };
  return { plan };
}

interface Log {
  index: number;
  correctKeys: number;
  missKeys: number;
  completed: boolean;
}
export interface FirstMiss {
  reading: string;
  kanaIndex: number;
  character: string;
  part: number;
  expected: GuideKey;
}

export function characterPart(state: KanaState) {
  return (kanaKeys(state.reading[state.kanaIndex])?.length === 2 &&
    ["゛", "゜"].includes(state.remaining[0]?.label)) ? 2 : 1;
}

const newLog = (index: number): Log => ({ index, correctKeys: 0, missKeys: 0, completed: false });

// Mutate synchronously in the input callback. A React render is never
// required between the last stroke of one word and the first of the next.
export class KanaRun {
  readonly plan: Plan;
  private engine: KanaEngine;
  private first?: { time: number; hit: boolean };
  private end?: number;
  private interrupted = false;
  private current = 0;
  readonly logs: Log[] = [];
  correct = 0;
  misses = 0;
  guided = false;
  firstMiss?: FirstMiss;
  wrong?: Stroke;
  settings: Preferences;
  started = false;

  constructor(plan: Plan, settings: Preferences) {
    this.plan = plan;
    this.engine = plan.prompts[0].createEngine();
    this.settings = { guide: !guideLocked(this.task) && settings.guide, cheer: settings.cheer };
  }

  get task() { return this.plan.entry.task; }
  get index() { return this.current; }
  get state() { return this.engine.getDisplayState(); }
  get complete() { return this.end !== undefined; }

  pause() {
    if (this.first && !this.complete) this.interrupted = true;
  }

  stroke(stroke: Stroke, nowMs: number) {
    if (this.complete) return "ignored";
    const before = this.state;
    const { kind, completedNow } = this.engine.inputKey(stroke);
    if (kind === "ignored") return kind;
    this.first ??= { time: nowMs, hit: kind === "hit" };
    const log = this.logs[this.index] ??= newLog(this.index);
    if (kind === "miss") {
      this.misses++;
      log.missKeys++;
      this.wrong = stroke;
      this.firstMiss ??= {
        reading: before.reading, kanaIndex: before.kanaIndex, character: before.reading[before.kanaIndex],
        part: characterPart(before), expected: before.remaining[0],
      };
    } else {
      this.correct++;
      log.correctKeys++;
      this.wrong = undefined;
      if (completedNow) {
        log.completed = true;
        const next = this.index + 1;
        if (next === this.plan.prompts.length) this.end = nowMs;
        else {
          this.engine = this.plan.prompts[next].createEngine();
          this.current = next;
        }
      }
    }
    return kind;
  }

  result() {
    const { plan, correct, misses, logs, task, first, end } = this;
    if (!first || end === undefined || correct !== plan.hits || (this.guided && guideLocked(task)) ||
      !Number.isSafeInteger(correct) || !Number.isSafeInteger(misses) || !Number.isSafeInteger(correct + misses) ||
      logs.length !== plan.words.length || logs.length !== plan.prompts.length ||
      !logs.every((log, i) => log?.completed && log.index === i) || !isValidKanaLogs(plan.prompts, logs) ||
      logs.reduce((n, log) => n + log.correctKeys, 0) !== correct ||
      logs.reduce((n, log) => n + log.missKeys, 0) !== misses) return null;
    const stamp: Stamp | undefined = plan.threshold !== undefined && 1000 * correct >= plan.threshold * (correct + misses)
      ? this.guided ? "guided" : "solo" : undefined;
    const elapsed = end - first.time;
    const speed = this.interrupted || !Number.isFinite(elapsed) || elapsed <= 0
      ? null : (correct - Number(first.hit)) * 1000 / elapsed;
    return { accuracy: 100 * correct / (correct + misses), speed, stamp };
  }
}
