import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isValidKanaKeyCount, isValidKanaLogs, prepareKanaPack, prepareKanaPrompt,
  type KanaEngine, type Stroke,
} from "./kana-input-engine";
import * as variants from "./reading-variants";
import type { ReadingPrompt } from "./reading-variants";

function prepared(word: ReadingPrompt) {
  const result = prepareKanaPrompt(word);
  if (!result.ok) throw Error(JSON.stringify({ word, result }));
  return result.prompt;
}

function literal(reading: string, ...alternatives: string[]) {
  return prepared({ display: "例", reading, alternatives });
}

function stroke(key: string): Stroke {
  return { code: key.replace(/^\+/, ""), shift: key.startsWith("+") };
}

function type(engine: KanaEngine, sequence: string) {
  return sequence.split(" ").map(key => engine.inputKey(stroke(key)));
}

function guide(engine: KanaEngine) {
  return engine.getDisplayState().remaining.map(key => (key.shift ? "+" : "") + key.code);
}

describe("jis-kana-v1 §7", () => {
  it.each([
    ["A", "がっこう", "KeyT BracketLeft +KeyZ KeyB Digit4", "hhhhh", "がっこう"],
    ["B", "ぱ", "KeyF BracketLeft BracketRight KeyT", "hmhi", "ぱ"],
    ["C", "ぎゃっぷ", "KeyG BracketLeft +Digit7 +KeyZ Digit2 BracketRight", "hhhhhh", "ぎゃっぷ"],
    ["D", "んんを", "KeyY KeyY +Digit0", "hhh", "んんを"],
    ["E", "ヴィ", "Digit4 BracketLeft +KeyE", "hhh", "ゔぃ"],
    ["F", "「ろーむ、ね。・」", "+BracketRight IntlRo IntlYen Backslash +Comma Comma +Period +Slash +Backslash", "hhhhhhhhh", "「ろーむ、ね。・」"],
    ["G", "ＡＰＩを", "KeyA KeyP KeyI +Digit0", "hhhh", "apiを"],
    ["H", "o(n log n)", "KeyO +Digit8 KeyN Space KeyL KeyO KeyG Space KeyN +Digit9", "hhhhhhhhhh", "o(n log n)"],
    ["I", "っ", "KeyZ +KeyZ", "mh", "っ"],
    ["J", "ー-", "Minus IntlYen Minus", "mhh", "ー-"],
    ["K", "か", "+KeyT KeyT", "mh", "か"],
  ])("%s %s", (id, reading, seq, expected, normalized) => {
    const prompt = prepared({ display: reading, reading, alternatives: [] });
    expect(prompt.version).toBe("jis-kana-v1");
    const engine = prompt.createEngine();
    const trace = type(engine, seq);
    expect(trace.map(row => row.kind[0]).join("")).toBe(expected);
    expect(trace.map(row => row.completedNow)).toEqual(trace.map((_, i) => i === expected.lastIndexOf("h")));
    const end = engine.getDisplayState();
    expect(end).toMatchObject({ reading: normalized, isCompleted: true, choices: [], remaining: [], kanaIndex: normalized.length });
    expect(end.typed).toHaveLength(expected.split("h").length - 1);
    expect(prompt.completionCounts).toEqual([end.typed.length]);
    if (id === "A") expect(trace.map(row => row.state.kanaIndex)).toEqual([0, 1, 2, 3, 4]);
    if (id === "B") expect(trace[1].state).toMatchObject({ kanaIndex: 0, choices: [stroke("BracketRight")] });
    if (id === "K") expect(trace[0].state).toMatchObject({ kanaIndex: 0, choices: [stroke("KeyT")] });
  });
});

describe("JIS positions and character boundaries", () => {
  // Independent keycap rows in physical order. A space in the shifted
  // column means no assignment, never an alias for the unshifted key.
  const letters = (row: string) => [...row].map(c => "Key" + c.toUpperCase());
  const positions = [
    ...[..."1234567890"].map(n => "Digit" + n), "Minus", "Equal", "IntlYen",
    ...letters("qwertyuiop"), "BracketLeft", "BracketRight",
    ...letters("asdfghjkl"), "Semicolon", "Quote", "Backslash",
    ...letters("zxcvbnm"), "Comma", "Period", "Slash", "IntlRo",
  ];
  const kana = "ぬふあうえおやゆよわほへーたていすかんなにらせ゛゜ちとしはきくまのりれけむつさそひこみもねるめろ";
  const shifted = "  ぁぅぇぉゃゅょを   " + "  ぃ        「" + "           」" + "っ      、。・ ";
  const ascii = "1234567890-^ " + "qwertyuiop@[" + "asdfghjkl;:]" + "zxcvbnm,./\\";
  const symbols = "!\"#$%&'() =~|" + "          \x60{" + "         +*}" + "       <>?_";

  it("checks every guide label, both shift states of all 49 positions, and unassigned Shift mistakes", () => {
    expect(positions).toHaveLength(48);
    const labels = new Set<string>();
    for (const [row, shift] of [[kana, false], [shifted, true], [ascii, false], [symbols, true]] as const) {
      expect(row).toHaveLength(48);
      for (const [i, label] of [...row].entries()) {
        if (label === " " || "゛゜".includes(label)) continue;
        labels.add(label);
        const engine = literal(label).createEngine();
        const code = positions[i];
        expect(engine.getDisplayState().remaining).toEqual([{ code, shift, label }]);
        expect(engine.inputKey({ code, shift: !shift }).kind).toBe("miss");
        expect(engine.inputKey({ code, shift }).completedNow).toBe(true);
      }
    }
    expect(labels.size).toBe(129);
    const engine = literal("a b").createEngine();
    type(engine, "KeyA");
    for (const code of [...positions, "Space"]) {
      expect(engine.inputKey({ code, shift: true }).kind).toBe("miss");
      if (code !== "Space") expect(engine.inputKey({ code, shift: false }).kind).toBe("miss");
    }
    expect(engine.getDisplayState().remaining[0]).toEqual({ code: "Space", shift: false, label: " " });
    expect(type(engine, "Space KeyB").at(-1)?.completedNow).toBe(true);
  });

  it.each([..."がぎぐげござじずぜぞだぢづでどばびぶべぼゔぱぴぷぺぽ"])("requires both strokes of %s", letter => {
    const [base, mark] = letter.normalize("NFD");
    const voiced = mark === "\u3099";
    const expected = voiced ? "BracketLeft" : "BracketRight";
    const engine = literal(letter).createEngine();
    const code = positions[kana.indexOf(base)];
    const first = engine.inputKey({ code, shift: false });
    expect(first).toMatchObject({ kind: "hit", completedNow: false, state: {
      reading: letter, typed: [{ label: base }], remaining: [{ label: voiced ? "゛" : "゜" }],
      choices: [stroke(expected)], kanaIndex: 0,
    } });
    const wrong = engine.inputKey(stroke(voiced ? "BracketRight" : "BracketLeft"));
    expect(wrong.kind).toBe("miss");
    expect(wrong.state).toEqual(first.state);
    expect(engine.inputKey(stroke(expected))).toMatchObject({ completedNow: true, state: { kanaIndex: 1 } });
  });
});

describe("preparation and validation order", () => {
  afterEach(() => vi.restoreAllMocks());
  const base = { display: "字", reading: "か" };
  it.each([
    [1, { display: "　 \n" }], [1, { display: "😀".repeat(128) + "あ" }],
    [1, { reading: "" }], [1, { reading: 0 }], [1, { reading: "あ".repeat(257) }],
    [1, { alternatives: null }], [1, { alternatives: "か" }], [1, { alternatives: [""] }],
    [1, { alternatives: Array(17).fill("か") }], [1, { alternatives: Array(1) }],
    [1, { reading: "①", alternatives: ["あ".repeat(257)] }],
    [2, { reading: "か゛" }], [2, { reading: "゜" }], [2, { reading: "あ\n" }],
    [2, { reading: "字" }], [2, { reading: "あ\tい" }], [2, { reading: "　", alternatives: ["①"] }],
    [3, { reading: "　 " }], [3, { reading: "ﾜﾞ" }], [3, { reading: "は\u3099\u309a" }],
    [3, { reading: "ｶﾞﾞ" }], [3, { alternatives: ["\u3099"] }], [3, { reading: "\u309a" }],
    [3, { reading: "ゎ" }], [3, { reading: "ゐ" }], [3, { reading: "ゑ" }], [3, { reading: "ゕ" }], [3, { reading: "ゖ" }],
    [6, { alternatives: ["が"] }], [6, { reading: "が", alternatives: ["か"] }],
    [6, { alternatives: ["Ｔ"] }], [6, { alternatives: ["あ", "あい"] }],
  ] as const)("reports step %i for %j", (step, data) => {
    expect(prepareKanaPrompt({ ...base, ...data } as ReadingPrompt)).toMatchObject({ ok: false, step });
  });

  it("keeps internal spaces, normalizes before deduplication and applies caps to the raw values", () => {
    expect(literal("ガ", "ｶﾞ", "か\u3099", "が").completionCounts).toEqual([2]);
    expect(guide(literal("　Ａ　　Ｂ ").createEngine())).toEqual(["KeyA", "Space", "Space", "KeyB"]);
    const display = "😀".repeat(128);
    const source = "ｶﾞ".repeat(128);
    const preparedWord = prepared({ display, reading: source, alternatives: Array(16).fill(source) });
    expect(preparedWord.display).toBe(display);
    expect(preparedWord.completionCounts).toEqual([256]);
    expect(literal("が".repeat(256)).completionCounts).toEqual([512]);
    expect(prepareKanaPrompt({ display, reading: source + " " })).toMatchObject({ ok: false, step: 1 });
  });

  it("fails the pack at the first invalid prompt, retaining the reading index and no partial engines", () => {
    const result = prepareKanaPack([base, { ...base, alternatives: ["い", "①"] }, { ...base, reading: "" }]);
    expect(result).toEqual({ ok: false, step: 2, reason: "source-character", readingIndex: 2, wordIndex: 1 });
  });

  it("checks every dictionary candidate before checking collisions and never trims section edges", () => {
    const parts = vi.spyOn(variants, "kanaReadingParts");
    for (const invalid of [[], [[]], [["か", ""]], [["か", "が", "A"]], [["か", "゜"]], [["か", "゛"]], [["き"]]]) {
      parts.mockReturnValueOnce(invalid);
      expect(prepareKanaPrompt(base)).toMatchObject({ ok: false, step: 5 });
    }
    parts.mockReturnValueOnce([["か "], [" い"]]);
    expect(guide(prepared({ display: "例", reading: "か  い" }).createEngine())).toEqual(["KeyT", "Space", "Space", "KeyE"]);
  });
});

describe("competing readings", () => {
  it.each(["いぞん", "いそん"])("keeps both choices for 依存 after a miss (primary %s)", reading => {
    const prompt = prepared({ display: "依存", reading });
    const voiced = reading === "いぞん";
    for (const finish of ["KeyY", "BracketLeft KeyY"]) {
      const engine = prompt.createEngine();
      expect(engine.getDisplayState().choices).toEqual([stroke("KeyE")]);
      const before = type(engine, "KeyE KeyC")[1].state;
      expect(before).toMatchObject({
        reading, kanaIndex: voiced ? 1 : 2, typed: [{ label: "い" }, { label: "そ" }],
        choices: (voiced ? ["BracketLeft", "KeyY"] : ["KeyY", "BracketLeft"]).map(stroke),
      });
      expect(guide(engine)).toEqual(voiced ? ["BracketLeft", "KeyY"] : ["KeyY"]);
      expect(engine.inputKey(stroke("BracketRight"))).toEqual({ kind: "miss", completedNow: false, state: before });
      const rest = type(engine, finish);
      if (rest.length === 2) expect(rest[0].state).toMatchObject({ reading: "いぞん", kanaIndex: 2 });
      expect(rest.at(-1)).toMatchObject({ completedNow: true, state: {
        reading: rest.length === 2 ? "いぞん" : "いそん", kanaIndex: 3,
      } });
      expect(engine.getDisplayState().typed).toHaveLength(2 + rest.length);
    }
  });

  it("distinguishes omission and undefined from an explicit list", () => {
    const tomorrow = { display: "明日", reading: "あした" };
    for (const word of [tomorrow, { ...tomorrow, alternatives: undefined }]) {
      expect(type(prepared(word).createEngine(), "Digit3 KeyR")[1].completedNow).toBe(true);
    }
    for (const alternatives of [[], ["アシタ"], ["みょうにち"]]) {
      const prompt = prepared({ ...tomorrow, alternatives });
      expect(type(prompt.createEngine(), "Digit3 KeyR")[1].kind).toBe("miss");
      expect(type(prompt.createEngine(), "Digit3 KeyD KeyQ")[2].completedNow).toBe(true);
      expect(type(prompt.createEngine(), "KeyN +Digit9 Digit4 KeyI KeyA")[4].completedNow)
        .toBe(alternatives[0] === "みょうにち");
    }
  });

  it("relabels shared physical strokes without awarding or removing previous hits", () => {
    const engine = literal("かき", "ta").createEngine();
    expect(engine.inputKey(stroke("KeyT")).state).toMatchObject({
      typed: [{ label: "か" }], choices: [stroke("KeyG"), stroke("KeyA")],
    });
    expect(engine.inputKey(stroke("KeyA")).state).toMatchObject({
      reading: "ta", typed: [{ label: "t" }, { label: "a" }], isCompleted: true,
    });
    const switched = type(literal("t@t@a", "ががき").createEngine(), "KeyT BracketLeft KeyT BracketLeft KeyG");
    expect(switched.map(row => row.state.kanaIndex)).toEqual([1, 2, 3, 4, 3]);
    expect(switched.map(row => row.state.typed.length)).toEqual([1, 2, 3, 4, 5]);
    expect(switched[4].state.typed.map(key => key.label).join("")).toBe("か゛か゛き");
    const once = prepared({ display: "一回", reading: "いっかい" }).createEngine();
    expect(once.inputKey(stroke("Digit1")).kind).toBe("miss");
    expect(type(once, "KeyE +KeyZ KeyT KeyE")[3].completedNow).toBe(true);
  });

  it("keeps ん with 依存 for kana and leaves romaji boundaries and dictionary matching intact", () => {
    const prompt = { display: "依存・明日", reading: "いぞんあした" };
    expect(variants.readingParts(prompt).map(part => part.readings)).toEqual([["いぞ", "いそ"], ["んあした", "んあす"]]);
    expect(variants.kanaReadingParts(prompt.display, prompt.reading)).toEqual([["いぞん", "いそん"], ["あした", "あす"]]);
    expect(variants.kanaReadingParts("あした明日", "あしたあした")).toEqual([["あしたあした"]]);
    expect(variants.kanaReadingParts("あ・明日・依存・い", "あいぞんあしたい")).toEqual([["あいぞんあしたい"]]);
    expect(variants.kanaReadingParts("また明日", "またあした")).toEqual([["また"], ["あした", "あす"]]);
    expect(variants.kanaReadingParts("磁場依存性", "じばいぞんせい")).toEqual([["じばいぞんせい"]]);
    const word = prepared(prompt);
    expect(word.completionCounts).toEqual([5, 6, 7]);
    for (const [left, opening] of [["いぞん", "KeyE KeyC BracketLeft KeyY"], ["いそん", "KeyE KeyC KeyY"]]) {
      for (const [right, ending] of [["あした", "Digit3 KeyD KeyQ"], ["あす", "Digit3 KeyR"]]) {
        const engine = word.createEngine();
        type(engine, opening);
        expect(engine.getDisplayState()).toMatchObject({ reading: left + "あした", choices: [stroke("Digit3")] });
        type(engine, ending);
        expect(engine.getDisplayState()).toMatchObject({ reading: left + right, isCompleted: true });
        expect(engine.getDisplayState().typed).toHaveLength((left + right).normalize("NFD").length);
      }
    }
  });

  it("isolates engines, previously returned values, the source data and the completion list", () => {
    const source = { display: "字", reading: "が", alternatives: ["ぱ"] };
    const result = prepareKanaPack([source]);
    if (!result.ok) throw Error(result.reason);
    const [prompt] = result.prompts;
    source.reading = source.alternatives[0] = source.display = "い";
    const a = prompt.createEngine();
    const b = prompt.createEngine();
    const before = a.getDisplayState();
    expect(Reflect.set(prompt.completionCounts, 0, 200)).toBe(false);
    expect(Reflect.set(before.choices[0], "shift", true)).toBe(false);
    expect(Reflect.set(before.remaining[0], "label", "違")).toBe(false);
    expect(Reflect.set(before.remaining, 0, null)).toBe(false);
    expect(Reflect.set(before, "kanaIndex", 24)).toBe(false);
    expect(Reflect.set(a.inputKey(stroke("KeyT")).state.typed[0], "code", "KeyB")).toBe(false);
    expect(b.getDisplayState()).toEqual(before);
    expect(prompt.completionCounts).toEqual([2]);
    expect(prompt.display).toBe("字");
    expect(type(b, "KeyF BracketRight")[1].completedNow).toBe(true);
    expect(a.inputKey(stroke("BracketLeft")).completedNow).toBe(true);
    const final = a.getDisplayState();
    expect(a.inputKey(stroke("KeyT"))).toEqual({ kind: "ignored", completedNow: false, state: final });
    expect(before).toEqual(prompt.createEngine().getDisplayState());
    expect(before).toMatchObject({ reading: "が", typed: [], kanaIndex: 0 });
  });

  it("ignores malformed strokes and positions outside the table, including mid-character", () => {
    const engine = literal("が").createEngine();
    const waiting = engine.inputKey(stroke("KeyT")).state;
    for (const bad of [undefined, null, "゛", {}, { code: "BracketLeft" }, { code: "BracketLeft", shift: 0 },
      { code: "BracketLeft", shift: "false" }, { code: ["BracketLeft"], shift: false },
      ...["", "Unidentified", "Backspace", "ShiftLeft", "Escape", "Numpad1", "keyT", "toString"].map(stroke)]) {
      expect(engine.inputKey(bad as Stroke)).toEqual({ kind: "ignored", completedNow: false, state: waiting });
    }
    expect(engine.inputKey({ ...stroke("BracketLeft"), label: "wrong" } as Stroke).completedNow).toBe(true);
  });
});

describe("exact kana counts and ordered logs", () => {
  const word = literal("あ", "かきく");
  const full = { completed: true, correctKeys: 1, missKeys: 0 };
  const attempt = { ...full, completed: false, correctKeys: 0, missKeys: 1 };
  it("keeps holes in completed counts but accepts every shorter prefix of the longest route", () => {
    expect(word.completionCounts).toEqual([1, 3]);
    const counts = [0, 1, 2, 3, 4];
    expect(counts.map(correctKeys => isValidKanaKeyCount(word, { correctKeys, completed: true })))
      .toEqual([false, true, false, true, false]);
    expect(counts.map(correctKeys => isValidKanaKeyCount(word, { correctKeys, completed: false })))
      .toEqual([true, true, true, false, false]);
    expect(isValidKanaKeyCount(literal("が"), { correctKeys: 1, completed: false })).toBe(true);
  });

  it("permits one attempted unfinished word at the end only", () => {
    const order = [word, word, word];
    expect(isValidKanaLogs(order, [full, attempt])).toBe(true);
    expect(isValidKanaLogs(order, [full, { ...full, completed: false }])).toBe(true);
    expect(isValidKanaLogs(order, [])).toBe(true);
    expect(isValidKanaLogs(null as unknown as typeof order, [])).toBe(false);
    expect(isValidKanaLogs(order, null as unknown as typeof full[])).toBe(false);
    expect(isValidKanaLogs(order, [{ ...attempt, missKeys: 0 }])).toBe(false);
    expect(isValidKanaLogs(order, [attempt, full])).toBe(false);
    expect(isValidKanaLogs(order, [full, attempt, attempt])).toBe(false);
    expect(isValidKanaLogs([word], [full, full])).toBe(false);
    expect(isValidKanaLogs(order, [{ ...full, correctKeys: 2 }])).toBe(false);
    for (const n of [-1, 1.5, NaN, Infinity, 2 ** 53, "1", null, undefined, true]) {
      for (const field of ["correctKeys", "missKeys"]) {
        expect(isValidKanaLogs(order, [{ ...full, [field]: n }])).toBe(false);
      }
    }
    expect(isValidKanaLogs(order, [{ ...full, completed: 1 as unknown as boolean }])).toBe(false);
  });

  it("combines independent lengths without enumerating whole-word alternatives", () => {
    const both = prepared({ display: "明日と早急", reading: "あしたとさっきゅう" });
    expect(both.completionCounts).toEqual([8, 9]);
    for (const a of ["あしたと", "あすと"]) for (const b of ["さっきゅう", "そうきゅう"]) {
      const engine = both.createEngine();
      for (const key of literal(a + b).createEngine().getDisplayState().remaining) engine.inputKey(key);
      expect(engine.getDisplayState()).toMatchObject({ reading: a + b, isCompleted: true });
    }
    const many = prepared({ display: "明日と".repeat(30), reading: "あしたと".repeat(30) });
    expect(many.completionCounts).toEqual(Array.from({ length: 31 }, (_, i) => i + 90));
    const engine = many.createEngine();
    const mixed = "あすとあしたと".repeat(15);
    for (const key of literal(mixed).createEngine().getDisplayState().remaining) engine.inputKey(key);
    expect(engine.getDisplayState()).toMatchObject({ reading: mixed, isCompleted: true });
  });
});
