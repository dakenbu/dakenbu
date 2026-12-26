// Build-time checks for the JIS course. Neither the schema nor the ledger
// belongs in the browser, and the worker only receives the version string.
import { z } from "zod";
import { prepareKanaPack } from "../src/shared/kana-input-engine.ts";
import { kanaLayout } from "../src/shared/kana-layout.ts";
import { physicalPosition } from "../src/shared/training-keyboard.ts";
import { normalizeReading } from "../src/shared/typing-engine.ts";
import {
  gradeHands, sameKey, strokes, type Course, type Exam, type KanaWord, type Lesson, type Stage,
} from "../src/shared/kana-training.ts";

const id = z.string().regex(/^jk-[a-z0-9-]+$/);
const title = z.string().trim().min(1);
const positive = z.number().int().positive();
// A non-ASCII symbol, number or invisible separator must never disappear
// into the Japanese text when comparing the literal parts of an example.
const text = z.string().min(1).refine(v => v === v.trim() && !v.includes("  ") &&
  !/(?![0-9])\p{Number}/u.test(v) &&
  /^[ -~\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー、。「」・]+$/u.test(v));
const example = z.union([text, z.tuple([text, text])]);
const move = z.strictObject({ keys: z.string().length(2), examples: z.tuple([example, example]) });
const lesson = z.strictObject({
  id, revision: positive, title, hits: positive, words: z.array(example).min(1).optional(),
  moves: z.tuple([move, move]).optional(), finish: z.tuple([example, example]).optional(),
});
const exam = z.strictObject({
  id, hits: positive, threshold: positive.max(1000),
  left: text.optional(), right: text.optional(), words: z.array(example).optional(),
});
const source = z.array(z.strictObject({ label: title, title, lessons: z.array(lesson).min(1), exam: exam.optional() })).length(11);
const labels = ["仮入部", "5級", "4級", "3級", "2級", "1級", "初段", "二段", "三段", "四段", "五段"];
const targets = [8, 20, 41, 40, 40, 30, 59, 70, 75, 69, 73];
// Extra drills on familiar positions may be inserted between introductions.
const introductions = new Map([
  ["jk-trial", "はま"], ["jk-g5-middle", "しの"], ["jk-g5-ring", "とり"], ["jk-g5-little", "ちれ"],
  ["jk-g1-ga", "がぎぐげご"], ["jk-g1-za", "ざじずぜぞ"], ["jk-g1-da", "だぢづでど"],
  ["jk-g1-ba", "ばびぶべぼ"], ["jk-g1-pa", "ぱぴぷぺぽ"], ["jk-g1-soku", "っ"],
  ["jk-g1-small-y", "ゃゅょ"], ["jk-g1-small-ai", "ぁぃぅ"], ["jk-g1-small-eo", "ぇぉゔ"],
  ["jk-g1-particle", "を"], ["jk-g1-stop", "、。"], ["jk-g1-quote", "「」・"],
]);
const basic = new Set(kanaLayout.map(([, kana]) => kana).filter(c => c && c !== "゛" && c !== "゜"));

function requireRule(ok: unknown, where: string, message: string): asserts ok {
  if (!ok) throw new Error(where + "　" + message);
}

function word(item: z.infer<typeof example>): KanaWord {
  const [display, reading] = typeof item === "string" ? [item, item] : item;
  // Preserve each boundary, including the kana on both sides of a space.
  // Kanji readings themselves are reviewed with the lesson.
  const parts = (s: string) => normalizeReading(s).toLowerCase().split(/([ -~、。「」・]+)/u);
  const shown = parts(display), spoken = parts(reading);
  const matches = shown.length === spoken.length && shown.every((part, i) => {
    if (!/\p{Script=Han}/u.test(part)) return spoken[i] === part;
    // Each run of kanji needs at least one character. Match every
    // intervening kana string in order without regex backtracking.
    const [start, ...rest] = part.split(/\p{Script=Han}+/u);
    const end = rest.pop()!;
    const reading = spoken[i];
    if (!reading.startsWith(start) || !reading.endsWith(end)) return false;
    let cursor = start.length;
    for (const kana of rest) {
      const at = reading.indexOf(kana, cursor + 1);
      if (at < 0) return false;
      cursor = at + kana.length;
    }
    return cursor < reading.length - end.length;
  });
  requireRule(matches, display, "英数字・空白・記号の相違");
  return { display, reading, alternatives: [] };
}

function checkKeys(where: string, words: KanaWord[], allowed: Set<string>) {
  for (const w of words) {
    for (const char of w.reading) requireRule(allowed.has(char), where, "未習の文字 " + char + " " + w.reading);
  }
}

function checkPack(where: string, words: KanaWord[], hits: number) {
  const pack = prepareKanaPack(words);
  if (!pack.ok) throw new Error([where, pack.wordIndex + 1, pack.step, pack.reason].join(" "));
  const keys = words.flatMap(w => strokes(w.reading));
  requireRule(keys.length === hits && pack.prompts.every((p, i) =>
    p.completionCounts.length === 1 && p.completionCounts[0] === strokes(words[i].reading).length),
  where, "正打数が違います");
  return keys;
}

function movements(src: z.infer<typeof lesson>, dan: boolean, allowed: Set<string>) {
  const { id, moves, finish } = src;
  requireRule(moves && !src.words && !!finish !== dan, id, "運指の課題構成");
  const words: KanaWord[] = [];
  const pairs = new Set<string>();
  let sameFinger = false;
  const examples: KanaWord[] = [];
  const review = !dan && moves.every(m => allowed.has(m.keys[1]));
  for (const { keys, examples: items } of moves) {
    const [a, b, extra] = strokes(keys);
    requireRule(keys[0] !== " " && !extra && a.code !== b.code, id, "2位置の組 " + keys);
    pairs.add([a.code, b.code].sort().join("-"));
    if (dan) {
      let both = true;
      for (const layout of ["jis", "us"] as const) {
        const first = physicalPosition(a.code, layout);
        const last = physicalPosition(b.code, layout);
        requireRule(first.key !== last.key, id, "同じ位置 " + keys);
        if (first.home !== last.home) both = false;
      }
      if (both) sameFinger = true;
    } else {
      const first = physicalPosition(a.code);
      const last = physicalPosition(b.code);
      requireRule(first.key === last.home && !a.shift && !b.shift && allowed.has(keys[0]) &&
        basic.has(keys[1]) && allowed.has(keys[1]) === review,
        id, "初出・ホーム位置・担当指 " + keys);
      allowed.add(keys[1]);
    }
    const drill = word(keys + keys + keys[0]);
    for (const item of items) {
      const w = word(item);
      checkKeys(id, [drill, w], allowed);
      const sequence = strokes(w.reading);
      const start = sequence.findIndex((k, i) => i + 1 < sequence.length && (
        (sameKey(k, a) && sameKey(sequence[i + 1], b)) || (sameKey(k, b) && sameKey(sequence[i + 1], a))
      ));
      requireRule(start >= 0, id, "例題に指定の2打がない " + keys + " " + w.reading);
      words.push(drill, { ...w, movement: [start, start + 1] });
      examples.push(w);
    }
  }
  requireRule(pairs.size === 2 && (!dan || sameFinger), id, "2組の運指・同指の往復");
  if (!dan && !review) requireRule(src.title === moves.map(m => "「" + m.keys[1] + "」").join("と"), id, "初出の2位置と題名");
  requireRule(new Set(examples.map(w => w.reading)).size === 4 &&
    new Set(examples.map(w => w.display)).size === 4, id, "例題の重複");
  if (finish) {
    const ending = finish.map(word);
    requireRule(ending.some(line => moves.every(m => line.reading.includes(m.keys[1]))), id, "仕上げの2位置");
    words.push(...ending);
  }
  return words;
}

export function fingerRuns(words: KanaWord[]) {
  const codes = words.flatMap(w => strokes(w.reading).map(k => k.code));
  let alternating = 0, repeated = 0, little = 0, alt = 0, run = 0, previous = "";
  for (const [i, code] of codes.entries()) {
    const finger = physicalPosition(code).home;
    run = finger === previous ? run + 1 : 1;
    previous = finger;
    repeated = Math.max(repeated, run);
    if (finger === ";") little = Math.max(little, run);
    alt = i === 0 || code === codes[i - 1] ? 1 : code === codes[i - 2] ? alt + 1 : 2;
    alternating = Math.max(alternating, alt);
  }
  return { alternating, repeated, little };
}

function checkRoster(task: Exam, taught: Set<string>) {
  if (task.stage === 4) requireRule(taught.size === 46 && basic.size === 46 &&
    [...basic].every(c => taught.has(c)), task.id, "Shiftなしのかな46文字");
  const { left, right } = task.roster!;
  const all = strokes(left + right);
  const n = [0, 4, 5, 15, 20][task.stage];
  requireRule(left.length === n && right.length === (task.stage === 4 ? 26 : n) &&
    all.length === taught.size && new Set(all.map(k => k.code)).size === all.length &&
    [...taught].every(c => (left + right).includes(c)), task.id, "名簿の範囲");
  for (const [i, key] of all.entries()) {
    requireRule(!key.shift && physicalPosition(key.code).right === (i >= n), task.id, "名簿の左右");
  }
  const hands = gradeHands(task, 0);
  requireRule(hands.every(h => h.length === 20) && task.hits === 40, task.id, "左右20打");
}

export function compileKanaTraining(input: unknown): Course {
  const stages = source.parse(input);
  const ids = new Set<string>();
  const taught = new Set<string>();
  let left = "", right = "";
  const unique = (value: string) => {
    requireRule(!ids.has(value), value, "IDの重複");
    ids.add(value);
  };
  const course = stages.map(({ label, title, lessons, exam }, stage): Stage => {
    const dan = stage >= 6;
    const roster = stage > 0 && stage < 5;
    const moving = dan || (stage >= 2 && stage <= 4);
    const prefix = stage === 0 ? "jk-trial" : "jk-" + (dan ? "d" + (stage - 5) : "g" + (6 - stage)) + "-";
    requireRule(label === labels[stage] && !!exam === (stage > 0), label, "段階・力だめし");
    if (stage === 9) for (const c of "0123456789 .gm") taught.add(c);
    if (stage === 10) for (const c of "acdfipsv") taught.add(c);
    const tasks = lessons.map((src): Lesson => {
      const { id, title, revision, hits } = src;
      unique(id);
      requireRule(stage === 0 ? id === prefix && hits === 8 : id.startsWith(prefix) &&
        20 * Math.abs(hits - targets[stage]) <= targets[stage], id, "段階・基準打数");
      const introduced = introductions.get(id) ?? "";
      for (const char of introduced) taught.add(char);
      if (!moving) requireRule(src.words && !src.moves && !src.finish, id, "通常課題の構成");
      const words = moving ? movements(src, dan, taught) : src.words!.map(word);
      checkKeys(id, words, taught);
      checkPack(id, words, hits);
      requireRule([...introduced].every(c => words.some(w => w.reading.includes(c))), id, "新しい文字の不足");
      const { alternating, repeated, little } = fingerRuns(words);
      requireRule(!moving || alternating <= (dan ? 5 : 6), id, "交互打ち " + alternating);
      requireRule(repeated <= 7 && little <= 5, id, "同指の連続 " + repeated + "/" + little);
      return { kind: "lesson", stage, id, title, revision, hits, words };
    });
    const result: Stage = { label, title, lessons: tasks };
    if (!exam) return result;
    if (stage === 5) requireRule(taught.size === 87, label, "87文字の不足");
    const { id, threshold, hits } = exam;
    unique(id);
    requireRule(id === prefix + "exam", id, "力だめしのID");
    const task: Exam = { kind: "exam", stage, id, title: "力だめし", threshold, hits, words: [] };
    if (roster) {
      requireRule(exam.left && exam.right && !exam.words, id, "名簿");
      left += exam.left;
      right += exam.right;
      task.roster = { left, right, newLeft: exam.left, newRight: exam.right };
      checkRoster(task, taught);
    } else {
      requireRule(!exam.left && !exam.right && exam.words?.length === (dan ? 6 : 8), id, "出題数");
      const words = exam.words.map(word);
      const regular = tasks.flatMap(t => t.words).filter(w => !dan || w.movement);
      checkKeys(id, words, dan ? new Set(regular.flatMap(w => [...w.reading])) : taught);
      const keys = checkPack(id, words, hits);
      if (!dan) requireRule(hits === 40 && keys.filter(k => physicalPosition(k.code).right).length === 20, id, "左右20打");
      task.words = words;
    }
    result.exam = task;
    return result;
  });
  // Fixed exam prompts are reserved across the entire course. A lesson in
  // a different stage must not reveal the same example in advance.
  const practice = course.flatMap(stage => stage.lessons.flatMap(l => l.words));
  const readings = new Set(practice.map(w => w.reading));
  const displays = new Set(practice.map(w => w.display));
  for (const { exam } of course) if (exam) for (const w of exam.words) {
    requireRule(!readings.has(w.reading) && !displays.has(w.display), exam.id, "力だめしの重複");
    readings.add(w.reading);
    displays.add(w.display);
  }
  return course;
}
