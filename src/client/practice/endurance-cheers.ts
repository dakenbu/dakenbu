import { createCheerPicker, lines } from "../training/cheers";

type Options = { cheer: boolean; time: boolean };
const byId = new Map(lines.map(line => [line.id, line]));

const cheerGapMs = 15_000;
const afterAnnouncementMs = 8_000;
const quietBeforeSec = 5;

export function createEnduranceCheers(duration: number, random = Math.random) {
  const pick = createCheerPicker(random);
  let lastSecond = duration;
  let nextCheerMs = cheerGapMs;
  let hits = 0;
  let recovering = false;

  function milestone(left: number, options: Options) {
    if (left <= 0 || left >= duration) return;
    if (options.time && (left % 60 === 0 || left === 30)) return "time-" + left;
    if (options.time || options.cheer) {
      if (left === duration / 2) return options.time ? "time-0" : "good-9";
      if (left === 30) return "last";
    }
  }

  function tick(left: number, options: Options) {
    // Use the game clock. Never replay missed announcements after a background tab resumes.
    if (left >= lastSecond) return;
    lastSecond = left;
    const id = milestone(left, options);
    if (!id) return;
    // An announcement must not shorten the gap between two ordinary cheers.
    const atMs = (duration - left) * 1000;
    const announcement = id.startsWith("time-");
    if (!announcement && atMs < nextCheerMs) return;
    nextCheerMs = Math.max(nextCheerMs, atMs + (announcement ? afterAnnouncementMs : cheerGapMs));
    return id === "last" ? pick("last") : byId.get(id);
  }

  function strike(hit: boolean, elapsedMs: number, options: Options) {
    // Keep the streak accurate even when encouragement is temporarily disabled.
    hits = hit ? hits + 1 : 0;
    if (!hit) recovering = true;
    const recovery = recovering && hits === 5;
    if (recovery) recovering = false;
    if (!options.cheer || (!recovery && (!hits || hits % 10 !== 0))) return;

    if (elapsedMs < nextCheerMs) return;
    // Reserve the seconds before a scheduled cue and the finish for that cue.
    const left = Math.ceil(duration - elapsedMs / 1000);
    if (left <= quietBeforeSec) return;
    for (let i = left; i >= left - cheerGapMs / 1000; i--) {
      const id = milestone(i, options);
      if (!id) continue;
      const untilMs = (duration - i) * 1000 - elapsedMs;
      if (id.startsWith("time-") ? untilMs <= quietBeforeSec * 1000 : untilMs < cheerGapMs) return;
    }
    nextCheerMs = elapsedMs + cheerGapMs;
    if (recovery) return pick("recovery") ?? pick("good");
    return hits >= 30 ? pick("great", "amazing") : pick("good", "great");
  }

  function finish(correct: number, misses: number, options: Options) {
    if (!options.cheer || !correct) return;
    // Timed runs can end mid-word, so avoid lines that claim every question was answered.
    const ids = misses ? ["done-0", "done-2", "done-4", "done-9"] : ["perfect-1", "perfect-3", "perfect-5", "perfect-7"];
    return byId.get(ids[Math.floor(random() * ids.length)]);
  }

  return { tick, strike, finish };
}
