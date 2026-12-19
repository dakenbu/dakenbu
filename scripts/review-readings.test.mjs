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
