import { expect, it } from "vitest";
import { arrivalBounds, arrivalVerdict, observeArrival } from "./fixed-arrival";

const bounds = (lower: number, upper = lower) => ({ lower, upper });
const initial = { initial: bounds(990) };
const expired = { expires: 1000, expired: true, revoked: false };

it("includes an intermediate jump past expiry even after the clock returns", () => {
  const jump = observeArrival(initial, bounds(1000), true);
  const back = observeArrival(jump, bounds(991), true);
  expect(arrivalVerdict({ ...expired, clock: back })).toBeUndefined();
});

it.each([[991, 1000, 992, 999], [991, 992, 992, 1002]])(
  "narrows compatible reads [%i,%i] and [%i,%i] on a new clock in both orders", (a,b,c,d) => {
    for (const [x,y] of [[bounds(a,b),bounds(c,d)], [bounds(c,d),bounds(a,b)]]) {
      const jump = observeArrival(initial, x, true);
      const narrowed = observeArrival(jump, y, true);
      expect(arrivalVerdict({ ...expired, clock: narrowed })).toBe(true);
      if (x.upper >= expired.expires) expect(arrivalVerdict({ ...expired, clock: jump })).toBeUndefined();
    }
  });

it.each([4998, 4997])("keeps the same clock evidence in all arrival orders (lower %i)", lower => {
  const first = bounds(4998);
  const samples = [bounds(lower,4998),bounds(4999),bounds(4999,5000)];
  for (const order of [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]]) {
    const clock = order.reduce((c,i) => observeArrival(c, samples[i], true), {initial:first});
    expect(arrivalBounds(clock)).toEqual(bounds(4998,4999));
    expect(arrivalVerdict({...expired, expires:5000, clock})).toBe(true);
  }
});

it("retains incompatible samples within the initial estimate in either order", () => {
  const start = {initial:bounds(-3,8)};
  for (const [x,y] of [[0,7],[7,0]]) {
    const clock = observeArrival(observeArrival(start, bounds(x), true), bounds(y), true);
    expect(arrivalBounds(clock)).toEqual(start.initial);
    expect(arrivalVerdict({...expired, expires:3, clock})).toBeUndefined();
  }
});

it("keeps receipt disqualification final and positive evidence ahead of later absence", () => {
  const evidence = { ...expired, clock: initial, positive: true, denied: true };
  expect(arrivalVerdict(evidence)).toBe(true);
  expect(arrivalVerdict({ ...evidence, revoked: true })).toBe(false);
  expect(arrivalVerdict({ ...evidence, clock: { initial: bounds(1000) } })).toBe(false);
  expect(arrivalVerdict({ ...evidence, positive: false, expired: false })).toBe(false);
});
