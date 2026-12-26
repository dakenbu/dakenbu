import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { diagramKeys, keyLegend, physicalKey, pressedKey, shiftLegend } from "../../shared/training-keyboard";
import { KeyboardDiagram, keyHint, missFeedback } from "./KeyboardDiagram";

const stroke = (key: string, code: string, shiftKey = false, caps = false) => ({
  key, code, shiftKey, getModifierState: (name: string) => caps && name === "CapsLock",
});

describe("基礎練習の誤打ガイド", () => {
  it.each([
    ["(", "Digit8", true, "Digit9", true],
    [")", "Digit9", true, "Digit0", true],
    ['"', "Digit2", true, "Quote", true],
    ["'", "Digit7", true, "Quote", false],
    ["_", "IntlRo", true, "Minus", true],
    ["*", "Quote", true, "Digit8", true],
    [":", "Quote", false, "Semicolon", true],
    ["<", "Comma", true, "Comma", true],
    [">", "Period", true, "Period", true],
    ["[", "BracketRight", false, "BracketLeft", false],
    ["]", "Backslash", false, "BracketRight", false],
    ["{", "BracketRight", true, "BracketLeft", true],
    ["}", "Backslash", true, "BracketRight", true],
    ["+", "Semicolon", true, "Equal", true],
    ["=", "Minus", true, "Equal", false],
  ] as const)("%s の物理キー、刻印、Shift と誤打の位置が JIS・US それぞれで一致する", (value, jis, jisShift, us, usShift) => {
    for (const [layout, code, shift] of [["jis", jis, jisShift], ["us", us, usShift]] as const) {
      const cap = physicalKey(value, layout);
      expect(cap).toMatchObject({ code, shift });
      expect(pressedKey(code, "", layout)).toBe(cap.key);
      expect(pressedKey("", value, layout)).toBe(cap.key);
      expect((shift ? shiftLegend : keyLegend)(cap.key, layout)).toBe(value);
      const diagram = diagramKeys(value, layout);
      expect(diagram.rows.flat()).toContain(cap.key);
      expect(diagram.shift).toBe(shift);
    }
  });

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
    expect(missFeedback("a", "jis", null, stroke("A", "KeyA", true))).toEqual({
      message: "Shift を離して、小文字で打ちましょう。",
    });
    expect(missFeedback("a", "us", null, stroke("A", "KeyA", false, true)).message).toContain("Caps Lock");
    expect(missFeedback("S", "us", null, stroke("s", "KeyS"))).toEqual({
      message: "Shift を押しながら、大文字で打ちましょう。",
    });
  });

  it("続けて同じ指を使うときはホームキーを経由させない", () => {
    expect(keyHint("m", "jis", "u")).not.toContain("戻す");
    expect(keyHint("m", "jis", "a")).toContain("J に戻す");
  });

  it("JIS の「ろ」のキーはヒント、誤打の説明、図の外の表示でも識別できる", () => {
    const event = stroke("_", "IntlRo", true);
    expect(keyHint("_", "jis")).toContain("「ろ」のキー");
    expect(missFeedback("r", "jis", "run_id", event)).toEqual({
      message: "「ろ」のキーを押しました。もう一度。", missed: "IntlRo",
    });
    expect(missFeedback("r", "jis", "run", event).outside).toBe("ろ");
    expect(missFeedback("r", "us", "run_id", stroke("_", "Minus", true)).message).toContain("-");
  });

  it.each(["jis", "us"] as const)("一覧の %s 角括弧は数字段も Shift もないときも記号列を確保する", layout => {
    const render = (active: string) => renderToStaticMarkup(createElement(KeyboardDiagram, { active, layout }));
    const brackets = render("[]");
    expect(brackets).toContain('data-extended="true"');
    expect(brackets).not.toMatch(/class="(?:row-0|shift)/);
    expect(render("fj")).not.toContain("data-extended");
    expect(render("_*").includes('data-wide="true"')).toBe(layout === "jis");
    expect(render("_*").includes('data-extended="true"')).toBe(layout === "jis");
  });

  it.each(["jis", "us"] as const)("%s で一覧は使う両方の Shift、打鍵中は今の文字に必要な側だけを示す", layout => {
    const render = (active: string) => renderToStaticMarkup(createElement(KeyboardDiagram, { active, layout, keys: "PCPCP" }));
    expect(render("PCPCP")).toContain("shift left held");
    expect(render("PCPCP")).toContain("shift right held");
    expect(render("P")).toContain("shift left held");
    expect(render("P")).not.toContain("shift right held");
    expect(render("C")).toContain("shift right held");
    expect(render("C")).not.toContain("shift left held");
  });
});
