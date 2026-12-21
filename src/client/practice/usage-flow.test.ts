// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import catalog from "virtual:practice-index";
import { published } from "./catalog";
import PracticePage, { PassageRun } from "./PracticePage";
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
it("uses public catalog order and keeps library views separate from reading without playing", async () => {
  expect(catalog.passage.map(p => p.id)).toEqual(published.map(p => p.id));
  const show = async (path: string) => act(async () => root.render(createElement(PracticePage, { route: practiceRoute(path)! })));
  await show("/practice");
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
