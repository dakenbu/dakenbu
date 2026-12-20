import type { WordItem } from "../../shared/types";

export type PlayMode = "timed" | "ordered";

export function shuffle(words: WordItem[]) {
  const copy = [...words];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function* items(words: WordItem[], mode: PlayMode, openingWord?: WordItem) {
  if (mode === "ordered" || !words.length) {
    yield* words;
    return;
  }

  // Only the first batch includes the optional room greeting.
  let batch = openingWord
    ? [openingWord, ...shuffle(words)]
    : [words[0], ...shuffle(words.slice(1))];
  while (true) {
    yield* batch;
    const last = batch[batch.length - 1];
    batch = shuffle(words);
    if (batch.length > 1 && batch[0].id === last.id) {
      [batch[0], batch[1]] = [batch[1], batch[0]];
    }
  }
}

// Hold the preview across batch boundaries so it becomes the actual next prompt.
export function* typingQueue(words: WordItem[], mode: PlayMode, openingWord?: WordItem) {
  const stream = items(words, mode, openingWord);
  let current = stream.next();
  while (!current.done) {
    const next = stream.next();
    yield { word: current.value, nextWord: next.done ? null : next.value };
    current = next;
  }
}
