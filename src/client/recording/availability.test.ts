import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordingMimeType } from "./availability";

const location = { hostname: "", search: "" };
const start = vi.fn();
const supported = vi.fn((_type: string) => true);

beforeEach(() => {
  location.hostname = "localhost";
  location.search = "?recording=1";
  vi.stubEnv("DEV", true);
  vi.stubEnv("MODE", "development");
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

describe("録画の試作を選べる環境", () => {
  it.each(["localhost", "127.0.0.1", "[::1]"])("%s で開発時と専用モードだけ許可", host => {
    location.hostname = host;
    expect(recordingMimeType()).toMatch(/^video\/mp4/);
    vi.stubEnv("DEV", false);
    vi.stubEnv("MODE", "production");
    expect(recordingMimeType()).toBeNull();
    vi.stubEnv("MODE", "recording");
    expect(recordingMimeType(true)).toContain("mp4a");
  });

  it.each(["", "?recording", "?recording=true", "?a=recording=1", "?recording=0"])("明示のない %s", search => {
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
