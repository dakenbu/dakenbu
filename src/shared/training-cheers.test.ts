import { describe, expect, it } from "vitest";
import script from "../../data/training-cheers.csv?raw";
import { compileCheers, heckleKinds } from "./training-cheers";

describe("応援の台本", () => {
  it("応援と残り時間の台詞をそれぞれ固有の収録IDで引ける", () => {
    const lines = compileCheers(script);
    expect(lines.filter(line => line.kind !== "time" && !heckleKinds.some(kind => line.kind === kind))).toHaveLength(300);
    expect(lines.filter(line => line.kind === "time")).toHaveLength(11);
    expect(new Set(lines.map(line => line.id)).size).toBe(lines.length);
    expect(new Set(lines.map(line => line.text)).size).toBe(lines.length);
  });

  it("ヤジありの各場面には直近20件を除いても選べる台詞がある", () => {
    const lines = compileCheers(script);
    for (const kind of heckleKinds) {
      expect(lines.filter(line => line.kind === kind), kind).toHaveLength(24);
    }
    expect(lines).toContainEqual({ kind: "heckle", id: "heckle-0", text: "ヘイヘイヘイヘーイ！" });
    expect(lines).toContainEqual({ kind: "heckle", id: "heckle-9", text: "もしもーし、指さーん？" });
    expect(lines).toContainEqual({ kind: "bow", id: "bow-0", text: "大変失礼いたしましたー！" });
  });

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
