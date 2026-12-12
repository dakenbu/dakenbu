import { describe, expect, it } from "vitest";
import { generateAiWordListPrompt, parseWordListText } from "./csv-import";

describe("csv-import", () => {
  it("parses CSV, TSV, and Markdown table formats and skips headers/fences", () => {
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

  it("generates an actionable AI prompt", () => {
    const prompt = generateAiWordListPrompt("自然言語処理", 25);
    expect(prompt).toContain("自然言語処理");
    expect(prompt).toContain("25個");
  });
});
