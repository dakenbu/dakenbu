import lines from "virtual:training-cheers";
import type { Cheer } from "../../shared/training-cheers";

export { lines, type Cheer };

export function createCheerPicker(random = Math.random) {
  const recent: string[] = [];
  const shown = new Map<string, number>();
  function pick(...kinds: Cheer["kind"][]): Cheer | undefined {
    const options = lines.filter(line => kinds.includes(line.kind) && !recent.includes(line.id));
    if (!options.length) return;
    // Count each line across lessons, including when two streak ranges share it.
    const count = (line: Cheer) => shown.get(line.id) ?? 0;
    const least = Math.min(...options.map(count));
    const choices = options.filter(line => count(line) === least);
    const cue = choices[Math.floor(random() * choices.length)];
    shown.set(cue.id, least + 1);
    recent.push(cue.id);
    if (recent.length > 20) recent.shift();
    return cue;
  }

  return pick;
}

export function createCheers(random = Math.random) {
  const pick = createCheerPicker(random);
  let lastAt = -Infinity;
  let hits = 0;
  let misses = 0;
  let recovering = false;

  function resetRun() {
    hits = misses = 0;
    recovering = false;
  }

  function strike(hit: boolean, remaining: number, now: number) {
    hits = hit ? hits + 1 : 0;
    misses = hit ? 0 : misses + 1;
    if (!hit) recovering = true;
    if (now - lastAt < 3000) return;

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
  function finish(errors: number, previous: number | undefined) {
    if (!errors) return pick("perfect") ?? pick("done") ?? pick("good");
    if (previous !== undefined && errors < previous) return pick("improved") ?? pick("done");
    return pick("done") ?? pick("good");
  }
  return { resetRun, strike, finish };
}
