// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { relayTiming, type RelayScoreboard, type RelayView } from "../../shared/relay";
import { newRelayProgress, relayBoard, relayLegResult, relayProgress } from "../../shared/relay-rules";
import { matchExample, scopeExample, tournamentExample } from "../../shared/tournament/examples";
import type { TournamentView } from "../../shared/tournament/live";
import { RunningRelay } from "../tournament/Relay";
import { RoomClock } from "./clock";
import { RelayBoard } from "./RelayBoard";

const first = 1_900_000_000_000;
const names = (side: string) => Array.from({ length: 10 }, (_, i) => side + (i + 1));
const race: RelayView = {
  id: "race", leg: 1, teamSize: 2, firstStartsAt: first,
  lineup: { blue: names("青"), white: names("白") },
};
const waiting: RelayScoreboard = { phase: "waiting", leg: 1, second: 0, values: { blue: 0, white: 0 } };
const confirmed: RelayScoreboard = {
  phase: "confirmed", leg: 1, second: 0, values: { blue: 109, white: 110 }, gap: 1, leader: "white",
};
const next: RelayScoreboard = { phase: "waiting", leg: 2, second: 0, values: confirmed.values };
function live(second: number, blue: number, white: number, leg = 1): RelayScoreboard {
  return { phase: "live", leg, second, values: { blue, white },
    leader: blue === white ? "draw" : blue > white ? "blue" : "white", gap: Math.abs(blue - white) };
}

let host: HTMLDivElement, root: Root, owner: boolean;
const session = { now: () => Date.now(), snapshot: () => ({ view: { owner } }), focusRelay: vi.fn() };
const find = (selector: string) => host.querySelector<HTMLElement>(selector);
const all = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)];
const text = (selector: string) => find(selector)?.textContent;
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const click = (selector: string) => act(() => find(selector)!.click());
function render(ms: number, board: RelayScoreboard, overrides: Partial<RelayView> = {}) {
  vi.setSystemTime(first + ms);
  const relay = { ...race, watch: { board, results: [] }, ...overrides };
  act(() => root.render(createElement(RelayBoard, { relay, board, session })));
}

beforeEach(() => {
  vi.useFakeTimers({ now: first });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  owner = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("opens with only the actual two runners and ten beats, then joins the observed zero to second one", () => {
  const name = "Abc123長い名前👩🏽‍💻".repeat(8);
  const lineup = { blue: [name, "青2"], white: ["白1", "白2"] };
  render(-10000, waiting, { lineup });
  for (const beat of [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]) {
    expect(text(".relay-countdown h2")).toBe("第1区 開始まで");
    expect(text("[role=timer]")).toBe(beat + "秒");
    expect(all(".relay-pass bdi").map(n => n.textContent)).toEqual([name, "白1"]);
    expect(find("svg, .relay-chart, .exchange-score, .relay-split, .relay-collect, button")).toBeNull();
    expect(host.textContent).not.toMatch(/点|集計|青2|白2/);
    tick(1000);
  }
  expect(text(".relay-lead")).toBe("スタート");
  expect(text(".relay-top")).toContain("残り60秒");
  expect(text(".exchange-score")).toBe("青0点白0点");
  expect(find(".score-ticks")?.dataset.limit).toBe("500");
  expect(find(".relay-current")?.dataset.second).toBe("0");
  expect(find("[role=timer] [aria-live], .relay-lead[aria-live], .exchange-score[aria-live]")).toBeNull();
  expect(all(".relay-order bdi").map(n => n.textContent)).toEqual([name, "白1", "青2", "白2"]);
  tick(1000);
  expect(text(".relay-lead")).toBe("スタート");
  expect(find(".score-ticks")?.dataset.limit).toBe("500");
  render(1020, live(1, 1, 0), { lineup });
  expect(text(".relay-lead")).toBe("青が1点リード");
  expect(text(".relay-score-head")).toContain("第1区・1秒時点");
  expect(find(".relay-current")?.dataset.second).toBe("1");
  expect(find(".relay-curve")?.getAttribute("d")).toMatch(/^M4 0H[0-9.]+V-1$/);
  expect(find(".score-ticks")?.dataset.limit).toBe("501");
  expect(text(".relay-phase")).toBe("速報");
  expect(session.focusRelay).not.toHaveBeenCalled();
});

it.each(["blue", "white"] as const)("announces the opening with %s withdrawn without plotting a tie", team => {
  const leg = relayTiming(first, 1);
  const progress = relayProgress(newRelayProgress(leg), leg.countdownAt, { team, status: "withdrawn" });
  const board = relayBoard([{ progress }, { progress: newRelayProgress(relayTiming(first, 2)) }], first).board;
  expect(board).toEqual({ ...waiting, noRecord: [team] });
  render(-1, board);
  expect(text("[role=timer]")).toBe("1秒");
  expect(find(".relay-lead, .exchange-score")).toBeNull();
  tick(1);
  expect(text(".relay-lead")).toBe("スタート");
  expect(text(".exchange-score")).toBe("青0点白0点");
  expect(text(".relay-missing")).toBe("第1区・" + (team === "blue" ? "青" : "白") + "は記録なし");
  expect(host.textContent).not.toMatch(/同点|リード/);
  expect(find(".relay-chart, .score-track, .score-ticks")).toBeNull();
  render(1000, { ...live(1, team === "blue" ? 0 : 10, team === "white" ? 0 : 10), noRecord: [team] });
  expect(find(".relay-current")?.dataset.second).toBe("1");
  expect(find("[data-kind=start]")).toBeNull();
  expect(find(".relay-curve")?.getAttribute("d")).not.toMatch(/[HV]/);
  render(1250, board, { id: "late" });
  expect(text(".relay-lead")).toBe("点差　—");
  expect(find(".relay-chart, .score-track")).toBeNull();
});

for (const [team, other] of [["blue", "white"], ["white", "blue"]] as const) {
  for (const status of ["withdrawn", "failed"] as const) {
    it.each([3000, 850, 99])(`starts without a comparison (${team} withdrawn, ${other} ${status} at −%i ms)`, ms => {
      const leg = relayTiming(first, 1);
      const one = relayProgress(newRelayProgress(leg), leg.countdownAt, { team, status: "withdrawn" });
      const progress = relayProgress(one, first - ms, { team: other, status });
      const board = relayBoard([{ progress }, { progress: newRelayProgress(relayTiming(first, 2)) }], first - ms).board;
      expect(board).toEqual({ ...waiting, phase: "no-record", noRecord: ["blue", "white"] });
      render(-ms, board);
      expect(text("[role=timer]")).toBe(Math.ceil(ms / 1000) + "秒");
      expect(find(".relay-lead, .exchange-score")).toBeNull();
      tick(ms);
      expect(text(".relay-lead")).toBe("スタート");
      expect(text(".relay-phase")).toBe("両者記録なし");
      expect(text(".exchange-score")).toBe("青0点白0点");
      expect(host.textContent).not.toMatch(/同点|リード|点差|逆転/);
      expect(find(".relay-chart, .score-track, .score-ticks, [data-winner=true]")).toBeNull();
      tick(1000);
      expect(text(".relay-lead")).toBe("点差　—");
      expect(find(".relay-chart, .score-track")).toBeNull();
    });
  }
}

it("uses the processed board, keeps a fresh gap after a turn and ends the comparison on a pause", () => {
  render(30_000, live(30, 1980, 1950));
  render(31_000, live(31, 1980, 1950));
  render(32_000, live(32, 2000, 2000));
  expect(text(".relay-lead")).toBe("同点");
  render(33_000, live(33, 2000, 2010));
  expect(text(".relay-hero")).toContain("残り27秒で白が逆転");
  expect(text(".relay-lead")).toBe("白が10点リード");
  render(34_000, live(34, 2001, 2030));
  expect(text(".relay-lead")).toBe("白が29点リード");
  expect(text(".relay-hero")).toContain("残り27秒で白が逆転");
  expect(all("[data-turn]").map(p => p.dataset.second)).toEqual(["33"]);
  expect(find(".relay-plot")?.getAttribute("aria-label")).toContain("第1区33秒に白が逆転");
  expect(find(".relay-plot")?.getAttribute("aria-label")).toContain("白が29点上");
  expect(text(".exchange-score")).toBe("青2,001点白2,030点");
  const stale = { ...live(34, 2001, 2030), phase: "stale" as const };
  render(37_000, stale, { watch: { board: live(37, 99_999, 0), results: [] } });
  expect(text(".relay-phase")).toBe("更新待ち");
  expect(text(".relay-score-head")).toContain("34秒時点の速報");
  expect(text(".relay-lead")).toBe("点差　—");
  expect(text(".exchange-score")).toBe("青2,001点白2,030点");
  expect(host.textContent).not.toMatch(/リード|99,999|逆転/);
  expect(find(".relay-current, .relay-cursor, .score-track, .score-ticks")).toBeNull();
  render(37_100, live(37, 2100, 2080));
  expect(text(".relay-lead")).toBe("青が20点リード");
  expect(text(".relay-hero")).not.toContain("逆転");
  expect(find(".relay-curve")?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
  expect(all("[data-turn]")).toHaveLength(1);
});

it("shows the actual five-second chase and replaces the current observation instead of adding a second point", () => {
  for (let i = 1; i <= 6; i++) render(1000 * i, live(i, 210, 190 + i));
  expect(text(".relay-hero")).toContain("白が5秒で5点詰めた");
  render(6100, live(6, 190, 200));
  expect(text(".relay-lead")).toBe("白が10点リード");
  expect(all("[data-turn]")).toHaveLength(1);
  render(6200, live(6, 189, 189));
  expect(text(".relay-lead")).toBe("同点");
  expect(find("[data-turn]")).toBeNull();
  expect(find(".relay-curve")?.getAttribute("d")?.match(/H/g)).toHaveLength(5);
  expect(all(".relay-current")).toHaveLength(1);
});

it("uses the announcement as a clock floor, hides all provisional points and keeps one split only until start plus 5 s", () => {
  render(59_000, live(59, 999, 888));
  click(".relay-scopes button:last-child");
  click(".relay-axis");
  render(59_800, live(59, 999, 888), { leg: 2 });
  expect(text(".relay-countdown h2")).toBe("第2区（アンカー） 開始まで");
  expect(text("[role=timer]")).toBe("3秒");
  expect(all(".relay-pass svg")).toHaveLength(2);
  expect(all(".relay-pass bdi").map(n => n.textContent)).toEqual(["青1", "青2", "白1", "白2"]);
  expect(find(".exchange-score, .relay-chart, .relay-split")).toBeNull();
  expect(host.textContent).not.toMatch(/999|888|59秒時点|リード/);
  expect(text(".relay-collect")).toBe("第1区 速報終了・集計待ち");
  render(58_000, { ...live(59, 999, 888), phase: "collecting" });
  expect(text("[role=timer]")).toBe("3秒");
  expect(text(".relay-collect")).toBe("第1区 集計中");
  render(61_000, confirmed, { leg: 2 });
  const split = find(".relay-split");
  expect(text("[role=timer]")).toBe("2秒");
  expect(split?.textContent).toBe("第1区まで確定青109点白110点白が1点リード");
  expect(find(".relay-collect, .exchange-score, .relay-chart")).toBeNull();
  render(62_000, confirmed, { leg: 2 });
  expect(text("[role=timer]")).toBe("1秒");
  render(63_000, next, { leg: 2 });
  expect(text("[role=timer]")).toBe("残り60秒");
  expect(text(".relay-lead")).toBe("スタート");
  expect(find(".relay-split[data-compact=true]")).toBe(split);
  expect(host.textContent?.match(/109点/g)).toHaveLength(1);
  expect(text(".relay-split")).toBe("第1区まで確定青109点白110点");
  expect(text(".relay-phase")).toBe("速報待ち");
  expect(find(".score-track, .relay-current, .relay-countdown")).toBeNull();
  render(64_000, live(1, 120, 110, 2), { leg: 2 });
  expect(text(".relay-lead")).toBe("青が10点リード");
  expect(find(".relay-split")).toBe(split);
  expect(find(".relay-axis")?.getAttribute("aria-checked")).toBe("false");
  expect(find(".relay-plot")?.dataset.scope).toBe("full");
  expect(find(".relay-curve")?.getAttribute("d")?.match(/M/g)).toHaveLength(3);
  expect(find("[data-turn]")).toBeNull();
  render(67_999, { ...live(1, 120, 110, 2), phase: "stale" }, { leg: 2 });
  expect(find(".relay-split")).toBe(split);
  expect(host.textContent).not.toContain("リード");
  tick(1);
  expect(find(".relay-split")).toBeNull();
  expect(host.textContent).not.toContain("109点");
  render(66_000, next, { leg: 2 });
  expect(find(".relay-split")).toBeNull();
  expect(text("[role=timer]")).toBe("残り55秒");
});

it("does not infer the handoff from status-only results, another leg, or a delayed provisional value", () => {
  const board = { ...live(59, 219, 222), phase: "collecting" as const };
  const watch: RelayView["watch"] = { board: confirmed, results: [
    { leg: 1, revealedAt: first + 60_200, status: { blue: "accepted", white: "accepted" }, recalculated: [] },
  ] };
  render(61_000, board, { leg: 2, watch });
  expect(text(".relay-collect")).toBe("第1区 集計中");
  expect(text("caption")).toBe("確定した区間");
  expect(host.textContent).not.toMatch(/109点|110点|219点|222点/);
  render(63_500, board, { leg: 2, watch });
  expect(text(".relay-phase")).toBe("第1区 集計中");
  expect(text("[role=timer]")).toBe("残り60秒");
  expect(text(".relay-score-head")).toContain("第1区・59秒時点の速報・未確定");
  expect(text(".exchange-score")).toBe("青219点白222点");
  expect(find(".relay-split, .score-track, .relay-current")).toBeNull();
  render(63_800, next, { leg: 2, watch });
  expect(find(".relay-split")).toBeNull();
  expect(text(".relay-lead")).toBe("スタート");
  expect(find(".score-track, .relay-current")).toBeNull();
  render(124_000, confirmed, { leg: 3, teamSize: 4, watch });
  expect(text(".relay-countdown h2")).toBe("第3区 開始まで");
  expect(text("caption")).toBe("確定した区間");
  expect(find(".relay-collect, .relay-split, .exchange-score, .relay-chart")).toBeNull();
  expect(host.textContent).not.toMatch(/集計中|まで確定|109点|110点|リード|点差/);
});

it("names the leg still collecting when the countdown is already two legs ahead", () => {
  const legs = [1, 2, 3].map(leg => ({ progress: newRelayProgress(relayTiming(first, leg)) }));
  const { board } = relayBoard(legs, first + 124_000);
  expect(board).toMatchObject({ phase: "collecting", leg: 1 });
  render(124_000, board, { leg: 3, teamSize: 3 });
  expect(text(".relay-countdown h2")).toBe("第3区（アンカー） 開始まで");
  expect(text(".relay-collect")).toBe("第1区 集計中");
  expect(find(".relay-split, .exchange-score, .relay-chart")).toBeNull();
});

it("ends the collection notice when both next runners are absent without inferring a split from their totals", () => {
  const prior = newRelayProgress(relayTiming(first, 1));
  const result = relayLegResult(prior, first + 62_250, {
    blue: { status: "accepted", score: 109 }, white: { status: "accepted", score: 110 },
  });
  let progress = newRelayProgress(relayTiming(first, 2));
  for (const team of ["blue", "white"] as const) {
    progress = relayProgress(progress, progress.timing.countdownAt, { team, status: "absent" });
  }
  const legs = [{ progress: prior, result }, { progress }];
  render(60_000, relayBoard(legs, first + 60_000).board, { leg: 2 });
  expect(text(".relay-collect")).toBe("第1区 集計中");
  const { board } = relayBoard(legs, result.revealedAt);
  expect(board).toMatchObject({ phase: "no-record", leg: 2, values: confirmed.values });
  const { leg, revealedAt, status, recalculated } = result;
  render(62_250, board, { leg: 2, watch: { board, results: [{ leg, revealedAt, status, recalculated }] } });
  expect(text("[role=timer]")).toBe("1秒");
  expect(text(".relay-collect")).toBe("第2区 両者記録なし");
  expect(text("tbody th")).toBe("第1区");
  expect(host.textContent).not.toMatch(/集計中|109点|110点|リード|点差/);
  expect(find(".relay-split, .exchange-score, .relay-chart")).toBeNull();
});

function captureAnimations() {
  const cancel = vi.fn();
  const animate = vi.fn((_frames: Keyframe[], _options: KeyframeAnimationOptions) => ({ cancel }));
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  Object.defineProperty(HTMLElement.prototype, "animate", { value: animate, configurable: true });
  onTestFinished(() => {
    if (original) Object.defineProperty(HTMLElement.prototype, "animate", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
  });
  return { animate, cancel };
}

function correctLastBeat(at: number, correction: number) {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const { animate, cancel } = captureAnimations();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (!this.dataset.piece) return new DOMRect(0, 0, 520, 480);
    return new DOMRect(120, this.closest("[data-compact=true]") ? 100 : 360, 90, 20);
  });
  const clock = new RoomClock();
  vi.spyOn(session, "now").mockImplementation(() => clock.now());
  tick(1000);
  clock.measure(0, first + 61_500, 1000);
  render(62_000, confirmed, { leg: 2 });
  const pieces = all("[data-piece]");
  expect(pieces).toHaveLength(3);
  tick(at - 62_000);
  expect(clock.now()).toBe(first + at);
  expect(text("[role=timer]")).toBe("1秒");
  expect(animate).not.toHaveBeenCalled();
  // A shorter round trip updates the estimate and triggers a spectator render.
  const received = performance.now();
  clock.measure(received - 20, first + at + correction - 10, received);
  render(at, { ...confirmed }, { leg: 2 });
  expect(clock.now()).toBe(first + at + correction);
  expect(vi.getTimerCount()).toBe(1);
  return { clock, pieces, animate, cancel };
}

it.each([-400, -250, -200, -150, 0, 150, 200, 250, 400])(
  "moves the same split once at the corrected start after a %i ms clock adjustment", correction => {
    const { clock, pieces, animate, cancel } = correctLastBeat(62_500, correction);
    tick(500 - correction - 1);
    expect(clock.now()).toBe(first + 62_999);
    expect(text("[role=timer]")).toBe("1秒");
    expect(animate).not.toHaveBeenCalled();
    tick(1);
    expect(clock.now()).toBe(first + 63_000);
    expect(text(".relay-lead")).toBe("スタート");
    expect(animate.mock.contexts.slice(0, 3)).toEqual(pieces);
    tick(10);
    render(63_010 - correction, { ...next }, { leg: 2 });
    tick(500);
    expect(animate).toHaveBeenCalledTimes(4);
    expect(cancel).not.toHaveBeenCalled();
  },
);

it.each([230, 231, 250, 400, 600, 1010, 1049])(
  "moves once across the start on a +%i ms correction and keeps moving into second one", correction => {
    const { pieces, animate, cancel } = correctLastBeat(62_950, correction);
    expect(text(".relay-lead")).toBe("スタート");
    expect(text(".relay-split")).toBe("第1区まで確定青109点白110点");
    expect(animate.mock.contexts.slice(0, 3)).toEqual(pieces);
    tick(1050 - correction);
    expect(text("[role=timer]")).toBe("残り59秒");
    expect(cancel).not.toHaveBeenCalled();
    tick(3999);
    expect(find(".relay-split[data-compact=true]")).not.toBeNull();
    expect(animate).toHaveBeenCalledTimes(4);
    tick(1);
    expect(find(".relay-split")).toBeNull();
  },
);

it("keeps the split still when a +1050 ms correction skips the start", () => {
  const { animate } = correctLastBeat(62_950, 1050);
  expect(text("[role=timer]")).toBe("残り59秒");
  expect(text(".relay-split")).toBe("第1区まで確定青109点白110点");
  expect(animate).not.toHaveBeenCalled();
});

it.each(["normal", "reduced", "resized", "late", "jump", "skipped", "interrupted", "replaced", "distant", "hidden", "another"] as const)(
  "moves the same three confirmed pieces only on a continuous handoff (%s)", path => {
    const motion = Object.assign(new EventTarget(), { matches: path === "reduced" });
    vi.stubGlobal("matchMedia", () => motion);
    const { animate, cancel } = captureAnimations();
    let width = 520;
    const boxes = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const key = this.dataset.piece;
      if (!key) return new DOMRect(0, 0, width, 480);
      const x = key === "leg" ? 0 : key === "blue" ? 120 : 240;
      if (this.closest("[data-compact=true]")) return new DOMRect(x, 100, 90, 20);
      if (path === "hidden") return new DOMRect();
      return new DOMRect(x, path === "distant" ? 2000 : 360, 120, 28);
    });
    const initial = path === "late" ? next : path === "replaced" ? { ...confirmed, values: { blue: 99, white: 100 } } : confirmed;
    const arrival = path === "skipped" ? 61_900 : path === "replaced" || path === "another" ? 62_900 : 62_000;
    render(arrival, initial, { leg: 2 });
    const nodes = all("[data-piece]");
    const reads = boxes.mock.calls.length;
    render(arrival, { ...initial }, { leg: 2 });
    expect(boxes).toHaveBeenCalledTimes(reads);
    if (path === "resized") width = 300;
    if (path === "interrupted") {
      const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event("visibilitychange"));
    }
    if (path === "jump") render(66_000, live(3, 150, 145, 2), { leg: 2 });
    else if (path === "replaced" || path === "skipped") render(63_000, confirmed, { leg: 2 });
    else if (path === "another") render(63_000, confirmed, { leg: 2, id: "other" });
    else tick(1000);
    if (path === "late") render(63_250, confirmed, { leg: 2 });
    expect(all(".relay-split")).toHaveLength(1);
    expect(text(".relay-split")).toBe("第1区まで確定青109点白110点");
    if (path !== "late" && path !== "another") nodes.forEach((n, i) => expect(all("[data-piece]")[i]).toBe(n));
    if (path === "normal") {
      expect(animate).toHaveBeenCalledTimes(4);
      expect(animate.mock.contexts.slice(0, 3)).toEqual(nodes);
      expect(animate).toHaveBeenCalledWith(expect.arrayContaining([
        expect.objectContaining({ transform: expect.stringContaining("translate(") }),
        { transform: "none" },
      ]), expect.objectContaining({ duration: expect.any(Number) }));
      const measurements = boxes.mock.calls.length;
      render(63_010, next, { leg: 2 });
      expect(animate).toHaveBeenCalledTimes(4);
      expect(boxes).toHaveBeenCalledTimes(measurements);
      expect(cancel).not.toHaveBeenCalled();
      motion.matches = true;
      act(() => motion.dispatchEvent(new Event("change")));
      expect(cancel).toHaveBeenCalledTimes(4);
    } else {
      expect(animate).not.toHaveBeenCalled();
      if (path === "reduced") expect(boxes).not.toHaveBeenCalled();
    }
  },
);

it.each([
  // innerWidth, innerHeight, duel width before/after, scrollbar before/after
  [736, 629, 655, 670, 15, 0],
  [900, 644, 787, 802, 15, 0],
  [900, 644, 787, 798, 15, 0], // A centered wrapper reaches its maximum width.
  [736, 618, 655, 670, 15, 0],
  [736, 629, 670, 655, 0, 15],
])("moves the split across a scrollbar change at %i × %i (%i → %i)", (width, height, from, to, oldBar, newBar) => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("innerHeight", height);
  const { animate, cancel } = captureAnimations();
  const client = vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(width - oldBar);
  let panel = from;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const compact = !!find("[data-compact=true]");
    const left = (document.documentElement.clientWidth - panel) / 2;
    if (!this.dataset.piece) return new DOMRect(left, 0, panel, compact ? 380 : 500);
    const center = left + panel / 2 + (this.dataset.piece === "blue" ? -80 : this.dataset.piece === "white" ? 80 : 0);
    return compact ? new DOMRect(center - 45, 100, 90, 20) : new DOMRect(center - 60, 360, 120, 28);
  });
  const values = { blue: 3610, white: 3600 };
  render(62_900, { ...confirmed, values, leader: "blue", gap: 10 }, { leg: 2 });
  const pieces = all("[data-piece]");
  client.mockReturnValue(width - newBar);
  panel = to;
  tick(100);
  expect(animate.mock.contexts.slice(0, 3)).toEqual(pieces);
  for (const [frames] of animate.mock.calls.slice(0, 3)) {
    expect(frames[0].transform).toContain(`translate(${(from - to) / 2}px,264px)`);
    expect(frames[2].transform).toBe("none");
  }
  // Reserving the old height can immediately restore the original scrollbar.
  if (height === 618) {
    client.mockReturnValue(width - oldBar);
    panel = from;
    act(() => window.dispatchEvent(new Event("resize")));
  }
  render(63_005, { ...next, values }, { leg: 2 });
  tick(560);
  expect(animate).toHaveBeenCalledTimes(5);
  expect(cancel).not.toHaveBeenCalled();
  expect(text(".relay-split[data-compact=true]")).toBe("第1区まで確定青3,610点白3,600点");
});

it.each([
  // A height change is safe with a stable panel, even if the scrollbar disappears.
  [736, 630, 655, true], [736, 628, 655, true],
  [751, 629, 655, false], [736, 629, 671, false], [736, 629, 640, false],
  [736, 629, 666, false], // Only one margin changed despite the smaller width increase.
] as const)("checks the split layout on resize (%i × %i, panel %i, moves %s)", (width, height, panel, moves) => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("innerWidth", 736);
  vi.stubGlobal("innerHeight", 629);
  const { animate } = captureAnimations();
  const client = vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(721);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const compact = !!find("[data-compact=true]");
    if (!this.dataset.piece) return new DOMRect(0, 0, compact ? panel : 655, 480);
    return new DOMRect(120, compact ? 100 : 360, 90, 20);
  });
  render(62_900, confirmed, { leg: 2 });
  const pieces = all("[data-piece]");
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("innerHeight", height);
  client.mockReturnValue(736);
  tick(100);
  if (moves) expect(animate.mock.contexts.slice(0, 3)).toEqual(pieces);
  else expect(animate).not.toHaveBeenCalled();
});

it.each([
  [360, 736, 768], [150, 266, 768], [100, 736, 768], [66, 266, 768],
  [750, 736, 320], [150, 266, 320],
])("keeps the table and seat below a split received %i ms before start at %i × %i", (ms, width, height) => {
  const motion = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => motion);
  vi.stubGlobal("innerHeight", height);
  const { animate, cancel } = captureAnimations();
  const narrow = width === 266;
  const short = height === 320;
  const leg = narrow ? 2 : 10;
  const oldHeight = narrow ? 638 : short ? 737 : 498;
  const newHeight = narrow ? 470 : 378;
  const start = relayTiming(first, leg).startsAt;
  const blue = narrow ? 3610 : 34260;
  const board: RelayScoreboard = { ...confirmed, leg: leg - 1, values: { blue, white: blue - 10 }, leader: "blue", gap: 10 };
  const lineup = narrow ? { blue: Array(3).fill("青".repeat(12)), white: Array(3).fill("白".repeat(12)) } : race.lineup;
  const relay: RelayView = { ...race, lineup, teamSize: narrow ? 3 : 10, leg,
    me: narrow ? { team: "blue", leg: 3, seat: "elsewhere", ready: true, seatVersion: 1 } : undefined,
    watch: { board, results: [{ leg: leg - 1, revealedAt: start - ms,
      status: { blue: "accepted", white: "accepted" }, recalculated: [] }] } };
  const viewer = { ...session, transfer: vi.fn() };
  // jsdom has no layout. Supply the two sizes of the actual duel container,
  // with the scores starting below the following table's unreserved top.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const compact = !!find("[data-compact=true]");
    if (!this.dataset.piece) return new DOMRect(0, 0, width, compact ? newHeight : oldHeight);
    const x = this.dataset.piece === "white" ? width / 2 : 0;
    const dy = this.dataset.piece === "leg" ? 30 : 0;
    return compact ? new DOMRect(x, 136 - dy, 86, 20) : new DOMRect(x, oldHeight - 48 - dy, 115, 28);
  });
  vi.setSystemTime(start - ms);
  if (narrow) {
    act(() => root.render(createElement(RelayBoard, { relay, board, session: viewer })));
  } else {
    const clock = new RoomClock();
    for (let i = 0; i < 3; i++) clock.measure(i, start - ms + i, i);
    const view = tournamentView(board, leg);
    view.roster = short ? (["blue", "white"] as const).flatMap((team, i) => [9, 10].map((leg, j) => ({
      seatNumber: i * 2 + j + 1, team, leg, name: (i ? "白" : "青").repeat(12),
      confirmed: true, connected: true, self: false, organizer: false,
    }))) : [];
    view.race = { leg, firstStartsAt: first, watch: { ...relay.watch!, rows: [] } };
    act(() => root.render(createElement(RunningRelay, { link: { view, clock, reconnecting: false } })));
  }
  const pieces = all("[data-piece]");
  expect(pieces).toHaveLength(3);
  expect(text("[role=timer]")).toBe("1秒");
  if (short) {
    expect(all(".relay-pass bdi").map(n => n.textContent?.length)).toEqual([12, 12, 12, 12]);
    expect(oldHeight - 180).toBeGreaterThan(window.innerHeight);
  }
  const seat = find(".relay-duel + div button");
  const table = find(".relay-board > table");
  expect(table?.querySelector("caption")?.textContent).toBe("確定した区間");
  tick(ms);
  expect(text(".relay-lead")).toBe("スタート");
  expect(text(".relay-split")).toBe("第" + (leg - 1) + "区まで確定青" + blue.toLocaleString("ja-JP") +
    "点白" + (blue - 10).toLocaleString("ja-JP") + "点");
  expect(animate.mock.contexts.slice(0, 3)).toEqual(pieces);
  const frame = animate.mock.contexts.indexOf(find(".relay-duel"));
  expect(frame).toBeGreaterThanOrEqual(3);
  const [heights, timing] = animate.mock.calls[frame];
  expect(timing.duration).toBe(560);
  expect(heights).toEqual([{ minHeight: oldHeight + "px" }, { minHeight: newHeight + "px" }]);
  for (const [frames, options] of animate.mock.calls.slice(0, 3)) {
    expect(options).toEqual(timing);
    expect(frames[0].transform).toContain("," + (oldHeight - 180) + "px)");
    expect(frames[1]).toEqual({ offset: .5, transform: "translateY(" + (oldHeight - 180) / 2 + "px)" });
    expect(frames[2].transform).toBe("none");
  }
  expect(animate.mock.contexts).toHaveLength(5);
  expect(animate.mock.contexts).toContain(find(".relay-detail"));
  expect(find(".relay-board > table")).toBe(table);
  tick(16);
  if (narrow) {
    expect(find(".relay-duel + div button")).toBe(seat);
    expect(seat?.textContent).toBe("このタブに移す");
    act(() => seat!.click());
    expect(viewer.transfer).toHaveBeenCalledWith({ id: race.id, version: 1 });
  } else {
    expect(find(".relay-board")?.dataset.phase).toBe("waiting");
    expect(animate).toHaveBeenCalledTimes(5);
  }
  expect(cancel).not.toHaveBeenCalled();
  if (ms === 150) {
    vi.stubGlobal("innerHeight", height + (short ? 1 : -1));
    act(() => window.dispatchEvent(new Event("resize")));
    expect(cancel).not.toHaveBeenCalled();
    vi.stubGlobal("innerWidth", window.innerWidth + 1);
    act(() => window.dispatchEvent(new Event("resize")));
  } else if (ms === 100) act(() => document.dispatchEvent(new Event("visibilitychange")));
  else {
    motion.matches = true;
    act(() => motion.dispatchEvent(new Event("change")));
  }
  expect(cancel).toHaveBeenCalledTimes(5);
  expect(find(".relay-duel")?.style.minHeight).toBe("");
  expect(find(".relay-detail")?.style.opacity).toBe("");
  tick(4999 - 16);
  expect(find(".relay-split[data-compact=true]")).not.toBeNull();
  tick(1);
  expect(find(".relay-split")).toBeNull();
});

it("rescales a symmetric comparison axis without smoothing the scores, and stops on reduced motion", () => {
  const motion = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => motion);
  const bound = () => Number(find(".relay-plot")?.dataset.bound);
  render(1000, live(1, 502, 501));
  expect(bound()).toBe(30);
  render(2000, live(2, 502, 474));
  tick(500);
  expect(bound()).toBeGreaterThan(38);
  expect(bound()).toBeLessThan(40);
  expect(text(".relay-lead")).toBe("青が28点リード");
  expect(text(".exchange-score")).toBe("青502点白474点");
  const marker = find(".relay-current")!;
  expect(Number(marker.getAttribute("cy"))).toBeCloseTo(55 - 55 * 28 / bound());
  motion.matches = true;
  act(() => motion.dispatchEvent(new Event("change")));
  expect(bound()).toBe(48);
  expect(text(".relay-y")).toBe("青 48点同点白 48点");
  render(3000, live(3, 480, 590));
  expect(bound()).toBe(130);
  expect(Number(find(".relay-current")!.getAttribute("cy"))).toBeCloseTo(55 + 55 * 110 / 130);
});

function secondLegTurn() {
  render(59_000, live(59, 100, 0));
  render(62_000, confirmed, { leg: 2 });
  render(64_000, live(1, 120, 110, 2), { leg: 2 });
  const current = live(2, 120, 130, 2);
  render(65_000, current, { leg: 2 });
  return current;
}

it.each([85, 250])("switches time ranges immediately and reverses the moving axis from its last frame after %i ms", ms => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  secondLegTurn();
  const bound = () => Number(find(".relay-plot")?.dataset.bound);
  const x = () => Number(find(".relay-current")?.getAttribute("cx"));
  const y = () => Number(find(".relay-current")?.getAttribute("cy"));
  const [leg, full] = all(".relay-scopes button");
  expect(bound()).toBe(30);
  const startY = y();
  full.focus();
  act(() => full.click());
  expect(document.activeElement).toBe(full);
  expect(full.getAttribute("aria-pressed")).toBe("true");
  expect(text(".relay-x[aria-current=true]")).toBe("第2区");
  expect(text(".relay-graph text")).toBe("白 第2区 2秒");
  expect(text(".relay-lead")).toBe("白が10点リード");
  expect(x()).toBeCloseTo(4 + 312 * 65 / 123);
  expect(bound()).toBe(30);
  expect(y()).toBe(startY);
  tick(85);
  expect(bound()).toBeGreaterThan(30);
  expect(bound()).toBeLessThan(120);
  expect(y()).toBeCloseTo(55 + 55 * 10 / bound());
  expect(y()).toBeLessThan(startY);
  if (ms > 85) {
    tick(ms - 85);
    expect(bound()).toBe(120);
  }
  const previous = bound(), previousY = y();
  leg.focus();
  act(() => leg.click());
  expect(document.activeElement).toBe(leg);
  expect(leg.getAttribute("aria-pressed")).toBe("true");
  expect(find("[data-leg='1'][data-kind]")).toBeNull();
  expect(text(".relay-graph text")).toBe("白 2秒");
  expect(x()).toBeCloseTo(4 + 312 * 2 / 60);
  expect(bound()).toBe(previous);
  expect(y()).toBe(previousY);
  tick(500);
  expect(bound()).toBeLessThan(previous);
  expect(bound()).toBeGreaterThan(30);
  expect(y()).toBeCloseTo(55 + 55 * 10 / bound());
  expect(y()).toBeGreaterThan(previousY);
  tick(520);
  expect(bound()).toBe(30);
  expect(y()).toBe(startY);
  expect(document.activeElement).toBe(leg);
});

it("applies a correction during a range change without restarting from either end of the scale", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  secondLegTurn();
  click(".relay-scopes button:last-child");
  tick(85);
  const bound = () => Number(find(".relay-plot")?.dataset.bound);
  const partial = bound();
  expect(partial).toBeGreaterThan(30);
  expect(partial).toBeLessThan(120);
  render(65_085, live(2, 280, 130, 2), { leg: 2 });
  expect(bound()).toBe(partial);
  expect(text(".relay-lead")).toBe("青が150点リード");
  expect(text(".exchange-score")).toBe("青280点白130点");
  expect(find("[data-turn], .relay-graph text")).toBeNull();
  expect(find(".relay-continuation.relay-current")?.dataset.second).toBe("2");
  tick(260);
  expect(bound()).toBe(170);
  expect(Number(find(".relay-current")?.getAttribute("cy"))).toBeCloseTo(55 - 55 * 150 / 170);
});

const axisBound = () => Number(find(".relay-plot")?.dataset.bound);

it.each(["stale", "end"] as const)("stops the range transition when the comparison ends (%s)", reason => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const current = secondLegTurn();
  click(".relay-scopes button:last-child");
  tick(85);
  expect(axisBound()).toBeGreaterThan(30);
  expect(axisBound()).toBeLessThan(120);
  if (reason === "stale") render(65_085, { ...current, phase: "stale" }, { leg: 2 });
  else render(123_000, current, { leg: 2 });
  expect(find(".relay-current, .relay-cursor, .score-track")).toBeNull();
  expect(text(".relay-lead")).toBe("点差　—");
  expect(find(".relay-plot")?.dataset.bound).toBe("120");
  expect(find(".relay-continuation")).toBeNull();
  click(".relay-scopes button:first-child");
  if (reason === "stale") {
    expect(axisBound()).toBe(120);
    tick(500);
    // The last frame can precede the midpoint by up to 16 ms.
    expect(Math.abs(axisBound() - 75)).toBeLessThanOrEqual(90 * 16 / 1000);
    tick(520);
  }
  expect(find(".relay-plot")?.dataset.bound).toBe("30");
  tick(1100);
  expect(find(".relay-plot")?.dataset.bound).toBe("30");
  expect(find(".relay-current, .relay-cursor")).toBeNull();
});

function pausedSecondLeg(phase: "waiting" | "confirmed" | "stale") {
  render(21_000, live(21, 1900, 1800));
  render(59_000, live(59, 3650, 3630));
  const split = { ...live(0, 3760, 3710), phase: "confirmed" as const };
  render(62_000, split, { leg: 2 });
  if (phase === "confirmed") tick(1000);
  else render(63_000, { ...next, values: split.values }, { leg: 2 });
  if (phase !== "stale") return;
  render(64_000, live(1, 3770, 3760, 2), { leg: 2 });
  const last = live(2, 3780, 3790, 2);
  render(65_000, last, { leg: 2 });
  render(68_000, { ...last, phase }, { leg: 2 });
}

function expandHistory() {
  expect(axisBound()).toBe(30);
  click(".relay-scopes button:last-child");
  expect(axisBound()).toBe(30);
  expect(find("[data-leg='1'][data-second='21']")).not.toBeNull();
  tick(85);
  const partial = axisBound();
  expect(partial).toBeGreaterThan(30);
  expect(partial).toBeLessThan(120);
  return partial;
}

it.each(["waiting", "confirmed", "stale"] as const)("rescales history without reviving a comparison while %s", phase => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  pausedSecondLeg(phase);
  function checkHistory() {
    expect(text(".relay-phase")).toBe(phase === "stale" ? "更新待ち" : "速報待ち");
    expect(text(".relay-hero")).not.toMatch(/リード|逆転|同点/);
    expect(find(".relay-current, .relay-cursor, .score-track, .score-ticks")).toBeNull();
    expect(find(".relay-plot")?.getAttribute("aria-label")).toContain("現在の点差は未表示");
    const label = Math.round(axisBound());
    expect(text(".relay-y")).toBe(`青 ${label}点同点白 ${label}点`);
    expect(find(".relay-curve")?.getAttribute("transform")).toBe(`translate(0 55) scale(1 ${55 / axisBound()})`);
  }
  expandHistory();
  checkHistory();
  tick(170);
  expect(axisBound()).toBe(120);
  expect(find(".relay-continuation")).toBeNull();
  click(".relay-scopes button:first-child");
  expect(axisBound()).toBe(120);
  expect(find(".relay-graph [data-leg='1']")).toBeNull();
  tick(500);
  expect(axisBound()).toBeLessThan(120);
  expect(axisBound()).toBeGreaterThan(30);
  checkHistory();
  tick(520);
  expect(axisBound()).toBe(30);
  checkHistory();
});

it("keeps moving from the displayed history scale when the first live sample arrives", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  pausedSecondLeg("waiting");
  tick(940);
  const partial = expandHistory();
  render(64_025, live(1, 3770, 3760, 2), { leg: 2 });
  expect(axisBound()).toBe(partial);
  expect(find(".relay-current")?.dataset.second).toBe("1");
  expect(text(".relay-lead")).toBe("青が10点リード");
  tick(170);
  expect(axisBound()).toBe(120);
});

it("reverses the paused axis and resumes live updates from its visible frame until another pause", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  pausedSecondLeg("stale");
  const rising = expandHistory();
  click(".relay-scopes button:first-child");
  expect(axisBound()).toBe(rising);
  tick(200);
  const falling = axisBound();
  expect(falling).toBeLessThan(rising);
  expect(falling).toBeGreaterThan(30);
  const fresh = live(5, 3950, 3800, 2);
  render(68_285, fresh, { leg: 2 });
  expect(axisBound()).toBe(falling);
  expect(text(".relay-lead")).toBe("青が150点リード");
  expect(find(".relay-current")?.dataset.second).toBe("5");
  tick(85);
  expect(axisBound()).toBeGreaterThan(falling);
  expect(axisBound()).toBeLessThan(170);
  render(71_000, { ...fresh, phase: "stale" }, { leg: 2 });
  expect(axisBound()).toBe(170);
  expect(find(".relay-current, .relay-cursor, .score-track, .relay-continuation")).toBeNull();
  tick(250);
  expect(axisBound()).toBe(170);
});

it.each(["reduced", "end"] as const)("settles a moving history axis on %s", reason => {
  const motion = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => motion);
  pausedSecondLeg("waiting");
  expandHistory();
  if (reason === "end") render(123_000, { ...next, phase: "finalizing" }, { leg: 2 });
  else {
    motion.matches = true;
    act(() => motion.dispatchEvent(new Event("change")));
  }
  expect(axisBound()).toBe(120);
  click(".relay-scopes button:first-child");
  expect(axisBound()).toBe(30);
  expect(find(".relay-current, .relay-cursor, .score-track")).toBeNull();
  tick(1100);
  expect(axisBound()).toBe(30);
});

it("drops a moving history scale when another match starts", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  pausedSecondLeg("waiting");
  expandHistory();
  render(64_000, live(1, 10, 70, 2), { leg: 2, id: "other" });
  expect(find(".relay-plot")?.dataset.scope).toBe("leg");
  expect(axisBound()).toBe(80);
  click(".relay-scopes button:last-child");
  expect(find("[data-leg='1'][data-kind]")).toBeNull();
  tick(1100);
  expect(axisBound()).toBe(80);
});

it.each(["live", "waiting"] as const)("switches ranges immediately with reduced motion or a fixed scale (%s)", phase => {
  if (phase === "live") secondLegTurn();
  else pausedSecondLeg(phase);
  click(".relay-scopes button:last-child");
  expect(find(".relay-plot")?.dataset.bound).toBe("120");
  click(".relay-scopes button:first-child");
  expect(find(".relay-plot")?.dataset.bound).toBe("30");
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  click(".relay-axis");
  click(".relay-scopes button:last-child");
  expect(find(".relay-plot")?.dataset.bound).toBe("200");
  click(".relay-axis");
  expect(find(".relay-plot")?.dataset.bound).toBe("120");
  click(".relay-scopes button:first-child");
  expect(axisBound()).toBe(120);
  tick(500);
  expect(axisBound()).toBeLessThan(120);
  expect(axisBound()).toBeGreaterThan(30);
  tick(520);
  expect(axisBound()).toBe(30);
});

it("rescales the observed 10 to 60 point lead continuously with the new values and second already visible", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  let progress = newRelayProgress(relayTiming(first, 1));
  const secondLeg = newRelayProgress(relayTiming(first, 2));
  function receive(second: number, blue: number, white: number) {
    const at = first + second * 1000;
    progress = relayProgress(progress, at, { team: "blue", second, correctKeys: blue, missKeys: 0 });
    progress = relayProgress(progress, at, { team: "white", second, correctKeys: white, missKeys: 0 });
    render(at - first, relayBoard([{ progress }, { progress: secondLeg }], at).board);
  }
  receive(1, 2, 1);
  const bound = () => Number(find(".relay-plot")?.dataset.bound);
  expect(bound()).toBe(30);
  expect(text(".exchange-score")).toBe("青20点白10点");
  receive(2, 8, 2);
  expect(bound()).toBe(30);
  expect(text(".relay-y")).toBe("青 30点同点白 30点");
  expect(text(".relay-lead")).toBe("青が60点リード");
  expect(text(".relay-score-head")).toContain("第1区・2秒時点の速報");
  expect(text(".exchange-score")).toBe("青80点白20点");
  expect(find(".relay-plot")?.getAttribute("aria-label")).toContain("青が60点上");
  for (let frame = 0; frame <= 15; frame++) {
    const limit = bound();
    const edge = Math.min(60, limit);
    expect(find(".relay-zero")?.getAttribute("y1")).toBe("55");
    expect(find(".relay-curve")?.getAttribute("transform")).toBe(`translate(0 55) scale(1 ${55 / limit})`);
    expect(find(".relay-curve")?.getAttribute("d")).toBe("M9.2 -10H14.4V-" + edge);
    expect(find(".relay-current")?.dataset.second).toBe("2");
    if (limit < 60) {
      expect(find(".relay-continuation.relay-current")?.getAttribute("transform")).toBe("translate(14.4 0) scale(1 1)");
      const frame = find("clipPath[id$='-frame']")!;
      expect(frame.querySelector("rect")?.getAttribute("height")).toBe("110");
      expect(find(".relay-curve")?.parentElement?.getAttribute("clip-path")).toBe("url(#" + frame.id + ")");
    } else {
      expect(find(".relay-continuation")).toBeNull();
      expect(find(".relay-curve")?.parentElement?.hasAttribute("clip-path")).toBe(false);
      expect(Number(find("circle.relay-current")?.getAttribute("cy"))).toBeCloseTo(55 - 55 * 60 / limit);
    }
    if (frame < 15) {
      tick(16);
      expect(bound()).toBeGreaterThan(limit);
      expect(bound() - limit).toBeLessThan(7);
    }
  }
  expect(bound()).toBe(80);
  expect(text(".relay-y")).toBe("青 80点同点白 80点");
  receive(3, 90, 20);
  expect(find(".relay-continuation.relay-current")).not.toBeNull();
  expect(text(".exchange-score")).toBe("青900点白200点");
  expect(text(".relay-lead")).toBe("青が700点リード");
  expect(find(".score-continuation")).not.toBeNull();
  tick(250);
  expect(bound()).toBe(720);
  expect(find(".relay-continuation, .score-continuation")).toBeNull();
});

it("clips both sides of a reversal, then removes superseded arrows and keeps the fixed axis safe", () => {
  const motion = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => motion);
  const bound = () => Number(find(".relay-plot")?.dataset.bound);
  render(1000, live(1, 20, 10));
  render(2000, live(2, 20, 90));
  expect(text(".relay-hero")).toContain("白が逆転");
  expect(find(".relay-continuation.relay-current")?.getAttribute("transform")).toBe("translate(14.4 110) scale(1 -1)");
  expect(find(".relay-graph g line")?.getAttribute("y1")).toBe("110");
  expect(text(".relay-graph text")).toBe("白 2秒");
  tick(48);
  const partial = bound();
  expect(partial).toBeGreaterThan(30);
  expect(partial).toBeLessThan(70);
  render(3000, live(3, 999_999, 90));
  expect(bound()).toBe(partial);
  expect(text(".relay-lead")).toBe("青が999,909点リード");
  expect(all(".relay-continuation")).toHaveLength(2);
  expect(all(".relay-graph g line").map(n => n.getAttribute("y1"))).toEqual(["0", "110"]);
  expect(find(".relay-curve")?.getAttribute("d")).toContain("V" + partial + "H19.6V-" + partial);
  expect(find(".relay-graph clipPath path")?.getAttribute("d")).toContain("V" + partial + "H19.6V0Z");
  expect(find(".relay-plot")?.getAttribute("aria-label")).toContain("青が999909点上");
  render(3010, live(3, 91, 90));
  expect(bound()).toBe(partial);
  expect(all(".relay-continuation").map(n => n.dataset.second)).toEqual(["2"]);
  expect(Number(find("circle.relay-current")?.getAttribute("cy"))).toBeCloseTo(55 - 55 / partial);
  expect(find(".score-continuation")).toBeNull();
  motion.matches = true;
  act(() => motion.dispatchEvent(new Event("change")));
  expect(bound()).toBe(90);
  expect(find(".relay-continuation")).toBeNull();
  expect(find(".relay-curve")?.getAttribute("d")).toContain("V70H19.6V-1");
  motion.matches = false;
  render(4000, live(4, 91, 1000));
  expect(find(".relay-continuation")).not.toBeNull();
  click(".relay-axis");
  expect(bound()).toBe(909);
  expect(find(".relay-continuation")).toBeNull();
  expect(Number(find(".relay-current")?.getAttribute("cy"))).toBeCloseTo(110);
  tick(500);
  expect(bound()).toBe(909);
});

it("drops current marks on a pause, resumes from the visible history scale and forgets it on a role change", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const bound = () => Number(find(".relay-plot")?.dataset.bound);
  render(1000, live(1, 20, 10));
  const last = live(2, 950, 300);
  render(2000, last);
  tick(32);
  expect(find(".score-continuation")).not.toBeNull();
  expect(find(".relay-continuation.relay-current")).not.toBeNull();
  render(5000, { ...last, phase: "stale" });
  expect(text(".relay-phase")).toBe("更新待ち");
  expect(find(".relay-current, .relay-cursor, .relay-continuation, .score-track")).toBeNull();
  expect(bound()).toBe(670);
  render(6000, live(6, 950, 2750));
  expect(bound()).toBe(670);
  expect(find(".relay-continuation.relay-current")?.dataset.second).toBe("6");
  expect(find(".relay-curve")?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
  expect(find("[data-turn]")).toBeNull();
  render(6100, { ...waiting, phase: "no-record", noRecord: ["blue", "white"] });
  expect(find(".relay-current, .relay-cursor, .relay-continuation, .score-track")).toBeNull();
  render(7000, live(7, 6000, 100));
  expect(find(".relay-continuation.relay-current")?.dataset.second).toBe("7");
  owner = false;
  render(7100, live(7, 10, 20));
  tick(300);
  expect(find(".score-continuation, .relay-continuation")).toBeNull();
  expect(bound()).toBe(30);
  expect(find(".score-ticks")?.dataset.limit).toBe("520");
  expect(all(".relay-graph [data-kind]").map(n => n.dataset.second)).toEqual(["7"]);
  expect(find(".relay-curve")?.getAttribute("d")).not.toMatch(/[HV]/);
});

it.each(["loss", "match", "clock", "owner", "seat", "team"] as const)(
  "forgets the graph and split after a change of %s", change => {
    const me = { team: "blue", seat: "here", leg: 1, seatVersion: 10, ready: true } as const;
    render(61_000, confirmed, { leg: 2, me });
    expect(find(".relay-split")).not.toBeNull();
    render(64_000, live(1, 200, 199, 2), { leg: 2, me });
    click(".relay-scopes button:last-child");
    expect(find("[data-kind=confirmed]")).not.toBeNull();
    if (change === "loss") {
      render(64_100, next, { watch: undefined });
      expect(host.textContent).toBe("");
    }
    if (change === "owner") owner = false;
    render(65_000, live(2, 210, 220, 2), { leg: 2,
      id: change === "match" ? "another" : race.id,
      firstStartsAt: change === "clock" ? first + 1 : first,
      me: { ...me, seat: change === "seat" ? "elsewhere" : "here", team: change === "team" ? "white" : "blue" },
    });
    expect(find(".relay-split, [data-turn]")).toBeNull();
    expect(text(".relay-lead")).toBe("白が10点リード");
    expect(find(".relay-plot")?.dataset.scope).toBe("leg");
    click(".relay-scopes button:last-child");
    expect(find("[data-kind=confirmed]")).toBeNull();
    expect(find(".relay-curve")?.getAttribute("d")).not.toContain("H");
  },
);

it("handles six digits, frequent turns and missing legs without clipping either axis or inventing connections", () => {
  for (let i = 1; i <= 9; i++) render(i * 1000, live(i, i % 2 ? 999_999 : 1, 500_000), { teamSize: 10 });
  expect(text(".relay-lead")).toBe("青が499,999点リード");
  expect(text(".exchange-score")).toBe("青999,999点白500,000点");
  expect(find(".relay-plot")?.dataset.bound).toBe("500019");
  expect(all("[data-turn]")).toHaveLength(8);
  expect(all(".relay-graph text").length).toBeLessThanOrEqual(3);
  click(".relay-axis");
  expect(Number(find(".relay-plot")?.dataset.bound)).toBeGreaterThanOrEqual(499_999);
  render(568_000, live(1, 900_000, 900_010, 10), { teamSize: 10 });
  expect(text(".relay-top")).toContain("第10区　アンカー");
  expect(text(".relay-lead")).toBe("白が10点リード");
  expect(find(".relay-plot")?.dataset.bound).toBe("200");
  expect(find("[data-turn]")).toBeNull();
  click(".relay-scopes button:last-child");
  expect(find(".relay-curve")?.getAttribute("d")?.match(/M/g)).toHaveLength(2);
  expect(find(".relay-plot")?.dataset.scope).toBe("full");
  expect(all("[data-turn]")).toHaveLength(8);
  expect(all(".relay-graph text")).toHaveLength(1);
  expect(text(".relay-x[aria-current=true]")).toBe("第10区");
  expect(Number(find(".relay-plot")?.dataset.bound)).toBeGreaterThanOrEqual(499_999);
  expect(session.focusRelay).not.toHaveBeenCalled();
});

it("thins labels on a narrow nested graph and restores them when its own width grows", () => {
  let resize: (width: number) => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(send: (entries: { contentRect: DOMRect }[]) => void) {
      resize = width => act(() => send([{ contentRect: new DOMRect(0, 0, width, 105) }]));
    }
    observe() {}
    disconnect() {}
  });
  for (let second = 1; second <= 12; ++second) {
    render((567 + second) * 1000, live(second, second % 2 ? 100 : 120, 110, 10), { teamSize: 10 });
  }
  for (const full of [false, true]) {
    if (full) click(".relay-scopes button:last-child");
    for (const width of [115, 165, 220, 360, 700]) {
      resize!(width);
      const labels = all(".relay-x");
      const centers = labels.map(n => parseFloat(n.style.left) * width / 100);
      expect(centers.every((x, i) => x > 0 && x < width && (!i || x - centers[i - 1] > (full ? 49 : 37)))).toBe(true);
      expect(all(".relay-graph text").every(n => {
        const x = Number(n.getAttribute("x"));
        const margin = full ? 49 : 28;
        return x >= margin && x <= width - margin;
      })).toBe(true);
      expect(all("[data-turn]")).toHaveLength(11);
      if (full) expect(text(".relay-x[aria-current=true]")).toBe("第10区");
      if (width === 700) expect(labels).toHaveLength(full ? 10 : 5);
    }
  }
});

it("places the official finish apart from provisional scores and never builds a graph on a results-only visit", () => {
  const final = { ...live(0, 301, 300, 2), phase: "final" as const, outcome: "blue" as const };
  render(122_000, live(59, 300, 310, 2));
  render(123_000, { ...live(59, 300, 310, 2), phase: "finalizing" });
  expect(find(".relay-current, .score-track, .exchange-verdict")).toBeNull();
  render(124_000, final);
  render(124_010, { ...final });
  expect(text(".relay-phase")).toBe("確定");
  expect(text(".relay-lead")).toBe("青の勝ち1点差");
  expect(host.textContent?.match(/1点差/g)).toHaveLength(1);
  expect(all(".relay-graph [data-kind=final]")).toHaveLength(1);
  expect(find(".relay-current")?.dataset.second).toBe("60");
  expect(find(".relay-curve")?.getAttribute("d")).not.toMatch(/[HV]/);
  expect(find("[data-turn], .score-difference")).toBeNull();
  render(124_020, final, { id: "fresh" });
  expect(text(".relay-lead")).toBe("青の勝ち1点差");
  expect(find(".relay-chart")).toBeNull();
});

it("uses authorized cumulative values for a missing runner and the official verdict at the finish", () => {
  render(65_000, { ...live(2, 0, 10, 2), noRecord: ["blue"] });
  expect(text(".relay-missing")).toBe("第2区・青は記録なし");
  expect(text(".relay-lead")).toBe("白が10点リード");
  render(66_000, { ...next, phase: "no-record", noRecord: ["blue", "white"] });
  expect(text(".relay-phase")).toBe("両者記録なし");
  expect(text(".relay-lead")).toBe("点差　—");
  expect(find(".score-track, .relay-current")).toBeNull();
  render(123_000, { ...next, phase: "finalizing" });
  expect(text(".relay-phase")).toBe("最終集計中");
  expect(text(".relay-hero")).toContain("未確定　第1区、第2区");
  expect(find(".exchange-verdict, [data-winner=true], .relay-current")).toBeNull();
  render(124_000, { ...next, values: { blue: 0, white: 0 }, phase: "final", outcome: "blue", noRecord: ["white"] });
  expect(text(".exchange-score")).toBe("青0点白記録なし");
  expect(text(".relay-lead")).toBe("青の勝ち");
  expect(find(".relay-chart, .score-difference, .score-track")).toBeNull();
  expect(all("[data-winner=true]").map(n => n.dataset.exchangeTeam)).toEqual(["blue"]);
  render(125_000, { ...live(0, 5, 6, 2), phase: "final", outcome: "blue" }, { id: "other" });
  expect(text(".relay-lead")).toBe("青の勝ち");
  expect(find(".score-track, .relay-chart")).toBeNull();
});

function tournamentView(board: RelayScoreboard, teamSize = 2): TournamentView {
  return {
    ...scopeExample, role: "director", tournament: tournamentExample,
    match: { ...matchExample, config: { mode: "relay", teamSize, teamCount: 2, signupMinutes: 5 } },
    revision: 1, noticeVersion: 1, startBy: first, viewUntil: first + 3600000,
    eraseBy: first + 86400000, closesAt: first + 600000, hostConfirmed: true, canStart: false, phase: "playing",
    roster: [{ name: "二番", team: "blue", leg: 2, organizer: true, self: true,
      confirmed: true, connected: true, seatNumber: 1 }],
    race: { leg: 1, firstStartsAt: first, watch: { board, results: [], rows: [] } },
  };
}

it("keeps the tournament's no-record status until it announces collection", () => {
  const clock = new RoomClock();
  for (let i = 0; i < 3; i++) clock.measure(i, first + 59_999 + i, i);
  const view = tournamentView({ ...waiting, phase: "no-record", noRecord: ["blue", "white"] });
  view.roster = [];
  const show = () => act(() => root.render(createElement(RunningRelay, { link: { view, clock, reconnecting: false } })));
  show();
  expect(text(".relay-phase")).toBe("両者記録なし");
  tick(251);
  expect(text("[role=timer]")).toBe("3秒");
  expect(text(".relay-collect")).toBe("第1区 両者記録なし");
  expect(host.textContent).not.toMatch(/集計中|同点|リード/);
  expect(find(".relay-split, .relay-chart, .exchange-score")).toBeNull();
  view.race!.watch!.board = { ...view.race!.watch!.board, phase: "collecting" };
  show();
  expect(text(".relay-collect")).toBe("第1区 集計中");
});

it("uses only the timed waiting board when the safe clock crosses the start before the countdown", () => {
  const clock = new RoomClock();
  clock.measure(0, first + 62_930, 80);
  tick(80);
  expect(clock.now()).toBe(first + 62_970);
  expect(clock.upperBound()).toBeGreaterThan(first + 63_000);
  const view = tournamentView(confirmed);
  view.roster = [];
  view.race!.leg = 2;
  act(() => root.render(createElement(RunningRelay, { link: { view, clock, reconnecting: false } })));
  expect(find(".relay-board")?.dataset.phase).toBe("waiting");
  expect(text("[role=timer]")).toBe("1秒");
  expect(text(".relay-collect")).toBe("第2区 速報待ち");
  expect(host.textContent).not.toMatch(/集計中|まで確定|109点|110点|リード|点差/);
  expect(find(".relay-split, .relay-chart, .exchange-score")).toBeNull();
});

it("keeps a stale tournament board waiting for an update throughout the handoff until collection arrives", () => {
  const clock = new RoomClock();
  for (let i = 0; i < 3; i++) clock.measure(i, first + 59_999 + i, i);
  const view = tournamentView({ phase: "stale", leg: 1, second: 56, values: { blue: 2890, white: 2700 } });
  view.roster = [];
  const show = () => act(() => root.render(createElement(RunningRelay, { link: { view, clock, reconnecting: false } })));
  show();
  expect(text(".relay-phase")).toBe("更新待ち");
  expect(text("[role=timer]")).toBe("残り1秒");
  tick(106);
  for (const beat of [3, 2, 1]) {
    expect(find(".relay-board")?.dataset.phase).toBe("stale");
    expect(text("[role=timer]")).toBe(beat + "秒");
    expect(text(".relay-collect")).toBe("第1区 更新待ち");
    expect(host.textContent).not.toMatch(/集計|リード|2,890|2,700/);
    expect(find(".relay-split, .relay-chart, .exchange-score")).toBeNull();
    if (beat > 1) tick(1000);
  }
  view.race!.watch!.board = { ...view.race!.watch!.board, phase: "collecting" };
  show();
  expect(text(".relay-collect")).toBe("第1区 集計中");
  expect(text("[role=timer]")).toBe("1秒");
  expect(find(".relay-split, .relay-chart, .exchange-score")).toBeNull();
});

it("keeps the authorized tournament stream across roster revisions only within the same role, seat and generation", () => {
  const clock = new RoomClock();
  for (let i = 0; i < 3; i++) clock.measure(i, first + 10_000 + i, i);
  const view = tournamentView(live(10, 5, 6));
  const show = (second: number, reconnecting = false) => {
    view.race!.watch!.board = live(second, second % 2 ? 7 : 5, 6);
    act(() => root.render(createElement(RunningRelay, { link: { view, clock, reconnecting } })));
    tick(1000);
  };
  show(10);
  expect(text(".relay-order > div:first-child")).not.toContain("二番");
  expect(text(".relay-order > div:last-child")).toContain("二番");
  view.revision++;
  show(11);
  expect(text(".relay-hero")).toContain("青が逆転");
  view.role = "player";
  show(12);
  expect(find("[data-turn]")).toBeNull();
  view.roster[0].seatNumber++;
  show(13);
  expect(find("[data-turn]")).toBeNull();
  view.generation++;
  show(14);
  expect(find("[data-turn]")).toBeNull();
  show(15);
  expect(find("[data-turn]")).not.toBeNull();
  show(16, true);
  expect(host.textContent).toBe("");
  show(17);
  expect(find("[data-turn]")).toBeNull();
  expect(text(".relay-lead")).toBe("青が1点リード");
});
