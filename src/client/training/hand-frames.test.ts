import { describe, expect, it } from "vitest";
import { keyRows, physicalKey, reachKeys } from "../../shared/training-keyboard";
import { handFrame, handSheets, keyMotion, tilePosition } from "./hand-frames";
import { lessons } from "./lessons";

describe("基礎練習の運指ガイド", () => {
  it("待機姿勢とその練習で使う段だけを、配列と Shift に合わせて準備する", () => {
    expect(handSheets("fjjf", "jis")).toEqual(new Set([0]));
    expect(handSheets("erui", "us")).toEqual(new Set([0, 1]));
    expect(handSheets("c 1E", "jis")).toEqual(new Set([0, 1, 2, 3, 4]));
    expect(handSheets("+", "jis")).toEqual(new Set([0, 4]));
    expect(handSheets("+", "us")).toEqual(new Set([0, 3, 4]));
    expect(handSheets("_", "jis")).toEqual(new Set([0, 4, 5]));
    expect(handSheets("_", "us")).toEqual(new Set([0, 3, 4]));
    expect(handSheets('"', "jis")).toEqual(new Set([0, 3, 4]));
    expect(handSheets('"', "us")).toEqual(new Set([0, 4, 5]));
    expect(handSheets("[]", "jis")).toEqual(new Set([0, 5]));
    expect(handSheets("{}", "us")).toEqual(new Set([0, 4, 5]));
    expect(tilePosition(handFrame("ShiftRightJis") + 2).sheet).toBe(5);
  });

  it("すべての教材を両配列で案内し、ホームポジションの同じ指を左右で対応させる", () => {
    const keys = new Set(Object.values(lessons).flatMap(lesson => [...lesson.keys]));
    for (const key of keys) for (const layout of ["jis", "us"] as const) {
      const { key: cap, shift, right } = physicalKey(key, layout);
      expect(handFrame(cap), key).toBeGreaterThan(0);
      if (shift) expect(handFrame(right ? "ShiftLeft" : "ShiftRight")).toBeGreaterThan(0);
    }
    for (const [index, pair] of ["a;", "sl", "dk", "fj", "gh"].entries()) {
      expect(handFrame(pair[0])).toBe(1 + 3 * index);
      expect(handFrame(pair[1])).toBe(1 + 3 * index);
    }
    for (const key of ["", "as", "Enter"]) expect(handFrame(key)).toBe(0);
  });

  it("連打でも一度押して元の姿勢に戻り、使わない手は動かさない", () => {
    expect(keyMotion(0, 0)).toEqual([0]);
    for (const key of keyRows.join("") + " ") {
      const tile = handFrame(key);
      expect(keyMotion(tile, tile)).toEqual([tile + 2, tile + 1, tile]);
    }
  });

  it("人差し指を伸ばし、次の指に合わせて色を残すか消して戻す", () => {
    expect(keyMotion(10, 13)).toEqual([12, 11, 16, 17, 18, 19, 20, 13]);
    expect(keyMotion(13, 10)).toEqual([15, 14, 20, 19, 18, 17, 16, 10]);
    expect(keyMotion(13, 0)).toEqual([15, 14, 21, 22, 23, 24, 0]);
    expect(keyMotion(13, 4)).toEqual([15, 14, 21, 22, 23, 24, 4]);
  });

  it("打つ手が替わる途中で両手を同時に強調しない", () => {
    const highlighted = (n: number) => (n >= 1 && n <= 20) || n >= 25;
    for (const from of [1, 4, 7, 10, 13, 35, 85, 185]) for (const to of [1, 4, 7, 10, 13, 40, 125]) {
      const release = keyMotion(from, 0);
      const prepare = keyMotion(0, to, from);
      for (let i = 0; i < Math.max(release.length, prepare.length); i++) {
        expect(highlighted(release[i] ?? 0) && highlighted(prepare[i] ?? to)).toBe(false);
      }
    }
  });

  it("230の姿勢を重複なく使い、全てのコマが画像内に収まる", () => {
    const positions = new Set<string>();
    const tiles = [0, 1, 4, 7, 10, 13, ...reachKeys.flatMap(keys => [...keys].map(handFrame))];
    for (const from of tiles) for (const to of tiles) {
      const frames = keyMotion(from, to);
      expect(frames.at(-1)).toBe(to);
      for (const frame of frames) {
        const { sheet, backgroundPosition } = tilePosition(frame);
        positions.add(sheet + " " + backgroundPosition);
      }
    }
    expect(positions.size).toBe(230);
    for (const value of positions) {
      const [, x, y] = value.split(" ");
      expect(parseFloat(x)).toBeLessThanOrEqual(100);
      expect(parseFloat(y)).toBeLessThanOrEqual(100);
    }
    expect(tilePosition(16).backgroundPosition).toBe("25% 75%");
  });
});
