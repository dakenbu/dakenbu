import type { WordItem } from "../../shared/types";

// Each place has its own key so simultaneous completions in other tabs survive.
export const worldPrefix = "dakenbu_world_v1:";
type Pending = "session" | "memory";
export type WorldRecord = {
  completed: ReadonlySet<string>;
  pending: ReadonlyMap<string, Pending>;
};

function stored(area: "localStorage" | "sessionStorage", key: string, save = false) {
  try {
    const storage = window[area];
    const value = storage.getItem(key);
    if (!save || value !== null) return value === "1";
    storage.setItem(key, "1");
    return storage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function savePlace(display: string): "local" | Pending {
  const key = worldPrefix + display;
  if (!stored("localStorage", key, true)) {
    return stored("sessionStorage", key, true) ? "session" : "memory";
  }
  clearBackup(key);
  return "local";
}

function clearBackup(key: string) {
  try {
    if (sessionStorage.getItem(key) === "1") sessionStorage.removeItem(key);
  } catch {
    // A stale backup is harmless. Retry cleanup on the next load.
  }
}

// Initial render only reads. Effects reconcile backups after subscribing.
export function readWorld(words: WordItem[]): WorldRecord {
  const completed = new Set<string>();
  const pending = new Map<string, Pending>();
  for (const { display } of words) {
    if (stored("localStorage", worldPrefix + display)) completed.add(display);
    else if (stored("sessionStorage", worldPrefix + display)) {
      completed.add(display);
      pending.set(display, "session");
    }
  }
  return { completed, pending };
}

export function refreshWorld(words: WordItem[], previous: WorldRecord): WorldRecord {
  const completed = new Set<string>();
  const pending = new Map<string, Pending>();
  for (const { display } of words) {
    if (previous.pending.has(display) || stored("sessionStorage", worldPrefix + display)) {
      const result = savePlace(display);
      if (result !== "local") pending.set(display, result);
    } else if (!stored("localStorage", worldPrefix + display)) continue;
    completed.add(display);
  }
  return { completed, pending };
}

// Only copy the sets whose contents change, so the map can reuse its SVG.
function updatePlace(current: WorldRecord, display: string, result: "local" | Pending): WorldRecord {
  let { completed, pending } = current;
  if (!completed.has(display)) completed = new Set(completed).add(display);
  if (pending.get(display) !== (result === "local" ? undefined : result)) {
    const next = new Map(pending);
    if (result === "local") next.delete(display);
    else next.set(display, result);
    pending = next;
  }
  return completed === current.completed && pending === current.pending ? current : { completed, pending };
}

export function completeWorldPlace(current: WorldRecord, display: string): WorldRecord {
  for (const name of current.pending.keys()) {
    if (name !== display) current = updatePlace(current, name, savePlace(name));
  }
  return updatePlace(current, display, savePlace(display));
}

export function syncWorldPlace(current: WorldRecord, display: string): WorldRecord {
  // A delayed event must not recreate a key that has since been removed.
  if (!stored("localStorage", worldPrefix + display)) return current;
  if (current.pending.has(display)) clearBackup(worldPrefix + display);
  return updatePlace(current, display, "local");
}

export function worldFirst(words: WordItem[], completed: ReadonlySet<string>) {
  const missing = words.flatMap(({ display }, i) => completed.has(display) ? [] : [i]);
  const index = Math.floor(Math.random() * (missing.length || words.length));
  return missing[index] ?? index;
}
