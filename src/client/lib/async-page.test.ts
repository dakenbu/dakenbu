// @vitest-environment jsdom
import { act, createElement, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { asyncPage } from "./async-page";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function lesson() {
  const mounted = vi.fn();
  function Lesson({ title }: { title: string }) {
    const [count, setCount] = useState(0);
    mounted();
    return createElement("button", { onClick: () => setCount(n => n + 1) }, title, count);
  }
  const module = { default: Lesson };
  let finish!: () => void;
  const load = vi.fn(() => new Promise<typeof module>(resolve => { finish = () => resolve(module); }));
  const page = asyncPage("基礎練習", load);
  return { ...page, load, mounted, finish: () => finish() };
}

it("shares the in-flight import with a click and renders the latest props without a timer", async () => {
  const page = lesson();
  page.intent.onFocus();
  const waiting = page.preload();
  const show = (title: string) => act(() => root.render(createElement(StrictMode, null, createElement(page.Page, { title }))));
  show("古い");
  show("新しい");
  expect(host.querySelector('[role="status"]')?.textContent).toContain("基礎練習を読み込み中");
  expect(page.load).toHaveBeenCalledTimes(1);
  expect(page.mounted).not.toHaveBeenCalled();
  await act(async () => { page.finish(); await waiting; });
  expect(host.textContent).toBe("新しい0");
  act(() => host.querySelector("button")!.click());
  show("再描画");
  expect(host.textContent).toBe("再描画1");
  expect(page.load).toHaveBeenCalledTimes(1);
});

it("never mounts a page that completed after leaving, and reuses its module synchronously", async () => {
  const page = lesson();
  act(() => root.render(createElement(page.Page, { title: "前のルーム" })));
  act(() => root.render(createElement("p", null, "自主練")));
  await act(async () => { page.finish(); });
  expect(host.textContent).toBe("自主練");
  expect(page.mounted).not.toHaveBeenCalled();
  expect(renderToStaticMarkup(createElement(page.Page, { title: "次のルーム" }))).toBe("<button>次のルーム0</button>");
  expect(page.load).toHaveBeenCalledTimes(1);
});

it("discards a failed hint, reports a failed visit, and retries only when requested", async () => {
  const page = lesson();
  page.load.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("stale chunk"));
  await page.preload();
  expect(page.load).toHaveBeenCalledTimes(1);
  await act(async () => root.render(createElement(page.Page, { title: "続き" })));
  expect(page.load).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("基礎練習を読み込めませんでした。");
  const [retry, reload] = host.querySelectorAll("button");
  expect(reload.textContent).toBe("ページを再読み込み");
  act(() => retry.click());
  expect(page.load).toHaveBeenCalledTimes(3);
  await act(async () => { page.finish(); });
  expect(host.textContent).toBe("続き0");
});

it("ignores touch hover and Data Saver hints without blocking a real visit", async () => {
  const page = lesson();
  act(() => root.render(createElement("a", { href: "/training", ...page.intent }, "開く")));
  const link = host.querySelector("a")!;
  link.dispatchEvent(new PointerEvent("pointerover", { pointerType: "touch", bubbles: true }));
  expect(page.load).not.toHaveBeenCalled();
  vi.stubGlobal("navigator", { connection: { saveData: true } });
  link.dispatchEvent(new PointerEvent("pointerover", { pointerType: "mouse", bubbles: true }));
  link.focus();
  expect(page.load).not.toHaveBeenCalled();
  act(() => root.render(createElement(page.Page, { title: "開始" })));
  expect(page.load).toHaveBeenCalledTimes(1);
  await act(async () => { page.finish(); });
  expect(host.textContent).toBe("開始0");
});

it.each([["pointerover", "mouse"], ["pointerdown", "touch"]])("warms on %s from %s without mounting", (type, pointerType) => {
  const page = lesson();
  act(() => root.render(createElement("a", { href: "/training", ...page.intent }, "開く")));
  host.querySelector("a")!.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerType }));
  expect(page.load).toHaveBeenCalledTimes(1);
  expect(page.mounted).not.toHaveBeenCalled();
});
