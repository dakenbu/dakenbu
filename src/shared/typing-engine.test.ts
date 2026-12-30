import { describe, expect, it } from "vitest";
import {
  JapaneseTypingEngine,
  estimateKeystrokeBounds,
  estimateMinKeystrokes,
  normalizeReading,
} from "./typing-engine";

function typeAll(reading: string, keys: string) {
  const engine = new JapaneseTypingEngine(reading);
  const results = [];
  for (const ch of keys) {
    results.push(engine.inputKey(ch));
  }
  return { engine, results };
}

// A rejected key can be skipped while the remaining keys still complete the word.
function accepts(reading: string, keys: string) {
  const { engine, results } = typeAll(reading, keys);
  expect(results.every(r => r.accepted), keys).toBe(true);
  expect(engine.isCompleted(), keys).toBe(true);
}

describe("JapaneseTypingEngine", () => {
  it("offers exactly the next keys for the current spelling, including contextual kana", () => {
    const engine = new JapaneseTypingEngine("じ");
    expect(engine.nextKeys()).toEqual(["j", "z"]);
    expect(engine.inputKey("z").accepted).toBe(true);
    expect(engine.inputKey("a").accepted).toBe(false);
    expect(engine.nextKeys()).toEqual(["i"]);
    expect(engine.inputKey("i").wordCompleted).toBe(true);
    expect(engine.nextKeys()).toEqual([]);

    expect(typeAll("かんじ", "kan").engine.nextKeys()).toEqual(["j", "z", "n", "'"]);
    expect(typeAll("ほんや", "hon").engine.nextKeys()).toEqual(["n", "'"]);
    expect(typeAll("きって", "ki").engine.nextKeys()).toEqual(["t", "l", "x"]);
    expect(typeAll("しゃ", "si").engine.nextKeys()).toEqual(["l", "x"]);
  });

  it("accepts standard and alternate romaji variants (shi/si/ci, tsu/tu, fu/hu, chi/ti)", () => {
    expect(typeAll("しつふち", "shitsufuchi").engine.isCompleted()).toBe(true);
    expect(typeAll("しつふち", "situhuti").engine.isCompleted()).toBe(true);
    expect(typeAll("しつふち", "citsuhuchi").engine.isCompleted()).toBe(true);
  });

  it("handles digraphs and decomposed small kana inputs", () => {
    expect(typeAll("しゃしゅしょ", "shashusho").engine.isCompleted()).toBe(true);
    expect(typeAll("しゃしゅしょ", "syasyusyo").engine.isCompleted()).toBe(true);
    expect(typeAll("しゃしゅしょ", "silyasilyusilyo").engine.isCompleted()).toBe(true);
    expect(typeAll("しゃしゅしょ", "shixyashixyushixyo").engine.isCompleted()).toBe(true);
    expect(typeAll("ちゃちゅちょ", "chatyucyo").engine.isCompleted()).toBe(true);
    expect(typeAll("じゃじゅじょ", "jajyuzilyo").engine.isCompleted()).toBe(true);
  });

  it("handles sokuon (っ) with consonant doubling and explicit ltu/xtu", () => {
    expect(typeAll("きって", "kitte").engine.isCompleted()).toBe(true);
    expect(typeAll("きって", "kiltute").engine.isCompleted()).toBe(true);
    expect(typeAll("きって", "kixtsute").engine.isCompleted()).toBe(true);
    expect(typeAll("まっちゃ", "maccha").engine.isCompleted()).toBe(true);
    expect(typeAll("まっちゃ", "mattya").engine.isCompleted()).toBe(true);
    expect(typeAll("まっちゃ", "maltutya").engine.isCompleted()).toBe(true);
    expect(typeAll("ざっし", "zasshi").engine.isCompleted()).toBe(true);
    expect(typeAll("ざっし", "zassi").engine.isCompleted()).toBe(true);
    expect(typeAll("ざっし", "zacci").engine.isCompleted()).toBe(true);
  });

  it("handles hatsuon (ん) with single n before consonants and nn before vowels/y/n/end", () => {
    // Before consonant: both single n and nn work
    for (const keys of ["shinchoku", "shinnchoku", "sintyoku", "sinntyoku"]) accepts("しんちょく", keys);

    // Before vowel / y / n / end: single n MUST NOT complete early
    expect(typeAll("ほんや", "honya").engine.isCompleted()).toBe(false);
    accepts("ほんや", "honnya");
    accepts("ほんや", "hoxnya");

    expect(typeAll("こんな", "kona").engine.isCompleted()).toBe(false);
    const short = typeAll("こんな", "konna");
    expect(short.results.at(-1)?.accepted).toBe(false);
    expect(short.engine.isCompleted()).toBe(false);
    const konna = new JapaneseTypingEngine("こんな");
    expect(konna.getDisplayState().remainingRomaji).toBe("konnna");
    expect(estimateKeystrokeBounds("こんな")).toEqual({ min: 6, max: 6 });
    for (const key of "konnna") expect(konna.inputKey(key).accepted).toBe(true);
    expect(konna.isCompleted()).toBe(true);

    const ani = typeAll("あんい", "ani");
    expect(ani.engine.isCompleted()).toBe(false);
    const annni = typeAll("あんい", "annni");
    expect(annni.results.every((r) => r.accepted)).toBe(false);
    accepts("あんい", "anni");

    // End of word requires nn / xn / n'
    expect(typeAll("ろんぶん", "ronbun").engine.isCompleted()).toBe(false);
    for (const keys of ["ronbunn", "ronbuxn", "ronbun'"]) accepts("ろんぶん", keys);
  });

  it("supports mixed alphanumeric passthrough and long vowel mark", () => {
    accepts("apiれんけい", "apirenkei");
    accepts("こーひー", "ko-hi-");
    accepts("けいさんりょうo(n log n)", "keisanryouo(n log n)");
    accepts("gitでぷるりくえすと", "gitdepururikuesuto");
  });

  it("rejects wrong keys without corrupting engine state", () => {
    const engine = new JapaneseTypingEngine("こうばい");
    expect(engine.inputKey("k").accepted).toBe(true);
    expect(engine.inputKey("z").accepted).toBe(false);
    expect(engine.getDisplayState().typedRomaji).toBe("k");
    expect(engine.getDisplayState().remainingRomaji).toBe("oubai");
    expect(engine.inputKey("o").accepted).toBe(true);
    expect(engine.inputKey("u").accepted).toBe(true);
    expect(engine.inputKey("b").accepted).toBe(true);
    expect(engine.inputKey("a").accepted).toBe(true);
    const last = engine.inputKey("i");
    expect(last.accepted).toBe(true);
    expect(last.wordCompleted).toBe(true);
  });

  it("normalizes katakana and full-width ASCII cleanly", () => {
    expect(normalizeReading("ＡＰＩ・テスト")).toBe("API・てすと");
    expect(estimateMinKeystrokes("こうばいこうかほう")).toBeGreaterThan(10);
  });

  it("computes exact keystroke bounds across kunrei and hepburn variants", () => {
    // し: si (2) .. shi (3)
    expect(estimateKeystrokeBounds("し")).toEqual({ min: 2, max: 3 });
    // しつふち: situhuti (8) .. shitsufuchi (11)
    expect(estimateKeystrokeBounds("しつふち")).toEqual({ min: 8, max: 11 });
    // python: exact 6..6
    expect(estimateKeystrokeBounds("python")).toEqual({ min: 6, max: 6 });
    // しゃ: sha (3) .. shi+lya (6)
    expect(estimateKeystrokeBounds("しゃ")).toEqual({ min: 3, max: 6 });
  });
});
