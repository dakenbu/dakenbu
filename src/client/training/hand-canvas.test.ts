import { afterEach, describe, expect, it, vi } from "vitest";
import { createSheetLoader, handPainter } from "./hand-canvas";
import { handFrame } from "./hand-frames";

function canvasFixture() {
  const ctx = { drawImage: vi.fn(), globalCompositeOperation: "source-over" };
  const canvas = { width: 0, height: 0, style: {}, getContext: () => ctx } as unknown as HTMLCanvasElement;
  return { canvas, ctx };
}

const home = { naturalWidth: 2160, naturalHeight: 1440 } as HTMLImageElement;
const upper = { naturalWidth: 3840, naturalHeight: 1280 } as HTMLImageElement;
const numbers = { naturalWidth: 3840, naturalHeight: 1920 } as HTMLImageElement;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("打鍵中の手の描画", () => {
  it("かな入力で長音の画像が届かない間は別の姿勢を描かず、届いたら右端の1列を使う", async () => {
    const { canvas, ctx } = canvasFixture();
    const yen = { naturalWidth: 384, naturalHeight: 1600 } as HTMLImageElement;
    const load = vi.fn(async (sheet: number): Promise<HTMLImageElement | null> => sheet === 6 ? yen : home);
    load.mockResolvedValueOnce(null);
    const hand = handPainter(canvas, true, load, false);
    await hand.show(handFrame("IntlYen"));
    expect(ctx.drawImage).not.toHaveBeenCalled();
    await hand.show(handFrame("IntlYen") + 2);
    expect(load.mock.calls).toEqual([[6], [6]]);
    expect(ctx.drawImage).toHaveBeenCalledWith(yen, 0, 640, 384, 320, 0, 0, 384, 320);
    expect(canvas.style.top).toBe("-12.8cqw");
  });

  it("左右と先読みで処理中の画像を共有し、連打でも同じ画像を再取得・再展開しない", async () => {
    const decode = vi.fn(async () => {});
    const init = vi.fn();
    vi.stubGlobal("Image", class {
      decode = decode;
      set src(value: string) { init(value); }
    });
    const load = createSheetLoader(["home", "upper"]);
    const pending = load(1);
    expect(load(1)).toBe(pending);
    await Promise.all([load(0), pending]);
    for (let i = 0; i < 30; i++) expect(await load(1)).toBe(await pending);
    expect(init.mock.calls).toEqual([["upper"], ["home"]]);
    expect(decode).toHaveBeenCalledTimes(2);
  });

  it("失敗直後の連続描画は再取得を抑え、次の描画で失敗した段だけ再取得する", async () => {
    vi.useFakeTimers();
    const decode = vi.fn(async () => {});
    vi.stubGlobal("Image", class { decode = decode; });
    const load = createSheetLoader(["home", "upper"]);
    const rest = load(0);
    await rest;
    decode.mockRejectedValueOnce(new Error("offline"));
    expect(await load(1)).toBeNull();
    await vi.advanceTimersByTimeAsync(499);
    expect(await load(1)).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(decode).toHaveBeenCalledTimes(2);
    const retry = load(1);
    expect(load(1)).toBe(retry);
    expect(await retry).not.toBeNull();
    expect(load(0)).toBe(rest);
    expect(decode).toHaveBeenCalledTimes(3);
  });

  it("段をまたいでも、画像を描けるまでは手の大きさと描画を保つ", async () => {
    const { canvas, ctx } = canvasFixture();
    let ready!: (image: HTMLImageElement) => void;
    const waiting = new Promise<HTMLImageElement>(resolve => { ready = resolve; });
    const hand = handPainter(canvas, false, sheet => sheet === 0 ? Promise.resolve(home) : waiting);
    await hand.show(handFrame("f"));
    expect(ctx.drawImage).toHaveBeenLastCalledWith(home, 0, 576, 432, 288, 0, 0, 432, 288);
    const previous = ctx.drawImage.mock.calls.length;
    const reach = hand.show(handFrame("r"));
    await Promise.resolve();
    expect(ctx.drawImage).toHaveBeenCalledTimes(previous);
    expect([canvas.width, canvas.height]).toEqual([432, 288]);
    ready(upper);
    await reach;
    expect(ctx.drawImage).toHaveBeenLastCalledWith(upper, 1920, 256, 384, 256, 0, 0, 384, 256);
    expect(ctx.globalCompositeOperation).toBe("copy");
    expect([canvas.width, canvas.height]).toEqual([384, 256]);
  });

  it("後から届いた古い段や中断済みの描画が、最新の指を上書きしない", async () => {
    const { canvas, ctx } = canvasFixture();
    let ready!: (image: HTMLImageElement) => void;
    const waiting = new Promise<HTMLImageElement>(resolve => { ready = resolve; });
    const load = (sheet: number) => sheet === 1 ? waiting : Promise.resolve(sheet === 0 ? home : numbers);
    const old = handPainter(canvas, true, load);
    const first = old.show(handFrame("i"));
    old.cancel();
    const hand = handPainter(canvas, true, load);
    const skipped = hand.show(handFrame("u"));
    await hand.show(handFrame("-"));
    const count = ctx.drawImage.mock.calls.length;
    ready(upper);
    await Promise.all([first, skipped]);
    expect(ctx.drawImage).toHaveBeenCalledTimes(count);
    expect(ctx.drawImage).toHaveBeenLastCalledWith(numbers, 0, 1600, 384, 320, 0, 0, 384, 320);
    expect(canvas.style.top).toBe("-12.8cqw");
  });

  it.each([false, true])("読み込み中は現在の姿勢を保ち、失敗したら待機姿勢を描く（直前の打鍵あり %s）", async pressed => {
    const { canvas, ctx } = canvasFixture();
    let fail!: () => void;
    const waiting = new Promise<null>(resolve => { fail = () => resolve(null); });
    const hand = handPainter(canvas, false, sheet => sheet === 0 ? Promise.resolve(home) : waiting);
    if (pressed) await hand.show(handFrame("f"));
    const first = hand.show(handFrame("e"));
    await Promise.resolve();
    expect(ctx.drawImage).toHaveBeenLastCalledWith(home, 0, pressed ? 576 : 0, 432, 288, 0, 0, 432, 288);
    ctx.drawImage.mockClear();
    fail();
    await first;
    expect(ctx.drawImage).toHaveBeenLastCalledWith(home, 0, 0, 432, 288, 0, 0, 432, 288);
  });
});
