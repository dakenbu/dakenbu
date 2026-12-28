import { expect, it, vi } from "vitest";
import { RoomClock } from "./clock";

it("needs three samples, picks the fastest midpoint and ignores wall-clock changes", () => {
  const clock = new RoomClock();
  const base = 1_800_000_000_000;
  clock.estimate(base, 125);
  clock.measure(0, base + 108, 166);
  clock.measure(170, base + 177, 184);
  expect(clock.ready).toBe(false);
  clock.measure(190, base + 200, 221);
  expect(clock.ready).toBe(true);
  expect(clock.local(base + 4200)).toBe(4200);
  const wall = vi.spyOn(Date, "now").mockReturnValue(0);
  try { expect(clock.local(base + 64200)).toBe(64200); } finally { wall.mockRestore(); }
  for (let i = 0; i < 6; i++) clock.measure(500, base + 530, 540);
  expect(clock.local(base + 4200)).toBe(4190);
  clock.reset();
  expect(clock.ready).toBe(false);
});

it("bounds the room time before the first pong and tightens both limits independently", () => {
  const clock = new RoomClock();
  const base = 1_800_000_000_000;
  clock.reset({ sentMs: 0, serverMs: base + 120 });
  clock.estimate(base + 120, 1100);
  expect(clock.upperBound(1500)).toBeCloseTo(base + 1620, 0);
  expect(clock.lowerBound(1500)).toBeCloseTo(base + 520, 0);
  clock.measure(1500, base + 1500, 2500);
  expect(clock.upperBound(3000)).toBeCloseTo(base + 3000, 0);
  clock.measure(2500, base + 2800, 2800);
  expect(clock.latestLocal(base + 63000)).toBeCloseTo(63000 + (63000 - 2800) * 0.0001);
  expect(clock.upperBound(3000)).toBeCloseTo(base + 3000, 0);
  clock.reset({ sentMs: 3000, serverMs: base + 3010 });
  clock.estimate(base + 3010, 3050);
  expect(clock.upperBound(3050)).toBeCloseTo(base + 3060, 0);
  expect(clock.latestLocal(base + 63000)).toBeCloseTo(63040 + (63000 - 3010) * 0.0001);
});

it("covers both rates even when a one-way delay is exactly zero", () => {
  const clock = new RoomClock();
  const base = 1_800_000_000_000;
  clock.measure(0, base + 55_000, 1000);
  const slow = 5000 * (1 - 50 / 1e6);
  expect(clock.upperBound(slow)).toBeGreaterThanOrEqual(base + 60_000);
  expect(clock.earliestLocal(base + 60_000)).toBeLessThanOrEqual(slow);
  clock.measure(5000, base + 60_000, 5000);
  const fast = 5000 + 3000 * (1 + 50 / 1e6);
  expect(clock.latestLocal(base + 63_000)).toBeGreaterThanOrEqual(fast);
  expect(clock.lowerBound(fast)).toBeLessThanOrEqual(base + 63_000);
});

it("retires stale bounds from an hour-old state and authentication", () => {
  const base = 1_800_000_000_000;
  for (const drift of [-170, 170]) {
    const clock = new RoomClock();
    clock.reset({ sentMs: 0, serverMs: base + 10 });
    clock.estimate(base + 10, 20);
    for (let i = 0; i < 6; i++) clock.measure(3_400_000 + drift, base + 3_400_010, 3_400_020 + drift);
    expect(clock.latestLocal(base + 3_403_000)).toBeGreaterThanOrEqual(3_403_000 + drift);
    expect(clock.upperBound(3_403_000 + drift)).toBeGreaterThanOrEqual(base + 3_403_000);
  }
});
