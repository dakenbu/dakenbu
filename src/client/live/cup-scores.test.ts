// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CupRound } from "../../shared/cup";
import type { LiveResult } from "../../shared/room-live";
import { Results } from "./RoundView";

const long = "長い名前の選手".repeat(4);
const draw: CupRound = {
  number: 1, slots: ["甲", long, "甲（2）", "乙"], outcomes: ["right", "draw-left"],
};

function sheet(): LiveResult {
  return { id: "first", number: 1, title: "日常", packId: "daily", count: 4, total: 400,
    participant: true, revealedAt: 100, receipt: "accepted",
    rows: [long, "甲", "乙", "甲（2）"].map((name, i) => ({
      name, me: name === "甲", rank: Math.min(i + 1, 3), score: [123457, 123456, 0, 0][i], correctKeys: 1, accuracy: 1,
    })) };
}

let host: HTMLDivElement, root: Root;
const show = (result: LiveResult, cup = draw) => act(() => root.render(createElement(Results, { result, cup })));
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("uses announced slots, not ranking order, and keeps zero, the unit and one common scale per pair", () => {
  show(sheet());
  expect(host.querySelector(".live-ranking tbody")?.textContent).toContain("甲自分");
  const pairs = host.querySelectorAll('[data-cup-score="1"] .cup-scores li');
  expect(pairs).toHaveLength(2);
  expect(pairs[0].textContent).toBe("第1組1点差甲123,456点" + long + "123,457点");
  expect(pairs[1].textContent).toBe("第2組同点甲（2）0点乙0点");
  expect(host.querySelector("[data-exchange-team], [data-winner], .exchange-verdict")).toBeNull();
  expect(host.textContent).not.toMatch(/抽選|勝ち|優勝|速報/);
  for (const [i, pair] of pairs.entries()) {
    const limit = Number(pair.querySelector<HTMLElement>(".score-ticks")?.dataset.limit);
    expect(pair.querySelector("[data-mark]")?.getAttribute("data-mark")).toBe("0");
    const bars = pair.querySelectorAll<HTMLElement>('.score-track[aria-hidden=true] .score-fill');
    expect(bars).toHaveLength(2);
    bars.forEach((bar, j) => expect(parseFloat(bar.style.width)).toBeCloseTo(i ? 0 : (123456 + j) / limit * 100, 4));
  }
});

it.each(["left-only", "right-only", "empty", "bye", "void"] as const)(
  "omits a %s pair even if two numbers are present and never closes a gap in the draw", outcome => {
    show(sheet(), { ...draw, outcomes: [outcome, "draw-right"] });
    const scores = host.querySelector(".cup-scores")!;
    expect(scores.querySelectorAll("li")).toHaveLength(1);
    expect(scores.textContent).toBe("第2組同点甲（2）0点乙0点");
  });

it("cannot borrow an absent score, count a non-number or match ambiguous names", () => {
  const result = sheet();
  result.rows = result.rows.slice(0, 2);
  for (const score of [-1, Infinity, NaN, .5]) {
    result.rows[0].score = score;
    show(result);
    expect(host.querySelector(".cup-scores")).toBeNull();
  }
  result.rows[0].score = 0;
  show(result, { ...draw, slots: [null, long, "甲", null] });
  expect(host.querySelector(".cup-scores")).toBeNull();
  show(result, { ...draw, slots: ["甲", long, "甲", "乙"] });
  expect(host.querySelector(".cup-scores")).toBeNull();
  result.rows.push({ ...result.rows[1] });
  show(result);
  expect(host.querySelector(".cup-scores")).toBeNull();
  result.rows = result.rows.slice(0, 1);
  show(result);
  expect(host.querySelector(".cup-scores")).toBeNull();
  result.rows = [];
  show(result);
  expect(host.textContent).toContain("有効な記録はありません");
  expect(host.querySelector(".score-bars, .live-ranking")).toBeNull();
});

it("clears the whole sheet if its draw belongs to a different round", () => {
  show(sheet());
  expect(host.querySelector(".cup-scores")).not.toBeNull();
  show(sheet(), { ...draw, number: 2 });
  expect(host.textContent).toBe("");
});

it("keeps the original scrollable ranking and its expansion control with a long sheet", () => {
  const result = sheet();
  result.rows.push(...result.rows.map(row => ({ ...row, name: row.name + "別", me: false })));
  const slots = [...draw.slots, ...draw.slots.map(name => name + "別")];
  show(result, { ...draw, slots, outcomes: [...draw.outcomes, ...draw.outcomes] });
  const toggle = host.querySelector("button")!;
  const viewport = host.querySelector(".live-ranking")!.parentElement!;
  expect(toggle.getAttribute("aria-controls")).toBe(viewport.id);
  expect(viewport.querySelectorAll(".cup-scores li")).toHaveLength(4);
  expect(viewport.classList.contains("overflow-y-auto")).toBe(true);
  act(() => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(viewport.classList.contains("overflow-y-auto")).toBe(false);
  expect(host.querySelector(".live-ranking")?.parentElement).toBe(viewport);
});
