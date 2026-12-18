import { expect, it } from "vitest";
import dictionary from "../data/reading-variants.json" with { type: "json" };
import { readingReviewPrompt } from "./review-readings.mjs";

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
