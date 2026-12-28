import type { WordItem } from "../../shared/types";

// Each place has its own key so simultaneous completions in other tabs survive.
const key = (display: string) => "dakenbu_world_v1:" + display;

export function readWorld(words: WordItem[]) {
  const completed = new Set<string>();
  try {
    for (const { display } of words) {
      if (localStorage.getItem(key(display)) === "1") completed.add(display);
    }
  } catch {
    // Storage may be disabled. The current page can still track completions.
  }
  return completed;
}

export function savePlace(display: string) {
  try {
    localStorage.setItem(key(display), "1");
  } catch {
    // A failed write must never interrupt scoring or the next prompt.
  }
}

export function worldFirst(words: WordItem[], completed: ReadonlySet<string>) {
  const missing = words.flatMap(({ display }, i) => completed.has(display) ? [] : [i]);
  const index = Math.floor(Math.random() * (missing.length || words.length));
  return missing[index] ?? index;
}
