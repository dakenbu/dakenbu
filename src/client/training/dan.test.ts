import { describe, expect, it } from "vitest";
import rules from "virtual:training-exams";
import definition from "../../../data/training.json";
import csv from "../../../data/training.csv?raw";
import { compileTrainingCourse, checkPublicReadings } from "../../shared/training-course";
import { physicalKey } from "../../shared/training-keyboard";
import { passesExam, rankName } from "../../shared/training-rank";
import { begin, lessons, position, result, reviewLesson, stages, strike, type Run } from "./lessons";
import { examSize, stageLabel } from "./plan";
import { bestPass, finish, fresh, lockedBy, readProgress } from "./progress";

const dans = stages.filter(stage => stage.dan);
const expected = [
  ["dan1", "初段", 95, 6], ["dan2", "二段", 96, 6], ["dan3", "三段", 97, 9],
  ["dan4", "四段", 97.5, 8], ["dan5", "五段", 98, 7],
] as const;

function type(run: Run, keys: string) {
  for (const key of keys) run = strike(run, key, run.end + 500);
  return run;
}

describe("基礎練習の段位", () => {
  it.each(["jis", "us"] as const)("%s で同じ指を中心に2往復し、直後の例題で再びその2キーを打つ", layout => {
    // Standard guide lengths before the split. Keep both lessons near the old length.
    const lengths: Record<string, number> = {
      shortPhrases: 65, shortSounds: 70, shortLab: 77, shortSeminar: 95,
      englishWords: 44, englishPairs: 63, englishLines: 85, englishMail: 99,
      decimals: 34, units: 35, quantities: 58, equations: 73,
      codeQuotes: 52, codeNames: 71, codeTests: 47, codeLists: 51, codeDicts: 49,
      mixedNotes: 78, mixedFiles: 99, mixedLab: 104, mixedCode: 103, mixedReport: 96,
    };
    const fingers = new Set<string>();
    let same = 0, shifts = 0, spaces = 0;
    expect(dans.map(s => s.lessons.length)).toEqual([8, 8, 8, 10, 10]);
    expect(dans.flatMap(s => s.lessons.map(l => l.resumeFallback ?? l.id)))
      .toEqual(Object.keys(lengths).flatMap(id => [id, id]));
    for (const stage of dans) {
      const examples = stage.lessons.flatMap(l => l.words).filter(w => !w.drill);
      const practised = new Set(examples.flatMap(w => [...w.guide]));
      for (const question of stage.exam!.words!) {
        expect(examples.some(w => w.target === question.target)).toBe(false);
        for (const key of question.guide) expect(practised.has(key), stage.title + key).toBe(true);
      }
      for (const item of stage.lessons) {
        const { id, pairs, words, resumeFallback } = item;
        const run = begin(id, true);
        expect(item.revision).toBe(resumeFallback ? 1 : 2);
        expect(Math.abs(run.target.length / lengths[resumeFallback ?? id] - 1), id).toBeLessThanOrEqual(.05);
        // No extra half-trip across the boundary before or after a drill.
        const codes = [...run.target].map(value => physicalKey(value, layout).code);
        for (let k = 5; k < codes.length; k++) {
          const [a, b, c, d, e, f] = codes.slice(k - 5, k + 1);
          if (a !== b && a === c && a === e && b === d && b === f)
            throw new Error(`${layout} ${id} の ${run.target.slice(k - 5, k + 1)} は2往復を超えます`);
        }
        expect(words).toHaveLength(8);
        expect(pairs).toHaveLength(2);
        const before = same;
        for (const [i, pair] of pairs!.entries()) {
          const [a, b] = [...pair].map(k => physicalKey(k, layout));
          expect(a.key).not.toBe(b.key);
          if (a.finger === b.finger) { same++; fingers.add(a.finger); }
          if (a.shift || b.shift) shifts++;
          if (pair.includes(" ")) spaces++;
          for (const index of [4 * i, 4 * i + 2]) {
            const keys = pair + pair + pair[0];
            expect(words[index]).toMatchObject({ target: keys, guide: keys, drill: pair, reading: "" });
            const example = words[index + 1].guide;
            expect(example.includes(pair) || example.includes(pair[1] + pair[0]), id + example).toBe(true);
          }
        }
        expect(same, id).toBeGreaterThan(before);
        expect(type(run, run.target)).toMatchObject({ correct: run.target.length, misses: 0 });
      }
    }
    expect(fingers.size).toBe(8);
    expect({ same, shifts, spaces }).toEqual(layout === "jis"
      ? { same: 61, shifts: 28, spaces: 8 } : { same: 64, shifts: 27, spaces: 8 });
  });

  it("反復と無関係な例題、3往復の連続、配列によって同じ位置になるキーを検出する", () => {
    expect(() => compileTrainingCourse(definition, csv.replace("codeLists,x[0],", "codeLists,x[1],"))).toThrow(/移動/);
    expect(() => compileTrainingCourse(definition, csv.replace("englishTerms,matrix,", "englishTerms,trial,"))).toThrow(/3往復/);
    expect(() => compileTrainingCourse(definition, csv.replace("codeLists,x[0],\n", ""))).toThrow(/2問/);
    const copy = structuredClone(definition);
    Object.assign(copy.find(s => s.dan === 4)!.lessons[0], { pairs: ["+=", "'p"] });
    expect(() => compileTrainingCourse(copy, csv)).toThrow(/us/);
  });

  it("初段の「っ」「ん」「きょ」はいずれも例題の読みの中で打つ", () => {
    const readings = lessons.shortSounds.practice!.words.map(w => w.reading);
    for (const kana of ["っ", "ん", "きょ"]) expect(readings.some(r => r.includes(kana))).toBe(true);
  });

  it("例題の末尾と次の略語の大文字を含めて3往復になる組を検出する", () => {
    const copy = structuredClone(definition);
    const links = copy.find(s => s.dan === 5)!.lessons.find(l => l.id === "mixedLinks")!;
    // …hiraku | yuyuy | URL… puts the same finger on U and Y seven times.
    Object.assign(links, { pairs: ["Fw", "yu"] });
    expect(() => compileTrainingCourse(copy, csv)).toThrow(/mixedLinks.*3往復/);
  });

  it("記号の位置が同じ配列だけで3往復になる境目も検出する", () => {
    // +0+0+ | 0=... uses the same two positions on US, but not on JIS.
    const modified = csv.replace("decimalSigns,+0.2,", "decimalSigns,0=+0.2,");
    expect(() => compileTrainingCourse(definition, modified)).toThrow(/decimalSigns.*us.*3往復/);
  });

  it("1級のあとに初段から五段まで続き、通常練習のガイド設定を引き継ぐ", () => {
    expect(dans.map(stageLabel)).toEqual(expected.map(([, name]) => name));
    let progress = fresh();
    progress.exams.test1 = ["guided"];
    for (const [index, stage] of dans.entries()) {
      const [id, label] = expected[index];
      expect(lessons[id].title).toBe(label + "の力だめし");
      expect(dans.filter(s => !lockedBy(progress, s))).toEqual(dans.slice(0, index + 1));
      expect(begin(stage.lessons[0].id, true).guided).toBe(true);
      expect(finish(progress, id, "guided")).toBe(progress);
      progress = finish(progress, id, "solo");
      expect(progress.guide).toBe(true);
      expect(progress.exams[id]).toEqual(["solo"]);
      expect(bestPass(progress.exams)?.stage).toBe(stage);
      expect(finish(progress, id, null).exams[id]).toEqual(["solo"]);
    }
    expect(bestPass(readProgress(undefined, JSON.stringify(progress)).exams)?.id).toBe("dan5");
  });

  it("以前の1級合格者に初段を案内し、本人が選んだ復習先は変えない", () => {
    const legacy = { ...fresh(), resume: "semicolon", exams: { test1: ["guided"] } };
    const restore = (data: object) => readProgress(undefined, JSON.stringify(data));
    const migrated = restore(legacy);
    expect(migrated.resume).toBe("shortPhrases");
    expect(migrated.exams.test1).toEqual(["guided"]);
    expect(migrated.exams.test2).toBeNull();
    expect(restore({ ...legacy, resume: "math" }).resume).toBe("math");
    expect(restore({ ...migrated, resume: "semicolon" }).resume).toBe("semicolon");
    expect(restore({ ...legacy, exams: { dan5: ["guided"] }, resume: "dan5" }).resume).toBe("intro");
  });

  it.each(expected)("%s は専用の全問を一度ずつ出し、再挑戦で先頭を変える", (id, name, threshold, count) => {
    const exam = lessons[id].exam!;
    const rule = rules.find(r => r.id === id)!;
    expect(rule.threshold).toBe(threshold);
    expect(rankName(rule)).toBe(name);
    expect(examSize(exam)).toBe(count + "問");
    expect(rule).not.toHaveProperty("words");
    const run = begin(id, true);
    expect(run.guided).toBe(false);
    const targets = run.terms!.map(word => word.target);
    expect(new Set(targets)).toEqual(new Set(exam.words!.map(w => w.target)));
    expect(new Set(targets).size).toBe(count);
    const second = begin(id, true);
    expect(second.terms![0].target).not.toBe(targets[0]);
    const completed = type(run, run.target);
    const errors = Math.floor(100 * completed.correct / threshold) - completed.correct;
    expect(result(id, { ...completed, misses: errors, interrupted: true })).toMatchObject({ passed: true, speed: null });
    expect(result(id, { ...completed, misses: errors + 1 }).passed).toBe(false);
    expect(result(id, { ...completed, guided: true }).passed).toBe(false);
    expect(result(id, type(run, run.target.slice(0, -1))).passed).toBe(false);
    expect(passesExam(rule, completed.correct, errors, false)).toBe(true);
    expect(passesExam(rule, completed.correct, errors + 1, false)).toBe(false);
    expect(passesExam(rule, completed.correct, 0, true)).toBe(false);
    expect(passesExam(rule, rule.counts[0].min - 1, 0, false)).toBe(false);
    expect(passesExam(rule, rule.counts.at(-1)!.max + 1, 0, false)).toBe(false);
  });

  it.each(["dan1", "dan5"])("%s は読み替えの前後で予告と実際のお題を一致させ、実打数で採点する", id => {
    const original = begin(id, false);
    let run = original;
    for (const [i, first] of original.groups.entries()) {
      const next = run.terms![i + 1];
      const typed = first.replace("ashita", "asu").replaceAll("shi", "si");
      run = type(run, typed);
      expect(run.misses).toBe(0);
      expect(run.groups[i]).toBe(typed);
      if (next) {
        expect(position(run)).toEqual({ index: i + 1, at: 0, word: next.guide });
        expect(run.terms![i + 1]).toBe(next);
      }
    }
    expect(run.correct).toBeLessThan(original.target.length);
    expect(result(id, run).passed).toBe(true);
    expect(passesExam(rules.find(r => r.id === id)!, run.correct, 0, false)).toBe(true);
  });

  it("日本語を挟んだ英字・空白・記号は見本どおりの打鍵だけを受け付ける", () => {
    const run = begin("mixedLab", true);
    expect(run.groups.slice(0, 2)).toEqual(["K K K", "ondowo300 Knitamotsu"]);
    const prefix = type(run, "K K Konndowo300");
    const space = strike(prefix, "K", 10);
    expect(space).toMatchObject({ correct: prefix.correct, misses: 1, reviewKey: " " });
    const lower = type(space, " k");
    expect(lower).toMatchObject({ correct: prefix.correct + 1, misses: 2 });
    const done = type(lower, "Knitamotu");
    expect(position(done).index).toBe(2);
    expect(done.misses).toBe(2);
    const code = begin("codeQuotes", false);
    expect(code.groups).toContain('print("x")');
    expect(type(code, '"X').correct).toBe(1);
    expect(type(begin("codeLists", false), "[0[0[x(0)").correct).toBe(6);
  });

  it("段位のかなは小文字で打ち、隣り合う英字の大小や従来の日本語練習の判定を変えない", () => {
    for (const id of ["shortPhrases", "dan1", "dan5"]) {
      const run = begin(id, false);
      const index = run.terms!.findIndex(t => t.reading && !t.parts?.length || t.parts?.[0].reading);
      expect(index).toBeGreaterThanOrEqual(0);
      const before = type(run, run.groups.slice(0, index).join(""));
      const key = position(before).word[0];
      expect(key).toMatch(/[a-z]/);
      expect(type(before, key.toUpperCase())).toMatchObject({ correct: before.correct, misses: 1, reviewKey: key });
      expect(type(before, key).misses).toBe(0);
    }
    const notes = begin("mixedNotes", true);
    const prefix = type(notes, notes.groups.slice(0, notes.groups.indexOf("PCwojisansuru")).join(""));
    expect(type(prefix, "p").misses).toBe(1);
    expect(type(prefix, "PCW")).toMatchObject({ correct: prefix.correct + 2, misses: 1, reviewKey: "w" });
    expect(type(prefix, "PCwojisansuru").misses).toBe(0);
    const optional = begin("kana", true);
    expect(type(optional, optional.target.toUpperCase()).misses).toBe(0);
  });

  it("別の綴りで大文字だけが誤りなら、打とうとした小文字を復習し、入力位置を保つ", () => {
    const start = begin("dan1", false);
    const at = start.target.indexOf("chi");
    expect(at).toBeGreaterThanOrEqual(0);
    const before = type(start, start.target.slice(0, at));
    const miss = type(before, "T");
    expect(miss).toMatchObject({ correct: at, misses: 1, caseCorrection: "t", reviewKey: "t" });
    expect(miss.groups).toBe(before.groups);
    expect(type(before, "Q").caseCorrection).toBeUndefined();
    const after = type(miss, "ti");
    expect(after).toMatchObject({ correct: at + 2, misses: 1, reviewKey: "t" });
    expect(after.caseCorrection).toBeUndefined();
  });

  it("英字の直前の「ん」は単独の n で進まず、nn と n' の打数でルームにも保存できる", () => {
    const source = csv.replace(/^dan5,.*\n/gm, "") + "dan5,時間t,じかんt\ndan5,PC,\n";
    const exam = compileTrainingCourse(definition, source).find(stage => stage.dan === 5)!.exam!;
    const groups = exam.words!.map(w => w.guide);
    const run = { ...begin("dan5", false), terms: exam.words, groups, target: groups.join("") };
    const partial = type(run, "jikant");
    expect(partial).toMatchObject({ correct: 5, misses: 1 });
    expect(position(partial).index).toBe(0);
    for (const keys of ["jikannt", "jikan't", "jikaxnt"]) {
      const first = type(run, keys);
      expect(position(first)).toMatchObject({ index: 1, at: 0 });
      const done = type(first, "PC");
      expect(done).toMatchObject({ correct: 9, misses: 0 });
      expect(passesExam(exam, done.correct, done.misses, false)).toBe(true);
    }
    expect(passesExam(exam, 8, 0, false)).toBe(false);
  });

  it("全試験の各キーを、すでに開いている通常練習で打ち直せる", () => {
    for (const [i, stage] of stages.entries()) {
      const exam = stage.exam;
      if (!exam) continue;
      const keys = exam.words?.map(w => w.guide).join("") ?? exam.keys;
      for (const key of new Set(keys)) {
        const review = reviewLesson(stage, key);
        expect(review?.words.some(w => w.guide.includes(key)), exam.id + " " + key).toBe(true);
        expect(stages.indexOf(lessons[review!.id].stage)).toBeLessThanOrEqual(i);
      }
    }
    for (const [id, key, target] of [
      ["dan2", "S", "englishLines"], ["dan3", "M", "units"], ["dan3", "R", "equations"],
      ["dan4", "R", "codeQuotes"], ["dan1", "f", "shortLab"],
    ]) expect(reviewLesson(lessons[id].stage, key)?.id).toBe(target);
  });

  it("段位の題材や記号を2級後の日本語練習の範囲に加えない", () => {
    expect(() => checkPublicReadings(stages, "公開", [{ id: "数", reading: "あ1" }])).toThrow("未習のキー");
    expect(() => checkPublicReadings(stages, "公開", [{ id: "記号", reading: "()" }])).toThrow("未習のキー");
  });

  it("別のお題の打数を合計しても、ローマ字で作れない打数は認めない", () => {
    const source = csv.replace(/^dan1,.*\n/gm, "") + "dan1,きゃ,きゃ\ndan1,A,\n";
    const exam = compileTrainingCourse(definition, source).find(stage => stage.dan === 1)!.exam!;
    // kya + A or kilya + A
    expect(exam.counts).toEqual([{ min: 4, max: 4 }, { min: 6, max: 6 }]);
    expect(passesExam(exam, 5, 0, false)).toBe(false);
  });

  it("段位の順番、専用問題、未習キー、英字の表記をビルド時に検査する", () => {
    const firstDan = definition.find(s => s.dan === 1)!;
    const missingTest = definition.map(s => s.grade === 1 ? { ...s, exam: undefined } : s);
    expect(() => compileTrainingCourse(missingTest, csv)).toThrow(/1級/);
    expect(() => compileTrainingCourse(definition.filter(s => s.dan !== 1), csv)).toThrow(/初段/);
    expect(() => compileTrainingCourse([...definition, firstDan], csv)).toThrow(/初段/);
    expect(() => compileTrainingCourse(definition, csv.replace(/^dan3,.*\n/gm, ""))).toThrow(/dan3/);
    expect(() => compileTrainingCourse(definition, csv + "dan3,-0.0625,\n")).toThrow(/重複/);
    expect(() => compileTrainingCourse(definition, csv + "dan2,X[1],\n")).toThrow(/未習/);
    expect(() => compileTrainingCourse(definition, csv.replace("おんどを300 K", "おんどを300 k"))).toThrow(/同じ表記/);
    expect(() => compileTrainingCourse(definition, csv.replace("おんどを300 K", "おんどを"))).toThrow(/同じ表記/);
  });
});
