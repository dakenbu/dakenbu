import { describe, expect, it } from "vitest";
import { roomGreeting, roomRound } from "../../shared/room-greeting";
import { typingQueue } from "./typing-queue";

const at = (time: string) => Date.parse(`2026-12-19T${time}:00+09:00`);

describe("room opening prompt", () => {
  it.each([
    ["04:59", "こんばんは"], ["05:00", "おはようございます"],
    ["10:59", "おはようございます"], ["11:00", "こんにちは"],
    ["17:59", "こんにちは"], ["18:00", "こんばんは"],
  ])("uses JST at %s", (time, display) => {
    expect(roomGreeting(at(time))).toMatchObject({ display, reading: display });
  });

  it("replaces the daily greeting and preserves all custom prompts", () => {
    const pack = ["おはようございます", "あ", "い"].map((display, i) => ({ id: String(i), display, reading: display }));
    expect(roomRound("preset-ja-daily", pack, at("12:00")).words).toEqual(pack.slice(1));
    const { openingWord, words } = roomRound("custom", pack, at("12:00"));
    const queue = typingQueue(words, "timed", openingWord);
    const take = () => {
      const item = queue.next();
      if (item.done) throw new Error("queue ended");
      return item.value;
    };
    let item = take();
    expect(item.word).toBe(openingWord);
    for (let round = 0; round < 2; round++) {
      const batch = [];
      for (const _ of pack) {
        const preview = item.nextWord;
        item = take();
        expect(item.word).toBe(preview);
        batch.push(item.word);
      }
      expect(new Set(batch)).toEqual(new Set(pack));
    }
  });
});
