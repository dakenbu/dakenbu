import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KeyboardDiagram, missFeedback } from "./KeyboardDiagram";

const stroke = (key: string, code: string, shiftKey = false, caps = false) => ({
  key, code, shiftKey, getModifierState: (name: string) => caps && name === "CapsLock",
});

describe("基礎練習の誤打ガイド", () => {
  it("押したキーだけに誤打の印を付け、次に打つキーを残す", () => {
    const { missed, message } = missFeedback("f", "jis", "fj", stroke("d", "KeyD"));
    expect(message).toContain("D");
    const html = renderToStaticMarkup(createElement(KeyboardDiagram, { active: "f", layout: "jis", missed }));
    expect(html).toMatch(/class="lit"[^>]*>F<\/kbd>/);
    expect(html).toMatch(/class="missed"[^>]*>D<\/kbd>/);
    expect(html.match(/class="missed"/g)).toHaveLength(1);
  });

  it("空白のない課題でも押し間違えた Space を表示する", () => {
    const { missed } = missFeedback("j", "us", "fj", stroke(" ", "Space"));
    const html = renderToStaticMarkup(createElement(KeyboardDiagram, { active: "j", layout: "us", missed }, "hands"));
    expect(html).toContain('class="space missed">Space</kbd>');
  });

  it("記号は物理キーを優先し、code がなければ選んだ配列の刻印から探す", () => {
    expect(missFeedback("f", "us", "fj", stroke(":", "Semicolon", true)).missed).toBe(";");
    expect(missFeedback("f", "jis", "fj", stroke("+", "", true)).missed).toBe(";");
    expect(missFeedback("f", "us", "f+1", stroke("+", "", true)).missed).toBe("=");
    expect(missFeedback("f", "jis", "f=1", stroke("=", "Unidentified", true)).missed).toBe("-");
  });

  it("図の外のキーと、非表示の数字段には別の赤いキーを使う", () => {
    for (const [key, code] of [["5", "Digit5"], ["@", "BracketLeft"], [":", "Quote"], ["^", "Equal"]]) {
      const feedback = missFeedback("f", "jis", "fj", stroke(key, code));
      expect(feedback.outside).toBe(key);
      expect(feedback.missed).toBeUndefined();
    }
    expect(missFeedback("f", "us", "f5", stroke("5", "Digit5")).missed).toBe("5");
    expect(missFeedback("f", "us", "f5", stroke("1", "Numpad1")).outside).toBe("1");
  });

  it("押した位置が合っていれば Shift・Caps Lock・配列の案内を優先する", () => {
    for (const [target, event, hint] of [
      ["+", stroke(";", "Semicolon"), "Shift を押し"],
      ["f", stroke("F", "KeyF", true), "Shift を離して"],
      ["f", stroke("F", "KeyF", false, true), "Caps Lock"],
      ["+", stroke(":", "Semicolon", true), "配列"],
    ] as const) {
      const feedback = missFeedback(target, "jis", "f+1", event);
      expect(feedback.missed).toBeUndefined();
      expect(feedback.message).toContain(hint);
    }
  });

  it("ガイドなしでは誤打したキーを表示しない", () => {
    expect(missFeedback("f", "jis", null, stroke("d", "KeyD"))).toEqual({ message: "同じ文字をもう一度。" });
  });
});
