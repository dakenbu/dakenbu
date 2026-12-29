// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import type { ExchangeRecord } from "../../shared/exchange";
import { exchangeRules } from "../../shared/exchange-rules";
import type { RelayScoreboard } from "../../shared/relay";
import type { TotalPlayer } from "../../shared/tournament";
import { Results } from "../tournament/Results";
import { RelayBoard } from "./RelayBoard";
import { ScoreBands } from "./TeamLabel";
import { ScoreBars } from "./ScoreBars";
import { liveLimitAt, liveScoreTicks, scoreLimit, scoreTicks } from "./score-scale";

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(blue: number, white: number, props: Omit<ComponentProps<typeof ScoreBands>, "values"> = {}) {
  act(() => root.render(createElement(ScoreBands, { values: { blue, white }, ...props })));
}
const rows = () => [...host.querySelectorAll(".exchange-score > [data-exchange-team]")];
const labels = () => rows().map(row => row.textContent);
const gap = () => host.querySelector(".score-difference");
function checkScale(limit: number, ...scores: number[]) {
  const axis = host.querySelector<HTMLElement>(".score-ticks")!;
  expect(Number(axis.dataset.limit)).toBeCloseTo(limit);
  expect(axis.getAttribute("aria-hidden")).toBe("true");
  const fills = host.querySelectorAll<HTMLElement>('.score-track[aria-hidden=true] .score-fill');
  expect(fills).toHaveLength(scores.length);
  // The CSSOM serializes percentages to six significant digits.
  fills.forEach((fill, i) => {
    const width = parseFloat(fill.style.width);
    const arrow = fill.querySelector(".score-continuation path");
    if (scores[i] > limit) {
      expect(width).toBe(100);
      expect(arrow?.getAttribute("d")).toBe("M2 8H14M8 2L14 8 8 14");
    } else {
      expect(width).toBeCloseTo(100 * scores[i] / limit, 4);
      expect(arrow).toBeNull();
    }
    expect(width).toBeLessThanOrEqual(100);
  });
  const marks = axis.querySelectorAll<HTMLElement>("[data-mark]");
  expect(marks[0].dataset.mark).toBe("0");
  expect(marks.length).toBeGreaterThan(1);
  for (const mark of marks) {
    const n = Number(mark.dataset.mark!.replaceAll(",", ""));
    expect(Number.isInteger(n) && n >= 0 && n <= limit).toBe(true);
    expect(parseFloat(mark.style.left)).toBeCloseTo(100 * n / limit, 4);
  }
}

it("keeps both valid zeroes and the official draw distinct from missing totals", () => {
  show(0, 0, { outcome: "draw" });
  expect(labels()).toEqual(["青0点", "白0点"]);
  expect(gap()?.textContent).toBe("同点");
  expect(host.querySelector("svg, [data-winner=true]")).toBeNull();
  checkScale(1.1, 0, 0);
  show(0, 0, { outcome: "white", noRecord: ["blue"] });
  expect(labels()).toEqual(["青記録なし", "白0点"]);
  expect(rows()[0].querySelector("strong, .score-fill")).toBeNull();
  expect(rows()[1].querySelector('.exchange-score-name .lucide-trophy[aria-hidden="true"]')).not.toBeNull();
  expect(gap()).toBeNull();
  show(0, 0, { outcome: "void", noRecord: ["blue", "white"] });
  expect(labels()).toEqual(["青記録なし", "白記録なし"]);
  expect(host.querySelector("strong, svg, .score-track, .score-ticks, .score-difference, [data-winner=true]")).toBeNull();
});

it("uses wins throughout, retaining a win count alongside the absence of records", () => {
  show(1, 0, { wins: true, outcome: "blue" });
  checkScale(1.1, 1, 0);
  expect(labels()).toEqual(["青1勝", "白0勝"]);
  expect(gap()?.textContent).toBe("1勝差");
  show(1, 0, { wins: true, outcome: "blue", noRecord: ["white"] });
  expect(labels()).toEqual(["青1勝", "白0勝記録なし"]);
  expect(gap()).toBeNull();
  show(0, 0, { wins: true, outcome: "draw" });
  expect(labels()).toEqual(["青0勝", "白0勝"]);
  expect(gap()?.querySelector('[aria-label="勝ち数は同じ"]')).not.toBeNull();
  expect(host.textContent).not.toContain("点");
  show(0, 0, { wins: true, outcome: "void", noRecord: ["blue", "white"] });
  expect(labels()).toEqual(["青0勝記録なし", "白0勝記録なし"]);
  expect(host.querySelector("svg, .score-difference, .score-track, .score-ticks")).toBeNull();
});

function tournamentWins(white: ExchangeRecord) {
  const players: TotalPlayer[] = [
    { number: 1, name: "青甲", team: "blue", status: "accepted", score: 10 },
    { number: 2, name: "青乙", team: "blue", status: "accepted", score: 10 },
    { number: 3, name: "白甲", team: "white", ...white },
    { number: 4, name: "白乙", team: "white", ...white },
  ];
  const lineup = players.map(({ name, team }) => ({ memberId: name, name, team }));
  const { outcome, values, pairs } = exchangeRules.score(
    { mode: "wins", teamSize: 2, signupMinutes: 5 }, lineup,
    new Map(players.map(p => [p.name, p])), exchangeRules.draw(lineup, [0, 1]));
  assert(outcome === "blue");
  expect(values).toEqual({ blue: 2, white: 0 });
  expect(pairs?.map(pair => pair.outcome)).toEqual(["blue", "blue"]);
  return { outcome, values, pairs, players };
}

function showResult(result: ComponentProps<typeof Results>["result"], individualsOnly = false) {
  act(() => root.render(createElement(Results, { result, individualsOnly, self: 1 })));
}

const recordsNote = "この欄では記録の有無を表示していません。";

function checkRestrictedWins() {
  expect(host.textContent).toContain("1対1の勝ち数");
  expect(host.querySelector(".score-track, .score-fill, .score-ticks, [data-mark]")).toBeNull();
  expect(gap()).toBeNull();
  expect(host.querySelector('[aria-label*="勝差"], [aria-label="勝ち数は同じ"]')).toBeNull();
  expect(host.textContent).not.toMatch(/個人番付|記録なし|未提出|点|勝差|勝ち数は同じ/);
  expect(host.querySelector(".exchange-score")?.nextElementSibling?.textContent).toBe(recordsNote);
}

it("distinguishes a team without records from accepted zeroes in identical 2–0 tournament wins", () => {
  showResult(tournamentWins({ status: "missing" }));
  expect(labels()).toEqual(["青2勝", "白0勝記録なし"]);
  expect(gap()).toBeNull();
  expect(host.textContent).not.toContain(recordsNote);
  checkScale(2.2, 2, 0);
  showResult(tournamentWins({ status: "accepted", score: 0 }));
  expect(labels()).toEqual(["青2勝", "白0勝"]);
  expect(gap()?.textContent).toBe("2勝差");
  expect(host.textContent).not.toContain(recordsNote);
  checkScale(2.2, 2, 0);
});

it.each([
  { status: "missing" }, { status: "accepted", score: 0 },
] as const)("keeps the director's 2–0 verdicts without inferring records for $status players", white => {
  const full = tournamentWins(white);
  const { outcome, values, pairs } = full;
  showResult({ outcome, values, pairs });
  expect(labels()).toEqual(["青2勝", "白0勝"]);
  expect(host.querySelector(".exchange-verdict")?.textContent).toBe("青の勝ち");
  expect(host.querySelectorAll('.exchange-matchups [aria-label="青の勝ち"]')).toHaveLength(2);
  expect(Array.from(host.querySelectorAll(".exchange-matchups tbody tr"), row => row.textContent))
    .toEqual(pairs?.map(pair => pair.blue + "勝ち" + pair.white));
  checkRestrictedWins();
  showResult({ outcome, values, pairs }, true);
  expect(host.textContent).toBe("");
  showResult(full, true);
  expect(host.querySelector(".exchange-score, .exchange-verdict, .exchange-matchups")).toBeNull();
  expect(host.textContent).not.toContain("1対1の勝ち数");
  expect(host.textContent).not.toContain(recordsNote);
  expect(host.querySelectorAll("ol li")).toHaveLength(4);
  expect(host.textContent).toContain("青甲（自分）");
});

it("hides comparisons for restricted 0–0 and 0–2 wins but keeps the 1–1 scale", () => {
  const first = { blue: "青甲", white: "白甲" }, second = { blue: "青乙", white: "白乙" };
  showResult({ outcome: "draw", values: { blue: 0, white: 0 },
    pairs: [{ ...first, outcome: "draw" }, { ...second, outcome: "void" }] });
  expect(labels()).toEqual(["青0勝", "白0勝"]);
  expect(host.querySelector(".exchange-verdict")?.textContent).toBe("引き分け");
  expect(Array.from(host.querySelectorAll(".exchange-matchups tbody tr"), row => row.textContent))
    .toEqual(["青甲引き分け白甲", "青乙不成立白乙"]);
  checkRestrictedWins();

  showResult({ outcome: "white", values: { blue: 0, white: 2 },
    pairs: [{ ...first, outcome: "white" }, { ...second, outcome: "white" }] });
  expect(labels()).toEqual(["青0勝", "白2勝"]);
  expect(host.querySelector(".exchange-verdict")?.textContent).toBe("白の勝ち");
  checkRestrictedWins();

  showResult({ outcome: "draw", values: { blue: 1, white: 1 },
    pairs: [{ ...first, outcome: "blue" }, { ...second, outcome: "white" }] });
  expect(host.textContent).toContain("1対1の勝ち数引き分け青1勝白1勝対戦表");
  expect(host.textContent).not.toContain(recordsNote);
  expect(gap()).toBeNull();
  checkScale(1.1, 1, 1);
});

it("keeps the scale when players or noRecord are explicitly provided, including empty arrays", () => {
  const { outcome, values, pairs } = tournamentWins({ status: "missing" });
  showResult({ outcome, values, pairs, noRecord: ["white"] });
  expect(labels()).toEqual(["青2勝", "白0勝記録なし"]);
  expect(gap()).toBeNull();
  expect(host.textContent).not.toContain("個人番付");
  expect(host.textContent).not.toContain(recordsNote);
  checkScale(2.2, 2, 0);
  showResult({ outcome, values, pairs, noRecord: [] });
  expect(labels()).toEqual(["青2勝", "白0勝"]);
  expect(gap()?.textContent).toBe("2勝差");
  expect(host.textContent).not.toContain(recordsNote);
  checkScale(2.2, 2, 0);
  showResult({ outcome, values, pairs, players: [] });
  expect(host.textContent).not.toContain(recordsNote);
  checkScale(2.2, 2, 0);
});

it("preserves tournament totals, the official winner at zero points and void results", () => {
  showResult({ outcome: "blue", values: { blue: 20, white: 0 } });
  expect(labels()).toEqual(["青20点", "白0点"]);
  expect(gap()?.textContent).toBe("20点差");
  expect(host.textContent).not.toContain(recordsNote);
  checkScale(22, 20, 0);
  showResult({ outcome: "white", values: { blue: 0, white: 0 }, noRecord: ["blue"] });
  expect(labels()).toEqual(["青記録なし", "白0点"]);
  expect(gap()).toBeNull();
  expect(host.querySelector(".exchange-verdict")?.textContent).toBe("白の勝ち");
  expect(rows().map(row => row.getAttribute("data-winner"))).toEqual(["false", "true"]);
  showResult({ outcome: "void" });
  expect(host.textContent).toContain("不成立（競技終了）");
  expect(host.querySelector(".exchange-score, .exchange-verdict")).toBeNull();
});

it("takes the trophy only from the outcome, even one point apart at six digits", () => {
  show(999999, 999998);
  expect(host.querySelector(".score-difference, svg, [data-winner=true]")).toBeNull();
  show(999999, 999998, { outcome: "white" });
  expect(labels()).toEqual(["青999,999点", "白999,998点"]);
  expect(rows().map(row => row.getAttribute("data-winner"))).toEqual(["false", "true"]);
  expect(rows().map(row => row.querySelectorAll("svg").length)).toEqual([0, 1]);
  expect(gap()?.textContent).toBe("1点差");
  checkScale(999999 * 1.1, 999999, 999998);
  const widths = rows().map(row => parseFloat(row.querySelector<HTMLElement>(".score-fill")!.style.width));
  expect(widths[0]).toBeGreaterThan(widths[1]);
  show(1, 100001, { outcome: "white" });
  expect(gap()?.textContent).toBe("100,000点差");
  checkScale(100001 * 1.1, 1, 100001);
});

it("renders the same two tracks without team or outcome metadata", () => {
  act(() => root.render(createElement(ScoreBars, { rows: [{ value: 20 }, { value: 40 }] })));
  checkScale(44, 20, 40);
  expect(host.querySelector("[data-exchange-team], [data-winner], .score-difference")).toBeNull();
  const label = "あ".repeat(60);
  act(() => root.render(createElement(ScoreBars, { rows: [{ value: 20, label }, { value: 40, label: "い" }] })));
  expect(host.querySelector(".score-label")?.textContent).toBe(label);
  checkScale(44, 20, 40);
});

it("leaves the relay comparison to the room and its existing difference line", () => {
  function relay(props: Partial<RelayScoreboard>) {
    const board: RelayScoreboard = { phase: "final", leg: 2, second: 0, values: { blue: 12, white: 10 }, ...props };
    act(() => root.render(createElement(RelayBoard, {
      board, session: { now: () => 67_000, focusRelay: vi.fn(), snapshot: () => ({}) },
      relay: { id: "relay", leg: 2, firstStartsAt: 0, teamSize: 2, lineup: { blue: [], white: [] }, watch: { board, results: [] } },
    })));
    expect(labels()).toEqual(["青12点", "白" + board.values.white + "点"]);
    expect(gap()).toBeNull();
  }
  relay({ outcome: "blue", gap: 2, leader: "blue" });
  expect(host.textContent?.match(/2点差/g)).toHaveLength(1);
  expect(host.querySelectorAll(".score-track")).toHaveLength(2);
  relay({ outcome: "draw", gap: 0, leader: "draw", values: { blue: 12, white: 12 } });
  expect(host.textContent?.match(/同点/g)).toHaveLength(1);
  expect(host.querySelectorAll(".score-track")).toHaveLength(2);
  for (const data of [{ gap: 2 }, { leader: "blue" as const }, {}]) {
    relay({ outcome: "blue", ...data });
    expect(host.textContent).not.toContain("点差");
    expect(host.querySelector(".score-track")).toBeNull();
  }
  relay({ phase: "stale", gap: 2, leader: "blue" });
  expect(host.querySelector(".score-track, [data-winner=true]")).toBeNull();
  expect(host.textContent).not.toContain("リード");
});

it("keeps whole ticks and a bounded scale at both ends of a change", () => {
  for (const peak of [0, 1, 2, 3, 9, 10, 24, 100, 999, 10000, 108000, 999999]) {
    for (const live of [false, true]) {
      const limit = scoreLimit(peak, live);
      const ticks = scoreTicks(limit);
      expect(limit).toBeGreaterThan(peak);
      expect(ticks[0]).toBe(0);
      expect(ticks.length).toBeGreaterThan(1);
      expect(ticks.length).toBeLessThanOrEqual(4);
      expect(ticks.every(n => Number.isInteger(n) && n < limit)).toBe(true);
    }
  }
  expect(liveLimitAt(500, 10, -1)).toBe(500);
  expect(liveLimitAt(500, 100, 999)).toBe(599.9);
  expect(liveLimitAt(500, 10000, -1)).toBe(500);
  expect(liveLimitAt(500, 10000, 0)).toBe(500);
  expect(liveLimitAt(500, 10000, 120)).toBeCloseTo(Math.sqrt(500 * 10500));
  expect(liveLimitAt(500, 10000, 239)).toBeLessThan(10500);
  expect(liveLimitAt(500, 10000, 240)).toBe(10500);
  expect(liveLimitAt(500, 10000, 999)).toBe(10500);
  expect(liveLimitAt(500, 10000, 1000)).toBe(10500);
  expect(liveLimitAt(500, 10000, 2000)).toBe(10500);
});

function frames() {
  const motion = Object.assign(new EventTarget(), { matches: false });
  const pending = new Map<number, FrameRequestCallback>();
  let now = 0, id = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("matchMedia", () => motion);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    pending.set(++id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (key: number) => pending.delete(key));
  function advance(ms: number) {
    now += ms;
    const callbacks = [...pending.values()];
    pending.clear();
    act(() => callbacks.forEach(callback => callback(now)));
  }
  return { motion, pending, advance };
}

it("keeps the quiet rail and existing marks still at receipt, then catches up from 800 to 1,400", () => {
  const { pending, advance } = frames();
  const marks = () => host.querySelector(".score-ticks")!.outerHTML;
  const limit = () => Number(host.querySelector<HTMLElement>(".score-ticks")!.dataset.limit);
  show(300, 200, { live: true });
  const before = marks();
  const white = rows()[1].querySelector<HTMLElement>(".score-fill")!;
  expect(white.style.width).toBe("25%");
  show(900, 200, { live: true });
  expect(labels()).toEqual(["青900点", "白200点"]);
  expect(marks()).toBe(before);
  expect(white.style.width).toBe("25%");
  checkScale(800, 900, 200);
  for (let frame = 1; frame <= 15; frame++) {
    const prior = limit();
    advance(16);
    expect(limit()).toBeGreaterThan(prior);
    expect(limit() - prior).toBeLessThan(80);
    checkScale(limit(), 900, 200);
    expect(labels()).toEqual(["青900点", "白200点"]);
  }
  checkScale(1400, 900, 200);
  expect(pending.size).toBe(0);
});

it.each(["blue", "white"] as const)("reserves six digits and a comma before %s crosses 100,000 on the live scale", team => {
  const { advance } = frames();
  const scores = (peak: number): [number, number] => team === "blue" ? [peak, 95_000] : [95_000, peak];
  const numbers = () => rows().map(row => row.querySelector<HTMLElement>(".score-amount strong")!);
  function receive(peak: number) {
    const values = scores(peak);
    show(...values, { live: true });
    checkScale(100_490, ...values);
    expect(numbers()).toHaveLength(2);
    numbers().forEach((number, i) => {
      expect(number.parentElement?.textContent).toBe(values[i].toLocaleString("ja-JP") + "点");
      expect(number.classList.contains("font-mono")).toBe(true);
      expect(number.style.display).toBe("inline-block");
      expect(number.style.width).toBe("7ch");
    });
    return host.querySelector(".score-ticks")!.outerHTML;
  }
  const marks = receive(99_990);
  expect(receive(100_000)).toBe(marks);
  advance(1000);
  checkScale(100_500, ...scores(100_000));
  show(...scores(100_000), { outcome: team });
  for (const number of numbers()) expect(number.style.width).toBe("");
});

it("shares one moving denominator through interrupted changes, reversals, jumps and drops", () => {
  const { pending, advance } = frames();
  const live = { live: true };
  show(0, 0, live);
  checkScale(500, 0, 0);
  expect(pending.size).toBe(0);
  show(200, 100, live);
  advance(500);
  checkScale(600, 200, 100);
  show(90, 300, live);
  checkScale(600, 90, 300);
  advance(500);
  checkScale(700, 90, 300);
  show(120000, 10000, live);
  checkScale(700, 120000, 10000);
  show(10000, 100, live);
  checkScale(700, 10000, 100);
  show(120000, 10000, live);
  checkScale(700, 120000, 10000);
  advance(120);
  checkScale(Math.sqrt(700 * 120500), 120000, 10000);
  advance(120);
  checkScale(120500, 120000, 10000);
  show(10, 20, live);
  advance(500);
  checkScale(60510, 10, 20);
  advance(500);
  checkScale(520, 10, 20);
  expect(pending.size).toBe(0);
});

it("fades the same 1,000 and 3,000 marks through 3,990 ↔ 4,010 while tracking the shared scale", () => {
  const { advance, pending } = frames();
  const marks = () => [...host.querySelectorAll<HTMLElement>(".score-live-mark")];
  const mark = (label: string) => marks().find(n => n.dataset.mark === label);
  const alpha = (label: string) => Number(mark(label)?.style.getPropertyValue("--mark") ?? 0);
  show(3490, 3470, { live: true });
  const common = mark("2,000");
  expect(alpha("1,000")).toBeGreaterThan(0);
  for (const forward of [true, false]) {
    const blue = forward ? 3500 : 3490;
    const white = forward ? 3510 : 3470;
    show(blue, white, { live: true });
    const values = new Set<number>();
    for (let i = 0; i <= 50; ++i) {
      if (i) advance(20);
      checkScale(forward ? 3990 + .4 * i : 4010 - .4 * i, blue, white);
      expect(mark("2,000")).toBe(common);
      expect(alpha("2,000")).toBe(1);
      expect(alpha("1,000")).toBe(alpha("3,000"));
      values.add(alpha("1,000"));
    }
    expect(values.size).toBeGreaterThan(20);
    expect(!!mark("1,000")).toBe(!forward);
    expect(!!mark("3,000")).toBe(!forward);
    expect(pending.size).toBe(0);
  }
});

it("keeps unique round references through changes of density in both directions and on compact tracks", () => {
  for (const limit of [800, 2000, 4000, 8000, 20_000, 40_000, 80_000, 200_000, 400_000, 800_000]) {
    const before = liveScoreTicks(limit - .01);
    const after = liveScoreTicks(limit + .01);
    for (const value of new Set([...before, ...after].map(m => m.value))) {
      for (const key of ["alpha", "narrow"] as const) {
        const a = before.find(m => m.value === value)?.[key] ?? 0;
        const b = after.find(m => m.value === value)?.[key] ?? 0;
        expect(Math.abs(a - b)).toBeLessThan(.001);
      }
    }
  }
  for (let i = 0; i <= 1000; ++i) {
    const limit = liveLimitAt(1_000_499, 0, i);
    const ticks = liveScoreTicks(limit);
    expect(ticks[0]).toEqual({ value: 0, alpha: 1, narrow: 1 });
    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks.length).toBeLessThanOrEqual(4);
    expect(ticks.every(t => Number.isInteger(t.value) && t.value < limit &&
      t.alpha > 0 && t.alpha <= 1 && t.narrow >= 0 && t.narrow <= t.alpha)).toBe(true);
    expect(ticks.every((t, index) => !index || (t.value - ticks[index - 1].value) / limit >= .2)).toBe(true);
    expect(ticks.filter(t => t.narrow > 0).length).toBeGreaterThan(1);
  }
});

it("turns around during a density change, drops to zero and clears obsolete references on reduced motion", () => {
  const { advance, motion, pending } = frames();
  const marks = () => [...host.querySelectorAll<HTMLElement>(".score-live-mark")]
    .map(n => [n.dataset.mark, n.style.getPropertyValue("--mark"), n.style.left]);
  show(3400, 3390, { live: true });
  show(3550, 3590, { live: true });
  advance(350);
  const partial = marks();
  expect(Number(partial[1][1])).toBeGreaterThan(0);
  expect(Number(partial[1][1])).toBeLessThan(1);
  show(3100, 3200, { live: true });
  expect(marks()).toEqual(partial);
  advance(100);
  expect(Number(marks()[1][1])).toBeGreaterThan(Number(partial[1][1]));
  const before = marks();
  const from = Number(host.querySelector<HTMLElement>(".score-ticks")!.dataset.limit);
  show(999_999, 999_998, { live: true });
  expect(marks()).toEqual(before);
  checkScale(from, 999_999, 999_998);
  expect(labels()).toEqual(["青999,999点", "白999,998点"]);
  advance(120);
  const interrupted = Math.sqrt(from * 1_000_499);
  checkScale(interrupted, 999_999, 999_998);
  show(0, 0, { live: true });
  checkScale(interrupted, 0, 0);
  advance(500);
  checkScale((interrupted + 500) / 2, 0, 0);
  motion.matches = true;
  act(() => { motion.dispatchEvent(new Event("change")); });
  checkScale(500, 0, 0);
  expect(marks().map(m => m[0])).toEqual(["0", "200", "400"]);
  expect(pending.size).toBe(0);
  show(10, 0, { outcome: "blue" });
  expect(marks()).toEqual([]);
  checkScale(11, 10, 0);
});

it("clears the overflow marks on a change of leader, reduced motion, missing data or a static result", () => {
  const { advance, motion, pending } = frames();
  show(100, 50, { live: true });
  show(5000, 80, { live: true });
  advance(120);
  const bound = Math.sqrt(600 * 5500);
  checkScale(bound, 5000, 80);
  show(0, 9000, { live: true });
  checkScale(bound, 0, 9000);
  motion.matches = true;
  act(() => motion.dispatchEvent(new Event("change")));
  expect(pending.size).toBe(0);
  checkScale(9500, 0, 9000);
  motion.matches = false;
  show(20_000, 21_000, { live: true });
  checkScale(9500, 20_000, 21_000);
  show(0, 0, { live: true, noRecord: ["blue", "white"] });
  expect(host.querySelector(".score-ticks, .score-track, .score-continuation")).toBeNull();
  expect(labels()).toEqual(["青記録なし", "白記録なし"]);
  expect(pending.size).toBe(0);
  show(0, 0, { live: true });
  checkScale(500, 0, 0);
  show(30, 6000, { live: true });
  checkScale(500, 30, 6000);
  show(30, 6000, { outcome: "white" });
  checkScale(6600, 30, 6000);
  expect(pending.size).toBe(0);
});

it("snaps on reduced motion and never replays a result, a win count or a new view", () => {
  const { motion, pending } = frames();
  show(50, 10, { live: true });
  show(100, 90, { live: true });
  expect(pending.size).toBe(1);
  motion.matches = true;
  act(() => { motion.dispatchEvent(new Event("change")); });
  checkScale(600, 100, 90);
  show(6000, 9000, { live: true });
  checkScale(9500, 6000, 9000);
  expect(pending.size).toBe(0);
  motion.matches = false;
  show(1, 2, { live: true });
  show(10, 2, { live: true, outcome: "blue" });
  checkScale(11, 10, 2);
  show(3, 2, { live: true, wins: true });
  checkScale(3.3, 3, 2);
  show(120, 30, { live: true });
  checkScale(620, 120, 30);
  show(150, 70, { live: true });
  show(150, 70, { live: true, showBars: false });
  expect(host.querySelector(".score-track, .score-ticks")).toBeNull();
  expect(labels()).toEqual(["青150点", "白70点"]);
  show(160, 90, { live: true });
  checkScale(660, 160, 90);
  expect(pending.size).toBe(0);
});
