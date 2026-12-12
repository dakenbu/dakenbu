import { describe, expect, it } from "vitest";
import { computeScoreMetrics, getJstWeekKey, getRankGrade } from "./scoring";

describe("scoring", () => {
  it("computes score rewarding both speed and accuracy", () => {
    const perfect = computeScoreMetrics(300, 0, 60000);
    expect(perfect.accuracy).toBe(100);
    expect(perfect.score).toBe(3000);
    expect(perfect.rankGrade).toBe("S");
    expect(perfect.keysPerSec).toBe(5);
    expect(perfect.wpm).toBe(60);

    const sloppy = computeScoreMetrics(300, 100, 60000);
    expect(sloppy.accuracy).toBe(75);
    expect(sloppy.score).toBe(Math.round(300 * 0.75 * 0.75 * 10)); // 1688
    expect(sloppy.score).toBeLessThan(perfect.score);
  });

  it("maps rank grades accurately", () => {
    expect(getRankGrade(4000)).toBe("S+");
    expect(getRankGrade(3000)).toBe("S");
    expect(getRankGrade(2200)).toBe("A");
    expect(getRankGrade(1500)).toBe("B");
    expect(getRankGrade(900)).toBe("C");
    expect(getRankGrade(100)).toBe("D");
  });

  it("computes ISO week keys in JST", () => {
    // 2026-12-13 01:00 JST is Sunday of 2026-W50; Monday 2026-12-14 00:01 JST is 2026-W51
    const sunJst = new Date("2026-12-13T01:00:00+09:00");
    const monJst = new Date("2026-12-14T00:01:00+09:00");
    expect(getJstWeekKey(sunJst)).toBe("2026-W50");
    expect(getJstWeekKey(monJst)).toBe("2026-W51");
  });
});
