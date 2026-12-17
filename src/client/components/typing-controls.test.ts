import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TypingInput } from "./TypingInput";

describe("タイピング中の入力とフォーカス", () => {
  it("未確定文字の背景ごと入力欄を透明にし、タップとキーボード入力は受け付ける", () => {
    const html = renderToStaticMarkup(createElement(TypingInput, { "aria-label": "ローマ字入力" }));
    expect(html).toContain('type="text"');
    expect(html).toContain('aria-label="ローマ字入力"');
    expect(html).toMatch(/\bopacity-0\b/);
    expect(html).not.toMatch(/pointer-events-none|disabled|aria-hidden|invisible|\bhidden\b/);
  });
});
