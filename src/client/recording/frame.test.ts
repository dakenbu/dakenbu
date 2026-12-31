import { describe, expect, it } from "vitest";
import {
  findRecordingCrop, inwardSpan, recordingCorners, recordingMarker, recordingMarkerCells,
  type RecordingCorner, type RecordingFrame, type RecordingTarget,
} from "./frame";

const target: RecordingTarget = { runId: 0x81af_0d36, phase: "live" };
const preview: RecordingTarget = { ...target, phase: "preview" };
const previous = { ...target, runId: target.runId - 1 };
const bounds = { left: 108, top: 104, right: 372, bottom: 248 };
const { grid, dark, light, cellCss, sizeCss, gapCss } = recordingMarker;

function rgb(hex: string) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

const ink = rgb(dark);
const paper = rgb(light);
const outside = [250, 30, 88, 255];
const inside = [40, 198, 148, 255];

function markers(sx = 1, sy = sx, rect = bounds, key = target) {
  return recordingCorners.map((corner) => ({
    x: corner.endsWith("Right") ? rect.right + gapCss * sx : rect.left - (sizeCss + gapCss) * sx,
    y: corner.startsWith("bottom") ? rect.bottom + gapCss * sy : rect.top - (sizeCss + gapCss) * sy,
    sx, sy, corner, key,
  }));
}
type Stamp = ReturnType<typeof markers>[number];

// Sample an opaque drawing at 8× resolution and box-filter it into the shared image.
function sampledCoverage(cells: Uint8Array, x: number, y: number, dx: number, dy: number) {
  let count = 0;
  for (let j = 0; j < 8; j++) {
    const row = Math.floor((y + (j + 0.5) / 8) / dy);
    for (let i = 0; i < 8; i++) {
      const col = Math.floor((x + (i + 0.5) / 8) / dx);
      if (col >= 0 && col < grid && row >= 0 && row < grid) count += cells[row * grid + col];
    }
  }
  return count / 64;
}

// Sum the actual intersections with ink cells. Only the final RGB channels are quantized.
function exactCoverage(cells: Uint8Array, x: number, y: number, dx: number, dy: number) {
  let area = 0;
  for (let row = Math.max(0, Math.floor(y / dy)); row < grid && row * dy < y + 1; row++) {
    const h = Math.min(y + 1, (row + 1) * dy) - Math.max(y, row * dy);
    for (let col = Math.max(0, Math.floor(x / dx)); col < grid && col * dx < x + 1; col++) {
      if (cells[row * grid + col]) area += h * (Math.min(x + 1, (col + 1) * dx) - Math.max(x, col * dx));
    }
  }
  return area;
}

// Positions come from the true layout, independently of the detector's edge estimates.
function stamp(
  frame: RecordingFrame, { x, y, sx, sy, corner, key }: Stamp, coverage: typeof sampledCoverage,
  cells = recordingMarkerCells(key, corner),
) {
  const dx = cellCss * sx;
  const dy = cellCss * sy;
  const right = Math.min(frame.width, x + (grid + 1) * dx);
  const bottom = Math.min(frame.height, y + (grid + 1) * dy);
  for (let py = Math.max(0, Math.floor(y - dy)); py < bottom; py++) {
    for (let px = Math.max(0, Math.floor(x - dx)); px < right; px++) {
      const area = coverage(cells, px - x, py - y, dx, dy);
      const p = (py * frame.width + px) * 4;
      for (let c = 0; c < 3; c++) frame.data[p + c] = paper[c] + (ink[c] - paper[c]) * area;
    }
  }
}

function image(
  marks = markers(), { left, top, right, bottom } = bounds,
  { width = 480, height = 352, coverage = sampledCoverage } = {},
): RecordingFrame {
  const data = new Uint8ClampedArray(width * height * 4);
  const frame = { width, height, data };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const safe = x >= left && x + 1 <= right && y >= top && y + 1 <= bottom;
      data.set(safe ? inside : outside, (y * width + x) * 4);
    }
  }
  for (const mark of marks) stamp(frame, mark, coverage);
  return frame;
}

function blur(frame: RecordingFrame, axis?: "x" | "y") {
  const { data } = frame;
  const row = frame.width * 4;
  // Keep the two ends of each row separate, just like the top and bottom edges.
  for (const [dir, step, span] of [["x", 4, row], ["y", row, data.length]] as const) {
    if (axis && dir !== axis) continue;
    const source = data.slice();
    for (let start = 0; start < data.length; start += span) {
      for (let i = start + step; i < start + span - step; i++) {
        data[i] = (source[i - step] + 2 * source[i] + source[i + step]) / 4;
      }
    }
  }
  return frame;
}

// Only filter the changing patch. Its (6, 6) lands at (200, 290) in the full frame.
function putPatch(frame: RecordingFrame, patch: RecordingFrame) {
  const row = patch.width * 4;
  for (let y = 0; y < patch.height; y++) {
    frame.data.set(patch.data.subarray(y * row, (y + 1) * row), ((284 + y) * frame.width + 194) * 4);
  }
}

// Measure the true cell centres independently of the detector and its fitted edges.
function minCellContrast(
  { width, height, data }: RecordingFrame, mark: Stamp, cells = recordingMarkerCells(mark.key, mark.corner),
) {
  let worst = Infinity;
  for (let i = 0; i < cells.length; i++) {
    const x = mark.x + (i % grid + 0.5) * (cellCss * mark.sx) - 0.5;
    const y = mark.y + (Math.floor(i / grid) + 0.5) * (cellCss * mark.sy) - 0.5;
    let value = 0;
    for (let j = Math.floor(y); j <= Math.ceil(y); j++) {
      for (let k = Math.floor(x); k <= Math.ceil(x); k++) {
        if (k < 0 || j < 0 || k >= width || j >= height) return -Infinity;
        const p = (j * width + k) * 4;
        const weight = (1 - Math.abs(k - x)) * (1 - Math.abs(j - y));
        value += weight * (data[p] + 2 * data[p + 1] + data[p + 2]) / 4;
      }
    }
    worst = Math.min(worst, cells[i] ? 140.125 - value : value - 140.125);
  }
  return worst;
}

function expectDuplicate(base: RecordingFrame, extra: Stamp, minimum = 10, key = target) {
  const frame = { ...base, data: base.data.slice() };
  stamp(frame, extra, exactCoverage);
  // One-pixel cells no longer separate after blur.
  for (const blurred of extra.sx === 1 / 3 ? [false] : [false, true]) {
    if (blurred) blur(frame);
    const context = JSON.stringify({ extra, blurred });
    expect(minCellContrast(frame, extra), context).toBeGreaterThan(minimum);
    expect(findRecordingCrop(frame, key), context).toBeNull();
  }
}

function expectSafe(frame: RecordingFrame, rect = bounds, key = target) {
  const crop = findRecordingCrop(frame, key);
  expect(crop).not.toBeNull();
  const { x, y, width, height } = crop!;
  expect([x, y, width, height].every(Number.isInteger)).toBe(true);
  expect(x).toBeGreaterThanOrEqual(rect.left);
  expect(y).toBeGreaterThanOrEqual(rect.top);
  expect(x + width).toBeLessThanOrEqual(rect.right);
  expect(y + height).toBeLessThanOrEqual(rect.bottom);
  expect(width).toBeGreaterThan(rect.right - rect.left - 24);
  expect(height).toBeGreaterThan(rect.bottom - rect.top - 24);
  // Count even mixed pixels, including the marker, its surround and colour bleed.
  let leaked = 0;
  for (let j = y; j < y + height; j++) {
    for (let i = x; i < x + width; i++) {
      const p = (j * frame.width + i) * 4;
      if (frame.data[p] !== inside[0] || frame.data[p + 1] !== inside[1] || frame.data[p + 2] !== inside[2]) leaked++;
    }
  }
  expect(leaked).toBe(0);
  return crop;
}

describe("recording frame", () => {
  it("encodes each bit of the ID, phase and corner in a distinct pattern with parity", () => {
    const base = { ...target, runId: 0 };
    const original = recordingMarkerCells(base, "topLeft");
    const variations = [
      ...Array.from({ length: 32 }, (_, i) => recordingMarkerCells({ ...base, runId: 2 ** i }, "topLeft")),
      recordingMarkerCells({ ...base, phase: "preview" }, "topLeft"),
      recordingMarkerCells(base, "topRight"), recordingMarkerCells(base, "bottomLeft"),
    ];
    expect(new Set(variations.map((cells) => cells.join(""))).size).toBe(35);
    for (const cells of variations) expect(cells.filter((v, i) => original[i] !== v)).toHaveLength(4);
  });

  it("separates every symmetric row/column parity from a marker and all 49 single flips", () => {
    function parity(cells: Uint8Array) {
      let rows = 0;
      let cols = 0;
      for (let y = 0; y < 7; y++) {
        for (let x = 0; x < 7; x++) {
          const bit = cells[(y + 2) * grid + x + 2];
          rows ^= bit << y;
          cols ^= bit << x;
        }
      }
      return (rows << 7) | cols;
    }
    const expected = (0b0000011 << 7) | 0b0101101;
    for (const key of [target, preview, { ...target, runId: 0 }, { ...preview, runId: 0xffff_ffff }]) {
      for (const corner of recordingCorners) {
        const cells = recordingMarkerCells(key, corner);
        expect(cells[2 * grid + 2]).toBe(1);
        expect(parity(cells)).toBe(expected);
      }
    }
    const cells = recordingMarkerCells(target, "topLeft");
    const candidates = new Set([expected]);
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const i = (y + 2) * grid + x + 2;
        cells[i] ^= 1;
        const changed = parity(cells);
        expect(changed).toBe(expected ^ (1 << (7 + y)) ^ (1 << x));
        candidates.add(changed);
        cells[i] ^= 1;
      }
    }
    expect(candidates.size).toBe(50);

    const masks = Array.from({ length: 128 }, (_, bits) => {
      let reversed = 0;
      let odd = 0;
      for (let i = 0; i < 7; i++) {
        const bit = (bits >>> i) & 1;
        reversed = (reversed << 1) | bit;
        odd ^= bit;
      }
      return { bits, reversed, odd };
    });
    const counts = [0, 0, 0, 0, 0];
    for (const row of masks) {
      for (const col of masks) {
        // Counting ink by rows or columns must give the same total parity.
        if (row.odd !== col.odd) continue;
        const horizontal = row.bits === row.reversed;
        const vertical = col.bits === col.reversed;
        const symmetries = [
          horizontal, vertical, row.bits === col.bits, row.bits === col.reversed, horizontal && vertical,
        ];
        symmetries.forEach((possible, i) => { if (possible) counts[i]++; });
        if (symmetries.some(Boolean)) expect(candidates.has((row.bits << 7) | col.bits)).toBe(false);
      }
    }
    expect(counts).toEqual([1024, 1024, 128, 128, 128]);
  });

  it("rounds the intersection inward to [103, 898) in the proposal's example", () => {
    expect(inwardSpan([100.2, 100.8], [900.6, 900.1], 1024, 2)).toEqual({ start: 103, end: 898 });
    expect(inwardSpan([-1, 0], [20, 20], 20, 2)).toBeNull();
    expect(inwardSpan([1, 1], [20, 21], 20, 2)).toBeNull();
    expect(inwardSpan([1, 1], [5, 5], 20, 2)).toBeNull();
    expect(inwardSpan([1, NaN], [20, 20], 20, 2)).toBeNull();
  });

  it("identifies both phases at 1× and never falls back to a previous location", () => {
    const first = image();
    const before = first.data.slice();
    expect(expectSafe(first)).toEqual({ x: 114, y: 110, width: 252, height: 132 });
    expect(first.data.every((v, i) => v === before[i])).toBe(true);
    expect(findRecordingCrop(image([]), target)).toBeNull();
    const moved = { ...bounds, left: 62, top: 59, right: 317, bottom: 218 };
    const next = image(markers(1, 1, moved, preview), moved);
    expect(findRecordingCrop(next, target)).toBeNull();
    expect(expectSafe(next, moved, preview)).toEqual({ x: 68, y: 65, width: 243, height: 147 });
    expect(findRecordingCrop(image(markers().slice(1)), preview)).toBeNull();
  });

  it.each([0.8, 0.875, 1, 1.125, 1.25, 1.5, 1.75, 2])("keeps only interior pixels at %s× with resampling and blur", (s) => {
    const rect = { left: 106.25, top: 95.625, right: 367.75, bottom: 246.375 };
    const frame = image(markers(s, s, rect), rect);
    expectSafe(frame, rect);
    expectSafe(blur(frame), rect);
  });

  it("allows for the sampled origin error of a blurred 26-pixel marker at the contrast limit", () => {
    const key = { ...target, runId: 0 };
    const s = 26 / sizeCss;
    let first: RecordingFrame["data"] | undefined;
    for (const delta of [-0.005, 0, 0.005]) {
      const origin = 72 + 37 / 44 + delta;
      const edge = origin + 26 + 26 / grid;
      const rect = { left: edge, top: edge, right: edge + 264, bottom: edge + 144 };
      const marks = markers(s, s, rect, key);
      const frame = blur(image(marks, rect, { coverage: sampledCoverage }));
      const reference = first ??= frame.data;
      expect(frame.data.every((v, i) => v === reference[i])).toBe(true);
      const minimum = Math.min(...marks.map((mark) => minCellContrast(frame, mark)));
      expect(minimum).toBeGreaterThan(22);
      expect(minimum).toBeLessThan(24);
      if (delta === 0) expect(minimum).toBeCloseTo(22.953125, 6);
      expect(expectSafe(frame, rect, key)).toEqual({ x: 108, y: 108, width: 251, height: 131 });
    }
  });

  it("keeps every integer size from 26 to 66 inside fractional edges with and without blur", () => {
    for (let side = 26; side <= 66; side++) {
      const s = side / sizeCss;
      const key: RecordingTarget = { runId: Math.imul(side, 0x9e37_79b9) >>> 0, phase: side % 2 ? "preview" : "live" };
      const x = (side * 23 % 44) / 44;
      const y = (side * 17 % 37) / 37;
      const rect = { left: 108 + x, top: 104 + y, right: 372 + x, bottom: 248 + y };
      const marks = markers(s, s, rect, key);
      for (const coverage of [sampledCoverage, exactCoverage]) {
        const frame = image(marks, rect, { coverage });
        expectSafe(frame, rect, key);
        expectSafe(blur(frame), rect, key);
      }
    }
  });

  it("requires the measured gradient to bridge any shortfall in contrast within the origin error", () => {
    const marks = markers();
    const { x, y } = marks[0];
    const aligned = image(marks);
    marks[0].x += 0.5;
    const between = image(marks);
    // MID is 140.125. Test both sides of each limit in 0.25 luma steps.
    for (const [col, pass, fail] of [
      [2, [118, 118, 118], [119, 118, 118]], [3, [163, 162, 162], [162, 162, 162]],
    ] as const) {
      // Exactly on a pixel centre, changing its neighbours cannot restore contrast.
      const p = ((y + 2 * cellCss + 1) * aligned.width + x + col * cellCss + 1) * 4;
      aligned.data.set(fail, p);
      expect(findRecordingCrop(aligned, target)).toBeNull();
      aligned.data.set(pass, p);
      expectSafe(aligned);

      // Halfway between pixels the deficit is 0.125. Within ~0.065px of
      // position error a slope of 1.5 per pixel is insufficient, 2 is enough.
      const setPair = (delta: number[]) => {
        between.data.set(fail.map((v, i) => v - delta[i]), p);
        between.data.set(fail.map((v, i) => v + delta[i]), p + 4);
      };
      setPair([0, 0, 0]);
      expect(findRecordingCrop(between, target)).toBeNull();
      setPair([1, 1, 0]);
      expect(findRecordingCrop(between, target)).toBeNull();
      setPair([1, 1, 1]);
      expectSafe(between);
    }
  });

  it("keeps the 66-pixel upper limit stable across positions relative to the scan lines", () => {
    for (let i = 0; i < 8; i++) {
      const offset = (i + 0.5) / 8;
      const rect = { left: 108 + offset, top: 104 + i + offset, right: 372 + offset, bottom: 248 + i + offset };
      expectSafe(blur(image(markers(2, 2, rect), rect)), rect);
    }
  });

  it.each([34, 34.12, 45, 56])("finds a %s-pixel marker when both ends of the bar fall at half coverage", (side) => {
    const s = side / sizeCss;
    const top = 100 + (sizeCss + gapCss) * s;
    const rect = { ...bounds, left: top + 0.45, top };
    expectSafe(image(markers(s, s, rect), rect), rect);
  });

  it("accepts a flush outer margin on all four sides but rejects a short one", () => {
    const gap = 48.75;
    const rect = { left: gap, top: gap, right: 480 - gap, bottom: 352 - gap };
    const render = (r: typeof rect) => image(markers(1.25, 1.25, r), r, { coverage: exactCoverage });
    const frame = render(rect);
    expectSafe(frame, rect);
    expectSafe(blur(frame), rect);
    for (const edge of ["left", "top", "right", "bottom"] as const) {
      const delta = edge === "left" || edge === "top" ? -0.03 : 0.03;
      const short = render({ ...rect, [edge]: rect[edge] + delta });
      expect(findRecordingCrop(short, target), edge).toBeNull();
      expect(findRecordingCrop(blur(short), target), edge).toBeNull();
    }
  });

  it("includes a one-pixel spread even when the two measured lengths round in opposite directions", () => {
    const marks = markers(32.125 / sizeCss);
    marks[0] = markers(31.125 / sizeCss)[0];
    expectSafe(image(marks));
    marks[0] = markers(31 / sizeCss)[0];
    expect(findRecordingCrop(image(marks), target)).toBeNull();
  });

  it("does not grant blur rounding to sharp edges or pixel rounding to given coordinates", () => {
    const options = { coverage: exactCoverage };
    for (const side of [25.99, 66.01]) {
      expect(findRecordingCrop(image(markers(side / sizeCss), bounds, options), target)).toBeNull();
    }
    const mixed = markers();
    mixed[0] = markers(31.98 / sizeCss)[0];
    expect(findRecordingCrop(image(mixed, bounds, options), target)).toBeNull();
    const shifted = markers();
    shifted[0].x += 2.01;
    expect(findRecordingCrop(image(shifted, bounds, options), target)).toBeNull();
    expect(inwardSpan([100, 102.001], [200, 200], 240, 6)).toBeNull();
  });

  it.each(["x", "y"] as const)("uses only the two measured edges to check %s drift", (axis) => {
    const marks = markers();
    const other = axis === "x" ? "y" : "x";
    const render = () => image(marks, bounds, { coverage: exactCoverage });
    marks[0][axis] += 2;
    expectSafe(blur(render(), other));
    expectSafe(blur(render()));
    marks[0][axis] += 0.01;
    expect(findRecordingCrop(blur(render(), other), target)).toBeNull();
    // At 2.01 the intervals still overlap the limit with one blurred edge, but not with two sharp ones.
    const mixed = blur(render());
    stamp(mixed, marks[0], exactCoverage);
    expectSafe(mixed);
    stamp(mixed, marks[axis === "x" ? 2 : 1], exactCoverage);
    expect(findRecordingCrop(mixed, target)).toBeNull();
    marks[0][axis] += 0.01;
    expect(findRecordingCrop(blur(render()), target)).toBeNull();
  });

  it("keeps both size limits through fractional coverage, 8-bit rounding and blur", () => {
    for (const side of [26, 66]) {
      const s = side / sizeCss;
      for (const offset of [0, 0.125, 0.25, 0.395, 0.499, 0.5, 0.501, 0.625, 0.875]) {
        const rect = {
          left: 100 + offset + (sizeCss + gapCss) * s, top: 104.5 - offset,
          right: 372.25 + offset, bottom: 248.75 - offset,
        };
        const frame = image(markers(s, s, rect), rect, { coverage: exactCoverage });
        expectSafe(frame, rect);
        blur(frame);
        if (side === 66 && offset === 0.395) {
          expect([99, 100, 165, 166].map((x) => {
            const p = (65 * frame.width + x) * 4;
            return (frame.data[p] + 2 * frame.data[p + 1] + frame.data[p + 2]) / 4;
          })).toEqual([212.75, 129, 67.25, 151.25]);
        }
        expectSafe(frame, rect);
        const beyond = (side === 26 ? 25.875 : 66.125) / sizeCss;
        const invalid = image(markers(beyond, beyond, rect), rect, { coverage: exactCoverage });
        expect(findRecordingCrop(invalid, target)).toBeNull();
        expect(findRecordingCrop(blur(invalid), target)).toBeNull();
      }
    }
  });

  it("distinguishes the spread and drift limits from another eighth of a pixel after blur", () => {
    for (const offset of [0, 0.125, 0.395, 0.5, 0.625, 0.875]) {
      // Blur can lighten a corner while the middle of the same edge stays dark.
      const rect = { ...bounds, left: bounds.left + offset, top: bounds.top + 3 * offset };
      const marks = markers(32.125 / sizeCss, 32.125 / sizeCss, rect);
      marks[0] = markers(31.125 / sizeCss, 31.125 / sizeCss, rect)[0];
      marks[0].x -= 1;
      marks[2].x += 1;
      marks[0].y -= 1;
      marks[1].y += 1;
      const render = () => blur(image(marks, rect, { coverage: exactCoverage }));
      expectSafe(render(), rect);
      marks[2].x += 0.125;
      expect(findRecordingCrop(render(), target)).toBeNull();
      marks[2].x -= 0.125;
      marks[3] = markers(32.25 / sizeCss, 32.25 / sizeCss, rect)[3];
      expect(findRecordingCrop(render(), target)).toBeNull();
    }
  });

  it.each([
    ["left", 128.875, "x", 0, 2],
    ["right", 253.875, "x", 1, 3],
    ["top", 128.875, "y", 0, 1],
    ["bottom", 253.875, "y", 2, 3],
  ] as const)("accepts 2 pixels of drift on the %s edge but rejects 2.125", (edge, position, axis, first, second) => {
    // The two marker calculations straddle 128 or 256, where floating-point spacing doubles.
    const rect = { ...bounds, [edge]: position };
    const marks = markers(1, 1, rect);
    marks[first][axis] -= 1;
    marks[second][axis] += 1;
    expectSafe(image(marks, rect), rect);
    marks[second][axis] += 0.125;
    expect(findRecordingCrop(image(marks, rect), target)).toBeNull();
  });

  it("allows small edge disagreements and protects against common outward errors on all four sides", () => {
    const jitter = markers();
    jitter[0].x += 1;
    jitter[1].y -= 1;
    jitter[2].x -= 1;
    jitter[3].y += 1;
    expect(expectSafe(image(jitter))).toEqual({ x: 115, y: 110, width: 251, height: 132 });
    for (const s of [0.8, 1, 2]) {
      const shifted = markers(s);
      for (const mark of shifted) {
        mark.x += mark.corner.endsWith("Right") ? 3 : -3;
        mark.y += mark.corner.startsWith("bottom") ? 3 : -3;
      }
      expectSafe(blur(image(shifted)));
      // The surrounding colour reaches two pixels inside the true boundary.
      expectSafe(image(shifted, {
        left: bounds.left + 2, top: bounds.top + 2, right: bounds.right - 2, bottom: bounds.bottom - 2,
      }));
    }
  });

  it("checks the entire unsigned run ID and rejects one changed cell, a wrong phase or a swapped corner", () => {
    for (const runId of [0, 0xffff_ffff]) {
      const key = { ...target, runId };
      const frame = image(markers(1, 1, bounds, key));
      expectSafe(frame, bounds, key);
      expect(findRecordingCrop(frame, { ...key, runId: (runId ^ 0x8000_0000) >>> 0 })).toBeNull();
    }
    for (const key of [previous, preview]) {
      const mixed = markers();
      mixed[1].key = key;
      expect(findRecordingCrop(image(mixed), target)).toBeNull();
    }
    const swapped = markers();
    [swapped[0].corner, swapped[2].corner] = [swapped[2].corner, swapped[0].corner];
    expect(findRecordingCrop(image(swapped), target)).toBeNull();
    const damaged = image();
    const { x, y } = markers()[0];
    for (let j = 12; j < 15; j++) {
      for (let i = 12; i < 15; i++) {
        const p = ((y + j) * damaged.width + x + i) * 4;
        damaged.data.set(damaged.data[p] === ink[0] ? paper : ink, p);
      }
    }
    expect(findRecordingCrop(damaged, target)).toBeNull();
  });

  it("rejects missing, repeated or additional conflicting candidates even after finding a complete set", () => {
    const all = markers();
    for (let i = 0; i < 4; i++) {
      expect(findRecordingCrop(image(all.filter((_, j) => i !== j)), target)).toBeNull();
    }
    for (const key of [target, previous, preview]) {
      const extra = { ...all[0], x: 199.5, y: 292.75, key };
      expect(findRecordingCrop(blur(image([...all, extra])), target)).toBeNull();
    }
    const second = markers(1, 1, { left: 180, top: 160, right: 300, bottom: 200 });
    expect(findRecordingCrop(image([...all, ...second]), target)).toBeNull();
    const extra = { ...all[0], x: 180, y: 298 };
    // A damaged fixed bit, payload bit or parity bit still makes the frame ambiguous.
    for (const [x, y] of [[2, 2], [5, 4], [8, 3], [8, 8]]) {
      const damaged = image();
      const cells = recordingMarkerCells(target, extra.corner);
      cells[y * grid + x] ^= 1;
      stamp(damaged, extra, exactCoverage, cells);
      expect(findRecordingCrop(damaged, target), `${x},${y}`).toBeNull();
    }
  });

  it("rejects a readable extra marker even when one of its scan lines is broken", () => {
    const frame = image(markers(), bounds, { height: 378 });
    const extra = { ...markers()[0], x: 180, y: 294, key: { ...target, runId: 0 } };
    const cells = recordingMarkerCells(extra.key, extra.corner);
    const blank = new Uint8Array(cells.length);
    stamp(frame, extra, exactCoverage, blank);
    const control = expectSafe(frame);
    stamp(frame, extra, exactCoverage, cells);
    // Each bar is three pixels wide. At least two rows or columns remain intact,
    // including when (181, 309) splits the middle column into 15 and 17 pixels.
    let checked = 0;
    for (let y = extra.y; y < extra.y + sizeCss; y++) {
      for (let x = extra.x; x < extra.x + sizeCss; x++) {
        const p = (y * frame.width + x) * 4;
        const dark = frame.data[p] === ink[0];
        frame.data.set(dark ? paper : ink, p);
        if (minCellContrast(frame, extra, cells) > 10) {
          checked++;
          expect(findRecordingCrop(frame, target), `${x},${y}`).toBeNull();
        }
        frame.data.set(dark ? ink : paper, p);
      }
    }
    expect(checked).toBe(sizeCss ** 2 - grid ** 2);
    stamp(frame, extra, exactCoverage, blank);
    expect(findRecordingCrop(frame, target)).toEqual(control);
  });

  it("uses the intact row above a split scan line to measure the width of the bar", () => {
    const extra = { ...markers(2)[0], x: 180, y: 294, key: { ...target, runId: 0 } };
    const frame = image([...markers(), extra], bounds, { height: 378 });
    // Only two pixels of the six-pixel bar remain to the left of the break.
    frame.data.set(paper, (324 * frame.width + 182) * 4);
    expect(minCellContrast(frame, extra)).toBeGreaterThan(10);
    expect(findRecordingCrop(frame, target)).toBeNull();
  });

  it.each([
    [11, 0, false, 104], [22, 0, true, 13], [26, 37 / 44, true, 22], [33, 0, false, 104],
  ] as const)("rejects an extra %s-pixel marker with any one inner cell flipped", (side, offset, blurred, floor) => {
    const frame = image();
    const expected = expectSafe(frame);
    const patch = image([], bounds, { width: 48, height: 48 });
    const s = side / sizeCss;
    for (const key of [target, previous, preview, { ...preview, runId: 0xdf70_37df }, { ...target, runId: 0 }]) {
      for (const corner of recordingCorners) {
        const mark = { x: 6 + offset, y: 6 + offset, sx: s, sy: s, key, corner };
        const cells = recordingMarkerCells(key, corner);
        for (let y = 2; y <= 8; y++) {
          for (let x = 2; x <= 8; x++) {
            const i = y * grid + x;
            cells[i] ^= 1;
            patch.data.fill(255);
            stamp(patch, mark, sampledCoverage, cells);
            if (blurred) blur(patch);
            const context = `${key.runId} ${key.phase} ${corner} (${x},${y})`;
            expect(minCellContrast(patch, mark, cells), context).toBeGreaterThan(floor);
            putPatch(frame, patch);
            expect(findRecordingCrop(frame, target), context).toBeNull();
            cells[i] ^= 1;
          }
        }
      }
    }
    patch.data.fill(255);
    putPatch(frame, patch);
    expect(findRecordingCrop(frame, target)).toEqual(expected);
  });

  it("ignores framed quadrants inside and outside the crop, including the old one-flip collision", () => {
    const expected = expectSafe(image());
    // The exact 11×11 pattern has a 3 dark / 1 light / 3 dark split on both axes.
    // At 32px also draw the outline independently of the grid pitch.
    for (const [side, stroke] of [[32, 2], [32, 3], [11, 1], [22, 2], [33, 3]]) {
      const inset = Math.round(2 * side / grid);
      for (const [fg, bg] of [[ink, paper], [[0, 0, 0], [255, 255, 255]]]) {
        for (const [left, top] of [[200, 150], [181, 291]]) {
          const frame = image();
          for (let y = -4; y < side + 4; y++) {
            for (let x = -4; x < side + 4; x++) {
              const ring = Math.min(x, y, side - 1 - x, side - 1 - y);
              const center = Math.min(Math.abs(x + 0.5 - side / 2), Math.abs(y + 0.5 - side / 2));
              const filled = (ring >= 0 && ring < stroke) || (ring >= inset && center >= stroke / 2);
              frame.data.set(filled ? fg : bg, ((top + y) * frame.width + left + x) * 4);
            }
          }
          expect(findRecordingCrop(frame, target), `${side}px stroke ${stroke} at ${left},${top}`).toEqual(expected);
        }
      }
    }
  });

  it("ignores a framed dot or a uniform grey square inside or outside the crop", () => {
    const expected = expectSafe(image());
    for (const top of [150, 290]) {
      const frame = image();
      for (let y = -2; y < 24; y++) {
        for (let x = -2; x < 24; x++) {
          const ring = Math.min(x, y, 21 - x, 21 - y);
          const filled = (ring >= 0 && ring < 2) || ring === 10;
          frame.data.set(filled ? ink : paper, ((top + y) * frame.width + 200 + x) * 4);
        }
      }
      expect(findRecordingCrop(frame, target)).toEqual(expected);
      for (let y = 4; y < 18; y++) {
        for (let x = 4; x < 18; x++) frame.data.set([140, 140, 140], ((top + y) * frame.width + 200 + x) * 4);
      }
      expect(findRecordingCrop(frame, target)).toEqual(expected);
    }
  });

  it.each([1, 2])("distinguishes a grey outline from a sharp extra marker at %s px per cell", (cell) => {
    const frame = image();
    const expected = expectSafe(frame);
    const extra = { ...markers(cell / cellCss)[0], x: 200, y: 290 };
    stamp(frame, extra, exactCoverage);
    // Keep the same ink and paper borders, replacing the entire payload with a grey outline.
    const end = (grid - 2) * cell;
    for (const grey of [118, 119, 120, 130, 131, 140, 150, 151, 162, 163]) {
      const outline = [grey, grey, grey];
      for (let y = 2 * cell; y < end; y++) {
        for (let x = 2 * cell; x < end; x++) {
          const edge = x < 3 * cell || y < 3 * cell || x >= end - cell || y >= end - cell;
          frame.data.set(edge ? outline : paper, ((extra.y + y) * frame.width + extra.x + x) * 4);
        }
      }
      expect(findRecordingCrop(frame, target), String(grey)).toEqual(expected);
    }
    for (const key of [target, previous, preview]) {
      stamp(frame, { ...extra, key }, exactCoverage);
      expect(findRecordingCrop(frame, target), JSON.stringify(key)).toBeNull();
    }
  });

  it.each(["none", "x", "y", "both"] as const)("keeps the crop beside framed symbols with %s blur", (axis) => {
    const filtered = (f: RecordingFrame) => axis === "none" ? f : blur(f, axis === "both" ? undefined : axis);
    const frame = filtered(image());
    const expected = expectSafe(frame);
    const read = (mark: Stamp, symbol?: (x: number, y: number) => boolean, grey = 0) => {
      const patch = image([], bounds, { width: 40, height: 40 });
      if (symbol) {
        const cells = recordingMarkerCells(mark.key, mark.corner);
        const mask = new Uint8Array(cells.length);
        for (let y = 2; y < grid - 2; y++) {
          for (let x = 2; x < grid - 2; x++) {
            cells[y * grid + x] = 0;
            mask[y * grid + x] = Number(symbol(x - 2, y - 2));
          }
        }
        stamp(patch, mark, exactCoverage, cells);
        const cell = mark.sx * cellCss;
        for (let y = Math.floor(mark.y); y < mark.y + grid * cell; y++) {
          for (let x = Math.floor(mark.x); x < mark.x + grid * cell; x++) {
            const area = exactCoverage(mask, x - mark.x, y - mark.y, cell, cell);
            const p = (y * patch.width + x) * 4;
            for (let c = 0; c < 3; c++) patch.data[p + c] += (grey - paper[c]) * area;
          }
        }
      } else {
        stamp(patch, mark, exactCoverage);
      }
      putPatch(frame, filtered(patch));
      return findRecordingCrop(frame, target);
    };

    const outline = (x: number, y: number) => x === 0 || y === 0 || x === 6 || y === 6;
    const cross = (x: number, y: number) => x === y || x + y === 6;
    for (const side of [11, 22]) {
      const mark = { ...markers(side / sizeCss)[0], x: 6, y: 6 };
      for (let grey = 0; grey <= 255; grey++) {
        expect(read(mark, outline, grey), `${side}px grey ${grey}`).toEqual(expected);
      }
      expect(read(mark, (x, y) => x === 3 && y === 3, 130)).toEqual(expected);
      expect(read(mark, (x, y) => outline(x, y) || cross(x, y), 120)).toEqual(expected);
      expect(read(mark, () => true, 110)).toEqual(expected);
      if (side === 22 || axis === "none") {
        for (const key of [target, { ...target, runId: 99 }, { ...preview, runId: 999 }]) {
          expect(read({ ...mark, key }), `${side}px ${key.runId}`).toBeNull();
        }
      }
    }
    expect(read({ ...markers(1 / 3)[0], x: 6.25, y: 6.125 }, () => true, 110)).toEqual(expected);
    const small = { ...markers(14.875 / sizeCss)[0], x: 6.5, y: 6.5 };
    expect(read(small, outline, 85)).toEqual(expected);
    expect(read(small, (x, y) => Math.max(Math.abs(x - 3), Math.abs(y - 3)) % 2 === 1, 123)).toEqual(expected);
    expect(read({ ...markers(16.5 / sizeCss)[0], x: 6.875, y: 6.625 }, cross, 110)).toEqual(expected);
    // Vertical blur used to leave just one mismatched row and column at a normal scale.
    const normal = { ...markers(27 / sizeCss)[0], x: 6, y: 6 };
    expect(read(normal, outline, 130)).toEqual(expected);
    frame.data.set(filtered(image(markers().slice(1))).data);
    expect(read(normal, outline, 130)).toBeNull();
  });

  it("distinguishes a framed × from a valid code or a single-cell error", () => {
    const frame = image();
    const expected = expectSafe(frame);
    const icon = { ...markers(2 / 3)[0], x: 200, y: 290 };
    const cells = recordingMarkerCells(target, icon.corner);
    const rows = Array(7).fill(0);
    const cols = Array(7).fill(0);
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const bit = Number(x === y || x + y === 6);
        cells[(y + 2) * grid + x + 2] = bit;
        rows[y] ^= bit;
        cols[x] ^= bit;
      }
    }
    // Both masks differ from the marker in three places. A flip changes one bit in each.
    expect(rows).toEqual([0, 0, 0, 1, 0, 0, 0]);
    expect(cols).toEqual(rows);
    const small = { ...markers(15.35 / sizeCss)[0], x: 200.33, y: 290.31 };
    stamp(frame, small, sampledCoverage, cells);
    expect(findRecordingCrop(frame, target)).toEqual(expected);
    stamp(frame, icon, exactCoverage, cells);
    expect(findRecordingCrop(frame, target)).toEqual(expected);
  });

  it("rejects duplicates and other phases from one pixel per cell up to the available space", () => {
    const all = markers();
    const options = { width: 960, height: 512, coverage: exactCoverage };
    const fit = options.height / recordingMarker.borderCss;
    expectSafe(image(all, bounds, options));
    for (const key of [target, preview]) {
      for (const s of [1 / 3, 3.5, 4, 6, 8, fit]) {
        const position = s === fit ? { x: options.width - (sizeCss + gapCss) * s, y: gapCss * s } : { x: 521, y: 100 };
        const extra = { ...all[0], ...position, sx: s, sy: s, key };
        const frame = image([...all, extra], bounds, options);
        expect(findRecordingCrop(frame, target), `${key.phase} ${s}×`).toBeNull();
      }
    }
  });

  it("finds a one-pixel bar at every scan-line offset, including the bottom margin", () => {
    const all = markers();
    for (let y = 333; y <= 340; y++) {
      const extra = { ...all[0], x: 215, y, sx: 1 / 3, sy: 1 / 3 };
      expect(findRecordingCrop(image([...all, extra]), target), String(y)).toBeNull();
    }
  });

  // The new parity cells change the ink mixed into their neighbours. For the
  // small stamps below, choose IDs that still clear the original contrast
  // floors at the same positions, sizes, phases, corners and filters.
  const narrow = { ...target, runId: 0x81af_0d3c };
  const shortBar = { ...target, runId: 0xdf30_0f7d };
  const smallPreview: RecordingTarget = { ...preview, runId: 0x8b3e_38c3 };
  const smallLive = { ...target, runId: 0xe38c_3305 };

  it.each([
    [15, 200.25, 289.75, shortBar, exactCoverage, 22],
    [15.03, 198.28, 288.86, { ...target, runId: 0xfbff_ffff }, sampledCoverage, 19],
  ] as const)("rejects readable single flips even when blur reaches across a %spx frame", (side, x, y, key, coverage, count) => {
    const base = image();
    const extra = { ...markers(side / sizeCss)[3], x, y, key };
    const cells = recordingMarkerCells(key, extra.corner);
    let readable = 0;
    for (let row = 2; row <= 8; row++) {
      for (let col = 2; col <= 8; col++) {
        const frame = { ...base, data: base.data.slice() };
        const i = row * grid + col;
        cells[i] ^= 1;
        stamp(frame, extra, coverage, cells);
        blur(frame);
        // At this scale some flips erase the contrast of an entire cell.
        if (minCellContrast(frame, extra, cells) > 0) {
          readable++;
          expect(findRecordingCrop(frame, target), `${col},${row}`).toBeNull();
        }
        cells[i] ^= 1;
      }
    }
    expect(readable).toBe(count);
  });

  it("checks readable extra markers even when their vertical bar looks too narrow for their height", () => {
    for (const [w, h, x, y, coverage, key] of [
      [33, 33.5, 200.5, 280.25, exactCoverage, target], [22, 23, 200.5, 280, exactCoverage, target],
      [23, 23, 200.45, 280, sampledCoverage, narrow],
      ...[34, 45, 56].map((side) => [side, side, 200.45, 280, sampledCoverage, target] as const),
    ] as const) {
      const extra = { ...markers(w / sizeCss, h / sizeCss)[0], x, y, key };
      const frame = image(markers(1, 1, bounds, key));
      expectSafe(frame, bounds, key);
      stamp(frame, extra, coverage);
      expect(minCellContrast(frame, extra)).toBeGreaterThan(88);
      expect(findRecordingCrop(frame, key), `${w}×${h}`).toBeNull();
    }
  });

  it("finds readable one-pixel grids with missing corners at every scan-line offset", () => {
    const base = image();
    const key = shortBar;
    const other = { ...preview, runId: 0xfbff_ffff };
    const thin = markers(1 / 3);
    for (let i = 0; i < 8; i++) {
      const y = 290 + i;
      expectDuplicate(base, { ...thin[3], x: 200.3, y: y + 0.3, key }, 16);
      expectDuplicate(base, { ...thin[1], x: 200.64, y: y + 0.36, key: other }, 4);
    }
    // Both ends of both horizontal bars fall below half coverage.
    const extra = { ...markers(11.4 / sizeCss)[3], x: 200.3, y: 290.3, key };
    stamp(base, extra, exactCoverage);
    expect(minCellContrast(base, extra)).toBeGreaterThan(12);
    expect(findRecordingCrop(base, target)).toBeNull();
  });

  it.each([
    [11.99, 200.76, 290.095, target],
    [11.99, 200.76, 290.095, smallPreview],
    [10.4, 200.3, 287.3, target],
    [10.4, 200.3, 287.3, smallPreview],
  ] as const)("rejects an extra %s-pixel top right at (%s, %s) with %o corners", (side, x, y, key) => {
    const frame = image(markers(1, 1, bounds, key), bounds, { coverage: exactCoverage });
    expectSafe(frame, bounds, key);
    const extra = { ...markers(side / sizeCss)[1], x, y, key: smallPreview };
    stamp(frame, extra, exactCoverage);
    expect(minCellContrast(frame, extra)).toBeGreaterThanOrEqual(10);
    expect(findRecordingCrop(frame, key)).toBeNull();
  });

  it.each([
    [10, 200.295, 287.295, "bottomRight", smallLive, exactCoverage, 1],
    [9.9, 200.3, 287.3, "bottomRight", smallLive, exactCoverage, 12],
    [8.4, 200.295, 286.295, "bottomRight", shortBar, exactCoverage, 7], // seven dark rows
    [9.05, 200.85, 286.03, "bottomRight", { ...target, runId: 0x7b34_927d }, exactCoverage, 1], // bar joins the payload
    [10.7, 469.25, 288, "bottomRight", smallLive, sampledCoverage, 22], // last pixel column
    [11, 200.9375, 283.8125, "topRight", { ...target, runId: 0x000f_fdf7 }, sampledCoverage, 8],
    [13.5, 200.25, 284.8125, "topRight", { ...target, runId: 0x000f_fdf6 }, sampledCoverage, 10],
    // Both horizontal bars have half coverage on the inner row after 8× sampling.
    [23.117198875173926, 199.34269120748155, 260.44471603730926, "bottomLeft", smallPreview, sampledCoverage, 86],
    [23.10413342155516, 199.4758606127929, 272.4481618106947, "bottomLeft", { ...preview, runId: 932095 }, sampledCoverage, 85],
    [23.089432791341096, 199.37660723016597, 276.4555455245427, "bottomLeft", { ...preview, runId: 0 }, sampledCoverage, 84],
  ] as const)("rejects an extra %s-pixel mark at (%s, %s) from either run", (side, x, y, corner, source, coverage, minimum) => {
    const extra = { x, y, sx: side / sizeCss, sy: side / sizeCss, corner, key: source };
    for (const key of [target, source]) {
      const frame = image(markers(1, 1, bounds, key), bounds, { coverage });
      expectSafe(frame, bounds, key);
      stamp(frame, extra, coverage);
      expect(minCellContrast(frame, extra)).toBeGreaterThan(minimum);
      expect(findRecordingCrop(frame, key)).toBeNull();
    }
  });

  it.each([
    [22.75, 199.25, 279.4], [23.1, 199.375, 280.45], [23.27, 199.5, 281.52],
  ])("rejects extra %s-pixel marks at (%s, %s) for every corner and phase", (side, x, y) => {
    const frame = image();
    for (const coverage of [exactCoverage, sampledCoverage]) {
      for (const key of [target, preview]) {
        for (const corner of recordingCorners) {
          const extra = { x, y, sx: side / sizeCss, sy: side / sizeCss, corner, key };
          stamp(frame, extra, coverage);
          const context = `${coverage.name} ${key.phase} ${corner}`;
          expect(minCellContrast(frame, extra), context).toBeGreaterThan(10);
          expect(findRecordingCrop(frame, target), context).toBeNull();
        }
      }
    }
  });

  it("never accepts a corner found only by following a neighbouring row", () => {
    const marks = markers();
    const mark = marks[0];
    mark.x += 0.5; // The middle cell straddles two pixel centres.
    const frame = image(marks);
    expectSafe(frame);
    const center = mark.x + sizeCss / 2;
    for (const y of [mark.y + 1, mark.y + sizeCss - 2]) {
      frame.data.set([141, 141, 141], (y * frame.width + center) * 4);
    }
    expect(minCellContrast(frame, mark)).toBeGreaterThan(22);
    expect(findRecordingCrop(frame, target)).toBeNull();
  });

  it.each([
    [smallPreview, 1802],
    [{ ...preview, runId: 0x833e_38c2 }, 913], // keep the original ID as well
  ] as const)("rejects readable extra markers from 10 to 13 pixels at fractional positions for %o", (key, count) => {
    const base = image();
    let checked = 0;
    for (let i = 0; i < 200; i++) {
      const x = 200 + i / 200;
      const y = 283 + i % 8 + (i * 31 % 200) / 200;
      const frame = { ...base, data: base.data.slice() };
      // At a fixed origin each larger stamp fully covers the previous one.
      for (let step = 200; step <= 260; step++) {
        const side = step / 20;
        const extra = { ...markers(side / sizeCss)[1], x, y, key };
        stamp(frame, extra, exactCoverage);
        if (minCellContrast(frame, extra) < 10) continue;
        checked++;
        expect(findRecordingCrop(frame, target), `${side}px at ${x},${y}`).toBeNull();
      }
    }
    expect(checked).toBe(count);
  });

  it("samples a one-pixel cell on the last row or column without crossing the image edge", () => {
    const base = image();
    const mark = markers(1 / 3)[0];
    expectDuplicate(base, { ...mark, x: 215, y: 341 });
    expectDuplicate(base, { ...mark, x: 469, y: 130 });
  });

  it("rejects readable codes at fractional positions along each image edge", () => {
    const base = image();
    for (const key of [target, previous, preview]) {
      for (const [s, gap] of [[1, 0.1], [1, 0.45], [1, 0.55], [0.67, 0.45]]) {
        const extra = { ...markers(s)[0], key };
        const extent = sizeCss * s + gap;
        for (const x of [gap, base.width - extent]) expectDuplicate(base, { ...extra, x, y: 130.4 });
        for (const y of [gap, base.height - extent]) expectDuplicate(base, { ...extra, x: 220.4, y });
      }
    }
  });

  it("finds readable duplicates near two pixels per cell even with blurred corners", () => {
    const base = image();
    expectDuplicate(base, { ...markers(15 / sizeCss)[3], x: 200.25, y: 289.75, key: shortBar }, 2);
    const sameRun = image(markers(1, 1, bounds, narrow));
    expectSafe(sameRun, bounds, narrow);
    expectDuplicate(sameRun, { ...markers(0.67)[0], x: 200.1, y: 290.48, key: narrow }, 12, narrow);
    // One side of the two-pixel vertical bar crosses the threshold mid-stroke.
    expectDuplicate(sameRun, { ...markers(0.65)[0], x: 16.55, y: 10.1, key: narrow }, 5, narrow);
    for (const s of [0.65, 2 / 3, 0.67, 0.7]) {
      for (const y of [290.1, 290.5, 290.75]) expectDuplicate(base, { ...markers(s)[0], x: 200.1, y }, 0);
    }
  });

  it.each([
    // The outer rows of both bars fade, but the next row still spans the marker.
    [16.04, 198.81, 287.47, 2, { ...preview, runId: 0xffff_ffff }, exactCoverage, "y", 13],
    [14.51, 198.02, 288.32, 0, { ...target, runId: 0x833e_38c3 }, exactCoverage, "x", 0.5],
    [15.03, 198.28, 288.86, 3, { ...target, runId: 0xfbff_ffff }, sampledCoverage, undefined, 3],
  ] as const)("rejects a readable %s-pixel extra after blur at (%s, %s)", (side, x, y, index, key, coverage, axis, minimum) => {
    const mark = { ...markers(side / sizeCss)[index], x, y, key };
    const frame = image();
    stamp(frame, mark, coverage);
    blur(frame, axis);
    expect(minCellContrast(frame, mark)).toBeGreaterThan(minimum);
    expect(findRecordingCrop(frame, target)).toBeNull();
  });

  it("does not overlook an extra readable stamp without its margin or at another scale", () => {
    const all = markers();
    for (const extra of [
      { x: 0, y: 162 }, { x: 447, y: 165 }, { x: 220, y: 0 }, { x: 250, y: 319 },
      { x: 110, y: 206, sx: 0.5, sy: 0.5 }, { x: 195, y: 200, sx: 3, sy: 3 },
    ]) {
      const frame = image([...all, { ...all[0], ...extra }]);
      expect(findRecordingCrop(frame, target), JSON.stringify(extra)).toBeNull();
    }
  });

  it("rejects unverified scales, anisotropy, misalignment, clipping and insufficient space", () => {
    for (const s of [0.5, 0.75, 0.78, 2.01, 2.125, 2.5]) {
      expect(findRecordingCrop(image(markers(s)), target), String(s)).toBeNull();
    }
    for (const sy of [1.04, 1.125]) expect(findRecordingCrop(image(markers(1, sy)), target)).toBeNull();
    const mixed = markers();
    mixed[2] = markers(1.25)[2];
    expect(findRecordingCrop(image(mixed), target)).toBeNull();
    for (const axis of ["x", "y"] as const) {
      const skew = markers();
      skew[3][axis] += 3;
      expect(findRecordingCrop(image(skew), target)).toBeNull();
    }
    for (const rect of [
      { ...bounds, left: 32 }, { ...bounds, bottom: 315 }, { ...bounds, right: 114 }, { ...bounds, top: 228 },
    ]) expect(findRecordingCrop(image(markers(1, 1, rect), rect), target)).toBeNull();
  });

  it("rejects malformed RGBA, transparent or uncertain codes and invalid targets", () => {
    const frame = image();
    expect(findRecordingCrop({ ...frame, width: 480.5 }, target)).toBeNull();
    expect(findRecordingCrop({ ...frame, data: frame.data.subarray(4) }, target)).toBeNull();
    for (const runId of [-1, 0x1_0000_0000, 1.2, NaN]) {
      const invalid = { ...target, runId };
      expect(findRecordingCrop(frame, invalid)).toBeNull();
      expect(() => recordingMarkerCells(invalid, "topLeft")).toThrow(RangeError);
    }
    expect(() => recordingMarkerCells(target, "other" as RecordingCorner)).toThrow(RangeError);
    const { x, y } = markers()[2];
    const p = ((y + 13) * frame.width + x + 13) * 4;
    frame.data[p + 3] = 0;
    expect(findRecordingCrop(frame, target)).toBeNull();
    frame.data.set([140, 140, 140, 255], p);
    expect(findRecordingCrop(frame, target)).toBeNull();
    const blurred = image();
    for (let i = 0; i < 5; i++) blur(blurred);
    expect(findRecordingCrop(blurred, target)).toBeNull();
  });
});

// Read the boundary on the centre line of the original stamp, independently of the detector.
function transitionOffset(frame: RecordingFrame, mark: Stamp, axis: "x" | "y", index = 1) {
  const x = Math.floor(mark.x + (axis === "x" ? index : grid / 2) * cellCss * mark.sx);
  const y = Math.floor(mark.y + (axis === "y" ? index : grid / 2) * cellCss * mark.sy);
  return (y * frame.width + x) * 4;
}

// RGB at the readable transitions in the normalized images, indexed by the
// boundary and then the cell colour after it (paper, ink). Integer edges are pure.
const offGridCases: {
  name: string; pitch: number; offset: number; index: number; position: number; shift: number;
  colors: Partial<Record<number, [number[] | null, number[] | null]>>;
}[] = [
  {
    name: "Firefox 80% 0.375", pitch: 2.4, offset: 0, index: 8, position: 19.2, shift: -0.25,
    colors: {
      0: [null, ink], 1: [[160, 162, 157], null], 5: [paper, ink],
      8: [[204, 204, 199], [74, 79, 74]], 9: [[117, 121, 115], null],
      10: [null, ink], 11: [[160, 162, 157], null],
    },
  },
  {
    name: "WebKit 125% 0.375", pitch: 4.5, offset: 0.75, index: 8, position: 36.75, shift: 0.25,
    colors: {
      0: [null, [193, 194, 188]], 8: [[85, 90, 85], [193, 194, 188]], 11: [[220, 219, 214], null],
    },
  },
  {
    name: "WebKit 125% 3.25", pitch: 4.5, offset: 0.25, index: 3, position: 13.875, shift: 0.25,
    colors: {
      0: [null, [85, 90, 85]], 3: [[58, 63, 59], [220, 220, 214]],
      4: [[193, 194, 189], [85, 90, 85]], 8: [[193, 194, 188], [86, 90, 86]], 11: [[85, 90, 85], null],
    },
  },
];

describe.each(offGridCases)(
  "off-grid SVG rounding in $name", ({ pitch, offset, index, position, shift, colors }) => {
    const key: RecordingTarget = { runId: 0xf1a8_3754, phase: "live" };
    const x = bounds.right;
    const y = 36;
    const rect = { ...bounds, right: x + offset - pitch, top: y + offset + (grid + 1) * pitch };
    const marks = markers(pitch / cellCss, pitch / cellCss, rect, key);
    const cells = recordingMarkerCells(key, "topRight");

    it.each(["x", "y"] as const)("keeps the crop inside the true edges on %s and rejects a 0.25px shift", (axis) => {
      const frame = image(marks, rect, { coverage: exactCoverage });
      const step = axis === "x" ? 4 : frame.width * 4;
      const stride = axis === "x" ? frame.width * 4 : 4;
      const origin = (y * frame.width + x) * 4;
      const bit = (i: number, j: number) => i < 0 || i >= grid ? 0 : cells[axis === "x" ? j * grid + i : i * grid + j];
      const moved = [];
      for (let i = 0; i <= grid; i++) {
        const first = [-1, -1];
        const pixel = Math.floor(offset + i * pitch);
        for (let line = 0; line < offset + grid * pitch; line++) {
          const j = Math.floor((line + 0.5 - offset) / pitch);
          if (j < 0 || j >= grid || bit(i - 1, j) === bit(i, j)) continue;
          const dark = bit(i, j);
          const p = origin + line * stride + pixel * step;
          const color = colors[i]?.[dark];
          if (color) frame.data.set(color, p);
          else {
            // A one-level difference between rows must not hide the shifted boundary.
            if (first[dark] < 0) first[dark] = j;
            if (first[dark] !== j) frame.data[p]++;
          }
          if (i === index) moved.push({ p, dark });
        }
      }
      expectSafe(frame, rect, key);
      // Move the same transition on every line, including across a pixel boundary.
      for (const { p, dark } of moved) {
        for (const k of [0, Math.sign(shift)]) {
          const t = Math.max(0, Math.min(1, position + shift - Math.floor(position) - k));
          const area = dark ? 1 - t : t;
          for (let c = 0; c < 3; c++) frame.data[p + k * step + c] = paper[c] + (ink[c] - paper[c]) * area;
        }
      }
      expect(findRecordingCrop(frame, key)).toBeNull();
    });
  },
);

// Observed SVG column boundaries at 80% and at 150% after rescaling the shared image.
describe.each([
  { edges: [36, 38.5, 40.75, 43.25, 45.5, 48, 50.5, 52.75, 55.25, 57.5, 60, 62], height: 26.5, side: 26.5 },
  { edges: [80.374, 86, 91.061, 96.687, 102, 107.375, 113, 118.062, 123.687, 129, 134.374, 140], height: 59, side: 60 },
])("rounded SVG columns beside $side-pixel markers", ({ edges, height, side }) => {
  const key: RecordingTarget = { runId: 0xf1a8_3754, phase: "live" };
  const width = edges[grid] - edges[0];
  const rect = { ...bounds, left: edges[grid] + width / grid, top: 36 + height + height / grid };
  const [tl, tr, bl, br] = markers(side / sizeCss, side / sizeCss, rect, key);
  const rounded = { ...tl, x: edges[0], y: 36, sx: width / sizeCss, sy: height / sizeCss };

  function render(first = rounded, rest = [tr, bl, br], inner = rect, axis: "x" | "y" = "x") {
    const frame = image(rest, inner, { coverage: exactCoverage });
    stamp(frame, first, (cells, x, y, dx, dy) => {
      const start = edges[0] + (axis === "x" ? x : y);
      let area = 0;
      for (let i = 0; i < grid; i++) {
        const overlap = Math.min(start + 1, edges[i + 1]) - Math.max(start, edges[i]);
        if (overlap > 0) area += overlap * (axis === "x"
          ? exactCoverage(cells, i, y, 1, dy)
          : exactCoverage(cells, x, i, dx, 1));
      }
      return area;
    });
    return frame;
  }

  it("keeps the crop inside the frame when the columns do not fit a uniform pitch", () => {
    // RGB rounding gives measured sizes of 26 × 26.4994 and 59.626 × 59.
    expectSafe(render(), rect, key);
  });

  it.each([
    ["left", "x", 0, 2], ["top", "y", 0, 1], ["right", "x", 3, 1], ["bottom", "y", 3, 2],
  ] as const)("checks %s drift in both directions from the measured SVG endpoints", (_edge, axis, index, pair) => {
    const area = axis === "x" ? rect : { ...rect, left: rect.top, top: rect.left };
    const [sx, sy] = axis === "x" ? [rounded.sx, rounded.sy] : [rounded.sy, rounded.sx];
    const first = markers(sx, sy, area, key)[index];
    // On the opposite edges, matching the SVG width also covers drift away from a size limit.
    const scale = (index === 0 ? side : width) / sizeCss;
    const marks = markers(scale, scale, area, key);
    const rest = marks.filter((_, i) => i !== index);
    const other = marks[pair];
    const origin = other[axis];
    for (const direction of [-1, 1]) {
      for (const drift of [1.875, 2, 2.125, 2.25]) {
        other[axis] = origin + direction * drift;
        const frame = render(first, rest, area, axis);
        const check = () => {
          if (drift <= 2) expectSafe(frame, area, key);
          else expect(findRecordingCrop(frame, key), String(direction * drift)).toBeNull();
        };
        check();
        // Losing one reading on the rounded axis must not bring its fit back into use.
        frame.data[transitionOffset(frame, first, axis)]--;
        check();
      }
    }
  });

  it("still rejects excess spread resolved by the other axes", () => {
    // Even at 1.01 px the outer edges alone allow a 1 px spread. The short side
    // is the rounded width in the first example and the measured height in the second.
    const taller = { ...tr, y: Math.floor(tr.y) + 0.05, sy: (Math.min(width, height) + 1) / sizeCss };
    expectSafe(render(rounded, [taller, bl, br]), rect, key);
    taller.sy += 0.01 / sizeCss;
    const frame = render(rounded, [taller, bl, br]);
    expect(findRecordingCrop(frame, key)).toBeNull();
    // An inconclusive reading on an unrelated column cannot erase that evidence.
    frame.data[transitionOffset(frame, br, "x")]--;
    expect(findRecordingCrop(frame, key)).toBeNull();
  });

  it("still measures the outer margin along the rounded axis", () => {
    const gap = width / grid;
    const area = { ...rect, left: width + 2 * gap };
    const rest = [tr, { ...bl, x: side / grid }, br];
    expectSafe(render({ ...rounded, x: gap }, rest, area), area, key);
    expect(findRecordingCrop(render({ ...rounded, x: gap - 0.03 }, rest, area), key)).toBeNull();
  });

  it("requires matching corners, size and alignment on the rounded image", () => {
    const frame = render();
    expect(findRecordingCrop(frame, { ...key, runId: key.runId + 1 })).toBeNull();
    expect(findRecordingCrop(frame, { ...key, phase: "preview" })).toBeNull();
    expect(findRecordingCrop(render(rounded, [tr, bl]), key)).toBeNull();
    const swapped = [tr, { ...bl, corner: br.corner }, { ...br, corner: bl.corner }];
    expect(findRecordingCrop(render(rounded, swapped), key)).toBeNull();
    expect(findRecordingCrop(render({ ...rounded, x: rounded.x + 3 }), key)).toBeNull();
    expect(findRecordingCrop(render({ ...rounded, sy: (side + 2) / sizeCss }), key)).toBeNull();
  });
});

describe("recording marker lengths", () => {
  it.each(recordingCorners)("keeps a subpixel spread at %s when sampled lengths differ by 1.125", (corner) => {
    const key = { ...target, runId: 0 };
    const right = corner.endsWith("Right");
    const bottom = corner.startsWith("bottom");
    const rect = {
      left: right ? 480 - 371.9175 : 106.61, right: right ? 480 - 106.61 : 371.9175,
      top: bottom ? 352 - 247.9175 : 106.61, bottom: bottom ? 352 - 106.61 : 247.9175,
    };
    // The short side measures 33.5 and the long one 34.625 after 8× sampling.
    // Their true difference is only 11 * (3.1375 - 3.055) = 0.9075.
    const small = 3.055 / cellCss;
    const large = 3.1375 / cellCss;
    const i = recordingCorners.indexOf(corner);
    for (const [sx, sy] of [[small, small], [small, large], [large, small]]) {
      const marks = markers(large, large, rect, key);
      marks[i] = markers(sx, sy, rect, key)[i];
      for (const coverage of [sampledCoverage, exactCoverage]) {
        const frame = image(marks, rect, { coverage });
        const expected = expectSafe(frame, rect, key);
        // The short side is bounded by transitions 2 and 9 even if one reading of 1 is lost.
        const p = transitionOffset(frame, marks[i], sx === small ? "x" : "y");
        frame.data[p + 3] = 0;
        expect(findRecordingCrop(frame, key)).toEqual(expected);
        frame.data[p + 3] = 255;
        frame.data[p]--;
        expect(findRecordingCrop(frame, key)).toEqual(expected);
      }
    }
  });

  function layout(i: number) {
    return {
      left: 108 + i / 40, top: 104 + (i * 17 % 40) / 40,
      right: 372 + (i * 7 % 40) / 40, bottom: 248 + (i * 13 % 40) / 40,
    };
  }

  function spreadMarkers(rect: typeof bounds, side: number, difference: number) {
    const scale = side / sizeCss;
    const marks = markers(scale, scale, rect);
    const larger = (side + difference) / sizeCss;
    marks[0] = markers(larger, larger, rect)[0];
    return marks;
  }

  for (const mode of ["none", "x", "y", "both"] as const) {
    const rect = { left: 108.11, top: 104.11, right: 372.7, bottom: 248.3 };
    const side = 47.625;
    function filtered(frame: RecordingFrame) {
      return mode === "none" ? frame : blur(frame, mode === "both" ? undefined : mode);
    }

    it(`distinguishes a provable outer margin after sampling with ${mode} blur`, () => {
      const leftEdge = (left: number, coverage = sampledCoverage) => {
        const rect = { ...bounds, left };
        return filtered(image(markers(0.8, 0.8, rect), rect, { coverage }));
      };
      const ambiguous = leftEdge(31.21);
      expect(findRecordingCrop(leftEdge(31.19), target)).toBeNull();
      expect(findRecordingCrop(ambiguous, target)).toBeNull();
      // Boundaries 1 and 10 now give at least 4.8125 - 2 * 21.625 / 9 pixels of margin.
      const resolved = leftEdge(31.22);
      expect(resolved.data.some((v, i) => v !== ambiguous.data[i])).toBe(true);
      expectSafe(resolved, { ...bounds, left: 31.22 });
      for (const left of [31.23, 31.24]) expectSafe(leftEdge(left), { ...bounds, left });
      expect(findRecordingCrop(leftEdge(31.19, exactCoverage), target)).toBeNull();
      for (const left of [31.2, 31.21, 31.22]) expectSafe(leftEdge(left, exactCoverage), { ...bounds, left });

      const margin = 31.22;
      const rect = { left: margin, top: margin, right: 480 - margin, bottom: 352 - margin };
      expectSafe(filtered(image(markers(0.8, 0.8, rect), rect)), rect);
    });

    it.each(["left", "top", "right", "bottom"] as const)(
      `rejects a clipped %s margin resolved by internal boundaries with ${mode} blur`, (edge) => {
        const side = 27.15;
        const scale = side / sizeCss;
        const distance = (grid + 2) * side / grid - 0.03;
        const edges = { left: distance, top: distance, right: 480 - distance, bottom: 352 - distance };
        const rect = { left: 108.375, top: 104.125, right: 372.875, bottom: 248.625, [edge]: edges[edge] };
        const marks = markers(scale, scale, rect);
        // From the image edge, samples 0 and 11 suggest space to spare. But boundaries
        // 4 and 11 put the outer margin at most 12.3125 - 5 * (29.5625 - 12.3125) / 7 < 0.
        for (const coverage of [exactCoverage, sampledCoverage]) {
          expect(findRecordingCrop(filtered(image(marks, rect, { coverage })), target), coverage.name).toBeNull();
        }
      },
    );

    it(`keeps an accepted margin when its interval touches or crosses the image edge with ${mode} blur`, () => {
      // At 27 pixels, boundaries 3 and 11 allow exactly zero clearance at the upper bound.
      // At 26 pixels the same readings are also needed for the minimum side length.
      for (const [side, offset] of [[26, 0], [27, -0.01], [27.15, 0]]) {
        const scale = side / sizeCss;
        const d = (grid + 2) * side / grid + offset;
        const rect = { left: d, top: d, right: 480 - d, bottom: 352 - d };
        expectSafe(filtered(image(markers(scale, scale, rect), rect)), rect);
      }
    });

    it(`checks all eight sides after coverage and ${mode} blur`, () => {
      // Even allowing half a sample per endpoint, 11*(31.125-0.125)/7
      // and 11*(12.875+0.125)/3 are more than a pixel apart.
      const marks = spreadMarkers(rect, side, 48.73 - side);
      for (const coverage of [sampledCoverage, exactCoverage]) {
        expect(findRecordingCrop(filtered(image(marks, rect, { coverage })), target), coverage.name).toBeNull();
      }
      expectSafe(filtered(image(spreadMarkers(rect, side, 48.65 - side), rect)), rect);

      const flipped = { left: 107.3, top: 103.3, right: 371.89, bottom: 247.89 };
      const s = side / sizeCss;
      const t = 48.73 / sizeCss;
      for (const [corner, sx, sy] of [[1, t, s], [2, s, t], [3, t, t]]) {
        const stamps = markers(s, s, flipped);
        stamps[corner] = markers(sx, sy, flipped)[corner];
        expect(findRecordingCrop(filtered(image(stamps, flipped)), target), recordingCorners[corner]).toBeNull();
      }
    });

    it(`rejects an isolated spacing error despite a missing reading on another axis with ${mode} blur`, () => {
      const marks = spreadMarkers(rect, side, 1);
      for (const coverage of [sampledCoverage, exactCoverage]) {
        const frame = image(marks, rect, { coverage });
        const control = filtered({ ...frame, data: frame.data.slice() });
        const alpha = transitionOffset(frame, marks[2], "y") + 3;
        expectSafe(control, rect);
        control.data[alpha] = 0;
        expectSafe(control, rect);
        // Move the entire first vertical transition by 1/4 px, keeping both ends fixed.
        stamp(frame, marks[0], (cells, x, y, dx, dy) =>
          coverage(cells, Math.abs(x + 0.5 - dx) < 1 ? x - 0.25 : x, y, dx, dy));
        filtered(frame);
        expect(findRecordingCrop(frame, target), coverage.name).toBeNull();
        frame.data[alpha] = 0;
        expect(findRecordingCrop(frame, target), coverage.name).toBeNull();
      }
    });

    it(`allows for sampling of both endpoints when the interior is unreadable with ${mode} blur`, () => {
      // The top left is at least 48.675 px wide. The bottom left measures 47.625
      // between samples, but its true width is 47.7, exactly one pixel smaller.
      const area = layout(4);
      const marks = spreadMarkers(area, 47.7, 1);
      const frame = filtered(image(marks, area));
      const original = expectSafe(frame, area);
      frame.data[transitionOffset(frame, marks[2], "x") + 3] = 0;
      expect(expectSafe(frame, area)).toEqual(original);
    });

    for (const [area, spread] of [[layout(4), 1.075], [rect, 48.73 - side]] as const) {
      it(`still distinguishes a spread of ${spread.toFixed(3)} from 1 with one unreadable axis and ${mode} blur`, () => {
        for (const difference of [1, spread]) {
          const marks = spreadMarkers(area, side, difference);
          const frame = image(marks, area);
          const mark = marks[3];
          const p = transitionOffset(frame, mark, "x");
          // The first vertical boundary of the last stamp has 3/8 ink coverage.
          expect([...frame.data.slice(p, p + 3)]).toEqual([166, 168, 163]);
          filtered(frame);
          const check = (reading: string) => {
            if (difference > 1) expect(findRecordingCrop(frame, target), reading).toBeNull();
            else expect(expectSafe(frame, area), reading).toEqual({ x: 115, y: 111, width: 251, height: 131 });
          };
          check("unchanged");
          // Without blur, one red step moves the luma error from -0.03125 to -0.28125.
          frame.data[p]--;
          check("one red step");
          // Restore the difference without restoring either solid colour.
          frame.data[p - 4]++;
          check("both pixels mixed");
          frame.data[p - 4]--;
          frame.data[p]++;
          frame.data[p + 3] = 0;
          check("missing internal reading");
          frame.data[p + 3] = 255;
          frame.data[transitionOffset(frame, mark, "x", 0) + 3] = 0;
          check("missing endpoint");
        }
      });
    }
  }

  for (const [i, side, offsets] of [
    [23, 26.27, [0.025, 0.035]],
    [33, 29.19, [0.009, 0.017, 0.025]],
    [47, 30.75, [0.009, 0.017]],
    [48, 36.13, [0.017]],
  ] as const) {
    const edge = (["left", "right", "top", "bottom"] as const)[(Math.floor(i / 32) + i) % 4];
    const axis = edge === "left" || edge === "right" ? "x" : "y";
    const far = edge === "right" || edge === "bottom";
    const key: RecordingTarget = { runId: Math.imul(i + 1, 0x9e37_79b9) >>> 0, phase: i % 3 ? "live" : "preview" };
    const scale = side / sizeCss;
    for (const offset of offsets) {
      const d = (grid + 2) * side / grid + offset;
      const rect = {
        left: 108 + i / 96, top: 104 + (i * 17 % 96) / 96,
        right: 372 + (i * 7 % 96) / 96, bottom: 248 + (i * 13 % 96) / 96,
      };
      rect[edge] = far ? (axis === "x" ? 480 : 352) - d : d;
      const title = `checks a ${offset} px ${edge} margin resolved by mixed transitions with %s blur`;
      it.each([axis === "x" ? "y" : "x", "both"] as const)(title, (mode) => {
        const marks = markers(scale, scale, rect, key);
        const render = () => blur(image(marks, rect), mode === "both" ? undefined : mode);
        expectSafe(render(), rect, key);

        // Move just one corner outward by half a sample, past the image edge.
        marks[far ? 3 : 0][axis] += far ? 1 / 16 : -1 / 16;
        expect(findRecordingCrop(render(), key)).toBeNull();
      });
    }
  }

  it.each(recordingCorners)("checks both margins even when only %s is clipped", (corner) => {
    const side = 27.15;
    const scale = side / sizeCss;
    const d = (grid + 2) * side / grid;
    const rect = { left: d, top: d, right: 480 - d, bottom: 352 - d };
    for (const axis of ["x", "y"] as const) {
      const marks = markers(scale, scale, rect);
      const mark = marks[recordingCorners.indexOf(corner)];
      const far = axis === "x" ? corner.endsWith("Right") : corner.startsWith("bottom");
      const origin = mark[axis];
      mark[axis] = origin + (far ? 0.03 : -0.03);
      expect(findRecordingCrop(blur(image(marks, rect)), target), axis).toBeNull();

      // With exact coverage the upper bound is about -0.00013 px. Blurring along
      // the measured axis widens it past zero, so the original acceptance stands.
      mark[axis] = origin + (far ? 0.003 : -0.003);
      const frame = image(marks, rect, { coverage: exactCoverage });
      expect(findRecordingCrop(frame, target), axis).toBeNull();
      expectSafe(blur(frame, axis), rect);
    }
  });

  for (const [side, spread, i, coverage, blurred] of [
    ...[4, 9, 14, 19, 24, 29, 34, 39].map((i) => [47.625, 1.075, i, sampledCoverage, false] as const),
    [26.4, 1.01, 3, exactCoverage, false],
    [26.4, 1.025, 2, exactCoverage, true],
  ] as const) {
    const rect = layout(i);
    const render = (difference: number) => {
      const frame = image(spreadMarkers(rect, side, difference), rect, { coverage });
      return blurred ? blur(frame) : frame;
    };

    it(`rejects a spread of ${spread} at ${side} pixels (position ${i})`, () => {
      expect(findRecordingCrop(render(spread), target)).toBeNull();
    });
    it(`keeps a spread of exactly one pixel at ${side} pixels (position ${i})`, () => {
      expectSafe(render(1), rect);
    });
  }

  it.each([0.875, 1])("keeps a spread of %s when cell boundaries coincide with sample centres", (spread) => {
    // The smaller stamps have a pitch of 19/8 and start halfway between eighths.
    const rect = { left: 108 + 1 / 16, top: 104 + 3 / 16, right: 372 + 5 / 16, bottom: 248 + 7 / 16 };
    const marks = spreadMarkers(rect, 26.125, spread);
    expectSafe(image(marks, rect), rect);
  });

  it.each([4, 12, 28])("rejects a blurred 25.99-pixel marker at position %i", (i) => {
    const rect = layout(i);
    const s = 25.99 / sizeCss;
    const frame = image(markers(s, s, rect), rect, { coverage: exactCoverage });
    expect(findRecordingCrop(blur(frame), target)).toBeNull();
  });

  for (const coverage of [sampledCoverage, exactCoverage]) {
    it.each([false, true])(`keeps 26 pixels with ${coverage.name} and blur=%s`, (blurred) => {
      const s = 26 / sizeCss;
      for (const i of [4, 12, 28]) {
        const rect = layout(i);
        const frame = image(markers(s, s, rect), rect, { coverage });
        expectSafe(blurred ? blur(frame) : frame, rect);
      }
    });
  }
});

// Independent bounds for sampledCoverage only. Read a pixel on a known transition
// through the middle of a cell, where the perpendicular direction is unmixed.
function sampledEdgeRange(frame: RecordingFrame, mark: Stamp, axis: "x" | "y", at: number) {
  const cells = recordingMarkerCells(mark.key, mark.corner);
  const points: [number, number][] = [];
  for (let i = 0; i <= grid; i++) {
    for (let j = 0; j < grid; j++) {
      const bit = (k: number) => k < 0 || k >= grid ? 0 : cells[axis === "x" ? j * grid + k : k * grid + j];
      if (bit(i - 1) === bit(i)) continue;
      const x = Math.floor(mark.x + (axis === "x" ? i : j + 0.5) * cellCss * mark.sx);
      const y = Math.floor(mark.y + (axis === "y" ? i : j + 0.5) * cellCss * mark.sy);
      const p = (y * frame.width + x) * 4;
      const value = (frame.data[p] + 2 * frame.data[p + 1] + frame.data[p + 2]) / 4;
      const fraction = (bit(i) ? value - 35.5 : 244.75 - value) / 209.25;
      points.push([i, (axis === "x" ? x : y) + fraction]);
      break;
    }
  }
  // For this ID only the top right has an unobservable horizontal boundary.
  expect(points).toHaveLength(axis === "y" && mark.corner === "topRight" ? grid : grid + 1);
  // A half sample plus the largest luma rounding error among the nine k/8 mixes.
  const error = 1 / 16 + 0.1875 / 209.25;
  // Eliminate the origin from |origin + i * pitch - q| <= error for every pair.
  let minPitch = -Infinity;
  let maxPitch = Infinity;
  for (const [i, q] of points) {
    for (const [j, r] of points) {
      if (j <= i) continue;
      minPitch = Math.max(minPitch, (r - q - 2 * error) / (j - i));
      maxPitch = Math.min(maxPitch, (r - q + 2 * error) / (j - i));
    }
  }
  expect(minPitch).toBeLessThanOrEqual(maxPitch);
  // The inner edge lies beyond all observations, so both bounds are monotone in pitch.
  return {
    min: Math.max(...points.map(([i, q]) => q - error + (at - i) * (at < 0 ? maxPitch : minPitch))),
    max: Math.min(...points.map(([i, q]) => q + error + (at - i) * (at < 0 ? minPitch : maxPitch))),
  };
}

describe("recording edge drift", () => {
  it.each([
    ["left", "x", 0, 2], ["right", "x", 1, 3],
    ["top", "y", 0, 1], ["bottom", "y", 2, 3],
  ] as const)("uses all sampled transitions to bound drift after blur on the %s edge", (edge, axis, first, second) => {
    const key = { ...target, runId: 0 };
    const limit = axis === "x" ? 480 : 352;
    const far = first !== 0;
    const rect = { ...bounds, [edge]: far ? limit - 122.192 : 122.192 };
    const a = 3.511 / cellCss;
    const b = 3.516 / cellCss;
    const marks = markers(a, a, rect, key);
    marks[second] = markers(b, b, rect, key)[second];
    // At drift 2.02 the origins are 80.06 and 82.02. Boundaries 1,11 of the
    // first stamp and 2,11 of the second put the edges at <=122.2 and >=124.20138.
    for (const drift of [1.875, 2, 2.02, 2.125]) {
      marks[second][axis] = rect[edge] + (far ? -drift + gapCss * b : drift - (sizeCss + gapCss) * b);
      const frame = blur(image(marks, rect), axis);
      if (drift <= 2) expectSafe(frame, rect, key);
      else expect(findRecordingCrop(frame, key), String(drift)).toBeNull();
    }
  });

  it("resolves 2.005 pixels of drift from exact coverage", () => {
    const rect = { ...bounds, left: 108.875, top: 108.875 };
    const marks = markers(0.8, 0.8, rect);
    marks[0].x = 79;
    marks[2].x = 81.005;
    expect(findRecordingCrop(image(marks, rect, { coverage: exactCoverage }), target)).toBeNull();
  });

  it.each([[79.1, 81.05, true], [79.05, 81.15, false]] as const)(
    "resolves the left edge at marker origins %s and %s", (x0, x1, accepted) => {
      const rect = { ...bounds, left: 108.875 };
      const marks = markers(0.8, 0.8, rect);
      marks[0].x = x0;
      marks[2].x = x1;
      const frame = image(marks, rect);
      const a = sampledEdgeRange(frame, marks[0], "x", grid + 1);
      const b = sampledEdgeRange(frame, marks[2], "x", grid + 1);
      if (accepted) {
        expect(b.max - a.min).toBeLessThanOrEqual(2);
        expect(expectSafe(frame, rect)).toEqual({ x: 116, y: 111, width: 249, height: 130 });
      } else {
        expect(b.min - a.max).toBeGreaterThan(2);
        expect(findRecordingCrop(frame, target)).toBeNull();
      }
    },
  );

  it.each([
    ["left", "x", 0, 2, 79, 48], ["right", "x", 1, 3, 374, 48],
    ["top", "y", 0, 1, 75, 56], ["bottom", "y", 2, 3, 250, 48],
  ] as const)("checks 40 fractional origins on the %s edge for each drift", (edge, axis, first, second, origin, count) => {
    const rect = { ...bounds, [edge]: bounds[edge] + 0.875 };
    const marks = markers(0.8, 0.8, rect);
    const at = first === 0 ? grid + 1 : -1;
    let ambiguous = 0;
    for (const coverage of [exactCoverage, sampledCoverage]) {
      const base = image(marks.filter((_, i) => i !== first && i !== second), rect, { coverage });
      for (const d of [1.9, 1.95, 2.05, 2.1]) {
        for (let i = 0; i < 40; i++) {
          marks[first][axis] = origin + i / 40;
          marks[second][axis] = marks[first][axis] + d;
          const frame = { ...base, data: base.data.slice() };
          stamp(frame, marks[first], coverage);
          stamp(frame, marks[second], coverage);
          let min = d;
          let max = d;
          if (coverage === sampledCoverage) {
            const a = sampledEdgeRange(frame, marks[first], axis, at);
            const b = sampledEdgeRange(frame, marks[second], axis, at);
            min = b.min - a.max;
            max = b.max - a.min;
            expect(min).toBeLessThanOrEqual(d);
            expect(max).toBeGreaterThanOrEqual(d);
          }
          if (min > 2) {
            expect(findRecordingCrop(frame, target), `${coverage.name} d=${d} i=${i}`).toBeNull();
          } else if (max <= 2) {
            expectSafe(frame, rect);
          } else {
            ambiguous++;
            if (findRecordingCrop(frame, target)) expectSafe(frame, rect);
          }
        }
      }
    }
    expect(ambiguous).toBe(count);
  });

  it("keeps the measured drift when the two fits differ only by blur rounding or missing transitions", () => {
    const s = 26 / sizeCss;
    const rect = { ...bounds, top: 104.875 };
    const marks = markers(s, s, rect);
    marks[0].y = 75.35;
    marks[1].y = marks[0].y + 2.02;
    expect(findRecordingCrop(blur(image(marks, rect, { coverage: exactCoverage }), "y"), target)).toBeNull();

    // The same translation is visible at every common transition, even though
    // horizontal blur leaves different sets of readable rows in the two marks.
    marks[0].y = 75.3;
    marks[1].y = marks[0].y + 2;
    expectSafe(blur(image(marks, rect), "x"), rect);
  });

  it("rejects excess drift resolved by internal transitions at different marker sizes after blur", () => {
    const rect = { ...bounds, left: 108.875 };
    const s = 27.125 / sizeCss;
    const t = 27.875 / sizeCss;
    const marks = markers(s, s, rect);
    marks[2] = markers(t, t, rect)[2];
    const render = () => blur(image(marks, rect, { coverage: exactCoverage }), "x");
    marks[0].x -= 1;
    marks[2].x += 1;
    expectSafe(render(), rect);
    marks[0].x -= 0.01;
    marks[2].x += 0.01;
    expect(findRecordingCrop(render(), target)).toBeNull();
  });

  it("still rejects indistinguishable margins on either side of 31.2 pixels", () => {
    const frames = [31.19, 31.21].map((left) => {
      const rect = { ...bounds, left };
      return image(markers(0.8, 0.8, rect), rect);
    });
    expect(frames[0].data.every((v, i) => v === frames[1].data[i])).toBe(true);
    for (const frame of frames) expect(findRecordingCrop(frame, target)).toBeNull();
  });
});

describe("simultaneous recording marker constraints", () => {
  const key = { ...target, runId: 0 };

  // Choose the actual colour change nearest the centre, using the drawing, not
  // the detector's scan lines. For an invisible boundary perturb the centre line.
  function pixels(mark: Stamp, axis: "x" | "y") {
    const cells = recordingMarkerCells(mark.key, mark.corner);
    const mid = Math.floor(grid / 2);
    const lines = Array.from({ length: grid }, (_, j) => j).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
    return Array.from({ length: grid + 1 }, (_, i) => {
      const line = lines.find((j) => {
        const bit = (k: number) => k < 0 || k >= grid ? 0 : cells[axis === "x" ? j * grid + k : k * grid + j];
        return bit(i - 1) !== bit(i);
      }) ?? mid;
      const x = Math.floor(mark.x + (axis === "x" ? i : line + 0.5) * cellCss * mark.sx);
      const y = Math.floor(mark.y + (axis === "y" ? i : line + 0.5) * cellCss * mark.sy);
      return { x, y, axis, i, corner: mark.corner };
    });
  }

  const blurModes = ["none", "x", "y", "both"] as const;

  function checkPerturbations(
    marks: Stamp[],
    rect: typeof bounds,
    valid: boolean,
    modes: readonly (typeof blurModes)[number][] = blurModes,
  ) {
    const points = marks.flatMap((mark) => [...pixels(mark, "x"), ...pixels(mark, "y")]);
    for (const coverage of [sampledCoverage, exactCoverage]) {
      for (const mode of modes) {
        const frame = image(marks, rect, { coverage });
        if (mode !== "none") blur(frame, mode === "both" ? undefined : mode);
        for (const { x, y, axis, i, corner } of points) {
          const p = (y * frame.width + x) * 4;
          for (const delta of [-1, 1]) {
            frame.data[p] += delta;
            const crop = findRecordingCrop(frame, marks[0].key);
            frame.data[p] -= delta;
            const context = `${coverage.name} ${mode} ${corner} ${axis}${i} R${delta}`;
            if (!valid) expect(crop, context).toBeNull();
            else expect(crop && crop.x >= rect.left && crop.y >= rect.top &&
              crop.x + crop.width <= rect.right && crop.y + crop.height <= rect.bottom, context).toBe(true);
          }
        }
      }
    }
  }

  it("keeps the 26-pixel limit with a one-level error at each boundary", () => {
    checkPerturbations(markers(26 / sizeCss), bounds, true);
  });

  it.each(blurModes)("keeps the 66-pixel limit with a one-level error at each boundary (blur: %s)", (mode) => {
    checkPerturbations(markers(66 / sizeCss), bounds, true, [mode]);
  });

  it("keeps a flush margin, one pixel of spread and two pixels of drift simultaneously", () => {
    const rect = { left: 39, top: 39, right: 480 - 39, bottom: 352 - 39 };
    const marks = markers(1, 1, rect);
    const s = 34 / sizeCss;
    marks[0] = markers(s, s, { ...rect, left: rect.left + 2, top: rect.top + 2 })[0];
    checkPerturbations(marks, rect, true);
  });

  it.each([25.96, 26, 26.04])("fits the minimum side and outer margin together at %s pixels", (side) => {
    const pitch = side / grid;
    const rect = { ...bounds, left: 13 * pitch, top: 68.36 + 12 * pitch };
    const marks = markers(side / sizeCss, side / sizeCss, rect, key);
    const frame = image(marks, rect);
    // Boundary 4 has to accommodate the margin and four cells. At 25.96 px
    // even its upper bound (11.8125) falls short of the necessary 5 * 26 / 11.
    const fourth = Math.round((marks[0].x + 4 * pitch) * 8) / 8;
    if (fourth + 1 / 16 < 5 * 26 / grid) expect(findRecordingCrop(frame, key)).toBeNull();
    else expectSafe(frame, rect, key);
  });

  it.each([
    ["x", 0, 3, 0], ["x", 1, 2, 0], ["x", 2, 2, 0], ["x", 3, 2, 0],
    ["y", 0, 8, 0], ["y", 1, 8, 0], ["y", 2, 3, 0], ["y", 3, 3, 0],
    // Only one full pixel column crosses this transition at the shifted origins.
    ["y", 0, 8, 0.5], ["y", 1, 8, 0.5],
  ] as const)("keeps the fourth %s boundary at corner %i, line %i, offset %s after one red step", (axis, i, line, offset) => {
    const horizontal = axis === "x";
    const far = horizontal ? i % 2 === 1 : i >= 2;
    const limit = horizontal ? 480 : 352;
    const edge = horizontal ? (far ? "right" : "left") : (far ? "bottom" : "top");
    const rect = {
      left: 108.375 + offset, top: 100.5, right: 371.625 - offset, bottom: 247.625,
      [edge]: far ? limit - 31.5 : 31.5,
    };
    const scale = 26.125 / sizeCss;
    for (const side of [25.96, 26, 26.125]) {
      const marks = markers(scale, scale, rect);
      const mark = marks[i];
      mark[horizontal ? "sx" : "sy"] = side / sizeCss;
      mark[axis] = far ? limit - side - side / grid : side / grid;
      const frame = image(marks, rect);
      const boundary = far ? grid - 4 : 4;
      const x = Math.floor(mark.x + (horizontal ? boundary : line + 0.5) * cellCss * mark.sx);
      const y = Math.floor(mark.y + (horizontal ? line + 0.5 : boundary) * cellCss * mark.sy);
      const p = (y * frame.width + x) * 4;
      const expected = side < 26 ? null : expectSafe(frame, rect);
      if (horizontal && i === 0) {
        expect([x, y, frame.data[p]]).toEqual([11, 80, side < 26 ? 193 : 220]);
        if (expected) expect(expected).toEqual({ x: 38, y: 107, width: 327, height: 134 });
      }
      expect(findRecordingCrop(frame, target)).toEqual(expected);
      // With a second observation, also move one row beyond the colour error interval.
      for (const delta of offset === 0 ? [-8, -1, 1, 8] : [-1, 1]) {
        frame.data[p] += delta;
        expect(findRecordingCrop(frame, target), `${side} R${delta}`).toEqual(expected);
        frame.data[p] -= delta;
      }
    }
  });

  it("uses the same spread interval for left-edge drift and the opposite corner's height", () => {
    const rect = { ...bounds, left: 113, bottom: 247.5 };
    const marks = markers(31.37 / sizeCss, 31.37 / sizeCss, rect);
    marks[0] = { ...marks[0], x: 80.54, sx: 30.87 / sizeCss };
    marks[2].x = 77.95;
    marks[3].y = 250.44;
    expectSafe(image(marks, rect), rect);

    // Bottom right y3..8 require a pitch >= 2.9. Thus top left x5 puts the
    // edge beyond 114.22, but bottom left x0..6 allow at most 112.1875.
    marks[3].sy = 31.97 / sizeCss;
    const shortest = (273.75 - 259.125 - 1 / 8) / 5 - 1 / grid;
    const longest = (95 - 78 + 1 / 8) / 6;
    expect((94.625 - 1 / 16 + 7 * shortest) - (95 + 1 / 16 + 6 * longest)).toBeGreaterThan(2);
    expect(findRecordingCrop(image(marks, rect), target)).toBeNull();
    marks[0].x -= 0.07;
    expectSafe(image(marks, rect), rect);
  });

  it.each([
    { violation: "margin", side: 27.15, first: 27.15, last: 27.5 },
    { violation: "spread", side: 47.625, first: 48.74, last: 48.125 },
  ])("retains the $violation evidence when another corner loses its sampling fit", ({ side, first, last, violation }) => {
    const edge = 100.063 + first * 12 / grid;
    const rect = {
      left: violation === "margin" ? first * 13 / grid - 0.03 : edge,
      top: violation === "margin" ? bounds.top : edge, right: 375 - side / grid, bottom: bounds.bottom,
    };
    const at = (n: number) => markers(n / sizeCss, n / sizeCss, rect, key);
    const marks = at(side);
    marks[0] = at(first)[0];
    marks[3] = { ...at(last)[3], x: 375.625 };
    const frame = image(marks, rect);
    expect(findRecordingCrop(frame, key)).toBeNull();
    frame.data[transitionOffset(frame, marks[3], "x", 0)]--;
    expect(findRecordingCrop(frame, key)).toBeNull();

    // Even the coarser sampled image proves the violation without the last
    // corner. Bound the original transitions directly from the known drawing.
    const q = (m: Stamp, i: number) => Math.round((m.x + i * cellCss * m.sx) * 8) / 8;
    const minPitch = (m: Stamp, i: number, j: number) => (q(m, j) - q(m, i) - 1 / 8) / (j - i);
    if (violation === "margin") {
      expect(q(marks[0], 4) + 1 / 16 - 5 * minPitch(marks[0], 4, 11)).toBeLessThan(0);
    } else {
      const maxPitch = (q(marks[1], 7) - q(marks[1], 1) + 1 / 8) / 6;
      expect(grid * (minPitch(marks[0], 2, 9) - maxPitch)).toBeGreaterThan(1);
    }
    checkPerturbations(marks, rect, false);
  });
});

describe("readable extra recording markers with broken strokes", () => {
  const key = { ...target, runId: 0 };

  it("rejects an 11px extra with both vertical bars broken on the same row", () => {
    const frame = image();
    const extra = { ...markers(11 / sizeCss)[0], x: 200, y: 289.25, key };
    stamp(frame, extra, exactCoverage);
    for (const x of [200, 210]) frame.data.set([141, 141, 141], (294 * frame.width + x) * 4);
    expect(minCellContrast(frame, extra)).toBeCloseTo(25.5);
    expect(findRecordingCrop(frame, target)).toBeNull();
  });

  it.each([
    [120, 32, 88, 26 / sizeCss, 12],
    [132, 39, 72, 1, 114],
  ])("checks horizontal bars of damaged extras in a 480×%i frame", (height, top, bottom, scale, row) => {
    const rect = { ...bounds, top, bottom };
    const live = { ...target, runId: 32 };
    const extra = { ...markers(0.4, 0.4, rect, live)[0], x: 199.9, y: row + 0.48 };
    for (const current of [live, target, { ...live, phase: "preview" }] as const) {
      const frame = image(markers(scale, scale, rect, current), rect, { height, coverage: exactCoverage });
      expect(findRecordingCrop(frame, current)).toEqual({ x: 114, y: top + 6, width: 252, height: bottom - top - 12 });
      stamp(frame, extra, exactCoverage);
      for (const x of [200, 212]) frame.data.set(paper, ((row + 6) * frame.width + x) * 4);
      expect(minCellContrast(frame, extra)).toBeGreaterThanOrEqual(10);
      expect(findRecordingCrop(frame, current)).toBeNull();
    }
  });

  it.each([242, 243, 275, 276])("preserves the crop and rejects a 23-pixel extra at height %i", (height) => {
    const rect = { ...bounds, top: 39, bottom: 180 };
    const frame = image(markers(1, 1, rect), rect, { height });
    expect(findRecordingCrop(frame, target)).toEqual({ x: 114, y: 45, width: 252, height: 129 });
    stamp(frame, { ...markers(23 / sizeCss)[0], x: 200, y: 12 }, exactCoverage);
    expect(findRecordingCrop(frame, target)).toBeNull();
  });

  it("rejects a 13.2-pixel extra even when both sides disappear on the only interior scan line", () => {
    const live = { ...target, runId: 32 };
    const holes = [[[200, 294], [212, 294]], [[200, 294]], [[212, 294]], [[200, 294], [212, 288]]];
    for (const [current, source] of [[target, live], [live, live], [live, { ...live, phase: "preview" }]] as const) {
      const frame = image(markers(1, 1, bounds, current));
      expect(findRecordingCrop(frame, current)).toEqual({ x: 114, y: 110, width: 252, height: 132 });
      let checked = 0;
      for (const mark of markers(0.4, 0.4, bounds, source)) {
        for (let offset = 0; offset < 6; offset++) {
          const extra = { ...mark, x: 199.9, y: 288.48 + offset };
          for (const missing of holes) {
            stamp(frame, extra, exactCoverage);
            for (const [x, y] of missing) frame.data.set(paper, ((y + offset) * frame.width + x) * 4);
            if (minCellContrast(frame, extra) < 10) continue;
            checked++;
            expect(findRecordingCrop(frame, current), JSON.stringify({ extra, missing })).toBeNull();
          }
        }
      }
      expect(checked).toBeGreaterThanOrEqual(holes.length * 6);
    }
  });

  it.each(recordingCorners)("checks the whole centre uncertainty for a damaged %s duplicate", (corner) => {
    const expected = { x: 114, y: 110, width: 252, height: 132 };
    for (const [side, offset, shift, hole] of [[33.25, 0.32, 0, 0], [31.25, 0.43, 0.25, -1]]) {
      for (const horizontal of [true, false]) {
        const frame = image(markers(1, 1, bounds, key));
        expect(findRecordingCrop(frame, key)).toEqual(expected);
        const x = 200 + (horizontal ? offset : shift);
        const y = 290 + (horizontal ? shift : offset);
        // The estimated centre lies halfway between pixels. The true centre
        // is 0.055 pixels closer to the intact half of the stroke.
        const middle = Math.round((horizontal ? x : y) + side / 2) + hole;
        const first = Math.floor((horizontal ? y : x) + side / (2 * grid));
        for (const source of [key, { ...key, runId: 1 }, { ...key, phase: "preview" as const }]) {
          const extra = { x, y, sx: side / sizeCss, sy: side / sizeCss, corner, key: source };
          stamp(frame, extra, sampledCoverage);
          // An intact conflicting marker is still grounds to reject the frame.
          expect(findRecordingCrop(frame, key)).toBeNull();
          for (const line of [first, first + 1]) {
            const p = (horizontal ? line * frame.width + middle : middle * frame.width + line) * 4;
            frame.data.set(paper, p);
          }
          expect(minCellContrast(frame, extra)).toBeCloseTo(11.50875, 5);
          expect(findRecordingCrop(frame, key)).toBeNull();
        }
      }
    }
  });

  it.each([[22.75, 14], [26.625, 8], [51.5, 24]])(
    "checks broken parallel and perpendicular lines on a %s-pixel extra", (side, expected) => {
      const base = image(markers(), bounds, { height: 376 });
      const extra = { ...markers(side / sizeCss)[0], key, x: 199.5, y: 286.25 };
      const cx = Math.floor(extra.x + side / 2);
      const cy = Math.floor(extra.y + side / 2);
      const left = Math.round(extra.x);
      const right = Math.round(extra.x + side) - 1;
      const half = Math.floor(side / (2 * grid));
      const column = left + half;
      let checked = 0;
      for (const coverage of [sampledCoverage, exactCoverage]) {
        for (const mode of ["none", "x", "y", "both"] as const) {
          const frame = { ...base, data: base.data.slice() };
          stamp(frame, extra, coverage);
          if (mode !== "none") blur(frame, mode === "both" ? undefined : mode);
          for (const missing of [
            [[column, cy], [right - half, cy]],
            [[column, cy - 1], [column, cy], [column, cy + 1]],
            [[left, cy], [right, cy], [cx, Math.round(extra.y)], [cx, Math.round(extra.y + side) - 1]],
          ]) {
            const damaged = { ...frame, data: frame.data.slice() };
            for (const [x, y] of missing) damaged.data.set(paper, (y * frame.width + x) * 4);
            if (minCellContrast(damaged, extra) < 10) continue;
            checked++;
            expect(findRecordingCrop(damaged, target), `${coverage.name} ${mode} ${missing}`).toBeNull();
          }
        }
      }
      expect(checked).toBe(expected);
    },
  );

  it("still finds a fractional duplicate when the centre line crosses a hole", () => {
    const marks = markers(27.5 / sizeCss, 27.5 / sizeCss, bounds, key);
    const frame = image(marks, bounds, { coverage: exactCoverage });
    expectSafe(frame, bounds, key);
    const extra = { ...marks[0], x: 199.5, y: 286.25 };
    stamp(frame, extra, exactCoverage);
    expect(findRecordingCrop(frame, key)).toBeNull();
    frame.data.set(paper, (300 * frame.width + 200) * 4);
    expect(minCellContrast(frame, extra)).toBeGreaterThanOrEqual(10);
    expect(findRecordingCrop(frame, key)).toBeNull();
  });

  it.each([
    [26, 198.875, 286.675, [[200, 306], [199, 304]]],
    [26.625, 199.5, 286.25, [[225, 299]]],
    [28.375, 199.5, 286.25, [[201, 292], [199, 300]]],
    [28.375, 198.875, 286.675, [[213, 287]]],
    [31.25, 199.5, 286.25, [[200, 288], [200, 301]]],
    [32.675, 199.5, 286.25, [[231, 302]]],
    [65.75, 199.5, 286.25, [[203, 318], [200, 343]]],
  ] as const)("reads all centres after damage to a %s-pixel extra at (%s, %s)", (side, x, y, missing) => {
    const frame = image(markers(), bounds, { height: 376 });
    const extra = { ...markers(side / sizeCss)[0], key, x, y };
    stamp(frame, extra, sampledCoverage);
    for (const [px, py] of missing) frame.data.set(paper, (py * frame.width + px) * 4);
    expect(minCellContrast(frame, extra)).toBeGreaterThanOrEqual(10);
    expect(findRecordingCrop(frame, target)).toBeNull();
  });
});
