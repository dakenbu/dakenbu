import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { begin, strike } from "./lessons";
import { Practice } from "./Practice";

function practice(id: string, guide: boolean, typed = "") {
  const initial = [...typed].reduce((run, key, i) => strike(run, key, i), begin(id, guide));
  return renderToStaticMarkup(createElement(Practice, {
    id, initial, guide, layout: "jis",
    onLayout() {}, onGuide() {}, onDone() {}, onExit() {},
  }));
}

describe("基礎練習のお題と入力欄", () => {
  it.each([true, false])("ガイドの有無にかかわらず、お題の位置で入力できる（ガイド %s）", guide => {
    const html = practice("intro", guide, "f");
    const fields = html.match(/<input [^>]*type="text"[^>]*>/g) ?? [];
    expect(fields).toHaveLength(1);
    const [field = ""] = fields;
    expect(field).toContain('aria-label="練習用入力欄"');
    expect(field).toContain('aria-describedby="drill-target drill-hint"');
    expect(field).not.toContain("placeholder");
    expect(html.indexOf(field)).toBeGreaterThan(html.indexOf("drill-cursor"));
    expect(html.indexOf(field)).toBeLessThan(html.indexOf("次　"));
    expect(html).toContain("お題 fj の 2 文字目、j");
    expect(html).toContain("半角英数でお題を打ってください");
  });

  it("空白の表示と読み方、課題別の案内を残す", () => {
    const space = practice("capital", true, "AJA");
    expect(space).toMatch(/class="drill-cursor[^"]*">␣<\/span>/);
    expect(space).toContain("お題 A B の 2 文字目、空白");
    expect(practice("kana", true)).toContain("半角英数でローマ字を入力してください");
    expect(practice("sounds", true)).toContain("「し」は shi でも si でも打てます");
  });
});
