import { expect, it, vi } from "vitest";
import { createEnduranceCheers } from "./endurance-cheers";
import { clearRecord, readEnduranceCheers, saveEnduranceCheers } from "./endurance-storage";

const both = { cheer: true, time: true };
const cheer = { cheer: true, time: false };
const time = { cheer: false, time: true };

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
  expect(hits(10, 67_999)).toHaveLength(0);
  expect(hits(10, 68_000)).toHaveLength(1);
  expect(hits(10, 82_999)).toHaveLength(0);
  expect(hits(10, 83_000)).toHaveLength(1);
});

it.each([60_000, 90_000, 150_000, 180_000])("時間案内・完走の5秒前から応援を控える (%i ms)", at => {
  for (const before of [5001, 5000]) {
    const run = createEnduranceCheers(180);
    const cues = Array.from({ length: 10 }, () => run.strike(true, at - before, both));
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
    const initial = { cheer: false, cheerStyle: "normal", time: false, voiceId: null };
    const voices = [{ id: "sample" }];
    expect(readEnduranceCheers(voices)).toEqual(initial);
    for (const cheerStyle of [undefined, "other", true]) {
      storage.set("dakenbu_endurance_cheers_v1", JSON.stringify({ ...both, cheerStyle }));
      expect(readEnduranceCheers(voices)).toEqual({ ...initial, ...both });
    }
    const next = { ...time, cheerStyle: "heckle" as const, voiceId: "sample" };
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
