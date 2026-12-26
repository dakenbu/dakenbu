import commonReadings from "../../data/reading-variants.json" with { type: "json" };
import { normalizeReading } from "./typing-engine.ts";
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

// Compare kana, spaces and symbols at the edge of a known reading. A
// neighboring kanji has no fixed pronunciation. The caller decides whether
// adjacent kanji are allowed (counters) or make a compound (dictionary).
export function matchesReadingEdge(written: string | undefined, spoken: string | undefined) {
  if (!written || !spoken) return written === spoken;
  if (/\p{Script=Han}/u.test(written)) return true;
  if (/\s/.test(written)) return spoken === " ";
  const symbol = (ch: string) => ch.toLowerCase().replace("、", ",").replace("。", ".").replace("・", "/");
  return symbol(normalizeReading(written)) === symbol(spoken);
}

function dictionaryMatches(display: string, primary: string) {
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
      const silentDot = (ch: string | undefined) => ch === "・" && !/[・/]/.test(primary);
      if (!silentDot(previous) && !matchesReadingEdge(previous, primary[start - 1])) continue;
      if (!silentDot(next) && !matchesReadingEdge(next, primary[start + hit[0].length])) continue;
      matches.push({ written, start, original: hit[0], options });
    }
  }
  return matches.sort((a, b) => a.written - b.written);
}

// Kana can finish ん and っ independently. Keep each matched term and
// the text up to the next match together, even across a silent middle dot.
export function kanaReadingParts(display: string, primary: string): string[][] {
  const matches = dictionaryMatches(display, primary);
  if (!matches.length) return [[primary]];
  const parts: string[][] = [];
  if (matches[0].start > 0) parts.push([primary.slice(0, matches[0].start)]);
  for (const [index, { start, original, options }] of matches.entries()) {
    const end = start + original.length;
    const next = matches[index + 1]?.start ?? primary.length;
    if (next < end) return [[primary]];
    const tail = primary.slice(end, next);
    parts.push([original, ...options.filter(value => value !== original)].map(value => value + tail));
  }
  return parts;
}

const dependentTail = (value: string) => value.match(/[んっ]+$/)?.[0] ?? "";

// The first reading in each part is always the author's guide. An explicit
// list (including []) overrides automatic expansion for the entire prompt.
export function readingParts({ display, reading, alternatives }: ReadingPrompt): ReadingPart[] {
  const primary = normalizeReading(reading);
  if (alternatives !== undefined) {
    const readings = new Set([primary, ...alternatives.map(normalizeReading).filter(Boolean)]);
    return [{ display, readings: [...readings] }];
  }

  const matches = dictionaryMatches(display, primary);
  const parts: ReadingPart[] = [];
  let from = 0;
  let displayFrom = 0;
  let readings = [""];
  for (const { written, start, original, options } of matches) {
    if (start < from) return [{ display, readings: [primary] }];
    // A preceding ん or っ needs the first kana of the following branch.
    const prefix = primary.slice(from, start);
    const before = readings.map(value => value + prefix);
    let after = [original, ...options.filter(value => value !== original)];
    const carry = dependentTail(before[0]);
    if (before.some(value => dependentTail(value) !== carry)) {
      // がらすばん and がらすいた cannot both give up the last kana.
      // Move a shared initial kana to the left, or join just this pair
      // when the next term has a stable ending (e.g. ガラス板・早急).
      const head = original[0];
      // A digraph such as しょ must stay together to accept "sho".
      const sharedHead = after.every(value => value.length > 1 && value[0] === head && !/[ぁぃぅぇぉゃゅょゎ]/.test(value[1]));
      if (!/[んっ]/.test(head) && sharedHead) {
        parts.push({ display: display.slice(displayFrom, written), readings: before.map(value => value + head) });
        after = after.map(value => value.slice(1));
      } else {
        if (after.some(value => dependentTail(value) !== dependentTail(original))) continue;
        readings = before.flatMap(left => after.map(right => left + right));
        from = start + original.length;
        continue;
      }
    } else {
      if (before[0].length > carry.length) {
        parts.push({
          display: display.slice(displayFrom, written),
          readings: before.map(value => value.slice(0, value.length - carry.length)),
        });
      }
      after = after.map(value => carry + value);
    }
    readings = after;
    from = start + original.length;
    displayFrom = written;
  }
  parts.push({ display: display.slice(displayFrom), readings: readings.map(value => value + primary.slice(from)) });
  return parts;
}
