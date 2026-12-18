import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { practiceResult } from "../lib/practice";
import { ScoreResult } from "./ScoreResult";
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

it("時間制限のある腕試しの結果には打鍵速度と WPM を表示する", () => {
  const run = practiceResult({
    durationMs: 60_000, correctKeys: 240, missKeys: 10, completedWords: 13,
    maxCombo: 54, missKeyCounts: {}, wordLogs: [], completedHints: [],
  });
  const html = renderToStaticMarkup(createElement(ScoreResult, {
    ...run, packTitle: "腕試し", isDemo: true, onRetry: vi.fn(),
  }));
  expect(html.replace(/<[^>]*>/g, "")).toContain("打鍵速度4 打/秒48 WPM");
});
