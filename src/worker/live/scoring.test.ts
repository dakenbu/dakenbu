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

describe("live prompts", () => {
  it("freezes the greeting at the JST boundary and replaces the first daily prompt only once", () => {
    const daily = { ...source, id: "preset-ja-daily", words: [word("おはようございます"), ...source.words] };
    for (const [hour, expected] of [[10, "おはようございます"], [11, "こんにちは"], [17, "こんにちは"], [18, "こんばんは"]] as const) {
      const { words } = freezePack(daily, Date.parse(`2026-12-25T${hour}:00:00+09:00`));
      expect(words.map(w => w.display)).toEqual([expected, "a", "b", "c"]);
    }
    expect(daily.words).toHaveLength(4);
  });

  it("uses the same sequence across lap boundaries, even if shuffle repeats a boundary word", () => {
    const sequence = drawOrder(pack, () => 0);
    expect(sequence).toHaveLength(LIVE_MAX_KEYS + 2);
    expect(sequence[0]).toBe(0);
    expect(sequence.slice(1)).not.toContain(0);
    for (let i = 1; i + 2 < sequence.length; i += 3) {
      expect(sequence[i - 1]).not.toBe(sequence[i]);
      expect(sequence.slice(i, i + 3).sort()).toEqual([1, 2, 3]);
    }
  });

  it("allows 590 validated logs including konnnichiha, without the normal 500-log cap", () => {
    expect(scoreRound(pack, order, answer(590))).toEqual({ score: 6000, correctKeys: 600, accuracy: 100 });
    expect(scoreRound(pack, order, answer(1070))?.correctKeys).toBe(1080);
    expect(scoreRound(pack, order, answer(1071))).toBeNull();
  });

  it("counts a real partial word and calculates accuracy before display rounding", () => {
    const partial = { ...answer(1)[0], completedAtMs: 60000, completed: false, correctKeys: 5, missKeys: 1 };
    expect(scoreRound(pack, order, [partial])).toEqual({ score: 35, correctKeys: 5, accuracy: 83.3 });
    expect(scoreRound(pack, order, [])?.correctKeys).toBe(0);
    expect(scoreRound(pack, order, [{ ...partial, correctKeys: 0 }])?.correctKeys).toBe(0);
    expect(scoreRound(pack, order, [{ ...partial, correctKeys: 0, missKeys: 0 }])).toBeNull();
  });

  it("rejects an impossible count, wrong order, non-final partial, backwards or out-of-range times", () => {
    const [first, second, third] = answer(3);
    for (const logs of [
      [{ ...first, correctKeys: 1 }], [first, third, second], [second],
      [{ ...first, completed: false, correctKeys: 4, completedAtMs: 60000 }, second],
      [first, { ...second, completedAtMs: 999 }], [{ ...first, completedAtMs: 60001 }],
      [{ ...first, missKeys: -1 }], [{ ...first, completed: false, correctKeys: 2 }],
    ]) expect(scoreRound(pack, order, logs)).toBeNull();
  });
});
