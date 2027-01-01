import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordingMimeType } from "./availability";

const official = "https://dakenbu.com";
const safari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15";
let location: URL;
const start = vi.fn();
const supported = vi.fn((_type: string) => true);

beforeEach(() => {
  location = new URL("http://localhost:5173/?recording=1");
  vi.stubEnv("DEV", true);
  vi.stubEnv("MODE", "development");
  vi.stubEnv("APP_URL", official);
  vi.stubGlobal("location", location);
  vi.stubGlobal("window", { location, isSecureContext: true });
  vi.stubGlobal("navigator", { userAgent: "Macintosh", maxTouchPoints: 0, mediaDevices: { getDisplayMedia: start } });
  vi.stubGlobal("HTMLVideoElement", { prototype: { requestVideoFrameCallback: start, cancelVideoFrameCallback: start } });
  vi.stubGlobal("HTMLCanvasElement", { prototype: { captureStream: start } });
  vi.stubGlobal("Worker", class {
    constructor() { start(); }
    postMessage() { start(); }
    terminate() { start(); }
  });
  vi.stubGlobal("VideoFrame", class {
    constructor() { start(); }
    close() { start(); }
  });
  vi.stubGlobal("ImageBitmap", class {
    constructor() { start(); }
    close() { start(); }
  });
  vi.stubGlobal("OffscreenCanvas", class {
    constructor() { start(); }
    getContext() { start(); }
    transferToImageBitmap() { start(); }
  });
  vi.stubGlobal("OffscreenCanvasRenderingContext2D", { prototype: {
    drawImage: start, getImageData: start, putImageData: start,
  } });
  vi.stubGlobal("MediaStream", class {});
  vi.stubGlobal("AudioContext", class {
    constructor() { start(); }
    resume() { start(); }
    createMediaStreamDestination() { start(); }
  });
  vi.stubGlobal("MediaRecorder", { isTypeSupported: supported });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(start).not.toHaveBeenCalled();
  vi.resetAllMocks();
});

describe("公式サイトの録画β", () => {
  beforeEach(() => {
    vi.stubEnv("DEV", false);
    vi.stubEnv("MODE", "production");
    location.href = official + "/open/quantum?recording=1";
    Object.assign(navigator, { userAgent: safari, vendor: "Apple Computer, Inc.", platform: "MacIntel" });
  });

  it("Mac版Safari 27.2 で他のパラメータと共存し、共有せずに形式を確認する", () => {
    location.search = "?from=home&recording=1&course=1";
    expect(recordingMimeType()).toMatch(/^video\/mp4/);
    expect(recordingMimeType(true)).toContain("mp4a");
  });

  it.each([
    "https://preview.example.org", "https://dakenbu.com.example.org", "http://dakenbu.com",
    "https://dakenbu.com:8443", "http://localhost:5173", "http://127.0.0.1", "http://[::1]",
  ])("通常ビルドを %s で開いても使えない", origin => {
    location.href = origin + "/?recording=1";
    expect(recordingMimeType()).toBeNull();
    vi.stubEnv("APP_URL", origin);
    expect(recordingMimeType()).toBeNull();
  });

  it("公式サイトでもビルド時の公開先が異なると使えない", () => {
    vi.stubEnv("APP_URL", "https://example.org");
    expect(recordingMimeType()).toBeNull();
  });

  it.each([[true, "production"], [false, "recording"], [false, "preview"]] as const)(
    "公式サイトでも DEV=%s, MODE=%s では使えない", (dev, mode) => {
      vi.stubEnv("DEV", dev);
      vi.stubEnv("MODE", mode);
      expect(recordingMimeType()).toBeNull();
    });

  it.each(["27.1", "27.2.1", "27.20", "28.0"])("Version/%s は対象外", version => {
    Object.assign(navigator, { userAgent: safari.replace("27.2", version) });
    expect(recordingMimeType()).toBeNull();
  });

  it.each([
    safari.replace("Macintosh", "Windows NT"),
    safari.replace("Version/27.2", "Chrome/140.0.0.0"),
    safari.replace("Version/27.2", "Chrome/140.0.0.0 Edg/140.0 Version/27.2"),
    safari.replace("Safari/605.1.15", "Firefox/140.0"),
    safari.replace("Version/27.2", "Other/1.0 Version/27.2"),
    safari + " Edg/140.0",
  ])("Safari と紛らわしい UA を除外する（%s）", userAgent => {
    Object.assign(navigator, { userAgent });
    expect(recordingMimeType()).toBeNull();
  });

  it.each([
    { vendor: "Google Inc." }, { vendor: "" }, { platform: "Win32" },
    { maxTouchPoints: 1 }, { maxTouchPoints: 5 }, { maxTouchPoints: undefined },
  ])("同じ UA でも Mac の条件が揃わない場合や iPad のデスクトップ表示では使えない（%j）", properties => {
    Object.assign(navigator, properties);
    expect(recordingMimeType()).toBeNull();
  });

  it("安全なコンテキスト、共有機能、対応形式が必要", () => {
    Object.assign(window, { isSecureContext: false });
    expect(recordingMimeType()).toBeNull();
    Object.assign(window, { isSecureContext: true });
    supported.mockReturnValue(false);
    expect(recordingMimeType()).toBeNull();
    supported.mockReturnValue(true);
    Object.assign(navigator, { mediaDevices: {} });
    expect(recordingMimeType()).toBeNull();
  });
});

describe("録画を選べる環境", () => {
  it.each(["localhost", "127.0.0.1", "[::1]"])("%s で開発時と専用モードだけ許可", host => {
    location.hostname = host;
    expect(recordingMimeType()).toMatch(/^video\/mp4/);
    vi.stubEnv("DEV", false);
    vi.stubEnv("MODE", "production");
    expect(recordingMimeType()).toBeNull();
    vi.stubEnv("MODE", "recording");
    expect(recordingMimeType(true)).toContain("mp4a");
  });

  it.each([
    "", "?recording", "?recording=", "?recording=true", "?a=recording=1", "?recording=0",
    "?recording=1&recording=1", "?recording=1&recording=0", "?recording=0&recording=1",
  ])("recording=1 が一つだけでない指定は無効（%s）", search => {
    location.search = search;
    expect(recordingMimeType()).toBeNull();
    expect(supported).not.toHaveBeenCalled();
  });

  it.each(["dakenbu.com", "localhost.example", "127.0.0.2", "192.168.0.1"])("専用モードでも %s は対象外", host => {
    location.hostname = host;
    vi.stubEnv("MODE", "recording");
    expect(recordingMimeType()).toBeNull();
  });

  it.each(["iPhone", "Android", "Macintosh"])("スマホとデスクトップ表示のタブレットを除外する %s", userAgent => {
    Object.assign(navigator, { userAgent, maxTouchPoints: 5 });
    expect(recordingMimeType()).toBeNull();
  });

  it("音声選択の可否を分け、必要な映像機能がなければ無効", () => {
    vi.stubGlobal("AudioContext", undefined);
    expect(recordingMimeType(true)).toBeNull();
    expect(recordingMimeType()).toBeTruthy();
    vi.stubGlobal("HTMLVideoElement", undefined);
    expect(recordingMimeType()).toBeNull();
  });

  it.each(["Worker", "VideoFrame", "ImageBitmap", "OffscreenCanvas", "OffscreenCanvasRenderingContext2D"])(
    "%s がなければ音の有無を問わず録画を無効にする", name => {
      vi.stubGlobal(name, undefined);
      expect(recordingMimeType()).toBeNull();
      expect(recordingMimeType(true)).toBeNull();
      expect(supported).not.toHaveBeenCalled();
    });

  it.each([
    ["Worker", "postMessage"], ["Worker", "terminate"], ["VideoFrame", "close"], ["ImageBitmap", "close"],
    ["OffscreenCanvas", "getContext"], ["OffscreenCanvas", "transferToImageBitmap"],
    ["OffscreenCanvasRenderingContext2D", "drawImage"], ["OffscreenCanvasRenderingContext2D", "getImageData"],
    ["OffscreenCanvasRenderingContext2D", "putImageData"],
  ])("%s.%s を省いた実装では共有を開始しない", (name, method) => {
    Reflect.deleteProperty(Reflect.get(globalThis, name).prototype, method);
    expect(recordingMimeType()).toBeNull();
    expect(recordingMimeType(true)).toBeNull();
    expect(supported).not.toHaveBeenCalled();
  });

  it("音声のコーデックを引用符付きでしか認識しない実装でも MP4 を優先", () => {
    const mp4 = 'video/mp4;codecs="avc1,mp4a.40.2"';
    supported.mockImplementation(type => type === mp4 || type.startsWith("video/webm"));
    expect(recordingMimeType(true)).toBe(mp4);
  });

  it.each([true, false])("MP4 を先に調べ、WebM も音の有無に合わせる（音 %s）", sound => {
    const webm = "video/webm;codecs=vp8" + (sound ? ",opus" : "");
    supported.mockImplementationOnce(() => { throw new Error(); }).mockImplementation(type => type === webm);
    expect(recordingMimeType(sound)).toBe(webm);
    const types = supported.mock.calls.map(([type]) => type);
    expect(types[0]).toMatch(/^video\/mp4/);
    expect(types.every(type => /mp4a|opus/.test(type) === sound)).toBe(true);
    supported.mockReturnValue(false);
    expect(recordingMimeType(sound)).toBeNull();
  });
});
