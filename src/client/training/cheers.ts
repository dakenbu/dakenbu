import lines from "virtual:training-cheers";
import { heckleKinds, type Cheer, type CheerStyle } from "../../shared/training-cheers";

export { lines, type Cheer };

export type CheerPlayback = "time" | "heckle" | "miss" | "praise";

export function playbackKind(cue: Cheer): CheerPlayback {
  if (cue.kind === "time") return "time";
  if (cue.kind === "heckle" || cue.kind === "taunt") return "heckle";
  return cue.kind === "easy" || cue.kind === "close" ? "miss" : "praise";
}

export function isMissCheer(cue: Cheer) {
  const kind = playbackKind(cue);
  return kind === "miss" || kind === "heckle";
}

export function createCheerPicker(random = Math.random, catalog: readonly Cheer[] = lines) {
  const history = new Map<Cheer["kind"] | "normal", string[]>();
  const shown = new Map<string, number>();
  function pick(...kinds: Cheer["kind"][]): Cheer | undefined {
    // Keep each exchange varied even if many other lines intervene between two heckles.
    const group = kinds.length === 1 && heckleKinds.some(kind => kind === kinds[0]) ? kinds[0] : "normal";
    const recent = history.get(group) ?? [];
    const candidates = catalog.filter(line => kinds.includes(line.kind));
    const options = candidates.filter(line => !recent.includes(line.id));
    if (!options.length) return;
    // Count each line across lessons, including when two streak ranges share it.
    const count = (line: Cheer) => shown.get(line.id) ?? 0;
    const least = Math.min(...options.map(count));
    const choices = options.filter(line => count(line) === least);
    const cue = choices[Math.floor(random() * choices.length)];
    shown.set(cue.id, least + 1);
    const limit = group === "normal" ? 20 : Math.min(20, candidates.length - 1);
    history.set(group, [cue.id, ...recent].slice(0, limit));
    return cue;
  }

  return pick;
}

export const cheerGapMs = 3000;

// Only answer a heckle that actually appeared. A fast streak can cross a
// threshold during the quiet period, so react on the next eligible keystroke.
export function createHeckler(pick: ReturnType<typeof createCheerPicker>) {
  let misses = 0;
  let hits = 0;
  let level = 0;
  let awaitingComeback = false;
  let impressed = false;

  function reset() {
    misses = hits = level = 0;
    awaitingComeback = impressed = false;
  }

  function strike(hit: boolean, ready: boolean) {
    if (!hit) {
      hits = 0;
      impressed = false;
      misses++;
      // If a quiet period covered the third AND fifth misses, the first
      // available miss still gets the opening line, never a follow-up.
      if (!ready || level === 2 || misses < (level === 0 ? 3 : 5)) return;
      const cue = pick(level === 0 ? "heckle" : "taunt");
      if (!cue) return;
      level++;
      awaitingComeback = true;
      return cue;
    }
    hits++;
    misses = level = 0;
    if (!ready) return;
    if (awaitingComeback && hits >= 3) {
      awaitingComeback = false;
      return pick("comeback");
    }
    if (!impressed && hits >= 10) {
      impressed = true;
      return pick("respect");
    }
  }

  function finish(errors: number, finalHit: boolean) {
    if (!errors) return pick("bow");
    if (awaitingComeback && (finalHit || hits >= 3)) {
      awaitingComeback = false;
      return pick("comeback");
    }
  }
  return { strike, finish, reset };
}

export function createCheers(random = Math.random, catalog: readonly Cheer[] = lines) {
  const pick = createCheerPicker(random, catalog);
  const heckler = createHeckler(pick);
  let lastAt = -Infinity;
  let hits = 0;
  let misses = 0;
  let recovering = false;

  function resetRun() {
    hits = misses = 0;
    recovering = false;
    heckler.reset();
  }

  function strike(hit: boolean, remaining: number, now: number, style: CheerStyle = "normal") {
    hits = hit ? hits + 1 : 0;
    misses = hit ? 0 : misses + 1;
    if (!hit) recovering = true;
    const ready = now - lastAt >= cheerGapMs;
    if (style === "heckle") {
      const reaction = heckler.strike(hit, ready);
      if (reaction) {
        lastAt = now;
        recovering = false;
        return reaction;
      }
      // In this style only the opening line and its follow-up answer misses.
      if (!hit) return;
    }
    if (!ready) return;

    let cue: Cheer | undefined;
    if (!hit) {
      if (misses === 2 || (misses > 2 && misses % 5 === 0)) cue = pick("easy");
      else if (misses === 1 && random() < 0.2) cue = pick("close");
    } else if (recovering && hits >= 3) {
      recovering = false;
      cue = pick("recovery") ?? pick("good");
    } else if (remaining === 3 && hits >= 3 && hits % 5 !== 0) {
      cue = pick("last");
    } else if (hits % 5 === 0) {
      if (hits >= 10 && random() < 0.04) cue = pick("rare");
      // Fast runs can skip the 10 and 15 hit cues during the cooldown.
      if (hits >= 20) cue ??= pick("great", "amazing");
      else if (hits >= 10) cue ??= pick("great");
      cue ??= pick("good");
    }
    if (cue) lastAt = now;
    return cue;
  }

  // The result replaces the practice screen, so it has its own persistent line.
  function finish(errors: number, previous: number | undefined, style: CheerStyle = "normal") {
    if (style === "heckle") {
      // The last correct key goes directly to the result, bypassing strike().
      const reaction = heckler.finish(errors, true);
      if (reaction) return reaction;
    }
    if (!errors) return pick("perfect") ?? pick("done") ?? pick("good");
    if (previous !== undefined && errors < previous) return pick("improved") ?? pick("done");
    return pick("done") ?? pick("good");
  }
  return { resetRun, strike, finish };
}
