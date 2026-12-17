import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { physicalKey, shiftLegend } from "../../shared/training-keyboard";
import { KeyboardDiagram, keyHint } from "./KeyboardDiagram";
import { TrainingShare } from "./TrainingShare";
import TrainingPage from "./TrainingPage";

function setup() {
  const data = new Map<string, string>();
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    history: { state: null },
    localStorage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    },
  }));
  return data;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("room and private training", () => {
  it("shows the layout before the first Space", () => {
    setup();
    const solo = renderToStaticMarkup(createElement(TrainingPage, {}));
    expect(solo).toContain('type="range"');
    expect(solo).toContain('aria-label="キーボード配列"');
    expect(solo).toContain('aria-valuetext="日本語 JIS"');
    expect(solo).toContain("Shift + 2");
    expect(solo.indexOf("英語 US")).toBeLessThan(solo.indexOf("仮入部を始める"));
    expect(solo).not.toContain("初合格を");
  });

  it("uses the selected physical key, Shift and legend on both layouts", () => {
    for (const layout of ["jis", "us"] as const) {
      for (const value of ["+", "=", "!", "?", "%"]) {
        const key = physicalKey(value, layout);
        if (key.shift) expect(shiftLegend(key.key, layout)).toBe(value);
        const html = renderToStaticMarkup(createElement(KeyboardDiagram, { layout, active: value, keys: "x+1=2" }));
        expect(html).toMatch(new RegExp('class="lit"[^>]*>' + key.key + "</kbd>"));
        expect(html.includes(' held"')).toBe(key.shift);
        expect(keyHint(value, layout).includes("Shift")).toBe(key.shift);
      }
    }
    expect(shiftLegend("2", "jis")).toBe('"');
    expect(shiftLegend("2", "us")).toBe("@");
  });

  it("opens a manual X draft with a public training URL, independent of room and official X settings", () => {
    vi.stubEnv("VITE_X_ACCOUNT", "");
    vi.stubEnv("APP_URL", "https://public.example");
    vi.stubGlobal("location", new URL("https://private.example/r/lab/training?packId=secret"));
    const share = (examId: string, guided: boolean) =>
      renderToStaticMarkup(createElement(TrainingShare, { examId, guided }));
    expect(share("intro", true)).toBe("");
    expect(share("middle", true)).toBe("");
    for (const guided of [true, false]) {
      const html = share("test5", guided);
      expect(html).toContain('rel="noopener noreferrer"');
      const intent = new URL(html.match(/href="([^"]+)"/)![1]);
      expect(intent.origin + intent.pathname).toBe("https://x.com/intent/tweet");
      const text = intent.searchParams.get("text")!;
      expect(text).toContain("5級");
      expect(text).toContain(guided ? "ガイドあり" : "ガイドなし");
      expect(text).toContain("#打鍵部");
      expect(text).toContain("https://public.example/training");
      expect(text).not.toMatch(/private|secret|\/r\/|packId/);
    }
  });
});
