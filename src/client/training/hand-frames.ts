import { keyRows, physicalKey, reachKeys, type Layout } from "../../shared/training-keyboard";

// The original sheet mirrors the symmetrical home row. Other rows are staggered,
// so each physical key has its own two travel frames and three press frames.
const homeIndex = 10;
const extendedIndex = 13;
const reach = [16, 17, 18, 19, 20];
const returnToIndex = [...reach].reverse();
const retract = [21, 22, 23, 24];
const keys = reachKeys.flatMap(group => [...group]);

export function handFrame(key: string) {
  const home = key.length === 1 ? keyRows[2].indexOf(key) : -1;
  if (home >= 0) return 1 + Math.min(home, 9 - home) * 3;
  const index = keys.indexOf(key);
  return index < 0 ? 0 : 25 + index * 5;
}

export function keyMotion(from: number, to: number, opposite = 0) {
  const frames: number[] = [];
  if (from) frames.push(from + 2, from + 1);
  // Wait for the other hand to release the key before highlighting this one.
  else if (to) frames.push(...(opposite >= 25 ? [0, 0, 0, 0] : [0, 0]));
  if (from !== to) {
    if (from === extendedIndex) frames.push(...(to === homeIndex ? returnToIndex : retract));
    if (from >= 25) frames.push(from + 4, from + 3);
    if (to >= 25) frames.push(to + 3, to + 4);
    if (to === extendedIndex) frames.push(...reach);
  }
  frames.push(to);
  return frames;
}

const sheets = [
  { start: 0, cols: 5, rows: 5, width: 64, height: 64 * 2 / 3, top: 9.1 },
  { start: 25, cols: 10, rows: 5, width: 76.8, height: 51.2, top: 0 },
  { start: 75, cols: 10, rows: 5, width: 76.8, height: 51.2, top: 0 },
  { start: 125, cols: 10, rows: 6, width: 76.8, height: 64, top: -12.8 },
  { start: 185, cols: 3, rows: 5, width: 76.8, height: 51.2, top: 0 },
  { start: 200, cols: 6, rows: 5, width: 76.8, height: 51.2, top: 0 },
  { start: 230, cols: 1, rows: 5, width: 76.8, height: 64, top: -12.8 },
];

export function tilePosition(tile: number) {
  const sheet = sheets.findIndex((_, index) => tile < (sheets[index + 1]?.start ?? Infinity));
  const { start, cols, rows, width, height, top } = sheets[sheet];
  const frame = tile - start;
  const x = frame % cols;
  const y = Math.floor(frame / cols);
  return {
    sheet, cols, rows, x, y, width, height, top,
    backgroundPosition: `${100 * x / Math.max(1, cols - 1)}% ${100 * y / (rows - 1)}%`,
    backgroundSize: `${100 * cols}% ${100 * rows}%`,
  };
}

export function handBox({ sheet, width, height, top }: ReturnType<typeof tilePosition>, right: boolean) {
  return {
    width: `${width}cqw`, height: `${height}cqw`, top: `${top}cqw`,
    left: `${(right ? 64 : 0) + (76.8 - width) / 2 + (sheet === 3 || sheet === 6 ? (right ? -2.6 : 2.6) : 0)}cqw`,
  };
}

export function handSheets(keys: string, layout: Layout) {
  // Even an exercise entirely on another row has a resting hand.
  const needed = new Set([0]);
  for (const value of new Set(keys)) {
    const key = physicalKey(value, layout);
    needed.add(tilePosition(handFrame(key.key)).sheet);
    if (key.shift) needed.add(tilePosition(handFrame("ShiftLeft")).sheet);
  }
  return needed;
}
