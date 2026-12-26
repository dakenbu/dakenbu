// @vitest-environment jsdom
import { StrictMode, act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TemporaryStart, { Registration } from "../live/TemporaryRoom";
import { api } from "./api";
import { navigate, useLocation } from "./router";
import { beginUsage, useRegistrationClicks, useUsage, type AdvanceUsage } from "./usage";

const code = "aZ01_fgh-123abcd";
const id = "7f1c9636-fcbb-4d43-91e8-9a99bc8fbc63";
const send = vi.fn(async (_path: string, _init: RequestInit) => Response.json({ id }, { status: 201 }));
const payloads = () => send.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubEnv("ANONYMOUS_USAGE", "1");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", send);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(document, "referrer", "get").mockReturnValue("https://t.co/never-send-me");
  window.history.replaceState({ x: 1 }, "", "/live?via=" + code + "&keep=true#note");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  send.mockClear();
  window.history.replaceState({}, "", "/");
});

it("sends only a fixed view and stage, removing the code and retaining unrelated state", async () => {
  const advance = beginUsage("live");
  expect(location.search + location.hash).toBe("?keep=true#note");
  expect(history.state).toEqual({ x: 1 });
  advance("created");
  advance("created");
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(payloads()).toEqual([{ event: "view", page: "live", device: "desktop", source: "x", via: code }, { event: "created", id }]);
  for (const [path, init] of send.mock.calls) {
    expect(path).toBe("/api/usage");
    expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer", mode: "same-origin",
      keepalive: true, redirect: "error", method: "POST" });
    expect(JSON.stringify(init)).not.toMatch(/never-send-me|keep=true|https|nickname|roomId/);
  }
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(id);
});

it.each(["via=bad", "via=" + code + "&via=" + code, "via=&via=" + code])("strips and ignores %s", query => {
  history.replaceState({}, "", "/live?" + query);
  beginUsage("live");
  expect(payloads()[0]).not.toHaveProperty("via");
  expect(location.search).toBe("");
});

it.each([{ doNotTrack: "1" }, { globalPrivacyControl: true }, { onLine: false }, { userAgent: "ExampleBot" }])(
  "suppresses views, clicks and stages with %j", async options => {
    vi.stubGlobal("navigator", options);
    beginUsage("live")("created");
    beginUsage("lesson")("start", "intro");
    expect(location.search).toBe("?keep=true");
    function Click() {
      const handler = useRegistrationClicks();
      return createElement("button", { onClick: () => handler("result") });
    }
    act(() => root.render(createElement(Click)));
    act(() => host.querySelector("button")!.click());
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
  });

it("keeps the action working when privacy settings cannot be read", async () => {
  const mark = beginUsage("live");
  vi.stubGlobal("navigator", { get doNotTrack() { throw new Error("blocked"); } });
  expect(() => mark("created")).not.toThrow();
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(send).toHaveBeenCalledTimes(1);
});

it("discards a stage reached during opt-out even if the view number arrives later", async () => {
  let finish!: (r: Response) => void;
  send.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const mark = beginUsage("live");
  const browser = { globalPrivacyControl: true };
  vi.stubGlobal("navigator", browser);
  mark("created");
  browser.globalPrivacyControl = false;
  mark("created");
  finish(Response.json({ id }, { status: 201 }));
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(send).toHaveBeenCalledTimes(1);
});

it("sends nothing in the default public build or on an invite, even with a well formed code", async () => {
  vi.stubEnv("ANONYMOUS_USAGE", "");
  beginUsage("endurance")("start", "all", 3);
  vi.stubEnv("ANONYMOUS_USAGE", "1");
  history.replaceState({}, "", "/live/" + "a".repeat(22) + "?via=" + code);
  beginUsage("live");
  expect(send).not.toHaveBeenCalled();
});

it("retains the first pack and minutes over a retry, with no duplicate stage or automatic retry", async () => {
  const use = beginUsage("endurance");
  use("start", "all", 3);
  use("start", "preset-ja-academic", 5);
  use("finish", "preset-ja-academic", 5);
  use("finish", "all", 10);
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
  expect(payloads().slice(1)).toEqual(["start", "finish"].map(event => ({ event, id, page: "endurance", item: "all", minutes: 3 })));
  send.mockRejectedValueOnce(new Error("offline"));
  beginUsage("passage")("finish", "test");
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(send).toHaveBeenCalledTimes(4);
});

it("waits for a successful creation after a timeout and counts one view through the retry", async () => {
  vi.useFakeTimers();
  const create = vi.spyOn(api, "temporary").mockImplementationOnce((_op, _data, signal) => new Promise((_, reject) => {
    signal?.addEventListener("abort", () => reject(new Error("timeout")));
  })).mockResolvedValueOnce({ id: "a".repeat(22), host: crypto.randomUUID(), guest: "b".repeat(32), expiresAt: Date.now() + 3_720_000, now: Date.now() });
  await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="一時ルームを作る"]')!.click());
  await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "招待方法へ")!.click());
  await act(async () => host.querySelector<HTMLInputElement>('[value="link"]')!.click());
  const button = host.querySelector<HTMLButtonElement>("button[aria-describedby=temporary-policy]")!;
  await act(async () => button.click());
  expect(button.disabled).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
  const check = [...host.querySelectorAll("button")].find(b => b.textContent === "作成結果を確認する")!;
  expect(check.disabled).toBe(false);
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  expect(payloads().map(v => v.event)).toEqual(["view"]);
  await act(async () => check.click());
  expect(create.mock.calls.map(c => c[0])).toEqual(["create", "recover"]);
  expect(create.mock.calls[1][1]).toEqual({ key: (create.mock.calls[0][1] as { key: string }).key });
  expect(location.pathname).toBe("/live/" + "a".repeat(22));
  expect(payloads().map(v => v.event)).toEqual(["view", "created"]);
  expect(payloads()[1]).toEqual({ event: "created", id });
});

it("remembers the creation before navigation and sends after issuance, without holding up the invite", async () => {
  let finish!: (r: Response) => void;
  send.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const mark = beginUsage("live");
  mark("created");
  history.replaceState({}, "", "/live/" + "b".repeat(22));
  expect(send).toHaveBeenCalledTimes(1);
  finish(Response.json({ id }, { status: 201 }));
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(payloads()[1]).toEqual({ event: "created", id });
});

it("counts the first visible lesson only once across StrictMode, a result, retries and refocusing", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  let mark!: AdvanceUsage;
  function Training({ lesson, ready }: { lesson: string; ready: boolean }) {
    mark = useUsage(lesson ? "lesson" : null, lesson, ready);
    return null;
  }
  function mount(lesson: string, ready = true) {
    act(() => root.render(createElement(StrictMode, null, createElement(Training, { lesson, ready }))));
  }
  mount("intro");
  expect(send).not.toHaveBeenCalled();
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  document.dispatchEvent(new Event("visibilitychange"));
  mark("start", "intro");
  mount("intro", false);
  mount("intro");
  mark("finish", "intro");
  mount("another");
  mount("");
  mount("another");
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(5));
  expect(payloads().map(d => d.event).sort()).toEqual(["finish", "start", "view", "view", "view"]);
});

it("does not count dashboard links or repeat the same CTA across rematches and does not expose the invite", async () => {
  history.replaceState({}, "", "/live/" + "a".repeat(22));
  function Room({ signedIn, visible, ended }: { signedIn: boolean; visible: boolean; ended: boolean }) {
    const clicked = useRegistrationClicks();
    return visible ? createElement(Registration, { signedIn, onRegister: () => clicked(ended ? "ended" : "result") }) : null;
  }
  function display(signedIn: boolean, visible: boolean, ended = false) {
    act(() => root.render(createElement(Room, { signedIn, visible, ended })));
    const a = host.querySelector("a");
    if (!a) return;
    expect(a.getAttribute("href")).toBe(signedIn ? "/dashboard" : "/login?mode=register");
    expect(a.querySelector('.page-link-icon[aria-hidden="true"]')).toBeTruthy();
    expect(a.textContent).toContain("新しいタブで開く");
    a.addEventListener("click", e => e.preventDefault());
    a.click();
    a.click();
  }
  display(true, true);
  expect(send).not.toHaveBeenCalled();
  display(false, true);
  display(false, false);
  display(false, true);
  display(false, true, true);
  expect(payloads()).toEqual([{ event: "click", placement: "result" }, { event: "click", placement: "ended" }]);
});

it("keeps the original referrer across a startup history event and same-page URL cleanup", () => {
  function Page() {
    useLocation();
    return null;
  }
  act(() => root.render(createElement(Page)));
  act(() => window.dispatchEvent(new PopStateEvent("popstate")));
  act(() => navigate("/live", { replace: true }));
  beginUsage("live");
  expect(payloads()[0]).toMatchObject({ source: "x" });
});

it("classifies an SPA transition as internal even with an external document referrer", () => {
  function Page() {
    const { pathname } = useLocation();
    useUsage(pathname === "/live" ? "live" : null);
    return null;
  }
  history.replaceState({}, "", "/");
  act(() => root.render(createElement(Page)));
  act(() => navigate("/live"));
  expect(payloads()[0]).toMatchObject({ source: "internal" });
});
