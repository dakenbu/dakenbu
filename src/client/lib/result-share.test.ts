// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, type MockInstance, vi } from "vitest";
import { CopyResult } from "../components/CopyResult";
import { ResultImageShare } from "../components/ResultImageShare";
import { ScoreResult } from "../components/ScoreResult";
import ChallengePage from "../pages/ChallengePage";
import { api } from "./api";
import { CHALLENGES, type ChallengeId } from "./challenges";
import * as clipboard from "./clipboard";
import { practiceResult, resultText } from "./practice";
import * as images from "./result-image";
import { prepareResultShare } from "./result-share";

const { result } = practiceResult({
  durationMs: 60000, correctKeys: 1080, missKeys: 0, completedWords: 127, maxCombo: 1080,
  missKeyCounts: {}, completedHints: [], wordLogs: [],
});
const input: images.ResultImageInput = {
  topic: "physics", method: "kana", result: { ...result, weeklyRank: 3, allTimeRank: 17 }, maxCombo: 1080, record: null,
};
const image = { png: new Blob(["png"], { type: "image/png" }), url: "data:image/png;base64,cG5n", alt: "今回", note: "" };
const write = vi.fn<(items: { data: Record<string, Blob> }[]) => Promise<void>>();
const share = vi.fn<(data: ShareData) => Promise<void>>();
const canShare = vi.fn<(data: ShareData) => boolean>();
const openX = vi.fn(() => null);
let root: Root;
let host: HTMLElement;
let generate: MockInstance<typeof images.createResultImage>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("APP_URL", "https://typing.example.org");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
  vi.stubGlobal("open", openX.mockReset());
  vi.stubGlobal("ClipboardItem", class { constructor(public data: Record<string, Blob>) {} });
  vi.stubGlobal("navigator", {
    clipboard: { write: write.mockReset().mockResolvedValue(undefined) },
    share: share.mockReset().mockResolvedValue(undefined),
    canShare: canShare.mockReset().mockReturnValue(true),
  });
  generate = vi.spyOn(images, "createResultImage").mockResolvedValue(image);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const button = (label: string) => [...host.querySelectorAll("button")].find(b => b.textContent === label)!;
const click = (label: string) => act(async () => button(label).click());
const copy = "画像をコピーしてXを開く";
const save = () => host.querySelector<HTMLAnchorElement>("a[download]")!;
const preview = () => host.querySelector<HTMLImageElement>("dialog img")!;
function render(data = input) {
  act(() => root.render(createElement(ResultImageShare, { ...data, figure: { current: null } })));
}
function mockDialog() {
  const dialog = host.querySelector("dialog")!;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => {
    dialog.open = false;
    dialog.dispatchEvent(new Event("close"));
  };
}

it.each(["world", "quantum", "physics"] as ChallengeId[])("uses only the public %s URL and unranked attempt", topic => {
  const course = CHALLENGES[topic];
  history.replaceState(null, "", "/open/wrong?extra=omit#omit");
  for (const method of ["roman", "kana"] as const) {
    const prepared = prepareResultShare({ ...input, topic, method,
      record: { completed: new Set(["日本"]), pending: new Map() } }, image.png);
    const text = new URL(prepared.intent).searchParams.get("text")!;
    expect(text).toBe(resultText(course.title, input.result, 60, {
      path: course.path, method: method === "roman" ? "ローマ字" : "かな",
    }));
    expect(text).toContain("#打鍵部\nhttps://typing.example.org" + course.path);
    expect(text).not.toMatch(/位|日本|omit|wrong/);
    expect(prepared.intent).toBe("https://x.com/intent/tweet?text=" + encodeURIComponent(text));
  }
});

it("previews locally, opens X only after a successful copy and offers the same manual intent", async () => {
  render();
  mockDialog();
  expect(generate).not.toHaveBeenCalled();
  await click("画像で共有");
  expect(preview().src).toBe(image.url);
  expect(save().href).toBe(preview().src);
  expect(host.textContent).toContain("⌘V または Ctrl+V");
  expect(write).not.toHaveBeenCalled();
  expect(share).not.toHaveBeenCalled();
  expect(openX).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  write.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
  await click(copy);
  expect(openX).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("画像を保存");
  expect(host.querySelector("a[target]")).toBeNull();
  let finish!: () => void;
  write.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  act(() => button(copy).click());
  expect(write.mock.calls[1][0][0].data["image/png"]).toBe(image.png);
  expect(openX).not.toHaveBeenCalled();
  expect(button("共有先を選ぶ").disabled).toBe(true);
  await act(async () => finish());
  const manual = host.querySelector<HTMLAnchorElement>("a[target]")!;
  expect(manual.textContent).toBe("Xを開く");
  expect(manual.rel).toBe("noopener noreferrer");
  expect(openX).toHaveBeenCalledExactlyOnceWith(manual.href, "_blank", "noopener,noreferrer");
  expect(generate).toHaveBeenCalledOnce();
});

it("passes the same PNG and post to the chooser and recovers from cancel and rejection", async () => {
  render();
  mockDialog();
  await click("画像で共有");
  share.mockRejectedValueOnce(new DOMException("cancel", "AbortError"))
    .mockRejectedValueOnce(new TypeError("unsupported"));
  await click("共有先を選ぶ");
  const { files, text } = share.mock.calls[0][0];
  expect(files).toHaveLength(1);
  expect(files![0]).toMatchObject({ name: save().download, type: "image/png", size: image.png.size });
  expect(text).toBe(new URL(prepareResultShare(input, image.png).intent).searchParams.get("text"));
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await click("共有先を選ぶ");
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("画像を保存");
  await click("共有先を選ぶ");
  expect(share.mock.calls[2][0].files![0]).toBe(files![0]);
  expect(save().href).toBe(image.url);
  expect(openX).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it("still offers download when clipboard access throws and canShare only understands text", async () => {
  Object.defineProperty(navigator, "clipboard", { get() { throw new Error("blocked"); } });
  canShare.mockImplementation(data => !!data.text);
  render();
  mockDialog();
  await click("画像で共有");
  expect(button(copy)).toBeUndefined();
  expect(button("共有先を選ぶ")).toBeUndefined();
  expect(save().href).toBe(image.url);
  expect(host.textContent).toContain("添付");
});

it("ignores a previous generation or copy completing after close, including after a reopen", async () => {
  let resolve!: (value: typeof image) => void;
  generate.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  render();
  mockDialog();
  await click("画像で共有");
  await click("閉じる");
  await click("画像で共有");
  await act(async () => resolve({ ...image, url: "stale" }));
  expect(save().href).toBe(image.url);
  let copied!: () => void;
  write.mockImplementationOnce(() => new Promise(done => { copied = done; }));
  act(() => button(copy).click());
  await click("閉じる");
  await click("画像で共有");
  await act(async () => copied());
  expect(openX).not.toHaveBeenCalled();
  expect(host.querySelector("a[target]")).toBeNull();
});

it("keeps a preview across progress changes, regenerates on reopen and retries failures", async () => {
  generate.mockRejectedValueOnce(new Error("canvas"))
    .mockResolvedValueOnce({ ...image, note: "1問は未保存" });
  render({ ...input, topic: "world", record: { completed: new Set(["日本"]), pending: new Map([["日本", "memory"]]) } });
  mockDialog();
  await click("画像で共有");
  expect(save()).toBeNull();
  await click("もう一度作る");
  render({ ...input, topic: "world", record: { completed: new Set(["日本", "グアム"]), pending: new Map() } });
  expect(host.textContent).toContain("1問は未保存");
  expect(generate).toHaveBeenCalledTimes(2);
  await click("閉じる");
  await click("画像で共有");
  expect(host.textContent).not.toContain("未保存");
  expect(generate.mock.calls[2][0].record!.completed.size).toBe(2);
});

it.each([
  { rankingHref: "/r/test/ranking", label: "今週の番付を見る", href: "/r/test/ranking" },
  { rankingHref: undefined, label: "ルームを作る", href: "/login?mode=register" },
])("keeps $label as an underlined link after retry", ({ rankingHref, label, href }) => {
  act(() => root.render(createElement(ScoreResult, {
    packTitle: "練習", result, missKeyCounts: {}, isDemo: !rankingHref, rankingHref, onRetry: vi.fn(),
  })));
  const retry = button("もう一度打つ");
  expect(retry.matches(".btn-keycap")).toBe(true);
  const link = retry.nextElementSibling!;
  expect(link.matches("a.action-link")).toBe(true);
  expect(link.getAttribute("href")).toBe(href);
  expect(link.querySelector(":scope > span")?.textContent).toBe(label);
});

it.each([true, false])("keeps partial sharing underlined (online=%s)", online => {
  act(() => root.render(createElement(CopyResult, {
    text: "記録", online, imageShare: online ? null : createElement(ResultImageShare, { ...input, figure: { current: null } }),
  })));
  const actions = [...host.querySelectorAll("a, button")];
  expect(actions.map(el => el.textContent)).toEqual(online ? ["Xで共有", "結果をコピー"] : ["結果をコピー"]);
  expect(actions.every(el => el.matches(".action-link"))).toBe(true);
  expect(actions.every(el => el.parentElement === host)).toBe(true);
  expect(button("結果をコピー").querySelector('[aria-live="polite"]')?.textContent).toBe("結果をコピー");
});

async function finishAttempt(standaloneIcon?: string) {
  vi.useFakeTimers();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(api, "startOpenSession").mockImplementation(async (_, start) => ({
    ...start, sessionId: "test", startedAt: Date.now(), seed: 123,
  }));
  await act(async () => root.render(createElement(ChallengePage, { topic: "physics", standaloneIcon })));
  await act(async () => host.querySelector<HTMLButtonElement>(".exercise-start")!.click());
  act(() => { vi.advanceTimersByTime(3000); });
  await act(async () => {
    const key = host.querySelector(".prompt-cursor")!.textContent!;
    window.dispatchEvent(new KeyboardEvent("keydown", { key }));
    vi.advanceTimersByTime(60000);
  });
}

it.each([false, true])("groups partial scorecard shares before and after copying (online=%s)", async online => {
  if (online) {
    act(() => root.render(createElement(ScoreResult, {
      packTitle: "練習", result, missKeyCounts: {}, isDemo: true, onRetry: vi.fn(),
      practiceAction: createElement(CopyResult, { text: "記録", online, inScorecard: true, imageShare: null }),
    })));
  } else {
    await finishAttempt("/icon.png");
  }
  const row = button("もう一度打つ").parentElement!;
  const group = row.querySelector(':scope > .result-share-links[role="group"][aria-label="結果の共有"]');
  expect(group).not.toBeNull();
  const checkShares = (label: string) => {
    const links = [...row.querySelectorAll(".action-link")];
    expect(links.map(el => el.textContent)).toEqual(online ? ["Xで共有", label] : [label]);
    expect(links.every(el => el.parentElement === group)).toBe(true);
    expect(button(label).querySelector(':scope > span > svg[aria-hidden="true"]')).not.toBeNull();
    expect(button(label).querySelector('[aria-live="polite"]')?.textContent).toBe(label);
  };
  checkShares("結果をコピー");
  vi.spyOn(clipboard, "copyToClipboard").mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await click("結果をコピー");
  expect(row.querySelector(":scope > .result-share-links + label.w-full > textarea")).not.toBeNull();
  await click("結果をコピー");
  expect(row.querySelector("textarea")).toBeNull();
  checkShares("コピーしました");
});

it("keeps the three shares underlined while submitting and awaiting confirmation", async () => {
  localStorage.setItem("dakenbu_open_nickname", "記録用");
  let disconnect!: () => void;
  vi.spyOn(api, "submitOpenScore").mockImplementationOnce(() => new Promise((_, reject) => {
    disconnect = () => reject(new TypeError("offline"));
  }));
  await finishAttempt();
  const checkShares = () => {
    expect(button("もう一度打つ")).toBeUndefined();
    const links = host.querySelectorAll('[aria-label="結果の共有"] > .action-link');
    expect([...links].map(el => el.textContent)).toEqual(["Xで共有", "画像で共有", "結果をコピー"]);
  };
  await click("番付に登録");
  expect(button("登録中…").disabled).toBe(true);
  checkShares();
  await act(async () => disconnect());
  expect(button("同じ内容で再送").disabled).toBe(false);
  checkShares();
});

it("uses the actual online scorecard, preserving the form, both existing actions and the current attempt", async () => {
  const register = vi.spyOn(api, "submitOpenScore");
  await finishAttempt();
  const card = host.querySelector(".challenge-result")!;
  const group = button("もう一度打つ").parentElement!.querySelector('[role="group"][aria-label="結果の共有"]')!;
  const labels = ["Xで共有", "画像で共有", "結果をコピー"];
  const shares = [...card.querySelectorAll("a, button")]
    .filter(el => !el.closest("dialog") && labels.includes(el.textContent!));
  expect(shares.map(el => el.textContent)).toEqual(labels);
  expect(shares.every(el => el.parentElement === group)).toBe(true);
  expect(card.querySelector("h2")!.parentElement!.contains(group)).toBe(false);
  const field = host.querySelector<HTMLInputElement>(".open-register-input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "記録用");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  mockDialog();
  await click("画像で共有");
  expect(generate.mock.calls[0][0]).toMatchObject({ topic: "physics", method: "roman", maxCombo: 1, result: { score: 10 } });
  expect(generate.mock.calls[0][1]).toBe(host.querySelector(".physics-figure"));
  await click("閉じる");
  expect(host.querySelector(".open-register-input")).toBe(field);
  expect(field.value).toBe("記録用");
  await click("もう一度打つ");
  await click("かな入力（JIS）");
  await act(async () => host.querySelector<HTMLButtonElement>(".exercise-start")!.click());
  act(() => { vi.advanceTimersByTime(3000); });
  act(() => { vi.advanceTimersByTime(60000); });
  mockDialog();
  await click("画像で共有");
  expect(generate.mock.calls[1][0]).toMatchObject({ topic: "physics", method: "kana", maxCombo: 0, result: { score: 0 } });
  expect(register).not.toHaveBeenCalled();
});
