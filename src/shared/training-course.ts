// This module runs in the Vite loader and tests. Neither the CSV parser nor
// the definition validator is needed in the browser.
import { z } from "zod";
import { splitCsvLine } from "./csv-import.ts";
import { JapaneseTypingEngine } from "./typing-engine.ts";
import { physicalKey } from "./training-keyboard.ts";

const id = z.string().regex(/^[a-z][A-Za-z0-9_-]*$/);
const title = z.string().min(1);
const definition = z.array(z.strictObject({
  title, label: title.optional(), note: title, grade: z.number().int().positive().optional(),
  branch: z.boolean().default(false),
  lessons: z.array(z.strictObject({
    id, title, add: z.string().default(""), japanese: z.boolean().default(false),
    tip: title.optional(), done: title.optional(), startLabel: title.optional(),
  })).min(1),
  exam: z.strictObject({
    id, length: z.number().int().positive().multipleOf(2).max(200),
    threshold: z.number().min(1).max(100), keys: z.string().min(1).optional(),
  }).optional(),
})).min(1);

export interface Prompt {
  target: string;
  reading: string;
  guide: string;
}
const guideFor = (reading: string) => new JapaneseTypingEngine(reading).getDisplayState().remainingRomaji;

export function compileTrainingCourse(input: unknown, csv: string) {
  const stages = definition.parse(input);
  const rows = new Map<string, Prompt[]>();
  const [header, ...lines] = csv.replace(/\r?\n$/, "").split(/\r?\n/);
  if (header !== "lesson_id,target,reading") throw new Error("training.csv:1: 見出しが違います");
  for (const [index, line] of lines.entries()) {
    const { parts, error } = splitCsvLine(line, true);
    const [name, target, reading] = parts;
    if (error || parts.length !== 3 || !name || !target || !/^[ぁ-ゖー]*$/.test(reading))
      throw new Error(`training.csv:${index + 2}: ${error || "課題ID・お題・読みの3列を確認してください"}`);
    const words = rows.get(name) ?? [];
    words.push({ target, reading, guide: reading ? guideFor(reading) : target });
    rows.set(name, words);
  }

  const ids = new Set<string>();
  function register(name: string) {
    if (ids.has(name) || name in Object.prototype) throw new Error(`training.json: 課題IDが重複しています ${name}`);
    ids.add(name);
  }
  let mainKeys = "";
  const grades = new Set<number>();
  const course = stages.map(stage => {
    if (stage.grade) {
      if (grades.has(stage.grade)) throw new Error(`training.json: ${stage.grade}級が重複しています`);
      grades.add(stage.grade);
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
      const words = rows.get(lesson.id);
      if (!words) throw new Error(`training.csv: お題がありません ${lesson.id}`);
      rows.delete(lesson.id);
      for (const { target, reading, guide } of words) {
        const source = `training.csv: ${lesson.id}「${target}」`;
        if (!!reading !== lesson.japanese) throw new Error(source + " の読み欄を確認してください");
        for (const key of guide) {
          if (!keys.includes(key)) throw new Error(`${source} に未習のキー ${JSON.stringify(key)} があります`);
        }
      }
      return { ...lesson, keys, words };
    });
    // Side courses inherit what the learner knows but introduce no prerequisites
    // for the next grade.
    if (!stage.branch) mainKeys = keys;
    let exam;
    if (stage.exam) {
      register(stage.exam.id);
      const pool = stage.exam.keys ?? [...keys].sort().join("");
      if (!stage.grade || [...pool].some(key => !keys.includes(key)) || new Set(pool).size !== pool.length)
        throw new Error(`training.json: ${stage.exam.id} の級と出題キーを確認してください`);
      const right = [...pool].filter(key => physicalKey(key, "jis").right).length;
      if ([right, pool.length - right].some(n => n < 1 || n > stage.exam!.length / 2))
        throw new Error(`training.json: ${stage.exam.id} の打数では左右均等に全キーを出題できません`);
      exam = { ...stage.exam, keys: pool };
    }
    return { ...stage, lessons, exam };
  });
  if (rows.size) throw new Error(`training.csv: 未定義の課題ID ${[...rows.keys()].join(", ")}`);
  return course;
}

export type TrainingCourse = ReturnType<typeof compileTrainingCourse>;

export function checkPublicReadings(course: TrainingCourse, subject: string, words: {id: string; reading: string}[]) {
  const keys = course.flatMap(stage => stage.lessons).filter(item => item.japanese).at(-1)?.keys;
  if (!keys) return;
  for (const word of words) {
    for (const key of guideFor(word.reading)) {
      if (!keys.includes(key)) throw new Error(`${subject} / ${word.id}: 日本語練習までに未習のキー ${key} があります`);
    }
  }
}
