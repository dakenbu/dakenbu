// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import catalog from "virtual:practice-index";
import { published } from "./catalog";
import { saveEndurance } from "./endurance-storage";
import EndurancePractice from "./EndurancePractice";
import { PassageRun } from "./LongTextPage";
import PracticePage, { practicePages } from "./PracticePage";
import { preview } from "./preview";
import { longTextPath, practiceRoute } from "./routes";

const id = crypto.randomUUID();
let root: Root;
let host: HTMLDivElement;
let events: Record<string, unknown>[];
beforeEach(() => {
  events = [];
  vi.useFakeTimers();
  vi.stubEnv("ANONYMOUS_USAGE", "1");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (path === "/api/usage") events.push(JSON.parse(String(init.body)));
    return Response.json({ id }, { status: 201 });
  });
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  HTMLElement.prototype.scrollIntoView = vi.fn();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const click = (selector: string) => act(async () => { host.querySelector<HTMLButtonElement>(selector)!.click(); });
function select(label: string) {
  const button = Array.from(host.querySelectorAll<HTMLButtonElement>("fieldset button")).find(b => b.textContent === label)!;
  act(() => button.click());
}

it("does not count or save a cancelled countdown as an endurance attempt", async () => {
  const previous = [{ correct: 30, misses: 1 }, { correct: 42, misses: 0 }, { correct: 36, misses: 2 }];
  saveEndurance({ minutes: 3, pack: "all" }, previous);
  const records = () => JSON.parse(localStorage.getItem("dakenbu_endurance_v1") ?? "null")?.records;
  expect(records()).toEqual({ "3:all": previous });
  await act(async () => root.render(createElement(EndurancePractice)));
  select("3分");
  await click(".exercise-start");
  await act(async () => { vi.advanceTimersByTime(2999); });
  expect(host.querySelector(".start-countdown")).not.toBeNull();
  await click(".exercise-buttons > button");
  expect(records()).toEqual({ "3:all": previous });
  await act(async () => { vi.advanceTimersByTime(185_000); });
  expect(records()).toEqual({ "3:all": previous });
  expect(host.querySelector(".exercise-start")).toBeTruthy();
  expect(host.querySelector(".endurance-result")).toBeNull();
  expect(events).toEqual([{ event: "view", page: "endurance" }]);
  select("5分");
  await click(".exercise-start");
  await act(async () => { vi.advanceTimersByTime(3000); });
  expect(events[1]).toMatchObject({ event: "start", page: "endurance", minutes: 5 });
});

it("keeps one first choice across a 9:59 abort, a pack change and a timed finish", async () => {
  await act(async () => root.render(createElement(EndurancePractice)));
  select("10分");
  select("日常");
  expect(events).toEqual([{ event: "view", page: "endurance" }]);
  await click(".exercise-start");
  await act(async () => { vi.advanceTimersByTime(3000); });
  act(() => { vi.advanceTimersByTime(599000); });
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(host.querySelector(".endurance-result h2")?.textContent).toContain("途中終了");
  expect(events).toHaveLength(2);
  await click(".endurance-result button:not(.btn-keycap)");
  select("3分");
  select("すべて");
  await click(".exercise-start");
  await act(async () => { vi.advanceTimersByTime(3000); });
  await act(async () => { vi.advanceTimersByTime(180000); });
  expect(events.slice(1)).toEqual(["start", "finish"].map(event => ({
    event, id, page: "endurance", item: "preset-ja-daily", minutes: 10,
  })));
});

it("still counts completion when Escape is pressed at the timer deadline before the next frame", async () => {
  await act(async () => root.render(createElement(EndurancePractice)));
  select("3分");
  await click(".exercise-start");
  expect(events.map(e => e.event)).toEqual(["view"]);
  await act(async () => { vi.advanceTimersByTime(3000); });
  expect(events.map(e => e.event)).toEqual(["view", "start"]);
  vi.spyOn(performance, "now").mockReturnValue(performance.now() + 180000);
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(events.map(e => e.event)).toEqual(["view", "start", "finish"]);
});

it("uses public catalog order and keeps library views separate from reading without playing", async () => {
  expect(catalog.passage.map(p => p.id)).toEqual(published.map(p => p.id));
  const show = async (path: string) => act(async () => root.render(createElement(PracticePage, { route: practiceRoute(path)! })));
  await show("/practice");
  expect(events).toEqual([]);
  await practicePages[longTextPath].preload();
  expect(events).toEqual([]);
  await show(longTextPath);
  await show(longTextPath);
  await show(longTextPath + "/" + published[0].id);
  await show(longTextPath + "/" + published[1].id);
  await show(longTextPath);
  expect(events).toEqual(["library", "passage", "passage", "library"].map(page => ({ event: "view", page })));
});

it("does not count a preview, starts with the visible text and counts only the final character", async () => {
  await act(async () => root.render(createElement(PassageRun, { key: "p", passage: preview })));
  expect(events).toHaveLength(0);
  const passage = { ...published[0], segments: [{ display: "abc", reading: "abc" }] };
  await act(async () => root.render(createElement(PassageRun, { key: passage.id, passage })));
  expect(events).toEqual([{ event: "view", page: "passage" }]);
  act(() => vi.advanceTimersByTime(31 * 60_000));
  await click(".exercise-start");
  expect(events[1]).toEqual({ event: "start", id, page: "passage", item: passage.id });
  for (const key of "abc") {
    expect(events).toHaveLength(2);
    const input = host.querySelector("input")!;
    await act(async () => {
      input.value = key;
      input.dispatchEvent(new InputEvent("input", { bubbles: true, data: key, inputType: "insertText" }));
    });
  }
  expect(events[2]).toEqual({ event: "finish", id, page: "passage", item: passage.id });
  await click("section .btn-keycap");
  await click(".exercise-start");
  expect(events).toHaveLength(3);
});
