// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import places from "../../../data/world-places.json";
import { PhysicsFigure } from "../components/PhysicsFigure";
import WorldMap from "../components/WorldMap";
import { CHALLENGES, challengeNumber, type ChallengeId } from "./challenges";
import { practiceResult } from "./practice";
import { createResultImage, type ResultImageInput } from "./result-image";
import type { WorldRecord } from "./world";

const record = { completed: new Set(["日本", "グアム", "日本"]), pending: new Map() };
function input(topic: ChallengeId, correctKeys: number, missKeys = 0): ResultImageInput {
  const { result, maxCombo } = practiceResult({
    correctKeys, missKeys, durationMs: 60000, completedWords: correctKeys ? 127 : 0,
    maxCombo: correctKeys, missKeyCounts: {}, wordLogs: [], completedHints: [],
  });
  return { topic, method: "roman", result, maxCombo, record: topic === "world" ? record : null };
}

function figure(topic: ChallengeId, world: WorldRecord = record) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(topic === "world"
    ? createElement(WorldMap, { ...world }) : createElement(PhysicsFigure, { topic }));
  return host.querySelector("svg")!;
}

// jsdom has no rasterizer. Track the actual text runs, fit transforms and
// SVG sources here. The browser check reads the resulting PNG pixels.
const fills: {
  text: string; x: number; y: number; right: number; size: number; color: string; weight: number; rotation: number;
}[] = [];
const strokes: { color: string; width: number; hole: number }[] = [];
const images: { src: string; box: number[] }[] = [];
const transforms: [number, number, number, number][] = [];
let x = 0, y = 0, scale = 1, rotation = 0;
const ctx = {
  font: "", fillStyle: "", letterSpacing: "0px", strokeStyle: "", lineWidth: 0, hole: 0,
  clip() {}, strokeRect() {}, roundRect() {}, fillRect() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {},
  beginPath() { this.hole = 0; },
  arc(_x: number, _y: number, radius: number) { this.hole = radius; },
  stroke() { strokes.push({ color: this.strokeStyle, width: this.lineWidth, hole: this.hole }); },
  save() { transforms.push([x, y, scale, rotation]); },
  restore() { [x, y, scale, rotation] = transforms.pop()!; },
  rotate(angle: number) { rotation += angle; },
  translate(dx: number, dy: number) {
    x += dx * Math.cos(rotation) - dy * Math.sin(rotation);
    y += dx * Math.sin(rotation) + dy * Math.cos(rotation);
  },
  scale(k: number) { scale = k; },
  measureText(text: string) {
    const size = parseFloat(this.font.split(" ")[1]);
    const width = text.length * (size * (this.font.includes("mono") ? .62 : 1) + parseFloat(this.letterSpacing));
    return { width, actualBoundingBoxAscent: .8 * size, actualBoundingBoxDescent: .15 * size };
  },
  fillText(text: string, dx: number) {
    const left = x + dx * scale * Math.cos(rotation);
    fills.push({ text, x: left, y, right: left + this.measureText(text).width * scale * Math.cos(rotation),
      weight: parseInt(this.font), rotation,
      size: parseFloat(this.font.split(" ")[1]) * scale, color: this.fillStyle });
  },
  drawImage(image: HTMLImageElement, ...box: number[]) { images.push({ src: image.src, box }); },
};
const encode = vi.fn(function(this: HTMLCanvasElement, callback: BlobCallback, type?: string) {
  expect([this.width, this.height, type]).toEqual([1280, 1024, "image/png"]);
  callback(new Blob(["png"], { type }));
});
beforeEach(() => {
  fills.length = images.length = strokes.length = 0;
  vi.stubEnv("APP_URL", "https://typing.example.org");
  vi.stubGlobal("Image", class {
    onload!: () => void;
    src = "";
    constructor() { queueMicrotask(() => this.onload()); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(encode);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  encode.mockClear();
});

for (const topic of ["quantum", "physics", "world"] as const) {
  const svg = figure(topic);
  for (const method of ["roman", "kana"] as const) {
    it.each([0, 1080])(`${topic} ${method} fits score, count, grade and units at %i correct keys`, async keys => {
      const data = { ...input(topic, keys), method };
      const preview = await createResultImage(data, svg);
      expect(encode).toHaveBeenCalledOnce();
      expect(preview.url).toBe("data:image/png;base64,cG5n");
      expect(preview.png.type).toBe("image/png");
      const words = fills.map(f => f.text);
      const heading = method === "roman" ? "今回の記録　60秒・ローマ字" : "今回の記録　60秒・かな";
      expect(words).toEqual(expect.arrayContaining([
        "公開タイピング", challengeNumber(topic), CHALLENGES[topic].title, "だけんぶ", "打鍵部", "typing.example.org",
        heading,
        keys ? "S+" : "D", keys ? "18" : "0", "打/秒", keys ? "100%" : "0%", String(keys), "打",
      ]));
      expect(preview.alt).toContain(heading);
      expect(words.join("")).not.toMatch(/位|WPM|日本|グアム|ベスト|メモ|達成/);
      const score = fills[words.indexOf("pt") - 1];
      const count = fills[words.lastIndexOf("問") - 1];
      const map = topic === "world";
      expect(score.text).toBe(data.result.score.toLocaleString());
      expect(count.text).toBe(keys ? "127" : "0");
      expect(score.y < 500).toBe(!map);
      expect(fills[words.indexOf("pt")].right).toBeLessThan(map ? 587 : 736);
      expect(fills[words.lastIndexOf("問")].right).toBeLessThan(map ? 1040 : 1018);
      for (const [i, field] of fills.entries()) {
        const overlaps = fills.slice(0, i).filter(other =>
          Math.abs(field.y - other.y) < (field.size + other.size) * .475 &&
          Math.min(field.right, other.right) - Math.max(field.x, other.x) > .1);
        expect(overlaps, field.text).toEqual([]);
      }
      for (const run of [score, count, fills[words.indexOf(CHALLENGES[topic].title)], fills[words.indexOf(keys ? "S+" : "D")]]) {
        expect(run.size * 360 / 1280).toBeGreaterThan(15);
      }
      expect(images[0].src).toBe("/apple-touch-icon.png");
      expect(images[1].box).toEqual(map ? [220, 179, 840, 366] : [28, 610, 646, 323]);
      const xml = decodeURIComponent(images[1].src);
      expect(xml).toContain('color="#176448"');
      expect(xml).toContain(map ? "1200 523" : topic === "quantum" ? "Re ψ(x)" : "mg");
      if (map) expect(preview.alt).toContain("累計 2 / 218問");
    });
  }
}

it("uses the displayed precision even when a single miss would otherwise round to 100%", async () => {
  const data = input("quantum", 5000, 1);
  data.maxCombo = 4079;
  await createResultImage(data, figure("quantum"));
  expect(fills.map(f => f.text)).toEqual(expect.arrayContaining(["99.98%", "83.33", "5000", "4079"]));
  expect(fills.find(f => f.text === "1")?.color).toBe("#b83b2a");
});

for (const method of ["roman", "kana"] as const) {
  it.each([
    { count: 217, pending: null, achieved: false },
    { count: 218, pending: "session", achieved: false },
    { count: 218, pending: "memory", achieved: false },
    { count: 218, pending: null, achieved: true },
  ] as const)(`world ${method} keeps the total separate from the tag at $count with pending=$pending`, async ({
    count, pending, achieved,
  }) => {
    const completed = new Set(Object.keys(places).slice(0, count));
    const record = { completed, pending: pending ? new Map([["日本", pending]]) : new Map() };
    const data = { ...input("world", 1080), method, record };
    const { alt, note } = await createResultImage(data, figure("world", record));
    const total = fills.filter(f => f.y === 577);
    expect(total.map(f => f.text)).toEqual(["累計", String(count), "/", "218", "問"]);
    expect(total.every(f => f.color === "#176448" && !f.rotation)).toBe(true);
    expect((total[0].x + total.at(-1)!.right) / 2).toBeCloseTo(640);
    expect(alt).toContain(`世界地図　累計 ${count} / 218問`);
    expect(alt).toContain("127問完走");
    expect(alt).not.toMatch(/保存/);
    expect(fills.map(f => f.text).join("")).not.toMatch(/保存/);
    expect(!!note).toBe(!!pending);
    const tags = fills.filter(f => f.text.includes("達成"));
    expect(tags).toHaveLength(achieved ? 1 : 0);
    expect(alt.match(/世界一周達成！/g) ?? []).toHaveLength(achieved ? 1 : 0);
    const outlines = strokes.filter(s => s.color === "#b83b2a");
    expect(outlines).toHaveLength(achieved ? 2 : 0);
    if (achieved) {
      expect(outlines[0].width).toBeGreaterThanOrEqual(5);
      expect(outlines[1].hole).toBeGreaterThan(0);
      const tag = tags[0];
      expect(tag).toMatchObject({ text: "世界一周達成！", color: "#b83b2a", weight: 900 });
      expect(tag.size).toBeGreaterThanOrEqual(50);
      expect(tag.rotation).toBeCloseTo(-4 * Math.PI / 180);
      expect(tag.x).toBeGreaterThan(0);
      expect(tag.right).toBeLessThan(total[0].x);
      expect(fills.find(f => f.text.startsWith("今回の記録"))?.rotation).toBe(0);
    }
  });
}

it("captures the map before another tab changes it and keeps unsaved counts outside the image", async () => {
  const completed = new Set(Object.keys(places));
  const pending = new Map([["日本", "session"], ["グアム", "memory"]] as const);
  const data = { ...input("world", 1080), record: { completed, pending } };
  const svg = figure("world", data.record);
  const job = createResultImage(data, svg);
  svg.replaceChildren();
  pending.clear();
  const first = await job;
  expect(first.note).toContain("1問はこのタブだけに仮保存");
  expect(first.note).toContain("1問は未保存");
  expect(first.alt).toContain("累計 218 / 218問");
  expect(first.alt).not.toContain("達成");
  expect(fills.map(f => f.text).join("")).not.toMatch(/達成|保存/);
  expect(decodeURIComponent(images[1].src)).toContain('<circle');
  const next = await createResultImage(data, figure("world", data.record));
  expect(next.alt).toContain("累計 218 / 218問。世界一周達成！");
  expect(next.note).toBe("");
  expect(fills.map(f => f.text)).toContain("世界一周達成！");
});

it("allows a score layout without an illustration, but never produces a missing world map", async () => {
  const course = CHALLENGES.quantum;
  const original = course.figure;
  try {
    delete course.figure;
    await createResultImage(input("quantum", 0), null);
    expect(images).toHaveLength(1);
    expect(fills.find(f => f.text === "最大連続")!.x).toBeLessThan(640);
  } finally {
    course.figure = original;
  }
  await expect(createResultImage(input("world", 0), null)).rejects.toThrow();
});

it("does not offer a blank download if the encoder fails", async () => {
  encode.mockImplementationOnce(callback => callback(null));
  await expect(createResultImage(input("physics", 0), figure("physics"))).rejects.toThrow();
});
