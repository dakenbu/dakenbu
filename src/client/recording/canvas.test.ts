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

it("古い応答が重複しても次の応答を横取りせず、固定した偶数寸法の余白を塗り直す", async () => {
  const output = canvas.output.getContext("2d")!;
  const first = canvas.draw(video, live, accept);
  const oldId = worker.postMessage.mock.calls[0][0].id;
  const initial = image();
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
  expect(canvas.output).toMatchObject({ width: 320, height: 160 });
  expect(output.fillRect).not.toHaveBeenCalled();
  expect(output.drawImage).toHaveBeenCalledTimes(2);
  const composed = vi.mocked(output.drawImage).mock.calls[1][0] as HTMLCanvasElement;
  expect(composed).not.toBe(canvas.output);
  expect(composed).not.toBe(canvas.preview);
  expect(composed).toMatchObject({ width: 320, height: 160 });
  const work = composed.getContext("2d")!;
  expect(work.fillStyle).toBe(recordingMarker.light);
  expect(work.fillRect).toHaveBeenCalledTimes(2);
  expect(work.fillRect).toHaveBeenLastCalledWith(0, 0, 320, 160);
  expect(work.drawImage).toHaveBeenLastCalledWith(current, 80, 0, 160, 160);
  expect(output.drawImage).toHaveBeenLastCalledWith(composed, 0, 0, 320, 160);
  expect(current.close).toHaveBeenCalledOnce();
});

it("余白のない等倍と同じ比率の拡大では前の画素を残さず一度ずつ転写する", async () => {
  const output = canvas.output.getContext("2d")!;
  for (const bitmap of [image(320, 160), image(160, 80)]) {
    const pending = canvas.draw(video, live, accept);
    worker.reply(bitmap);
    expect(await pending).toBe(true);
    expect(output.globalCompositeOperation).toBe("copy");
    expect(output.drawImage).toHaveBeenLastCalledWith(bitmap, 0, 0, 320, 160);
  }
  expect(output.drawImage).toHaveBeenCalledTimes(2);
  expect(output.fillRect).not.toHaveBeenCalled();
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
