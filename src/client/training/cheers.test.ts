import { describe, expect, it } from "vitest";
import { createCheerPicker, createCheers, isMissCheer, lines, playbackKind, type Cheer } from "./cheers";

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

describe("ヤジあり", () => {
  function practice() {
    const coach = createCheers(() => 0);
    const strike = (hit: boolean, ms: number) => coach.strike(hit, 30, ms, "heckle");
    const press = (hits: number, ms: number) => Array.from({ length: hits }, () => strike(true, ms)).filter(Boolean);
    return { coach, miss: (ms: number) => strike(false, ms), press };
  }

  it("3連続でヤジ、5連続で追い打ちが一度ずつ。立て直しと10連続では味方につく", () => {
    const { miss, press } = practice();
    expect(miss(0)).toBeUndefined();
    expect(miss(100)).toBeUndefined();
    const first = miss(200);
    expect(first?.text).toBe("ヘイヘイヘイヘーイ！");
    expect(isMissCheer(first!)).toBe(true);
    expect(miss(3100)).toBeUndefined();
    const second = miss(3200);
    expect(second?.kind).toBe("taunt");
    expect(isMissCheer(second!)).toBe(true);
    for (let i = 6; i <= 15; i++) expect(miss(i * 1000)).toBeUndefined();
    expect(press(2, 16000)).toHaveLength(0);
    const [answer] = press(1, 16100);
    expect(answer?.text).toBe("おっ、やるじゃん！");
    expect(isMissCheer(answer!)).toBe(false);
    expect(press(6, 17000)).toHaveLength(0);
    expect(press(1, 19100)).toMatchObject([{ kind: "respect" }]);
  });

  it("間隔が短ければ次の打鍵まで待ち、正解に転じてからヤジを出さない", () => {
    const { miss, press } = practice();
    expect([0, 10, 20, 30, 40, 3019].map(miss).filter(Boolean)).toMatchObject([{ kind: "heckle" }]);
    expect(miss(3020)?.kind).toBe("taunt");
    expect(press(12, 6019)).toHaveLength(0);
    expect(press(1, 6020)).toMatchObject([{ kind: "comeback" }]);
    expect(press(1, 9020)).toMatchObject([{ kind: "respect" }]);
    expect(press(1, 12020)).toMatchObject([{ kind: "rare" }]);
    expect([12100, 12200, 12300, 12400, 12500].map(miss).filter(Boolean)).toHaveLength(0);
    expect(press(3, 16000)).toMatchObject([{ kind: "recovery" }]);
  });

  it("2ミスずつではヤジが出ず、課題を変えるとミス数とやりとりをリセットする", () => {
    const { coach, miss, press } = practice();
    expect([miss(0), miss(10), ...press(1, 20), miss(30), miss(40)].filter(Boolean)).toHaveLength(0);
    expect(miss(50)?.kind).toBe("heckle");
    coach.resetRun();
    expect(miss(4000)).toBeUndefined();
    expect(press(3, 5000)).toMatchObject([{ kind: "recovery" }]);
  });

  it("課題をまたいでも直前のヤジから3秒は空ける", () => {
    const { coach, miss } = practice();
    miss(0);
    miss(100);
    expect(miss(200)?.kind).toBe("heckle");
    coach.resetRun();
    miss(500);
    miss(1000);
    expect(miss(3199)).toBeUndefined();
    expect(miss(3200)?.kind).toBe("heckle");
  });

  it("通常応援の直後に5ミスを超えても、最初のヤジを飛ばさない", () => {
    const { miss, press } = practice();
    expect(press(5, 0)).toMatchObject([{ kind: "good" }]);
    expect([100, 200, 300, 400, 500, 2999].map(miss).filter(Boolean)).toEqual([]);
    expect(miss(3000)?.kind).toBe("heckle");
    expect(miss(5999)).toBeUndefined();
    expect(miss(6000)?.kind).toBe("taunt");
    expect(miss(9000)).toBeUndefined();
    expect(press(3, 9001)).toMatchObject([{ kind: "comeback" }]);
  });

  it("立て直す前に2度ヤジが出ても、立て直しの回数はためない", () => {
    const { coach, miss, press } = practice();
    for (const ms of [100, 3100]) {
      expect(miss(ms)).toBeUndefined();
      expect(miss(ms)).toBeUndefined();
      expect(miss(ms)?.kind).toBe("heckle");
      expect(press(1, ms + 1)).toHaveLength(0);
    }
    expect(press(2, 6100)).toMatchObject([{ kind: "comeback" }]);
    expect(press(1, 9100)).toHaveLength(0);
    expect(coach.finish(6, undefined, "heckle")?.kind).toBe("done");
  });

  it("途中のミスで正解数だけを戻し、立て直しは一度だけほめる", () => {
    const { coach, miss, press } = practice();
    [0, 1, 2].forEach(miss);
    expect(press(2, 3100)).toHaveLength(0);
    expect(miss(3200)).toBeUndefined();
    expect(press(2, 3300)).toHaveLength(0);
    expect(press(1, 3400)).toMatchObject([{ kind: "comeback" }]);
    miss(6500);
    expect(press(3, 6600)).toMatchObject([{ kind: "recovery" }]);
    expect(coach.finish(5, undefined, "heckle")?.kind).toBe("done");
  });

  it("ヤジの有無にかかわらず感心するのは連続正解につき一度", () => {
    const { press, miss } = practice();
    expect(press(10, 0)).toMatchObject([{ kind: "good" }]);
    expect(press(1, 3000)).toMatchObject([{ kind: "respect" }]);
    expect(press(30, 6000).some(cue => cue?.kind === "respect")).toBe(false);
    miss(6010);
    expect(press(10, 6100)).toHaveLength(0);
    expect(press(1, 9000)).toMatchObject([{ kind: "respect" }]);
  });

  it("場面を交互に変えても専用台詞は場面ごとの直近20件を避ける", () => {
    let value = 0;
    const pick = createCheerPicker(() => value);
    const previous: string[] = [];
    for (let round = 0; round < 72; round++) {
      if (round % 24 === 0) value = 0.999 - value;
      for (const kind of ["taunt", "comeback", "respect", "bow"] as const) pick(kind);
      const cue = pick("heckle")!;
      expect(previous.slice(-20)).not.toContain(cue.id);
      previous.push(cue.id);
    }
    for (const cue of lines) {
      expect(playbackKind(cue) === "heckle").toBe(["heckle", "taunt"].includes(cue.kind));
    }
  });

  it.each([1, 3, 20, 21])("専用の台詞が%d本でも候補を使い切らず直近の重複を避ける", size => {
    const catalog = lines.filter(line => line.kind === "heckle").slice(0, size);
    const pick = createCheerPicker(() => 0, catalog);
    const ids = Array.from({ length: size * 3 }, () => pick("heckle")?.id);
    for (let start = 0; start < ids.length; start += size) {
      expect(ids.slice(start, start + size)).toEqual(catalog.map(line => line.id));
    }
  });

  it("短い課題の終盤にヤジが出たら結果で見直し、ノーミスなら降参する", () => {
    const { coach, miss } = practice();
    [0, 1, 2].forEach(miss);
    expect(coach.finish(3, undefined, "heckle")?.kind).toBe("comeback");
    coach.resetRun();
    expect(coach.finish(0, undefined, "heckle")?.text).toBe("大変失礼いたしましたー！");
    expect(coach.finish(1, 2, "heckle")?.kind).toBe("improved");
    expect(coach.finish(1, 1, "heckle")?.kind).toBe("done");
    expect(coach.finish(0, undefined)?.kind).toBe("perfect");
  });

  it("課題をまたいで全24本のヤジを一巡し、二巡目も直近20件を避ける", () => {
    const { coach, miss } = practice();
    const history: string[] = [];
    for (let round = 0; round < 48; round++) {
      coach.resetRun();
      const now = round * 4000;
      miss(now);
      miss(now);
      const cue = miss(now);
      expect(cue?.kind).toBe("heckle");
      expect(history.slice(-20)).not.toContain(cue!.id);
      history.push(cue!.id);
    }
    expect(new Set(history.slice(0, 24)).size).toBe(24);
    expect(new Set(history.slice(24)).size).toBe(24);
  });
});
