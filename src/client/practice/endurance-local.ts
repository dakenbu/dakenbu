import { readCheerStyle } from "../../shared/training-cheers";

// Keep preference access independent of the endurance word packs and statistics.
export const cheerKey = "dakenbu_endurance_cheers_v1";
export const cheerGapsSec = [4, 7, 10] as const;
export const minCheerStreak = 5;
export type CheerGapSec = typeof cheerGapsSec[number];
export const defaultCheerGapSec: CheerGapSec = 7;

export function load(key: string) {
  let raw;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    // A failed read is different from an empty store. Do not overwrite
    // history for either method when only the write would succeed.
    return undefined;
  }
  try {
    return JSON.parse(raw ?? "null");
  } catch {
    return null;
  }
}

export function store(key: string, data: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

type VoiceList = readonly { id: string }[];

// A partial update must not replace unreadable preferences with defaults.
export function tryReadEnduranceCheers(voices: VoiceList) {
  let data;
  try {
    data = JSON.parse(window.localStorage.getItem(cheerKey) ?? "{}");
  } catch {
    return;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return;
  return cheerSettings(voices, data);
}

function cheerSettings(voices: VoiceList, data?: Record<string, unknown>) {
  return {
    cheer: data?.cheer === true,
    cheerStyle: readCheerStyle(data?.cheerStyle),
    cheerGapSec: cheerGapsSec.find(seconds => seconds === data?.cheerGapSec) ?? defaultCheerGapSec,
    time: data?.time === true,
    voiceId: voices.find(voice => voice.id === data?.voiceId)?.id ?? null,
  };
}

export function loadEnduranceCheers(voices: VoiceList) {
  const options = tryReadEnduranceCheers(voices);
  return { options: options ?? cheerSettings(voices), unavailable: options === undefined };
}

export function readEnduranceCheers(voices: VoiceList) {
  return loadEnduranceCheers(voices).options;
}

export function saveEnduranceCheers(settings: ReturnType<typeof readEnduranceCheers>) {
  return store(cheerKey, settings);
}
