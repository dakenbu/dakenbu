import { JapaneseTypingEngine, type TypingDisplayState } from "../../shared/typing-engine";
import type { WordItem } from "../../shared/types";
import { createWordEngine } from "../../shared/word-typing";
import { authorReadings, memoryMode, type Round } from "./classics";

// Only the readings adopted for this edition count. An explicit empty list
// also opts out of the shared dictionary for the poem and its lower verses.
export function createOguraTyping({ item, mode }: Round) {
  const parts = memoryMode(mode) ? item.segments.slice(3) : item.segments;
  const word: WordItem = mode === "author"
    ? { id: item.id, display: item.author, reading: item.authorReading, alternatives: authorReadings(item).slice(1) }
    : { id: item.id, display: parts.map(p => p.text).join(""), reading: parts.map(p => p.reading).join(""), alternatives: [] };
  return { word, engine: createWordEngine(word) };
}

// Only the full poem judges keys. The default guides of its untouched suffixes
// tell us where to cut the live guide, even after a different spelling.
export function createPhraseGuide(segments: Round["item"]["segments"]) {
  const reading = segments.map(part => part.reading).join("");
  let end = 0;
  const boundaries = segments.map(part => {
    end += part.reading.length;
    // Include a final ん for context: んう can suggest n + wu, んな needs nn + na.
    const nasal = part.reading.endsWith("ん");
    const rest = new JapaneseTypingEngine(reading.slice(nasal ? end - 1 : end)).getDisplayState().remainingRomaji;
    return { end, tail: nasal ? rest.replace(/^nn?/, "") : rest };
  });

  let index = 0;
  let start = 0;
  let previousKana = 0;
  return ({ kanaIndex, typedRomaji, remainingRomaji, isCompleted }: TypingDisplayState) => {
    if (isCompleted) return;
    // A single n can expose the next phrase before kanaIndex advances.
    // If nn or n' then confirms just the ん, move the cut forward again.
    const crossed = boundaries.findIndex(({ end, tail }) => previousKana < end &&
      (kanaIndex === end || (kanaIndex === end - 1 && remainingRomaji === tail)));
    if (crossed !== -1) {
      index = crossed + 1;
      start = typedRomaji.length;
    }
    previousKana = kanaIndex;
    const { tail } = boundaries[index];
    // Choosing x for ん can change the following wu back to u. Only n is left.
    const length = remainingRomaji.endsWith(tail) ? remainingRomaji.length - tail.length : 1;
    return { index, typed: typedRomaji.slice(start), remaining: remainingRomaji.slice(0, length) };
  };
}

export function oguraGuide(state: TypingDisplayState, showModel: boolean) {
  const { typedRomaji, reading, kanaIndex, remainingRomaji } = state;
  return {
    typed: typedRomaji,
    confirmed: reading.slice(0, kanaIndex),
    ...(showModel && { reading: reading.slice(kanaIndex), remaining: remainingRomaji }),
  };
}
