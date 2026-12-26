import { expect, it, vi } from "vitest";
import { createEnduranceCheers } from "./endurance-cheers";
import { cheerKey, tryReadEnduranceCheers } from "./endurance-local";
import { clearRecord, readEnduranceCheers, saveEnduranceCheers } from "./endurance-storage";

const both = { cheer: true, time: true };
const cheer = { cheer: true, time: false };
const time = { cheer: false, time: true };
const heckle = { ...both, cheerStyle: "heckle" as const };

it("ヤジありなら開始直後でも3連続ミスで反応し、立て直すと味方につく", () => {
  const run = createEnduranceCheers(180, () => 0);
  const strike = (hit: boolean, ms: number) => run.strike(hit, ms, heckle);
  const misses = [10, 20, 30, 40, 50, 3029, 3030, 6030].map(ms => strike(false, ms));
  expect(misses.map(line => line?.kind)).toEqual([undefined, undefined, "heckle", undefined, undefined, undefined, "taunt", undefined]);
  const hits = [6100, 6200, 6300, 6400, 6500, 6600, 6700, 6800, 6900, 9300].map(ms => strike(true, ms));
  expect(hits.filter(Boolean)).toMatchObject([{ kind: "comeback" }, { kind: "respect" }]);
  expect(run.finish(10, 8, heckle)?.kind).toBe("done");
  expect(run.finish(10, 0, heckle)?.kind).toBe("bow");
  expect(run.finish(0, 0, heckle)).toBeUndefined();
});

it("ヤジよりも時間案内と完走を優先する", () => {
  const run = createEnduranceCheers(180, () => 0);
  const misses = (ms: number) => Array.from({ length: 3 }, () => run.strike(false, ms, heckle)).filter(Boolean);
  expect(misses(57_000)).toHaveLength(0);
  expect(run.tick(120, heckle)?.kind).toBe("time");
  expect(misses(62_999)).toHaveLength(0);
  expect(run.strike(false, 63_000, heckle)?.kind).toBe("heckle");
  expect(run.strike(false, 65_999, heckle)).toBeUndefined();
  expect(run.strike(false, 66_000, heckle)?.kind).toBe("taunt");
  run.strike(true, 72_000, heckle);
  expect(misses(175_000)).toHaveLength(0);
  expect(run.finish(1, 10, heckle)?.kind).toBe("done");
});

it.each([180, 300, 600])("時計の更新より打鍵が先でも、案内の3秒前から3秒後の直前まで黙る（%i秒）", duration => {
  const notices = new Set([duration / 2, 30]);
  for (let left = 60; left < duration; left += 60) notices.add(left);
  for (const left of notices) {
    const at = (duration - left) * 1000;
    for (const offset of [-3001, -3000, 0, 1, 2999, 3000]) {
      const expected = offset === -3001 || offset === 3000 ? 1 : 0;
      const normal = createEnduranceCheers(duration);
      const heckling = createEnduranceCheers(duration);
      const cheers = Array.from({ length: 10 }, () => normal.strike(true, at + offset, both));
      const heckles = Array.from({ length: 3 }, () => heckling.strike(false, at + offset, heckle));
      expect(cheers.filter(Boolean)).toHaveLength(expected);
      expect(heckles.filter(Boolean)).toHaveLength(expected);
    }
  }
});

it("時報をオフにしても直前の案内から3秒は控え、毎分の禁止時間は設けない", () => {
  const run = createEnduranceCheers(180);
  const off = { ...heckle, time: false };
  expect(run.tick(120, heckle)?.kind).toBe("time");
  for (let n = 0; n < 3; n++) expect(run.strike(false, 62_999, off)).toBeUndefined();
  expect(run.strike(false, 63_000, off)?.kind).toBe("heckle");
  expect(run.strike(false, 75_001, off)).toBeUndefined();
  expect(run.tick(90, off)?.kind).toBe("good");
  expect(run.strike(false, 92_999, off)).toBeUndefined();
  expect(run.strike(false, 93_000, off)?.kind).toBe("taunt");
  run.strike(true, 95_000, off);
  for (let n = 0; n < 2; n++) run.strike(false, 119_900, off);
  expect(run.strike(false, 120_000, off)?.kind).toBe("heckle");
});

it("非表示の間に立て直し待ちを作らず、お知らせも復帰後に繰り返さない", () => {
  const run = createEnduranceCheers(180);
  for (let n = 0; n < 5; n++) expect(run.strike(false, 500, heckle, false)).toBeUndefined();
  for (let n = 0; n < 3; n++) expect(run.strike(true, 4000, heckle)).toBeUndefined();
  expect(run.tick(120, heckle, false)).toBeUndefined();
  expect(run.tick(120, heckle)).toBeUndefined();
  expect(run.finish(3, 5, heckle)?.kind).toBe("done");
});

it("復帰時にまたいだ案内だけを飛ばし、次に来る案内と締切を区別する", () => {
  const run = createEnduranceCheers(180);
  run.onTabReturn(60_001);
  expect(run.tick(120, heckle)).toBeUndefined();
  run.onTabReturn(89_999);
  expect(run.tick(90, heckle)?.id).toBe("time-0");
  run.onTabReturn(179_999);
  expect(run.finishedInBackground).toBe(false);
  run.onTabReturn(180_000);
  expect(run.finishedInBackground).toBe(true);
});

it.each([90, 30])("設定を閉じた時点で過ぎた残り%d秒の代わりの応援は飛ばし、完走の声は残す", left => {
  const off = { ...heckle, time: false };
  const at = (180 - left) * 1000;
  const before = createEnduranceCheers(180);
  before.skipThrough(at - 1);
  expect(before.tick(left, off)).toBeDefined();
  const run = createEnduranceCheers(180);
  run.skipThrough(at);
  expect(run.tick(left, off)).toBeUndefined();
  run.skipThrough(180_000);
  expect(run.finishedInBackground).toBe(false);
});

it.each([90, 30])("残り%d秒の応援を省いた直後の打鍵で追い打ちができる", left => {
  const at = (180 - left) * 1000;
  const run = createEnduranceCheers(180);
  for (let i = 0; i < 3; i++) run.strike(false, at - 6000, heckle);
  const off = { ...heckle, time: false };
  expect(run.strike(false, at - 2000, off)).toBeUndefined();
  expect(run.tick(left, off)).toBeUndefined();
  expect(run.strike(false, at + 100, off)?.kind).toBe("taunt");
});

it.each([90, 30])("残り%d秒の応援が遅れたときも表示から3秒と15秒を厳守する", left => {
  const at = (180 - left) * 1000;
  const off = { ...heckle, time: false };
  const run = createEnduranceCheers(180);
  run.strike(false, at - 4000, off);
  run.strike(false, at - 2000, off);
  expect(run.strike(false, at + 700, off)).toBeUndefined();
  expect(run.tick(left, off, true, at + 800)).toBeDefined();
  expect(run.strike(false, at + 3799, off)).toBeUndefined();
  expect(run.strike(false, at + 3800, off)?.kind).toBe("heckle");
  const normal = createEnduranceCheers(180);
  const streak = (ms: number) => Array.from({ length: 10 }, () => normal.strike(true, ms, cheer)).at(-1);
  expect(normal.tick(left, cheer, true, at + 800)).toBeDefined();
  expect(streak(at + 15_799)).toBeUndefined();
  expect(streak(at + 15_800)).toBeDefined();
});

it.each([0, 1, 2, 3, 10])("完走時の立て直しは未表示かつ3連続正解以上に限る（%i打）", hits => {
  const run = createEnduranceCheers(180);
  for (let n = 0; n < 3; n++) run.strike(false, 174_999, heckle);
  for (let n = 0; n < hits; n++) expect(run.strike(true, 175_000, heckle)).toBeUndefined();
  expect(run.finish(1 + hits, 3, heckle)?.kind).toBe(hits >= 3 ? "comeback" : "done");
  expect(run.finish(1, 0, heckle)?.kind).toBe("bow");
});

it.each([0, 1])("ヤジありに変える前のミスが%d回なら、その回全体で降参を判定する", misses => {
  const run = createEnduranceCheers(180);
  if (misses) run.strike(false, 500, time);
  run.strike(true, 1000, time);
  run.strike(true, 2000, heckle);
  expect(run.finish(2, misses, heckle)?.kind).toBe(misses ? "done" : "bow");
});

it.each([14_999, 15_000])("感心から%dミリ秒後の20連続正解には通常応援の間隔を適用する", gap => {
  const run = createEnduranceCheers(180);
  const streak = (at: number) => Array.from({ length: 10 }, () => run.strike(true, at, heckle)).at(-1);
  expect(streak(1000)?.kind).toBe("respect");
  expect(Boolean(streak(1000 + gap))).toBe(gap === 15_000);
});

it("ふつう、応援オフ、時間案内だけの間のミスをヤジに持ち越さない", () => {
  const run = createEnduranceCheers(180);
  const muted = { ...heckle, cheer: false };
  for (const options of [cheer, muted, time]) {
    for (let i = 0; i < 5; i++) expect(run.strike(false, 16_000, options)).toBeUndefined();
    expect(run.strike(false, 17_000, heckle)).toBeUndefined();
  }
  expect(run.strike(false, 18_000, heckle)).toBeUndefined();
  expect(run.strike(false, 19_000, heckle)?.kind).toBe("heckle");
  expect(run.finish(40, 0, muted)).toBeUndefined();
  expect(run.finish(40, 0, both)?.kind).toBe("perfect");
});

it.each([
  [180, [120, 0, 60, 30]],
  [300, [240, 180, 0, 120, 60, 30]],
  [600, [540, 480, 420, 360, 300, 240, 180, 120, 60, 30]],
] as const)("残り時間は開始時を除き、折り返しと分が重なっても一度だけ知らせる (%i秒)", (duration, ids) => {
  const run = createEnduranceCheers(duration);
  const played = [];
  for (let left = duration; left >= 0; left--) {
    const line = run.tick(left, both);
    if (line) played.push(line.id);
    expect(run.tick(left, both)).toBeUndefined();
  }
  expect(played).toEqual(ids.map(i => "time-" + i));
});

it("応援だけなら残り時間を読まず、時刻を過ぎた案内は再生しない", () => {
  const run = createEnduranceCheers(180);
  expect(run.tick(120, cheer)).toBeUndefined();
  expect(run.tick(120, both)).toBeUndefined();
  expect(run.tick(90, cheer)?.kind).toBe("good");
  expect(run.tick(59, both)).toBeUndefined();
  expect(run.tick(30, cheer)?.kind).toBe("last");
});

it("連続正解とミスからの回復を応援し、直前の応援と時間案内の前後は空ける", () => {
  const run = createEnduranceCheers(180, () => 0);
  const hits = (n: number, ms: number) => Array.from({ length: n }, () => run.strike(true, ms, both)).filter(Boolean);
  expect(hits(10, 20_000)).toMatchObject([{ kind: "good" }]);
  expect(hits(10, 34_999)).toHaveLength(0);
  run.strike(false, 39_000, both);
  expect(hits(5, 40_000)).toMatchObject([{ kind: "recovery" }]);
  expect(hits(5, 59_000)).toHaveLength(0);
  expect(run.tick(120, both)?.text).toBe("あと2分です！");
  expect(hits(10, 62_999)).toHaveLength(0);
  expect(hits(10, 63_000)).toHaveLength(1);
  expect(hits(10, 77_999)).toHaveLength(0);
  expect(hits(10, 78_000)).toHaveLength(1);
});

it.each([180, 300, 600])("完走の5秒前から応援を控える（%i秒）", duration => {
  for (const before of [5001, 5000]) {
    const run = createEnduranceCheers(duration);
    const cues = Array.from({ length: 10 }, () => run.strike(true, duration * 1000 - before, both));
    expect(cues.filter(Boolean)).toHaveLength(before > 5000 ? 1 : 0);
  }
});

it("時間案内を挟んでも通常の応援同士は15秒空ける", () => {
  const run = createEnduranceCheers(180);
  const streak = (ms: number) => Array.from({ length: 10 }, () => run.strike(true, ms, both)).at(-1);
  expect(streak(54_000)).toBeDefined();
  expect(run.tick(120, both)?.kind).toBe("time");
  expect(streak(68_000)).toBeUndefined();
  expect(streak(69_000)).toBeDefined();
});

it("時間案内だけの場合と無入力のときは完走をほめない", () => {
  const run = createEnduranceCheers(300);
  expect(run.finish(0, 0, both)).toBeUndefined();
  expect(run.finish(1, 0, time)).toBeUndefined();
  expect(run.finish(1, 0, cheer)?.kind).toBe("perfect");
  expect(run.finish(1, 1, cheer)?.kind).toBe("done");
});

it("初期設定はオフ。キー別の集計を消しても設定は残り、条件を消すと元に戻る", () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: {
    getItem: (key: string) => storage.get(key),
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } });
  try {
    const initial = { cheer: false, cheerStyle: "normal", cheerGapSec: 7, time: false, voiceId: null };
    const voices = [{ id: "sample" }];
    expect(readEnduranceCheers(voices)).toEqual(initial);
    expect(tryReadEnduranceCheers(voices)).toEqual(initial);
    for (const broken of ["{", "null", "false", "7", "[]", '"ordinary"']) {
      storage.set(cheerKey, broken);
      expect(tryReadEnduranceCheers(voices)).toBeUndefined();
      expect(readEnduranceCheers(voices)).toEqual(initial);
    }
    for (const cheerStyle of [undefined, "other", true]) {
      storage.set("dakenbu_endurance_cheers_v1", JSON.stringify({ ...both, cheerStyle }));
      expect(readEnduranceCheers(voices)).toEqual({ ...initial, ...both });
    }
    for (const cheerGapSec of [undefined, null, 0, -5, 5, 6, 8, 15, 30, "4", true, [4]]) {
      storage.set("dakenbu_endurance_cheers_v1", JSON.stringify({ ...both, cheerStyle: "heckle", voiceId: "sample", cheerGapSec }));
      expect(readEnduranceCheers(voices)).toEqual({ ...both, cheerStyle: "heckle", voiceId: "sample", cheerGapSec: 7 });
    }
    const next = { ...time, cheerStyle: "heckle" as const, cheerGapSec: 4 as const, voiceId: "sample" };
    expect(saveEnduranceCheers(next)).toBe(true);
    clearRecord("keys");
    expect(readEnduranceCheers(voices)).toEqual(next);
    const removed = readEnduranceCheers([{ id: "other" }]);
    expect(removed).toEqual({ ...next, voiceId: null });
    expect(saveEnduranceCheers({ ...removed, cheer: true })).toBe(true);
    expect(readEnduranceCheers(voices).voiceId).toBeNull();
    clearRecord("endurance");
    expect(readEnduranceCheers(voices)).toEqual(initial);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([90, 30])("応援だけのときは残り%d秒の応援の前後も15秒空ける", left => {
  const at = (180 - left) * 1000;
  for (const gap of [15_000, 14_999, 5_100]) {
    const run = createEnduranceCheers(180);
    const streak = (ms: number) => Array.from({ length: 10 }, () => run.strike(true, ms, cheer)).at(-1);
    expect(Boolean(streak(at - gap))).toBe(gap === 15_000);
    expect(run.tick(left, cheer)).toBeDefined();
    expect(streak(at + 14_999)).toBeUndefined();
    expect(streak(at + 15_000)).toBeDefined();
  }
});

it("時報を直前にオフにしても15秒以内に応援を重ねない", () => {
  const run = createEnduranceCheers(180);
  expect(Array.from({ length: 10 }, () => run.strike(true, 84_000, both)).at(-1)).toBeDefined();
  expect(run.tick(90, cheer)).toBeUndefined();
});

it("応援オフ中のミスと回復を連続正解の判定に反映する", () => {
  const run = createEnduranceCheers(180);
  for (let n = 0; n < 9; n++) run.strike(true, 10_000, cheer);
  run.strike(false, 14_000, time);
  expect(run.strike(true, 20_000, cheer)).toBeUndefined();
  for (let n = 0; n < 4; n++) expect(run.strike(true, 21_000, time)).toBeUndefined();
  const next = Array.from({ length: 5 }, () => run.strike(true, 22_000, cheer));
  expect(next.slice(0, 4)).toEqual(Array(4).fill(undefined));
  expect(next[4]?.kind).toMatch(/^(good|great)$/);
});
