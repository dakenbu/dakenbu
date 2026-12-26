import { prepareKanaPack, type GuideKey, type PreparedKanaPrompt, type Stroke } from "../../shared/kana-input-engine";
import type { KeyInputResult } from "../../shared/typing-engine";
import type { WordItem } from "../../shared/types";
import { createWordEngine } from "../../shared/word-typing";

export interface RoundGuide {
  reading: string;
  typed: string;
  remaining: string;
  nextKey?: GuideKey;
}

export interface RoundWord {
  display(): RoundGuide;
  input(key: string | Stroke): KeyInputResult | undefined;
}

// The queue shuffles the same objects, including across a wrap. Reject a
// whole unsupported set before the start instead of changing methods mid-run.
export function prepareKanaWords(words: readonly WordItem[]) {
  const pack = prepareKanaPack(words);
  if (!pack.ok) return null;
  return new Map(words.map((word, i) => [word, pack.prompts[i]]));
}

const labels = (keys: readonly GuideKey[]) => keys.map(key => key.label).join("");

export function roundWord(word: WordItem, digits: boolean, kana?: ReadonlyMap<WordItem, PreparedKanaPrompt>): RoundWord {
  if (!kana) {
    const engine = createWordEngine(word, { digits });
    return {
      display() {
        const { reading, typedRomaji, remainingRomaji } = engine.getDisplayState();
        return { reading, typed: typedRomaji, remaining: remainingRomaji };
      },
      input: key => typeof key === "string" ? engine.inputKey(key) : undefined,
    };
  }

  const engine = kana.get(word)!.createEngine();
  let state = engine.getDisplayState();
  return {
    display: () => ({
      reading: state.reading, typed: labels(state.typed), remaining: labels(state.remaining), nextKey: state.remaining[0],
    }),
    input(stroke) {
      if (typeof stroke === "string") return;
      const expectedKey = state.remaining[0]?.label ?? "";
      const judge = engine.inputKey(stroke);
      if (judge.kind === "ignored") return;
      state = judge.state;
      return { accepted: judge.kind === "hit", wordCompleted: judge.completedNow, expectedKey };
    },
  };
}
