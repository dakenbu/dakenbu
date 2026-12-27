import { expect, it } from "vitest";
import { CHALLENGE_IDS } from "./challenges";
import { CHALLENGE_WORDS } from "./physics-words";
import { kanaKeys } from "./kana-layout";
import { prepareKanaPack, isValidKanaKeyCount } from "./kana-input-engine";
import { createWordEngine, isValidWordKeyCount } from "./word-typing";
import { firstAt, typingQueue } from "./typing-queue";

it.each(CHALLENGE_IDS)("finishes every %s public prompt using both guides and verifies the actual stroke counts", topic => {
  const words = CHALLENGE_WORDS[topic];
  const prepared = prepareKanaPack(words);
  if (!prepared.ok) throw new Error(JSON.stringify(prepared));
  expect(new Set(words.map(word => word.id)).size).toBe(words.length);
  for (const [i, word] of words.entries()) {
    const roman = createWordEngine(word);
    const letters = roman.getDisplayState().remainingRomaji;
    for (const letter of letters) {
      if (!roman.inputKey(letter).accepted) throw new Error(word.display);
    }
    expect(roman.isCompleted(), word.display).toBe(true);
    expect(isValidWordKeyCount(word, { completed: true, correctKeys: letters.length })).toBe(true);
    const prompt = prepared.prompts[i];
    const kana = prompt.createEngine();
    const strokes = kana.getDisplayState().remaining;
    for (const stroke of strokes) {
      if (kana.inputKey(stroke).kind !== "hit") throw new Error(word.display);
    }
    expect(kana.isCompleted(), word.display).toBe(true);
    expect(isValidKanaKeyCount(prompt, { completed: true, correctKeys: strokes.length })).toBe(true);
    expect(isValidKanaKeyCount(prompt, { completed: false, correctKeys: Math.max(...prompt.completionCounts) })).toBe(false);
  }
});

it("accepts the other reading of 依存 and an alternate roman spelling", () => {
  const word = CHALLENGE_WORDS.physics.find(w => w.display === "初期値に依存する")!;
  const roman = createWordEngine(word);
  const letters = "syokitiniisonsuru";
  for (const letter of letters) expect(roman.inputKey(letter).accepted).toBe(true);
  expect(roman.isCompleted()).toBe(true);
  expect(isValidWordKeyCount(word, { correctKeys: letters.length, completed: true })).toBe(true);
  const pack = prepareKanaPack([word]);
  if (!pack.ok) throw new Error(JSON.stringify(pack));
  const kana = pack.prompts[0].createEngine();
  const strokes = [..."しょきちにいそんする"].flatMap(ch => kanaKeys(ch)!);
  for (const key of strokes) expect(kana.inputKey(key).kind).toBe("hit");
  expect(kana.isCompleted()).toBe(true);
  expect(isValidKanaKeyCount(pack.prompts[0], { correctKeys: strokes.length, completed: true })).toBe(true);
});

it.each([2, 3, 7])("replays seeded rounds of %i without duplicating or changing the preview", length => {
  const words = CHALLENGE_WORDS.quantum.slice(0, length);
  for (const seed of [0, 1, 0xffffffff]) {
    const a = typingQueue(firstAt(words, 1), "timed", undefined, seed);
    const b = typingQueue(firstAt(words, 1), "timed", undefined, seed);
    let expected = words[1];
    for (let round = 0; round < 10; round++) {
      const seen = new Set();
      for (let i = 0; i < length; i++) {
        const step = a.next();
        if (step.done) throw new Error("timed queue ended early");
        expect(step).toEqual(b.next());
        const { word, nextWord } = step.value;
        expect(word).toBe(expected);
        expect(nextWord).not.toBe(word);
        expected = nextWord!;
        seen.add(word.id);
      }
      expect(seen.size).toBe(length);
    }
  }
});
