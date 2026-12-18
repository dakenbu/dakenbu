import { describe, expect, it } from "vitest";
import { typingQueue } from "./typing-queue";

const words = ["あ", "い", "う", "え"].map((display, index) => ({ id: String(index), display, reading: display }));

describe("typingQueue", () => {
  it("keeps every segment in order, including repetitions, and stops after the last one", () => {
    const sequence = [words[2], words[0], words[0], words[1]];
    expect([...typingQueue(sequence, "ordered")]).toEqual(
      sequence.map((word, index) => ({ word, nextWord: sequence[index + 1] ?? null })),
    );
  });

  it("keeps Q1 and every next preview through timed reshuffles without mutating the pack", () => {
    const pack = [...words];
    const queue = typingQueue(pack, "timed");
    let expected = words[0];
    for (let round = 0; round < 5; round++) {
      const batch = [];
      for (let i = 0; i < words.length; i++) {
        const item = queue.next();
        if (item.done) throw new Error("timed queue ended");
        const { word, nextWord } = item.value;
        expect(word).toBe(expected);
        expect(nextWord).not.toBe(word);
        expect(nextWord).not.toBeNull();
        expected = nextWord!;
        batch.push(word);
      }
      expect(new Set(batch)).toEqual(new Set(words));
    }
    expect(pack).toEqual(words);
  });

  it("handles empty and single-item packs", () => {
    for (const mode of ["ordered", "timed"] as const) expect(typingQueue([], mode).next().done).toBe(true);
    const word = words[0];
    expect([...typingQueue([word], "ordered")]).toEqual([{ word, nextWord: null }]);
    expect(typingQueue([word], "timed").next().value).toEqual({ word, nextWord: word });
  });
});
