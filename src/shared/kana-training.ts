import { kanaKeys, type Stroke } from "./kana-layout.ts";

export const KANA_COURSE = "jis-kana-basic-v1";

export interface KanaWord {
  display: string;
  reading: string;
  alternatives: [];
  // Only the examples immediately following a drill carry an underline.
  movement?: [number, number];
}

interface Task {
  id: string;
  title: string;
  stage: number;
  hits: number;
  words: KanaWord[];
}

export interface Lesson extends Task {
  kind: "lesson";
  revision: number;
}

export interface Exam extends Task {
  kind: "exam";
  threshold: number; // parts per thousand
  roster?: { left: string; right: string; newLeft: string; newRight: string };
}

export type KanaTask = Lesson | Exam;
export interface Stage {
  label: string;
  title: string;
  lessons: Lesson[];
  exam?: Exam;
}
export type Course = Stage[];

export const isDan = (task: KanaTask) => task.stage >= 6;
export const guideLocked = (task: KanaTask) => task.kind === "exam" && isDan(task);
export const sameKey = (a: Stroke, b: Stroke) => a.code === b.code && a.shift === b.shift;

export function strokes(reading: string) {
  return [...reading].flatMap(char => {
    const keys = kanaKeys(char);
    if (!keys) throw new Error("かな入力で打てない文字です " + char);
    return keys;
  });
}

export function reviewTarget(course: Course, exam: Exam, character: string) {
  const stages = isDan(exam) ? [course[exam.stage]] : course.slice(0, exam.stage + 1);
  return stages.flatMap(s => s.lessons).find(lesson =>
    lesson.words.some(w => (!isDan(exam) || w.movement) && w.reading.includes(character)));
}

export function taughtLabels(course: Course, task: KanaTask) {
  const labels = new Set<string>();
  for (const stage of course.slice(0, task.stage + 1)) {
    for (const lesson of stage.lessons) {
      // Earlier material only contributes labels here. Preparation of the
      // selected task reports any unreadable characters with their location.
      for (const word of lesson.words) for (const c of word.reading) {
        for (const key of kanaKeys(c) ?? []) labels.add(key.label);
      }
      if (lesson.id === task.id) return labels;
    }
  }
  return labels;
}

export interface Attempt {
  count: number;
  previous: string | readonly string[]; // 40 unshifted keys or all readings of a fixed bank
}

function shuffle<T>(items: T[], random: () => number) {
  for (let n = items.length; n > 1; n--) {
    const j = Math.floor(random() * n);
    [items[n - 1], items[j]] = [items[j], items[n - 1]];
  }
  return items;
}

function rotate(list: string, start: number, length: number) {
  const offset = start % list.length;
  return (list + list).slice(offset, offset + length);
}

export function gradeHands(exam: Exam, count: number) {
  const { left, right, newLeft, newRight } = exam.roster!;
  switch (exam.stage) {
    case 1: return [left.repeat(5), right.repeat(5)];
    case 2: return [left.repeat(4), right.repeat(4)];
    case 3: return [left + rotate(newLeft, count, 5), right + rotate(newRight, count, 5)];
    case 4: return [left, newRight + rotate(right.slice(0, -newRight.length), count, 9)];
    default: throw new Error(exam.id);
  }
}

export function examOrder(exam: Exam, last: Attempt = { count: 0, previous: "" }, random = Math.random) {
  if (!exam.roster) {
    const words = shuffle([...(exam.words ?? [])], random);
    const first = typeof last.previous === "string" ? last.previous : last.previous[0];
    if (first && words[0]?.reading === first && words[1]) [words[0], words[1]] = [words[1], words[0]];
    return words;
  }
  const [left, right] = gradeHands(exam, last.count);
  let line = "";
  for (let n = 0; n < 32; n++) {
    const attempt = shuffle([...left, ...right], random).join("");
    // Each entry in these rosters maps to a different unshifted code.
    if (attempt !== last.previous && !/(.)\1\1/u.test(attempt)) {
      line = attempt;
      break;
    }
  }
  if (!line) {
    line = [...left].map((c, i) => c + right[i]).join("");
    if (line === last.previous) line = line.slice(1) + line[0];
  }
  // Keep line breaks and a short final question for the preflight check.
  return (line.match(/.{1,5}/gsu) ?? []).map((reading): KanaWord => ({ display: reading, reading, alternatives: [] }));
}

export function nextAttempt(exam: Exam, words: KanaWord[], last?: Attempt): Attempt {
  return {
    count: (last?.count ?? 0) + 1,
    previous: exam.roster ? words.map(w => w.reading).join("") : words.map(w => w.reading),
  };
}
