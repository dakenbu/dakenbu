import { describe, expect, it } from "vitest";
import script from "../../data/training-cheers.csv?raw";
import { compileCheers } from "./training-cheers";

describe("応援の台本", () => {
  it("行を並べ替えても収録ファイルとの対応を維持する", () => {
    const [header, ...rows] = script.trim().split(/\r?\n/);
    const shuffled = compileCheers([header, ...rows.reverse()].join("\r\n"));
    expect(shuffled).toEqual(compileCheers(script).reverse());
    expect(shuffled).toContainEqual({ kind: "good", id: "good-0", text: "いいね！" });
    expect(shuffled).toContainEqual({ kind: "perfect", id: "perfect-0", text: "パーフェクト！" });
  });
  it.each(["good-0,追加", "good-99,いいね！", "../bad-0,不正", "fake-0,不明", 'wrong"id,不正', "good-99,"])(
    "重複や無効な台詞を検出する %s", row => {
      expect(() => compileCheers(script.trim() + "\n" + row)).toThrow(/training-cheers.csv:/);
    });
});
