// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import type { WordPackDetail } from "../../../shared/types";
import { App } from "../../App";
import { api } from "../../lib/api";
import { beginVisit } from "../../lib/traffic";

vi.mock("../../lib/traffic", () => ({ beginVisit: vi.fn() }));

function pack(id: string, title: string, display: string, reading: string): WordPackDetail {
  return {
    id: "preset-ja-" + id, title, description: "", visibility: "preset", roomId: null,
    isActive: true, wordCount: 2, createdAt: 0,
    words: [{ id, display, reading }, { id: "second", display: "次の問題", reading: "つぎのもんだい" }],
  };
}
const packs = [
  pack("academic", "論文・レポート", "本研究の目的は", "ほんけんきゅうのもくてきは"),
  pack("it-ai", "情報科学・AI", "人工知能", "じんこうちのう"),
  pack("daily", "日常", "朝", "あさ"),
];
const visit = vi.fn();
const toggle = '[aria-controls="demo-options"]';
const brand = "header a[href='/']";
let root: Root;
let host: HTMLDivElement;
let shortcutTop: number;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  // jsdom has no layout. Put the start/retry hint in view until the test scrolls.
  shortcutTop = 180;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.tagName === "KBD" ? new DOMRect(20, shortcutTop, 52, 24) : new DOMRect();
  });
  vi.spyOn(api, "getMe").mockResolvedValue({ user: null, googleEnabled: false });
  vi.spyOn(api, "getDemoPacks").mockResolvedValue({ packs });
  vi.mocked(beginVisit).mockReturnValue(visit);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  history.replaceState({}, "", "/");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

async function openHome(path = "/") {
  history.replaceState({}, "", path);
  await act(async () => root.render(createElement(App)));
}
function click(selector: string) {
  act(() => host.querySelector<HTMLElement>(selector)!.click());
}
function key(key: string, target: EventTarget = document.body) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(event); });
  return event;
}

it.each([false, true])("ヘッダーの使い方と目次を腕試し中だけ隠す（ログイン %s）", async signedIn => {
  if (signedIn) vi.mocked(api.getMe).mockResolvedValue({
    user: { id: "host", email: "host@example.org", name: "先生", plan: "free" }, googleEnabled: false,
  });
  await openHome();
  const guide = 'header nav a[href="#how-to"]';
  const link = host.querySelector(guide)!;
  expect(link.textContent).toContain("使い方");
  expect(link.nextElementSibling?.getAttribute("href")).toBe(signedIn ? "/dashboard" : "#room-guide");
  expect(host.querySelectorAll("#how-to")).toHaveLength(1);
  for (const control of [link, ...host.querySelectorAll("#how-to button")]) {
    for (const char of [" ", "Enter"]) expect(key(char, control).defaultPrevented).toBe(false);
  }
  click(".home-try");
  expect(host.querySelector(guide)).toBeNull();
  expect(host.querySelector("#how-to")).toBeNull();
  key("Escape");
  expect(host.querySelector(guide)).toBeTruthy();
  expect(host.querySelector("#how-to")).toBeTruthy();
  expect(visit).not.toHaveBeenCalled();
});

it("uses the daily pack, arms the same first word and records only actual starts and finishes", async () => {
  await openHome();
  expect(host.querySelector(".home-try")?.textContent).toContain("日常のことばで試す");
  expect(host.querySelector("#demo-requirements")?.textContent).toContain("パソコンか外付けキーボードで");
  click(toggle);
  expect(host.querySelector("#demo-options")?.textContent).toContain("asa");
  click(".home-try");
  expect(host.querySelector(".home-question, #room-guide, a[href='#room-guide'], .home-courses")).toBeNull();
  expect(host.querySelectorAll("h1")).toHaveLength(1);
  expect(host.querySelector("header nav")?.textContent).toBe("ログイン");
  expect(host.querySelector("header a[href*='register']")).toBeNull();
  expect(host.textContent).toContain("最初の1打で計測開始");
  expect(host.querySelector(".tracking-wider")?.textContent).toBe("asa");
  key(" ");
  act(() => { vi.advanceTimersByTime(65_000); });
  expect(visit).not.toHaveBeenCalled();
  for (const letter of "asa") key(letter);
  expect(host.textContent).toContain("次の問題");
  expect(visit.mock.calls).toEqual([["start"]]);
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(visit.mock.calls).toEqual([["start"], ["finish"]]);
  expect(host.textContent).toContain("もう一度打つ");
  expect(host.querySelectorAll("h1")).toHaveLength(1);
  expect(document.activeElement).toBe(host.querySelector("h1"));
  expect(document.activeElement?.textContent).toBe("腕試しの結果、60秒で1問、30点");
  for (const control of host.querySelectorAll('[aria-label="腕試しの記録票"] :is(a,button)')) {
    for (const char of [" ", "Enter"]) expect(key(char, control).defaultPrevented).toBe(false);
  }
  for (const init of [{ ctrlKey: true }, { isComposing: true }, { repeat: true }]) {
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init });
    act(() => { window.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
  }
  expect(host.textContent).toContain("もう一度打つ");
  key(" ");
  expect(host.textContent).toContain("最初の1打で計測開始");
  expect(host.querySelector(".tracking-wider")?.textContent).toBe("asa");
  expect(visit.mock.calls).toEqual([["start"], ["finish"]]);
  key("x");
  key("Escape");
  expect(visit.mock.calls).toEqual([["start"], ["finish"], ["start"]]);
  expect(host.querySelector(".home-try")?.textContent).toContain("日常のことばで試す");
  expect(beginVisit).toHaveBeenCalledTimes(1);
});

function getResultCard() {
  const result = host.querySelector('[aria-label="腕試しの記録票"]');
  assert(result, "腕試しの記録票を表示する");
  return result;
}

function expectResultLinkIcons(result: Element, signedIn = false) {
  const dashboard = new URL("/dashboard", location.href).href;
  const dashboardLabels = [];
  const page = location.href.split("#")[0];
  for (const link of result.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const isDashboard = link.origin === location.origin &&
      (link.pathname === "/dashboard" || link.pathname === "/dashboard/");
    if (!isDashboard && !link.href.startsWith(page + "#")) continue;
    if (link.href === dashboard) dashboardLabels.push(link.textContent);
    expect(link.matches(".page-link-icon"), link.href).toBe(false);
    expect(link.querySelectorAll(".page-link-icon"), link.href).toHaveLength(isDashboard ? 1 : 0);
  }
  if (signedIn) expect(dashboardLabels).toContainEqual(expect.stringContaining("管理画面を開く"));
}

it("links a signed-in player directly to the dashboard after the demo", async () => {
  vi.mocked(api.getMe).mockResolvedValue({
    user: { id: "host", email: "host@example.org", name: "先生", plan: "free" }, googleEnabled: false,
  });
  await openHome();
  click(".home-try");
  key("a");
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(host.textContent).toContain("もう一度打つ");
  expectResultLinkIcons(getResultCard(), true);
  expect(host.querySelector('a[href*="mode=register"]')).toBeNull();
  click(brand);
  expect(host.textContent).not.toContain("もう一度打つ");
  expect(host.querySelector(".home-question")).toBeTruthy();
});

it("leaves off-screen shortcuts alone and offers a new pack immediately after a run", async () => {
  await openHome();
  for (const y of [-60, -5, window.innerHeight - 10, window.innerHeight + 10]) {
    shortcutTop = y;
    for (const char of [" ", "Enter"]) expect(key(char).defaultPrevented).toBe(false);
  }
  click(".home-try");
  key("a");
  act(() => { vi.advanceTimersByTime(60_000); });
  for (const char of [" ", "Enter"]) expect(key(char).defaultPrevented).toBe(false);
  const result = getResultCard();
  const guide = result.querySelector('a[href="#room-guide"]');
  expect(guide).not.toBeNull();
  expectResultLinkIcons(result);
  const choose = Array.from(result.querySelectorAll("button")).find(button => button.textContent === "お題を選び直す");
  act(() => choose!.click());
  expect(host.querySelector(toggle)?.getAttribute("aria-expanded")).toBe("true");
  const buttons = host.querySelectorAll<HTMLButtonElement>('[aria-label="腕試しのお題"] button');
  expect(document.activeElement).toBe(buttons[0].parentElement);
  act(() => buttons[1].click());
  click(".home-try");
  expect(host.textContent).toContain("本研究の目的は");
  expect(visit.mock.calls).toEqual([["start"], ["finish"]]);
});

it("allows Space to start the current pack immediately after opening the chooser from results", async () => {
  await openHome();
  click(".home-try");
  key("a");
  act(() => { vi.advanceTimersByTime(60_000); });
  const choose = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "お題を選び直す")!;
  act(() => choose.click());
  const group = host.querySelector('[aria-label="腕試しのお題"]')!;
  expect(document.activeElement).toBe(group);
  key(" ", group);
  expect(host.textContent).toContain("最初の1打で計測開始");
  expect(host.querySelector(".tracking-wider")?.textContent).toBe("asa");
});

it("keeps both specialist packs accessible, respects focused controls and restores the last choice on Esc", async () => {
  await openHome("/demo");
  const tools = host.querySelector(".home-demo .practice-tools")!;
  expect(tools.closest("[hidden]")).toBeNull();
  expect(tools.querySelector("[aria-haspopup]")?.textContent).toBe("練習設定");
  expect(host.querySelector(toggle)?.textContent?.trim()).toBe("お題を選ぶ");
  for (const selector of [toggle, ".home-try", "a[href='/open/often']", ".practice-tools [aria-pressed]", ".practice-tools [aria-haspopup]"]) {
    for (const name of [" ", "Enter"]) expect(key(name, host.querySelector(selector)!).defaultPrevented).toBe(false);
  }
  click(toggle);
  const options = host.querySelector<HTMLElement>("#demo-options")!;
  const buttons = host.querySelectorAll<HTMLButtonElement>('[aria-label="腕試しのお題"] button');
  expect(Array.from(buttons, button => button.textContent)).toEqual(["日常", "論文・レポート", "情報科学・AI"]);
  for (const item of packs.slice(0, 2)) {
    const button = Array.from(buttons).find(b => b.textContent === item.title)!;
    act(() => button.click());
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(key("Enter", button).defaultPrevented).toBe(false);
    expect(key(" ", button).defaultPrevented).toBe(false);
    expect(options.hidden).toBe(false);
    expect(options.textContent).toContain(item.words[0].display);
    expect(host.querySelector(".home-try")?.textContent).toContain(item.title);
  }
  expect(options.querySelector(".practice-tools")).toBeNull();
  const dialog = host.querySelector(".home-demo dialog") as HTMLDialogElement;
  dialog.open = true;
  for (const name of [" ", "Enter", "Escape"]) expect(key(name).defaultPrevented).toBe(false);
  expect(host.querySelector(".home-try")).toBeTruthy();
  dialog.open = false;
  key(" ");
  expect(host.textContent).toContain("人工知能");
  key("Escape");
  expect(visit).not.toHaveBeenCalled();
  expect(host.querySelector(".home-try")?.textContent).toContain("情報科学・AI");
  expect(host.querySelector("a[href='#room-guide']")).toBeTruthy();
});

it("leaves courses and rooms available when the demo fails, and retries without a page reload", async () => {
  vi.mocked(api.getDemoPacks).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ packs: [] });
  await openHome();
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(host.querySelector("a[href='/open/often']")).toBeTruthy();
    expect(host.querySelector("#room-guide a[href='/live']")).toBeTruthy();
    await act(async () => host.querySelector<HTMLButtonElement>('[role="status"] button')!.click());
  }
  expect(host.querySelector(".home-try")?.textContent).toContain("日常のことばで試す");
  expect(beginVisit).toHaveBeenCalledTimes(1);
});

it("returns to the top after the in-page room shortcut without remounting the demo", async () => {
  await openHome("/#room-guide");
  click(brand);
  expect(location.hash).toBe("");
  expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
  expect(api.getDemoPacks).toHaveBeenCalledTimes(1);
});

it.each(["/", "/demo"])("the wordmark ends a run on %s without recording a finish or a new visit", async path => {
  await openHome(path);
  click(".home-try");
  key("a");
  click(brand);
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(host.querySelector(".home-question")).toBeTruthy();
  expect(host.querySelector("a[href='#room-guide']")).toBeTruthy();
  expect(location.pathname).toBe("/");
  expect(visit.mock.calls).toEqual([["start"]]);
  expect(beginVisit).toHaveBeenCalledTimes(1);
  expect(api.getDemoPacks).toHaveBeenCalledTimes(1);
});

it("links to login and explains guest participation on both login and registration", async () => {
  await openHome();
  const login = 'header nav a[href="/login"]';
  expect(host.querySelector(login)?.textContent).toBe("ログイン");
  click(login);
  const description = "ログインすると、ルームの作成やお題の編集、通知の設定ができます。大会の運営には申請と承認が必要です。通常のルームと一時ルームには登録せずに参加できます。";
  expect(host.querySelector('main form[action="/api/auth/login"]')).toBeTruthy();
  expect(host.querySelector("main p")?.textContent).toBe(description);
  click('header nav a[href="/login?mode=register"]');
  expect(host.querySelector('main form[action="/api/auth/register"]')).toBeTruthy();
  expect(host.querySelector("main p")?.textContent).toBe(description);
});

it("drops the focused demo on the way to login and restores the entire home page on return", async () => {
  await openHome();
  click(".home-try");
  key("a");
  click('header a[href="/login"]');
  expect(location.pathname).toBe("/login");
  expect(host.querySelector(".tracking-wider")).toBeNull();
  await act(async () => host.querySelector<HTMLAnchorElement>(brand)!.click());
  expect(location.pathname).toBe("/");
  expect(host.querySelector(".home-question")).toBeTruthy();
  expect(host.querySelector(".home-try")).toBeTruthy();
  expect(host.querySelector("#room-guide")).toBeTruthy();
  expect(visit.mock.calls).toEqual([["start"]]);
  expect(beginVisit).toHaveBeenCalledTimes(2);
});
