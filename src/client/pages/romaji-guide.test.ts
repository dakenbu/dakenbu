import { describe, expect, it } from "vitest";
import { BASE_KANA_MAP, DIGRAPH_KANA_MAP, JapaneseTypingEngine } from "../../shared/typing-engine";
import { groups, lookupRomaji, spellings, words } from "./romaji-guide";

function checkSpelling(kana: string, keys: string) {
  const engine = new JapaneseTypingEngine(kana);
  for (const key of keys) {
    expect(engine.nextKeys(), kana + " " + keys).toContain(key);
    expect(engine.inputKey(key).accepted).toBe(true);
  }
  expect(engine.isCompleted(), kana + " " + keys).toBe(true);
}

describe("ローマ字入力ガイド", () => {
  it("対応表と単語の見本は練習画面の表示に一致し、別の打ち方も最後まで打てる", () => {
    const table = { ...BASE_KANA_MAP, ...DIGRAPH_KANA_MAP };
    expect(spellings).toEqual(table);
    expect(lookupRomaji("", "すべて").rows.map(row => row.kana)).toEqual(Object.keys(table));
    for (const group of Object.values(groups)) {
      expect(new Set(group).size).toBe(group.length);
      for (const kana of group) expect(table[kana]).toBeDefined();
    }
    for (const [kana, options] of Object.entries({ ...table, ...words })) {
      expect(new JapaneseTypingEngine(kana).getDisplayState().remainingRomaji, kana).toBe(options[0]);
      for (const keys of options) {
        checkSpelling(kana, keys);
        if (table[kana]) expect(lookupRomaji(keys, "よく使う").rows).toContainEqual({ kana, example: keys });
      }
    }
  });

  it("2文字を別々に打つ組み合わせをすべて検索でき、そのまま打ち切れる", () => {
    for (const kana of Object.keys(DIGRAPH_KANA_MAP)) {
      for (const first of BASE_KANA_MAP[kana[0]]) {
        for (const second of BASE_KANA_MAP[kana[1]]) {
          const split = first + second;
          expect(lookupRomaji(split, "1文字").rows).toContainEqual({ kana, example: split });
          checkSpelling(kana, split);
        }
      }
    }
  });

  it("表示中の分類を問わず、カタカナや大文字、全角英字でも前方一致で探せる", () => {
    const find = (query: string) => lookupRomaji(query, "2文字").rows.map(row => row.kana);
    expect(find("  ＺＩ ")).toEqual(["じ"]);
    expect(find("ジ")[0]).toBe("じ");
    expect(find("ｼﾞｬ")).toEqual(["じゃ"]);
    expect(find("SY")).toContain("しゃ");
    expect(find("sily")).toEqual(["しゃ", "しゅ", "しょ", "しぃ", "しぇ"]);
    expect(find("/")).toEqual(["・"]);
    expect(find("zyx")).toEqual([]);
    expect(find(" ")).toEqual(groups["2文字"]);
    expect(spellings["じ"]).toEqual(["ji", "zi"]);
    expect(spellings["ぢ"]).toEqual(["di"]);
  });
});
