import type { CheerStyle } from "../../shared/training-cheers";
import { cheerGapMs as reactionGapMs, createCheerPicker, createHeckler, lines } from "../training/cheers";

type Options = { cheer: boolean; time: boolean; cheerStyle?: CheerStyle };
const byId = new Map(lines.map(line => [line.id, line]));

const cheerGapMs = 15_000;
const announcementGuardMs = 3_000;
const quietBeforeFinishSec = 5;

export function createEnduranceCheers(duration: number, random = Math.random, pick = createCheerPicker(random)) {
  const heckler = createHeckler(pick);
  const noticeTimes = [duration / 2, 30];
  for (let left = 60; left < duration; left += 60) {
    if (left !== duration / 2) noticeTimes.push(left);
  }
  let lastSecond = duration;
  let finishedInBackground = false;
  let nextCheerMs = cheerGapMs;
  let nextReactionMs = 0;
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

  function skipThrough(elapsedMs: number) {
    // Discard even the current second if it began while the clock was obscured.
    const remainingMs = duration * 1000 - elapsedMs;
    lastSecond = Math.min(lastSecond, Math.ceil(remainingMs / 1000));
  }

  function onTabReturn(elapsedMs: number) {
    skipThrough(elapsedMs);
    if (elapsedMs >= duration * 1000) finishedInBackground = true;
  }

  function tick(left: number, options: Options, visible = true, elapsedMs = (duration - left) * 1000) {
    if (!options.cheer || options.cheerStyle !== "heckle") heckler.reset();
    // Use the game clock. Never replay missed announcements after a background tab resumes.
    if (left >= lastSecond) return;
    lastSecond = left;
    if (!visible) return;
    const id = milestone(left, options);
    if (!id) return;
    // An announcement must not shorten the gap between two ordinary cheers.
    const announcement = id.startsWith("time-");
    const atMs = announcement ? (duration - left) * 1000 : elapsedMs;
    if (!announcement && atMs < nextCheerMs) return;
    nextCheerMs = Math.max(nextCheerMs, atMs + (announcement ? announcementGuardMs : cheerGapMs));
    nextReactionMs = Math.max(nextReactionMs, atMs + (announcement ? announcementGuardMs : reactionGapMs));
    return id === "last" ? pick("last") ?? pick("good") : byId.get(id);
  }

  // Reserve the seconds before a scheduled cue and the finish for that cue.
  function canSpeak(elapsedMs: number, options: Options) {
    if (elapsedMs >= (duration - quietBeforeFinishSec) * 1000) return false;
    for (const left of noticeTimes) {
      const untilMs = (duration - left) * 1000 - elapsedMs;
      if (options.time) {
        // The key event can arrive before the board's next tick.
        if (untilMs <= announcementGuardMs && untilMs > -announcementGuardMs) return false;
      } else if (left === duration / 2 || left === 30) {
        if (untilMs > 0 && untilMs < cheerGapMs) return false;
        // Once tick has skipped a conflicting cue it no longer reserves this second.
        if (untilMs <= 0 && untilMs > -1000 && left < lastSecond && elapsedMs >= nextCheerMs) return false;
      }
    }
    return true;
  }

  function strike(hit: boolean, elapsedMs: number, options: Options, visible = true) {
    // Keep the streak accurate even when encouragement is temporarily disabled.
    hits = hit ? hits + 1 : 0;
    if (!hit) recovering = true;
    const recovery = recovering && hits === 5;
    if (recovery) recovering = false;
    const heckling = options.cheer && options.cheerStyle === "heckle";
    const ordinary = options.cheer && (recovery || (hits > 0 && hits % 10 === 0)) && elapsedMs >= nextCheerMs;
    if (!heckling) heckler.reset();
    if (!heckling && !ordinary) return;
    const ready = visible && elapsedMs >= nextReactionMs && canSpeak(elapsedMs, options);
    const reaction = heckling && heckler.strike(hit, ready);
    if (!reaction && (!ordinary || !ready)) return;
    nextReactionMs = elapsedMs + reactionGapMs;
    nextCheerMs = elapsedMs + cheerGapMs;
    if (reaction) {
      recovering = false;
      return reaction;
    }
    if (recovery) return pick("recovery") ?? pick("good");
    return hits >= 30 ? pick("great", "amazing") : pick("good", "great");
  }

  function finish(correct: number, misses: number, options: Options) {
    if (!options.cheer || !correct) return;
    if (options.cheerStyle === "heckle") {
      const reaction = heckler.finish(misses, false);
      if (reaction) return reaction;
    }
    // Timed runs can end mid-word, so avoid lines that claim every question was answered.
    const ids = misses ? ["done-0", "done-2", "done-4", "done-9"] : ["perfect-1", "perfect-3", "perfect-5", "perfect-7"];
    return byId.get(ids[Math.floor(random() * ids.length)]);
  }

  return { tick, strike, finish, skipThrough, onTabReturn, get finishedInBackground() { return finishedInBackground; } };
}
