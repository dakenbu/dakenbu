import type { TypingDisplayState } from "../../shared/typing-engine";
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

export function oguraGuide(state: TypingDisplayState, showModel: boolean) {
  const { typedRomaji, reading, kanaIndex, remainingRomaji } = state;
  return {
    typed: typedRomaji,
    confirmed: reading.slice(0, kanaIndex),
    ...(showModel && { reading: reading.slice(kanaIndex), remaining: remainingRomaji }),
  };
}
