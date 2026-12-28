import { describe, expect, it } from "vitest";
import { LIVE_MAX_KEYS, type LivePack } from "../../shared/room-live";
import type { WordPlayLog } from "../../shared/types";
import { freezePack } from "./pack";
import { drawOrder, scoreRound } from "./scoring";

const word = (id: string) => ({ id, display: id, reading: id });
const source: LivePack = { id: "abc", title: "英字", words: ["a", "b", "c"].map(word) };
const pack = freezePack(source, Date.parse("2026-12-25T11:00:00+09:00"));
const order = drawOrder(pack);
function answer(count: number): WordPlayLog[] {
  return order.slice(0, count).map((index, i) => ({
    wordId: pack.words[index].id, correctKeys: i === 0 ? 11 : 1,
    completedAtMs: 1000 + i * 50, missKeys: 0, completed: true,
  }));
}

function expectValidLaps(sequence: number[]) {
  const indices = [1, 2, 3];
  expect(sequence).toHaveLength(LIVE_MAX_KEYS + 2);
  expect(sequence[0]).toBe(0);
  expect(sequence.slice(1)).not.toContain(0);
  for (let i = 1; i < sequence.length; i += indices.length) {
    const lap = sequence.slice(i, i + indices.length);
    expect(lap[0]).not.toBe(sequence[i - 1]);
    if (lap.length === indices.length) {
      expect(lap.sort()).toEqual(indices);
    } else {
      expect(new Set(lap).size).toBe(lap.length);
      for (const index of lap) expect(indices).toContain(index);
    }
  }
}

describe("live prompts", () => {
  it("freezes the greeting at the JST boundary and replaces the first daily prompt only once", () => {
    const daily = { ...source, id: "preset-ja-daily", words: [word("おはようございます"), ...source.words] };
    for (const [hour, expected] of [[10, "おはようございます"], [11, "こんにちは"], [17, "こんにちは"], [18, "こんばんは"]] as const) {
      const { words } = freezePack(daily, Date.parse(`2026-12-25T${hour}:00:00+09:00`));
      expect(words.map(w => w.display)).toEqual([expected, "a", "b", "c"]);
    }
    expect(daily.words).toHaveLength(4);
  });

  it("uses one greeting and one permutation of the remaining words per lap", () => {
    expectValidLaps(drawOrder(pack, () => 0));
  });

  it("swaps a repeated boundary word without losing a word from either lap", () => {
    let draw = 0;
    const sequence = drawOrder(pack, () => draw++ % 2 === 0 ? 0 : 0.99999);
    // The raw second shuffle starts with 1, the last word of the first lap.
    expect(sequence.slice(0, 7)).toEqual([0, 3, 2, 1, 2, 1, 3]);
    expectValidLaps(sequence);
  });

  it("allows 590 validated logs including konnnichiha, without the normal 500-log cap", () => {
    expect(scoreRound(pack, order, answer(590))).toEqual({ score: 6000, correctKeys: 600, accuracy: 100 });
    expect(scoreRound(pack, order, answer(1070))?.correctKeys).toBe(1080);
    expect(scoreRound(pack, order, answer(1071))).toBeNull();
  });

  it("counts a real partial word and calculates accuracy before display rounding", () => {
    const partial = { ...answer(1)[0], completedAtMs: 60000, completed: false, correctKeys: 5, missKeys: 1 };
    expect(scoreRound(pack, order, [partial])).toEqual({ score: 35, correctKeys: 5, accuracy: 83.3 });
    expect(scoreRound(pack, order, [{ ...partial, missKeys: 2 }])).toEqual({ score: 26, correctKeys: 5, accuracy: 71.4 });
    expect(scoreRound(pack, order, [])?.correctKeys).toBe(0);
    expect(scoreRound(pack, order, [{ ...partial, correctKeys: 0 }])?.correctKeys).toBe(0);
    expect(scoreRound(pack, order, [{ ...partial, correctKeys: 0, missKeys: 0 }])).toBeNull();
  });

  it("allows a partial word only at the end even when both logs have the same finish time", () => {
    const [first, second] = answer(2).map(log => ({ ...log, completedAtMs: 60000 }));
    const partial = { ...first, completed: false, correctKeys: 4 };
    expect(scoreRound(pack, order, [partial])?.correctKeys).toBe(4);
    expect(scoreRound(pack, order, [first, second])?.correctKeys).toBe(12);
    expect(scoreRound(pack, order, [partial, second])).toBeNull();
  });

  it("rejects an impossible count, wrong order, backwards or out-of-range times", () => {
    const [first, second, third] = answer(3);
    for (const logs of [
      [{ ...first, correctKeys: 1 }], [first, third, second], [second],
      [first, { ...second, completedAtMs: 999 }], [{ ...first, completedAtMs: 60001 }],
      [{ ...first, missKeys: -1 }], [{ ...first, completed: false, correctKeys: 2 }],
    ]) expect(scoreRound(pack, order, logs)).toBeNull();
  });
});
