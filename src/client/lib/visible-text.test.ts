// @vitest-environment jsdom
import { expect, it } from "vitest";
import { visibleText } from "./visible-text.test-helper";

it.for([
  ["scale(0)", false],
  ["scaleX(-.0%)", false],
  ["scaleY(+0.00)", false],
  ["scaleX(0) scaleY(0)", false],
  ["scale(1, 0)", false],
  ["scale(0%, 1)", false],
  ["translate(0) scale(1) scaleY(0) rotate(1deg)", false],
  ["scale(0.1, -0.001)", true],
  ["scaleX(-1) scaleY(0.1%)", true],
  ["translate(0) rotate(0deg)", true],
] as const)("checks inline %s on the element and its ancestor", ([transform, visible]) => {
  const root = document.createElement("div");
  const parent = document.createElement("div");
  const child = document.createElement("span");
  child.textContent = "対象";
  parent.append(child);
  root.append(parent, "隣");

  for (const element of [child, parent]) {
    element.style.transform = transform;
    expect(element.style.transform).not.toBe("");
    expect(visibleText(root)).toBe(visible ? "対象隣" : "隣");
    element.style.transform = "";
    expect(visibleText(root)).toBe("対象隣");
  }
});
