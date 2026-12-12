import { describe, expect, it } from "vitest";
import { PRESET_PACKS } from "./presets";
import { JapaneseTypingEngine } from "./typing-engine";

const VALID_READING_REGEX = /^[\u3041-\u3096ーa-z0-9\-_.,/:!?+() ]+$/;

describe("PRESET_PACKS integrity", () => {
  it("contains 3 preset packs with 100 unique, valid, fully typeable words each", () => {
    expect(PRESET_PACKS).toHaveLength(3);

    for (const pack of PRESET_PACKS) {
      expect(pack.words, `${pack.id} word count`).toHaveLength(100);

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
