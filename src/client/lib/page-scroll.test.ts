// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { scrollWithinPage } from "./page-scroll";

function setup(reduced = false) {
  let y = 0;
  let now = 0;
  let id = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    frames.set(++id, fn);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (key: number) => frames.delete(key));
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduced && query === "(prefers-reduced-motion: reduce)" }));
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => y);
  vi.stubGlobal("scrollTo", ({ top }: ScrollToOptions) => { y = top!; });
  vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(3000);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(600);
  const target = document.body.appendChild(document.createElement("section"));
  target.style.scrollMarginTop = "64px";
  let position = 1564;
  target.getBoundingClientRect = () => new DOMRect(0, position - y, 800, 200);
  function advance(ms: number) {
    now += ms;
    const pending = [...frames.values()];
    frames.clear();
    for (const fn of pending) fn(now);
    return y;
  }
  return { target, advance, frames, move: (top: number) => { position = top; } };
}

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("ヘッダーが縮んでも240ミリ秒で見出しの余白に合わせ、上に戻るときも途中を通る", () => {
  const { target, advance, move, frames } = setup();
  scrollWithinPage(target);
  expect(advance(120)).toBe(750);
  move(1564 - 28);
  expect(advance(120)).toBe(1472);
  expect(frames.size).toBe(0);
  scrollWithinPage(null);
  expect(advance(120)).toBe(736);
  expect(advance(120)).toBe(0);
});

it.each(["wheel", "touchstart", "pointerdown", "keydown", "popstate", "pagehide"])(
  "%s でスクロールを中止し、元の操作を妨げない", event => {
    const { target, advance, frames } = setup();
    scrollWithinPage(target);
    const during = advance(80);
    expect(window.dispatchEvent(new Event(event, { cancelable: true }))).toBe(true);
    expect(frames.size).toBe(0);
    expect(advance(300)).toBe(during);
  },
);

it("移動をやり直すと直前の位置から始まり、移動先がなくなると止まる", () => {
  const { target, advance, frames } = setup();
  scrollWithinPage(target);
  const during = advance(90);
  scrollWithinPage(null);
  expect(frames.size).toBe(1);
  expect(advance(0)).toBe(during);
  expect(advance(120)).toBe(during / 2);
  scrollWithinPage(target);
  target.remove();
  expect(advance(240)).toBe(during / 2);
  expect(frames.size).toBe(0);
});

it("動きを減らす設定ではページ末尾まで即座に移動する", () => {
  const { target, move, frames } = setup(true);
  move(2990);
  scrollWithinPage(target);
  expect(window.scrollY).toBe(2400);
  expect(frames.size).toBe(0);
});
