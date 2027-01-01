import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordingMimeType } from "./availability";
import { processCrop, type CropReply, type CropRequest } from "./crop-worker";
import * as frame from "./frame";
import { RecordingSession, type RecordingSound } from "./session";

// 共有、切り抜き、録画、ダウンロードを同じ回で検証する。ブラウザの代役はこのファイル内だけ。
class Track extends EventTarget {
  muted = false;
  readyState = "live";
  label = "tab";
  settings: MediaTrackSettings = { displaySurface: "browser", deviceId: "one" };
  constructor(readonly kind = "video") { super(); }
  getSettings() { return this.settings; }
  stop = vi.fn(() => { this.readyState = "ended"; });
}

class Stream extends EventTarget {
  active = true;
  constructor(readonly tracks: Track[]) { super(); }
  getTracks() { return this.tracks.slice(); }
  getVideoTracks() { return this.tracks.filter(t => t.kind === "video"); }
  getAudioTracks() { return this.tracks.filter(t => t.kind === "audio"); }
  addTrack(track: Track) { this.tracks.push(track); }
}

class Video extends EventTarget {
  videoWidth = 2400;
  videoHeight = 1500;
  srcObject?: Stream;
  id = 0;
  callback?: () => Promise<void>;
  requestVideoFrameCallback(callback: () => Promise<void>) { this.callback = callback; return ++this.id; }
  cancelVideoFrameCallback() { this.callback = undefined; }
  send() {
    const callback = this.callback;
    this.callback = undefined;
    return callback?.();
  }
  play = vi.fn(async () => {});
  pause = vi.fn();
}

class Canvas {
  width = 0;
  height = 0;
  context = {
    drawImage: vi.fn(), fillRect: vi.fn(), putImageData: vi.fn(), fillStyle: "",
    getImageData: vi.fn(() => readPixels(this.width, this.height)),
  };
  getContext() { return this.context; }
  captureStream() { return capture(this); }
}

class Frame {
  displayWidth: number;
  displayHeight: number;
  closed = 0;
  constructor(readonly video: Video) {
    this.displayWidth = video.videoWidth;
    this.displayHeight = video.videoHeight;
    frames.push(this);
  }
  close() { this.closed++; }
}

class Bitmap {
  closed = 0;
  constructor(readonly width: number, readonly height: number) { bitmaps.push(this); }
  close() { this.closed++; }
}

class Offscreen extends Canvas {
  constructor(width: number, height: number) {
    super();
    this.width = width;
    this.height = height;
    surfaces.push(this);
  }
  transferToImageBitmap() { return new Bitmap(this.width, this.height); }
}

// 画像処理には実際の Worker と同じ関数を使い、応答だけを任意に遅らせる。
class CropWorker {
  onmessage!: (event: { data: CropReply }) => void;
  onerror!: (event: Event) => void;
  onmessageerror!: () => void;
  requests: CropRequest[] = [];
  hold = false;
  reply?: () => void;
  terminated = 0;
  constructor() { workers.push(this); }
  postMessage(request: CropRequest) {
    this.requests.push(request);
    void Promise.resolve().then(() => processCrop(request, data => {
      if (this.hold) this.reply = () => this.onmessage({ data });
      else this.onmessage({ data });
    }));
  }
  terminate() { this.terminated++; }
}

class Recorder {
  static isTypeSupported = (_type: string) => true;
  readonly initialTracks: Track[];
  mimeType: string;
  state = "inactive";
  onstart?: () => void;
  onstop?: () => void;
  onerror?: () => void;
  ondataavailable?: (event: { data: Blob }) => void;
  constructor(readonly stream: Stream, options: MediaRecorderOptions) {
    this.initialTracks = stream.getTracks();
    this.mimeType = options.mimeType!;
    recorders.push(this);
  }
  start = vi.fn((_ms: number) => { this.state = "recording"; });
  stop = vi.fn(() => { this.state = "inactive"; });
  data(part: Blob | string) {
    this.ondataavailable?.({ data: typeof part === "string" ? new Blob([part], { type: this.mimeType }) : part });
  }
}

const videos: Video[] = [];
const canvases: Canvas[] = [];
const surfaces: Offscreen[] = [];
const frames: Frame[] = [];
const bitmaps: Bitmap[] = [];
const workers: CropWorker[] = [];
const readPixels = vi.fn((width: number, height: number) => ({ width, height }));
const recorders: Recorder[] = [];
const changed = vi.fn();
const display = vi.fn<() => Promise<Stream>>();
const userMedia = vi.fn();
const external = vi.fn();
const capture = vi.fn((_canvas: Canvas) => new Stream([new Track()]));
const crop = { x: 70, y: 60, width: 320, height: 160 };
const detect = vi.fn<typeof frame.findRecordingCrop>(() => crop);
const link = { click: vi.fn(), download: "", href: "" };
let session: RecordingSession;
let source: Track;
let stream: Stream;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("DEV", true);
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    innerWidth: 1000, innerHeight: 750, location: { hostname: "localhost", search: "?recording=1" },
    isSecureContext: true, setTimeout, clearTimeout,
  }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), {
    hidden: false,
    createElement(tag: string) {
      if (tag === "video") {
        const video = new Video();
        videos.push(video);
        return video;
      }
      if (tag === "canvas") {
        const canvas = new Canvas();
        canvases.push(canvas);
        return canvas;
      }
      if (tag === "a") return link;
      throw new Error(tag);
    },
  }));
  vi.stubGlobal("navigator", { userAgent: "Macintosh", maxTouchPoints: 0, sendBeacon: external,
    mediaDevices: { getDisplayMedia: display, getUserMedia: userMedia } });
  vi.stubGlobal("fetch", external);
  vi.stubGlobal("localStorage", { setItem: external });
  vi.stubGlobal("sessionStorage", { setItem: external });
  vi.stubGlobal("indexedDB", { open: external });
  vi.stubGlobal("HTMLVideoElement", Video);
  vi.stubGlobal("HTMLCanvasElement", Canvas);
  vi.stubGlobal("Worker", CropWorker);
  vi.stubGlobal("VideoFrame", Frame);
  vi.stubGlobal("ImageBitmap", Bitmap);
  vi.stubGlobal("OffscreenCanvas", Offscreen);
  vi.stubGlobal("OffscreenCanvasRenderingContext2D", { prototype: new Canvas().context });
  vi.stubGlobal("MediaStream", Stream);
  vi.stubGlobal("MediaRecorder", Recorder);
  vi.stubGlobal("AudioContext", { prototype: { resume() {}, createMediaStreamDestination() {} } });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:local");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(frame, "findRecordingCrop").mockImplementation(detect);
  source = new Track();
  stream = new Stream([source]);
  display.mockResolvedValue(stream);
  session = new RecordingSession(changed);
});

afterEach(() => {
  session.discard();
  expect(vi.getTimerCount()).toBe(0);
  expect(userMedia).not.toHaveBeenCalled();
  expect(external).not.toHaveBeenCalled();
  expect(workers.every(worker => worker.terminated === 1)).toBe(true);
  expect(frames.every(frame => frame.closed === 1)).toBe(true);
  expect(bitmaps.every(bitmap => bitmap.closed === 1)).toBe(true);
  for (const canvas of canvases) {
    expect(canvas.context.getImageData).not.toHaveBeenCalled();
    expect(canvas.context.putImageData).not.toHaveBeenCalled();
  }
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  videos.length = canvases.length = recorders.length = 0;
  workers.length = surfaces.length = frames.length = bitmaps.length = 0;
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(ok => { resolve = ok; });
  return { promise, resolve };
}

function sound() {
  const track = new Track("audio");
  const output = { track: track as unknown as MediaStreamTrack, disconnect: vi.fn() };
  const api = { resume: vi.fn(async () => {}), prepare: vi.fn(async (_signal: AbortSignal) => output) };
  return { track, output, api };
}

async function preview(audio?: RecordingSound) {
  expect(session.share(audio)).toBe(true);
  await Promise.resolve();
  expect(session.state.phase).toBe("preview");
  await videos.at(-1)!.send();
  await Promise.resolve();
}

async function countdown(deadline = () => 63_000, audio?: RecordingSound) {
  await preview(audio);
  expect(session.confirm()).toBe(true);
  session.countdown(performance.now(), deadline);
  expect(session.state.phase).toBe("preparing");
}

async function recording(deadline?: () => number, audio?: RecordingSound) {
  await countdown(deadline, audio);
  await videos.at(-1)!.send();
  expect(session.state.phase).toBe("recording");
  return recorders.at(-1)!;
}

async function holdFrame() {
  const worker = workers.at(-1)!;
  const video = videos.at(-1)!;
  const callback = video.callback!;
  worker.hold = true;
  const pending = video.send()!;
  await Promise.resolve();
  worker.hold = false;
  expect(worker.reply).toBeTypeOf("function");
  return { pending, reply: worker.reply!, callback };
}

describe("共有の所有権", () => {
  it.each(["ローカルの通常ビルド", "指定の重複", "共有機能なし"])("同意時に対象外なら共有も練習音も開始しない（%s）", reason => {
    expect(recordingMimeType(true)).toBeTruthy();
    if (reason === "ローカルの通常ビルド") {
      vi.stubEnv("DEV", false);
      vi.stubEnv("MODE", "production");
    } else if (reason === "指定の重複") {
      window.location.search = "?recording=1&recording=0";
    } else {
      Object.assign(navigator, { mediaDevices: {} });
    }
    const { api } = sound();
    expect(session.share(api)).toBe(false);
    expect(display).not.toHaveBeenCalled();
    expect(api.resume).not.toHaveBeenCalled();
    expect(workers).toHaveLength(0);
    expect(videos).toHaveLength(0);
    expect(canvases).toHaveLength(0);
    expect(frames).toHaveLength(0);
  });

  it("同意で同期要求。選択中の取消後も応答までは別の回で要求できず、遅い許可は全トラック停止", async () => {
    const grant = deferred<Stream>();
    const extra = new Track("audio");
    display.mockReturnValueOnce(grant.promise);
    expect(display).not.toHaveBeenCalled();
    expect(session.share()).toBe(true);
    expect(display).toHaveBeenCalledExactlyOnceWith({
      video: { width: { ideal: 2000 }, height: { ideal: 1500 } },
      audio: false, selfBrowserSurface: "include",
    });
    expect(session.share()).toBe(false);
    const old = session;
    window.dispatchEvent(new Event("pagehide"));
    session = new RecordingSession(changed);
    expect(session.share()).toBe(false);
    grant.resolve(new Stream([source, extra]));
    await Promise.resolve();
    expect(source.stop).toHaveBeenCalledOnce();
    expect(extra.stop).toHaveBeenCalledOnce();
    expect(old.state.phase).toBe("discarded");
    expect(videos).toHaveLength(0);
    display.mockResolvedValue(new Stream([new Track()]));
    await preview();
    expect(display).toHaveBeenCalledTimes(2);
    expect(new RecordingSession(changed).share()).toBe(false);
  });

  it("拒否後は次の操作でやり直せる。同じ回では再要求しない", async () => {
    display.mockRejectedValueOnce(new Error());
    session.share();
    await Promise.resolve();
    expect(session.state).toEqual({ phase: "stopped", reason: "denied", confirmed: false, soundInterrupted: false });
    expect(session.share()).toBe(false);
    expect(display).toHaveBeenCalledOnce();
    session = new RecordingSession(changed);
    await preview();
    expect(session.confirm()).toBe(true);
  });

  it.each(["monitor", "muted", "ended"])("取得時点で %s なら映像を読まずに解除", async reason => {
    const extra = new Track("audio");
    stream.tracks.push(extra);
    if (reason === "monitor") source.settings.displaySurface = reason;
    if (reason === "muted") source.muted = true;
    if (reason === "ended") source.readyState = "ended";
    session.share();
    await Promise.resolve();
    expect(session.state).toEqual({ phase: "stopped", reason, confirmed: false, soundInterrupted: false });
    expect(source.stop).toHaveBeenCalledOnce();
    expect(extra.stop).toHaveBeenCalledOnce();
    expect(videos).toHaveLength(0);
    expect(workers).toHaveLength(0);
  });

  it("種類不明では本人の確認と有効な見本の両方を要求する", async () => {
    source.settings = {};
    detect.mockReturnValueOnce(null);
    await preview();
    expect(session.state).toMatchObject({ needsSurfaceConfirmation: true, image: null });
    expect(session.confirm(true)).toBe(false);
    await videos[0].send();
    expect(session.confirm()).toBe(false);
    expect(session.confirm(true)).toBe(true);
    expect(session.confirm(true)).toBe(false);
    expect(session.state.phase).toBe("waiting");
    expect(capture).not.toHaveBeenCalled();
  });

  it("共有の開始に失敗した場合も解除する", async () => {
    vi.spyOn(Video.prototype, "requestVideoFrameCallback").mockImplementation(() => { throw new Error(); });
    session.share();
    await Promise.resolve();
    expect(session.state).toMatchObject({ phase: "stopped", reason: "capture", confirmed: false });
    expect(source.stop).toHaveBeenCalledOnce();
    expect(videos[0].srcObject).toBeNull();
  });
});

describe("映像の固定と切り抜き", () => {
  function show(target: frame.RecordingTarget, marks: number[], missing?: frame.RecordingCorner) {
    const { videoWidth: width, videoHeight: height } = videos[0];
    // 共有映像に映った目印の左上座標と一辺。
    const [start, right, bottom, size] = marks;
    const { grid } = frame.recordingMarker;
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    for (const corner of frame.recordingCorners) {
      if (corner === missing) continue;
      const left = corner.endsWith("Right") ? right : start;
      const top = corner.startsWith("bottom") ? bottom : start;
      const cells = frame.recordingMarkerCells(target, corner);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          if (cells[Math.floor(y * grid / size) * grid + Math.floor(x * grid / size)]) {
            data.set([32, 38, 34, 255], ((top + y) * width + left + x) * 4);
          }
        }
      }
    }
    const pixels = { width, height, data };
    readPixels.mockReturnValueOnce(pixels);
    return videos[0].send();
  }

  it.each([
    { share: [400, 240], marks: [24, 343, 183, 33], inside: [268, 108], placement: [592, 462, 536, 216] },
    { share: [1000, 750], marks: [27, 932, 640, 33], inside: [854, 562], placement: [6, 8, 1708, 1124] },
    { share: [1200, 900], marks: [32, 1118, 768, 40], inside: [1026, 676], placement: [0, 3, 1720, 676 * (1720 / 1026)] },
    { share: [2000, 1500], marks: [54, 1864, 1280, 66], inside: [1720, 1136], placement: [0, 2] },
    { share: [2000, 1500], marks: [54, 1863, 1283, 66], inside: [1719, 1139], placement: [0, 0] },
    { share: [2400, 1800], marks: [54, 1864, 1280, 66], inside: [1720, 1136], placement: [0, 2] },
    { share: [1600, 960], marks: [27, 932, 640, 33], inside: [854, 562], placement: [6, 8, 1708, 1124], sidebar: true },
    { share: [3200, 1920], marks: [54, 1864, 1280, 66], inside: [1720, 1136], placement: [0, 2], sidebar: true },
  ])("共有 $share から $inside を検出し、見本と別の回の本番画像を収録しない", async ({ share, marks, inside, placement, sidebar }) => {
    if (sidebar) Object.assign(window, { innerWidth: 1280, innerHeight: 900, outerWidth: 1600, outerHeight: 960 });
    vi.mocked(frame.findRecordingCrop).mockRestore();
    session.share();
    await Promise.resolve();
    const state = session.state;
    if (state.phase !== "preview") throw new Error();
    [videos[0].videoWidth, videos[0].videoHeight] = share;
    const [width, height] = share;
    await show(state.target, marks);
    expect(readPixels).toHaveBeenNthCalledWith(1, width, height);
    expect(canvases[0]).toMatchObject({ width: inside[0], height: inside[1] });
    expect(canvases[1]).toMatchObject({ width: 0, height: 0 });
    expect(session.confirm()).toBe(true);
    session.countdown(0, () => 63_000);
    await show(state.target, marks);
    await show({ runId: (state.target.runId + 1) >>> 0, phase: "live" }, marks);
    expect(recorders).toHaveLength(0);
    expect(canvases[1]).toMatchObject({ width: 0, height: 0 });
    await show({ runId: state.target.runId, phase: "live" }, marks);
    expect(session.state.phase).toBe("recording");
    expect(readPixels).toHaveBeenLastCalledWith(width, height);
    expect(bitmaps.at(-1)).toMatchObject({ width: inside[0], height: inside[1] });
    const [, output, composed] = canvases;
    expect(output).toMatchObject({ width: 1720, height: 1140 });
    expect(composed.context.drawImage).toHaveBeenCalledExactlyOnceWith(bitmaps.at(-1), ...placement);
    expect(output.context.drawImage).toHaveBeenCalledExactlyOnceWith(composed, 0, 0, 1720, 1140);
    expect(capture).toHaveBeenCalledExactlyOnceWith(output);
    expect(display).toHaveBeenCalledExactlyOnceWith({
      video: { width: { ideal: sidebar ? 3200 : 2000 }, height: { ideal: sidebar ? 1920 : 1500 } },
      audio: false, selfBrowserSurface: "include",
    });
  });

  it.each([
    { innerWidth: 1280, old: 2560, current: 1280, marks: [27, 932, 640, 33], inside: [854, 562], placement: [6, 8, 1708, 1124] },
    { innerWidth: 1280, old: 5120, current: 2560, marks: [54, 1864, 1280, 66], inside: [1720, 1136], placement: [0, 2] },
    { innerWidth: 1440, old: 3840, current: 2880, marks: [54, 1864, 1280, 66], inside: [1720, 1136], placement: [0, 2] },
  ])("窓幅 $innerWidth で本番の映像が $old → $current に変わっても原寸で判定し、同じ位置に置く", async ({
    innerWidth, old, current, marks, inside, placement,
  }) => {
    Object.assign(window, { innerWidth, outerWidth: 1200, outerHeight: 700 });
    await countdown();
    vi.mocked(frame.findRecordingCrop).mockRestore();
    const state = session.state;
    if (state.phase !== "preparing") throw new Error();
    const output = canvases[1];
    for (const width of [old, current]) {
      videos[0].videoWidth = width;
      await show(state.target, marks);
      expect(session.state.phase).toBe("recording");
      expect(readPixels).toHaveBeenLastCalledWith(width, 1500);
      expect(bitmaps.at(-1)).toMatchObject({ width: inside[0], height: inside[1] });
      expect(output).toMatchObject({ width: 1720, height: 1140 });
      expect(canvases[2].context.drawImage).toHaveBeenLastCalledWith(bitmaps.at(-1), ...placement);
      expect(output.context.drawImage).toHaveBeenLastCalledWith(canvases[2], 0, 0, 1720, 1140);
    }
    videos[0].videoWidth = old;
    await show(state.target, marks, "bottomRight");
    expect(readPixels).toHaveBeenLastCalledWith(old, 1500);
    expect(surfaces.at(-1)!.context.getImageData).toHaveBeenCalledOnce();
    expect(canvases[2].context.drawImage).toHaveBeenCalledTimes(2);
    expect(output.context.drawImage).toHaveBeenCalledTimes(2);
    expect(capture).toHaveBeenCalledExactlyOnceWith(output);
    expect(display).toHaveBeenCalledExactlyOnceWith({
      video: { width: { ideal: innerWidth * 2 }, height: { ideal: 1500 } },
      audio: false, selfBrowserSurface: "include",
    });
  });

  it("高密度でも一枚だけを固定し、原寸で判定した画素から見本を描く", async () => {
    await preview();
    const [sample, output] = canvases;
    const [work, inside] = surfaces;
    expect(frames).toHaveLength(1);
    expect(frames[0].video).toBe(videos[0]);
    expect(work.context.drawImage).toHaveBeenCalledExactlyOnceWith(frames[0], 0, 0, 2400, 1500);
    const [pixels, target] = detect.mock.calls[0];
    expect(pixels).toBe(work.context.getImageData.mock.results[0].value);
    expect(target).toEqual({ runId: expect.any(Number), phase: "preview" });
    expect(target.runId >>> 0).toBe(target.runId);
    expect(inside.context.drawImage).not.toHaveBeenCalled();
    expect(inside.context.putImageData).toHaveBeenCalledExactlyOnceWith(pixels, -70, -60, 70, 60, 320, 160);
    expect(sample.context.drawImage).toHaveBeenCalledExactlyOnceWith(bitmaps[0], 0, 0);
    expect(work.width).toBe(0);
    expect(output.width).toBe(0);
    changed.mockClear();
    videos[0].videoWidth = 800;
    videos[0].videoHeight = 450;
    const old = videos[0].callback!;
    detect.mockImplementationOnce(() => { old(); return crop; });
    await videos[0].send();
    expect(detect).toHaveBeenCalledTimes(2);
    expect(frames).toHaveLength(2);
    expect(surfaces[2].context.drawImage).toHaveBeenCalledExactlyOnceWith(frames[1], 0, 0, 800, 450);
    expect(surfaces[3].context.putImageData).toHaveBeenCalledExactlyOnceWith(detect.mock.calls[1][0], -70, -60, 70, 60, 320, 160);
    expect(changed).not.toHaveBeenCalled();
    detect.mockReturnValueOnce(null);
    await videos[0].send();
    expect(sample.width).toBe(0);
    expect(session.confirm()).toBe(false);
  });

  it("本番の初回合格まで録画せず、別の録画面だけから収録する。欠落中は静止し、次は新しい座標で収める", async () => {
    await preview();
    const old = videos[0].callback!;
    const [sample, output] = canvases;
    session.confirm();
    session.countdown(0, () => 63_000);
    old();
    expect(detect).toHaveBeenCalledTimes(1);
    detect.mockReturnValueOnce(null);
    await videos[0].send();
    expect(capture).not.toHaveBeenCalled();
    await videos[0].send();
    expect(detect.mock.calls[2][1]).toEqual({ runId: detect.mock.calls[0][1].runId, phase: "live" });
    expect(sample.width).toBe(0);
    expect(capture).toHaveBeenCalledExactlyOnceWith(output);
    expect(recorders[0].stream).toBe(capture.mock.results[0].value);
    expect(recorders[0].stream.tracks).not.toContain(source);
    expect(recorders[0].stream.tracks.map(t => t.kind)).toEqual(["video"]);
    expect(recorders[0].start).toHaveBeenCalledExactlyOnceWith(1000);
    changed.mockClear();
    detect.mockReturnValueOnce(null);
    await videos[0].send();
    expect(output.context.drawImage).toHaveBeenCalledTimes(1);
    detect.mockReturnValueOnce({ x: 20, y: 15, width: 100, height: 200 });
    await videos[0].send();
    expect(surfaces.at(-1)!.context.drawImage).not.toHaveBeenCalled();
    expect(surfaces.at(-1)!.context.putImageData).toHaveBeenCalledExactlyOnceWith(detect.mock.calls[4][0], -20, -15, 20, 15, 100, 200);
    const composed = canvases[2];
    expect(composed.context.fillStyle).toBe(frame.recordingMarker.light);
    expect(composed.context.fillRect).toHaveBeenCalledTimes(2);
    expect(composed.context.fillRect).toHaveBeenLastCalledWith(0, 0, 1720, 1140);
    expect(composed.context.drawImage).toHaveBeenCalledTimes(2);
    expect(composed.context.drawImage).toHaveBeenNthCalledWith(1, bitmaps[1], 540, 410, 640, 320);
    expect(composed.context.drawImage).toHaveBeenNthCalledWith(2, bitmaps.at(-1), 760, 370, 200, 400);
    expect(composed.context.fillRect).toHaveBeenCalledBefore(composed.context.drawImage);
    expect(output.context.fillRect).not.toHaveBeenCalled();
    expect(output.context.drawImage).toHaveBeenCalledTimes(2);
    expect(output.context.drawImage).toHaveBeenLastCalledWith(composed, 0, 0, 1720, 1140);
    expect(capture).toHaveBeenCalledExactlyOnceWith(output);
    expect(changed).not.toHaveBeenCalled();
  });

  it("検出中に停止した画像は出力せず、古い通知で別の回の画像を更新しない", async () => {
    const random = vi.spyOn(crypto, "getRandomValues");
    await countdown();
    const late = videos[0].callback!;
    detect.mockImplementationOnce(() => { session.stop(); return crop; });
    await videos[0].send();
    expect(canvases[1].context.drawImage).not.toHaveBeenCalled();
    expect(session.state).toMatchObject({ phase: "stopped", confirmed: true });
    session = new RecordingSession(changed);
    display.mockResolvedValue(new Stream([new Track()]));
    await preview();
    expect(random).toHaveBeenCalledTimes(2);
    late();
    expect(detect).toHaveBeenCalledTimes(3);
    expect(session.confirm()).toBe(true);
  });
});

describe("Worker の応答待ち", () => {
  it.each(["有効", "不採用", "処理失敗"])("見本の応答前に本番へ進み、古い結果（%s）を捨てて本番の一枚を待つ", async result => {
    await preview();
    if (result === "不採用") detect.mockReturnValueOnce(null);
    if (result === "処理失敗") detect.mockImplementationOnce(() => { throw new Error(); });
    vi.advanceTimersByTime(900);
    const { pending, reply, callback } = await holdFrame();
    const [worker] = workers;
    expect(session.confirm()).toBe(true);
    session.countdown(900, () => 63_900);
    vi.advanceTimersByTime(100);
    expect(videos[0].callback).toBeUndefined();
    await callback();
    await videos[0].send();
    expect(worker.requests).toHaveLength(2);
    expect(frames).toHaveLength(2);
    reply();
    await pending;
    expect(canvases[0].context.drawImage).toHaveBeenCalledOnce();
    expect(canvases[0].width).toBe(0);
    expect(canvases[1].context.drawImage).not.toHaveBeenCalled();
    if (result === "有効") expect(bitmaps[1].closed).toBe(1);
    expect(session.state.phase).toBe("preparing");
    expect(capture).not.toHaveBeenCalled();
    await videos[0].send();
    expect(worker.requests.map(request => request.target.phase)).toEqual(["preview", "preview", "live"]);
    expect(session.state.phase).toBe("recording");
    expect(recorders).toHaveLength(1);
    expect(workers).toHaveLength(1);
  });

  it("最終確認後、開始受付中に見本の応答が届いても再予約せず、カウントダウンで本番を待つ", async () => {
    await preview();
    const { pending, reply } = await holdFrame();
    expect(session.confirm()).toBe(true);
    reply();
    await pending;
    expect(session.state.phase).toBe("waiting");
    expect(videos[0].callback).toBeUndefined();
    expect(bitmaps[1].closed).toBe(1);
    session.countdown(0, () => 63_000);
    await videos[0].send();
    expect(session.state.phase).toBe("recording");
  });

  it.each(["stop", "discard", "pagehide"])("%s で応答を待たずに解放し、次の回に届いた旧画像とエラーを無視する", async action => {
    const recorder = await recording();
    const { pending, reply } = await holdFrame();
    const old = session;
    if (action === "stop") session.stop();
    else if (action === "discard") session.discard();
    else window.dispatchEvent(new Event("pagehide"));
    await pending;
    expect(workers[0].terminated).toBe(1);
    expect(source.stop).toHaveBeenCalledOnce();
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(videos[0].callback).toBeUndefined();
    expect(session.state.phase).toBe(action === "stop" ? "finishing" : "discarded");
    session = new RecordingSession(changed);
    display.mockResolvedValue(new Stream([new Track()]));
    await recording();
    expect(workers).toHaveLength(2);
    changed.mockClear();
    reply();
    workers[0].onerror(new Event("error"));
    expect(bitmaps[2].closed).toBe(1);
    expect(capture).toHaveBeenCalledTimes(2);
    for (const [output] of capture.mock.calls) {
      expect(output).toMatchObject({ width: 1720, height: 1140 });
      expect(output.context.drawImage).toHaveBeenCalledOnce();
    }
    expect(old.state.phase).toBe("discarded");
    expect(session.state.phase).toBe("recording");
    expect(workers[1].terminated).toBe(0);
    expect(changed).not.toHaveBeenCalled();
  });

  it.each([
    ["initial", 5000, "no-preview"], ["preview", 60_000, "not-started"],
    ["waiting", 10_000, "start-timeout"], ["live", 1000, "lost"],
  ] as const)("%s で Worker が応答しなくても段階の期限で解除する", async (stage, ms, reason) => {
    if (stage === "initial") {
      session.share();
      await Promise.resolve();
    } else if (stage === "live") await countdown();
    else await preview();
    const { pending, reply } = await holdFrame();
    if (stage === "waiting") expect(session.confirm()).toBe(true);
    vi.advanceTimersByTime(ms - 1);
    expect(workers[0].terminated).toBe(0);
    if (stage === "preview") expect(session.state).toMatchObject({ image: null });
    vi.advanceTimersByTime(1);
    await pending;
    expect(session.state).toMatchObject({ phase: "stopped", reason });
    expect(workers[0].terminated).toBe(1);
    expect(source.stop).toHaveBeenCalledOnce();
    reply();
    expect(bitmaps.at(-1)!.closed).toBe(1);
    expect(recorders).toHaveLength(0);
  });

  it.each([true, false])("失効した見本の応答では期限を延ばさず、次の画像で復帰する（タイマー先着 %s）", async timer => {
    await preview();
    vi.advanceTimersByTime(999);
    const { pending, reply } = await holdFrame();
    if (timer) vi.advanceTimersByTime(1);
    else vi.spyOn(performance, "now").mockReturnValue(1000);
    reply();
    await pending;
    expect(session.confirm()).toBe(false);
    expect(session.state).toMatchObject({ phase: "preview", image: null });
    expect(canvases[0].context.drawImage).toHaveBeenCalledOnce();
    expect(bitmaps[1].closed).toBe(1);
    await videos[0].send();
    expect(session.confirm()).toBe(true);
  });

  it("未検出の5秒以内でも、取得から1秒経った初回の応答は表示しない", async () => {
    session.share();
    await Promise.resolve();
    const { pending, reply } = await holdFrame();
    vi.advanceTimersByTime(1000);
    reply();
    await pending;
    expect(session.state).toMatchObject({ phase: "preview", image: null });
    expect(canvases[0].context.drawImage).not.toHaveBeenCalled();
    expect(session.confirm()).toBe(false);
    await videos[0].send();
    expect(session.confirm()).toBe(true);
  });

  it("応答後に録画用の描画面を準備する間に期限を迎えたら、一画素も更新しない", async () => {
    await countdown();
    const now = vi.spyOn(performance, "now").mockReturnValue(999);
    const output = canvases[1];
    vi.spyOn(output, "getContext").mockImplementationOnce(() => {
      now.mockReturnValue(1000);
      return output.context;
    });
    await videos[0].send();
    expect(session.state).toMatchObject({ phase: "stopped", reason: "lost" });
    expect(output.context.fillRect).not.toHaveBeenCalled();
    expect(output.context.drawImage).not.toHaveBeenCalled();
    expect(output.width).toBe(0);
    expect(bitmaps[1].closed).toBe(1);
    expect(capture).not.toHaveBeenCalled();
  });

  it.each(["constructor", "load", "postMessage", "process", "messageerror", "decode"])(
    "Worker の %s 失敗は共有を解除して capture で停止", async failure => {
      if (failure === "constructor") vi.stubGlobal("Worker", class {
        constructor() { throw new Error(); }
        postMessage() {}
        terminate() {}
      });
      session.share();
      await Promise.resolve();
      const [worker] = workers;
      if (failure === "load") {
        const event = new Event("error", { cancelable: true });
        worker.onerror(event);
        expect(event.defaultPrevented).toBe(true);
      } else if (failure === "postMessage" || failure === "process") {
        const fail = () => { throw new Error(); };
        if (failure === "postMessage") vi.spyOn(worker, "postMessage").mockImplementationOnce(fail);
        else detect.mockImplementationOnce(fail);
        await videos[0].send();
        expect(frames[0].closed).toBe(1);
      } else if (failure === "messageerror" || failure === "decode") {
        const { pending, reply } = await holdFrame();
        if (failure === "messageerror") worker.onmessageerror();
        else worker.onmessage({ data: { error: true } });
        await pending;
        reply();
      }
      expect(session.state).toEqual({ phase: "stopped", reason: "capture", confirmed: false, soundInterrupted: false });
      expect(source.stop).toHaveBeenCalledOnce();
      expect(recorders).toHaveLength(0);
      expect(canvases[0].context.drawImage).not.toHaveBeenCalled();
    });

  it("本番中の Worker 障害では収録済みの分を一度だけ確定する", async () => {
    const recorder = await recording();
    const { pending, reply } = await holdFrame();
    workers[0].onerror(new Event("error"));
    await pending;
    expect(session.state).toEqual({ phase: "finishing", reason: "capture" });
    expect(workers[0].terminated).toBe(1);
    recorder.data("part");
    recorder.onstop!();
    reply();
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(session.state).toMatchObject({ phase: "ready", reason: "capture", complete: false });
    expect(canvases[1].context.drawImage).toHaveBeenCalledOnce();
  });

  it("VideoFrame を作れなければ送信せず、録画だけを停止する", async () => {
    await countdown();
    vi.stubGlobal("VideoFrame", class { constructor() { throw new Error(); } });
    await videos[0].send();
    expect(workers[0].requests).toHaveLength(1);
    expect(workers[0].terminated).toBe(1);
    expect(source.stop).toHaveBeenCalledOnce();
    expect(session.state).toEqual({ phase: "stopped", reason: "capture", confirmed: true, soundInterrupted: false });
    expect(recorders).toHaveLength(0);
  });

  it("待機中の terminate が例外でも停止を完了し、遅れた応答を出力しない", async () => {
    const recorder = await recording();
    const { pending, reply } = await holdFrame();
    const worker = workers[0];
    vi.spyOn(worker, "terminate").mockImplementationOnce(() => {
      worker.terminated++;
      throw new Error();
    });
    session.stop();
    await pending;
    reply();
    expect(session.state).toEqual({ phase: "finishing", reason: "user" });
    expect(source.stop).toHaveBeenCalledOnce();
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(bitmaps.at(-1)!.closed).toBe(1);
    expect(canvases[1].context.drawImage).toHaveBeenCalledOnce();
  });
});

describe("単調時計での期限", () => {
  it("未検出のまま5秒で共有を閉じる", async () => {
    detect.mockReturnValue(null);
    await preview();
    vi.advanceTimersByTime(4999);
    expect(source.stop).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(session.state).toMatchObject({ reason: "no-preview", confirmed: false });
    expect(source.stop).toHaveBeenCalledOnce();
  });

  it("一度検出すれば1秒後に開始を無効化し、再検出しても取得から60秒で解除する", async () => {
    await preview();
    vi.advanceTimersByTime(999);
    expect(canvases[0].width).toBe(320);
    vi.advanceTimersByTime(1);
    expect(canvases[0].width).toBe(0);
    expect(session.confirm()).toBe(false);
    vi.advanceTimersByTime(58_999);
    await videos[0].send();
    expect(canvases[0].width).toBe(320);
    vi.advanceTimersByTime(1);
    expect(session.state).toMatchObject({ reason: "not-started", confirmed: false });
    expect(session.confirm()).toBe(false);
  });

  it("タイマーが未着でも最終確認時に見本の期限を照合する", async () => {
    await preview();
    vi.spyOn(performance, "now").mockReturnValue(1000);
    expect(session.confirm()).toBe(false);
    expect(session.state).toMatchObject({ phase: "preview", image: null });
    await videos[0].send();
    expect(session.confirm()).toBe(true);
  });

  it("描画中に期限をまたいで消えた見本では最終確認を受け付けない", async () => {
    await preview();
    const now = vi.spyOn(performance, "now").mockReturnValue(999);
    canvases[0].context.drawImage.mockImplementationOnce(() => now.mockReturnValue(1000));
    await videos[0].send();
    expect(session.confirm()).toBe(false);
    expect(session.state).toMatchObject({ phase: "preview", image: null });
    await videos[0].send();
    expect(session.confirm()).toBe(true);
  });

  it("確認後は60秒の制限を外し、確認時刻から10秒で開始待ちだけを打ち切る", async () => {
    await preview();
    vi.advanceTimersByTime(59_999);
    await videos[0].send();
    expect(session.confirm()).toBe(true);
    vi.advanceTimersByTime(9999);
    expect(session.state.phase).toBe("waiting");
    vi.advanceTimersByTime(1);
    session.countdown(performance.now(), () => 140_000);
    expect(session.state).toMatchObject({ reason: "start-timeout", confirmed: true });
    expect(source.stop).toHaveBeenCalledOnce();
  });

  it("開始待ちの期限ちょうどに遅れた開始通知が先に届いても録画しない", async () => {
    await preview();
    session.confirm();
    vi.spyOn(performance, "now").mockReturnValue(10_000);
    session.countdown(10_000, () => 73_000);
    expect(session.state).toMatchObject({ phase: "stopped", reason: "start-timeout" });
  });

  it("本番の初回が1秒届かないと、見本から動画は作らない", async () => {
    await countdown();
    vi.advanceTimersByTime(1000);
    await videos[0].send();
    expect(session.state).toMatchObject({ reason: "lost", confirmed: true });
    expect(recorders).toHaveLength(0);
  });

  it("有効な画像の取得時刻から1秒で終了。検出処理や不合格の画像では延長しない", async () => {
    await countdown();
    detect.mockImplementationOnce(() => { vi.advanceTimersByTime(150); return crop; });
    await videos[0].send();
    vi.advanceTimersByTime(849);
    detect.mockReturnValueOnce(null);
    await videos[0].send();
    expect(session.state.phase).toBe("recording");
    vi.advanceTimersByTime(1);
    expect(session.state).toEqual({ phase: "finishing", reason: "lost" });
  });

  it.each(["no-preview", "lost", "timeout"])("検出中に %s の期限を迎えたら出力しない", async reason => {
    if (reason === "no-preview") {
      session.share();
      await Promise.resolve();
    } else {
      await countdown(() => reason === "timeout" ? 800 : 63_000);
    }
    const until = reason === "no-preview" ? 5000 : reason === "timeout" ? 800 : 1000;
    const time = vi.spyOn(performance, "now").mockReturnValue(until - 1);
    detect.mockImplementationOnce(() => { time.mockReturnValue(until); return crop; });
    await videos[0].send();
    expect(session.state).toMatchObject({ phase: "stopped", reason });
    expect(canvases[0].width + canvases[1].width).toBe(0);
    expect(capture).not.toHaveBeenCalled();
  });

  it("延長を同期で読み、以前の練習期限の通知では終了しない", async () => {
    let end = 800;
    await recording(() => end);
    vi.advanceTimersByTime(799);
    end += 800;
    vi.advanceTimersByTime(1);
    await videos[0].send();
    expect(session.state.phase).toBe("recording");
    vi.advanceTimersByTime(800);
    expect(session.state).toEqual({ phase: "finishing", reason: "timeout" });
  });

  it.each([
    [500, 500, "interrupted", "interrupted"],
    [500, 501, "interrupted", "interrupted"],
    [500, 501, "user", "timeout"],
    [500, 501, "settings", "timeout"],
    [1001, 1001, "interrupted", "lost"],
    [180_001, 180_001, "interrupted", "limit"],
  ] as const)("練習期限 %i、停止時刻 %i の %s は %s で一度だけ確定する", async (deadline, at, stop, reason) => {
    if (deadline > 180_000) await justBeforeLimit(deadline);
    else await recording(() => deadline);
    const recorder = recorders[0];
    vi.spyOn(performance, "now").mockReturnValue(at);
    session.stop(stop);
    const later = reason === "timeout" ? "interrupted" : "timeout";
    session.stop(later);
    expect(session.state).toEqual({ phase: "finishing", reason });
    recorder.data("end");
    recorder.onstop!();
    session.stop(later);
    expect(session.state).toMatchObject({ phase: "ready", reason, complete: reason === "timeout" });
    expect(recorder.stop).toHaveBeenCalledOnce();
  });

  async function justBeforeLimit(end: number, audio?: RecordingSound) {
    await recording(() => end, audio);
    for (let i = 0; i < 359; i++) {
      vi.advanceTimersByTime(500);
      await videos[0].send();
    }
    vi.advanceTimersByTime(499);
    expect(session.state.phase).toBe("recording");
  }

  describe.each([
    [-1, false], [0, false], [1, false], [-1, true], [0, true], [1, true],
  ] as const)("期限との差 %i ms、タイマー先着 %s", (offset, timerFirst) => {
    beforeEach(() => { stream.addTrack(new Track("audio")); });

    // タイマーを期限の1ms前で止め、どちらの通知にも同じ単調時刻を見せる。
    async function race(deadline: number, notify: () => void | Promise<void>) {
      expect(performance.now()).toBe(deadline - 1);
      const now = vi.spyOn(performance, "now").mockReturnValue(deadline + offset);
      const requests = videos[0].id;
      if (timerFirst) {
        const state = session.state;
        vi.advanceTimersByTime(1);
        expect(session.state === state).toBe(offset < 0);
      }
      await notify();
      if (!timerFirst) {
        const state = session.state;
        vi.advanceTimersByTime(1);
        expect(session.state).toBe(state);
      }
      if (session.state.phase === "stopped" || session.state.phase === "finishing") {
        expect(videos[0].id).toBe(requests);
        expect(videos[0].callback).toBeUndefined();
        expect(workers[0].terminated).toBe(1);
        for (const track of stream.tracks) expect(track.stop).toHaveBeenCalledOnce();
      }
      return now;
    }

    async function validReplyAt(deadline: number) {
      vi.advanceTimersByTime(deadline - 1 - performance.now());
      const { reply, pending } = await holdFrame();
      await race(deadline, () => { reply(); return pending; });
      expect(bitmaps.at(-1)!.closed).toBe(1);
    }

    it.each([[5000, "no-preview"], [60_000, "not-started"]] as const)(
      "見本の %i ms で有効画像が届く", async (deadline, reason) => {
        if (reason === "no-preview") {
          session.share();
          await Promise.resolve();
        } else await preview();
        const draws = canvases[0].context.drawImage.mock.calls.length;
        await validReplyAt(deadline);
        expect(canvases[0].context.drawImage).toHaveBeenCalledTimes(draws + Number(offset < 0));
        expect(session.confirm()).toBe(offset < 0);
        if (offset >= 0) expect(session.state).toMatchObject({ phase: "stopped", reason, confirmed: false });
        expect(recorders).toHaveLength(0);
      });

    it("見本の更新途絶では共有を保ち、失効した一枚を捨てて再検出を待つ", async () => {
      await preview();
      await validReplyAt(1000);
      expect(source.stop).not.toHaveBeenCalled();
      expect(canvases[0].context.drawImage).toHaveBeenCalledTimes(offset < 0 ? 2 : 1);
      expect(session.confirm()).toBe(offset < 0);
      if (offset >= 0) {
        expect(session.state).toMatchObject({ phase: "preview", image: null });
        await videos[0].send();
        expect(session.confirm()).toBe(true);
      }
    });

    it.each([
      ["開始待ち", "有効"], ["開始待ち", "不採用"], ["開始待ち", "処理失敗"],
      ["本番", "有効"], ["本番", "不採用"], ["本番", "処理失敗"],
    ])("%s に届いた旧見本の応答（%s）で現在の期限を照合する", async (stage, result) => {
      await preview();
      if (result === "不採用") detect.mockReturnValueOnce(null);
      if (result === "処理失敗") detect.mockImplementationOnce(() => { throw new Error(); });
      const { reply, pending } = await holdFrame();
      expect(session.confirm()).toBe(true);
      const waiting = stage === "開始待ち";
      if (!waiting) session.countdown(0, () => 63_000);
      const deadline = waiting ? 10_000 : 1000;
      vi.advanceTimersByTime(deadline - 1);
      await race(deadline, () => { reply(); return pending; });
      expect(recorders).toHaveLength(0);
      expect(canvases[0].context.drawImage).toHaveBeenCalledOnce();
      expect(canvases[1].context.drawImage).not.toHaveBeenCalled();
      expect(!!videos[0].callback).toBe(!waiting && offset < 0);
      if (offset < 0) {
        expect(session.state.phase).toBe(waiting ? "waiting" : "preparing");
        expect(source.stop).not.toHaveBeenCalled();
      } else {
        expect(session.state).toMatchObject({ phase: "stopped", reason: waiting ? "start-timeout" : "lost", confirmed: true });
      }
    });

    it("本番の有効画像が前回の取得から1秒で届いても、応答時刻で延命しない", async () => {
      const recorder = await recording();
      vi.advanceTimersByTime(400);
      const { reply, pending } = await holdFrame();
      vi.advanceTimersByTime(300);
      reply();
      await pending;
      await validReplyAt(1400);
      expect(canvases[1].context.drawImage).toHaveBeenCalledTimes(offset < 0 ? 3 : 2);
      if (offset < 0) {
        expect(session.state.phase).toBe("recording");
        expect(recorder.stop).not.toHaveBeenCalled();
      } else {
        expect(session.state).toEqual({ phase: "finishing", reason: "lost" });
        expect(recorder.stop).toHaveBeenCalledOnce();
        expect(recorder.initialTracks[0].stop).toHaveBeenCalledOnce();
      }
    });

    it.each(["mute", "ended"])("開始待ちの音声 %s は練習開始を取り消さない", async event => {
      const audio = sound();
      await preview(audio.api);
      expect(session.confirm()).toBe(true);
      vi.advanceTimersByTime(9999);
      await race(10_000, () => { audio.track.dispatchEvent(new Event(event)); });
      const game = vi.fn(() => 73_000);
      session.countdown(performance.now(), game);
      if (offset < 0) {
        expect(session.state.phase).toBe("preparing");
        session.stop();
      } else expect(game).not.toHaveBeenCalled();
      expect(session.state).toEqual({ phase: "stopped", reason: offset < 0 ? "user" : "start-timeout",
        confirmed: true, soundInterrupted: offset < 0 });
      expect(audio.track.stop).toHaveBeenCalledOnce();
      expect(audio.output.disconnect).toHaveBeenCalledOnce();
      expect(recorders).toHaveLength(0);
    });

    it.each([
      ["mute", 195_000, "limit"], ["ended", 195_000, "limit"],
      ["mute", 180_000, "timeout"], ["ended", 180_000, "timeout"],
    ] as const)("180秒と音声 %s、練習期限 %i で最初の理由を保つ", async (event, end, reason) => {
      const audio = sound();
      await justBeforeLimit(end, audio.api);
      const recorder = recorders[0];
      recorder.data("part");
      const now = await race(180_000, () => {
        if (event === "mute") audio.track.muted = true;
        else audio.track.readyState = "ended";
        audio.track.dispatchEvent(new Event(event));
      });
      if (offset < 0) {
        expect(session.state.phase).toBe("recording");
        expect(recorder.stop).not.toHaveBeenCalled();
        expect(source.stop).not.toHaveBeenCalled();
        now.mockReturnValue(180_000);
        vi.advanceTimersByTime(1);
      }
      expect(session.state).toEqual({ phase: "finishing", reason });
      session.stop("user");
      recorder.onstop!();
      expect(session.state).toEqual({ phase: "ready", reason, complete: reason === "timeout", soundInterrupted: offset < 0 });
      expect(recorder.stop).toHaveBeenCalledOnce();
      for (const track of [...stream.tracks, ...recorder.initialTracks]) expect(track.stop).toHaveBeenCalledOnce();
      expect(audio.output.disconnect).toHaveBeenCalledOnce();
      expect(videos[0].callback).toBeUndefined();
    });
  });

  it.each(["旧見本の画像通知", "二度目のカウントダウン"])("%s でも本番の期限を先に照合する", async event => {
    await preview();
    const late = videos[0].callback!;
    expect(session.confirm()).toBe(true);
    session.countdown(0, () => 63_000);
    vi.spyOn(performance, "now").mockReturnValue(1000);
    if (event === "旧見本の画像通知") await late();
    else session.countdown(1000, () => 64_000);
    expect(session.state).toMatchObject({ phase: "stopped", reason: "lost", confirmed: true });
    expect(source.stop).toHaveBeenCalledOnce();
    expect(videos[0].callback).toBeUndefined();
    expect(recorders).toHaveLength(0);
  });

  it("不採用の通知から次の画像の予約までに60秒に達したら、予約せずに解除する", async () => {
    await preview();
    vi.advanceTimersByTime(59_998);
    await videos[0].send();
    const requests = videos[0].id;
    const now = vi.spyOn(performance, "now").mockReturnValue(59_999);
    detect.mockReturnValueOnce(null);
    changed.mockImplementationOnce(() => now.mockReturnValue(60_000));
    await videos[0].send();
    expect(session.state).toMatchObject({ phase: "stopped", reason: "not-started" });
    expect(source.stop).toHaveBeenCalledOnce();
    expect(videos[0].id).toBe(requests);
    expect(videos[0].callback).toBeUndefined();
  });

  it.each([[180_000, "timeout"], [195_000, "limit"]] as const)("カウントダウンから180秒と練習期限 %i の優先", async (end, reason) => {
    await justBeforeLimit(end);
    vi.advanceTimersByTime(1);
    expect(session.state).toEqual({ phase: "finishing", reason });
    expect(recorders[0].stop).toHaveBeenCalledOnce();
  });

  describe.each([
    [179_999, 195_000, undefined], [180_000, 195_000, "limit"],
    [180_001, 195_000, "limit"], [180_000, 180_000, "timeout"],
  ] as const)("タイマーより先に録画データが届く時刻 %i、練習期限 %i", (at, deadline, reason) => {
    it.each(["middle", ""])("「%s」を受けて期限を照合し、同期で届く最終分まで順に残す", async part => {
      await justBeforeLimit(deadline);
      const recorder = recorders[0];
      recorder.data("first");
      recorder.stop.mockImplementationOnce(() => {
        recorder.state = "inactive";
        recorder.data("last");
        recorder.onstop!();
      });
      vi.spyOn(performance, "now").mockReturnValue(at);
      recorder.data(part);
      if (!reason) {
        expect(session.state.phase).toBe("recording");
        expect(source.stop).not.toHaveBeenCalled();
        expect(recorder.stop).not.toHaveBeenCalled();
        session.stop();
      }
      expect(source.stop).toHaveBeenCalledOnce();
      expect(recorder.stop).toHaveBeenCalledOnce();
      expect(session.state).toMatchObject({ phase: "ready", reason: reason ?? "user", complete: reason === "timeout" });
      expect(URL.createObjectURL).toHaveBeenCalledOnce();
      const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
      expect(await blob.text()).toBe("first" + part + "last");
    });
  });

  it.each([
    ["start", "lost"], ["data", "lost"], ["empty", "lost"],
    ["start", "hidden"], ["data", "changed"], ["empty", "timeout"],
  ])("録画器の %s だけでも %s を検知し、共有を閉じる", async (event, reason) => {
    const recorder = await recording(() => reason === "timeout" ? 500 : 63_000);
    if (reason === "hidden") Object.assign(document, { hidden: true });
    if (reason === "changed") source.settings.deviceId = "two";
    vi.spyOn(performance, "now").mockReturnValue(reason === "lost" ? 1000 : 500);
    if (event === "start") recorder.onstart!();
    else recorder.data(event === "empty" ? "" : "part");
    expect(session.state).toEqual({ phase: "finishing", reason });
    expect(source.stop).toHaveBeenCalledOnce();
    expect(recorder.stop).toHaveBeenCalledOnce();
    recorder.data("last");
    recorder.onstop!();
    expect(session.state).toMatchObject({ phase: "ready", reason, complete: reason === "timeout" });
  });

  it.each(["stop", "error", "too-large", "format"])("練習期限と同時の %s は録画失敗を優先する", async event => {
    const recorder = await recording(() => 500);
    recorder.data("first");
    vi.spyOn(performance, "now").mockReturnValue(500);
    if (event === "stop") {
      recorder.state = "inactive";
      recorder.onstop!();
    } else if (event === "error") recorder.onerror!();
    else if (event === "too-large") recorder.data({ size: 100_663_296 } as Blob);
    else {
      recorder.mimeType = "";
      recorder.onstart!();
    }
    const reason = event === "stop" || event === "error" ? "recorder" : event;
    expect(session.state).toMatchObject({ phase: "stopped", reason });
    expect(source.stop).toHaveBeenCalledOnce();
    expect(recorder.stop).toHaveBeenCalledTimes(event === "stop" ? 0 : 1);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it.each([5000, 5001])("画像の期限で停止後 %i ms の遅い開始通知には確定期限だけを適用する", async elapsed => {
    const recorder = await recording(() => 1500);
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    recorder.data("first");
    expect(session.state).toEqual({ phase: "finishing", reason: "lost" });
    const done = recorder.onstop!;
    now.mockReturnValue(1000 + elapsed);
    recorder.onstart!();
    if (elapsed === 5001) expect(session.state).toMatchObject({ phase: "stopped", reason: "finalize-timeout" });
    recorder.data("last");
    done();
    expect(recorder.stop).toHaveBeenCalledOnce();
    if (elapsed === 5000) {
      expect(session.state).toMatchObject({ phase: "ready", reason: "lost", complete: false });
      const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
      expect(await blob.text()).toBe("firstlast");
    } else expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it.each(["error", "discard"])("録画データの期限照合中に %s が起きたら、後の通知で復活させない", async event => {
    const deadline = vi.fn(() => 500);
    const recorder = await recording(deadline);
    const { onstart, ondataavailable, onstop, onerror } = recorder;
    deadline.mockImplementationOnce(() => {
      if (event === "error") onerror!();
      else session.discard();
      return 500;
    });
    vi.spyOn(performance, "now").mockReturnValue(500);
    recorder.data("first");
    if (event === "error") expect(session.state).toMatchObject({ phase: "stopped", reason: "recorder" });
    else expect(session.state.phase).toBe("discarded");
    const next = new Track();
    display.mockResolvedValue(new Stream([next]));
    session = new RecordingSession(changed);
    await preview();
    changed.mockClear();
    onstart!();
    ondataavailable!({ data: new Blob(["late"]) });
    onstop!();
    onerror!();
    expect(changed).not.toHaveBeenCalled();
    expect(session.state.phase).toBe("preview");
    expect(next.stop).not.toHaveBeenCalled();
    expect(source.stop).toHaveBeenCalledOnce();
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it.each([[195_000, "limit"], [180_000, "timeout"]] as const)(
    "余白の合成中に180秒に達したら直前の絵を保つ（練習期限 %i）", async (end, reason) => {
      await justBeforeLimit(end);
      detect.mockReturnValue({ ...crop, width: 160 });
      await videos[0].send();
      const output = canvases[1];
      // Canvas は同じ寸法を再代入しても画素が消える。
      const resize = vi.fn();
      for (const key of ["width", "height"] as const) {
        const value = output[key];
        Object.defineProperty(output, key, { get: () => value, set: resize });
      }
      output.context.drawImage.mockClear();
      output.context.fillRect.mockClear();
      const now = vi.spyOn(performance, "now").mockReturnValue(179_999);
      for (const canvas of canvases) {
        canvas.context.fillRect.mockImplementationOnce(() => now.mockReturnValue(180_000));
      }
      await videos[0].send();
      expect(session.state).toEqual({ phase: "finishing", reason });
      expect(output.context.drawImage).not.toHaveBeenCalled();
      expect(output.context.fillRect).not.toHaveBeenCalled();
      expect(resize).not.toHaveBeenCalled();
      expect(recorders[0].stop).toHaveBeenCalledOnce();
      recorders[0].data("last");
      recorders[0].onstop!();
      expect(session.state).toMatchObject({ phase: "ready", reason, complete: reason === "timeout" });
    });

  describe.each([
    [179_999, 180_000, undefined],
    [180_000, 180_000, "timeout"],
    [180_000, 195_000, "limit"],
  ] as const)("タイマーより先に共有通知が届く時刻 %i、練習期限 %i", (at, deadline, expired) => {
    it.each([
      ["ended", "ended"], ["mute", "muted"], ["inactive", "ended"], ["capturehandlechange", "changed"],
      ["addtrack", "changed"], ["removetrack", "changed"], ["error", "capture"],
    ] as const)("%s で期限を照合して一度だけ停止する", async (event, original) => {
      const extra = new Track("audio");
      if (event !== "addtrack") stream.tracks.push(extra);
      const recorder = await recording(() => deadline);
      const now = vi.spyOn(performance, "now");
      for (let time = 900; time < 180_000; time += 900) {
        now.mockReturnValue(time);
        await videos[0].send();
      }
      expect(session.state.phase).toBe("recording");
      now.mockReturnValue(at);
      if (event === "addtrack") stream.addTrack(extra);
      if (event === "removetrack") stream.tracks.shift();
      const target = event === "error" ? videos[0] :
        event === "inactive" || event === "addtrack" || event === "removetrack" ? stream : source;
      target.dispatchEvent(new Event(event));
      const reason = expired ?? original;
      expect(session.state).toEqual({ phase: "finishing", reason });
      for (const track of [source, extra, ...recorder.initialTracks]) expect(track.stop).toHaveBeenCalledOnce();
      now.mockReturnValue(180_001);
      session.stop("timeout");
      recorder.data("end");
      recorder.onstop!();
      expect(session.state).toMatchObject({ phase: "ready", reason, complete: reason === "timeout" });
      expect(recorder.stop).toHaveBeenCalledOnce();
    });
  });
});

describe("最初の停止とその後始末", () => {
  it.each(["一度", "毎回"])("最終確認で見本の消去が%s失敗したら共有を止め、再確認も拒む", async frequency => {
    await preview();
    const fail = () => { throw new Error(); };
    const clear = vi.fn();
    if (frequency === "一度") clear.mockImplementationOnce(fail);
    else clear.mockImplementation(fail);
    Object.defineProperty(canvases[0], "width", { set: clear });
    expect(session.confirm()).toBe(false);
    expect(session.state).toMatchObject({ phase: "stopped", reason: "capture", confirmed: false });
    for (const track of stream.getTracks()) expect(track.stop).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1300);
    expect(session.confirm()).toBe(false);
  });

  it.each(["state例外", "inactive", "停止要求済み", "stop例外"])("二重破棄でも停止要求は最大一度（%s）", async event => {
    const recorder = await recording();
    if (event === "state例外") {
      Object.defineProperty(recorder, "state", { get() { throw new Error(); } });
      recorder.stop.mockImplementation(() => {});
    }
    if (event === "inactive") recorder.state = "inactive";
    if (event === "停止要求済み") session.stop();
    if (event === "stop例外") recorder.stop.mockImplementation(() => { throw new Error(); });
    session.discard();
    session.discard();
    expect(recorder.stop).toHaveBeenCalledTimes(event === "inactive" ? 0 : 1);
    for (const track of [source, ...recorder.initialTracks]) expect(track.stop).toHaveBeenCalledOnce();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  describe.each(["一度", "毎回"])("getTracks が%s失敗する場合", frequency => {
    function failEnumeration(target: Stream) {
      const get = vi.spyOn(target, "getTracks");
      const fail = () => { throw new Error(); };
      if (frequency === "一度") get.mockImplementationOnce(fail);
      else get.mockImplementation(fail);
    }

    it.each(["discard", "pagehide", "許可時", "録画停止時"])("%s に共有元の映像と音を一度ずつ止める", async event => {
      if (event === "録画停止時") await recording();
      const extra = new Track("audio");
      stream.addTrack(extra);
      failEnumeration(stream);
      if (event === "録画停止時") {
        session.stop();
        expect(session.state).toEqual({ phase: "finishing", reason: "user" });
        expect(recorders[0].stop).toHaveBeenCalledOnce();
      } else {
        expect(session.share()).toBe(true);
        if (event === "discard") session.discard();
        if (event === "pagehide") window.dispatchEvent(new Event("pagehide"));
        await Promise.resolve();
        if (event === "許可時") expect(session.state).toMatchObject({ phase: "stopped", reason: "capture" });
        else expect(session.state.phase).toBe("discarded");
        expect(videos).toHaveLength(0);
      }
      for (const track of [source, extra]) {
        expect(track.stop).toHaveBeenCalledOnce();
        expect(track.readyState).toBe("ended");
      }
    });

    it("録画用 Canvas の構成が分からなければ開始せず、映像と練習音を一度ずつ止める", async () => {
      const audio = sound();
      await countdown(undefined, audio.api);
      const video = new Track();
      const output = new Stream([video]);
      failEnumeration(output);
      capture.mockReturnValueOnce(output);
      await videos[0].send();
      expect(session.state).toMatchObject({ phase: "stopped", reason: "recorder" });
      expect(recorders).toHaveLength(0);
      for (const track of [source, video, audio.track]) expect(track.stop).toHaveBeenCalledOnce();
      expect(audio.output.disconnect).toHaveBeenCalledOnce();
    });
  });

  it("遅い許可の列挙や映像停止で例外が起きても音を止め、停止中に始まった次の回を保つ", async () => {
    const old = session;
    const extra = new Track("audio");
    stream.addTrack(extra);
    vi.spyOn(stream, "getTracks").mockImplementation(() => { throw new Error(); });
    old.share();
    old.discard();
    const next = new Track();
    display.mockResolvedValue(new Stream([next]));
    session = new RecordingSession(changed);
    source.stop.mockImplementationOnce(() => {
      session.share();
      throw new Error();
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(old.state.phase).toBe("discarded");
    expect(source.stop).toHaveBeenCalledTimes(2);
    expect(source.readyState).toBe("ended");
    expect(extra.stop).toHaveBeenCalledOnce();
    expect(session.state.phase).toBe("preview");
    expect(next.stop).not.toHaveBeenCalled();
  });

  it.each(["mute", "ended", "capturehandlechange", "inactive", "hidden", "settings", "device", "surface", "removetrack"])(
    "%s で即時に閉じ、後からの時間切れでも途中までのまま", async event => {
      const recorder = await recording();
      const late = videos[0].callback!;
      if (event === "settings") session.stop(event);
      else if (event === "hidden") {
        Object.assign(document, { hidden: true });
        document.dispatchEvent(new Event("visibilitychange"));
      } else if (event === "device") {
        source.settings.deviceId = "two";
        source.dispatchEvent(new Event("configurationchange"));
      } else if (event === "surface") {
        source.settings.displaySurface = "monitor";
        await videos[0].send();
      } else if (event === "inactive" || event === "removetrack") {
        if (event === "removetrack") stream.tracks.pop();
        stream.dispatchEvent(new Event(event));
      } else source.dispatchEvent(new Event(event));
      expect(session.state.phase).toBe("finishing");
      const first = session.state;
      late();
      session.stop("timeout");
      expect(session.state).toBe(first);
      expect(detect).toHaveBeenCalledTimes(2);
      expect(source.stop).toHaveBeenCalledOnce();
      expect(videos[0].srcObject).toBeNull();
      expect(videos[0].callback).toBeUndefined();
      expect(recorder.stop).toHaveBeenCalledOnce();
      expect(recorder.stream.tracks[0].stop).toHaveBeenCalledOnce();
      recorder.data("end");
      recorder.onstop!();
      expect(session.state).toMatchObject({ phase: "ready", complete: false });
    });

  it("共有通知で練習期限の取得に失敗しても、共有と録画を停止する", async () => {
    const deadline = vi.fn(() => 63_000);
    const recorder = await recording(deadline);
    deadline.mockClear().mockImplementationOnce(() => { throw new Error(); });
    source.dispatchEvent(new Event("ended"));
    expect(deadline).toHaveBeenCalledOnce();
    expect(session.state.phase).toBe("finishing");
    expect(source.stop).toHaveBeenCalledOnce();
    expect(recorder.initialTracks[0].stop).toHaveBeenCalledOnce();
    expect(recorder.stop).toHaveBeenCalledOnce();
    recorder.data("part");
    recorder.onstop!();
    expect(session.state).toMatchObject({ phase: "ready", complete: false });
  });

  it("共有元の停止が初回だけ例外なら再試行し、録画器は一度だけ止める", async () => {
    const recorder = await recording();
    source.stop.mockImplementationOnce(() => { throw new Error(); });
    session.stop();
    expect(source.stop).toHaveBeenCalledTimes(2);
    expect(source.readyState).toBe("ended");
    expect(recorder.stop).toHaveBeenCalledOnce();
  });

  it("共有元が終了した後に停止処理が例外を投げても再試行しない", async () => {
    const recorder = await recording();
    source.stop.mockImplementationOnce(() => {
      source.readyState = "ended";
      throw new Error();
    });
    session.stop();
    expect(source.stop).toHaveBeenCalledOnce();
    expect(recorder.stop).toHaveBeenCalledOnce();
  });

  it.each(["getTracks", "stop"])("addtrack 通知で %s が例外でも追加トラックと録画器を一度ずつ止める", async failure => {
    const recorder = await recording();
    const extra = new Track();
    stream.addTrack(extra);
    const fail = () => { throw new Error(); };
    if (failure === "getTracks") vi.spyOn(stream, "getTracks").mockImplementation(fail);
    else source.stop.mockImplementation(fail);
    stream.dispatchEvent(Object.assign(new Event("addtrack"), { track: extra }));
    session.stop();
    expect(session.state).toEqual({ phase: "finishing", reason: "changed" });
    expect(source.stop).toHaveBeenCalledTimes(failure === "stop" ? 2 : 1);
    expect(extra.stop).toHaveBeenCalledOnce();
    expect(extra.readyState).toBe("ended");
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(recorder.initialTracks[0].stop).toHaveBeenCalledOnce();
  });

  it("追加された共有元トラックも解除する。途中の例外が後始末を妨げない", async () => {
    const audio = sound();
    const recorder = await recording(undefined, audio.api);
    const extra = new Track();
    stream.tracks.push(extra);
    const fail = () => { throw new Error(); };
    source.stop.mockImplementation(fail);
    videos[0].pause.mockImplementation(fail);
    audio.output.disconnect.mockImplementation(fail);
    recorder.stop.mockImplementation(fail);
    stream.dispatchEvent(new Event("addtrack"));
    expect(session.state).toMatchObject({ phase: "stopped", reason: "recorder" });
    expect(source.stop).toHaveBeenCalledTimes(2);
    expect(extra.stop).toHaveBeenCalledOnce();
    expect(audio.track.stop).toHaveBeenCalledOnce();
    expect(videos[0].srcObject).toBeNull();
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(recorder.stream.tracks[0].stop).toHaveBeenCalledOnce();
  });

  it("受付中に共有を停止した後のカウントダウンで再開しない", async () => {
    await preview();
    session.confirm();
    session.stop();
    session.countdown(performance.now(), () => 63_000);
    expect(session.state).toEqual({ phase: "stopped", reason: "user", confirmed: true, soundInterrupted: false });
    expect(recorders).toHaveLength(0);
  });

  it("録画トラック取得時に破棄したら遅れて取得したトラックも止める", async () => {
    await countdown();
    const track = new Track();
    capture.mockImplementationOnce(() => {
      session.discard();
      return new Stream([track]);
    });
    await videos[0].send();
    expect(session.state.phase).toBe("discarded");
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("音の後始末中の破棄は確定待ちより優先する", async () => {
    const audio = sound();
    const recorder = await recording(undefined, audio.api);
    audio.output.disconnect.mockImplementationOnce(() => session.discard());
    session.stop();
    expect(session.state.phase).toBe("discarded");
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(audio.track.stop).toHaveBeenCalledOnce();
  });

  it("期限で停止中に共有元と音の ended が同期で届いても、再照合せず一度だけ停止する", async () => {
    const audio = sound();
    const deadline = vi.fn(() => 1000);
    for (const track of [source, audio.track]) {
      // 解除前に受け付けた ended が stop の中で届く場合も試す。
      const add = track.addEventListener.bind(track);
      vi.spyOn(track, "addEventListener").mockImplementation((name, listener, options) =>
        add(name, listener, name === "ended" ? undefined : options));
      track.stop.mockImplementationOnce(() => {
        track.readyState = "ended";
        track.dispatchEvent(new Event("ended"));
      });
    }
    const recorder = await recording(deadline, audio.api);
    deadline.mockClear();
    vi.spyOn(performance, "now").mockReturnValue(1000);
    audio.track.muted = true;
    audio.track.dispatchEvent(new Event("mute"));
    expect(deadline).toHaveBeenCalledOnce();
    expect(session.state).toEqual({ phase: "finishing", reason: "timeout" });
    for (const track of [source, ...recorder.initialTracks]) expect(track.stop).toHaveBeenCalledOnce();
    expect(recorder.stop).toHaveBeenCalledOnce();
    recorder.data("last");
    recorder.onstop!();
    expect(session.state).toEqual({ phase: "ready", reason: "timeout", complete: true, soundInterrupted: false });
  });

  it.each([
    ["開始通知", "lost"], ["通知なし", "lost"], ["エラー", "recorder"],
  ])("start が戻る前に期限に達したら録画中に戻さない（%s）", async (event, reason) => {
    await countdown();
    vi.advanceTimersByTime(999);
    vi.stubGlobal("MediaRecorder", class extends Recorder {
      constructor(stream: Stream, options: MediaRecorderOptions) {
        super(stream, options);
        this.start.mockImplementationOnce(() => {
          this.state = "recording";
          vi.spyOn(performance, "now").mockReturnValue(1000);
          if (event === "開始通知") this.onstart!();
          if (event === "エラー") this.onerror!();
        });
      }
    });
    await videos[0].send();
    expect(session.state).toMatchObject({ phase: "stopped", reason });
    expect(changed).not.toHaveBeenCalledWith(expect.objectContaining({ phase: "recording" }));
    expect(source.stop).toHaveBeenCalledOnce();
    expect(recorders[0].initialTracks[0].stop).toHaveBeenCalledOnce();
    expect(recorders[0].stop).toHaveBeenCalledOnce();
  });

  it.each(["constructor", "start", "error"])("録画器の %s 失敗で入力と出力をすべて解放", async failure => {
    const audio = sound();
    await countdown(undefined, audio.api);
    vi.stubGlobal("MediaRecorder", class extends Recorder {
      constructor(stream: Stream, options: MediaRecorderOptions) {
        super(stream, options);
        if (failure === "constructor") throw new Error();
        if (failure === "start") this.start.mockImplementation(() => { throw new Error(); });
      }
    });
    await videos[0].send();
    if (failure === "error") recorders[0].onerror!();
    expect(session.state).toMatchObject({ phase: "stopped", reason: "recorder", confirmed: true });
    expect(source.stop).toHaveBeenCalledOnce();
    expect(audio.output.disconnect).toHaveBeenCalledOnce();
    expect(audio.track.stop).toHaveBeenCalledOnce();
    expect(recorders[0].initialTracks[0].stop).toHaveBeenCalledOnce();
    expect(recorders[0].stop).toHaveBeenCalledTimes(failure === "error" ? 1 : 0);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});

describe("この回の練習音", () => {
  it("音あり形式だけに対応する場合は音の再開も共有要求もしない", () => {
    vi.spyOn(Recorder, "isTypeSupported").mockImplementation(type => /mp4a|opus/.test(type));
    const { api } = sound();
    expect(session.share(api)).toBe(false);
    expect(display).not.toHaveBeenCalled();
    expect(api.resume).not.toHaveBeenCalled();
    expect(session.state.phase).toBe("idle");
  });

  it("初回採用前に音が終わったら共有前に確認した無音形式で収録する", async () => {
    const supported = vi.spyOn(Recorder, "isTypeSupported")
      .mockImplementation(type => type.includes("mp4a") || type === "video/webm;codecs=vp8");
    const { api, track } = sound();
    await countdown(undefined, api);
    expect(supported).toHaveBeenCalledWith("video/webm;codecs=vp8");
    supported.mockClear();
    track.readyState = "ended";
    track.dispatchEvent(new Event("ended"));
    await videos[0].send();
    expect(supported).not.toHaveBeenCalled();
    expect(recorders[0].mimeType).toBe("video/webm;codecs=vp8");
    expect(recorders[0].initialTracks.map(t => t.kind)).toEqual(["video"]);
    session.stop();
    recorders[0].data("part");
    recorders[0].onstop!();
    expect(session.state).toMatchObject({ phase: "ready", soundInterrupted: true });
  });

  it("Web Audio の再開時の同期例外も音の準備失敗として扱う", () => {
    const { api } = sound();
    api.resume.mockImplementation(() => { throw new Error(); });
    session.share(api);
    expect(session.state).toMatchObject({ phase: "stopped", reason: "sound", confirmed: false });
  });

  it("見本の表示中に期限を迎えたら、練習音の準備を始めない", async () => {
    const { api } = sound();
    expect(session.share(api)).toBe(true);
    await Promise.resolve();
    const now = vi.spyOn(performance, "now").mockReturnValue(4999);
    changed.mockImplementationOnce(() => now.mockReturnValue(5999));
    await videos[0].send();
    expect(session.state).toMatchObject({ phase: "preview", image: null, soundPending: true });
    expect(api.prepare).not.toHaveBeenCalled();
    await videos[0].send();
    expect(api.prepare).toHaveBeenCalledOnce();
  });

  it.each(["成功", "失敗"])("見本の60秒の期限に届いた音の準備結果（%s）で停止理由を変えない", async result => {
    const { api, output, track } = sound();
    const pending = deferred<void>();
    api.prepare.mockImplementationOnce(async () => {
      await pending.promise;
      if (result === "失敗") throw new Error();
      return output;
    });
    await preview(api);
    expect(session.state).toMatchObject({ phase: "preview", soundPending: true });
    vi.spyOn(performance, "now").mockReturnValue(60_000);
    pending.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(session.state).toEqual({ phase: "stopped", reason: "not-started", confirmed: false, soundInterrupted: false });
    expect(source.stop).toHaveBeenCalledOnce();
    expect(videos[0].callback).toBeUndefined();
    if (result === "成功") {
      expect(output.disconnect).toHaveBeenCalledOnce();
      expect(track.stop).toHaveBeenCalledOnce();
    }
  });
  it("クリック中に再開し、合格後の準備を待ち、収録前に接続する。停止時に切り離す", async () => {
    const { api, output, track } = sound();
    const prepared = deferred<typeof output>();
    api.prepare.mockReturnValue(prepared.promise);
    session.share(api);
    expect(api.resume).toHaveBeenCalledOnce();
    expect(display).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(api.prepare).not.toHaveBeenCalled();
    await videos[0].send();
    await videos[0].send();
    expect(api.prepare).toHaveBeenCalledOnce();
    expect(session.confirm()).toBe(false);
    prepared.resolve(output);
    await Promise.resolve();
    expect(session.confirm()).toBe(true);
    session.countdown(0, () => 63_000);
    await videos[0].send();
    expect(recorders[0].initialTracks[1]).toBe(track);
    expect(recorders[0].mimeType).toContain("mp4a");
    session.stop();
    expect(api.prepare.mock.calls[0][0].aborted).toBe(true);
    expect(output.disconnect).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it.each(["resume", "prepare", "muted", "mute", "ended"])("最終確認前の %s で解除。次回は音を自動で選ばない", async failure => {
    const { api, track } = sound();
    if (failure === "resume") api.resume.mockRejectedValue(new Error());
    if (failure === "prepare") api.prepare.mockRejectedValue(new Error());
    if (failure === "muted") track.muted = true;
    session.share(api);
    await Promise.resolve();
    await videos[0]?.send();
    await Promise.resolve();
    if (failure === "mute" || failure === "ended") track.dispatchEvent(new Event(failure));
    expect(session.state).toEqual({ phase: "stopped", reason: "sound", confirmed: false, soundInterrupted: false });
    expect(source.stop).toHaveBeenCalledOnce();
    expect(session.confirm()).toBe(false);
    session = new RecordingSession(changed);
    display.mockResolvedValue(new Stream([new Track()]));
    const recorder = await recording();
    expect(recorder.stream.tracks).toHaveLength(1);
    expect(api.resume).toHaveBeenCalledOnce();
  });

  it.each(["mute", "ended"])("開始受付待ちの音途絶 %s は録画だけ停止した回に限って通知する", async event => {
    const { api, track } = sound();
    await preview(api);
    expect(session.confirm()).toBe(true);
    track.dispatchEvent(new Event(event));
    expect(session.state.phase).toBe("waiting");
    session.stop();
    expect(changed).toHaveBeenLastCalledWith({
      phase: "stopped", reason: "user", confirmed: true, soundInterrupted: true,
    });
    expect(recorders).toHaveLength(0);

    session = new RecordingSession(changed);
    display.mockResolvedValue(new Stream([new Track()]));
    await preview(sound().api);
    expect(session.confirm()).toBe(true);
    session.stop();
    expect(changed).toHaveBeenLastCalledWith({
      phase: "stopped", reason: "user", confirmed: true, soundInterrupted: false,
    });
  });

  it.each(["before", "mute", "ended"])("最終確認後の音途絶 %s は映像を止めずに結果に残す", async event => {
    const { api, track } = sound();
    await countdown(undefined, api);
    if (event !== "before") await videos[0].send();
    if (event === "mute") track.muted = true;
    else track.readyState = "ended";
    track.dispatchEvent(new Event(event === "mute" ? "mute" : "ended"));
    await videos[0].send();
    expect(recorders[0].stream.tracks).toHaveLength(event === "before" ? 1 : 2);
    expect(session.state.phase).toBe("recording");
    session.stop("interrupted");
    recorders[0].data("part");
    recorders[0].onstop!();
    expect(session.state).toMatchObject({ phase: "ready", soundInterrupted: true, reason: "interrupted" });
  });

  it("古い音の準備完了ではその出力だけを解放する", async () => {
    const { api, output, track } = sound();
    const pending = deferred<typeof output>();
    api.prepare.mockReturnValue(pending.promise);
    await preview(api);
    session.discard();
    session = new RecordingSession(changed);
    display.mockResolvedValue(new Stream([new Track()]));
    await recording();
    changed.mockClear();
    pending.resolve(output);
    await Promise.resolve();
    expect(changed).not.toHaveBeenCalled();
    expect(output.disconnect).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(session.state.phase).toBe("recording");
  });
});

describe("確定、ダウンロード、破棄", () => {
  const handlers = ["onerror", "onstop", "ondataavailable", "onstart"] as const;
  it.each(handlers)("%s の解除だけが例外でもほかの3件を解除し動画を確定する", async failed => {
    const recorder = await recording();
    session.stop();
    recorder.data("last");
    const done = recorder.onstop!;
    const reject = vi.fn(() => { throw new Error(); });
    Object.defineProperty(recorder, failed, { set: reject });
    done();
    expect(reject).toHaveBeenCalledExactlyOnceWith(null);
    for (const name of handlers) {
      if (name !== failed) expect(recorder[name]).toBeNull();
    }
    expect(session.state).toMatchObject({ phase: "ready", reason: "user" });
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
  });

  it.each(["収録中", "停止要求後"])("仮のMP4と異なるWebMデータを%sのWebM開始通知で確定できる", async phase => {
    const recorder = await recording();
    expect(recorder.mimeType).toMatch(/^video\/mp4/);
    const done = recorder.onstop!;
    recorder.data(new Blob(["first"], { type: "video/webm" }));
    expect(session.state.phase).toBe("recording");
    if (phase === "停止要求後") {
      session.stop("timeout");
      vi.advanceTimersByTime(5000);
    }
    recorder.mimeType = "video/webm";
    recorder.onstart!();
    if (phase === "収録中") session.stop("timeout");
    recorder.data(new Blob(["last"]));
    recorder.mimeType = "";
    done();
    done();
    expect(session.state).toMatchObject({ phase: "ready", reason: "timeout", complete: true });
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    expect(blob.type).toBe("video/webm");
    expect(await blob.text()).toBe("firstlast");
  });

  it.each(["同期通知", "通知なし"])("start 内の%sで形式が決まる場合は終了時に読み直さない", async mode => {
    vi.stubGlobal("MediaRecorder", class extends Recorder {
      constructor(stream: Stream, options: MediaRecorderOptions) {
        super(stream, options);
        this.start.mockImplementationOnce(() => {
          this.state = "recording";
          if (mode === "同期通知") {
            this.mimeType = "video/webm";
            this.onstart!();
          }
          this.mimeType = "";
        });
      }
    });
    const recorder = await recording();
    recorder.data(new Blob(["part"], { type: "video/webm" }));
    session.stop();
    expect(session.state.phase).toBe("finishing");
    recorder.mimeType = "video/webm";
    recorder.onstop!();
    if (mode === "同期通知") {
      expect(session.state.phase).toBe("ready");
      expect(session.download()).toBe(true);
      expect(link.download).toBe("dakenbu-typing.webm");
    } else {
      expect(session.state).toMatchObject({ phase: "stopped", reason: "format" });
      expect(URL.createObjectURL).not.toHaveBeenCalled();
    }
  });

  it("開始通知がなく仮のMP4と異なる場合は終了通知で破棄する", async () => {
    const recorder = await recording();
    recorder.data(new Blob(["part"], { type: "video/webm" }));
    session.stop();
    expect(session.state.phase).toBe("finishing");
    recorder.onstop!();
    expect(session.state).toMatchObject({ phase: "stopped", reason: "format" });
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it.each(["unknown", "mismatch"])("実形式が不明かデータと異なる場合は保存候補にしない %s", async mode => {
    const recorder = await recording();
    recorder.mimeType = mode === "unknown" ? "" : "video/webm";
    recorder.onstart!();
    recorder.data(new Blob(["part"], { type: "video/mp4" }));
    expect(session.state).toMatchObject({ phase: "stopped", reason: "format" });
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it.each([
    ["収録中", "video/webm"],
    ["停止要求後", "video/webm"],
    ["収録中", ""],
  ])("MP4受理後に%sの開始通知で形式が「%s」なら破棄する", async (phase, type) => {
    const recorder = await recording();
    const done = recorder.onstop!;
    recorder.data(new Blob(["first"]));
    recorder.data(new Blob(["part"], { type: "video/mp4" }));
    if (phase === "停止要求後") session.stop("timeout");
    recorder.mimeType = type;
    recorder.onstart!();
    expect(session.state).toMatchObject({ phase: "stopped", reason: "format" });
    done();
    expect(session.state).toMatchObject({ phase: "stopped", reason: "format" });
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(session.download()).toBe(false);
  });

  it("MP4受理後の開始通知でcodecだけが変わってもMP4で保存できる", async () => {
    const recorder = await recording();
    recorder.data(new Blob(["first"], { type: "video/mp4;codecs=avc1" }));
    recorder.data(new Blob(["part"]));
    recorder.mimeType = "video/mp4;codecs=hvc1";
    recorder.onstart!();
    session.stop("timeout");
    recorder.onstop!();
    expect(session.state.phase).toBe("ready");
    expect(session.download()).toBe(true);
    expect(link.download).toBe("dakenbu-typing.mp4");
  });

  it.each(["mp4", "webm"])("実形式 %s で最終分まで一度だけ確定し、再生せずに保存を再試行できる", async ext => {
    const recorder = await recording();
    recorder.mimeType = ext === "mp4" ? "video/mp4;codecs=avc1" : 'video/webm; codecs="vp8"';
    recorder.onstart!();
    recorder.data("first");
    session.stop("timeout");
    session.stop("user");
    expect(session.download()).toBe(false);
    recorder.data(new Blob());
    recorder.data(new Blob(["last"], { type: "video/" + ext }));
    recorder.mimeType = "";
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(4999);
    const done = recorder.onstop!;
    done();
    done();
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    expect(await blob.text()).toBe("firstlast");
    expect(blob.type).toMatch(new RegExp("^video/" + ext));
    expect(session.state).toEqual({ phase: "ready", reason: "timeout", complete: true, soundInterrupted: false });
    expect(videos).toHaveLength(1);
    expect(videos[0].play).toHaveBeenCalledOnce();
    expect(videos[0].srcObject).toBeNull();
    expect(link.click).not.toHaveBeenCalled();
    link.click.mockImplementationOnce(() => { throw new Error(); });
    expect(session.download()).toBe(false);
    expect(session.download()).toBe(true);
    expect(session.download()).toBe(true);
    expect(link.click).toHaveBeenCalledTimes(3);
    expect(link.download).toBe("dakenbu-typing." + ext);
    expect(link.href).toBe("blob:local");
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    session.discard();
    session.discard();
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:local");
    expect(session.download()).toBe(false);
    expect(link.click).toHaveBeenCalledTimes(3);
  });

  it.each(["exact", "during", "last"])("最終分込みで96 MiBまで。1バイト超過なら全体を破棄 %s", async when => {
    const recorder = await recording();
    const mib = new Blob([new Uint8Array(1024 * 1024)]);
    recorder.data(new Blob(Array<Blob>(95).fill(mib)));
    if (when !== "exact") recorder.data(mib);
    const done = recorder.onstop!;
    if (when === "during") recorder.data("x");
    session.stop();
    if (when === "exact") recorder.data(mib);
    if (when === "last") recorder.data("x");
    done();
    expect(recorder.stop).toHaveBeenCalledOnce();
    if (when === "exact") {
      expect(session.state.phase).toBe("ready");
      expect(vi.mocked(URL.createObjectURL).mock.calls[0][0]).toHaveProperty("size", 100663296);
    } else {
      expect(session.state).toMatchObject({ phase: "stopped", reason: "too-large" });
      expect(URL.createObjectURL).not.toHaveBeenCalled();
      expect(source.stop).toHaveBeenCalledOnce();
    }
  });

  it.each([[4999, false], [4999, true], [5000, false], [5000, true]] as const)(
    "停止から %i ms の最終データと停止通知を受け付ける（タイマー先着 %s）", async (elapsed, timerFirst) => {
      const recorder = await recording();
      recorder.data("first");
      session.stop();
      const done = recorder.onstop!;
      const schedule = vi.spyOn(window, "setTimeout");
      vi.spyOn(performance, "now").mockReturnValue(elapsed);
      if (timerFirst) {
        vi.advanceTimersByTime(5000);
        expect(schedule).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 1);
      }
      recorder.data("last");
      done();
      expect(session.state).toMatchObject({ phase: "ready", reason: "user", complete: false });
      expect(recorder.stop).toHaveBeenCalledOnce();
      expect(URL.createObjectURL).toHaveBeenCalledOnce();
      const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
      expect(await blob.text()).toBe("firstlast");
      expect(vi.getTimerCount()).toBe(0);
    });

  it.each([
    ["recorder", 5000], ["discard", 5000], ["too-large", 5000], ["empty", 5000],
    ["recorder", 5001], ["discard", 5001], ["too-large", 5001],
  ] as const)(
    "練習期限後の %s では停止から %i ms の通知でも動画を残さない", async (failure, elapsed) => {
      const recorder = await recording(() => 500);
      if (failure !== "empty") recorder.data("first");
      vi.advanceTimersByTime(500);
      expect(session.state).toEqual({ phase: "finishing", reason: "timeout" });
      const done = recorder.onstop!;
      vi.spyOn(performance, "now").mockReturnValue(500 + elapsed);
      if (failure === "recorder") recorder.onerror!();
      if (failure === "discard") session.discard();
      if (failure === "too-large") {
        const mib = new Blob([new Uint8Array(1024 * 1024)]);
        recorder.data(new Blob(Array<Blob>(96).fill(mib)));
      }
      done();
      if (failure === "discard") expect(session.state.phase).toBe("discarded");
      else if (elapsed === 5000) expect(session.state).toMatchObject({ phase: "stopped", reason: failure });
      else expect(session.state.phase).toBe("stopped");
      expect(URL.createObjectURL).not.toHaveBeenCalled();
      expect(recorder.stop).toHaveBeenCalledOnce();
    });

  it.each(["recorder", "empty", "format", "finalize-timeout", "late-stop"])("失敗 %s は後着の通知より優先", async failure => {
    const recorder = await recording();
    const data = recorder.ondataavailable!;
    const done = recorder.onstop!;
    if (failure !== "empty") recorder.data("first");
    session.stop();
    if (failure === "recorder") recorder.onerror!();
    if (failure === "format") recorder.data(new Blob(["?"], { type: "application/octet-stream" }));
    if (failure === "finalize-timeout") {
      vi.advanceTimersByTime(5001);
      expect(session.state).toMatchObject({ phase: "stopped", reason: "finalize-timeout" });
    }
    if (failure === "late-stop") vi.spyOn(performance, "now").mockReturnValue(5001);
    done();
    data({ data: new Blob(["late"]) });
    done();
    const reason = failure === "late-stop" ? "finalize-timeout" : failure;
    expect(session.state).toEqual({ phase: "stopped", reason, confirmed: true, soundInterrupted: false });
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(recorder.stop).toHaveBeenCalledOnce();
  });

  it.each(["pagehide", "popstate", "hashchange", "discard"])("確定中の %s で破棄し、復帰後も復活しない", async event => {
    const recorder = await recording();
    const late = recorder.onstop!;
    recorder.data("first");
    session.stop();
    if (event === "discard") session.discard();
    else window.dispatchEvent(new Event(event));
    window.dispatchEvent(new Event("pageshow"));
    late();
    expect(session.state.phase).toBe("discarded");
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(recorder.stop).toHaveBeenCalledOnce();
  });

  it.each(["pagehide", "popstate", "hashchange"])("途中までの動画をダウンロードでき、%s で解放する", async event => {
    const recorder = await recording();
    session.stop("settings");
    recorder.data("part");
    recorder.onstop!();
    expect(session.state).toMatchObject({ phase: "ready", reason: "settings", complete: false });
    expect(session.download()).toBe(true);
    window.dispatchEvent(new Event(event));
    window.dispatchEvent(new Event("pageshow"));
    expect(session.state.phase).toBe("discarded");
    expect(session.download()).toBe(false);
    expect(link.click).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:local");
  });

  it.each(["finishing", "ready"])("%s から別の回に移ると動画を破棄し、古い録画器の応答を無視する", async phase => {
    const recorder = await recording();
    const { onerror, ondataavailable, onstop } = recorder;
    session.stop();
    recorder.data("movie");
    if (phase === "ready") onstop!();
    expect(session.state.phase).toBe(phase);
    const old = session;
    session = new RecordingSession(changed);
    display.mockResolvedValue(new Stream([new Track()]));
    await recording();
    changed.mockClear();
    ondataavailable!({ data: new Blob(["late"]) });
    onstop!();
    onerror!();
    expect(old.state.phase).toBe("discarded");
    expect(old.download()).toBe(false);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(phase === "ready" ? 1 : 0);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(phase === "ready" ? 1 : 0);
    expect(changed).not.toHaveBeenCalled();
    expect(session.state.phase).toBe("recording");
  });
});
