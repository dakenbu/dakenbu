import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CropReply, CropRequest } from "./crop-worker";
import * as detection from "./frame";

const target = { runId: 123, phase: "live" } as const;
const rect = { x: 2, y: 1, width: 3, height: 2 };
const pixels = { width: 7, height: 4, data: new Uint8ClampedArray(7 * 4 * 4) };
const bitmap: ImageBitmap = { width: 3, height: 2, close: vi.fn() };
const source = { drawImage: vi.fn(), getImageData: vi.fn(() => pixels) };
const inside = { putImageData: vi.fn(), drawImage: vi.fn() };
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

function submit(displayWidth = 7, displayHeight = 4) {
  const frame = { displayWidth, displayHeight, close } as unknown as VideoFrame;
  scope.onmessage({ data: { id: 2, frame, target } });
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
  expect(inside.drawImage).not.toHaveBeenCalled();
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

it.each([[2000, 1500], [2000, 1501], [2400, 1801], [5120, 1500], [3840, 1500]])(
  "共有 %i×%i を原寸で判定し、同じ画素から一度だけ切り抜く",
  (width, height) => {
    const work = { width, height, data: new Uint8ClampedArray(width * height * 4) };
    source.getImageData.mockReturnValueOnce(work);
    const detect = vi.mocked(detection.findRecordingCrop);
    detect.mockReturnValueOnce({ x: 132, y: 132, width: 1720, height: 1136 });
    const frame = submit(width, height);
    expect(source.drawImage).toHaveBeenCalledExactlyOnceWith(frame, 0, 0, width, height);
    expect(source.getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, width, height);
    expect(detect).toHaveBeenCalledExactlyOnceWith(work, target);
    expect(close).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledBefore(detect);
    expect(detect).toHaveBeenCalledBefore(inside.putImageData);
    expect(surfaces).toHaveLength(2);
    expect(surfaces[1]).toMatchObject({ width: 1720, height: 1136 });
    expect(inside.drawImage).not.toHaveBeenCalled();
    expect(inside.putImageData).toHaveBeenCalledExactlyOnceWith(work, -132, -132, 132, 132, 1720, 1136);
    expect(inside.putImageData.mock.calls[0][0]).toBe(detect.mock.calls[0][0]);
    expect(transfer).toHaveBeenCalledExactlyOnceWith(surfaces[1]);
    expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 2, bitmap }, { transfer: [bitmap] });
  });

it.each([
  [5120, 1500], [3840, 1500], [2400, 1500], [1200, 800], [2000, 1500],
  [801, 602], [1001, 603], [1003, 603],
])("%i×%i を原寸で読み、四隅を確認できなければ画像を渡さない", (width, height) => {
  vi.mocked(detection.findRecordingCrop).mockReturnValueOnce(null);
  const frame = submit(width, height);
  expect(source.drawImage).toHaveBeenCalledExactlyOnceWith(frame, 0, 0, width, height);
  expect(source.getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, width, height);
  expect(detection.findRecordingCrop).toHaveBeenCalledExactlyOnceWith(pixels, target);
  expect(close).toHaveBeenCalledOnce();
  expect(surfaces).toHaveLength(1);
  expect(inside.drawImage).not.toHaveBeenCalled();
  expect(inside.putImageData).not.toHaveBeenCalled();
  expect(transfer).not.toHaveBeenCalled();
  expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 2, bitmap: null }, { transfer: [] });
});

it.each([
  [0, 400], [400, 0], [-1, 400], [400, -1], [NaN, 400], [400, Infinity], [400.5, 300], [400, 300.5],
])("寸法が無効なら画像を読まず解放する（%s, %s）", (w, h) => {
  submit(w, h);
  expect(close).toHaveBeenCalledOnce();
  expect(surfaces).toHaveLength(0);
  expect(detection.findRecordingCrop).not.toHaveBeenCalled();
  expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith({ id: 2, bitmap: null }, { transfer: [] });
});

it.each(["context", "draw", "read", "detect", "put", "crop", "bitmap", "send"])(
  "%s の例外では移譲できなかった資源を解放し、失敗だけを伝える", failure => {
    const fail = () => { throw new Error("非公開"); };
    if (failure === "context") vi.spyOn(Surface.prototype, "getContext").mockImplementationOnce(fail);
    if (failure === "draw") source.drawImage.mockImplementationOnce(fail);
    if (failure === "read") source.getImageData.mockImplementationOnce(fail);
    if (failure === "detect") vi.mocked(detection.findRecordingCrop).mockImplementationOnce(fail);
    if (failure === "put") inside.putImageData.mockImplementationOnce(fail);
    if (failure === "crop") vi.spyOn(Surface.prototype, "getContext").mockReturnValueOnce(source).mockImplementationOnce(fail);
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
