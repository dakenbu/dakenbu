import { describe, expect, it } from "vitest";
import { PRESET_PACKS } from "./presets";
import { JapaneseTypingEngine } from "./typing-engine";

const VALID_READING_REGEX = /^[\u3041-\u3096ーa-z0-9\-_.,/:!?+() ]+$/;

describe("PRESET_PACKS integrity", () => {
  it("has 300 prompts in each of the three standard packs", () => {
    expect(PRESET_PACKS).toHaveLength(3);
    expect(Object.fromEntries(PRESET_PACKS.map(pack => [pack.id, pack.words.length]))).toEqual({
      "preset-ja-daily": 300, "preset-ja-academic": 300, "preset-ja-it-ai": 300,
    });
  });

  it.each([
    ["preset-ja-daily", "おはようございます", "また明日がんばりましょう", "あと五分だけ寝かせて"],
    ["preset-ja-academic", "本研究の目的は", "査読者の視点で読み直す", "通説を問い直す"],
    ["preset-ja-it-ai", "勾配降下法", "オープンソースへの貢献", "配列の添え字と要素"],
  ])("%s appends prompts of similar length after the original 100", (id, first, hundredth, next) => {
    const { words } = PRESET_PACKS.find(pack => pack.id === id)!;
    expect(words[0].display).toBe(first);
    expect(words[99].display).toBe(hundredth);
    expect(words[100].display).toBe(next);

    const lengths = words.map(word => new JapaneseTypingEngine(word.reading).getDisplayState().remainingRomaji.length);
    const average = (values: number[]) => values.reduce((sum, n) => sum + n, 0) / values.length;
    const original = lengths.slice(0, 100);
    const additions = lengths.slice(100);
    expect(Math.abs(average(additions) - average(original))).toBeLessThan(1);
    expect(Math.max(...additions)).toBeLessThanOrEqual(Math.max(...original));
  });

  it("includes a result note for every specialist prompt and preserves literal ASCII in the reading", () => {
    const ascii = (text: string) => text.toLowerCase().replace(/[^ -~]/g, "");
    for (const pack of PRESET_PACKS) {
      if (pack.id === "preset-ja-daily") continue;
      for (const word of pack.words) {
        expect(word.hint?.trim(), word.display).toBeTruthy();
        expect(ascii(word.reading), word.display).toBe(ascii(word.display));
      }
    }
  });

  it("contains unique, valid, fully typeable words in each pack", () => {
    for (const pack of PRESET_PACKS) {
      const displays = new Set<string>();
      const readings = new Set<string>();

      for (const word of pack.words) {
        expect(word.display.trim().length).toBeGreaterThan(0);
        expect(
          VALID_READING_REGEX.test(word.reading),
          `Invalid reading in ${pack.id}: ${word.display} -> "${word.reading}"`,
        ).toBe(true);

        expect(displays.has(word.display), `Duplicate display in ${pack.id}: ${word.display}`).toBe(
          false,
        );
        expect(readings.has(word.reading), `Duplicate reading in ${pack.id}: ${word.reading}`).toBe(
          false,
        );
        displays.add(word.display);
        readings.add(word.reading);

        // Verify JapaneseTypingEngine can type every single word cleanly to completion
        const engine = new JapaneseTypingEngine(word.reading);
        const guide = engine.getDisplayState().remainingRomaji;
        expect(guide.length, `Empty romaji guide for ${word.reading}`).toBeGreaterThan(0);
        for (const ch of guide) {
          const res = engine.inputKey(ch);
          expect(res.accepted, `Guide char "${ch}" rejected for "${word.reading}"`).toBe(true);
        }
        expect(engine.isCompleted(), `Engine did not complete "${word.reading}"`).toBe(true);
      }
    }
  });
});
