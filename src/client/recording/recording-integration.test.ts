// @vitest-environment jsdom
/// <reference types="vitest/jsdom" />
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { kanaLayout } from "../../shared/kana-layout";
import { api, ApiError } from "../lib/api";
import { CHALLENGE_WORDS } from "../lib/physics-words";
import { navigate } from "../lib/router";
import { soundEngine } from "../lib/sound";
import * as queue from "../lib/typing-queue";
import ChallengePage from "../pages/ChallengePage";
import PrivacyPage from "../pages/PrivacyPage";
import OvertimePractice from "../practice/OvertimePractice";
import { readOvertime } from "../practice/overtime-storage";
import { RecordingCanvas } from "./canvas";

// Keep the real session, React pages and clocks. Supply browser events and
// the outcome of a frame check without opening a display or an audio device.
class Track extends EventTarget {
  constructor(readonly kind = "video", public surface = "browser") { super(); }
  readyState = "live";
  getSettings() { return { displaySurface: this.surface }; }
  stop = vi.fn(() => { this.readyState = "ended"; });
}
class Stream extends EventTarget {
  active = true;
  constructor(readonly tracks: Track[]) { super(); }
  getTracks() { return this.tracks; }
  getVideoTracks() { return this.tracks.filter(track => track.kind === "video"); }
  addTrack(track: Track) { this.tracks.push(track); }
}
class Recorder {
  static isTypeSupported = () => true;
  mimeType = "video/webm";
  state = "inactive";
  onstop?: () => void;
  onerror?: () => void;
  ondataavailable?: (e: { data: Blob }) => void;
  constructor() { recorders.push(this); }
  start() { this.state = "recording"; }
  stop = vi.fn(() => { this.state = "inactive"; });
  finish() {
    this.ondataavailable?.({ data: new Blob(["movie"], { type: this.mimeType }) });
    this.onstop?.();
  }
}
const recorders: Recorder[] = [];
const display = vi.fn<() => Promise<Stream>>();
const sound = { resume: vi.fn(async () => {}), activate: vi.fn(),
  prepare: vi.fn(async () => ({ track: new Track("audio") as unknown as MediaStreamTrack, disconnect: vi.fn() })) };
const revoke = vi.fn();
const sample = { id: "test", display: "最初のお題", reading: "あ".repeat(15) };
let source: Track;
let frame: (() => Promise<void>) | undefined;
let valid: boolean;
let root: Root;
let host: HTMLElement;
let beforeModal: (() => void) | undefined;

const localUrl = location.href;
function openBeta(path: string) {
  const official = "https://dakenbu.com";
  vi.stubEnv("DEV", false);
  vi.stubEnv("MODE", "production");
  vi.stubEnv("APP_URL", official);
  jsdom.reconfigure({ url: official + path });
  Object.assign(navigator, {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15",
    vendor: "Apple Computer, Inc.", platform: "MacIntel",
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("DEV", true);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
  vi.stubGlobal("navigator", { userAgent: "Macintosh", maxTouchPoints: 0, mediaDevices: { getDisplayMedia: display } });
  vi.stubGlobal("MediaStream", Stream);
  vi.stubGlobal("MediaRecorder", Recorder);
  vi.stubGlobal("Worker", class { postMessage() {} terminate() {} });
  vi.stubGlobal("VideoFrame", class { close() {} });
  vi.stubGlobal("ImageBitmap", class { close() {} });
  vi.stubGlobal("OffscreenCanvas", class { getContext() {} transferToImageBitmap() {} });
  vi.stubGlobal("OffscreenCanvasRenderingContext2D", class { drawImage() {} getImageData() {} putImageData() {} });
  vi.stubGlobal("AudioContext", { prototype: { resume() {}, createMediaStreamDestination() {} } });
  vi.stubGlobal("URL", class extends URL { static createObjectURL = () => "blob:movie"; static revokeObjectURL = revoke; });
  source = new Track();
  display.mockResolvedValue(new Stream([source]));
  valid = true;
  Object.assign(HTMLVideoElement.prototype, {
    requestVideoFrameCallback(callback: () => Promise<void>) { frame = callback; return 1; },
    cancelVideoFrameCallback() { frame = undefined; },
  });
  Object.assign(HTMLCanvasElement.prototype, { captureStream: () => new Stream([new Track()]) });
  // jsdom does not return focus to the previous control on dialog.close().
  const openers = new WeakMap<HTMLDialogElement, HTMLElement>();
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      beforeModal?.();
      if (document.activeElement instanceof HTMLElement) openers.set(this, document.activeElement);
      this.open = true;
      this.querySelector("button")?.focus();
    },
    close(this: HTMLDialogElement) { this.open = false; openers.get(this)?.focus(); },
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(RecordingCanvas.prototype, "draw").mockImplementation(async () => valid);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.spyOn(soundEngine, "preload").mockImplementation(() => {});
  vi.spyOn(soundEngine, "prepare").mockResolvedValue();
  vi.spyOn(soundEngine, "playStartKey").mockImplementation(() => {});
  vi.spyOn(soundEngine, "press").mockImplementation(() => {});
  vi.spyOn(soundEngine, "createRecordingSound").mockReturnValue(sound);
  vi.spyOn(queue, "shuffle").mockReturnValue([sample]);
  vi.spyOn(api, "startOpenSession").mockImplementation(async (_, request) =>
    ({ ...request, sessionId: "one", seed: 123, startedAt: Date.now() }));
  vi.spyOn(api, "getOpenRanking").mockRejectedValue(new Error("offline"));
  window.history.replaceState({}, "", "/?recording=1");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  beforeModal = frame = undefined;
  recorders.length = 0;
  for (const name of ["requestVideoFrameCallback", "cancelVideoFrameCallback"]) Reflect.deleteProperty(HTMLVideoElement.prototype, name);
  for (const name of ["showModal", "close"]) Reflect.deleteProperty(HTMLDialogElement.prototype, name);
  Reflect.deleteProperty(HTMLCanvasElement.prototype, "captureStream");
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  sessionStorage.clear();
  localStorage.clear();
  jsdom.reconfigure({ url: localUrl });
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

type Page = "quantum" | "physics" | "overtime";
const mount = (page: Page | "world", standaloneIcon?: string) => act(async () => {
  const app = page === "overtime" ? createElement(OvertimePractice) : createElement(ChallengePage, { topic: page, standaloneIcon });
  root.render(createElement(StrictMode, null, app));
});
const get = (selector: string) => host.querySelector<HTMLElement>(selector)!;
const button = (text: string) => [...host.querySelectorAll("button")].find(b => b.textContent === text || b.ariaLabel === text)!;
const click = (text: string) => act(async () => button(text).click());
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
function press(key: string, code: string, target: Element = document.activeElement!, shiftKey = false) {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, code, shiftKey });
  Object.defineProperty(e, "timeStamp", { value: performance.now() });
  act(() => { target.dispatchEvent(e); });
  return e;
}
function deferStart(outcome: "success" | "offline" | "revision" = "success", sessionId = "ok") {
  let respond!: () => void;
  vi.mocked(api.startOpenSession).mockImplementationOnce((_, request) => new Promise((resolve, reject) => {
    respond = () => outcome === "success" ? resolve({ ...request, sessionId, seed: 123, startedAt: Date.now() })
      : reject(outcome === "offline" ? new Error() : new ApiError("更新", 409, "revision_mismatch"));
  }));
  return () => act(async () => respond());
}
function moveWithinPage(change: "same" | "query" | "hash") {
  if (change !== "same") window.history.replaceState({}, "", change === "query" ? location.pathname : "#before");
  const { href } = location;
  const length = history.length;
  const event = new PopStateEvent("popstate", { cancelable: true });
  act(() => { window.dispatchEvent(event); });
  if (change === "hash") act(() => { window.dispatchEvent(new HashChangeEvent("hashchange")); });
  expect(event.defaultPrevented).toBe(false);
  expect(location.href).toBe(href);
  expect(history.length).toBe(length);
}
function typeKeys(count: number) {
  // Follow the guide across the shuffle without directing events at the board.
  for (let i = 0; i < count; i++) {
    const key = get(".prompt-cursor").textContent!;
    if (get("[data-kana-board]")) {
      const [code, , shifted] = kanaLayout.find(([, plain, shifted]) => key === plain || key === shifted)!;
      press("?", code, document.activeElement!, key === shifted);
    } else press(key, "Key" + key.toUpperCase());
  }
}
async function finishWithTenKeys(overtime = false) {
  typeKeys(10);
  await advance(overtime ? 30_000 : 60_000);
  expect(host.textContent).toContain(overtime ? "正打10打ミス0回" : "正打 ／ ミス10/0");
  expect(api.startOpenSession).toHaveBeenCalledTimes(overtime ? 0 : 1);
}
const confirm = "この範囲で録画してスタート";
const agree = "同意して共有範囲を選ぶ";
async function preview(audio = false) {
  await click("録画してスタート");
  const checkbox = get(".recording-consent input") as HTMLInputElement;
  expect(checkbox.checked).toBe(false);
  if (audio) act(() => checkbox.click());
  await click(agree);
  expect(button(confirm).disabled).toBe(true);
  await act(async () => frame!());
}
async function startRecording(audio = false) {
  await preview(audio);
  await click(confirm);
  await act(() => frame!());
  expect(host.textContent).toContain("● 録画中");
  setInterval(() => frame?.(), 500);
}

it.each([
  ["quantum", "/open/quantum"], ["physics", "/open/often"], ["overtime", "/practice/overtime"],
] as const)("公式の %s では録画を選べるが、通常開始では共有しない", async (page, path) => {
  openBeta(path + "?from=home&recording=1");
  await mount(page);
  expect(button("録画してスタート").disabled).toBe(false);
  await act(async () => get(".exercise-start").click());
  expect(get(".start-countdown")).toBeTruthy();
  expect(display).not.toHaveBeenCalled();
  expect(recorders).toHaveLength(0);
});

it.each([
  ["指定なし", "/open/quantum"], ["重複", "/open/quantum?recording=1&recording=1"],
  ["別ブラウザ", "/open/quantum?recording=1"], ["単体HTML", "/open/quantum?recording=1"],
  ["対象外のコース", "/open/world?recording=1"],
] as const)("%s なら通常の開始だけを出す", async (kind, path) => {
  openBeta(path);
  if (kind === "別ブラウザ") Object.assign(navigator, { vendor: "Google Inc." });
  await mount(kind === "対象外のコース" ? "world" : "quantum", kind === "単体HTML" ? "data:," : undefined);
  if (kind === "対象外のコース") await act(async () => vi.dynamicImportSettled());
  expect(button("録画してスタート")).toBeUndefined();
  await act(async () => get(".exercise-start").click());
  expect(get(".start-countdown")).toBeTruthy();
  expect(get(".recording-stage")).toBeNull();
  expect(display).not.toHaveBeenCalled();
});

it("公式の録画βで共有元の選択を取り消しても通常開始できる", async () => {
  openBeta("/open/quantum?recording=1");
  await mount("quantum");
  await click("録画してスタート");
  expect(display).not.toHaveBeenCalled();
  display.mockRejectedValueOnce(new DOMException("", "NotAllowedError"));
  await click(agree);
  await act(async () => get(".exercise-start").click());
  expect(get(".start-countdown")).toBeTruthy();
  expect(display).toHaveBeenCalledOnce();
  expect(recorders).toHaveLength(0);
});

it("公式の録画βで同意前に指定が消えたら共有を求めず通常開始に戻る", async () => {
  openBeta("/open/quantum?recording=1");
  await mount("quantum");
  await click("録画してスタート");
  history.replaceState({}, "", location.pathname);
  await click(agree);
  expect(display).not.toHaveBeenCalled();
  expect(recorders).toHaveLength(0);
  expect(button("録画してスタート")).toBeUndefined();
  expect(get(".exercise-start:enabled")).toBeTruthy();
});

it.each(["", "?recording=1", "?recording=1&recording=0"])("公式のプライバシー説明も録画の条件に従う（%s）", async query => {
  openBeta("/privacy" + query);
  await act(async () => root.render(createElement(PrivacyPage)));
  if (query === "?recording=1") expect(host.textContent).toContain("練習画面の録画（β版）");
  else expect(host.textContent).not.toContain("練習画面の録画");
  expect(display).not.toHaveBeenCalled();
});

for (const page of ["quantum", "physics", "overtime"] as const) {
  it(`${page} で録画時間と音の種類を練習に合わせ、取消後も同意までは共有しない`, async () => {
    await mount(page);
    for (let attempt = 0; attempt < 2; attempt++) {
      await click("録画してスタート");
      const dialog = get("dialog.recording-consent[open]");
      const time = dialog.querySelector("header")!.textContent!;
      if (page === "overtime") {
        expect(time).toMatch(/カウントダウンを含めて最長3分.*練習は続けられます/);
        expect(dialog.textContent).not.toContain("60秒");
        expect(dialog.querySelector("label")!.textContent).toContain("延長");
      } else {
        expect(time).toMatch(/3秒のカウントダウン.*60秒の練習/);
        expect(dialog.textContent).not.toMatch(/3分|延長/);
      }
      expect((dialog.querySelector("input") as HTMLInputElement).checked).toBe(false);
      await click("キャンセル");
      expect(get("dialog[open]")).toBeNull();
      expect(display).not.toHaveBeenCalled();
      expect(recorders).toHaveLength(0);
    }
  });

  it.each(["roman", "kana"])(`${page} の %s で同じ入力先を保ち、確定直後に結果の画面から保存を要求できる`, async method => {
    await mount(page);
    const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const kana = method === "kana";
    if (kana) await click("かな入力（JIS）");
    const field = get(".prompt input");
    const first = page === "overtime" ? sample : CHALLENGE_WORDS[page][0];
    await startRecording();
    expect(display).toHaveBeenCalledExactlyOnceWith({
      video: {
        width: { ideal: Math.max(window.innerWidth, window.outerWidth ?? 0) * 2 },
        height: { ideal: Math.max(window.innerHeight, window.outerHeight ?? 0) * 2 },
      },
      audio: false, selfBrowserSurface: "include",
    });
    expect(soundEngine.createRecordingSound).not.toHaveBeenCalled();
    expect(api.startOpenSession).toHaveBeenCalledTimes(page === "overtime" ? 0 : 1);
    expect(host.textContent).not.toContain(first.display);
    const input = kana ? get("[data-kana-board]") : field;
    expect(document.activeElement).toBe(input);
    press("x", "KeyX");
    await advance(3000);
    expect(get(".prompt input")).toBe(field);
    expect(document.activeElement).toBe(input);
    expect(get(".prompt-japanese").textContent).toBe(first.display);
    expect(get(".prompt-done").textContent).toBe("");
    if (page === "overtime") {
      for (let i = 0; i < 15; i++) press("a", kana ? "Digit3" : "KeyA");
      await advance(30_000);
      expect(get(".overtime-clock b").textContent).toBe("2.0");
      expect(recorders[0].stop).not.toHaveBeenCalled();
      await advance(2000);
      expect(host.textContent).toContain("正打15打ミス0回");
    } else {
      if (kana) press("?", page === "quantum" ? "KeyF" : "KeyJ");
      else press(page === "quantum" ? "h" : "m", page === "quantum" ? "KeyH" : "KeyM");
      await advance(60_000);
      expect(get("#open-nickname-input")).toBeTruthy();
    }
    expect(get(".recording-markers")).toBeNull();
    expect(source.stop).toHaveBeenCalledOnce();
    expect(recorders[0].stop).toHaveBeenCalledOnce();
    expect(host.textContent).toContain("動画を確定しています");
    expect(button("動画を破棄")).toBeTruthy();
    expect(button("動画をダウンロード")).toBeUndefined();
    act(() => recorders[0].finish());
    expect(host.textContent).not.toContain("途中まで");
    expect(get("video")).toBeNull();
    const result = get(".recording-result");
    expect(result.textContent).not.toMatch(/再生|編集/);
    expect([...result.querySelectorAll("button")].map(b => b.textContent)).toEqual(["動画をダウンロード", "動画を破棄"]);
    expect(button("動画をダウンロード").disabled).toBe(false);
    expect(save).not.toHaveBeenCalled();
    await click("動画をダウンロード");
    expect(result.textContent).toContain("保存先を確認してください");
    expect(result.textContent).not.toContain("保存しました");
    await click("動画をダウンロード");
    expect(save).toHaveBeenCalledTimes(2);
    expect(revoke).not.toHaveBeenCalled();
    await click("動画を破棄");
    expect(get(".recording-result, video")).toBeNull();
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:movie");
    expect(get(page === "overtime" ? ".overtime-result" : "#open-nickname-input")).toBeTruthy();
  });
}

it("同意前は共有せず、確認中のキーで開始しない。共有元と最新の見本を確認し、取消で元のボタンに戻る", async () => {
  await mount("quantum");
  const start = get(".exercise-start");
  vi.spyOn(get(".exercise-start kbd"), "getBoundingClientRect").mockReturnValue(new DOMRect(10, 100, 24, 16));
  await click("録画してスタート");
  expect(display).not.toHaveBeenCalled();
  expect(get("dialog[open]").textContent).toContain("96 MiB");
  press(" ", "Space", document.body);
  press("Enter", "Enter", button(agree));
  act(() => { get("dialog[open]").dispatchEvent(new Event("cancel", { cancelable: true })); });
  expect(document.activeElement).toBe(button("録画してスタート"));
  expect(get(".exercise-start")).toBe(start);
  source.surface = "";
  await preview();
  expect(get("video")).toBeNull();
  expect(get(".recording-frame canvas")).toBeNull();
  expect(get(".recording-frame").textContent).toContain("ここにお題が出ます");
  expect(get(".prompt-japanese, .prompt-guide, .prompt-reading, .next-prompt")).toBeNull();
  expect(button(confirm).disabled).toBe(true);
  act(() => get(".recording-panel input").click());
  expect(button(confirm).disabled).toBe(false);
  const canvas = get("canvas");
  await act(() => frame!());
  expect(get("canvas")).toBe(canvas);
  valid = false;
  await act(() => frame!());
  expect(get("canvas")).toBeNull();
  expect(button(confirm).disabled).toBe(true);
  valid = true;
  await act(() => frame!());
  expect(get("canvas")).toBe(canvas);
  press("Enter", "Enter", document.body);
  press(" ", "Space", button(confirm));
  press("Escape", "Escape");
  expect(api.startOpenSession).not.toHaveBeenCalled();
  expect(source.stop).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(button("録画してスタート"));
  await act(async () => get(".exercise-start").click());
  expect(api.startOpenSession).toHaveBeenCalledOnce();
  expect(get(".recording-stage")).toBeNull();
  expect(display).toHaveBeenCalledOnce();
});

it("四隅の再検出後に本人の確認で一度だけ開始し、録画終了後に映像が戻っても練習だけ続ける", async () => {
  await mount("quantum");
  await preview();
  valid = false;
  await act(() => frame!());
  expect(button(confirm).disabled).toBe(true);
  valid = true;
  await act(() => frame!());
  expect(button(confirm).disabled).toBe(false);
  expect(api.startOpenSession).not.toHaveBeenCalled();
  await click(confirm);
  expect(api.startOpenSession).toHaveBeenCalledOnce();
  await act(() => frame!());
  expect(host.textContent).toContain("● 録画中");
  valid = false;
  await act(() => frame!());
  const lateFrame = frame!;
  await advance(1000);
  expect(get(".recording-panel").textContent).toContain("四隅を1秒間確認できなかった");
  expect(source.stop).toHaveBeenCalledOnce();
  expect(recorders[0].stop).toHaveBeenCalledOnce();
  valid = true;
  await act(() => lateFrame());
  act(() => recorders[0].finish());
  await advance(2000);
  await finishWithTenKeys();
  expect(recorders).toHaveLength(1);
  expect(recorders[0].state).toBe("inactive");
  expect(display).toHaveBeenCalledOnce();
  expect(get(".recording-result").textContent).toContain("途中まで");
});

it.each(["success", "offline", "revision"] as const)("公開コースの受付中に共有が切れても、受付結果を一度だけ反映する（%s）", async outcome => {
  const respond = deferStart(outcome);
  await mount("physics");
  await preview();
  const start = button(confirm);
  act(() => { start.click(); start.click(); });
  expect(get(".start-countdown")).toBeNull();
  expect(get(".recording-markers")).toBeNull();
  act(() => { source.dispatchEvent(new Event("ended")); });
  expect(host.textContent).toContain("録画せずに練習を続けます");
  await respond();
  expect(source.stop).toHaveBeenCalledOnce();
  expect(api.startOpenSession).toHaveBeenCalledOnce();
  expect(recorders).toHaveLength(0);
  if (outcome === "revision") {
    expect(host.textContent).toContain("お題が更新されました");
    expect(get(".recording-stage, .start-countdown")).toBeNull();
    expect(get(".exercise-start")).toBeTruthy();
    return;
  }
  await advance(3000);
  press("m", "KeyM");
  await advance(60_000);
  expect(host.textContent).toContain("動画はありません");
  expect(get(".recording-result button, video")).toBeNull();
  if (outcome === "success") expect(get("#open-nickname-input")).toBeTruthy();
  else expect(host.textContent).toContain("今回は番付に登録できません");
  await click("もう一度打つ");
  await act(async () => get(".exercise-start").click());
  expect(get(".recording-stage, .recording-result")).toBeNull();
  expect(get(".start-countdown")).toBeTruthy();
});

it.each(["preview", "countdown", "playing"] as const)("設定の表示前に取り込みと目印を消す（%s）", async phase => {
  await mount("overtime");
  if (phase === "preview") await preview();
  else await startRecording();
  if (phase === "playing") await advance(3000);
  const field = get(".prompt input");
  let stopped = false;
  beforeModal = () => { stopped = source.readyState === "ended" && !get(".recording-markers"); };
  await click("練習設定");
  expect(stopped).toBe(true);
  expect(get("dialog[open]")).toBeTruthy();
  press("Escape", "Escape");
  await click("完了");
  expect(get("dialog[open]")).toBeNull();
  if (phase === "preview") {
    expect(get(".exercise-start")).toBeTruthy();
    expect(soundEngine.playStartKey).not.toHaveBeenCalled();
    return;
  }
  expect(document.activeElement).toBe(field);
  if (phase === "countdown") await advance(3000);
  press("a", "KeyA");
  act(() => recorders[0].finish());
  expect(get("video")).toBeNull();
  expect(button("動画をダウンロード")).toBeUndefined();
  await click("終了");
  expect(host.textContent).toContain("正打1打ミス0回");
  expect(get(".recording-result").textContent).toContain("途中まで");
  expect(get(".recording-result").textContent).toContain("設定");
  expect(get("video")).toBeNull();
  expect(button("動画をダウンロード").disabled).toBe(false);
  await click("もう一度");
  expect(revoke).toHaveBeenCalledOnce();
  expect(display).toHaveBeenCalledOnce();
  expect(get(".start-countdown")).toBeTruthy();
  expect(get(".recording-stage, video")).toBeNull();
});

it.each(["cancel", "abort"] as const)("公開コースの終了後に遅いデータや通知が届いても復活させない（%s）", async mode => {
  await mount("quantum");
  await startRecording();
  if (mode !== "cancel") await advance(3000);
  const { onstop, ondataavailable } = recorders[0];
  press("Escape", "Escape");
  act(() => { ondataavailable?.({ data: new Blob(["late"]) }); onstop?.(); });
  expect(source.stop).toHaveBeenCalledOnce();
  expect(recorders[0].stop).toHaveBeenCalledOnce();
  expect(get(".recording-stage, .recording-result, video")).toBeNull();
  expect(get(".exercise-start")).toBeTruthy();
});

it.each([
  ["track", "stopped"], ["callback", "stopped"], ["none", "stopped"],
  ["track", "ready"], ["callback", "ready"], ["none", "ready"],
] as const)("受付中の練習音の途絶を動画の有無に合わせて結果の画面に示す（%s・%s）", async (detection, phase) => {
  const respond = deferStart();
  await mount("quantum");
  await preview(true);
  await click(confirm);
  const { track } = await sound.prepare.mock.results[0].value;
  if (detection === "track") {
    track.stop();
    track.dispatchEvent(new Event("ended"));
  }
  if (detection === "callback") vi.mocked(soundEngine.createRecordingSound).mock.calls[0][0]();
  if (phase === "stopped") await click("録画だけ停止");
  await respond();
  if (phase === "ready") {
    await act(() => frame!());
    await click("録画だけ停止");
    act(() => recorders[0].finish());
  }
  await advance(3000);
  press("h", "KeyH");
  await advance(60_000);
  expect(api.startOpenSession).toHaveBeenCalledOnce();
  const result = get(".recording-result").textContent!;
  expect(result).toContain(phase === "stopped" ? "動画はありません。録画だけを停止しました。" : "練習の動画（途中まで）");
  expect(result).not.toContain("録画中に");
  expect(result.includes("録画用の練習音も途切れました。")).toBe(phase === "stopped" && detection !== "none");
  expect(result.includes("録画用の練習音が途切れました。")).toBe(phase === "ready" && detection !== "none");
});

it("録音の選択と途絶をその回だけに反映し、録画開始と同時に音を有効にする", async () => {
  await mount("overtime");
  await preview(true);
  const [first] = vi.mocked(soundEngine.createRecordingSound).mock.calls;
  act(() => first[0]());
  expect(host.textContent).toContain("練習の音を用意できません");
  expect(host.textContent).not.toContain("途切れました");
  expect(get(".recording-result")).toBeNull();
  expect(source.stop).toHaveBeenCalledOnce();
  expect(sound.activate).not.toHaveBeenCalled();
  source = new Track();
  display.mockResolvedValue(new Stream([source]));
  await preview(true);
  await click(confirm);
  await act(async () => {
    first[0]();
    expect(sound.activate).not.toHaveBeenCalled();
    await frame!();
    expect(sound.activate).toHaveBeenCalledOnce();
    vi.mocked(soundEngine.createRecordingSound).mock.calls[1][0]();
  });
  expect(source.stop).not.toHaveBeenCalled();
  setInterval(() => frame?.(), 500);
  await advance(3000);
  const stop = button("録画だけ停止");
  act(() => { stop.focus(); stop.click(); });
  expect(document.activeElement).toBe(get(".prompt input"));
  expect(source.stop).toHaveBeenCalledOnce();
  await click("終了");
  act(() => recorders[0].finish());
  expect(get(".recording-result").textContent).toContain("録画用の練習音が途切れました。");
  expect(get(".recording-result").textContent).not.toContain("録画用の練習音も");
  expect(get(".recording-result").textContent).toContain("途中まで");
  expect(get("video")).toBeNull();
  const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  save.mockImplementationOnce(() => { throw new Error(); });
  await click("動画をダウンロード");
  expect(get(".recording-result").textContent).toContain("もう一度お試しください");
  await click("動画をダウンロード");
  expect(save).toHaveBeenCalledTimes(2);
  expect(get(".recording-result").textContent).toContain("保存先を確認してください");
  expect(revoke).not.toHaveBeenCalled();
  await click("もう一度");
  expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:movie");
  expect(get(".recording-stage")).toBeNull();
  expect(soundEngine.createRecordingSound).toHaveBeenCalledTimes(2);
});

it("途中終了した延長戦は確定待ちでも結果を出し、再挑戦後は前の回のエラーを表示しない", async () => {
  await mount("overtime");
  await startRecording();
  await advance(3000);
  await click("終了");
  expect(get(".recording-result").textContent).toContain("途中まで");
  const { onerror, onstop } = recorders[0];
  await click("もう一度");
  act(() => { onerror?.(); onstop?.(); });
  expect(get(".start-countdown")).toBeTruthy();
  await advance(3000);
  await click("終了");
  expect(get(".recording-result")).toBeNull();
});

function expectReady() {
  expect(get(".exercise-start:enabled")).toBeTruthy();
  expect(get(".recording-stage, .recording-result, .start-countdown, .prompt-japanese, .challenge-result, .overtime-result")).toBeNull();
  expect(host.textContent).not.toMatch(/お題が更新されました|今回は番付に登録できません/);
}

for (const page of ["quantum", "physics", "overtime"] as const) {
  const overtime = page === "overtime";
  for (const method of ["roman", "kana"]) {
    const setup = async () => {
      await mount(page);
      if (method === "kana") await click("かな入力（JIS）");
    };

    it(`${page}・${method} の通常開始は録画指定が消えても同じ入力先で続く`, async () => {
      await setup();
      const accept = !overtime && method === "roman" ? deferStart() : undefined;
      await act(async () => get(".exercise-start").click());
      const input = get(method === "kana" ? "[data-kana-board]" : ".prompt input");
      moveWithinPage("query");
      await mount(page);
      expect(button("録画してスタート")).toBeUndefined();
      await accept?.();
      expect(document.activeElement === input).toBe(true);
      await advance(3000);
      await finishWithTenKeys(overtime);
      expect(display).not.toHaveBeenCalled();
    });

    it.each(["countdown", "playing", "stopped", "failed", "pagehide"] as const)(
      `${page}・${method} の録画を選んだ回は移動時に成績も動画も残さない（%s）`, async when => {
        await setup();
        await startRecording();
        const { ondataavailable, onstop, onerror } = recorders[0];
        if (when !== "countdown") {
          await advance(3000);
          typeKeys(overtime ? 15 : 1);
          if (overtime) expect(get(".overtime-clock b").textContent).toBe("32.0");
        }
        if (when === "stopped") {
          await click("録画だけ停止");
          act(() => recorders[0].finish());
        }
        if (when === "failed") act(() => onerror!());
        if (when === "pagehide") {
          // The clock can be past the deadline before the timer gets a turn.
          const now = vi.spyOn(performance, "now").mockReturnValue(90_000);
          act(() => {
            window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
            expectReady();
            document.dispatchEvent(new Event("visibilitychange"));
            window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
          });
          now.mockRestore();
        } else {
          moveWithinPage(when === "countdown" ? "query" : when === "playing" ? "same" : "hash");
        }
        expectReady();
        expect(source.stop).toHaveBeenCalledOnce();
        expect(recorders[0].stop).toHaveBeenCalledOnce();
        expect(revoke).toHaveBeenCalledTimes(when === "stopped" ? 1 : 0);
        if (when === "countdown") expect(button("録画してスタート")).toBeUndefined();
        else expect(button("録画してスタート").disabled).toBe(false);
        act(() => { ondataavailable?.({ data: new Blob(["late"]) }); onstop?.(); onerror?.(); });
        await advance(65_000);
        expectReady();
        if (overtime) {
          expect(readOvertime()?.best).toEqual({});
          await act(async () => get(".exercise-start").click());
          expect(get(".overtime-clock b").textContent).toBe("30.0");
          expect(get(".overtime-interval").textContent).toContain("あと15打で＋2秒");
          await advance(3000);
          await finishWithTenKeys(true);
        }
        expect(display).toHaveBeenCalledOnce();
      },
    );

    it.each(["クリック", "Shift+Enter", "Shift+テンキーEnter", "ページ本体からShift+Enter"])(`${page}・${method} の録画を%sで止めても計時と採点を続け、結果で戻ると動画だけ消える`, async trigger => {
      await setup();
      await startRecording();
      await advance(3000);
      if (trigger === "クリック") await click("録画だけ停止");
      else {
        const input = get(method === "kana" ? "[data-kana-board]" : ".prompt input");
        act(() => input.focus());
        const target = trigger === "ページ本体からShift+Enter" ? document.body : input;
        if (target === document.body) act(() => input.blur());
        const code = trigger === "Shift+テンキーEnter" ? "NumpadEnter" : "Enter";
        expect(document.activeElement).toBe(target);
        expect(press("Enter", code, target, true).defaultPrevented).toBe(true);
        expect(host.textContent).not.toContain("このキーは使えません。");
        expect(document.activeElement).toBe(input);
        expect(press("Enter", "Enter", input, true).defaultPrevented).toBe(false);
      }
      expect(source.stop).toHaveBeenCalledOnce();
      expect(recorders[0].stop).toHaveBeenCalledOnce();
      act(() => recorders[0].finish());
      await finishWithTenKeys(overtime);
      const score = get(overtime ? ".overtime-result" : ".challenge-result");
      expect(button("動画をダウンロード")).toBeTruthy();
      moveWithinPage("hash");
      expect(get(".recording-result")).toBeNull();
      expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:movie");
      expect(score.isConnected).toBe(true);
      expect(score.textContent).toContain(overtime ? "正打10打ミス0回" : "正打 ／ ミス10/0");
      if (!overtime) expect(get("#open-nickname-input")).toBeTruthy();
    });
  }
}

it.each(["error", "abort"])("停止ボタンを選んだまま録画に失敗したら練習へ戻し、回の中断時は戻さない（%s）", async reason => {
  await mount("quantum");
  await click("かな入力（JIS）");
  await startRecording();
  await advance(3000);
  const board = get("[data-kana-board]");
  const focus = vi.spyOn(board, "focus");
  button("録画だけ停止").focus();
  if (reason === "abort") {
    await click("中断");
    expect(get(".exercise-start")).toBeTruthy();
    expect(focus).not.toHaveBeenCalled();
  } else {
    act(() => recorders[0].onerror!());
    expect(document.activeElement === board).toBe(true);
    await finishWithTenKeys();
  }
});

for (const page of ["quantum", "physics"] as const) {
  for (const method of ["roman", "kana"]) {
    it.each([
      ["success", "same"], ["offline", "query"], ["revision", "pagehide"],
    ] as const)(`${page}・${method} で最終確認直後に移動し、次の受付中に前の応答が届く（%s・%s）`, async (outcome, move) => {
      const previous = deferStart(outcome);
      const next = deferStart("success", "next");
      await mount(page);
      if (method === "kana") await click("かな入力（JIS）");
      await preview();
      act(() => {
        button(confirm).click();
        if (move === "query") history.replaceState({}, "", location.pathname);
        window.dispatchEvent(move === "pagehide"
          ? new PageTransitionEvent("pagehide", { persisted: true }) : new PopStateEvent("popstate"));
        expect(source.stop).toHaveBeenCalledOnce();
        expectReady();
      });
      if (move === "pagehide") act(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
      expectReady();
      await act(async () => get(".exercise-start").click());
      await previous();
      expect(get(".start-countdown")).toBeNull();
      expect(get(".exercise-start:disabled")).toBeTruthy();
      expect(host.textContent).not.toContain("お題が更新されました");
      await next();
      expect(get(".start-countdown")).toBeTruthy();
      expect(api.startOpenSession).toHaveBeenCalledTimes(2);
      expect(display).toHaveBeenCalledOnce();
      expect(recorders).toHaveLength(0);
    });
  }
}

it("同じURLへのリンクでは続行し、ルーターでURLが変わったら受付を取りやめて遅い応答を無視する", async () => {
  const respond = deferStart();
  await mount("physics");
  await preview();
  await click(confirm);
  act(() => navigate(location.pathname + location.search));
  expect(source.stop).not.toHaveBeenCalled();
  await advance(10_001);
  expect(host.textContent).toContain("録画せずに練習を続けます");
  act(() => navigate(location.pathname + location.search + "#before", { replace: true }));
  expectReady();
  await respond();
  await advance(65_000);
  expectReady();
  expect(api.startOpenSession).toHaveBeenCalledOnce();
  expect(source.stop).toHaveBeenCalledOnce();
  expect(recorders).toHaveLength(0);
});

it("延長戦で動画の確定中にページを離れても、確定済みの成績と最長記録は取り消さない", async () => {
  await mount("overtime");
  await startRecording();
  await advance(3000);
  typeKeys(15);
  await advance(32_000);
  expect(get(".recording-result").textContent).toContain("動画を確定しています");
  const best = readOvertime()!.best;
  expect(Object.values(best)).toEqual([32]);
  const { ondataavailable, onstop } = recorders[0];
  act(() => { window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); });
  act(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    ondataavailable?.({ data: new Blob(["late"]) });
    onstop?.();
  });
  expect(get(".overtime-result").textContent).toContain("正打15打ミス0回");
  expect(readOvertime()!.best).toEqual(best);
  expect(get(".recording-result")).toBeNull();
});

it.each(["success", "offline", "revision"] as const)("録画停止後に戻り、次の録画を始めても古い受付結果で登録先や表示を変えない（%s）", async outcome => {
  const previous = deferStart(outcome, "old");
  const submit = vi.spyOn(api, "submitOpenScore").mockRejectedValue(new TypeError());
  localStorage.setItem("dakenbu_open_nickname", "部員");
  await mount("quantum");
  await preview();
  await click(confirm);
  await click("録画だけ停止");
  moveWithinPage("hash");
  expectReady();
  source = new Track();
  display.mockResolvedValue(new Stream([source]));
  await startRecording();
  await previous();
  expect(host.textContent).not.toMatch(/お題が更新されました|今回は番付に登録できません/);
  expect(source.stop).not.toHaveBeenCalled();
  await advance(3000);
  typeKeys(1);
  await advance(60_000);
  await click("番付に登録");
  expect(submit.mock.calls[0][1].sessionId).toBe("one");
  expect(api.startOpenSession).toHaveBeenCalledTimes(2);
});

it("共有終了時は録画ボタンから練習盤に戻し、別の操作を選んだ人からはフォーカスを奪わない", async () => {
  await mount("overtime");
  await click("かな入力（JIS）");
  await startRecording();
  const board = get("[data-kana-board]");
  act(() => { button("録画だけ停止").focus(); source.dispatchEvent(new Event("ended")); });
  expect(document.activeElement === board).toBe(true);
  press("Escape", "Escape");
  source = new Track();
  display.mockResolvedValue(new Stream([source]));
  await preview();
  const settings = button("練習設定");
  act(() => { settings.focus(); source.dispatchEvent(new Event("ended")); });
  expect(document.activeElement === settings).toBe(true);
});

it.each([
  ["kana", "success", true], ["kana", "offline", true], ["kana", "success", false], ["roman", "success", true],
] as const)("公開コースの受付中に設定を閉じても10打を採点する（%s・%s・録画 %s）", async (method, outcome, record) => {
  const respond = deferStart(outcome);
  await mount("quantum");
  if (method === "kana") await click("かな入力（JIS）");
  if (record) {
    await preview();
    await click(confirm);
  } else await act(async () => get(".exercise-start").click());
  const input = get(".prompt input");
  button("音の設定").focus();
  await click("音の設定");
  expect(source.stop).toHaveBeenCalledTimes(record ? 1 : 0);
  await click("完了");
  await respond();
  expect(document.activeElement === (method === "kana" ? get("[data-kana-board]") : input)).toBe(true);
  expect(get(".start-countdown")).toBeTruthy();
  expect(get(".recording-markers")).toBeNull();
  await advance(3000);
  await finishWithTenKeys();
  if (outcome === "offline") expect(host.textContent).toContain("今回は番付に登録できません");
  else expect(get("#open-nickname-input")).toBeTruthy();
});

it.each(["open", "other", "reselected"])("かな入力の受付結果で設定中や自分で選んだ操作からフォーカスを奪わない（%s）", async choice => {
  const respond = deferStart();
  await mount("quantum");
  await click("かな入力（JIS）");
  await preview();
  await click(confirm);
  const settings = button("音の設定");
  settings.focus();
  await click("音の設定");
  if (choice !== "open") {
    await click("完了");
    get(".practice-tools button").focus();
    if (choice === "reselected") settings.focus();
  }
  const control = document.activeElement;
  await respond();
  await advance(3000);
  expect(document.activeElement === control).toBe(true);
  expect(api.startOpenSession).toHaveBeenCalledOnce();
  if (choice === "open") {
    expect(get("dialog[open]").contains(control)).toBe(true);
    await click("完了");
    await finishWithTenKeys();
  }
});

it("かな入力で録画停止に使わないテンキーの案内は残す", async () => {
  await mount("overtime");
  await click("かな入力（JIS）");
  await startRecording();
  await advance(3000);
  const board = get("[data-kana-board]");
  expect(press("0", "Numpad0", board).defaultPrevented).toBe(false);
  expect(host.textContent).toContain("このキーは使えません。");
  expect(source.stop).not.toHaveBeenCalled();
  typeKeys(1);
  expect(host.textContent).not.toContain("このキーは使えません。");
  expect(press("Enter", "NumpadEnter", board, true).defaultPrevented).toBe(true);
  expect(host.textContent).not.toContain("このキーは使えません。");
  expect(press("0", "Numpad0", board).defaultPrevented).toBe(false);
  expect(host.textContent).toContain("このキーは使えません。");
  expect(source.stop).toHaveBeenCalledOnce();
});

it.each([
  ["waiting", "Enter"], ["preparing", "Enter"],
  ["waiting", "NumpadEnter"], ["preparing", "NumpadEnter"],
] as const)("%s で Shift+%s を押すと、共有を終えて練習を開始する", async (phase, code) => {
  const accept = deferStart();
  await mount("quantum");
  const kana = code === "NumpadEnter";
  if (kana) await click("かな入力（JIS）");
  const shortcut = (target = document.body) => press("Enter", code, target, true).defaultPrevented;
  expect(shortcut()).toBe(false);
  await preview();
  expect(shortcut()).toBe(false);
  expect(source.stop).not.toHaveBeenCalled();
  await click(confirm);
  if (phase === "preparing") await accept();
  const target = kana ? get(".prompt") : document.body;
  if (kana) act(() => target.focus());
  expect(shortcut(target)).toBe(true);
  expect(host.textContent).not.toContain("このキーは使えません。");
  expect(source.stop).toHaveBeenCalledOnce();
  if (phase === "waiting") await accept();
  expect(get(".start-countdown")).toBeTruthy();
  await advance(3000);
  await finishWithTenKeys();
  expect(get(".recording-result").textContent).toContain("動画はありません。録画だけを停止しました。");
  expect(recorders).toHaveLength(0);
  expect(display).toHaveBeenCalledOnce();
});

it("Shift+Enter による停止後に動画確定が失敗しても、計時と採点を続ける", async () => {
  await mount("overtime");
  await startRecording();
  await advance(3000);
  const stop = button("録画だけ停止");
  act(() => stop.focus());
  expect(press("Enter", "Enter", stop, true).defaultPrevented).toBe(true);
  expect(recorders[0].stop).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(get(".prompt input"));
  act(() => recorders[0].onerror!());
  await finishWithTenKeys(true);
  expect(get(".recording-result").textContent).toContain("動画はありません。");
  expect(button("動画をダウンロード")).toBeUndefined();
  expect(display).toHaveBeenCalledOnce();
});

it.each(["click", "Space"])("かな入力で受付待ちの間に選んだ録画停止ボタンは、受付の応答後も操作できる（%s）", async method => {
  const accept = deferStart();
  await mount("quantum");
  await click("かな入力（JIS）");
  await preview();
  await click(confirm);
  const stop = button("録画だけ停止");
  act(() => stop.focus());
  if (method === "Space") press(" ", "Space", stop);
  await accept();
  expect(document.activeElement === stop).toBe(true);
  expect(source.stop).not.toHaveBeenCalled();
  if (method === "Space") {
    const up = new KeyboardEvent("keyup", { key: " ", code: "Space", bubbles: true, cancelable: true });
    act(() => { stop.dispatchEvent(up); });
    expect(up.defaultPrevented).toBe(true);
  } else act(() => stop.click());
  expect(source.stop).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(get("[data-kana-board]"));
  await advance(3000);
  await finishWithTenKeys();
});

function tabVisibility() {
  const hidden = vi.spyOn(document, "hidden", "get");
  return (value: boolean) => act(() => {
    hidden.mockReturnValue(value);
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

it.each(["kana", "delayed-focus", "roman"])("タブ非表示で選択中の録画停止ボタンが消えても復帰後の10打を採点する（%s）", async method => {
  const hide = tabVisibility();
  await mount("quantum");
  if (method !== "roman") await click("かな入力（JIS）");
  await startRecording();
  await advance(3000);
  const input = document.activeElement as HTMLElement;
  act(() => button("録画だけ停止").focus());
  const focus = vi.spyOn(input, "focus");
  hide(true);
  expect(source.stop).toHaveBeenCalledOnce();
  expect(button("録画だけ停止")).toBeUndefined();
  if (method === "delayed-focus") focus.mockImplementationOnce(() => {});
  else act(() => recorders[0].finish());
  expect(focus).not.toHaveBeenCalled();
  hide(false);
  if (method === "delayed-focus") {
    expect(document.activeElement === document.body).toBe(true);
    act(() => { window.dispatchEvent(new Event("focus")); });
    act(() => recorders[0].finish());
  }
  if (method === "roman") expect(focus).not.toHaveBeenCalled();
  else expect(document.activeElement === input).toBe(true);
  await finishWithTenKeys();
  expect(recorders).toHaveLength(1);
});

it("かな入力中にフォーカスを移さず録画だけ停止しても同じ練習盤で採点を続ける", async () => {
  await mount("quantum");
  await click("かな入力（JIS）");
  await startRecording();
  await advance(3000);
  const board = get("[data-kana-board]");
  const focus = vi.spyOn(board, "focus");
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
  button("録画だけ停止").dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
  await click("録画だけ停止");
  expect(document.activeElement === board).toBe(true);
  expect(focus).not.toHaveBeenCalled();
  await finishWithTenKeys();
});

it.each(["before", "blurred-before", "hidden", "blurred", "dialog", "later"])("非表示前後に別の操作を選んだら練習盤へ戻さない（%s）", async when => {
  const hide = tabVisibility();
  await mount("quantum");
  await click("かな入力（JIS）");
  await startRecording();
  await advance(3000);
  const settings = button("音の設定");
  (when === "before" || when === "blurred-before" ? settings : button("録画だけ停止")).focus();
  if (when === "blurred-before") settings.blur();
  hide(true);
  if (when === "hidden" || when === "blurred") settings.focus();
  if (when === "blurred") settings.blur();
  if (when === "dialog") await click("音の設定");
  if (when === "later") {
    hide(false);
    settings.focus();
    hide(true);
  }
  const control = document.activeElement;
  hide(false);
  act(() => { window.dispatchEvent(new Event("focus")); });
  expect(document.activeElement === control).toBe(true);
  if (when === "dialog") expect(get("dialog[open]").contains(control)).toBe(true);
  else expect(control === (when.startsWith("blurred") ? document.body : settings)).toBe(true);
  expect(api.startOpenSession).toHaveBeenCalledOnce();
});

it.each(["消音", "非対応"])("録音を選べない理由を示し、録音用の出力を作らない（%s）", async why => {
  if (why === "消音") {
    vi.spyOn(soundEngine, "getSettings").mockReturnValue({ ...soundEngine.getSettings(), enabled: false });
  } else vi.stubGlobal("AudioContext", undefined);
  await mount("overtime");
  await click("録画してスタート");
  expect(get(".recording-consent input:disabled")).toBeTruthy();
  expect(get(".recording-consent").textContent).toContain(why === "消音" ? "打鍵音がオフ" : "音を入れられません");
  await click(agree);
  expect(soundEngine.createRecordingSound).not.toHaveBeenCalled();
  expect(get(".recording-markers")).toBeTruthy();
});

it.each(["問題集", "入力方式"] as const)("見本を確認中に%sを変えると準備を取り消す", async choice => {
  await mount("overtime");
  await preview();
  await click(choice === "問題集" ? "論文・レポート" : "かな入力（JIS）");
  expect(source.stop).toHaveBeenCalledOnce();
  expect(get(".recording-stage, .start-countdown")).toBeNull();
  expect(button("録画してスタート")).toBeTruthy();
});

it.each(["取消", "履歴移動"])("同意直後の%sで遅く届いた共有は解除する。二重に選択画面を出さない", async action => {
  let permit!: () => void;
  display.mockImplementationOnce(() => new Promise(resolve => { permit = () => resolve(new Stream([source])); }));
  await mount("overtime");
  await click("録画してスタート");
  await click(agree);
  if (action === "取消") await click("共有をやめる");
  else moveWithinPage("same");
  await click("録画してスタート");
  await click(agree);
  expect(display).toHaveBeenCalledOnce();
  await act(async () => permit());
  expect(source.stop).toHaveBeenCalledOnce();
  expect(get(".recording-stage, .start-countdown")).toBeNull();
});

it("確定エラーが起きても成績の登録・再送は独立し、送信する内容は変わらない", async () => {
  localStorage.setItem("dakenbu_open_nickname", "部員");
  const submit = vi.spyOn(api, "submitOpenScore").mockRejectedValue(new TypeError());
  await mount("quantum");
  await startRecording();
  await advance(3000);
  press("h", "KeyH");
  await advance(60_000);
  expect(submit).not.toHaveBeenCalled();
  await click("番付に登録");
  act(() => recorders[0].onerror!());
  expect(get(".recording-result").textContent).toContain("録画に失敗");
  expect(get(".recording-result button, video")).toBeNull();
  await click("同じ内容で再送");
  expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
  expect(submit.mock.calls[0][1]).toMatchObject({ correctKeys: 1, missKeys: 0, durationMs: 60_000 });
  await click("再送せずに記録票を閉じる");
  expect(get(".recording-result, .recording-stage")).toBeNull();
});
