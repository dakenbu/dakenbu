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
import { completeWorldPlace, readWorld, refreshWorld, savePlace, syncWorldPlace, worldFirst } from "../client/lib/world";
import ChallengePage from "../client/pages/ChallengePage";
import { CHALLENGE_WORDS } from "./physics-words";
import { firstAt, typingQueue } from "./typing-queue";

const paths: Record<string, string> = { ...paths01, ...paths24, ...paths56, ...paths7x };
const locations: Record<string, number[]> = atlas.loc;
const words = CHALLENGE_WORDS.world;

// The atlas uses absolute M/L coordinates and closes each ring with Z.
function rings(id: string) {
  return paths[id].slice(1, -1).split("ZM")
    .map(ring => ring.split("L").map(pair => pair.split(",").map(Number)));
}

function containsMarker(id: string, x: number, y: number) {
  // Count crossings of a ray to the right, including holes and outlying islands.
  let inside = false;
  for (const ring of rings(id)) {
    for (const [i, [ax, ay]] of ring.entries()) {
      const [bx, by] = ring[(i + 1) % ring.length];
      if ((ay > y) !== (by > y) && x < ax + (y - ay) * (bx - ax) / (by - ay)) inside = !inside;
    }
  }
  return inside;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

it("preserves the Japan-centered atlas and SVG paint order across four disjoint files", () => {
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
    .toBe("9dc658c787e7292c3f18d1471bc48a86ce3c7fecd9ffe1c01edb50c9f5c3efc4");
});

it("keeps each land outline in frame without lines across the map", () => {
  for (const id of Object.keys(paths)) {
    // Overseas territories can be far apart, so check each closed ring separately.
    for (const ring of rings(id)) {
      expect(ring.every(([x, y]) => x >= 0 && x <= 1200 && y >= 0 && y <= 523), id).toBe(true);
      const xs = ring.map(([x]) => x);
      expect(Math.max(...xs) - Math.min(...xs), id).toBeLessThan(600);
    }
  }
});

it("centers Japan horizontally at its original latitude and fits every red ring inside the map", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(createElement(WorldMap, { target: "日本", completed: new Set<string>() }));
  expect(host.querySelector("svg")!.getAttribute("viewBox")).toBe("0 0 1200 523");
  const ring = host.querySelector('circle[stroke="#b83b2a"]')!;
  expect([ring.getAttribute("cx"), ring.getAttribute("cy")]).toEqual(["600", "166.981"]);
  const radius = Number(ring.getAttribute("r")) + Number(ring.getAttribute("stroke-width")) / 2;
  expect(radius).toBe(26.5);
  for (const [name, id] of Object.entries(places)) {
    const [x, y] = locations[id];
    expect(Math.min(x, 1200 - x, y, 523 - y), name).toBeGreaterThanOrEqual(radius);
  }
});

// Rotating the whole atlas by 138° alone cuts Brazil and Greenland at 42° W.
it.each([
  ["ポルトガル", 0, 600], ["アイスランド", 0, 600], ["イギリス", 0, 600], ["南アフリカ", 0, 600],
  ["カナダ", 600, 1200], ["アメリカ", 600, 1200], ["チリ", 600, 1200], ["フィジー", 600, 1200],
  ["ブラジル", 600, 1200], ["グリーンランド", 600, 1200],
] as const)("keeps the entire outline of %s between x = %i and %i", (name, left, right) => {
  const xs = rings(places[name]).flat().map(([x]) => x);
  expect(Math.min(...xs)).toBeGreaterThan(left);
  expect(Math.max(...xs)).toBeLessThan(right);
});

it("shows a saved small island in green at its new position", () => {
  localStorage.setItem("dakenbu_world_v1:ツバル", "1");
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(createElement(WorldMap, readWorld(words)));
  const id = places.ツバル;
  expect(host.querySelector('path[fill="#176448"]')!.getAttribute("d")).toBe(paths[id]);
  const dot = host.querySelector('circle[fill="#176448"]')!;
  expect([Number(dot.getAttribute("cx")), Number(dot.getAttribute("cy"))]).toEqual(locations[id].slice(0, 2));
  expect(host.querySelector("figcaption")!.textContent).toContain("打ち終えた地名 1 / 218問");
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
    const [x, y, size] = locations[id];
    expect(size, id).toBeGreaterThan(0);
    expect(containsMarker(id, x, y), id).toBe(true);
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
  expect(readWorld(words).completed.size).toBe(0);
  expect(savePlace("日本")).toBe("memory");
});

it("loads only official records and confirms a retry before dropping the backup", () => {
  const key = "dakenbu_world_v1:グアム";
  sessionStorage.setItem(key, "1");
  sessionStorage.setItem("dakenbu_world_v1:unknown", "1");
  localStorage.setItem("dakenbu_world_v1:日本", "0");
  const writes = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {});
  const loaded = readWorld(words);
  expect(loaded.completed).toEqual(new Set(["グアム"]));
  expect(writes).not.toHaveBeenCalled();
  const full = refreshWorld(words, loaded);
  expect(full.pending.get("グアム")).toBe("session");
  expect(sessionStorage.getItem(key)).toBe("1");
  writes.mockRestore();
  expect(refreshWorld(words, readWorld(words)).pending.size).toBe(0);
  expect(localStorage.getItem(key)).toBe("1");
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(localStorage.getItem("dakenbu_world_v1:日本")).toBe("0");
});

it("keeps both tabs' writes without rewriting saved keys or scanning the bank", () => {
  const first = readWorld(words);
  const second = readWorld(words);
  const writes = vi.spyOn(Storage.prototype, "setItem");
  const reads = vi.spyOn(Storage.prototype, "getItem");
  const japan = completeWorldPlace(first, "日本");
  completeWorldPlace(second, "グアム");
  const both = syncWorldPlace(japan, "グアム");
  expect(completeWorldPlace(both, "日本")).toBe(both);
  expect(writes).toHaveBeenCalledTimes(2);
  expect(reads.mock.calls.length).toBeLessThan(15);
  expect(both.completed).toEqual(new Set(["日本", "グアム"]));
  expect(readWorld(words).completed).toEqual(both.completed);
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

it("仮保存と未保存が混在しても全問を数え、内訳を行ごとに知らせる", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(createElement(WorldMap, {
    completed: new Set(words.map(word => word.display)),
    pending: new Map([["日本", "session"], ["グアム", "memory"]] as const),
  }));
  const caption = host.querySelector("figcaption")!;
  expect(caption.textContent).toContain("打ち終えた地名 218 / 218問");
  expect(caption.textContent).not.toMatch(/世界一周達成|件/);
  expect([...caption.querySelectorAll('[role="status"] > div')].map(line => line.textContent))
    .toEqual(["1問はこのタブだけに仮保存", "1問は未保存。再読み込みで消えます"]);
});

it.each(["normal", "late", "quota", "blocked"])("finishes on the last key after countdown (%s)", async mode => {
  const lateSave = mode === "late";
  const last = words.findIndex(word => word.display === "グアム");
  for (const [i, word] of words.entries()) {
    if (i !== last && !(lateSave && word.display === "日本")) savePlace(word.display);
  }
  expect(readWorld(words).completed.size).toBe(lateSave ? 216 : 217);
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
  expect(worldFirst(words, readWorld(words).completed)).toBe(last);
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
    const keyName = "dakenbu_world_v1:グアム";
    const write = Storage.prototype.setItem;
    const writes = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function(this: Storage, key, value) {
      if (key === keyName && (mode === "blocked" || (mode === "quota" && this === localStorage))) {
        throw new DOMException("full", "QuotaExceededError");
      }
      write.call(this, key, value);
    });
    const beforeCompletion = host.querySelector(".exercise")!.textContent!;
    for (const key of host.querySelector(".prompt-guide")!.textContent!) {
      expect(readWorld(words).completed.size).toBe(217);
      act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key })); });
    }
    if (mode === "quota" || mode === "blocked") {
      const caption = host.querySelector("figcaption")!.textContent!;
      expect(caption).not.toMatch(/世界一周達成|件/);
      expect(caption).toContain("打ち終えた地名 218 / 218問");
      expect(caption).toContain(mode === "quota" ? "1問はこのタブだけに仮保存" : "1問は未保存。再読み込みで消えます");
      expect(localStorage.getItem(keyName)).toBeNull();
      expect(sessionStorage.getItem(keyName)).toBe(mode === "quota" ? "1" : null);
      if (mode === "blocked") {
        const key = host.querySelector(".prompt-guide")!.textContent![0];
        act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key })); });
        await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
        const result = host.querySelector(".challenge-result")!;
        expect(result.querySelector("figcaption")?.textContent).toContain("1問は未保存。再読み込みで消えます");
        expect(result.textContent).not.toContain("世界一周達成");
        expect(result.querySelectorAll('.world-map path[fill="#176448"]')).toHaveLength(218);
        expect(result.textContent).toContain("60pt"); // guamu + one more correct key
        return;
      }
      writes.mockRestore();
      for (const key of host.querySelector(".prompt-guide")!.textContent!) {
        act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key })); });
      }
      expect(localStorage.getItem(keyName)).toBe("1");
      expect(sessionStorage.getItem(keyName)).toBeNull();
    }
    expect(readWorld(words).completed.size).toBe(218);
    const nextName = host.querySelector(".prompt-japanese")!.textContent!;
    expect(nextName).not.toBe("グアム");
    expect(beforeCompletion).not.toContain(nextName);
    expect(host.querySelector(".next-prompt")).toBeNull();
    expect(host.querySelector("figcaption")?.textContent).toContain("世界一周達成！ 218 / 218問");
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(host.querySelector(".world-records")).toBeNull();
    expect(host.querySelector(".challenge-result figcaption")?.textContent).toContain("世界一周達成！ 218 / 218問");
    expect(host.querySelectorAll('.world-map path[fill="#176448"]')).toHaveLength(218);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
