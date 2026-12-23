import { describe, expect, it } from "vitest";
import { scoreTimingError, verifySoloScore } from "./score-submission";

const word = { display: "Python", reading: "python" };
const find = (id: string) => id === "w" ? word : undefined;
const log = { wordId: "w", completedAtMs: 1000, correctKeys: 6, missKeys: 0, completed: true };

describe("solo score validation", () => {
  it("checks server time and reported duration at both edges of the grace period", () => {
    expect(scoreTimingError(54_999, 60_000)).toContain("経過時間");
    expect(scoreTimingError(55_000, 60_000)).toBeNull();
    expect(scoreTimingError(55_000, 60_001)).toContain("プレイ時間");
    expect(scoreTimingError(65_000, 70_000)).toBeNull();
    expect(scoreTimingError(75_000, 70_001)).toContain("プレイ時間");
  });

  it("counts a final miss without completing the word, and accepts equal timestamps", () => {
    const last = { ...log, completedAtMs: 65_000, completed: false, correctKeys: 0, missKeys: 1 };
    expect(verifySoloScore([log, log, last], find)).toMatchObject({
      totals: { correctKeys: 12, missKeys: 1, completedWords: 2 },
      metrics: { keysPerSec: 0.2, score: 102 },
    });
    expect(verifySoloScore([{ ...last, completedAtMs: 65_001 }], find)).toHaveProperty("error");
    expect(verifySoloScore([{ ...last, missKeys: 0 }], find)).toHaveProperty("error");
  });

  it("accepts exactly 18 keys per second and rejects one extra key", () => {
    const logs = Array(180).fill(log);
    expect(verifySoloScore(logs, find)).toMatchObject({ metrics: { keysPerSec: 18 } });
    const partial = { ...log, completed: false, correctKeys: 1 };
    expect(verifySoloScore([...logs, partial], find)).toHaveProperty("error");
  });
});

it("checks total misses from logs even when each word and the client's reported sum fit", () => {
  const half = { ...log, missKeys: 1500 };
  expect(verifySoloScore([half, half], find)).toMatchObject({ totals: { missKeys: 3000 } });
  expect(verifySoloScore([half, { ...half, missKeys: 1501 }], find)).toHaveProperty("error");
});
