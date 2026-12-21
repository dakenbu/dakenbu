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
