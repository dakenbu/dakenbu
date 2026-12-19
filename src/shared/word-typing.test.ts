import { describe, expect, it } from "vitest";
import commonReadings from "../../data/reading-variants.json";
import { readingParts, type ReadingPrompt } from "./reading-variants";
import { JapaneseTypingEngine, estimateKeystrokeBounds } from "./typing-engine";
import { createWordEngine, isValidWordKeyCount, wordKeystrokeRanges, type WordKeyCountCache } from "./word-typing";
import { PRESET_PACKS } from "./presets";
import { CHALLENGE_WORDS } from "./physics-words";

const tomorrow = { display: "明日の朝、", reading: "あしたのあさ、" };

function type(prompt: ReadingPrompt, keys: string, digits = false) {
  const engine = createWordEngine(prompt, { digits });
  for (const key of keys) expect(engine.inputKey(key).accepted, key + " in " + keys).toBe(true);
  const state = engine.getDisplayState();
  expect(state.typedRomaji).toBe(keys);
  expect(state.isCompleted).toBe(true);
  if (!digits) {
    expect(wordKeystrokeRanges(prompt).some(({ min, max }) => keys.length >= min && keys.length <= max)).toBe(true);
  }
  return state.reading;
}

describe("読みの分岐", () => {
  it("accepts each common reading as either the default or an alternative", () => {
    for (const [display, readings] of Object.entries(commonReadings)) {
      expect(display).toMatch(/^[一-龯々ぁ-ゖァ-ヶー]+$/);
      expect(readings.length).toBeGreaterThan(1);
      expect(new Set(readings).size).toBe(readings.length);
      for (const reading of readings) {
        expect(reading).toMatch(/^[ぁ-ゖー]+$/);
        for (const candidate of readings) {
          const guide = new JapaneseTypingEngine(candidate).getDisplayState().remainingRomaji;
          expect(type({ display, reading }, guide)).toBe(candidate);
        }
      }
    }
  });

  it.each(["ashita", "asita", "asu"])("明日 accepts %s", spelling => {
    type(tomorrow, spelling + "noasa,");
  });

  it("keeps がらすいた as the guide and accepts がらすばん before に", () => {
    const prompt = { display: "ガラス板に残した跡だ。", reading: "がらすいたにのこしたあとだ。" };
    expect(createWordEngine(prompt).getDisplayState().reading).toBe(prompt.reading);
    expect(type(prompt, "garasuitaninokoshitaatoda.", true)).toBe(prompt.reading);
    expect(type(prompt, "garasubannninokoshitaatoda.", true)).toBe("がらすばんにのこしたあとだ。");
  });

  it.each([
    ["板に書く", "いたにかく", "ばんにかく"],
    ["ガラス板法", "がらすばんほう", "がらすいたほう"],
    ["磁場を反転する", "じばをはんてんする", "じじょうをはんてんする"],
    ["電場はどちら向き", "でんばはどちらむき", "でんじょうはどちらむき"],
    ["電磁場", "でんじば", "でんじじょう"],
    ["反磁場", "はんじば", "はんじじょう"],
    ["静電場", "せいでんば", "せいでんじょう"],
    ["磁場依存性", "じばいぞんせい", "じばいそんせい"],
    ["重複順列", "ちょうふくじゅんれつ", "じゅうふくじゅんれつ"],
    ["お身体に気をつけて", "おからだにきをつけて", "おしんたいにきをつけて"],
    ["昨日の図が出ない", "きのうのずがでない", "さくじつのずがでない"],
  ])("uses only the manuscript reading for %s", (display, reading, unwanted) => {
    const prompt = { display, reading };
    const guide = new JapaneseTypingEngine(reading).getDisplayState().remainingRomaji;
    expect(type(prompt, guide)).toBe(reading);
    const engine = createWordEngine(prompt);
    const other = new JapaneseTypingEngine(unwanted).getDisplayState().remainingRomaji;
    expect([...other].every(key => engine.inputKey(key).accepted)).toBe(false);
    expect(wordKeystrokeRanges(prompt)).toEqual(wordKeystrokeRanges({ ...prompt, alternatives: [] }));
  });

  it("reserves みょうにち and さくじつ for the author's explicit readings", () => {
    const proverb = { display: "明日は我が身", reading: "あすはわがみ" };
    expect(createWordEngine(proverb).inputKey("m").accepted).toBe(false);
    expect(wordKeystrokeRanges(proverb)).toEqual([
      estimateKeystrokeBounds("あすはわがみ"), estimateKeystrokeBounds("あしたはわがみ"),
    ]);
    expect(createWordEngine(tomorrow).inputKey("m").accepted).toBe(false);
    const formal = { ...tomorrow, alternatives: ["みょうにちのあさ、"] };
    for (const spelling of ["myounichi", "myouniti", "milyouniti"]) type(formal, spelling + "noasa,");
    type({ display: "昨日は", reading: "きのうは", alternatives: ["さくじつは"] }, "sakujitsuha");
    type({ display: "明日", reading: "みょうにち" }, "myounichi");
    type({ display: "事情", reading: "じじょう" }, "jijou");
  });

  it("allows an author to opt a specific compound into an alternate reading", () => {
    const prompt = { display: "重複順列", reading: "ちょうふくじゅんれつ", alternatives: ["じゅうふくじゅんれつ"] };
    expect(type(prompt, "juufukujunretsu")).toBe("じゅうふくじゅんれつ");
    expect(type(prompt, "choufukujunretsu")).toBe("ちょうふくじゅんれつ");
  });

  it("keeps all viable readings through a miss, switching both guides on the distinguishing key", () => {
    const engine = createWordEngine(tomorrow);
    for (const key of "as") engine.inputKey(key);
    const before = engine.getDisplayState();
    expect(before).toMatchObject({ reading: "あしたのあさ、", remainingRomaji: "hitanoasa," });
    expect(engine.inputKey("x")).toEqual({ accepted: false, expectedKey: "h", wordCompleted: false });
    expect(engine.getDisplayState()).toEqual(before);
    expect(engine.inputKey("u").expectedKey).toBe("n");
    expect(engine.getDisplayState()).toMatchObject({ reading: "あすのあさ、", typedRomaji: "asu", remainingRomaji: "noasa," });
  });

  it("uses the author’s default first and lets explicit lists narrow or disable the dictionary", () => {
    const preferred = { ...tomorrow, reading: "あすのあさ、" };
    expect(createWordEngine(preferred).getDisplayState().remainingRomaji).toBe("asunoasa,");
    type(preferred, "ashitanoasa,");
    const limited = { ...tomorrow, alternatives: ["ミョウニチノアサ、"] };
    type(limited, "myounichinoasa,");
    const engine = createWordEngine(limited);
    for (const key of "as") engine.inputKey(key);
    expect(engine.inputKey("u").accepted).toBe(false);
    expect(wordKeystrokeRanges({ ...tomorrow, alternatives: [] })).toEqual([estimateKeystrokeBounds(tomorrow.reading)]);
    type({ display: "今日", reading: "きょう", alternatives: ["こんにち"] }, "konnnichi");
  });

  it("does not infer homographs, unrelated kana or ambiguous occurrences", () => {
    for (const [display, reading] of [
      ["人気", "にんき"], ["今日", "きょう"], ["あした", "あした"], ["明日香", "あすか"],
      ["一昨日", "いっさくじつ"], ["一昨日の朝", "いっさくじつのあさ"], ["身体検査", "しんたいけんさ"],
      ["明日のあした", "あしたのあした"], ["明日", "ほか"],
    ]) {
      expect(readingParts({ display, reading })).toEqual([{ display, readings: [reading] }]);
    }
  });

  it("preserves spaces in mixed input and still accepts independent readings", () => {
    const prompt = { display: "A 明日と早急", reading: "a あしたとさっきゅう" };
    type(prompt, "a ashitatosoukyuu");
    type(prompt, "a asutosoukyuu");
    expect(createWordEngine(prompt).getDisplayState().remainingRomaji).toBe("a ashitatosakkyuu");
    type({ display: "明日 早急", reading: "あした さっきゅう" }, "asu soukyuu");
  });

  it.each(["がらすいた", "がらすばん"])("keeps both readings of adjacent terms after %s", glass => {
    const prompt = { display: "ガラス板・早急", reading: glass + "さっきゅう" };
    for (const [first, kana] of [["garasuita", "がらすいた"], ["garasuban", "がらすばん"], ["garasubann", "がらすばん"]]) {
      expect(type(prompt, first + "sakkyuu")).toBe(kana + "さっきゅう");
      expect(type(prompt, first + "soukyuu")).toBe(kana + "そうきゅう");
    }
    const wrong = createWordEngine(prompt);
    expect([..."garasuinsakkyuu"].every(key => wrong.inputKey(key).accepted)).toBe(false);
  });

  it("does not cross into homophones in katakana or punctuation", () => {
    for (const [display, reading] of [
      ["(明日)バイアスを", "(みょうにち)ばいあすを"],
      ["「明日」のバイアスを", "「みょうにち」のばいあすを"],
      ["ミス明日トバイアスも", "みすみょうにちとばいあすも"],
    ]) expect(readingParts({ display, reading })).toEqual([{ display, readings: [reading] }]);
    type({ display: "(明日)アプリ", reading: "(あした)あぷり" }, "(asu)apuri");
  });

  it("keeps consecutive nasal-ending alternatives bounded even with silent separators", () => {
    const prompt = { display: Array(24).fill("ガラス板").join("・"), reading: "がらすばん".repeat(24) };
    const parts = readingParts(prompt);
    expect(parts.every(part => part.readings.length <= 2)).toBe(true);
    type(prompt, "garasubangarasuita".repeat(12));
  });

  it("keeps digraphs intact after variable nasal endings", () => {
    const prompt = { display: "ガラス板・重複", reading: "がらすばんちょうふく" };
    type(prompt, "garasubanchoufuku");
    type(prompt, "garasuitajuufuku");
  });

  it("allows a prefix of a longer reading at time-up, even in a gap between completed lengths", () => {
    const word = { display: "明日", reading: "あした" };
    const max = estimateKeystrokeBounds(word.reading).max;
    expect(isValidWordKeyCount(word, { correctKeys: 4, completed: true })).toBe(false);
    expect(isValidWordKeyCount(word, { correctKeys: 4, completed: false })).toBe(true);
    expect(isValidWordKeyCount(word, { correctKeys: max - 1, completed: false })).toBe(true);
    expect(isValidWordKeyCount(word, { correctKeys: max, completed: false })).toBe(false);
  });

  it("reuses counts only for the same prompt, excluding invalid totals before lookup", () => {
    const cache: WordKeyCountCache = new Map();
    const word = { id: "one", display: "明日", reading: "あした" };
    for (const correctKeys of [-1, 0.5, NaN, Infinity]) {
      expect(isValidWordKeyCount(word, { correctKeys, completed: false }, cache)).toBe(false);
    }
    expect(cache.size).toBe(0);
    const short = { correctKeys: 3, completed: true };
    expect(isValidWordKeyCount(word, short, cache)).toBe(true);
    const first = cache.get(word);
    for (const correctKeys of [3, 4, 5, 6, 7]) {
      const log = { correctKeys, completed: true };
      expect(isValidWordKeyCount(word, log, cache)).toBe(isValidWordKeyCount(word, log));
    }
    expect(cache.get(word)).toBe(first);
    expect(isValidWordKeyCount({ ...word, alternatives: [] }, short, cache)).toBe(false);
    expect(cache.size).toBe(2);
  });

  it("rejects impossible lengths inside one reading, including after a branch", () => {
    const guest = { display: "客", reading: "きゃく" };
    for (const spelling of ["kyaku", "kilyaku"]) type(guest, spelling);
    expect(wordKeystrokeRanges(guest)).toEqual([{ min: 5, max: 5 }, { min: 7, max: 7 }]);
    expect(isValidWordKeyCount(guest, { completed: true, correctKeys: 6 })).toBe(false);
    expect(isValidWordKeyCount(guest, { completed: false, correctKeys: 6 })).toBe(true);
    const prompt = { display: "客は明日", reading: "きゃくはあした" };
    type(prompt, "kyakuhaasu");
    type(prompt, "kilyakuhaashita");
    expect(isValidWordKeyCount(prompt, { completed: true, correctKeys: 11 })).toBe(false);
    expect(isValidWordKeyCount(prompt, { completed: true, correctKeys: 12 })).toBe(true);
  });

  it("keeps adjacent n, sokuon and number shortcuts working across branches", () => {
    expect(type({ display: "たぶん早急に", reading: "たぶんさっきゅうに" }, "tabunsoukyuuni")).toBe("たぶんそうきゅうに");
    type({ display: "あっ重複", reading: "あっちょうふく" }, "ajjuufuku");
    type({ display: "明日は一回", reading: "あしたはいっかい" }, "asuha1kai", true);
    type({ display: "二回目は明日", reading: "にかいめはあした" }, "2kaimehaasu", true);
  });

  it("handles independent variants without enumerating their Cartesian product", () => {
    const prompt = { display: "明日と".repeat(30), reading: "あしたと".repeat(30) };
    expect(readingParts(prompt)).toHaveLength(30);
    type(prompt, "asutoashitato".repeat(15));
  });

  it("preserves the first guide and the original scoring range for every existing pack", () => {
    const words = [...PRESET_PACKS.flatMap(pack => pack.words), ...Object.values(CHALLENGE_WORDS).flat()];
    for (const word of words) {
      const original = new JapaneseTypingEngine(word.reading).getDisplayState();
      const current = createWordEngine(word);
      expect(current.getDisplayState(), word.display).toEqual(original);
      const oldBounds = estimateKeystrokeBounds(word.reading);
      const next = wordKeystrokeRanges(word);
      for (const length of [oldBounds.min, oldBounds.max, original.remainingRomaji.length]) {
        expect(next.some(range => range.min <= length && range.max >= length), word.display).toBe(true);
      }
      for (const key of original.remainingRomaji) current.inputKey(key);
      expect(current.isCompleted(), word.display).toBe(true);
    }
  });
});
