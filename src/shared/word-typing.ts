import { numberReadings } from "./number-readings";
import { readingParts, type ReadingPart, type ReadingPrompt } from "./reading-variants";
import type { WordPlayLog } from "./types";
import { JapaneseTypingEngine, estimateKeystrokeBounds, type KeyInputResult, type TypingDisplayState } from "./typing-engine";

export type WordEngine = Pick<JapaneseTypingEngine, "inputKey" | "getDisplayState" | "isCompleted">;

function engines(part: ReadingPart, digits: boolean) {
  return part.readings.map(reading => new JapaneseTypingEngine(reading,
    digits ? numberReadings({ display: part.display, reading }) : undefined));
}

export function createWordEngine(prompt: ReadingPrompt, { digits = false } = {}): WordEngine {
  const parts = readingParts(prompt);
  const first = engines(parts[0], digits);
  if (parts.length === 1 && first.length === 1) return first[0];
  return new ReadingEngine(parts, first, digits);
}

// Only the current part has competing engines. Later parts use their primary
// guides until reached, so independent choices do not multiply the work.
class ReadingEngine implements WordEngine {
  private index = 0;
  private typed = "";
  private selected = "";
  private readonly guides: string[];

  private readonly parts: ReadingPart[];
  private active: JapaneseTypingEngine[];
  private readonly digits: boolean;

  constructor(parts: ReadingPart[], active: JapaneseTypingEngine[], digits: boolean) {
    this.parts = parts;
    this.active = active;
    this.digits = digits;
    this.guides = parts.map(part => new JapaneseTypingEngine(part.readings[0]).getDisplayState().remainingRomaji);
  }

  isCompleted() {
    return this.index === this.parts.length;
  }

  inputKey(key: string): KeyInputResult {
    if (this.isCompleted()) return { accepted: false, wordCompleted: true, expectedKey: "" };
    // Rejected keys never mutate JapaneseTypingEngine. Keep every branch on a miss.
    const matching = this.active.filter(engine => engine.inputKey(key).accepted);
    if (matching.length === 0) {
      return { accepted: false, wordCompleted: false, expectedKey: this.getDisplayState().remainingRomaji[0] };
    }
    this.active = matching;
    const done = matching.find(engine => engine.isCompleted());
    if (done) {
      const state = done.getDisplayState();
      this.typed += state.typedRomaji;
      this.selected += state.reading;
      this.index++;
      if (!this.isCompleted()) this.active = engines(this.parts[this.index], this.digits);
    }
    return { accepted: true, wordCompleted: this.isCompleted(), expectedKey: this.getDisplayState().remainingRomaji[0] ?? "" };
  }

  getDisplayState(): TypingDisplayState {
    if (this.isCompleted()) {
      return { reading: this.selected, kanaIndex: this.selected.length, typedRomaji: this.typed,
        remainingRomaji: "", isCompleted: true };
    }
    const state = this.active[0].getDisplayState();
    return {
      reading: this.selected + state.reading + this.parts.slice(this.index + 1).map(part => part.readings[0]).join(""),
      kanaIndex: this.selected.length + state.kanaIndex,
      typedRomaji: this.typed + state.typedRomaji,
      remainingRomaji: state.remainingRomaji + this.guides.slice(this.index + 1).join(""),
      isCompleted: false,
    };
  }
}

// Ranked games allow reading variants but do not use numeric shortcuts.
// Merge overlapping ranges after each part so we neither enumerate entire
// phrases nor accept gaps (e.g. "asu" is 3 keys, "asita" is 5, neither is 4).
export function wordKeystrokeRanges(prompt: ReadingPrompt) {
  let ranges = [{ min: 0, max: 0 }];
  for (const part of readingParts(prompt)) {
    const bounds = part.readings.map(estimateKeystrokeBounds);
    const sums = ranges.flatMap(range => bounds.map(bound => ({
      min: range.min + bound.min, max: range.max + bound.max,
    })));
    ranges = [];
    for (const range of sums.sort((a, b) => a.min - b.min)) {
      const last = ranges.at(-1);
      if (last && range.min <= last.max + 1) last.max = Math.max(last.max, range.max);
      else ranges.push(range);
    }
  }
  return ranges;
}

export function isValidWordKeyCount(prompt: ReadingPrompt, log: Pick<WordPlayLog, "correctKeys" | "completed">) {
  const ranges = wordKeystrokeRanges(prompt);
  // An unfinished word can be any prefix of the longest supported spelling.
  if (!log.completed) return log.correctKeys < Math.max(1, ranges[ranges.length - 1].max);
  return ranges.some(({ min, max }) => log.correctKeys >= min && log.correctKeys <= max);
}
