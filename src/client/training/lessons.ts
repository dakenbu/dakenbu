import stages from "virtual:training-course";
import { createWordEngine } from "../../shared/word-typing";
import type { Prompt } from "../../shared/training-course";
import { passesExam } from "../../shared/training-rank";
import { shiftLegend } from "../../shared/training-keyboard";
import { makeExamDraw, makePlan, type Lesson, type Stage } from "./plan";

export { stages, type Lesson };
export const { activities: lessons, ranked, first } = makePlan(stages);
const draw = makeExamDraw();

export function reviewLesson(stage: Stage, key: string) {
  const hasKey = (lesson: Stage["lessons"][number]) => lesson.words.some(word => word.guide.includes(key));
  const current = stage.dan && stage.lessons.find(hasKey);
  if (current) return current;
  // Never offer a review in a later, possibly locked stage.
  const earlier = stages.slice(0, stages.indexOf(stage) + 1).flatMap(s => s.lessons);
  return earlier.find(item => !item.japanese && hasKey(item)) ?? earlier.find(item => item.add?.includes(key));
}

export interface Run {
  groups: string[];
  terms?: Prompt[];
  caseCorrection?: string;
  lowercaseRomaji: boolean;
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
  const { stage, exam, practice } = lessons[id];
  const { groups, terms } = exam ? draw(exam) : {
    groups: practice!.words.map(word => word.guide), terms: practice?.japanese ? practice.words : undefined,
  };
  return { groups, target: groups.join(""), terms, lowercaseRomaji: !!stage.dan,
    correct: 0, misses: 0, reviewKey: null, guided: !exam?.dan && guided,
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

// Rebuild only the current prompt. ASCII embedded in Japanese is matched
// literally, including Shift and spaces, even after a shorter kana spelling.
function typePrompt(term: Prompt, typed: string, key: string, lowercaseRomaji: boolean) {
  let guide = "";
  let reading = "";
  for (const part of term.parts ?? [term]) {
    if (guide.length > typed.length) {
      guide += part.guide;
      reading += part.reading || part.target;
    } else if (!part.reading) {
      const at = typed.length - guide.length;
      if (at < part.guide.length && part.guide[at] !== key) return;
      guide += part.guide;
      reading += part.target;
    } else {
      const engine = createWordEngine({ display: part.target, reading: part.reading });
      for (let i = guide.length; i < typed.length && !engine.isCompleted(); i++) engine.inputKey(typed[i]);
      if (!engine.isCompleted()) {
        // Check the intended spelling before rejecting an uppercase kana
        // keystroke. The next valid letter can differ from the display (chi/ti).
        if (lowercaseRomaji && /[A-Z]/.test(key)) {
          const lower = key.toLowerCase();
          return engine.inputKey(lower).accepted ? { caseCorrection: lower } : undefined;
        }
        if (!engine.inputKey(key).accepted) return;
      }
      const state = engine.getDisplayState();
      guide += state.typedRomaji + state.remainingRomaji;
      reading += state.reading;
    }
  }
  return { guide, reading };
}

export function strike(run: Run, key: string, now: number): Run {
  const expected = run.target[run.correct];
  if (!expected) return run;
  let hit = key === expected;
  let caseCorrection: string | undefined;
  let groups = run.groups;
  let activeReading = run.activeReading;
  if (run.terms) {
    const { index, word, at } = position(run);
    if (run.terms[index].reading) {
      const updated = typePrompt(run.terms[index], word.slice(0, at), key, run.lowercaseRomaji);
      caseCorrection = updated?.caseCorrection;
      hit = !!updated && !caseCorrection;
      if (updated?.guide !== undefined) {
        activeReading = at + 1 === updated.guide.length ? undefined : updated.reading;
        groups = [...groups];
        groups[index] = updated.guide;
      }
    }
  }
  return {
    ...run, activeReading, groups, caseCorrection, target: groups === run.groups ? run.target : groups.join(""),
    start: run.start ?? now, end: now,
    firstCorrect: run.start === null ? hit : run.firstCorrect,
    correct: run.correct + Number(hit),
    misses: run.misses + Number(!hit),
    reviewKey: run.reviewKey ?? (hit ? null : caseCorrection ?? expected),
  };
}

export function result(id: Lesson, run: Run) {
  const { exam } = lessons[id];
  const total = run.correct + run.misses;
  const accuracy = total ? 100 * run.correct / total : 0;
  const elapsed = run.end - (run.start ?? run.end);
  const passed = !!exam && run.correct === run.target.length && passesExam(exam, run.correct, run.misses, run.guided);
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
