import { describe, expect, it } from "vitest";
import { createCheers, lines } from "./cheers";

describe("基礎練習の応援", () => {
  it("連続正解で勢いが増し、3秒以内には重ねない", () => {
    const coach = createCheers(() => 0.5);
    const keys = (n: number, now: number) => Array.from({ length: n }, () => coach.strike(true, 50, now)?.kind);
    expect(keys(5, 0)).toEqual([undefined, undefined, undefined, undefined, "good"]);
    expect(keys(5, 2999).filter(Boolean)).toEqual([]);
    expect(keys(5, 3000).at(-1)).toBe("great");
    expect(keys(5, 6000).at(-1)).toBe("amazing");
    coach.resetRun();
    expect(keys(5, 9000).at(-1)).toBe("good");
    expect(coach.strike(true, 3, 12000)?.kind).toBe("last");
  });

  it("ミスが続けば励まし、表示間隔を過ぎてから立て直しを褒める", () => {
    const coach = createCheers(() => 0.5);
    expect(coach.strike(false, 20, 0)).toBeUndefined();
    expect(coach.strike(false, 20, 200)?.kind).toBe("easy");
    for (let i = 1; i <= 3; i++) expect(coach.strike(true, 20 - i, i * 800)).toBeUndefined();
    expect(coach.strike(true, 16, 3200)?.kind).toBe("recovery");
    expect(createCheers(() => 0).strike(false, 9, 0)?.kind).toBe("close");
  });

  it("レアな声は10連続以上でだけ出す", () => {
    const coach = createCheers(() => 0);
    const cues = Array.from({ length: 10 }, (_, i) => coach.strike(true, 20 - i, i * 1000));
    expect(cues.filter(Boolean).map(c => c?.kind)).toEqual(["good", "rare"]);
  });

  it("完走時はノーミスと前回からの改善を区別する", () => {
    const coach = createCheers();
    expect(coach.finish(0, 1)?.kind).toBe("perfect");
    expect(coach.finish(1, 2)?.kind).toBe("improved");
    expect(coach.finish(1, 1)?.kind).toBe("done");
    expect(coach.finish(2, undefined)?.kind).toBe("done");
  });

  it("100種類以上あり、課題をまたいでも直近20件と重複しない", () => {
    expect(new Set(lines.map(line => line.text)).size).toBeGreaterThanOrEqual(100);
    const coach = createCheers(() => 0);
    const history: string[] = [];
    for (let i = 0; i < 70; i++) {
      coach.resetRun();
      const cue = coach.finish(0, 0)!;
      expect(history.slice(-20)).not.toContain(cue.text);
      history.push(cue.text);
    }
  });
});
