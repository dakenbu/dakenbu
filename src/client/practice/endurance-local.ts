import { readCheerStyle } from "../../shared/training-cheers";

// Keep preference access independent of the endurance word packs and statistics.
export const cheerKey = "dakenbu_endurance_cheers_v1";

export function load(key: string) {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? "null");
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

export function readEnduranceCheers(voices: readonly { id: string }[]) {
  const data = load(cheerKey);
  return {
    cheer: data?.cheer === true,
    cheerStyle: readCheerStyle(data?.cheerStyle),
    time: data?.time === true,
    voiceId: voices.find(voice => voice.id === data?.voiceId)?.id ?? null,
  };
}

export function saveEnduranceCheers(settings: ReturnType<typeof readEnduranceCheers>) {
  return store(cheerKey, settings);
}
