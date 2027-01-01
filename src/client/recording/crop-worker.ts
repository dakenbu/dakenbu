import { findRecordingCrop, type RecordingTarget } from "./frame";

export type CropRequest = { id: number; frame: VideoFrame; target: RecordingTarget };
export type CropReply = { id: number; bitmap: ImageBitmap | null } | { id?: number; error: true };

function readFrame(frame: VideoFrame) {
  try {
    // ウィンドウを縮めた直後も、届いた一枚の原寸で四隅を判定する。
    const { displayWidth: width, displayHeight: height } = frame;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return null;
    const work = new OffscreenCanvas(width, height);
    try {
      const source = work.getContext("2d", { willReadFrequently: true });
      if (!source) throw new Error();
      source.drawImage(frame, 0, 0, width, height);
      return source.getImageData(0, 0, width, height);
    } finally {
      work.width = 0;
    }
  } finally {
    frame.close();
  }
}

function crop(request: CropRequest) {
  const pixels = readFrame(request.frame);
  if (!pixels) return null;
  const rect = findRecordingCrop(pixels, request.target);
  if (!rect) return null;

  // 拡縮時の補間にも枠外を含めない。判定した画素の内側だけを等倍で移す。
  const { x, y, width, height } = rect;
  const inside = new OffscreenCanvas(width, height);
  const context = inside.getContext("2d");
  if (!context) throw new Error();
  context.putImageData(pixels, -x, -y, x, y, width, height);
  return inside.transferToImageBitmap();
}

export function processCrop(request: CropRequest, send: (reply: CropReply, transfer: Transferable[]) => void) {
  const { id } = request;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = crop(request);
    send({ id, bitmap }, bitmap ? [bitmap] : []);
  } catch {
    // 移譲に失敗したときだけ、送り手がビットマップを解放する。
    bitmap?.close();
    send({ id, error: true }, []);
  }
}

if (typeof self !== "undefined" && typeof document === "undefined") {
  self.onmessage = ({ data }: MessageEvent<CropRequest>) => {
    processCrop(data, (reply, transfer) => self.postMessage(reply, { transfer }));
  };
  self.onmessageerror = () => self.postMessage({ error: true } satisfies CropReply);
}
