import { describe, expect, it } from "vitest";
import course from "virtual:kana-training";
import { isValidKanaLogs } from "../../../shared/kana-input-engine";
import { strokes, type Exam, type KanaTask } from "../../../shared/kana-training";
import type { Entry } from "./progress";
import { characterPart, KanaRun, preparePlan, type Plan } from "./run";

const trial = course[0].lessons[0];
const grade1 = course[5].exam!;
const exams = course.slice(1).map(stage => stage.exam!);
const fixed = () => .999;
function begin(task: KanaTask = trial, guide = true) {
  const entry: Entry = { from: "resume", task };
  const { plan } = preparePlan(entry, undefined, fixed);
  return new KanaRun(plan!, { guide, cheer: false });
}

function complete(run: KanaRun, misses = 0, clock = (n: number) => n * 10) {
  let n = 0;
  const first = run.state.remaining[0];
  for (let i = 0; i < misses; i++) expect(run.stroke({ ...first, shift: !first.shift }, clock(n++))).toBe("miss");
  for (const w of run.plan.words) {
    expect(run.result()).toBeNull();
    expect(run.state.reading).toBe(w.reading);
    for (const key of strokes(w.reading)) expect(run.stroke(key, clock(n++))).toBe("hit");
  }
  expect(run.stroke(first, clock(n))).toBe("ignored");
  return run.result();
}

describe("かなの判定器から1回分の記録まで", () => {
  it("通常の全395問を1打ずつ実際に完了する", () => {
    let hits = 0, count = 0;
    for (const stage of course) for (const lesson of stage.lessons) {
      const run = begin(lesson);
      expect(complete(run)).toMatchObject({ accuracy: 100, stamp: undefined });
      expect(run.correct).toBe(lesson.hits);
      hits += run.correct;
      count += run.index + 1;
    }
    expect([count, hits]).toEqual([395, 2042]);
  });

  it.each(exams.map((exam, i): [Exam, number] => [exam, [4, 3, 3, 2, 2, 3, 2, 2, 1, 1][i]]))(
    "%o の許容ミス数 %i とその次を整数で分ける", (exam, limit) => {
      const run = begin(exam);
      expect(run.settings.guide).toBe(exam.stage <= 5);
      run.guided = run.settings.guide;
      expect(complete(run, limit)?.stamp).toBe(run.guided ? "guided" : "solo");
      expect(complete(begin(exam), limit + 1)).toMatchObject({
        accuracy: 100 * exam.hits / (exam.hits + limit + 1), stamp: undefined,
      });
      expect(complete(begin(exam, false), limit)?.stamp).toBe("solo");
    },
  );

  it("ログには1打以上あった問だけを含める。初打がミスでもその問を残す", () => {
    const run = begin();
    const check = (n: number) => {
      expect(run.logs).toHaveLength(n);
      expect(isValidKanaLogs(run.plan.prompts, run.logs)).toBe(true);
    };
    check(0);
    run.stroke({ code: "Tab", shift: false }, 0);
    check(0);
    for (const key of strokes("はま")) run.stroke(key, 1);
    run.pause();
    check(1);
    expect(run.index).toBe(1);
    expect(run.stroke(strokes("と")[0], 2)).toBe("miss");
    check(2);
    expect(run.logs[1]).toMatchObject({ correctKeys: 0, missKeys: 1, completed: false });
    for (const key of strokes("まははまはま")) run.stroke(key, 3);
    check(3);
    expect(run.result()).not.toBeNull();
  });

  it("予告した四段の正打数と合格ラインを固定する", () => {
    const exam = structuredClone(exams[8]);
    const run = begin(exam);
    exam.threshold = 970;
    exam.hits++;
    expect(complete(run, 2)).toMatchObject({ accuracy: 7000 / 72, stamp: undefined });
    expect(run.plan.threshold).toBe(975);
  });

  it("段位試験の印と時刻を採点時にも確かめる", () => {
    const run = begin(exams[5]);
    expect(complete(run, 0, () => NaN)).toMatchObject({ stamp: "solo", speed: null });
    run.guided = true;
    expect(run.result()).toBeNull();
  });

  it("がっこうの途中で濁点を誤ってもカーソルと正答を保ち、次の問を直ちに始める", () => {
    const run = begin(grade1);
    expect(run.state.reading).toBe("がっこう");
    const [ka, mark, small, ko, u] = strokes("がっこう");
    expect(run.stroke({ code: "Tab", shift: false }, 0)).toBe("ignored");
    run.stroke(ka, 10);
    expect([run.correct, run.state.kanaIndex, characterPart(run.state)]).toEqual([1, 0, 2]);
    run.stroke(strokes("ぱ")[1], 12);
    expect(run.firstMiss).toMatchObject({ part: 2, character: "が", expected: { label: "゛" } });
    expect(run.state.remaining[0]).toEqual(mark);
    run.stroke(mark, 13);
    expect(run.state.kanaIndex).toBe(1);
    for (const k of [small, ko, u]) run.stroke(k, 15);
    expect([run.correct, run.misses, run.index, run.state.reading]).toEqual([5, 1, 1, "えんぴつ"]);
    expect(run.state.typed).toHaveLength(0);
  });

  it("えんぴつの半濁点待ち、最初のミス、参考速度の条件を保つ", () => {
    const run = begin(grade1);
    const all = run.plan.words.flatMap(w => strokes(w.reading));
    for (const k of all.slice(0, 8)) run.stroke(k, 100);
    run.stroke(strokes("が")[1], 120);
    run.pause();
    expect(run.state.remaining[0].label).toBe("゜");
    expect(run.firstMiss).toMatchObject({ part: 2, character: "ぴ", kanaIndex: 2 });
    run.stroke(strokes("ぴ")[0], 500);
    for (const k of all.slice(8)) run.stroke(k, 1100);
    expect(run.firstMiss?.character).toBe("ぴ");
    expect(run.result()).toMatchObject({ speed: null, stamp: "solo" });
    expect(complete(begin(grade1), 0, n => n ? 1000 : 0)?.speed).toBe(39);
    expect(complete(begin(grade1), 1, n => n ? 1000 : 0)?.speed).toBe(40);
    expect(complete(begin(grade1), 0, () => 2)?.speed).toBeNull();
    const early = begin(grade1);
    early.pause();
    expect(complete(early, 0, n => n ? 1000 : 0)?.speed).toBe(39);
  });

  it.each([-1, .5, Infinity, NaN, Number.MAX_SAFE_INTEGER, 2 ** 53])("ミス数や合計の異常値を拒否する %s", value => {
    const run = begin();
    complete(run);
    run.misses = value;
    run.logs[0].missKeys = value === 2 ** 53 ? Number.MAX_SAFE_INTEGER : value;
    run.logs[1].missKeys = value === 2 ** 53 ? 2 : 0;
    expect(run.result()).toBeNull();
  });

  it("仮入部で合計だけの一致、未完、欠落、余分な問、順番の違いを拒否する", () => {
    for (const change of [
      (r: KanaRun) => { r.logs[0].correctKeys--; r.logs[1].correctKeys++; },
      (r: KanaRun) => { r.logs.pop(); },
      (r: KanaRun) => { Reflect.deleteProperty(r.logs, "1"); },
      (r: KanaRun) => r.logs.push(r.logs[0]),
      (r: KanaRun) => r.logs[2].completed = false,
      (r: KanaRun) => r.logs[1].index = 0,
      (r: KanaRun) => r.logs[0].missKeys++,
    ]) {
      const run = begin();
      expect(complete(run)).not.toBeNull();
      change(run);
      expect(run.result()).toBeNull();
    }
    const run = begin(grade1);
    complete(run);
    [run.logs[0].correctKeys, run.logs[3].correctKeys] = [4, 5];
    expect(run.result()).toBeNull();
  });

  it.each([trial, course[2].lessons[0], grade1])("$id は準備後の教材の変更から独立する", item => {
    const task = structuredClone(item);
    const run = begin(task);
    const original = structuredClone(run.plan.words);
    task.words[0].reading = "ゎ";
    task.words[0].display = "変更";
    if (task.words[1].movement) task.words[1].movement[0]++;
    task.words.pop();
    expect(run.plan.words).toEqual(original);
    expect(complete(run)?.accuracy).toBe(100);
    expect(run.logs).toHaveLength(original.length);
  });

  it.each(["ゎ", "\n", "\r", "\u2028", "\u2029"])("第8問だけが不正な場合に前の回と受験履歴を変えない %j", invalid => {
    const task = course[3].exam!;
    const run = begin(task);
    run.stroke(run.state.remaining[0], 5);
    const { attempt } = run.plan;
    const saved = structuredClone(attempt);
    for (const prior of [undefined, attempt]) for (const offset of [2, 4]) {
      const roster = { ...task.roster! };
      const right = [...roster.newRight];
      right[((prior?.count ?? 0) + offset) % right.length] = invalid;
      roster.newRight = right.join("");
      const entry: Entry = { from: "exam", task: { ...task, roster } };
      const prepared = preparePlan(entry, prior, fixed);
      expect(prepared.plan).toBeUndefined();
      expect(prepared.error).toBe("jk-g3-exam　第8問　検査手順" +
        (invalid === "ゎ" ? "3　読みの未対応文字" : "2　原文の未対応文字"));
    }
    expect(attempt).toEqual(saved);
    expect(attempt?.count).toBe(1);
    expect(run.correct).toBe(1);
    expect(run.stroke(run.state.remaining[0], 11)).toBe("hit");
  });

  it.each(exams.slice(4))("$id の固定問題の欠落を準備中に検出し、実行中の回は保つ", task => {
    const run = begin(task);
    const check = (words: Exam["words"], index: number) => {
      const entry: Entry = { from: "exam", task: { ...task, words } };
      for (const prior of [undefined, run.plan.attempt]) {
        const result = preparePlan(entry, prior, fixed);
        expect(result.plan).toBeUndefined();
        expect(result.error).toContain(task.id + "　第" + (index + 1) + "問　検査手順1");
      }
    };
    for (const i of [0, 2, task.words.length - 1]) {
      const words = [...task.words];
      Reflect.set(words, i, null);
      check(words, i);
      delete words[i];
      check(words, i);
    }
    check([], 0);
    check(task.words.slice(0, -1), task.words.length - 1);
    expect(complete(run)?.accuracy).toBe(100);
  });

  it("Shift や同じ読みの近いキーを区別し、ると小数点だけは打鍵を共有する", () => {
    const plan: Plan = begin(grade1).plan;
    expect(plan.attempt?.count).toBe(1);
    const api = begin({ ...trial, words: [{ display: "API", reading: "api", alternatives: [] }] });
    expect(api.stroke({ code: "KeyA", shift: true }, 0)).toBe("miss");
    for (const [right, wrong] of [["つ", "っ"], ["わ", "を"], ["ほ", "ー"], ["じ", "ぢ"], ["ず", "づ"], [".", "。"]]) {
      const run = begin({ ...trial, words: [{ display: right, reading: right, alternatives: [] }] });
      expect(run.stroke(strokes(wrong)[0], 0)).toBe("miss");
    }
    for (const [value, alias] of [["る", "."], [".", "る"]]) {
      const run = begin({ ...trial, words: [{ display: value, reading: value, alternatives: [] }] });
      expect(run.state.remaining[0].label).toBe(value);
      expect(run.stroke(strokes(alias)[0], 0)).toBe("hit");
    }
  });
});
