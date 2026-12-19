import type { WordItem } from "./types";

function greeting(id: string, display: string): WordItem {
  return { id: `room-greeting:${id}`, display, reading: display };
}

const morning = greeting("morning", "おはようございます");
const daytime = greeting("daytime", "こんにちは");
const evening = greeting("evening", "こんばんは");

export function roomGreeting(now: number) {
  const hour = (new Date(now).getUTCHours() + 9) % 24;
  if (hour < 5 || hour >= 18) return evening;
  return hour < 11 ? morning : daytime;
}

// The ready screen can stay open across a time boundary.
export function openingGreetingById(id: string) {
  return [morning, daytime, evening].find(word => word.id === id);
}

export function roomRound(packId: string, words: WordItem[], now: number) {
  const replaceFirst = packId === "preset-ja-daily" && words.length > 1 && words[0].display === morning.display;
  return { openingWord: roomGreeting(now), words: replaceFirst ? words.slice(1) : words };
}
