import { tilePosition } from "./hand-frames";

// One set of decoded sheets for both hands, released with the exercise.
export function createSheetLoader(urls: readonly string[]) {
  const requests = new Map<number, Promise<HTMLImageElement | null>>();
  return (sheet: number) => {
    const cached = requests.get(sheet);
    if (cached) return cached;
    const image = new Image();
    image.src = urls[sheet];
    const ready = image.decode().then(() => image, () => {
      // Share failures across adjacent animation frames, then retry on demand.
      setTimeout(() => requests.delete(sheet), 500);
      return null;
    });
    requests.set(sheet, ready);
    return ready;
  };
}

type Position = ReturnType<typeof tilePosition>;

export function handBox({ sheet, width, height, top }: Position, right: boolean) {
  return {
    width: `${width}cqw`, height: `${height}cqw`, top: `${top}cqw`,
    left: `${(right ? 64 : 0) + (76.8 - width) / 2 + (sheet === 3 ? (right ? -2.6 : 2.6) : 0)}cqw`,
  };
}

export function handPainter(canvas: HTMLCanvasElement, right: boolean, load: ReturnType<typeof createSheetLoader>) {
  const ctx = canvas.getContext("2d");
  let wanted: number | null = null;

  function paint(image: HTMLImageElement, pos: Position) {
    if (!ctx) return;
    const w = image.naturalWidth / pos.cols;
    const h = image.naturalHeight / pos.rows;
    // Resize only with the new pixels in hand. Copy also replaces the
    // transparent parts of the previous pose without a separate clear.
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    Object.assign(canvas.style, handBox(pos, right));
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(image, pos.x * w, pos.y * h, w, h, 0, 0, w, h);
  }

  // For a cold start on another row, show the resting hand if it arrives first.
  if (!canvas.width) void load(0).then(image => {
    if (image && wanted !== null && !canvas.width) paint(image, tilePosition(0));
  });

  return {
    async show(frame: number) {
      wanted = frame;
      const pos = tilePosition(frame);
      const image = await load(pos.sheet);
      if (wanted !== frame) return;
      if (image) paint(image, pos);
      else if (pos.sheet) {
        const rest = await load(0);
        if (rest && wanted === frame) paint(rest, tilePosition(0));
      }
    },
    cancel() { wanted = null; },
  };
}
