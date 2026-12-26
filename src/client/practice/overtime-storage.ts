import { PRESET_PACKS } from "../../shared/presets";
import type { InputMethod } from "../training/input-method";
import { eraseRecords, recordWrites } from "./record-erasure";
import { initialSeconds } from "./overtime";

export const overtimeWrites = recordWrites();
export const overtimeKey = "dakenbu_overtime_v1";
export const kanaOvertimeKey = "dakenbu_overtime_jis_kana_v1";
export const overtimePacks = PRESET_PACKS.map(({ id, title, words }) => ({
  id, title, words: words.map((word, i) => ({ ...word, id: id + "-w-" + (i + 1) })),
}));
const known = (pack: string) => overtimePacks.some(item => item.id === pack);
const validSeconds = (seconds: number) => Number.isSafeInteger(seconds) && seconds >= initialSeconds;

// Prefix only the in-memory lookup. An old tab can rewrite the original
// entry without ever seeing or removing a JIS record.
export function bestId(pack: string, method: InputMethod) {
  return method === "kana" ? "kana:" + pack : pack;
}

export function readOvertime() {
  const shared = readEntry(overtimeKey);
  const kana = readEntry(kanaOvertimeKey);
  if (!shared && !kana) return null;
  const best = shared?.best ?? {};
  for (const [id, seconds] of Object.entries(kana?.best ?? {})) {
    best[bestId(id, "kana")] = seconds;
  }
  return {
    pack: shared?.pack ?? overtimePacks[0].id, best,
    unavailable: !shared ? "roman" : !kana ? "kana" : undefined,
  };
}

function readEntry(key: string) {
  const best: Partial<Record<string, number>> = {};
  const empty = { pack: overtimePacks[0].id, best };
  let raw;
  try {
    raw = window.localStorage.getItem(key);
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
  // Firefox can also report a thrown lock callback as a page error.
  const save = () => {
    try { return change(); } catch { return null; }
  };
  try {
    return navigator.locks ? await overtimeWrites.track(navigator.locks.request(overtimeKey, save)) : save();
  } catch {
    return null;
  }
}

export function selectOvertimePack(pack: string) {
  return locked(() => {
    const data = readEntry(overtimeKey);
    if (!data || !known(pack)) return null;
    window.localStorage.setItem(overtimeKey, JSON.stringify({ ...data, pack }));
    return true;
  });
}

export function saveOvertimeBest(pack: string, seconds: number, method: InputMethod = "roman") {
  return locked(() => {
    const key = method === "kana" ? kanaOvertimeKey : overtimeKey;
    const data = readEntry(key);
    if (!data || !known(pack) || !validSeconds(seconds)) return null;
    const previous = data.best[pack];
    if (previous !== undefined && previous >= seconds) return { best: previous, gain: 0 };
    data.best[pack] = seconds;
    window.localStorage.setItem(key, JSON.stringify(method === "kana" ? { best: data.best } : data));
    return { best: seconds, gain: previous === undefined ? 0 : seconds - previous };
  });
}

export function clearOvertime() {
  return locked(() => eraseRecords(overtimeKey, kanaOvertimeKey));
}
