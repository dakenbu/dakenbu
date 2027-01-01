import { kanaKeys } from "../../shared/kana-layout";
import { JapaneseTypingEngine, type TypingDisplayState } from "../../shared/typing-engine";
import type { WordItem } from "../../shared/types";
import { createWordEngine } from "../../shared/word-typing";
import { prepareKanaWords, roundWord, type RoundGuide } from "../lib/round-word";
import { authorReadings, memoryMode, type Round } from "./classics";

// Only the readings adopted for this edition count. An explicit empty list
// also opts out of the shared dictionary for the poem and its lower verses.
function oguraWord({ item, mode }: Round): WordItem {
  const parts = memoryMode(mode) ? item.segments.slice(3) : item.segments;
  return mode === "author"
    ? { id: item.id, display: item.author, reading: item.authorReading, alternatives: authorReadings(item).slice(1) }
    : { id: item.id, display: parts.map(p => p.text).join(""), reading: parts.map(p => p.reading).join(""), alternatives: [] };
}

export function createOguraTyping(round: Round) {
  const word = oguraWord(round);
  return { word, engine: createWordEngine(word) };
}

export function createOguraKana(round: Round) {
  const word = oguraWord(round);
  const prepared = prepareKanaWords([word]);
  if (!prepared) throw new Error("かな入力に対応していない読みです: " + word.id);
  const engine = roundWord(word, true, prepared);

  // The shared guide has one label per stroke, including a separate voicing mark.
  let end = 0;
  const ends = memoryMode(round.mode) ? [] : round.item.segments.map(({ reading }) => {
    for (const ch of reading) end += kanaKeys(ch)!.length;
    return end;
  });
  function guide({ typed, remaining, nextKey }: RoundGuide, showModel: boolean) {
    if (!showModel) return { typed };
    const index = ends.findIndex(boundary => typed.length < boundary);
    if (index < 0) return { typed, remaining, nextKey };
    return { index, typed: typed.slice(ends[index - 1] ?? 0), remaining: remaining.slice(0, ends[index] - typed.length), nextKey };
  }
  return { engine, guide };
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
