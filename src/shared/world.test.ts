// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import atlas from "../../data/world-map.json";
import paths01 from "../../data/world-paths-01.json";
import paths24 from "../../data/world-paths-24.json";
import paths56 from "../../data/world-paths-56.json";
import paths7x from "../../data/world-paths-7x.json";
import places from "../../data/world-places.json";
import WorldMap from "../client/components/WorldMap";
import { readWorld, savePlace, worldFirst } from "../client/lib/world";
import ChallengePage from "../client/pages/ChallengePage";
import { CHALLENGE_WORDS } from "./physics-words";
import { firstAt, typingQueue } from "./typing-queue";

const paths: Record<string, string> = { ...paths01, ...paths24, ...paths56, ...paths7x };
const words = CHALLENGE_WORDS.world;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("preserves the original atlas and SVG paint order across four disjoint files", () => {
  expect(statSync("data/world-map.json").size).toBeLessThanOrEqual(500000);
  const groups = [[paths01, /^[01]/], [paths24, /^[2-4]/], [paths56, /^[56]/], [paths7x, /^[^0-6]/]] as const;
  for (const [group, prefix] of groups) {
    for (const id of Object.keys(group)) expect(id).toMatch(prefix);
  }
  expect(groups.flatMap(([group]) => Object.keys(group))).toHaveLength(241);
  expect(Object.keys(paths)).toHaveLength(241);
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(createElement(WorldMap, { completed: new Set<string>() }));
  // Reconstruct the unsplit atlas in actual SVG paint order, including unplayable land.
  const byShape = new Map(Object.entries(paths).map(([id, d]) => [d, id]));
  const shapes = [...host.querySelectorAll(".world-map g[stroke] path")].map(el => el.getAttribute("d")!);
  expect(shapes).toHaveLength(241);
  const p = Object.fromEntries(shapes.map(d => [byShape.get(d), d]));
  expect(shapes).toEqual(Object.values(p));
  expect(createHash("sha256").update(JSON.stringify({ p, ...atlas })).digest("hex"))
    .toBe("f3015db610a7762ba3b9cedcfd63d52591d6e1ce167cf286fa011fc954ef8355");
});

it("maps all 218 distinct prompts and mixes them in one timed round", () => {
  expect(words).toHaveLength(218);
  expect(new Set(Object.values(places)).size).toBe(218);
  const queue = typingQueue(firstAt(words, 217), "timed", undefined, 123);
  const names = Array.from(words, () => queue.next().value!.word.display);
  expect(names[0]).toBe(words[217].display);
  expect(new Set(names)).toEqual(new Set(Object.keys(places)));
  for (const id of Object.values(places)) {
    expect(paths[id]).toMatch(/^M.*Z$/);
    const [x, y, size] = atlas.loc[id as keyof typeof atlas.loc];
    expect(x >= 0 && x <= 1200 && y >= 0 && y <= 523 && size > 0, id).toBe(true);
  }
});

it.each([
  ["ガーンジー島", "ジャージー島"], ["ジャージー島", "ガーンジー島"],
  ["香港", "マカオ"], ["マカオ", "香港"],
])("distinguishes completed %s from nearby %s in reading order", (done, nearby) => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(createElement(WorldMap, { completed: new Set([done]), showRecords: true }));
  const records = host.querySelector("details")!;
  expect(records.open).toBe(false);
  expect(records.textContent).toContain("印が重なる");
  const rows = [...records.querySelectorAll("li")];
  const names = rows.map(row => row.firstElementChild!.textContent);
  expect(names).toEqual([...words].sort((a, b) => a.reading.localeCompare(b.reading, "ja")).map(w => w.display));
  expect(rows[names.indexOf(nearby)].lastElementChild?.textContent).toBe("未達");
  for (const [i, row] of rows.entries()) {
    const status = row.lastElementChild!;
    expect(status.getAttribute("data-done")).toBe(String(names[i] === done));
    expect(status.textContent).toBe(names[i] === done ? "打ち終えた" : "未達");
  }
});

it("keeps storage errors out of the typing loop", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error(); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error(); });
  expect(readWorld(words).size).toBe(0);
  expect(() => savePlace("日本")).not.toThrow();
});

it("shows the next problem only on the two original courses when switching courses", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    for (const topic of ["quantum", "world", "physics"] as const) {
      await act(async () => root.render(createElement(ChallengePage, { key: topic, topic, standaloneIcon: "icon" })));
      await act(async () => { await vi.dynamicImportSettled(); });
      const records = host.querySelector<HTMLDetailsElement>(".world-records");
      if (topic === "world") {
        expect(records?.open).toBe(false);
        records!.querySelector("summary")!.click();
        expect(records?.open).toBe(true);
      } else {
        expect(records).toBeNull();
      }
      vi.useFakeTimers();
      const start = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("スタート"))!;
      await act(async () => start.click());
      expect(host.querySelector(".start-countdown")).toBeTruthy();
      expect(host.querySelector(".world-records")).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(host.querySelector(".prompt-japanese")?.textContent).toBeTruthy();
      expect(host.querySelector(".world-records")).toBeNull();
      const preview = host.querySelector(".next-prompt");
      if (topic === "world") {
        expect(preview).toBeNull();
        expect(host.textContent).not.toContain("次の問題");
      } else {
        expect(preview?.textContent).toMatch(/^次の問題.+/);
      }
      vi.useRealTimers();
    }
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it.each([false, true])("finishes on the last key after countdown (217th save just before subscription: %s)", async lateSave => {
  const last = words.findIndex(word => word.display === "グアム");
  for (const [i, word] of words.entries()) {
    if (i !== last && !(lateSave && word.display === "日本")) savePlace(word.display);
  }
  expect(readWorld(words).size).toBe(lateSave ? 216 : 217);
  if (lateSave) {
    vi.spyOn(Math, "random").mockReturnValue(0.75); // Plan Guam with Japan still missing.
    const listen = window.addEventListener.bind(window);
    vi.spyOn(window, "addEventListener").mockImplementation((type, listener, options) => {
      if (type === "storage" && !localStorage.getItem("dakenbu_world_v1:日本")) {
        savePlace("日本");
        window.dispatchEvent(new StorageEvent("storage", { key: "dakenbu_world_v1:日本", newValue: "1" }));
      }
      listen(type, listener, options);
    });
  }
  expect(worldFirst(words, readWorld(words))).toBe(last);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ChallengePage, { topic: "world", standaloneIcon: "icon" })));
    await act(async () => { await vi.dynamicImportSettled(); });
    vi.useFakeTimers();
    const start = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("スタート"))!;
    await act(async () => start.click());
    expect(host.querySelector(".start-countdown")).toBeTruthy();
    expect(host.querySelector(".prompt-japanese, .next-prompt, .world-map g[fill]")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(host.querySelector(".prompt-japanese")?.textContent).toBe("グアム");
    expect(host.querySelector(".next-prompt")).toBeNull();
    expect(host.querySelector(".world-map g[fill] path")?.getAttribute("d")).toBe(paths["316"]);
    expect(host.querySelector(".world-map g[fill] circle")).toBeTruthy();
    const beforeCompletion = host.querySelector(".exercise")!.textContent!;
    for (const key of host.querySelector(".prompt-guide")!.textContent!) {
      expect(readWorld(words).size).toBe(217);
      act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key })); });
    }
    expect(readWorld(words).size).toBe(218);
    const nextName = host.querySelector(".prompt-japanese")!.textContent!;
    expect(nextName).not.toBe("グアム");
    expect(beforeCompletion).not.toContain(nextName);
    expect(host.querySelector(".next-prompt")).toBeNull();
    expect(host.querySelector("figcaption")?.textContent).toContain("世界一周達成");
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(host.querySelector(".world-records")).toBeNull();
    expect(host.querySelector(".challenge-result figcaption")?.textContent).toContain("世界一周達成");
    expect(host.querySelectorAll('.world-map path[fill="#176448"]')).toHaveLength(218);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
