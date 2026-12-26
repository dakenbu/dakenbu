import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { KANA_INPUT_VERSION } from "../src/shared/kana-input-engine.ts";
import { kanaLayout } from "../src/shared/kana-layout.ts";
import { KANA_COURSE, gradeHands, strokes, type Course, type Lesson } from "../src/shared/kana-training.ts";
import { physicalPosition } from "../src/shared/training-keyboard.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const edition = z.strictObject({
  revision: z.number().int().positive(), input: digest, caption: digest, reason: z.string().trim().min(1),
});
const record = z.strictObject({
  id: z.string(), stage: z.number().int().nonnegative(), editions: z.array(edition).min(1).max(2),
});
const schema = z.strictObject({ rules: digest, lessons: z.array(record) });
type Ledger = z.infer<typeof schema>;

function rules(course: Course) {
  // Track the lesson and order in which each new position is taught.
  // Inserting drills on familiar keys is still an ordinary revision.
  const taught = new Set<string>();
  const firstLesson = new Map<string, string>();
  // A familiar key may acquire a different reading, e.g. an ASCII letter
  // in a mixed exercise. Also track voiced syllables expanded to two keys.
  const readings = new Set(kanaLayout.flatMap(([, ...labels]) => labels).filter(c => c && c !== "゛" && c !== "゜"));
  const introductions: string[][] = [];
  for (const { lessons } of course) for (const lesson of lessons) {
    for (const w of lesson.words) {
      for (const char of w.reading) {
        readings.add(char);
        if (!firstLesson.has(char)) firstLesson.set(char, lesson.id);
      }
      for (const key of strokes(w.reading)) {
        const position = key.code + (key.shift ? "+Shift" : "");
        if (!taught.has(position)) introductions.push([lesson.id, position]);
        taught.add(position);
      }
    }
  }
  const exams = course.map(({ label, exam }) => {
    for (const w of exam?.words ?? []) for (const char of w.reading) readings.add(char);
    const period = exam?.stage === 4 ? 15 : exam?.stage === 3 ? 10 : 1;
    const hands = exam?.roster ? Array.from({ length: period }, (_, n) => gradeHands(exam, n)) : null;
    return [label, exam, hands];
  });
  const mapping = [...readings].sort().map(c => [c, firstLesson.get(c), strokes(c).map(k => [k.code, k.shift])]);
  return [KANA_COURSE, KANA_INPUT_VERSION, mapping, introductions, exams];
}

export function kanaVersion(course: Course) {
  return hash([rules(course), course.map(s => s.lessons.map(l => [l.id, l.revision]))]);
}

function snapshot(lesson: Lesson) {
  const input = lesson.words.map(w => [w.reading, w.movement, strokes(w.reading).map(k => {
    const { right, home } = physicalPosition(k.code);
    return [k.code, k.shift, right, home];
  })]);
  return {
    revision: lesson.revision, input: hash(input),
    caption: hash([lesson.title, lesson.words.map(w => w.display)]),
  };
}

// Verify the source archive without a Git checkout. CI also compares the
// ledger with the last published tree to catch a rewritten history.
export function parseKanaLedger(data: unknown) {
  const book = schema.parse(data);
  const ids = new Set<string>();
  for (const { id, editions } of book.lessons) {
    const last = editions.at(-1)!;
    const previous = editions.length === 2 ? editions[0] : null;
    if (ids.has(id) || (previous ? previous.revision + 1 !== last.revision || previous.input === last.input : last.revision !== 1)) {
      throw new Error(id + "　かなの台帳のIDと版を確認してください");
    }
    ids.add(id);
  }
  return book;
}

export function checkKanaRevisions(course: Course, data: unknown) {
  const book = parseKanaLedger(data);
  const tasks = course.flatMap(s => s.lessons);
  if (hash(rules(course)) !== book.rules || tasks.length !== book.lessons.length) throw new Error("かなの台帳と教材が一致しません");
  for (const [i, entry] of book.lessons.entries()) {
    const lesson = tasks[i];
    const { reason: _, ...latest } = entry.editions.at(-1)!;
    if (lesson.id !== entry.id || lesson.stage !== entry.stage || !isDeepStrictEqual(snapshot(lesson), latest)) {
      throw new Error(lesson.id + "　かなの台帳、改訂理由と版を確認してください");
    }
  }
  return book;
}

export function proposeKanaLedger(course: Course, old: Ledger | null, reason: string): Ledger {
  const rulesDigest = hash(rules(course));
  if (old && old.rules !== rulesDigest) throw new Error("試験や規則の変更には進捗の引き継ぎ仕様が必要です");
  const entries = old?.lessons ?? [];
  const byId = new Map(entries.map(r => [r.id, r]));
  let index = 0;
  const lessons = course.flatMap(s => s.lessons).map(lesson => {
    const { id, stage } = lesson;
    const prev = byId.get(id);
    if (prev && (entries[index++] !== prev || prev.stage !== stage)) throw new Error(id + "　順序か段階が変わりました");
    const editions = prev?.editions.slice() ?? [];
    const value = snapshot(lesson);
    const last = editions.at(-1);
    const same = last && last.input === value.input;
    const revision = (last?.revision ?? 0) + (same ? 0 : 1);
    if (revision !== lesson.revision) throw new Error(id + "　必要な版は " + revision);
    if (same && last.caption === value.caption) return prev!;
    if (prev && reason.trim() === "初版") throw new Error(id + "　改訂の理由を記入してください");
    if (same) editions.pop();
    editions.push({ ...value, reason });
    return { id, stage, editions: editions.slice(-2) };
  });
  if (index !== entries.length) throw new Error("既存の課題を削除できません");
  return checkKanaRevisions(course, { rules: rulesDigest, lessons });
}

export function checkKanaPublication(course: Course, book: Ledger, previous: Ledger | null) {
  const expected = proposeKanaLedger(course, previous, "今回の変更");
  const old = new Map(previous?.lessons.map(e => [e.id, e]));
  for (const [i, lesson] of expected.lessons.entries()) {
    const last = lesson.editions.at(-1)!;
    const previousLesson = old.get(lesson.id);
    if (!isDeepStrictEqual(lesson, previousLesson)) {
      last.reason = book.lessons[i].editions.at(-1)!.reason;
      if (previousLesson && last.reason === "初版") throw new Error(lesson.id + "　改訂の理由を記入してください");
    }
  }
  if (!isDeepStrictEqual(expected, book)) throw new Error("かなの版の履歴が違います");
}
