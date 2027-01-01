import { cleanup } from "./capture";
import type { CropReply, CropRequest } from "./crop-worker";
import { recordingMarker, type RecordingTarget } from "./frame";

const RECORDING_SCALE = 2;

export function captureDimension(inner: number, outer = 0) {
  return Math.max(inner, outer) * RECORDING_SCALE;
}

function emptyCanvas() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 0;
  return canvas;
}

export class RecordingCanvas {
  readonly preview = emptyCanvas();
  readonly output = emptyCanvas();
  private composition?: HTMLCanvasElement;
  private readonly worker = new Worker(new URL("./crop-worker.ts", import.meta.url), { type: "module" });
  private sequence = 0;
  private pending?: { id: number; resolve: (reply: CropReply | null) => void };
  private closed = false;

  constructor(failed: () => void) {
    const fail = () => {
      if (this.closed) return;
      this.close();
      failed();
    };
    this.worker.onerror = event => {
      event.preventDefault();
      fail();
    };
    this.worker.onmessageerror = fail;
    this.worker.onmessage = ({ data }: MessageEvent<CropReply>) => {
      if (data.id === undefined) return fail();
      const pending = this.pending;
      if (!pending || data.id !== pending.id) {
        if ("bitmap" in data) cleanup(() => data.bitmap?.close());
        return;
      }
      this.pending = undefined;
      pending.resolve(data);
    };
  }

  /** 通知された一枚だけを固定し、処理を待つ間は動画を読み直さない。 */
  async draw(video: HTMLVideoElement, target: RecordingTarget, accept: () => boolean): Promise<boolean> {
    if (this.closed || this.pending) return false;
    const id = ++this.sequence;
    const frame = new VideoFrame(video);
    const reply = await new Promise<CropReply | null>(resolve => {
      this.pending = { id, resolve };
      try {
        const request: CropRequest = { id, frame, target };
        this.worker.postMessage(request, [frame]);
      } catch (error) {
        this.pending = undefined;
        cleanup(() => frame.close());
        throw error;
      }
    });
    if (!reply) return false;
    if ("error" in reply) throw new Error();
    const { bitmap } = reply;
    if (!bitmap) return false;
    try {
      if (this.closed) return false;
      const preview = target.phase === "preview";
      const canvas = preview ? this.preview : this.output;
      const out = canvas.getContext("2d");
      // 古い応答では描画面の寸法も変えない。
      if (this.closed || !accept()) return false;
      if (!out) throw new Error();
      const { width, height } = bitmap;
      if (preview) {
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        out.globalCompositeOperation = "copy";
        if (this.closed || !accept()) return false;
        out.drawImage(bitmap, 0, 0);
        return true;
      }

      if (!canvas.width) {
        // 初回だけ符号化用の偶数寸法を決める。以降、縦横比が変わっても全体を収める。
        canvas.width = width - width % 2;
        canvas.height = height - height % 2;
      }
      const { width: w, height: h } = canvas;
      const image = width * h === height * w ? bitmap : this.withMargins(bitmap, w, h);
      out.globalCompositeOperation = "copy";
      // 合成中に失効しても録画面には直前の一枚を残す。照合後は転写だけを行う。
      if (this.closed || !accept()) return false;
      out.drawImage(image, 0, 0, w, h);
      return true;
    } finally {
      cleanup(() => bitmap.close());
    }
  }

  private withMargins(bitmap: ImageBitmap, width: number, height: number) {
    if (!this.composition) {
      this.composition = document.createElement("canvas");
      this.composition.width = width;
      this.composition.height = height;
    }
    const work = this.composition.getContext("2d");
    if (!work) throw new Error();
    const scale = Math.min(width / bitmap.width, height / bitmap.height);
    const dw = bitmap.width * scale;
    const dh = bitmap.height * scale;
    work.fillStyle = recordingMarker.light;
    work.fillRect(0, 0, width, height);
    work.drawImage(bitmap, (width - dw) / 2, (height - dh) / 2, dw, dh);
    return this.composition;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.pending?.resolve(null);
    this.pending = undefined;
    this.composition = undefined;
    cleanup(() => this.worker.terminate());
  }
}
