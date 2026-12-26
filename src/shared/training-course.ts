// This module runs in the Vite loader and tests. Neither the CSV parser nor
// the definition validator is needed in the browser.
import { z } from "zod";
import { splitCsvLine } from "./split-csv.ts";
import { JapaneseTypingEngine, keystrokeRanges } from "./typing-engine.ts";
import { readingParts } from "./reading-variants.ts";
import { physicalKey } from "./training-keyboard.ts";
import { danNames, type ExamRule } from "./training-rank.ts";

const id = z.string().regex(/^[a-z][A-Za-z0-9_-]*$/);
const title = z.string().min(1);
const definition = z.array(z.strictObject({
  title, label: title.optional(), note: title, grade: z.number().int().positive().optional(),
  dan: z.number().int().min(1).max(danNames.length).optional(),
  branch: z.boolean().default(false),
  lessons: z.array(z.strictObject({
    id, title, revision: z.number().int().positive().default(1), add: z.string().default(""), japanese: z.boolean().default(false),
    tip: title.optional(), done: title.optional(), startLabel: title.optional(),
  })).min(1),
  exam: z.strictObject({
    id, length: z.number().int().positive().multipleOf(2).max(200).optional(),
    threshold: z.number().min(1).max(100), keys: z.string().min(1).optional(),
  }).optional(),
})).min(1);

export interface PromptPart {
  target: string;
  reading: string;
  guide: string;
}
export interface Prompt extends PromptPart {
  parts?: PromptPart[];
  transition?: string;
}
export type Exam = ExamRule & { keys: string } & (
  | { length: number; words?: never }
  | { words: Prompt[]; length?: never }
);
const guideFor = (reading: string) => new JapaneseTypingEngine(reading).getDisplayState().remainingRomaji;

// Keep embedded ASCII literal. For example, "T = 300 K" retains its case
// and spaces while the surrounding Japanese accepts romaji alternatives.
function makePrompt(target: string, reading: string, line: number): Prompt {
  if (!reading) return { target, reading, guide: target };
  if (!/[ -~]/.test(target) && /^[ぁ-ゖー]+$/.test(reading)) return { target, reading, guide: guideFor(reading) };
  const segments = (value: string) => value.match(/[ -~]+|[^ -~]+/g) ?? [];
  const display = segments(target);
  const readings = segments(reading);
  const invalid = () => new Error(`training.csv:${line}: 英数字・記号はお題と読みで同じ表記にしてください`);
  if (display.length !== readings.length || !/[ぁ-ゖー]/.test(reading)) throw invalid();
  const parts = readings.map((part, i) => {
    const text = display[i];
    if (/^[ぁ-ゖー]+$/.test(part) && !/[ -~]/.test(text)) return { target: text, reading: part, guide: guideFor(part) };
    if (part !== text || !/^[ -~]+$/.test(part)) throw invalid();
    return { target: text, reading: "", guide: text };
  });
  return { target, reading, guide: parts.map(p => p.guide).join(""), parts };
}

// The practice input consumes only the original prompts. Store a cue on the
// outgoing prompt when the two adjacent keys straddle a prompt boundary.
function markTransitions(id: string, add: string, words: Prompt[]) {
  const prompts = words.map(word => word.guide);
  const fail = (message: string) => new Error(`training.csv: ${id} の${message}`);
  for (const key of add) {
    // P alternates with L. Its own home key is introduced in grade 1.
    const home = key === "p" ? "l" : physicalKey(key, "jis").home;
    const out = home + key, back = key + home;
    const drill = out + out + home;
    const rounds = prompts.flatMap((p, i) => p === drill ? [i] : []);
    if (rounds.length !== 2 || rounds[0] !== prompts.findIndex(p => p.includes(key)))
      throw fail(`${key} を導入する2往復の並びを確認してください`);
    for (const i of rounds) {
      const term = prompts[i + 1];
      if (!term || term === drill) throw fail(`${drill} の次に単語を置いてください`);
      if (term.includes(out) || term.includes(back)) continue;
      if (term.startsWith(key)) words[i].transition = out;
      else if (term.endsWith(key) && prompts[i + 2]?.startsWith(home)) words[i + 1].transition = back;
      else throw fail(`${drill} と ${term} の指の動きがつながりません`);
    }
  }
}

// Practice and exams both select alternate readings from the displayed
// text. Split mixed prompts first, just as the typing screen does.
export function promptReadings(word: Prompt) {
  return (word.parts ?? [word]).flatMap(({ target, reading }) => reading
    ? readingParts({ display: target, reading }).map(part => part.readings) : [[target]]);
}

function examCounts(words: Prompt[]) {
  // Each prompt ends independently (a final ん cannot borrow the next
  // prompt's first consonant). Shuffling does not affect the possible sums.
  return keystrokeRanges(words.flatMap(promptReadings));
}

export function compileTrainingCourse(input: unknown, csv: string) {
  const stages = definition.parse(input);
  const rows = new Map<string, Prompt[]>();
  const [header, ...lines] = csv.replace(/\r?\n$/, "").split(/\r?\n/);
  if (header !== "lesson_id,target,reading") throw new Error("training.csv:1: 見出しが違います");
  for (const [index, line] of lines.entries()) {
    const { parts, error } = splitCsvLine(line, true);
    const [name, target, reading] = parts;
    if (error || parts.length !== 3 || !name || !target || !/^[ぁ-ゖー -~]*$/.test(reading))
      throw new Error(`training.csv:${index + 2}: ${error || "課題ID・お題・読みの3列を確認してください"}`);
    const words = rows.get(name) ?? [];
    words.push(makePrompt(target, reading, index + 2));
    rows.set(name, words);
  }

  const ids = new Set<string>();
  function register(name: string) {
    if (ids.has(name) || name in Object.prototype) throw new Error(`training.json: 課題IDが重複しています ${name}`);
    ids.add(name);
  }
  function takeWords(name: string, keys: string, japanese?: boolean) {
    const words = rows.get(name);
    if (!words) throw new Error(`training.csv: お題がありません ${name}`);
    rows.delete(name);
    for (const { target, reading, guide } of words) {
      const source = `training.csv: ${name}「${target}」`;
      if (japanese !== undefined && !!reading !== japanese) throw new Error(source + " の読み欄を確認してください");
      for (const key of guide) {
        if (!keys.includes(key)) throw new Error(`${source} に未習のキー ${JSON.stringify(key)} があります`);
      }
    }
    return words;
  }
  let mainKeys = "";
  const grades = new Set<number>();
  let previousExam: Exam | undefined;
  const course = stages.map(stage => {
    if (stage.grade) {
      if (grades.has(stage.grade)) throw new Error(`training.json: ${stage.grade}級が重複しています`);
      if (previousExam?.dan || stage.dan) throw new Error("training.json: 級は段位の前に指定してください");
      grades.add(stage.grade);
    }
    if (stage.dan) {
      const followsRank = stage.dan === 1 ? previousExam?.grade === 1 : previousExam?.dan === stage.dan - 1;
      if (stage.branch || !stage.exam || !followsRank)
        throw new Error("training.json: 1級の後に初段から順に力だめしを指定してください");
    }
    let keys = mainKeys;
    const lessons = stage.lessons.map(lesson => {
      register(lesson.id);
      for (const key of lesson.add) {
        if (keys.includes(key)) throw new Error(`training.json: ${lesson.id} で ${key} を重複して導入しています`);
        physicalKey(key, "jis");
        physicalKey(key, "us");
        keys += key;
      }
      const words = takeWords(lesson.id, keys, lesson.japanese);
      // The learner types across word boundaries, including in review lessons.
      const movementPractice = [4, 3, 2].includes(stage.grade ?? 0) && lesson.revision >= 2;
      if (movementPractice && /([a-z])([a-z])\1\2\1\2\1/.test(words.map(w => w.guide).join("")))
        throw new Error(`training.csv: ${lesson.id} の3往復の連続を避けてください`);
      // Edition 2 introduced these drills. A later edition can also be
      // based on the original one-trip prompts after a rollback.
      const pairedDrills = !!lesson.add && movementPractice &&
        (lesson.revision === 2 || words.some(w => /^([a-z])([a-z])\1\2\1$/.test(w.guide)));
      if (pairedDrills) markTransitions(lesson.id, lesson.add, words);
      return { ...lesson, keys, words, pairedDrills };
    });
    // Side courses inherit what the learner knows but introduce no prerequisites
    // for the next grade.
    if (!stage.branch) mainKeys = keys;
    let exam: Exam | undefined;
    if (stage.exam) {
      const { id, threshold, length } = stage.exam;
      const rule = { id, threshold, branch: stage.branch };
      register(id);
      if (stage.dan) {
        if (length || stage.exam.keys) throw new Error(`training.json: ${id} のお題はCSVで指定してください`);
        const words = takeWords(id, keys);
        if (words.length < 2 || new Set(words.map(w => w.target)).size !== words.length)
          throw new Error(`training.csv: ${id} は重複のない2問以上が必要です`);
        exam = { ...rule, dan: stage.dan, words, keys, counts: examCounts(words) };
      } else {
        const pool = stage.exam.keys ?? [...keys].sort().join("");
        if (!stage.grade || !length || [...pool].some(key => !keys.includes(key)) || new Set(pool).size !== pool.length)
          throw new Error(`training.json: ${id} の級・打数・出題キーを確認してください`);
        const right = [...pool].filter(key => physicalKey(key, "jis").right).length;
        if ([right, pool.length - right].some(n => n < 1 || n > length / 2))
          throw new Error(`training.json: ${id} の打数では左右均等に全キーを出題できません`);
        exam = { ...rule, grade: stage.grade, length, keys: pool, counts: [{ min: length, max: length }] };
      }
    }
    if (exam && !stage.branch) previousExam = exam;
    return { ...stage, lessons, exam };
  });
  if (rows.size) throw new Error(`training.csv: 未定義の課題ID ${[...rows.keys()].join(", ")}`);
  return course;
}

export type TrainingCourse = ReturnType<typeof compileTrainingCourse>;

export function checkPublicReadings(course: TrainingCourse, subject: string, words: {id: string; reading: string}[]) {
  const keys = course.filter(stage => !stage.dan).flatMap(stage => stage.lessons).filter(item => item.japanese).at(-1)?.keys;
  if (!keys) return;
  for (const word of words) {
    for (const key of guideFor(word.reading)) {
      if (!keys.includes(key)) throw new Error(`${subject} / ${word.id}: 日本語練習までに未習のキー ${key} があります`);
    }
  }
}
