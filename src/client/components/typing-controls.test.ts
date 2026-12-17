import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { soundButtonProps } from "./TypingGame";
import { TypingInput } from "./TypingInput";

describe("タイピング中の入力とフォーカス", () => {
  it("未確定文字の背景ごと入力欄を透明にし、タップとキーボード入力は受け付ける", () => {
    const html = renderToStaticMarkup(createElement(TypingInput, { "aria-label": "ローマ字入力" }));
    expect(html).toContain('type="text"');
    expect(html).toContain('aria-label="ローマ字入力"');
    expect(html).toMatch(/\bopacity-0\b/);
    expect(html).not.toMatch(/pointer-events-none|disabled|aria-hidden|invisible|\bhidden\b/);
  });

  it("プレイ中に打鍵音をクリックしても入力先を変えず、音だけを切り替える", () => {
    const toggle = vi.fn();
    const button = soundButtonProps("playing", true, toggle);
    const mouse = { button: 0, preventDefault: vi.fn() };
    button.onMouseDown?.(mouse);
    expect(mouse.preventDefault).toHaveBeenCalledOnce();
    expect(toggle).not.toHaveBeenCalled();
    button.onClick();
    expect(toggle).toHaveBeenCalledOnce();
  });

  it.each(["ready", "starting"] as const)("%s では打鍵音ボタンに通常どおりフォーカスできる", phase => {
    const button = soundButtonProps(phase, false, vi.fn());
    const mouse = { button: 0, preventDefault: vi.fn() };
    button.onMouseDown?.(mouse);
    expect(mouse.preventDefault).not.toHaveBeenCalled();
  });
});
