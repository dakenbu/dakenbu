import { describe, expect, it } from "vitest";
import course from "virtual:kana-training";
import { examOrder, gradeHands, nextAttempt, reviewTarget, strokes, taughtLabels, type Exam } from "./kana-training";
import { physicalPosition } from "./training-keyboard";

const exams = course.slice(1).map(stage => stage.exam!);
const signature = (exam: Exam, count: number, previous = "", random = Math.random) =>
  examOrder(exam, { count, previous }, random).map(w => w.reading).join("");
const sorted = (line: string) => [...line].sort().join("");

describe("5級から2級の左右の名簿と出題順", () => {
  it("別表の名簿順と、5級初回の代替列40打を独立に照合する", () => {
    expect(exams.slice(0, 4).map(e => [e.roster!.newLeft, e.roster!.newRight])).toEqual([
      ["はしとち", "まのりれ"], ["き", "く"], ["いかすたこさつひてそ", "んらるなみにもめねせ"],
      ["あうえぬふ", "ろへほおーやむよわけゆ"],
    ]);
    const prior = "はしとち".repeat(5) + "まのりれ".repeat(5);
    expect(signature(exams[0], 0, prior, () => .999)).toBe("はましのとりちれ".repeat(5));
  });

  it("全試験の合格ラインと3級の各回の追加位置を照合する", () => {
    expect(exams.map(e => e.threshold)).toEqual([900, 930, 930, 950, 950, 950, 960, 970, 975, 980]);
    for (let i = 0; i <= 10; i++) {
      const offset = i % 10;
      const expected = ["いかすたこさつひてそ", "んらるなみにもめねせ"].map(s => (s + s).slice(offset, offset + 5));
      expect(gradeHands(exams[2], i).map(s => s.slice(15))).toEqual(expected);
    }
  });

  it.each(exams.slice(0, 4))("$id は40正打、左右20打、問をまたぐ3連続なし", exam => {
    let previous = "";
    for (let r = 0; r < 60; r++) {
      const words = examOrder(exam, { count: r, previous });
      const line = words.map(w => w.reading).join("");
      expect(words).toHaveLength(8);
      expect(words.every(w => w.display === w.reading && w.reading.length === 5 && !w.alternatives.length)).toBe(true);
      expect(sorted(line)).toBe(sorted(gradeHands(exam, r).join("")));
      expect(line).not.toMatch(/(.)\1\1/u);
      expect(line).not.toBe(previous);
      const keys = strokes(line);
      expect(keys.filter(k => physicalPosition(k.code).right)).toHaveLength(20);
      expect(keys.every(k => !k.shift)).toBe(true);
      expect(nextAttempt(exam, words, { count: r, previous })).toEqual({ count: r + 1, previous: line });
      if (exam.stage === 4) for (const c of "ろへほおーやむよわけゆ") expect(line).toContain(c);
      previous = line;
    }
  });

  it("3級は追加分を10回、2級は右手の復習を15回で一巡する", () => {
    const grade3 = exams[2], grade2 = exams[3];
    for (let hand = 0; hand < 2; hand++) {
      const adds = Array.from({ length: 10 }, (_, i) => gradeHands(grade3, i)[hand].slice(15)).join("");
      expect(sorted(adds)).toBe(sorted(["いかすたこさつひてそ", "んらるなみにもめねせ"][hand].repeat(5)));
    }
    expect(gradeHands(grade2, 0)[1].slice(11)).toBe("まのりれくんらるな");
    expect(gradeHands(grade2, 14)[1].slice(11)).toBe("せまのりれくんらる");
    const review = Array.from({ length: 15 }, (_, i) => gradeHands(grade2, i)[1].slice(11)).join("");
    expect(sorted(review)).toBe(sorted("まのりれくんらるなみにもめねせ".repeat(9)));
  });

  function repeatedShuffle(exam: Exam, previous: string, choices: number[]) {
    let calls = 0;
    const line = signature(exam, 0, previous, () => {
      if (calls >= 32 * 39) throw new Error("More than 32 shuffles");
      return choices[calls++ % choices.length];
    });
    return { line, calls };
  }

  it.each(exams.slice(0, 4))("$id の32回失敗後は交互、直前と同じなら1打移動", exam => {
    const [left, right] = gradeHands(exam, 0);
    const fallback = [...left].map((c, i) => c + right[i]).join("");
    expect(repeatedShuffle(exam, left + right, [.999])).toEqual({ line: fallback, calls: 32 * 39 });
    expect(repeatedShuffle(exam, fallback, [.999])).toEqual({ line: left + right, calls: 39 });

    // Pick the requested character for each slot from the end of the shuffle.
    const pool = [...left, ...right], choices: number[] = [];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = pool.indexOf(fallback[i]);
      choices.push((j + .5) / (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    expect(repeatedShuffle(exam, "", choices)).toEqual({ line: fallback, calls: 39 });
    expect(repeatedShuffle(exam, fallback, choices)).toEqual({ line: fallback.slice(1) + fallback[0], calls: 32 * 39 });
  });

  it("5打目の前後で同じ位置が3回続く並べ替えを棄却し、交互の列を1打回す", () => {
    const exam = exams[0];
    const [left, right] = gradeHands(exam, 0);
    const fallback = [...left].map((c, i) => c + right[i]).join("");
    const choices: number[] = [];
    // Move the three は at indices 4, 8, 12 to 4, 5, 6.
    for (let i = 39; i > 0; i--) choices.push(((i === 12 ? 6 : i === 8 ? 5 : i) + .1) / (i + 1));
    expect(repeatedShuffle(exam, fallback, choices)).toEqual({ line: fallback.slice(1) + fallback[0], calls: 32 * 39 });
  });
});

describe("固定の力だめしと復習", () => {
  it.each(exams.slice(4))("$id の先頭が前回と違い、問を崩さず全問出す", exam => {
    const words = examOrder(exam, { count: 1, previous: exam.words[0].reading }, () => .999);
    expect(words).toEqual([exam.words[1], exam.words[0], ...exam.words.slice(2)]);
    const prior = nextAttempt(exam, words);
    expect(prior.previous).toEqual(words.map(w => w.reading));
    expect(examOrder({ ...exam, words }, prior, () => .999)).toEqual(exam.words);
    expect(new Set(words).size).toBe(exam.stage === 5 ? 8 : 6);
    for (const word of words) for (const c of word.reading) {
      const lesson = reviewTarget(course, exam, c)!;
      expect(lesson).toBeDefined();
      if (exam.stage > 5) {
        expect(lesson.stage).toBe(exam.stage);
        // Odd slots are the examples after each drill. Compute the
        // expected target independently of the movement annotation.
        const first = course[exam.stage].lessons.find(l =>
          l.words.some((w, i) => i % 2 === 1 && w.reading.includes(c)));
        expect(lesson).toBe(first);
        expect(lesson.words.some(w => w.movement && w.reading.includes(c))).toBe(true);
      }
    }
  });

  it.each([
    [2, "し", "jk-g5-middle"], [2, "と", "jk-g5-ring"], [3, "る", "jk-g3-operiod"],
    [5, "ぴ", "jk-g1-pa"], [5, "ー", "jk-g2-o-long"], [5, "わ", "jk-g2-yowa"],
    [5, "を", "jk-g1-particle"], [9, ".", "jk-d4-point"], [9, " ", "jk-d4-unit"],
  ] as const)("段階 %i の「%s」は読みで %s を選ぶ", (i, c, id) => {
    expect(reviewTarget(course, course[i].exam!, c)?.id).toBe(id);
  });

  it("1級の途中でも印字を分けて紹介する", () => {
    const small = taughtLabels(course, course[5].lessons[5]);
    expect([...small]).toEqual(expect.arrayContaining(["゛", "゜", "っ", "つ", "ー"]));
    expect(small.has("ゃ")).toBe(false);
    expect(taughtLabels(course, exams[4]).has("ゃ")).toBe(true);
    expect(taughtLabels(course, exams[4]).has(".")).toBe(false);
    expect(taughtLabels(course, exams[8]).has(".")).toBe(true);
    expect(taughtLabels(course, exams[8]).has("a")).toBe(false);
    expect(taughtLabels(course, exams[9]).has("a")).toBe(true);
  });

  it("過去の別課題の印字が壊れていても、今回の正しい印字を案内する", () => {
    const copy = structuredClone(course);
    copy[0].lessons[0].words[0].reading += "ゎ";
    expect(taughtLabels(copy, copy[1].lessons[0])).toEqual(taughtLabels(course, course[1].lessons[0]));
  });
});
