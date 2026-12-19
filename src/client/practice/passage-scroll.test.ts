import { afterEach, expect, it, vi } from "vitest";
import { passageScroller } from "./passage-scroll";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup(reduce = false) {
  const container = { scrollTop: 0, scrollHeight: 360, clientHeight: 144 } as HTMLElement;
  const pending = new Map<number, FrameRequestCallback>();
  let id = 0;
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("getComputedStyle", () => ({ lineHeight: "36px" }));
  vi.stubGlobal("matchMedia", () => ({ matches: reduce }));
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    pending.set(++id, fn);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (key: number) => pending.delete(key));
  function tick(ms: number) {
    now += ms;
    const callbacks = [...pending.values()];
    pending.clear();
    callbacks.forEach(fn => fn(now));
    return container.scrollTop;
  }
  return { ...passageScroller(container), tick, pending, container };
}

it.each(["normal", "0px"])("cancels movement until a valid line height is available (%s)", lineHeight => {
  const { follow, tick, pending } = setup();
  follow(72, true);
  const before = tick(100);
  vi.stubGlobal("getComputedStyle", () => ({ lineHeight }));
  follow(144, true);
  expect(tick(400)).toBe(before);
  expect(pending.size).toBe(0);
});

it("keeps one line above the phrase and follows a new line smoothly without restarting", () => {
  const { follow, tick, pending } = setup();
  follow(42, true);
  expect(pending.size).toBe(0);
  follow(78, true);
  expect(tick(170)).toBe(18);
  follow(78, true);
  expect(tick(170)).toBe(36);
  expect(pending.size).toBe(0);
});

it("retargets from the current position and cancels pending movement on manual scroll or reset", () => {
  const { follow, stop, tick, pending } = setup();
  follow(72, true);
  const mid = tick(120);
  follow(108, true);
  expect(tick(0)).toBe(mid);
  expect(tick(180)).toBe(72);
  follow(144, true);
  stop();
  expect(tick(400)).toBe(72);
  follow(144, true);
  tick(120);
  follow(0, false);
  expect(tick(400)).toBe(0);
  expect(pending.size).toBe(0);
});

it("honors reduced motion and stops at the bottom of the manuscript", () => {
  const { follow, tick, pending } = setup(true);
  follow(330, true);
  expect(tick(0)).toBe(216);
  expect(pending.size).toBe(0);
});

it("realigns the current phrase on reflow, cancels stale frames and cleans up listeners", () => {
  const { watch, follow, tick, pending, container } = setup();
  let resize!: () => void;
  const observe = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe = observe;
    disconnect = disconnect;
  });
  const fonts = new EventTarget();
  vi.stubGlobal("document", { fonts });
  let active = { offsetTop: 78 } as HTMLElement;
  const cleanup = watch(() => active);
  expect(observe).toHaveBeenCalledWith(container);
  follow(78, true);
  tick(100);
  active = { offsetTop: 186 } as HTMLElement;
  resize();
  expect(pending.size).toBe(0);
  expect(tick(400)).toBe(144);
  active = { offsetTop: 42 } as HTMLElement;
  fonts.dispatchEvent(new Event("loadingdone"));
  expect(container.scrollTop).toBe(0);
  follow(144, true);
  cleanup();
  active = { offsetTop: 186 } as HTMLElement;
  fonts.dispatchEvent(new Event("loadingdone"));
  expect(disconnect).toHaveBeenCalledOnce();
  expect(tick(400)).toBe(0);
});
