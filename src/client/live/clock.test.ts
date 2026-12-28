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

it.each([-500, -170, 170, 500])("retires stale bounds from an hour-old state and authentication (drift %i ms)", drift => {
  const base = 1_800_000_000_000;
  const clock = new RoomClock();
  clock.reset({ sentMs: 0, serverMs: base + 10 });
  clock.estimate(base + 10, 20);
  // One pong cannot fill the window. Only the larger drifts exceed the old 100 ppm allowance.
  clock.measure(3_400_000 + drift, base + 3_400_010, 3_400_020 + drift);
  expect(clock.latestLocal(base + 3_400_010)).toBe(3_400_020 + drift);
  expect(clock.upperBound(3_400_000 + drift)).toBe(base + 3_400_010);
  expect(clock.latestLocal(base + 3_403_000)).toBeGreaterThanOrEqual(3_403_000 + drift);
  expect(clock.upperBound(3_403_000 + drift)).toBeGreaterThanOrEqual(base + 3_403_000);
});

it("expires each bound only after two heartbeats", () => {
  const base = 1_800_000_000_000;
  function sample(sent: number) {
    const clock = new RoomClock();
    clock.measure(0, base, 0);
    clock.measure(sent, base + sent + 10, sent + 20);
    return clock;
  }
  // The upper bound ages from send, the lower bound from receipt, 20 ms later.
  expect(sample(10_000).upperBound(10_000)).toBeCloseTo(base + 10_001, 0);
  expect(sample(10_001).upperBound(10_001)).toBe(base + 10_011);
  expect(sample(9_980).lowerBound(10_000)).toBeCloseTo(base + 9_999, 0);
  expect(sample(9_981).lowerBound(10_001)).toBe(base + 9_991);
});

it("keeps a tight bound through six recent samples and evicts it on the seventh", () => {
  const base = 1_800_000_000_000;
  const clock = new RoomClock();
  clock.measure(0, base, 0);
  for (let t = 100; t <= 500; t += 100) clock.measure(t, base + t + 10, t + 20);
  expect(clock.upperBound(1000)).toBeCloseTo(base + 1000, 0);
  expect(clock.latestLocal(base + 1000)).toBeCloseTo(1000, 0);
  clock.measure(600, base + 610, 620);
  expect(clock.upperBound(600)).toBe(base + 610);
  expect(clock.latestLocal(base + 610)).toBe(620);
});
