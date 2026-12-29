// A small result (including a single win) should still use most of the track.
export function scoreLimit(peak: number, live: boolean) {
  return live ? peak + 500 : Math.max(1, peak) * 1.1;
}

// Move the denominator, never the two fractions independently. When a score
// overflows, ease the ratio so even a large jump starts with a small change.
export function liveLimitAt(from: number, peak: number, elapsed: number, to = scoreLimit(peak, true)) {
  if (elapsed <= 0) return from;
  if (peak <= from) return elapsed >= 1000 ? to : from + (to - from) * elapsed / 1000;
  if (elapsed >= 240) return to;
  const t = elapsed / 240;
  return from * (to / from) ** (t * t * (3 - 2 * t));
}

// Show round, whole references below the bars, leaving the moving end clear.
export function scoreTicks(limit: number) {
  const minimum = Math.max(1, limit / 4);
  const magnitude = 10 ** Math.floor(Math.log10(minimum));
  const step = [1, 2, 2.5, 5, 10].map(n => n * magnitude)
    .find(n => Number.isInteger(n) && n >= minimum)!;
  const last = Math.max(1, Math.floor(limit * .86 / step));
  return Array.from({ length: last + 1 }, (_, i) => i * step);
}

const fade = (n: number) => Math.max(0, Math.min(1, n));

// A live mark is a fixed score, not a slot whose label can change. Its
// position and opacity follow the same moving denominator in either direction.
export function liveScoreTicks(limit: number) {
  const base = 10 ** Math.floor(Math.log10(limit / 4));
  const step = [1, 2, 5, 10].map(n => n * base).find(n => n * 4 >= limit)!;
  const slots = limit / step;
  const leaving = fade((4 - slots) / .25);
  const middle = fade((slots - 2.5) / .25);
  const marks = [{ value: 0, alpha: 1, narrow: 1 }];
  // The 2 -> 5 change has no shared tick. Keep the old first mark
  // until the new one appears, well away from the outgoing labels.
  const arriving = step === base * 5 ? fade((slots - 1.6) / .12) : 1;
  if (arriving < 1) marks.push({ value: base * 2, alpha: 1 - arriving, narrow: 1 - arriving });
  for (let i = 1; i <= 3; i++) {
    const value = i * step;
    const edge = fade((.86 - value / limit) / .06);
    const keep = step === base * 2 ? i === 1 : i === 2;
    const alpha = edge * arriving * (keep ? 1 : leaving);
    if (!alpha) continue;
    const narrow = step === base * 2 ? Number(i === 1) : i === 1 ? 1 - middle : i === 2 ? middle : 0;
    marks.push({ value, alpha, narrow: alpha * narrow });
  }
  return marks;
}
