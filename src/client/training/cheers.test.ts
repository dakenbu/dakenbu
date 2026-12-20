import { describe, expect, it } from "vitest";
import { createCheers, lines, type Cheer } from "./cheers";

describe("基礎練習の応援", () => {
  it("連続正解で勢いが増し、3秒以内には重ねない", () => {
    const coach = createCheers(() => 0.5);
    const keys = (n: number, now: number) => Array.from({ length: n }, () => coach.strike(true, 50, now)?.kind);
    expect(keys(5, 0)).toEqual([undefined, undefined, undefined, undefined, "good"]);
    expect(keys(5, 2999).filter(Boolean)).toEqual([]);
    expect(keys(5, 3000).at(-1)).toBe("great");
    expect(["great", "amazing"]).toContain(keys(5, 6000).at(-1));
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

  it.each([0.039, 0.04])("10連続以降のレア抽選は4％（乱数 %s）", random => {
    const coach = createCheers(() => random);
    const cues = Array.from({ length: 20 }, (_, i) => coach.strike(true, 40 - i, i * 1000)).filter(Boolean);
    expect(cues.map(cue => cue?.kind)).toEqual(random < 0.04
      ? ["good", "rare", "rare", "rare"]
      : ["good", "great", "great", expect.stringMatching(/^(great|amazing)$/)]);
  });

  it("完走時はノーミスと前回からの改善を区別する", () => {
    const coach = createCheers();
    expect(coach.finish(0, 1)?.kind).toBe("perfect");
    expect(coach.finish(1, 2)?.kind).toBe("improved");
    expect(coach.finish(1, 1)?.kind).toBe("done");
    expect(coach.finish(2, undefined)?.kind).toBe("done");
  });

  it("課題をまたいで未登場の台詞を優先し、二巡目も直近20件を避ける", () => {
    const perfect = lines.filter(line => line.kind === "perfect");
    let random = 0;
    const coach = createCheers(() => random);
    const history: string[] = [];
    for (const draw of [0, 0.999]) {
      random = draw;
      for (let i = 0; i < perfect.length; i++) {
        coach.resetRun();
        const cue = coach.finish(0, 0)!;
        expect(history.slice(-20)).not.toContain(cue.id);
        history.push(cue.id);
      }
      expect(new Set(history.slice(-perfect.length))).toEqual(new Set(perfect.map(line => line.id)));
    }
  });

  it("40打を毎秒4打で25回完走すると、レアなしでも100件すべて異なる", () => {
    const coach = createCheers(() => 0.5);
    const history: Cheer[] = [];
    for (let round = 0; round < 25; round++) {
      coach.resetRun();
      // 5, 20 and 35 can fire. The cooldown skips both 10 and 15.
      for (let key = 1; key < 40; key++) {
        const cue = coach.strike(true, 40 - key, round * 12000 + key * 250);
        if (cue) history.push(cue);
      }
      history.push(coach.finish(0, 0)!);
    }
    expect(history).toHaveLength(100);
    expect(new Set(history.map(line => line.id)).size).toBe(100);
    expect(new Set(history.map(line => line.kind))).toEqual(new Set(["good", "great", "amazing", "perfect"]));
  });

  it("10連続で出た台詞は20連続の候補に入っても使用済みとして扱う", () => {
    const coach = createCheers(() => 0.04);
    let now = 0;
    function fiveHits() {
      now += 3000;
      for (let i = 0; i < 4; i++) coach.strike(true, 50, now);
      return coach.strike(true, 50, now);
    }

    const great = lines.filter(line => line.kind === "great");
    const history = great.map(() => {
      coach.resetRun();
      fiveHits();
      return fiveHits()?.id;
    });
    expect(new Set(history)).toEqual(new Set(great.map(line => line.id)));
    expect(fiveHits()?.kind).toBe("great"); // 15
    expect(fiveHits()?.kind).toBe("amazing"); // 20
  });

  it("改善の台詞がすべて直近20件にあれば通常の完走でねぎらう", () => {
    const coach = createCheers(() => 0);
    const improved = lines.filter(line => line.kind === "improved");
    for (let i = 0; i < improved.length; i++) expect(coach.finish(1, 2)?.kind).toBe("improved");
    expect(coach.finish(1, 2)?.kind).toBe("done");
  });
});
