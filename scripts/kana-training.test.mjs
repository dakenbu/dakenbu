import { describe, expect, it, vi } from "vitest";
import { compileKanaTraining, fingerRuns } from "./kana-training.ts";
import { checkKanaPublication, checkKanaRevisions, kanaVersion, parseKanaLedger, proposeKanaLedger } from "./kana-training-revisions.ts";
import { strokes } from "../src/shared/kana-training.ts";
import * as layout from "../src/shared/kana-layout.ts";
import { physicalPosition } from "../src/shared/training-keyboard.ts";
import * as keyboard from "../src/shared/training-keyboard.ts";
import source from "../data/kana-training.json" with { type: "json" };
import ledger from "../data/kana-training-revisions.json" with { type: "json" };

const stages = compileKanaTraining(source);
const lessons = stages.flatMap(s => s.lessons);
const words = lessons.flatMap(t => t.words);
const sum = items => items.reduce((n, t) => n + t.hits, 0);
const keys = items => items.flatMap(w => strokes(w.reading));
const chars = items => new Set(items.flatMap(w => [...w.reading]));
const max = key => Math.max(...lessons.map(t => fingerRuns(t.words)[key]));

describe("かな入力の基礎練習　別表の初版", () => {
  it("47課題、全395問、49位置と87文字を照合する", () => {
    expect(stages.map(s => s.lessons.length)).toEqual([1, 3, 1, 10, 8, 12, 2, 3, 2, 2, 3]);
    expect(stages.map(s => sum(s.lessons))).toEqual([8, 61, 41, 407, 323, 362, 120, 209, 153, 139, 219]);
    expect(sum(lessons)).toBe(2042);
    expect(words).toHaveLength(395);
    expect(words.every(w => w.alternatives?.length === 0)).toBe(true);
    expect(new Set(keys(words).map(k => k.code)).size).toBe(49);
    expect(chars(lessons.filter(t => t.stage <= 5).flatMap(t => t.words)).size).toBe(87);
    expect(chars(words).size).toBe(109);
    expect(sum(stages.slice(1).map(s => s.exam))).toBe(556);
    expect([max("repeated"), max("little")]).toEqual([7, 5]);
  });

  it("38の初出位置と段位24組で、必ず2往復した直後にその行きか帰りを打つ", () => {
    const counts = [0, 0];
    const taught = chars(stages.slice(0, 2).flatMap(s => s.lessons.flatMap(t => t.words)));
    expect(taught.size).toBe(8);
    for (const task of lessons.filter(t => ![0, 1, 5].includes(t.stage))) {
      const dan = task.stage > 5;
      const items = task.words;
      expect(items).toHaveLength(dan ? 8 : 10);
      const added = [];
      const review = !dan && taught.has(items[0].reading[1]);
      let commonFinger = false;
      for (const first of [0, 4]) {
        const [a, b] = items[first].reading;
        const move = strokes(a + b);
        expect(move[0].code).not.toBe(move[1].code);
        if (!dan) {
          expect(taught.has(b)).toBe(review);
          expect(physicalPosition(move[1].code).home).toBe(physicalPosition(move[0].code).key);
          taught.add(b);
          added.push(b);
        } else {
          if (["jis", "us"].every(layout => {
            const [x, y] = move.map(k => physicalPosition(k.code, layout));
            return x.finger === y.finger;
          })) commonFinger = true;
        }
        for (const at of [first, first + 2]) {
          expect(items[at].reading).toBe(a + b + a + b + a);
          expect(a).not.toBe(" ");
          const w = items[at + 1];
          if (!dan) expect([...w.reading].every(c => taught.has(c))).toBe(true);
          const [start, end] = w.movement;
          const signature = ks => ks.map(k => k.code + Number(k.shift)).join(",");
          expect([signature(move), signature(move.toReversed())]).toContain(signature(strokes(w.reading).slice(start, end + 1)));
          if (!review) counts[Number(dan)]++;
        }
      }
      if (dan) expect(commonFinger).toBe(true);
      else expect(items.slice(-2).some(w => added.every(c => w.reading.includes(c)))).toBe(true);
      expect(fingerRuns(items).alternating).toBeLessThan(dan ? 6 : 7);
    }
    expect(counts).toEqual([76, 48]);
    expect(taught.size).toBe(46);
    expect(lessons.find(t => t.id === "jk-g4-hg").words[5]).toMatchObject({ reading: "ちちはきく", movement: [2, 3] });
    expect(fingerRuns(lessons.find(t => t.id === "jk-g3-ey").words).alternating).toBe(6);
  });

  it("補強課題の自由な名前と初出2位置の題名を区別し、既習と未習を混ぜない", () => {
    const data = structuredClone(source);
    const task = data[2].lessons[0];
    const next = data[3].lessons[0];
    task.title = "「き」と「く」";
    expect(() => compileKanaTraining(data)).toThrow(/初出の2位置と題名/);
    task.title = source[2].lessons[0].title;
    next.moves[0] = task.moves[0];
    expect(() => compileKanaTraining(data)).toThrow(/初出・ホーム位置・担当指/);
  });
  it.each([
    ["空欄", d => d[0].lessons[0].words[0] = ""],
    ["ID", d => d[1].lessons[1].id = d[1].lessons[0].id],
    ["単独の濁点", d => d[5].lessons[0].words[0] = "゛がか"],
    ["空白", d => d[9].lessons[0].moves[1].examples[0][0] = "重さは20gです。"],
    ["数字", d => d[9].exam.words[0][0] = "重さは11 gです。"],
    ["未習の位置", d => d[2].lessons[0].moves[0].examples[0] = "まくのはき"],
    ["ホームの指", d => d[2].lessons[0].moves[0].keys = "はく"],
    ["反復の後の例題", d => d[2].lessons[0].moves[0].examples[1] = "まま"],
    ["仕上げ", d => d[2].lessons[0].finish = ["きき", "くく"]],
    ["Shift", d => d[6].lessons[1].moves[1].keys = "つて"],
    ["左右の名簿を入れ替え", d => { [d[2].exam.left, d[2].exam.right] = ["く", "き"]; }],
  ])("%s を検出する", (_, corrupt) => {
    const data = structuredClone(source);
    corrupt(data);
    expect(() => compileKanaTraining(data)).toThrow();
  });

  it.each([
    ["同じお題を2回", d => d[8].exam.words[2] = d[8].exam.words[0], "力だめしの重複"],
    ["通常の例題を再使用", d => d[9].exam.words[0] = d[9].lessons[0].moves[1].examples[0], "力だめしの重複"],
    ["同じ段で未習", d => d[10].exam.words[0] = d[10].exam.words[0].map(s => s.replace("で", "ゔ")), "未習の文字 ゔ"],
  ])("ほかの条件を保って %s を検出する", (_, corrupt, message) => {
    const data = structuredClone(source);
    corrupt(data);
    expect(() => compileKanaTraining(data)).toThrow(message);
  });

  it.each([[3, "いしのき", 7], [6, ["愛しい本を読む。", "いとしいほんをよむ。"], 6]])(
    "段階 %i は他の条件を保って交互打ちだけ上限を1打超える", (stage, example, n) => {
      const data = structuredClone(source);
      data[stage].lessons[0].moves[0].examples[0] = example;
      expect(() => compileKanaTraining(data)).toThrow("交互打ち " + n);
    },
  );

  const invalidText = (...path) => expect.objectContaining({
    issues: [expect.objectContaining({ code: "custom", path })],
  });
  it.each(["\u00a0", "\u2009", "\u200b", "\u3000", "１", "\u0661", "²", "①", "Ⅲ", "〇", "〡", "〩"])(
    "通常課題と試験で半角以外の空白や数字を検出する %s", extra => {
      // A plain word has no separate reading that could fail the later comparison.
      const plain = structuredClone(source);
      plain[0].lessons[0].words[0] = "は" + extra + "ま";
      expect(() => compileKanaTraining(plain)).toThrow(invalidText(0, "lessons", 0, "words", 0));
      for (const exam of [false, true]) {
        const data = structuredClone(source);
        const item = exam ? data[9].exam.words[0] : data[9].lessons[0].moves[1].examples[0];
        item[0] = item[0].replace(/(?=[0-9])/, extra);
        expect(() => compileKanaTraining(data)).toThrow(exam
          ? invalidText(9, "exam", "words", 0, 0)
          : invalidText(9, "lessons", 0, "moves", 1, "examples", 0, 0));
      }
    },
  );
  it.each([
    ["おんど は45どです。", "おん どは45どです。", 70],
    ["おん45どはどです。", "おんどは45どです。", 69],
    ["温度45は度です。", "おんどは45どです。", 69],
    ["温45度は度です。", "おんどは45どです。", 69],
    ["温 度は値45度です。", "おんどは ね45どです。", 71],
  ])("数字・空白をまたぐかなの移動を検出する　%s", (display, reading, hits) => {
    const data = structuredClone(source);
    const lesson = data[9].lessons[0];
    lesson.moves[0].examples[0] = [display, reading];
    lesson.hits = hits;
    expect(() => compileKanaTraining(data)).toThrow(/英数字・空白・記号の相違/);
  });
  it("別の段の試験専用の文も通常例題にできない", () => {
    const data = structuredClone(source);
    const water = data[7].lessons.find(l => l.id === "jk-d2-water");
    const pair = water.moves[1];
    water.revision++;
    pair.keys = "あつ";
    pair.examples[1] = data[8].exam.words[2];
    expect(() => compileKanaTraining(data)).toThrow("力だめしの重複");
  });
  it.each([[4, "ぬ", "1"], [3, "い", "e"]])("同じキーでも %s 段階目の %s を %s で教えない", (stage, from, to) => {
    const data = structuredClone(source);
    data[stage] = JSON.parse(JSON.stringify(data[stage]).replaceAll(from, to));
    expect(() => compileKanaTraining(data)).toThrow(/初出/);
  });
  it.each(["2個の重さは0 gです。", "重さは20個 gです。", "重さは20gです。"])("数字と単位の区切りを比べる　%s", display => {
    const data = structuredClone(source);
    data[9].lessons[0].moves[1].examples[0][0] = display;
    expect(() => compileKanaTraining(data)).toThrow(/英数字・空白・記号の相違/);
  });
});

describe("かなの公開台帳と版の照合", () => {
  // Exercise publication independently of the live ledger's revision numbers.
  const fixture = [{ label: "仮入部", title: "仮入部", lessons: [{
    id: "jk-trial", title: "は・ま", kind: "lesson", stage: 0, revision: 1, hits: 8,
    words: ["はま", "まは", "はまはま"].map(reading => ({ reading, display: reading, alternatives: [] })),
  }] }];
  const v1 = proposeKanaLedger(fixture, null, "初版");

  it("現行の教材と台帳を照合する", () => {
    const book = checkKanaRevisions(stages, ledger);
    checkKanaPublication(stages, book, book);
  });
  it("見本だけの訂正では、版と運指の記録を保ち表記と理由を入れ替える", () => {
    const data = structuredClone(source);
    data[5].lessons[0].words[1] = ["鏡", "かがみ"];
    const course = compileKanaTraining(data);
    const next = proposeKanaLedger(course, ledger, "表記");
    const last = book => book.lessons.find(t => t.id === "jk-g1-ga").editions.at(-1);
    expect(last(next)).toEqual({ ...last(ledger), caption: expect.any(String), reason: "表記" });
    expect(last(next).caption).not.toBe(last(ledger).caption);
    checkKanaPublication(course, next, ledger);
    last(next).reason = "初版";
    expect(() => checkKanaPublication(course, next, ledger)).toThrow("改訂の理由");
    expect(() => proposeKanaLedger(course, ledger, "初版")).toThrow("改訂の理由");
  });

  it.each([1, 2, 3, 4, 5])("既習の補強を第%i段階に挟んでも元の課題で初出を教える", stage => {
    const data = structuredClone(source);
    const extra = structuredClone(data[stage].lessons[0]);
    extra.id += "-review";
    extra.title += "の復習";
    extra.revision = 1;
    if (extra.words) [extra.words[4], extra.words[5]] = [extra.words[5], extra.words[4]];
    data[stage].lessons.splice(1, 0, extra);
    const course = compileKanaTraining(data);
    checkKanaPublication(course, proposeKanaLedger(course, ledger, "補強"), ledger);
    if (extra.words) {
      extra.words[0] = stage === 1 ? "とり" : "ざじ";
      expect(() => compileKanaTraining(data)).toThrow(/未習/);
    }
  });

  it.each([["i", "k"], ["が", "ぎ"], ["っ", "つ"]])("%s の正解を %s に変えた通常改訂は拒否する", (from, to) => {
    const lookup = layout.kanaKeys;
    const course = structuredClone(stages);
    for (const lesson of course.flatMap(s => s.lessons)) {
      if (lesson.words.some(w => w.reading.includes(from) || w.reading.includes(to))) lesson.revision++;
    }
    const spy = vi.spyOn(layout, "kanaKeys").mockImplementation(c => lookup(c === from ? to : c === to ? from : c));
    try {
      expect(() => proposeKanaLedger(course, ledger, "配列変更")).toThrow(/引き継ぎ/);
    } finally { spy.mockRestore(); }
  });

  it.each(["130", "1.0"])("既習の物理位置でも数字・小数点の初出課題を変えない　%s", digits => {
    const data = structuredClone(source);
    const lesson = data[9].lessons[0];
    const pair = lesson.moves[1].examples[1];
    lesson.moves[1].examples[1] = pair.map(s => s.replace("100", digits));
    lesson.revision++;
    const course = compileKanaTraining(data);
    expect(() => proposeKanaLedger(course, ledger, "例題の変更")).toThrow(/引き継ぎ/);
  });
  it("初出の順序を変えた通常改訂は受け付けない", () => {
    const data = structuredClone(source);
    const lesson = data[3].lessons.find(t => t.id === "jk-g3-un");
    lesson.moves.reverse();
    lesson.title = "「み」と「な」";
    lesson.revision++;
    const course = compileKanaTraining(data);
    expect(() => proposeKanaLedger(course, ledger, "順序")).toThrow(/引き継ぎ/);
  });

  it("指の呼び方の変更は維持し、担当変更は旧台帳との比較で増版を要求する", () => {
    const position = keyboard.physicalPosition;
    const spy = vi.spyOn(keyboard, "physicalPosition");
    try {
      spy.mockImplementation(code => ({ ...position(code), finger: "人指し指" }));
      expect(checkKanaRevisions(fixture, v1)).toEqual(v1);
      spy.mockImplementation(code => ({ ...position(code), home: "d" }));
      const previous = parseKanaLedger(v1);
      expect(() => proposeKanaLedger(fixture, previous, "担当変更")).toThrow(/必要な版/);
      const next = structuredClone(fixture);
      next[0].lessons[0].revision = 2;
      checkKanaPublication(next, proposeKanaLedger(next, previous, "担当変更"), previous);
    } finally {
      spy.mockRestore();
    }
  });

  it("初回と変更なし、訂正と改訂を区別し、課題ごとに直近2版を残す", () => {
    checkKanaPublication(fixture, v1, null);
    checkKanaPublication(fixture, v1, v1);
    const changed = structuredClone(fixture);
    const trial = changed[0].lessons[0];
    trial.title += "を打つ";
    const caption = proposeKanaLedger(changed, v1, "表記訂正");
    expect(kanaVersion(changed)).toBe(kanaVersion(fixture));
    expect(caption.lessons[0].editions[0].revision).toBe(1);
    checkKanaPublication(changed, caption, v1);
    trial.words.reverse();
    expect(() => proposeKanaLedger(changed, caption, "順序")).toThrow(/必要な版/);
    trial.revision = 2;
    const v2 = proposeKanaLedger(changed, caption, "順序");
    expect(kanaVersion(changed)).not.toBe(kanaVersion(fixture));
    checkKanaPublication(changed, v2, caption);
    trial.words.reverse();
    trial.revision = 3;
    const v3 = proposeKanaLedger(changed, v2, "元の順序に戻す");
    expect(v3.lessons[0].editions.map(e => e.revision)).toEqual([2, 3]);
    checkKanaPublication(changed, v3, v2);
    v3.lessons[0].editions[0].reason = "書き換え";
    expect(() => checkKanaPublication(changed, v3, v2)).toThrow();
  });

  it.each([
    c => c[1].lessons.reverse(), c => c[1].lessons.pop(), c => c[1].exam.threshold++,
    c => c[5].exam.words.reverse(), c => c[1].lessons[0].revision++,
  ])("台帳の並べ替え、削除、試験変更、不必要な増版を拒否する %#", edit => {
    const course = structuredClone(stages);
    edit(course);
    expect(() => proposeKanaLedger(course, ledger, "変更")).toThrow();
    expect(() => checkKanaRevisions(course, ledger)).toThrow();
  });
});
