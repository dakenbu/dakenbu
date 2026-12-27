import type { WordItem } from "./types";

export type PlayMode = "timed" | "ordered";

// Mulberry32 supplies the same shuffle in the browser and Worker. The seed
// identifies the session's order, not a secret or proof of physical input.
function seededRandom(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function firstAt(words: WordItem[], index: number) {
  return [...words.slice(index), ...words.slice(0, index)];
}

export function shuffle(words: WordItem[], random = Math.random) {
  const copy = [...words];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function* items(words: WordItem[], mode: PlayMode, openingWord?: WordItem, seed?: number) {
  if (mode === "ordered" || !words.length) {
    yield* words;
    return;
  }

  // Only the first batch includes the optional room greeting.
  const random = seed === undefined ? Math.random : seededRandom(seed);
  let batch = openingWord
    ? [openingWord, ...shuffle(words, random)]
    : [words[0], ...shuffle(words.slice(1), random)];
  while (true) {
    yield* batch;
    const last = batch[batch.length - 1];
    batch = shuffle(words, random);
    if (batch.length > 1 && batch[0].id === last.id) {
      [batch[0], batch[1]] = [batch[1], batch[0]];
    }
  }
}

// Hold the preview across batch boundaries so it becomes the actual next prompt.
export function* typingQueue(words: WordItem[], mode: PlayMode, openingWord?: WordItem, seed?: number) {
  const stream = items(words, mode, openingWord, seed);
  let current = stream.next();
  while (!current.done) {
    const next = stream.next();
    yield { word: current.value, nextWord: next.done ? null : next.value };
    current = next;
  }
}
