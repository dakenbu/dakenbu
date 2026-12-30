import { JapaneseTypingEngine } from "./typing-engine";
import { parseChallengeCsv } from "./challenge-csv";
import { describe, expect, it } from "vitest";
import { generateAiWordListPrompt, parseWordListText } from "./csv-import";

describe("csv-import", () => {
  it("parses CSV and skips the header and code fences", () => {
    const csv = `
\`\`\`csv
表示テキスト,読み,解説
勾配降下法,こうばいこうかほう,最適化アルゴリズム
API連携,APIレンケイ,外部システムと通信
\`\`\`
`;
    const res = parseWordListText(csv);
    expect(res.validCount).toBe(2);
    expect(res.errorCount).toBe(0);
    expect(res.items[0]).toMatchObject({
      display: "勾配降下法",
      reading: "こうばいこうかほう",
      hint: "最適化アルゴリズム",
      error: null,
    });
    // Katakana & uppercase ASCII are normalized cleanly
    expect(res.items[1]).toMatchObject({
      display: "API連携",
      reading: "apiれんけい",
      error: null,
    });
  });

  it.each([true, false])("parses TSV with three distinct fields (header %s)", header => {
    const row = "電流\tでんりゅう\t電荷の流れ";
    const text = header ? "表示\t読み\t解説\n" + row : row;
    expect(parseWordListText(text)).toEqual({
      validCount: 1, errorCount: 0,
      items: [{
        lineNumber: header ? 2 : 1, display: "電流", reading: "でんりゅう", hint: "電荷の流れ", error: null,
      }],
    });
  });

  it("strips stray spaces from readings automatically", () => {
    const res = parseWordListText("API連携,API れんけい,空白混入の正規化");
    expect(res.validCount).toBe(1);
    expect(res.items[0].reading).toBe("apiれんけい");
    expect(res.items[0].error).toBeNull();
  });

  it("flags kanji or empty readings as validation errors", () => {
    const md = `
| 表示 | 読み | 解説 |
| --- | --- | --- |
| 強化学習 | 強化学習 | 漢字が混じっている |
| 正常な用語 | せいじょうなようご | OK |
`;
    const res = parseWordListText(md);
    expect(res.validCount).toBe(1);
    expect(res.errorCount).toBe(1);
    expect(res.items[0].error).toContain("漢字");
    expect(res.items[1].error).toBeNull();
  });

  it.each(["ゐ", "ゑ", "ゕ", "ゖ", "ヰ", "ヱ", "ヵ", "ヶ", "研究", "😊"])("rejects an unsupported reading %s", reading => {
    expect(parseWordListText("例," + reading).errorCount).toBe(1);
  });

  it.each([
    ["Ｇｉｔ　Ｃｏｍｍｉｔ", "git commit"], ["ＡＰＩ　れん けい、。・", "apiれんけい、。・"], ["っんヴ", "っんゔ"],
  ])("normalizes %s and accepts its complete typing guide", (input, normalized) => {
    const [word] = parseWordListText("例," + input).items;
    expect(word).toMatchObject({ error: null, reading: normalized });
    const engine = new JapaneseTypingEngine(word.reading);
    const guide = engine.getDisplayState().remainingRomaji;
    expect(guide).toMatch(/^[ -~]+$/);
    for (const key of guide) expect(engine.inputKey(key).accepted).toBe(true);
    expect(engine.isCompleted()).toBe(true);
  });

  it("generates an actionable AI prompt", () => {
    const prompt = generateAiWordListPrompt("自然言語処理", 25);
    expect(prompt).toContain("自然言語処理");
    expect(prompt).toContain("25個");
  });
});

describe("CSV files", () => {
  it("reads spreadsheet CSV with BOM, CRLF, quoted commas and escaped quotes", () => {
    const text = '\uFEFFdisplay,reading,hint\r\n"A, B",Ａ ビー,"a ""quote"", here"\r\n';
    expect(parseWordListText(text).items).toEqual([
      { display: "A, B", reading: "aびー", hint: 'a "quote", here', lineNumber: 2, error: null },
    ]);
  });

  it.each(['語,ご,"未完', '語,ご,"解説"余分', '語,ご,解,説', '語,ご,' + "長".repeat(81)])(
    "flags invalid input without silently truncating it (%s)", row => {
      expect(parseWordListText(row).errorCount).toBe(1);
      expect(() => parseChallengeCsv("demo.csv", "demo", 1, "display,reading,hint\n" + row))
        .toThrow("demo.csv:2:");
    },
  );

  it("requires the public header, hints and expected count", () => {
    const parse = (text: string) => parseChallengeCsv("demo.csv", "demo", 1, text);
    expect(() => parse("語,ご,解説")).toThrow("demo.csv:1:");
    expect(() => parse("display,reading,hint\n\n語,ご")).toThrow("demo.csv:3:");
    expect(() => parse("display,reading,hint\n語,ご,解説\n字,じ,説明")).toThrow("wordCount");
    expect(parse("\uFEFFdisplay,reading,hint\r\n語,ゴ,解説")).toEqual([
      { id: "demo-1", display: "語", reading: "ご", hint: "解説" },
    ]);
  });
});
