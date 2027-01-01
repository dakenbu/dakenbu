import { cleanup } from "./capture";
import type { CropReply, CropRequest } from "./crop-worker";
import { recordingMarker, type RecordingTarget } from "./frame";

const RECORDING_SCALE = 2;
const OUTPUT_WIDTH = 1720;
const OUTPUT_HEIGHT = 1140;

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
      if (preview) {
        const { width, height } = bitmap;
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        out.globalCompositeOperation = "copy";
        if (this.closed || !accept()) return false;
        out.drawImage(bitmap, 0, 0);
        return true;
      }

      const image = this.fit(bitmap);
      if (!canvas.width) {
        if (this.closed || !accept()) return false;
        canvas.width = OUTPUT_WIDTH;
        canvas.height = OUTPUT_HEIGHT;
      }
      out.globalCompositeOperation = "copy";
      // 合成中に失効しても録画面には直前の一枚を残す。照合後は転写だけを行う。
      if (this.closed || !accept()) return false;
      out.drawImage(image, 0, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);
      return true;
    } finally {
      cleanup(() => bitmap.close());
    }
  }

  private fit(bitmap: ImageBitmap) {
    const { width, height } = bitmap;
    // 先に録画面に届く辺で倍率を決める。整数同士を掛けてから割り、中央が1画素ずれるのを防ぐ。
    const byWidth = OUTPUT_WIDTH / width <= OUTPUT_HEIGHT / height;
    const side = byWidth ? width : height;
    const limit = byWidth ? OUTPUT_WIDTH : OUTPUT_HEIGHT;
    const k = limit / side;
    const scaled = k >= 1 && k < 1.05 ? side : Math.min(RECORDING_SCALE * side, limit);
    const dw = width * scaled / side;
    const dh = height * scaled / side;
    if (dw === OUTPUT_WIDTH && dh === OUTPUT_HEIGHT) return bitmap;
    const x = Math.floor((OUTPUT_WIDTH - dw) / 2);
    const y = Math.floor((OUTPUT_HEIGHT - dh) / 2);

    if (!this.composition) {
      this.composition = document.createElement("canvas");
      this.composition.width = OUTPUT_WIDTH;
      this.composition.height = OUTPUT_HEIGHT;
    }
    const work = this.composition.getContext("2d");
    if (!work) throw new Error();
    work.fillStyle = recordingMarker.light;
    work.fillRect(0, 0, OUTPUT_WIDTH, OUTPUT_HEIGHT);
    if (scaled === side) work.drawImage(bitmap, x, y);
    else work.drawImage(bitmap, x, y, dw, dh);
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
