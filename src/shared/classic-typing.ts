import { JapaneseTypingEngine } from "./typing-engine";

// Reject extra keys, even when the engine has already completed the reading.
export function matchesClassicReading(reading: string, input: string) {
  const target = new JapaneseTypingEngine(reading);
  for (const key of input) {
    if (target.isCompleted() || !target.inputKey(key).accepted) return false;
  }
  return target.isCompleted();
}
