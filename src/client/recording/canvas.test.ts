import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RecordingCanvas } from "./canvas";
import type { CropReply, CropRequest } from "./crop-worker";
import { recordingMarker } from "./frame";

class TestWorker {
  onmessage!: (event: { data: CropReply }) => void;
  postMessage = vi.fn<(request: CropRequest, transfer: Transferable[]) => void>();
  terminate = vi.fn();
  constructor(readonly url: URL, readonly options: WorkerOptions) { worker = this; }
  reply(bitmap: ImageBitmap | null, id = this.postMessage.mock.calls.at(-1)![0].id) {
    this.onmessage({ data: { id, bitmap } });
  }
}

class Frame {
  close = vi.fn();
  readonly displayWidth: number;
  constructor(readonly source: HTMLVideoElement) {
    this.displayWidth = source.videoWidth;
    frames.push(this);
  }
}

function image(width = 321, height = 161): ImageBitmap {
  return { width, height, close: vi.fn() };
}

const video = { videoWidth: 2000 } as HTMLVideoElement;
const preview = { runId: 7, phase: "preview" } as const;
const live = { runId: 7, phase: "live" } as const;
const frames: Frame[] = [];
const accept = vi.fn(() => true);
const fail = vi.fn();
let worker: TestWorker;
let canvas: RecordingCanvas;

beforeEach(() => {
  vi.stubGlobal("window", { innerWidth: 1000 });
  vi.stubGlobal("document", { createElement() {
    const context = { drawImage: vi.fn(), fillRect: vi.fn() };
    return { getContext: () => context };
  } });
  vi.stubGlobal("Worker", TestWorker);
  vi.stubGlobal("VideoFrame", Frame);
  canvas = new RecordingCanvas(fail);
});

afterEach(() => {
  canvas.close();
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(fail).not.toHaveBeenCalled();
  frames.length = 0;
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("同じ配信元のモジュールに、窓幅にかかわらず識別番号と対象と移譲する一枚だけを送る", async () => {
  expect(worker.options).toEqual({ type: "module" });
  expect(worker.url.origin).toBe(new URL(import.meta.url).origin);
  expect(worker.url.protocol).toBe(new URL(import.meta.url).protocol);
  expect(worker.url.pathname).toMatch(/\/crop-worker\.ts$/);
  expect(worker.postMessage).not.toHaveBeenCalled();
  const first = canvas.draw(video, preview, accept);
  window.innerWidth = 800;
  expect(await canvas.draw(video, live, accept)).toBe(false);
  expect(frames).toHaveLength(1);
  expect(frames[0].source).toBe(video);
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith(
    { id: expect.any(Number), frame: frames[0], target: preview }, [frames[0]]);
  expect(accept).not.toHaveBeenCalled();
  const bitmap = image();
  worker.reply(bitmap);
  expect(await first).toBe(true);
  expect(canvas.preview).toMatchObject({ width: 321, height: 161 });
  expect(canvas.preview.getContext("2d")!.globalCompositeOperation).toBe("copy");
  expect(canvas.preview.getContext("2d")!.drawImage).toHaveBeenCalledExactlyOnceWith(bitmap, 0, 0);
  expect(bitmap.close).toHaveBeenCalledOnce();
  expect(canvas.output.width).toBe(0);
});

it("古い応答が重複しても次の応答を横取りせず、大きな枠から小さな枠に変わると余白を塗り直す", async () => {
  const output = canvas.output.getContext("2d")!;
  const first = canvas.draw(video, live, accept);
  const oldId = worker.postMessage.mock.calls[0][0].id;
  const initial = image(1719, 859);
  worker.reply(initial);
  expect(await first).toBe(true);
  expect(initial.close).toHaveBeenCalledOnce();
  const second = canvas.draw(video, live, accept);
  const stale = image(500, 200);
  worker.reply(stale, oldId);
  expect(stale.close).toHaveBeenCalledOnce();
  expect(output.drawImage).toHaveBeenCalledOnce();
  const current = image(160, 160);
  worker.reply(current);
  expect(await second).toBe(true);
  expect(canvas.output).toMatchObject({ width: 1720, height: 1140 });
  expect(output.fillRect).not.toHaveBeenCalled();
  expect(output.drawImage).toHaveBeenCalledTimes(2);
  const composed = vi.mocked(output.drawImage).mock.calls[0][0] as HTMLCanvasElement;
  expect(composed).not.toBe(canvas.output);
  expect(composed).not.toBe(canvas.preview);
  expect(composed).toMatchObject({ width: 1720, height: 1140 });
  const work = composed.getContext("2d")!;
  expect(work.fillStyle).toBe(recordingMarker.light);
  expect(work.fillRect).toHaveBeenCalledTimes(2);
  expect(work.drawImage).toHaveBeenCalledTimes(2);
  expect(work.drawImage).toHaveBeenNthCalledWith(1, initial, 0, 140);
  expect(work.drawImage).toHaveBeenNthCalledWith(2, current, 700, 410, 320, 320);
  for (const i of [0, 1]) {
    expect(work.fillRect).toHaveBeenNthCalledWith(i + 1, 0, 0, 1720, 1140);
    expect(output.drawImage).toHaveBeenNthCalledWith(i + 1, composed, 0, 0, 1720, 1140);
    const fill = vi.mocked(work.fillRect).mock.invocationCallOrder[i];
    const draw = vi.mocked(work.drawImage).mock.invocationCallOrder[i];
    expect(fill).toBeLessThan(draw);
    expect(draw).toBeLessThan(vi.mocked(output.drawImage).mock.invocationCallOrder[i]);
  }
  expect(current.close).toHaveBeenCalledOnce();
});

it("余白のない等倍と同じ比率の拡大では前の画素を残さず一度ずつ転写する", async () => {
  const output = canvas.output.getContext("2d")!;
  for (const bitmap of [image(1720, 1140), image(860, 570)]) {
    const pending = canvas.draw(video, live, accept);
    worker.reply(bitmap);
    expect(await pending).toBe(true);
    expect(canvas.output).toMatchObject({ width: 1720, height: 1140 });
    expect(output.globalCompositeOperation).toBe("copy");
    expect(output.drawImage).toHaveBeenLastCalledWith(bitmap, 0, 0, 1720, 1140);
    expect(bitmap.close).toHaveBeenCalledOnce();
  }
  expect(output.drawImage).toHaveBeenCalledTimes(2);
  expect(output.fillRect).not.toHaveBeenCalled();
});

it.each([
  // 共有幅、切り抜きの幅・高さ、左・上の余白、縦横共通の倍率。
  [1000, 854, 562, 6, 8, 2],
  [1000, 854, 564, 6, 6, 2],
  [1000, 430, 285, 430, 285, 2],
  [1500, 1284, 846, 0, 3, 1720 / 1284],
  [1500, 1286, 848, 0, 2, 1720 / 1286],
  // 幅・高さそれぞれの1.05倍の境界を1画素ずつ挟む。
  [2000, 1638, 1000, 0, 44, 1720 / 1638],
  [2000, 1639, 1000, 40, 70, 1],
  [2000, 1640, 1000, 40, 70, 1],
  [2000, 1440, 1085, 103, 0, 1140 / 1085],
  [2000, 1440, 1086, 140, 27, 1],
  [2000, 1720, 1136, 0, 2, 1],
  [2000, 1709, 1136, 5, 2, 1],
  [2000, 1721, 1139, 0, 0, 1720 / 1721],
  [2000, 1719, 1141, 1, 0, 1140 / 1141],
  [2000, 860, 720, 179, 0, 1140 / 720],
  [800, 320, 720, 606, 0, 1140 / 720],
  [1000, 800, 1600, 575, 0, 1140 / 1600],
  [4000, 2272, 3440, 483, 0, 1140 / 3440],
  [4000, 2200, 2200, 290, 0, 1140 / 2200],
  // 浮動小数点の乗算で幅・高さの上限をわずかに超える場合。
  [1500, 1146, 700, 0, 44, 1720 / 1146],
  [1500, 1200, 1044, 204, 0, 1140 / 1044],
  // もう一辺も整数に収まるとき、丸め誤差で片側だけ1画素ずらさない。
  [1500, 1146, 573, 0, 140, 1720 / 1146],
  [1000, 595, 714, 385, 0, 1140 / 714],
])("共有幅 %i、切り抜き %i×%i を録画面の (%i, %i) に収める", async (videoWidth, w, h, x, y, scale) => {
  const pending = canvas.draw({ videoWidth } as HTMLVideoElement, live, accept);
  window.innerWidth = 500;
  const bitmap = image(w, h);
  worker.reply(bitmap);
  expect(await pending).toBe(true);
  expect(canvas.output).toMatchObject({ width: 1720, height: 1140 });
  const out = canvas.output.getContext("2d")!;
  const composed = vi.mocked(out.drawImage).mock.calls[0][0] as HTMLCanvasElement;
  expect(composed).toMatchObject({ width: 1720, height: 1140 });
  expect(out.drawImage).toHaveBeenCalledExactlyOnceWith(composed, 0, 0, 1720, 1140);
  const work = composed.getContext("2d")!;
  expect(work.fillRect).toHaveBeenCalledExactlyOnceWith(0, 0, 1720, 1140);
  if (scale === 1) {
    expect(work.drawImage).toHaveBeenCalledExactlyOnceWith(bitmap, x, y);
  } else {
    expect(work.drawImage).toHaveBeenCalledExactlyOnceWith(bitmap, x, y,
      expect.closeTo(w * scale, 8), expect.closeTo(h * scale, 8));
    const [, , , dw, dh] = vi.mocked(work.drawImage).mock.calls[0];
    expect(x + dw).toBeLessThanOrEqual(1720);
    expect(y + dh).toBeLessThanOrEqual(1140);
  }
  expect(bitmap.close).toHaveBeenCalledOnce();
  const next = canvas.draw(video, live, accept);
  const other = image(1720, 1140);
  worker.reply(other);
  expect(await next).toBe(true);
  expect(canvas.output).toMatchObject({ width: 1720, height: 1140 });
  expect(out.drawImage).toHaveBeenLastCalledWith(other, 0, 0, 1720, 1140);
  expect(other.close).toHaveBeenCalledOnce();
});

it.each([
  [1719, 1139, 1720, 1140], [1720, 1140, 1719, 1139],
  [1709, 1136, 1708, 1136], [1708, 1136, 1709, 1136],
  [1709, 1126, 1708, 1126], [1708, 1127, 1708, 1126],
  [1709, 1127, 1708, 1126], [1139, 1139, 1138, 1138],
])("%i×%i から %i×%i に変わっても細線を再標本化せず、余りは右と下に置く", async (w, h, nextW, nextH) => {
  const out = canvas.output.getContext("2d")!;
  const images = [image(w, h), image(nextW, nextH), image(w, h)];
  let fills = 0;
  for (const [i, bitmap] of images.entries()) {
    const pending = canvas.draw(video, live, accept);
    worker.reply(bitmap);
    expect(await pending).toBe(true);
    expect(canvas.output).toMatchObject({ width: 1720, height: 1140 });
    expect(bitmap.close).toHaveBeenCalledOnce();
    if (bitmap.width === 1720 && bitmap.height === 1140) {
      expect(out.drawImage).toHaveBeenNthCalledWith(i + 1, bitmap, 0, 0, 1720, 1140);
      continue;
    }
    const composed = vi.mocked(out.drawImage).mock.calls[i][0] as HTMLCanvasElement;
    expect(composed).toMatchObject({ width: 1720, height: 1140 });
    const work = composed.getContext("2d")!;
    expect(work.fillStyle).toBe(recordingMarker.light);
    fills++;
    expect(work.fillRect).toHaveBeenNthCalledWith(fills, 0, 0, 1720, 1140);
    expect(work.drawImage).toHaveBeenNthCalledWith(fills, bitmap,
      Math.floor((1720 - bitmap.width) / 2), Math.floor((1140 - bitmap.height) / 2));
    expect(out.drawImage).toHaveBeenNthCalledWith(i + 1, composed, 0, 0, 1720, 1140);
  }
});

it("幅が1画素変わって1.05倍の境界をまたぐたびに、その一枚の倍率を使う", async () => {
  const out = canvas.output.getContext("2d")!;
  for (const width of [1639, 1638, 1639]) {
    const bitmap = image(width, 1000);
    const pending = canvas.draw(video, live, accept);
    worker.reply(bitmap);
    expect(await pending).toBe(true);
    expect(canvas.output).toMatchObject({ width: 1720, height: 1140 });
    const composed = vi.mocked(out.drawImage).mock.calls.at(-1)![0] as HTMLCanvasElement;
    const work = composed.getContext("2d")!;
    if (width === 1639) expect(work.drawImage).toHaveBeenLastCalledWith(bitmap, 40, 70);
    else expect(work.drawImage).toHaveBeenLastCalledWith(bitmap, 0, 44, 1720, 1000 * 1720 / 1638);
    expect(bitmap.close).toHaveBeenCalledOnce();
  }
});

it.each(["期限切れ", "取消"])("合成中の%sでは録画面を更新せず、受け取った画像を解放する", async reason => {
  const first = canvas.draw(video, live, accept);
  const initial = image(854, 562);
  worker.reply(initial);
  expect(await first).toBe(true);
  const out = canvas.output.getContext("2d")!;
  const composed = vi.mocked(out.drawImage).mock.calls[0][0] as HTMLCanvasElement;
  const work = composed.getContext("2d")!;
  vi.mocked(work.drawImage).mockImplementationOnce(() => {
    if (reason === "取消") canvas.close();
    else accept.mockReturnValue(false);
  });
  const next = canvas.draw(video, live, accept);
  const current = image(800, 1600);
  worker.reply(current);
  expect(await next).toBe(false);
  expect(work.drawImage).toHaveBeenLastCalledWith(current, 575, 0, 570, 1140);
  expect(out.drawImage).toHaveBeenCalledExactlyOnceWith(composed, 0, 0, 1720, 1140);
  expect(out.fillRect).not.toHaveBeenCalled();
  expect(current.close).toHaveBeenCalledOnce();
});

it.each([preview, live])("$phase の初回寸法を設定中に失効したら描画しない", async target => {
  const surface = target.phase === "preview" ? canvas.preview : canvas.output;
  let height = 0;
  Object.defineProperty(surface, "height", {
    get: () => height,
    set: value => { height = value; accept.mockReturnValue(false); },
  });
  const pending = canvas.draw(video, target, accept);
  const bitmap = image(320, 160);
  worker.reply(bitmap);
  expect(await pending).toBe(false);
  expect(surface.getContext("2d")!.drawImage).not.toHaveBeenCalled();
  expect(surface.getContext("2d")!.fillRect).not.toHaveBeenCalled();
  expect(bitmap.close).toHaveBeenCalledOnce();
});

it.each(["停止後", "応答直後", "期限切れ"])("%s の画像は解放だけして描画しない", async when => {
  const pending = canvas.draw(video, live, accept);
  const bitmap = image();
  if (when === "停止後") {
    canvas.close();
    expect(await pending).toBe(false);
  }
  worker.reply(bitmap);
  if (when === "応答直後") canvas.close();
  if (when === "期限切れ") accept.mockReturnValueOnce(false);
  expect(await pending).toBe(false);
  expect(bitmap.close).toHaveBeenCalledOnce();
  expect(canvas.output.width).toBe(0);
  expect(canvas.output.getContext("2d")!.fillRect).not.toHaveBeenCalled();
  expect(canvas.output.getContext("2d")!.drawImage).not.toHaveBeenCalled();
});

it("送信例外なら移譲できなかった一枚を解放し、停止後は動画を読まない", async () => {
  worker.postMessage.mockImplementationOnce(() => { throw new Error(); });
  await expect(canvas.draw(video, preview, accept)).rejects.toThrow();
  expect(frames[0].close).toHaveBeenCalledOnce();
  canvas.close();
  expect(await canvas.draw(video, preview, accept)).toBe(false);
  expect(frames).toHaveLength(1);
});

it.each(["preview", "live"] as const)("%s の描画例外でも受け取った画像を解放する", async phase => {
  const surface = phase === "preview" ? canvas.preview : canvas.output;
  vi.mocked(surface.getContext("2d")!.drawImage).mockImplementationOnce(() => { throw new Error(); });
  const pending = canvas.draw(video, { runId: 7, phase }, accept);
  const bitmap = image();
  worker.reply(bitmap);
  await expect(pending).rejects.toThrow();
  expect(bitmap.close).toHaveBeenCalledOnce();
});
