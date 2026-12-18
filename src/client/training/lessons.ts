import stages from "virtual:training-course";
import { createWordEngine } from "../../shared/word-typing";
import type { Prompt } from "../../shared/training-course";
import { shiftLegend } from "../../shared/training-keyboard";
import { makeExamDraw, makePlan, type Lesson } from "./plan";

export { stages, type Lesson };
export const { activities: lessons, ranked, first } = makePlan(stages);
const draw = makeExamDraw();

export interface Run {
  groups: string[];
  terms?: Prompt[];
  activeReading?: string;
  target: string;
  correct: number;
  misses: number;
  reviewKey: string | null;
  guided: boolean;
  interrupted: boolean;
  start: number | null;
  firstCorrect: boolean;
  end: number;
}

export function begin(id: Lesson, guided: boolean): Run {
  const { exam, practice } = lessons[id];
  const groups = exam ? draw(exam) : practice!.words.map(word => word.guide);
  return { groups, target: groups.join(""), terms: practice?.japanese ? practice.words : undefined,
    correct: 0, misses: 0, reviewKey: null, guided,
    interrupted: false, start: null, firstCorrect: false, end: 0 };
}

export function position(run: Run) {
  let offset = 0;
  const index = run.groups.findIndex(group => {
    if (offset + group.length > run.correct) return true;
    offset += group.length;
    return false;
  });
  return { index, word: run.groups[index], at: run.correct - offset };
}

export function strike(run: Run, key: string, now: number): Run {
  const expected = run.target[run.correct];
  if (!expected) return run;
  let hit = key === expected;
  let groups = run.groups;
  let activeReading = run.activeReading;
  if (run.terms) {
    // Rebuild just the current short word. Accept alternate spellings without
    // mutating the previous React state or changing the next prompt.
    const { index, word, at } = position(run);
    const term = run.terms[index];
    const engine = createWordEngine({ display: term.target, reading: term.reading });
    for (const ch of word.slice(0, at)) engine.inputKey(ch);
    hit = engine.inputKey(key).accepted;
    if (hit) {
      const { typedRomaji, remainingRomaji, reading, isCompleted } = engine.getDisplayState();
      activeReading = isCompleted ? undefined : reading;
      groups = [...groups];
      groups[index] = typedRomaji + remainingRomaji;
    }
  }
  return {
    ...run, activeReading, groups, target: groups === run.groups ? run.target : groups.join(""),
    start: run.start ?? now, end: now,
    firstCorrect: run.start === null ? hit : run.firstCorrect,
    correct: run.correct + Number(hit),
    misses: run.misses + Number(!hit),
    reviewKey: run.reviewKey ?? (hit ? null : expected),
  };
}

export function result(id: Lesson, run: Run) {
  const { exam } = lessons[id];
  const total = run.correct + run.misses;
  const accuracy = total ? 100 * run.correct / total : 0;
  const elapsed = run.end - (run.start ?? run.end);
  const passed = !!exam && run.correct === run.target.length && accuracy >= exam.threshold;
  const speed = exam && elapsed > 0 && !run.interrupted
    ? (run.correct - Number(run.firstCorrect)) * 1000 / elapsed : null;
  return { accuracy, passed, speed };
}

export function classifyKey(e: KeyboardEvent, paused = false) {
  if (e.isComposing || e.key === "Process" || e.keyCode === 229) return paused ? "ignore" : "ime";
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return "ignore";
  if (e.key === "Escape") return "exit";
  if (paused) return "ignore";
  return /^[ -~]$/.test(e.key) ? "type" : "ignore";
}

export function layoutFromShortcut(e: KeyboardEvent) {
  if (e.code !== "Digit2" || !e.shiftKey || classifyKey(e) !== "type") return;
  return (["jis", "us"] as const).find(mode => shiftLegend("2", mode) === e.key);
}
