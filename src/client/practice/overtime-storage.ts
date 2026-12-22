import { PRESET_PACKS } from "../../shared/presets";
import { initialSeconds } from "./overtime";

export const overtimeKey = "dakenbu_overtime_v1";
export const overtimePacks = PRESET_PACKS.map(({ id, title, words }) => ({
  id, title, words: words.map((word, i) => ({ ...word, id: id + "-w-" + (i + 1) })),
}));
const known = (pack: string) => overtimePacks.some(item => item.id === pack);
const validSeconds = (seconds: number) => Number.isSafeInteger(seconds) && seconds >= initialSeconds;

export function readOvertime() {
  const best: Partial<Record<string, number>> = {};
  const empty = { pack: overtimePacks[0].id, best };
  let raw;
  try {
    raw = window.localStorage.getItem(overtimeKey);
  } catch {
    return null;
  }
  if (!raw) return empty;
  try {
    const data = JSON.parse(raw);
    for (const { id } of overtimePacks) {
      const value = data?.best?.[id];
      if (validSeconds(value)) best[id] = value;
    }
    return { pack: known(data?.pack) ? data.pack : empty.pack, best };
  } catch {
    return empty;
  }
}

// Unsupported browsers still read, merge and write in one synchronous turn.
// A blocked read must never turn into an overwrite with empty history.
async function locked<T>(change: () => T): Promise<T | null> {
  try {
    return navigator.locks ? await navigator.locks.request(overtimeKey, change) : change();
  } catch {
    return null;
  }
}

export function selectOvertimePack(pack: string) {
  return locked(() => {
    const data = readOvertime();
    if (!data || !known(pack)) return null;
    window.localStorage.setItem(overtimeKey, JSON.stringify({ ...data, pack }));
    return true;
  });
}

export function saveOvertimeBest(pack: string, seconds: number) {
  return locked(() => {
    const data = readOvertime();
    if (!data || !known(pack) || !validSeconds(seconds)) return null;
    const previous = data.best[pack];
    if (previous !== undefined && previous >= seconds) return { best: previous, gain: 0 };
    data.best[pack] = seconds;
    window.localStorage.setItem(overtimeKey, JSON.stringify(data));
    return { best: seconds, gain: previous === undefined ? 0 : seconds - previous };
  });
}

export function clearOvertime() {
  return locked(() => {
    window.localStorage.removeItem(overtimeKey);
    return true;
  });
}
