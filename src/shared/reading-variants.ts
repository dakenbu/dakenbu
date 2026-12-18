import commonReadings from "../../data/reading-variants.json";
import { normalizeReading } from "./typing-engine";
import type { WordItem } from "./types";

export type ReadingPrompt = Pick<WordItem, "display" | "reading" | "alternatives">;

// Only interchangeable readings belong here. Domain-specific pronunciations
// and changes of register are up to the author of each prompt.
const dictionary = Object.entries(commonReadings).map(([term, options]) => ({
  term, options, spelling: new RegExp(term, "g"), pronunciation: new RegExp(options.join("|"), "g"),
}));

export interface ReadingPart {
  display: string;
  readings: string[];
}

// The first reading in each part is always the author's guide. An explicit
// list (including []) overrides automatic expansion for the entire prompt.
export function readingParts({ display, reading, alternatives }: ReadingPrompt): ReadingPart[] {
  const primary = normalizeReading(reading);
  if (alternatives !== undefined) {
    const readings = new Set([primary, ...alternatives.map(normalizeReading).filter(Boolean)]);
    return [{ display, readings: [...readings] }];
  }

  const matches: { written: number; start: number; original: string; options: readonly string[] }[] = [];
  for (const { term, options, spelling, pronunciation } of dictionary) {
    if (!display.includes(term)) continue;
    const occurrences = [...display.matchAll(spelling)];
    const hits = [...primary.matchAll(pronunciation)];
    // Do not replace a homophone when the spelling and reading cannot be aligned.
    if (hits.length !== occurrences.length) continue;
    for (const [i, hit] of hits.entries()) {
      const written = occurrences[i].index;
      const start = hit.index;
      if ((written === 0) !== (start === 0)) continue;
      if ((written + term.length === display.length) !== (start + hit[0].length === primary.length)) continue;
      // A reading for a standalone word need not hold inside a compound
      // (磁場依存性, 重複順列) or name (明日香).
      const previous = display[written - 1];
      const next = display[written + term.length];
      if (/\p{Script=Han}/u.test((previous ?? "") + (next ?? ""))) continue;
      if (previous && /[ぁ-ゖ]/.test(previous) && previous !== primary[start - 1]) continue;
      if (next && /[ぁ-ゖ]/.test(next) && next !== primary[start + hit[0].length]) continue;
      matches.push({ written, start, original: hit[0], options });
    }
  }
  matches.sort((a, b) => a.written - b.written);
  const parts: ReadingPart[] = [];
  let from = 0;
  let displayFrom = 0;
  let readings = [""];
  for (const { written, start, original, options } of matches) {
    if (start < from) return [{ display, readings: [primary] }];
    // A preceding ん or っ needs the first kana of the following branch.
    const prefix = primary.slice(from, start);
    // Each engine trims its reading. Never split off an intentional space.
    if (/\s[んっ]*$/.test(prefix)) continue;
    const before = readings.map(value => value + prefix);
    const carry = before[0].match(/[んっ]+$/)?.[0] ?? "";
    if (before[0].length > carry.length) {
      parts.push({
        display: display.slice(displayFrom, written),
        readings: before.map(value => value.slice(0, value.length - carry.length)),
      });
    }
    readings = [original, ...options.filter(value => value !== original)].map(value => carry + value);
    from = start + original.length;
    displayFrom = written;
  }
  parts.push({ display: display.slice(displayFrom), readings: readings.map(value => value + primary.slice(from)) });
  return parts;
}
