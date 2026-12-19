import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import dictionary from "../data/reading-variants.json" with { type: "json" };
import { readingReviewPrompt } from "./review-readings.mjs";

it("prints the review prompt when invoked as a CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "dakenbu-review-"));
  try {
    const file = join(dir, "下書き.json");
    const sample = { title: "校閲例", segments: [{ display: "明日", reading: "あした" }] };
    writeFileSync(file, JSON.stringify(sample));
    const output = execFileSync(process.execPath, ["scripts/review-readings.mjs", file], { encoding: "utf8" });
    expect(output.trimEnd()).toBe(readingReviewPrompt(sample));
  } finally {
    rmSync(dir, { recursive: true });
  }
});

it("includes the current dictionary, context and per-segment overrides for review", () => {
  const text = readingReviewPrompt({ title: "校閲例", level: "学部編", segments: [
    { display: "昨日は", reading: "きのうは", alternatives: ["さくじつは"] },
    { display: "ありがとうございました。", reading: "ありがとうございました。", alternatives: [] },
  ] });
  expect(text).toContain(JSON.stringify(dictionary));
  expect(text).toContain("専門用語は原稿の読みを優先");
  expect(text).toContain("文脈を問わず自然に置き換えられる");
  expect(text).toContain('"さくじつは"');
  expect(text).toContain("学部編");
  expect(text).toContain('"number": 2');
  expect(text).toContain('"alternatives": []');
  expect(() => readingReviewPrompt({ segments: [{ display: "明日" }] })).toThrow(/reading/);
});

it("gives reviewers continuous prose and numbered sources without including private notes", () => {
  const reference = { title: "図の説明", citation: "書誌情報", url: "https://example.org/a.pdf", page: 5, locator: "図2" };
  const text = readingReviewPrompt({
    title: "窓辺", subject: "例", level: "教養編", notes: "下書きのメモ",
    references: [{ ...reference, comment: "下書きのメモ" }],
    segments: [{ display: "窓が", reading: "まどが" }, { display: "開いた。", reading: "ひらいた。" }],
  });
  const payload = JSON.parse(text.split("\n原稿\n")[1]);
  expect(payload.text).toBe("窓が開いた。");
  expect(payload.segments.map(s => s.number)).toEqual([1, 2]);
  expect(payload.references).toEqual([{ number: 1, ...reference }]);
  expect(text).not.toContain("下書きのメモ");
  expect(text).toContain("当時の解釈");
  expect(text).toContain("未確認");
  expect(() => readingReviewPrompt({ ...payload, references: [null] })).toThrow(/references/);
});
