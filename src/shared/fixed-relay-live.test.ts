import { expect, it } from "vitest";
import { fixedRelayGap, fixedRelayLog, type FixedRelayInput, type FixedRow } from "./fixed-relay-live";

it("compares each pair at its own last common passage", () => {
  const row = (passages: number[]): FixedRow => ({
    team: "blue", phase: "typing", leg: passages.length + 1, completed: 1, total: 10 * passages.length + 1, passages,
  });
  const a = row([40000, 83000]), b = row([30000, 63000]), c = row([42000]);
  expect(fixedRelayGap(a, row([]))).toBeUndefined();
  expect(fixedRelayGap(a, b)).toEqual({ leg: 2, differenceMs: 20000 });
  expect(fixedRelayGap(a, c)).toEqual({ leg: 1, differenceMs: -2000 });
  expect(fixedRelayGap(c, b)).toEqual({ leg: 1, differenceMs: 12000 });
});

it("keeps the longest preset identifiers, completion flags and counts in the ordinary frame", () => {
  const input: FixedRelayInput = {
    type: "fixed-submit", id: crypto.randomUUID(), submission: crypto.randomUUID(), leg: 10,
    logs: Array.from({ length: 20 }, (_, i) => fixedRelayLog("preset-ja-academic", {
      wordId: "preset-ja-academic-w-" + (300 - i), completed: false, correctKeys: 9999,
    })),
  };
  expect(JSON.stringify(input).length).toBeLessThanOrEqual(512);
  expect(input.logs[0]).toEqual([300, false, 9999]);
  expect(() => fixedRelayLog("preset-ja-daily", {
    wordId: "preset-ja-academic-w-300", completed: true, correctKeys: 10,
  })).toThrow();
});
