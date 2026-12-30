import { GAME_DURATION_SEC } from "../../shared/scoring";
import type { InputMethod, ScoreResultData } from "../../shared/types";
import { CHALLENGES, challengeNumber, RESULT_IMAGE, type ChallengeId } from "./challenges";
import { methodName } from "./open-result";
import { siteOrigin } from "./site";
import type { WorldRecord } from "./world";

export interface ResultImageInput {
  topic: ChallengeId;
  method: InputMethod;
  result: ScoreResultData;
  maxCombo: number;
  record: WorldRecord | null;
}

const paper = "#f7f6f0", white = "#fcfbf7", ink = "#202622", pine = "#176448";
const muted = "#58605a", rule = "#d6d3c7", vermilion = "#b83b2a";
const worldAchievement = "世界一周達成！";
type Context = CanvasRenderingContext2D;
type Run = {
  text: string;
  size: number;
  color?: string;
  face?: "mono" | "black";
  gap?: number;
  spacing?: number;
};

function font({ text, size, face }: Run) {
  const mono = face === "mono";
  const family = mono ? '"JetBrains Mono"' : '"Zen Kaku Gothic New"';
  const backup = mono ? 'ui-monospace, "SFMono-Regular", Menlo, monospace'
    : '"Hiragino Kaku Gothic ProN", "Yu Gothic", sans-serif';
  const style = `${face === "black" ? 900 : 700} ${size}px`;
  // Only use web fonts already available to this page. In particular, do
  // not request additional Japanese font subsets to make the image.
  return document.fonts?.check(`${style} ${family}`, text) ? `${style} ${family}, ${backup}` : `${style} ${backup}`;
}

// Each field owns a fixed rectangle in the 1280 × 1024 drawing. Fit the whole
// line including units, keeping a shared baseline and the original proportions.
function line(ctx: Context, x: number, cy: number, width: number, height: number,
  runs: Run[], align: "left" | "center" | "right" = "left") {
  ctx.save();
  let used = 0, ascent = 0, descent = 0;
  const parts = runs.map(run => {
    ctx.font = font(run);
    ctx.letterSpacing = (run.spacing ?? 0) + "px";
    const metrics = ctx.measureText(run.text);
    ascent = Math.max(ascent, metrics.actualBoundingBoxAscent);
    descent = Math.max(descent, metrics.actualBoundingBoxDescent);
    used += run.gap ?? 0;
    const start = used;
    used += metrics.width;
    return { ...run, start, font: ctx.font };
  });
  const scale = Math.min(1, width / used, height / (ascent + descent));
  const space = width - used * scale;
  ctx.translate(x + (align === "left" ? 0 : align === "right" ? space : space / 2), cy);
  ctx.scale(scale, scale);
  for (const part of parts) {
    ctx.font = part.font;
    ctx.letterSpacing = (part.spacing ?? 0) + "px";
    ctx.fillStyle = part.color ?? ink;
    ctx.fillText(part.text, part.start, (ascent - descent) / 2);
  }
  ctx.restore();
}

function header(ctx: Context, topic: ChallengeId, icon: HTMLImageElement) {
  ctx.fillStyle = pine;
  ctx.fillRect(61, 55, 58, 4);
  line(ctx, 137, 57, 460, 36, [
    { text: "公開タイピング", size: 31, color: pine },
    { text: challengeNumber(topic), size: 33, face: "mono", color: pine, gap: 18 },
  ]);
  line(ctx, 58, 131, 925, 76, [
    { text: CHALLENGES[topic].title, size: topic === "physics" ? 63 : 69, face: "black", spacing: 0.65 },
  ]);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(1012, 56, 49, 49, 6);
  ctx.clip();
  ctx.drawImage(icon, 1012, 56, 49, 49);
  ctx.restore();
  line(ctx, 1071, 42, 150, 19, [{ text: "だけんぶ", size: 17, spacing: 5, color: muted }], "center");
  line(ctx, 1071, 80, 150, 48, [{ text: "打鍵部", size: 45, face: "black", spacing: 3 }], "center");
  line(ctx, 990, 134, 246, 35, [{ text: new URL(siteOrigin()).host, size: 29, face: "mono", color: pine }], "center");
}

function stamp(ctx: Context, grade: string, large: boolean) {
  const side = large ? 192 : 165;
  const half = side / 2;
  ctx.save();
  ctx.translate(large ? 1123 : 1132, large ? 372 : 739);
  ctx.rotate(-2.5 * Math.PI / 180);
  ctx.strokeStyle = pine;
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.roundRect(-half + 2, -half + 2, side - 4, side - 4, 6);
  ctx.stroke();
  ctx.lineWidth = 2;
  ctx.strokeRect(-half + 11, -half + 11, side - 22, side - 22);
  line(ctx, -half + 16, -side * .23, side - 32, 39,
    [{ text: "評価", size: large ? 35 : 29, spacing: 5, color: pine }], "center");
  line(ctx, -half + 16, side * .12, side - 32, side * .45,
    [{ text: grade, size: large ? 87 : 72, face: "mono", color: pine }], "center");
  ctx.restore();
}

function achievementTag(ctx: Context) {
  // Leave room for the small island at (312, 529) and the rule at y = 623.
  ctx.save();
  ctx.translate(246, 572);
  ctx.rotate(-4 * Math.PI / 180);
  ctx.fillStyle = white;
  ctx.strokeStyle = vermilion;
  ctx.lineWidth = 5;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(-211.5, -7);
  ctx.lineTo(-185, -31.5);
  ctx.lineTo(211.5, -31.5);
  ctx.lineTo(211.5, 31.5);
  ctx.lineTo(-185, 31.5);
  ctx.lineTo(-211.5, 7);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = paper;
  ctx.beginPath();
  ctx.arc(-181, 0, 9, 0, 2 * Math.PI);
  ctx.fill();
  ctx.stroke();
  line(ctx, -159, 0, 357, 52, [
    { text: worldAchievement, size: 51, face: "black", color: vermilion },
  ], "center");
  ctx.restore();
}

function attempt(ctx: Context, result: ScoreResultData, large: boolean, heading: string) {
  const top = large ? 211 : 623;
  ctx.fillStyle = white;
  ctx.fillRect(0, top, RESULT_IMAGE.width, large ? 320 : RESULT_IMAGE.height - top);
  ctx.fillStyle = ink;
  ctx.fillRect(0, top, RESULT_IMAGE.width, 4);
  ctx.fillStyle = rule;
  if (large) {
    ctx.fillRect(0, 529, RESULT_IMAGE.width, 2);
    ctx.fillRect(736, 365, 2, 99);
  } else {
    ctx.fillRect(587, 729, 2, 85);
  }
  line(ctx, 61, large ? 272 : 672, 505, 40, [
    { text: heading, size: large ? 36 : 34, color: muted },
  ]);
  line(ctx, large ? 52 : 56, large ? 393 : 766, large ? 662 : 512, large ? 171 : 126, [
    { text: result.score.toLocaleString(), size: large ? 187 : 134, face: "mono" },
    { text: "pt", size: 42, face: "mono", color: muted, gap: 15 },
  ]);
  line(ctx, large ? 781 : 653, large ? 418 : 779, large ? 224 : 363, 115, [
    { text: String(result.completedWords), size: large ? 111 : 100, face: "mono" },
    { text: "問", size: 42, color: muted, gap: 8 },
  ]);
  stamp(ctx, result.rankGrade, large);
}

function details(ctx: Context, { result, maxCombo }: ResultImageInput, rows: boolean, illustrated: boolean) {
  const value = (n: number | string, color = ink): Run => ({ text: String(n), size: rows ? 50 : 51, face: "mono", color });
  const unit = (text: string): Run => ({ text, size: 34, gap: 9, color: muted });
  const items: [string, Run[]][] = [
    ["打鍵速度", [value(result.keysPerSec), unit("打/秒")]],
    ["正確率", [value(result.accuracy + "%")]],
    ["正打 ／ ミス", [value(result.correctKeys), { text: " / ", size: 42, face: "mono", color: muted },
      value(result.missKeys, result.missKeys ? vermilion : muted)]],
    ["最大連続", [value(maxCombo), unit("打")]],
  ];
  ctx.fillStyle = rule;
  if (rows) {
    const x = illustrated ? 704 : 270;
    const width = illustrated ? 518 : 740;
    items.forEach(([text, numbers], i) => {
      const y = 559 + i * 108;
      if (i) ctx.fillRect(x, y, width, 2);
      line(ctx, x, y + 54, 206, 42, [{ text, size: 36, color: muted }]);
      line(ctx, x + 220, y + 54, width - 220, 64, numbers, "right");
    });
  } else {
    ctx.fillRect(60, 849, 1160, 2);
    const columns = [60, 388, 681, 974, 1238];
    items.forEach(([text, numbers], i) => {
      const x = columns[i], width = columns[i + 1] - x - 18;
      line(ctx, x, 896, width, 42, [{ text, size: 35, color: muted }]);
      line(ctx, x, 958, width, 58, numbers);
    });
  }
}

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });
}

function loadFigure(svg: SVGSVGElement, width: number, height: number) {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute("width", String(width));
  copy.setAttribute("height", String(height));
  copy.setAttribute("color", pine);
  const xml = new XMLSerializer().serializeToString(copy);
  return loadImage("data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml));
}

async function encode(canvas: HTMLCanvasElement) {
  const png = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("PNG")), RESULT_IMAGE.type);
  });
  // The preview and download use a data URL under img-src 'self' data:.
  // Read the encoded bytes back once instead of encoding a second image.
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(png);
  });
  return { png, url };
}

export async function createResultImage(input: ResultImageInput, svg: SVGSVGElement | null) {
  const { topic, record, result, method } = input;
  const course = CHALLENGES[topic];
  const large = course.resultImageLayout === "score";
  const world = topic === "world";
  if ((world && !record) || ((world || course.figure) && !svg)) throw new Error("Missing result figure");

  // Freeze both the map and its caption in the click handler, before any await.
  const count = record?.completed.size ?? 0;
  const pending = record?.pending.size ?? 0;
  const temporary = record ? [...record.pending.values()].filter(value => value === "session").length : 0;
  const achieved = world && count === course.wordCount && !pending;
  const heading = `今回の記録　${GAME_DURATION_SEC}秒・${methodName[method]}`;
  const note = [
    temporary && `${temporary}問はこのタブだけに仮保存`,
    pending > temporary && `${pending - temporary}問は未保存。再読み込みで消えます`,
  ].filter(Boolean).join("。");
  const [x, y, width, height] = world ? [220, 179, 840, 366]
    : large ? [28, 610, 646, 323] : [224, 182, 832, 416];
  const [figure, icon] = await Promise.all([
    svg && loadFigure(svg, width, height), loadImage("/apple-touch-icon.png"),
  ]);
  const canvas = document.createElement("canvas");
  canvas.width = RESULT_IMAGE.width;
  canvas.height = RESULT_IMAGE.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  header(ctx, topic, icon);
  if (figure) ctx.drawImage(figure, x, y, width, height);
  if (world) line(ctx, 60, 577, 1160, 45, [
    { text: "累計", size: 35, color: pine },
    { text: String(count), size: 40, face: "mono", color: pine, gap: 17 },
    { text: "/", size: 32, face: "mono", color: pine, gap: 8 },
    { text: String(course.wordCount), size: 40, face: "mono", color: pine, gap: 8 },
    { text: "問", size: 35, color: pine, gap: 8 },
  ], "center");
  if (achieved) achievementTag(ctx);
  attempt(ctx, result, large, heading);
  details(ctx, input, large, !!figure);
  const alt = `${course.title}　${heading}　${result.score.toLocaleString()} pt、${result.completedWords}問完走、評価 ${result.rankGrade}`
    + (world ? `。世界地図　累計 ${count} / ${course.wordCount}問` : "")
    + (achieved ? `。${worldAchievement}` : "");
  return { ...await encode(canvas), alt, note };
}
