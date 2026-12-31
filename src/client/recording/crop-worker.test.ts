import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CropReply, CropRequest } from "./crop-worker";
import * as detection from "./frame";

const target = { runId: 123, phase: "live" } as const;
const rect = { x: 2, y: 1, width: 3, height: 2 };
const pixels = { width: 7, height: 4, data: new Uint8ClampedArray(7 * 4 * 4) };
const bitmap: ImageBitmap = { width: 3, height: 2, close: vi.fn() };
const source = { drawImage: vi.fn(), getImageData: vi.fn(() => pixels) };
const inside = { putImageData: vi.fn() };
const transfer = vi.fn((_surface: Surface) => bitmap);
const close = vi.fn();
class WorkerScope {
  postMessage = vi.fn<(reply: CropReply, options?: StructuredSerializeOptions) => void>();
  onmessage!: (event: { data: CropRequest }) => void;
  onmessageerror!: () => void;
}
const scope = new WorkerScope();

const surfaces: Surface[] = [];
class Surface {
  constructor(public width: number, public height: number) { surfaces.push(this); }
  getContext() { return this === surfaces[0] ? source : inside; }
  transferToImageBitmap() { return transfer(this); }
}

function submit(displayWidth = 7, displayHeight = 4, innerWidth = 1000) {
  const frame = { displayWidth, displayHeight, close } as unknown as VideoFrame;
  scope.onmessage({ data: { id: 2, frame, target, innerWidth } });
  return frame;
}

beforeEach(async () => {
  vi.stubGlobal("self", scope);
  vi.stubGlobal("OffscreenCanvas", Surface);
  await import("./crop-worker");
  vi.spyOn(detection, "findRecordingCrop").mockReturnValue(rect);
});

afterEach(() => {
  surfaces.length = 0;
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("検出した画像の内側だけを等倍で別の面に移し、その面だけを返信する", () => {
  // 枠外を255で囲み、内側の各画素には異なる番号を置く。
  pixels.data.fill(255);
  for (let i = 0; i < 6; i++) {
    const offset = 4 * ((1 + Math.floor(i / 3)) * 7 + 2 + i % 3);
    pixels.data[offset] = i + 1;
  }
  const frame = submit();
  expect(source.drawImage).toHaveBeenCalledExactlyOnceWith(frame, 0, 0, 7, 4);
  expect(source.getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, 7, 4);
  expect(detection.findRecordingCrop).toHaveBeenCalledExactlyOnceWith(pixels, target);
  expect(close).toHaveBeenCalledOnce();
  expect(surfaces[0].width).toBe(0);
  expect(surfaces[1]).toMatchObject({ width: 3, height: 2 });
  expect(inside.putImageData).toHaveBeenCalledExactlyOnceWith(pixels, -2, -1, 2, 1, 3, 2);
  const [data, dx, dy] = inside.putImageData.mock.calls[0];
  expect(data).toBe(vi.mocked(detection.findRecordingCrop).mock.calls[0][0]);
  const copied = [];
  for (let y = 0; y < surfaces[1].height; y++) {
    for (let x = 0; x < surfaces[1].width; x++) copied.push(data.data[4 * ((y - dy) * data.width + x - dx)]);
  }
  expect(copied).toEqual([1, 2, 3, 4, 5, 6]);
  expect(transfer).toHaveBeenCalledExactlyOnceWith(surfaces[1]);
  expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 2, bitmap }, { transfer: [bitmap] });
  expect(bitmap.close).not.toHaveBeenCalled();
});

it.each([
  [2400, 1500, 1000, 1200, 750], [1200, 800, 1000, 1200, 800],
  [801, 602, 1000, 801, 602], [1001, 603, 501, 601, 362],
])("%i×%i を通知時の幅 %i の1.2倍以内に正規化し、不採用なら画像を渡さない", (w, h, inner, width, height) => {
  vi.mocked(detection.findRecordingCrop).mockReturnValueOnce(null);
  const frame = submit(w, h, inner);
  expect(source.drawImage).toHaveBeenCalledExactlyOnceWith(frame, 0, 0, width, height);
  expect(source.getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, width, height);
  expect(close).toHaveBeenCalledOnce();
  expect(surfaces).toHaveLength(1);
  expect(transfer).not.toHaveBeenCalled();
  expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 2, bitmap: null }, { transfer: [] });
});

it.each([[0, 400, 1000], [400, 0, 1000], [400, 300, 0]])("寸法が無効なら画像を読まず解放する（%i, %i, %i）", (w, h, inner) => {
  submit(w, h, inner);
  expect(close).toHaveBeenCalledOnce();
  expect(surfaces).toHaveLength(0);
  expect(detection.findRecordingCrop).not.toHaveBeenCalled();
  expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 2, bitmap: null }, { transfer: [] });
});

it.each(["context", "draw", "read", "detect", "put", "bitmap", "send"])(
  "%s の例外では移譲できなかった資源を解放し、失敗だけを伝える", failure => {
    const fail = () => { throw new Error("非公開"); };
    if (failure === "context") vi.spyOn(Surface.prototype, "getContext").mockImplementationOnce(fail);
    if (failure === "draw") source.drawImage.mockImplementationOnce(fail);
    if (failure === "read") source.getImageData.mockImplementationOnce(fail);
    if (failure === "detect") vi.mocked(detection.findRecordingCrop).mockImplementationOnce(fail);
    if (failure === "put") inside.putImageData.mockImplementationOnce(fail);
    if (failure === "bitmap") transfer.mockImplementationOnce(fail);
    if (failure === "send") scope.postMessage.mockImplementationOnce(fail);
    submit();
    expect(close).toHaveBeenCalledOnce();
    expect(surfaces[0].width).toBe(0);
    expect(bitmap.close).toHaveBeenCalledTimes(failure === "send" ? 1 : 0);
    expect(scope.postMessage).toHaveBeenCalledTimes(failure === "send" ? 2 : 1);
    expect(scope.postMessage).toHaveBeenLastCalledWith({ id: 2, error: true }, { transfer: [] });
  });

it("受信できないメッセージは処理せず、Worker の異常を知らせる", () => {
  scope.onmessageerror();
  expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith({ error: true });
  expect(source.drawImage).not.toHaveBeenCalled();
});
