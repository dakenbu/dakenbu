import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";
import commonReadings from "../../data/reading-variants.json";
import { passageWords, published } from "../client/practice/catalog";
import { isValidKanaKeyCount, prepareKanaPack, prepareKanaPrompt, type PreparedKanaPrompt } from "./kana-input-engine";
import { kanaKeys } from "./kana-layout";
import { CHALLENGE_WORDS } from "./physics-words";
import { PRESET_PACKS } from "./presets";
import { kanaReadingParts, type ReadingPrompt } from "./reading-variants";
import { normalizeReading } from "./typing-engine";

// Drive a chosen reading independently of any other branches in the word.
// The keycap rows themselves are checked against fixed vectors in the unit tests.
function play(prompt: PreparedKanaPrompt, reading: string) {
  // An expanded dictionary option need not satisfy the length cap on raw input.
  const keys = [...reading].flatMap(character => {
    const strokes = kanaKeys(character);
    assert(strokes, character);
    return strokes;
  });
  assert.equal(keys.length, reading.normalize("NFD").length);
  const engine = prompt.createEngine();
  for (const [i, key] of keys.entries()) {
    const before = engine.getDisplayState();
    assert.equal(before.typed.length, i);
    const first = before.choices[0];
    assert.equal(first.code, before.remaining[0].code);
    assert.equal(first.shift, before.remaining[0].shift);
    assert(before.choices.some(choice => choice.code === key.code && choice.shift === key.shift));
    assert(isValidKanaKeyCount(prompt, { correctKeys: i, completed: false }));
    const miss = engine.inputKey({ code: "KeyT", shift: true }); // No shifted label at this position.
    assert.equal(miss.kind, "miss");
    assert.equal(miss.completedNow, false);
    assert.deepEqual(miss.state, before);
    const hit = engine.inputKey(key);
    assert.equal(hit.kind, "hit");
    assert.equal(hit.completedNow, i === keys.length - 1);
    assert.equal(hit.state.typed.length, i + 1);
  }
  const end = engine.getDisplayState();
  assert.equal(end.reading, reading);
  assert.equal(end.kanaIndex, reading.length);
  assert.deepEqual(end.typed, keys);
  assert(engine.isCompleted());
  assert(isValidKanaKeyCount(prompt, { correctKeys: keys.length, completed: true }));
  return keys.length;
}

const endurance = import.meta.glob<ReadingPrompt[]>("../../data/endurance/*.json", { eager: true, import: "default" });
const packs: Record<string, ReadingPrompt[]> = {
  standard: PRESET_PACKS.flatMap(pack => pack.words),
  endurance: Object.values(endurance).flat(),
  courses: Object.values(CHALLENGE_WORDS).flat(),
  passages: published.flatMap(passageWords),
};

// Exercise the same candidate enumeration as the published corpus checks.
// Vary one section at a time so this stays linear in the number of options.
function testReadings(word: ReadingPrompt) {
  const normalize = (s: string) => normalizeReading(s.normalize("NFKC")).toLowerCase();
  const primary = normalize(word.reading);
  const parts = word.alternatives === undefined
    ? kanaReadingParts(word.display, primary)
    : [[primary, ...word.alternatives.map(normalize)]];
  const readings = new Set([primary]);
  for (const [i, part] of parts.entries()) {
    for (const option of part.slice(1)) {
      readings.add(parts.map((p, j) => i === j ? option : p[0]).join(""));
    }
  }
  return { primary, parts, readings };
}

it.each([
  ["明日か", "あしたｶ", "あしたか", "あすか"],
  ["早急か", "さっきゅうｶ", "さっきゅうか", "そうきゅうか"],
  ["ガラス板に残した跡だ。", "がらすいたにのこしたあとだ。", "がらすいたにのこしたあとだ。", "がらすばんにのこしたあとだ。"],
  ["温度に依存するため、", "おんどにいぞんするため、", "おんどにいぞんするため、", "おんどにいそんするため、"],
])("matches both expected readings for %s", (display, reading, primary, other) => {
  const word = { display, reading };
  const result = prepareKanaPrompt(word);
  assert(result.ok);
  expect([...testReadings(word).readings]).toEqual([primary, other]);
  play(result.prompt, primary);
  play(result.prompt, other);
});

it("can play a dictionary reading beyond the 256-unit limit on user input", () => {
  const tail = "か".repeat(254);
  const result = prepareKanaPrompt({ display: "明日" + tail, reading: "あす" + tail });
  assert(result.ok);
  expect(result.prompt.completionCounts).toEqual([256, 257]);
  expect(play(result.prompt, "あす" + tail)).toBe(256);
  expect(play(result.prompt, "あした" + tail)).toBe(257);
});

describe("published words", () => {
  for (const [name, words] of Object.entries(packs)) {
    it("prepares and plays the main and alternate readings in " + name, () => {
      expect(words.length).toBeGreaterThan(0);
      const result = prepareKanaPack(words);
      if (!result.ok) throw Error(JSON.stringify({ name, word: words[result.wordIndex], result }));
      expect(result.prompts).toHaveLength(words.length);
      for (const [index, word] of words.entries()) {
        const prompt: PreparedKanaPrompt = result.prompts[index];
        const { primary, parts, readings } = testReadings(word);
        assert.equal(prompt.createEngine().getDisplayState().reading, primary);
        const lengths = new Set([...readings].map(reading => play(prompt, reading)));
        if (parts.filter(part => part.length > 1).length <= 1) {
          assert.deepEqual(prompt.completionCounts, [...lengths].sort((a, b) => a - b));
        }
      }
    });
  }
});

it("keeps both dictionary choices independent for every pair of terms, including a silent dot", () => {
  const terms = Object.entries(commonReadings).flatMap(([display, options]) =>
    options.map(reading => ({ display, options, reading })));
  for (const a of terms) for (const b of terms) {
    for (const [display, spoken] of [["と", "と"], ["・", "・"], ["・", ""], ["　", " "], ["、", "、"]]) {
      const word = { display: a.display + display + b.display, reading: a.reading + spoken + b.reading };
      const result = prepareKanaPrompt(word);
      assert(result.ok, JSON.stringify(word));
      const counts = new Set<number>();
      for (const left of a.options) for (const right of b.options) {
        counts.add(play(result.prompt, left + spoken + right));
      }
      assert.deepEqual(result.prompt.completionCounts, [...counts].sort((x, y) => x - y));
    }
  }
});
