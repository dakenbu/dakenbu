import { describe, expect, it } from "vitest";
import { computeScoreMetrics, getJstWeekKey, getRankGrade } from "./scoring";

describe("scoring", () => {
  it.each([
    [0, 0, 0], [0, 10, 0], [15, 35, 14], [175, 75, 858], [60, 340, 14],
    [385, 165, 1887], [595, 255, 2916], [665, 285, 3259], [142, 2, 1381],
    [175_000, 75_000, 857_500],
  ])("rounds the exact score for %i hits and %i misses to %i", (hits, misses, points) => {
    expect(computeScoreMetrics(hits, misses).score).toBe(points);
  });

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

  it.each([
    [109, 11, 899, "D"], [92, 1, 900, "C"],
    [163, 7, 1499, "C"], [152, 1, 1500, "B"],
    [244, 13, 2199, "B"], [222, 1, 2200, "A"],
    [319, 10, 2999, "A"], [302, 1, 3000, "S"],
    [401, 11, 3799, "S"], [382, 1, 3800, "S+"],
  ])("grades %i hits and %i misses at a rank boundary (%i → %s)", (hits, misses, score, rankGrade) => {
    expect(computeScoreMetrics(hits, misses)).toMatchObject({ score, rankGrade });
  });

  it("computes ISO week keys in JST", () => {
    // 2026-12-13 01:00 JST is Sunday of 2026-W50; Monday 2026-12-14 00:01 JST is 2026-W51
    const sunJst = new Date("2026-12-13T01:00:00+09:00");
    const monJst = new Date("2026-12-14T00:01:00+09:00");
    expect(getJstWeekKey(sunJst)).toBe("2026-W50");
    expect(getJstWeekKey(monJst)).toBe("2026-W51");
  });

  it.each([
    ["2027-01-03T23:59:59.999", "2026-W53"],
    ["2027-01-04T00:00:00.000", "2027-W01"],
    ["2027-01-04T00:00:00.001", "2027-W01"],
    ["2027-01-05T00:00:00.000", "2027-W01"],
    ["2027-01-10T23:59:59.999", "2027-W01"],
    ["2027-01-11T00:00:00.000", "2027-W02"],
    ["2027-12-31T12:00:00.000", "2027-W52"],
    ["2028-01-02T23:59:59.999", "2027-W52"],
    ["2028-01-03T00:00:00.000", "2028-W01"],
  ])("keeps the ISO week stable at %s JST", (time, week) => {
    expect(getJstWeekKey(new Date(time + "+09:00"))).toBe(week);
  });
});
