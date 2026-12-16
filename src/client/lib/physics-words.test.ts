import { afterEach, describe, expect, it, vi } from "vitest";
import { JapaneseTypingEngine } from "../../shared/typing-engine";
import { CHALLENGES, challengeForPath, legacyChallengeRedirect } from "./challenges";
import { CHALLENGE_WORDS } from "./physics-words";
import { practiceResult, resultText } from "./practice";

describe("guest physics challenges", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it.each(["quantum", "physics"] as const)("provides 200 different typeable prompts and notes for %s", topic => {
    const words = CHALLENGE_WORDS[topic];
    expect(words).toHaveLength(200);
    for (const field of ["id", "reading", "display", "hint"] as const) {
      expect(new Set(words.map(word => word[field])).size, field).toBe(words.length);
    }
    const expectedPath = topic === "quantum" ? "/open/quantum" : "/open/often";
    expect(CHALLENGES[topic].path).toBe(expectedPath);
    expect(challengeForPath(CHALLENGES[topic].path)).toBe(topic);
    expect(challengeForPath(CHALLENGES[topic].path + "/")).toBe(topic);
    const guides = new Set<string>();
    for (const { display, reading, hint } of words) {
      expect(display.trim()).toBe(display);
      expect(reading).toMatch(/^[ぁ-ゖー]+$/);
      expect(hint?.trim()).toBeTruthy();
      const engine = new JapaneseTypingEngine(reading);
      const guide = engine.getDisplayState().remainingRomaji;
      expect(guide).toMatch(/^[a-z-]+$/);
      expect(guides.has(guide), display).toBe(false);
      guides.add(guide);
      for (const c of guide) expect(engine.inputKey(c).accepted, display).toBe(true);
      expect(engine.isCompleted(), display).toBe(true);
    }
  });

  it("does not capture room, private, legacy, or unknown routes", () => {
    for (const route of [
      "/",
      "/demo",
      "/quantum",
      "/physics",
      "/often",
      "/open",
      "/open/physics",
      "/open/unknown",
      "/open/often/extra",
      "/r/quantum",
      "/physics/extra",
      "/dashboard",
      "/settings",
      "/__proto__",
    ]) {
      expect(challengeForPath(route)).toBeNull();
    }
  });

  it("redirects legacy /quantum, /physics, /open/physics, /often, and /open paths", () => {
    expect(legacyChallengeRedirect("/quantum")).toBe("/open/quantum");
    expect(legacyChallengeRedirect("/quantum/")).toBe("/open/quantum");
    expect(legacyChallengeRedirect("/physics")).toBe("/open/often");
    expect(legacyChallengeRedirect("/physics/")).toBe("/open/often");
    expect(legacyChallengeRedirect("/open/physics")).toBe("/open/often");
    expect(legacyChallengeRedirect("/often")).toBe("/open/often");
    expect(legacyChallengeRedirect("/open")).toBe("/open/quantum");
    expect(legacyChallengeRedirect("/open/")).toBe("/open/quantum");
    expect(legacyChallengeRedirect("/open/quantum")).toBeNull();
    expect(legacyChallengeRedirect("/open/often")).toBeNull();
    expect(legacyChallengeRedirect("/")).toBeNull();
  });

  it.each(["quantum", "physics"] as const)("formats %s share text cleanly with and without weekly rank", topic => {
    vi.stubEnv("APP_URL", "https://typing.example.org");
    const run = practiceResult({
      durationMs: 60_000, correctKeys: 240, missKeys: 10, completedWords: 13,
      maxCombo: 95, missKeyCounts: { x: 4 }, completedHints: [{ display: "word", hint: "private" }],
      wordLogs: [],
    });
    expect(run.result).toMatchObject({ score: 2212, rankGrade: "A", keysPerSec: 4, accuracy: 96, completedWords: 13 });
    const title = CHALLENGES[topic].title;
    const expectedPath = CHALLENGES[topic].path;
    expect(resultText(title, run.result, 60, { path: expectedPath }).split("\n")).toEqual([
      `「${title}」60秒で13問`,
      "2,212 pt（A）｜4 打/秒｜正確率 96%",
      "#打鍵部",
      `https://typing.example.org${expectedPath}`,
    ]);
    expect(
      resultText(title, run.result, 60, { path: expectedPath, weeklyRank: 2 }).split("\n"),
    ).toEqual([
      `「${title}」60秒で13問｜今週 2位`,
      "2,212 pt（A）｜4 打/秒｜正確率 96%",
      "#打鍵部",
      `https://typing.example.org${expectedPath}`,
    ]);
  });
});
