export type RecordingTarget = { runId: number; phase: "preview" | "live" };
export const recordingCorners = ["topLeft", "topRight", "bottomLeft", "bottomRight"] as const;
export type RecordingCorner = typeof recordingCorners[number];
export type RecordingFrame = {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray | Uint8Array;
};
export type RecordingCrop = { x: number; y: number; width: number; height: number };

const GRID = 11;
const CELL = 3;

/**
 * 描画側との約束（CSS px）。全隅とも同じ向きで、回転・反転しない。
 * 各マスを個別に画素に丸めず、11×11マスを1枚の印として縦横同じ倍率で拡縮する。
 * 練習枠の真の内縁から縦横とも外に3空けて33角の印を置き、その外にも3空ける。
 * つまり外側の帯は各辺39。印の周囲1マスを含め帯全体を不透明な生成りで埋める。
 * 内縁の内側14も切り落とせる余白にし、必要な表示はさらに内側に置く。
 * 最小倍率でも14×26/33 > 11画素（共通のずれ3＋計測1＋切り落とし6＋丸め1）。
 * 印と周囲1マスは固定。更新通知用の変化はこの領域の外に置く。
 */
export const recordingMarker = {
  grid: GRID, cellCss: CELL, sizeCss: GRID * CELL, gapCss: CELL,
  borderCss: (GRID + 2) * CELL, paddingCss: 14,
  dark: "#202622", light: "#F7F6F0",
} as const;

function validTarget({ runId, phase }: RecordingTarget) {
  return Number.isInteger(runId) && runId >= 0 && runId <= 0xffff_ffff &&
    (phase === "preview" || phase === "live");
}

// 下位ビットから座標2〜8。上下・左右・両対角・点対称のどの模様とも、
// 1マスの反転（各軸1ビットの変化）では一致しない行・列の偶奇にする。
const ODD_ROWS = 0b0000011; // y = 2, 3
const ODD_COLS = 0b0101101; // x = 2, 4, 5, 7

/** 回ごとに新しい符号なし32ビットの runId を渡す。左上から行順に1が墨色、0が生成り。 */
export function recordingMarkerCells(target: RecordingTarget, corner: RecordingCorner): Uint8Array {
  const index = recordingCorners.indexOf(corner);
  if (!validTarget(target) || index < 0) throw new RangeError("Invalid recording marker");
  const cells = new Uint8Array(GRID * GRID);
  for (let i = 0; i < GRID; i++) {
    cells[i] = cells[GRID * (GRID - 1) + i] = 1;
    cells[i * GRID] = cells[i * GRID + GRID - 1] = 1;
  }
  // 黒枠と白枠の内側7×7。6×6に固定点・隅・段階・回を入れ、各行と列に
  // パリティを付ける。1ビットの違いも4マスに現れる。誤り訂正はしない。
  const header = 1 | (index << 1) | (target.phase === "live" ? 8 : 0);
  for (let i = 0; i < 36; i++) {
    const bit = i < 4 ? (header >>> i) & 1 : (target.runId >>> (i - 4)) & 1;
    const x = 2 + i % 6;
    const y = 2 + Math.floor(i / 6);
    cells[y * GRID + x] = bit;
    cells[y * GRID + 8] ^= bit;
    cells[8 * GRID + x] ^= bit;
    cells[8 * GRID + 8] ^= bit;
  }
  // 奇数にする行・列はともに偶数本なので、右下の総パリティは変わらない。
  for (let i = 0; i < 6; i++) {
    cells[(2 + i) * GRID + 8] ^= (ODD_ROWS >>> i) & 1;
    cells[8 * GRID + 2 + i] ^= (ODD_COLS >>> i) & 1;
  }
  return cells;
}

// 緑に重みを置いた明度。色相には依存しない。
const INK = 35.5;
const PAPER = 244.75;
const RANGE = PAPER - INK;
const MID = (INK + PAPER) / 2;
const MIN_CONTRAST = 22;
const EXTRA_CONTRAST = 10;

// 共有映像で33 CSS px の一辺が26〜66画素（約0.8〜2倍）。丸める前の
// 実測値で判定し、縦横・四隅の計8辺の長さの差を最大1画素に制限する。
const MIN_SIDE = 26;
const MAX_SIDE = 66;
const MAX_SPREAD = 1;
const MAX_EDGE_DRIFT = 2;
// 対になる角が共に外へ3画素ずれても、計測誤差1画素とにじみ2画素を残す。
const MEASUREMENT_ALLOWANCE = 1;
const INSET = 3 + MEASUREMENT_ALLOWANCE + 2;

// 8ビットの被覆色の丸めは明度で最大0.5。境界に直交する [1,2,1]/4 の
// にじみでは混色画素の重みが1/2になり、再量子化でさらに最大0.5ずれる。
// edgeOffset で元の距離に戻すと、片端の誤差は通常0.0024画素以内、
// にじみを補正したときも0.0072画素以内。内寄せや整数丸めには加えない。
const LUMA_ERROR = 0.5 / 2 + 0.5;
const SHARP_ERROR = 0.5 / RANGE;
const BLUR_ERROR = 2 * LUMA_ERROR / RANGE;
// 境界を挟む2画素には元の混色画素が合計3/4寄与し、それぞれ再量子化される。
const SUM_ERROR = (0.5 * 3 / 4 + 2 * 0.5) * 4 / 3 / RANGE;
// 8倍標本化で境界が最寄りの1/8画素に寄る分。マス中心の明度の確認と、
// 全遷移がこの標本化に合う軸の等間隔・辺長・外余白の判定に使う。
const SAMPLE_STEP = 1 / 8;
const COVERAGE_ERROR = SAMPLE_STEP / 2;
// 墨の割合が 0/8〜8/8 の9色をRGB各8ビットに丸めたときの最大明度差は0.1875。
// 標本位置を識別する誤差であり、識別後の位置には足さない。
const SAMPLED_COLOR_ERROR = 0.1875 / RANGE;

function exceeds(a: number, b: number, limit: number) {
  // 差を取る前の値の大きさで、浮動小数点演算による丸めだけを別に見込む。
  const roundoff = 2 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(b));
  return a - b > limit + roundoff;
}

type Pair = readonly [number, number];

function aligned(a: number, b: number) {
  return !exceeds(Math.max(a, b), Math.min(a, b), MAX_EDGE_DRIFT);
}

/** 独立に読んだ両端の共通部分をさらに縮める。end は含まない。 */
export function inwardSpan(starts: Pair, ends: Pair, limit: number, inset: number) {
  if (!aligned(...starts) || !aligned(...ends)) return null;
  return intersectSpan(starts, ends, limit, inset);
}

function intersectSpan(starts: Pair, ends: Pair, limit: number, inset: number) {
  const start = Math.ceil(Math.max(...starts) + inset);
  const end = Math.floor(Math.min(...ends) - inset);
  if (!(inset >= 0 && Math.min(...starts) >= 0 && Math.max(...ends) <= limit && start < end)) return null;
  return { start, end };
}

type Pixels = RecordingFrame["data"];
type Box = {
  x: number; y: number; w: number; h: number;
  midX: number; midY: number;
  leftError: number; rightError: number; topError: number; bottomError: number;
};

function luma(data: Pixels, offset: number) {
  return (data[offset] + 2 * data[offset + 1] + data[offset + 2]) / 4;
}

type EdgeReading = "normal" | "outside" | "narrowBlur";

// 境界を挟む2画素のうち、片方が単色なら混色した分だけ端を補う。
function edgeOffset(data: Pixels, inside: number, step: number, room: number, reading: EdgeReading) {
  // 角のにじみで縦棒・横棒が1画素短く見えた場合は、辺の中央で境界を取り直す。
  const shift = room > 0 && luma(data, inside - step) < MID ? -1 : 0;
  const p = inside + shift * step;
  const inner = luma(data, p) - INK;
  // 画像端では外側を読めない。内側の混色だけで候補を探し、余白不足で採用はしない。
  if (room + shift === 0) return { offset: shift + inner / RANGE, error: 0 };
  const outer = PAPER - luma(data, p - step);
  // 1マス1画素では棒の内側の白も混ざる。外に墨が出た分は外側だけで読める。
  if (reading === "outside" && outer > 0) return { offset: shift - outer / RANGE, error: SHARP_ERROR };
  const delta = inner - outer;
  // [1,2,1]/4 のにじみでは、端数の絶対値 t (0〜0.5) に対して混色の
  // 少ない側も (1-t)/4 以上。多い側の 1/4 + t/2 から距離を復元する。
  // 2画素の和をぼかしの補正なしで使うと、半画素付近で辺長が約0.25画素飛ぶ。
  if (Math.min(inner, outer) < RANGE / 8 - LUMA_ERROR) {
    // 両方が混色だと差だけでは標本位置を識別できない。通常の測定値は変えない。
    return { offset: shift + delta / RANGE, error: SHARP_ERROR, clear: inner === 0 || outer === 0 };
  }
  if (reading === "narrowBlur") {
    // 細い追加印では、ぼかす前の内側画素にも白が混ざる。外側と内側の
    // 墨の割合を o, i とする。端が内側に t 入れば o = (1-t)/4。
    // 外側に t 出れば、内側が墨一色なら 4o = 2t+1、墨が b だけなら
    // 4o = 2t+b, 4i = t+2b。両式のうち大きい方が外に出た量になる。
    const o = outer / RANGE;
    const i = 1 - inner / RANGE;
    const offset = o <= 0.25 ? 1 - 4 * o : -Math.max(2 * o - 0.5, (8 * o - 4 * i) / 3);
    return { offset: shift + offset, error: 4 * LUMA_ERROR / RANGE };
  }
  const distance = Math.max(0, 2 * Math.max(inner, outer) / RANGE - 0.5);
  // 隣の境界が混ざらない場合は、2画素の明度の和からも同じ位置を読める。
  return { offset: shift + Math.sign(delta) * distance, error: BLUR_ERROR, sum: shift + 4 * delta / (3 * RANGE) };
}

function cellCenter(start: number, size: number, index: number) {
  return start + (index + 0.5) * size / GRID - 0.5;
}

// マス中心を画素中心の間で補間する。縮小時に丸めだけで隣のマスを読まない。
function sample(frame: RecordingFrame, box: Box, col: number, row: number, extraOnly = false) {
  return interpolate(frame, cellCenter(box.x, box.w, col), cellCenter(box.y, box.h, row), extraOnly);
}

function interpolate(frame: RecordingFrame, x: number, y: number, extraOnly = false) {
  if (!(x >= 0 && y >= 0 && x <= frame.width - 1 && y <= frame.height - 1)) {
    // マス中心が画像端と端の画素中心の間にある場合、追加印の確認だけは
    // 画像内の画素で行う。画像外のマスや採用時の余白を補わない。
    if (!extraOnly || !(x >= -0.5 && y >= -0.5 && x < frame.width - 0.5 && y < frame.height - 0.5)) return NaN;
    x = Math.max(0, Math.min(x, frame.width - 1));
    y = Math.max(0, Math.min(y, frame.height - 1));
  }
  const left = Math.floor(x);
  const top = Math.floor(y);
  // 画素中心と一致する軸では重み0の隣の画素を参照しない。
  const p = (top * frame.width + left) * 4;
  const q = (Math.ceil(y) * frame.width + left) * 4;
  const next = (Math.ceil(x) - left) * 4;
  const data = frame.data;
  if (data[p + 3] !== 255 || data[p + next + 3] !== 255 ||
      data[q + 3] !== 255 || data[q + next + 3] !== 255) return NaN;
  const dx = x - left;
  const dy = y - top;
  return (luma(data, p) * (1 - dx) + luma(data, p + next) * dx) * (1 - dy) +
    (luma(data, q) * (1 - dx) + luma(data, q + next) * dx) * dy;
}

function singleBit(bits: number) {
  return bits !== 0 && (bits & (bits - 1)) === 0;
}

// 内側7×7の固定点と全行・全列を照合する。1マスだけ反転して一致する
// 場合はその位置を返す。
function parityError(cells: Uint8Array): "match" | number | null {
  let rows = ODD_ROWS;
  let cols = ODD_COLS;
  for (let y = 2; y < GRID - 2; y++) {
    for (let x = 2; x < GRID - 2; x++) {
      if (!cells[y * GRID + x]) continue;
      rows ^= 1 << (y - 2);
      cols ^= 1 << (x - 2);
    }
  }
  const fixed = cells[2 * GRID + 2] === 1;
  if (!rows && !cols && fixed) return "match";
  if (!singleBit(rows) || !singleBit(cols) || fixed === (rows === 1 && cols === 1)) return null;
  return (2 + Math.log2(rows)) * GRID + 2 + Math.log2(cols);
}

// マス中心を sample と同じ位置で補間し、境界の外から混ざる色は隣のマスで近似する。
// 左の境界を越える長さを画素ごとに求める。右隣は左右を反転して同じ計算をする。
function mixWeights(start: number, size: number, first: number, last: number) {
  const cell = size / GRID;
  function left(fraction: number, blurred: boolean) {
    const edge = fraction + (1 - cell) / 2;
    const overlap = (p: number) => Math.min(1, Math.max(0, edge - p));
    const weight = (p: number) => blurred ? (overlap(p - 1) + 2 * overlap(p) + overlap(p + 1)) / 4 : overlap(p);
    return (1 - fraction) * weight(0) + fraction * weight(1);
  }
  const weights = (blurred: boolean) => Array.from({ length: GRID }, (_, i) => {
    const center = start + (i + 0.5) * cell - 0.5;
    const fraction = center - Math.floor(center);
    const before = left(fraction, blurred);
    const after = left(1 - fraction, blurred);
    return [before, 1 - before - after, after];
  });
  // 両端の墨の棒は紙に挟まれている。棒の中央の実測に近い方を軸ごとに選ぶ。
  const error = (w: number[][]) => Math.abs(PAPER - RANGE * w[0][1] - first) +
    Math.abs(PAPER - RANGE * w[GRID - 1][1] - last);
  const sharp = weights(false);
  const blurred = weights(true);
  return error(blurred) < error(sharp) ? blurred : sharp;
}

// 小さい追加印だけを再検査する。薄いマスを読むときは、周囲から混ざる分を
// 見込んだ中間値を使う。最後に一つの模様から明度を再計算し、全体の整合を確かめる。
function blendedMarker(box: Box, cells: Uint8Array, values: Float64Array, faint: number[], weakBorder: number[]) {
  const mid = Math.floor(GRID / 2);
  const horizontal = mixWeights(box.x, box.w, values[mid * GRID], values[mid * GRID + GRID - 1]);
  const vertical = mixWeights(box.y, box.h, values[mid], values[(GRID - 1) * GRID + mid]);
  function mixed(pattern: Uint8Array, i: number, midpoint = false) {
    const col = i % GRID;
    const row = Math.floor(i / GRID);
    let ink = 0;
    for (let y = -1; y <= 1; y++) {
      for (let x = -1; x <= 1; x++) {
        if (col + x < 0 || col + x >= GRID || row + y < 0 || row + y >= GRID) continue; // 印の外は紙
        const j = i + y * GRID + x;
        const bit = midpoint && i === j ? 0.5 : pattern[j];
        ink += horizontal[col][x + 1] * vertical[row][y + 1] * bit;
      }
    }
    return PAPER - RANGE * ink;
  }

  // 実測値と混色の推定値にそれぞれ明暗判定の幅を見込み、重なりを確かめる。
  function consistent(pattern: Uint8Array) {
    const fits = (i: number) => Math.abs(values[i] - mixed(pattern, i)) <= 2 * MIN_CONTRAST;
    for (let y = 2; y < GRID - 2; y++) {
      for (let x = 2; x < GRID - 2; x++) if (!fits(y * GRID + x)) return false;
    }
    return weakBorder.every(fits);
  }

  // 隣の推定結果を次のマスに伝播させず、すべて同じ読み取りから推定する。
  const pattern = cells.slice();
  for (const i of faint) pattern[i] = Number(values[i] < mixed(cells, i, true));
  const error = parityError(pattern);
  if (error === null) return false;
  // 実際に1マス反転した印も重複候補。まずそのままの模様で照合する。
  if (consistent(pattern)) return true;
  // 固定点と行・列の偶奇が一意に示す薄いマスだけを再検査する。
  if (error === "match" || !faint.includes(error)) return false;
  pattern[error] ^= 1;
  return consistent(pattern);
}

function isMarker(frame: RecordingFrame, box: Box, extraOnly = false) {
  const cells = new Uint8Array(GRID * GRID);
  const values = extraOnly ? new Float64Array(cells.length) : undefined;
  const faint: number[] = [];
  const weakBorder: number[] = [];
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      const ring = Math.min(x, y, GRID - 1 - x, GRID - 1 - y);
      const i = y * GRID + x;
      const value = sample(frame, box, x, y, extraOnly);
      if (!Number.isFinite(value)) return false;
      if (values) values[i] = value;
      const weak = Math.abs(value - MID) < MIN_CONTRAST;
      if (ring < 2) {
        cells[i] = Number(ring === 0);
        if (ring === 0 ? value < MID : value > MID) continue;
        if (!extraOnly || !weak) return false;
        weakBorder.push(i);
      } else {
        cells[i] = Number(value < MID);
        if (weak) faint.push(i);
      }
    }
  }
  const error = parityError(cells);
  if (!weakBorder.length) {
    if (error === "match") return true;
    // 1マスの破損は重複候補に残す。採用時と同じ位置誤差で明暗を確認する。
    if (!faint.length) return error !== null;
    if (error !== null && faint.every((i) =>
      matchesCell(frame, box, cells, i % GRID, Math.floor(i / GRID)))) return true;
  }
  if (!values || faint.length === (GRID - 4) ** 2) return false;
  return blendedMarker(box, cells, values, error === "match" ? [] : faint, weakBorder);
}

// 中心の位置誤差は両端の誤差の内分。採用時は中心の補間に使った画素間だけで
// 重みを動かし、画素中心と一致する軸では隣から色を借りない。
function centerRange(start: number, size: number, index: number, startError: number, endError: number, extraOnly = false) {
  const center = cellCenter(start, size, index);
  const t = (index + 0.5) / GRID;
  const error = COVERAGE_ERROR + (1 - t) * startError + t * endError;
  if (extraOnly) {
    // 不採用の判定では画素中心をまたぐ誤差も含める。補間の傾きが変わる
    // 整数位置と区間両端で、区間内のすべての明度の極値を調べられる。
    const points = [center - error, center + error];
    const pixel = Math.round(center);
    if (points[0] < pixel && pixel < points[1]) points.push(pixel);
    return points;
  }
  return [Math.max(Math.floor(center), center - error), Math.min(Math.ceil(center), center + error)];
}

function matchesCell(frame: RecordingFrame, box: Box, cells: Uint8Array, x: number, y: number) {
  const inside = x >= 0 && x < GRID && y >= 0 && y < GRID;
  const sign = inside && cells[y * GRID + x] ? -1 : 1;
  const contrast = sign * (sample(frame, box, x, y) - MID);
  if (contrast >= MIN_CONTRAST) return true;
  // 周囲の白1マス、透明、明暗の不一致は補わない。同じ明暗を読めたときだけ
  // 推定位置の誤差内で元の明暗差に届くか確かめる。
  if (!inside || !(contrast > 0)) return false;
  const xs = centerRange(box.x, box.w, x, box.leftError, box.rightError);
  const ys = centerRange(box.y, box.h, y, box.topError, box.bottomError);
  return ys.some((py) => xs.some((px) => sign * (interpolate(frame, px, py) - MID) >= MIN_CONTRAST));
}

function matches(frame: RecordingFrame, box: Box, cells: Uint8Array) {
  for (let y = -1; y <= GRID; y++) {
    for (let x = -1; x <= GRID; x++) {
      if (!matchesCell(frame, box, cells, x, y)) return false;
    }
  }
  return true;
}

// 小さい追加印は角が薄く、縦棒が7行だけ残ることがある。
const MIN_BAR_LENGTH = 7;
// 11pxの追加印で左右の縦棒が同じ行で欠けても、別の行から候補を拾う。
const STRIDE = 3;
const HALF_STRIDE = STRIDE / 2;

// 半分だけ墨が載った画素は両端とも白に見えることがある。探索だけは
// 1マスの両端に各1画素と、印の縦横差を見込む。採否には実測値を使う。
function searchSpan(barWidth: number) {
  return (barWidth + 2) * GRID + MAX_SPREAD;
}

// 左の縦棒の中から上下端を探し、上下の横棒を右端までたどる。
// 1個の印は中央に最も近い走査線で一度だけ検査する。
function locate(frame: RecordingFrame, left: number, barEnd: number, y: number): Box | "extra" | null {
  const { data, width } = frame;
  const barWidth = barEnd - left;
  const row = width * 4;
  let middle = left + Math.floor(barWidth / 2);
  // 偶数幅では、にじみで途切れにくい中央2列の暗い方をたどる。
  if (barWidth % 2 === 0) {
    const mid = y * row + middle * 4;
    if (luma(data, mid - 4) < luma(data, mid)) middle--;
  }
  const box = probe(frame, left, middle, y, barWidth);
  if (box) return box;
  // 小さい印で中央の列が模様とつながったら、別の列からも上下端を探す。
  const other = middle === left ? barEnd - 1 : left;
  return other !== middle && probe(frame, left, other, y, barWidth) ? "extra" : null;
}

function probe(frame: RecordingFrame, left: number, middle: number, y: number, barWidth: number): Box | "extra" | null {
  const { data, width, height } = frame;
  const probeLimit = searchSpan(barWidth);
  const row = width * 4;
  const p = y * row + middle * 4;
  if (luma(data, p - row) >= MID) return null;
  let top = y - 1;
  let bottom = y + 1;
  while (top > 0 && luma(data, (top - 1) * row + middle * 4) < MID) {
    top--;
    if (y - top > probeLimit / 2 + HALF_STRIDE) return null;
  }
  while (bottom < height && bottom - top <= probeLimit && luma(data, bottom * row + middle * 4) < MID) bottom++;
  const h = bottom - top;
  // 角だけ白くなると縦棒が短く見える。四辺の中央で測り直すまで候補に残す。
  if (h < MIN_BAR_LENGTH || h > probeLimit) return null;
  // 左の角が上下とも欠けても、印の中央付近なら横棒をたどれる。
  const center = left + Math.floor(h / 2);
  if (center >= width) return null;
  while (top > 0 && bottom - top < probeLimit && luma(data, (top - 1) * row + center * 4) < MID) top--;
  while (bottom < height && bottom - top < probeLimit && luma(data, bottom * row + center * 4) < MID) bottom++;
  // 別の縦列で角の見え方が違っても、横棒で測り直した中央の走査行だけで数える。
  if (y !== Math.round((top + bottom - 1) / (2 * STRIDE)) * STRIDE) return null;
  const halfBar = Math.floor((bottom - top) / (2 * GRID));
  let upper = (top + halfBar) * row;
  let lower = (bottom - 1 - halfBar) * row;
  // 上下とも白く見えたら、同じ横棒の隣の行で幅を測り直す。
  // 外縁を読んでいたときは内側を調べる。再探索は不採用の判定にだけ使う。
  const extraOnly = luma(data, upper + center * 4) >= MID && luma(data, lower + center * 4) >= MID;
  if (extraOnly) {
    const step = halfBar > 0 ? -row : row;
    upper += step;
    lower -= step;
  }
  let right = center;
  while (right < width && right - left <= probeLimit &&
      (luma(data, upper + right * 4) < MID || luma(data, lower + right * 4) < MID)) right++;
  if (right === center || right - left < MIN_BAR_LENGTH || right - left > probeLimit) return null;
  const box = measure(frame, left, top, right, bottom);
  if (isMarker(frame, box)) return extraOnly ? "extra" : box;
  // 小さい印の再検査は不採用にだけ使う。にじみを補正した辺で照合し、
  // 棒の内側の白が混ざった場合に備えて外側からも読む。
  const side = Math.max(right - left, bottom - top);
  if (side >= MIN_SIDE) return null;
  if (isMarker(frame, box, true)) return "extra";
  if (side <= GRID) return null; // 両軸とも最初から外側を使っている。
  for (const reading of ["outside", "narrowBlur"] as const) {
    if (isMarker(frame, measure(frame, left, top, right, bottom, reading), true)) return "extra";
  }
  return null;
}

type Extent = [left: number, top: number, right: number, bottom: number];

// 通常の印にならなかった暗い区間を、横棒と縦棒の両方として調べる。
function collectCandidates(frame: RecordingFrame, left: number, end: number, y: number, candidates: Extent[]) {
  const { data, width, height } = frame;
  const side = end - left;
  // 左右の縦棒が走査行で両方欠けても、横棒の幅から上下を推定できる。
  // 両端が各1画素短く見える通常の印を重複として数えない。
  if (side >= MIN_BAR_LENGTH && side + 2 < MIN_SIDE) {
    if (y + side <= height) candidates.push([left, y, end, y + side]);
    if (y + 1 >= side) candidates.push([left, y + 1 - side, end, y + 1]);
  }

  const span = searchSpan(side);
  // 外枠が途中で切れても内側の白い帯をたどれる。帯を挟む墨の外端と、
  // 直交する白い帯を探すための両端の位置を返す。end は含まない。
  function crossBand(origin: number, step: number, pos: number, limit: number) {
    const dark = (i: number) => luma(data, origin + i * step) < MID;
    if (pos < 0 || pos >= limit || dark(pos)) return null;
    let first = pos;
    let last = pos;
    while (first > 0 && pos - first < span && !dark(first - 1)) first--;
    while (last + 1 < limit && last - first < span && !dark(last + 1)) last++;
    if (first === 0 || last + 1 === limit || last - first + 1 < MIN_BAR_LENGTH - 2 || last - first >= span) return null;
    let start = first - 1;
    let end = last + 2;
    while (start > 0 && end - start <= span && dark(start - 1)) start--;
    while (end < limit && end - start <= span && dark(end)) end++;
    if (end - start > span) return null;
    const half = Math.floor(Math.min((end - start) / GRID, last - first) / 2);
    return { start, end, first: first + half, last: last - half };
  }

  // 縦棒の左右の白い列から、上下の白い行をたどる。
  const half = Math.floor((side - 1) / 2);
  for (const x of [end + half, left - 1 - half]) {
    const vertical = crossBand(x * 4, width * 4, y, height);
    if (!vertical) continue;
    for (const line of [vertical.first, vertical.last]) {
      const horizontal = crossBand(line * width * 4, 4, x, width);
      if (horizontal) candidates.push([horizontal.start, vertical.start, horizontal.end, vertical.end]);
    }
  }
}

function measure(
  frame: RecordingFrame, left: number, top: number, right: number, bottom: number,
  reading?: EdgeReading | "median",
): Box {
  const { data, width, height } = frame;
  const row = width * 4;
  const w = right - left;
  const h = bottom - top;
  const midX = Math.floor((left + right) / 2);
  const midY = Math.floor((top + bottom) / 2);
  const mode = reading === "median" ? undefined : reading;
  const readX = mode ?? (w <= GRID ? "outside" : "normal");
  const readY = mode ?? (h <= GRID ? "outside" : "normal");
  // 追加印の有無だけは平行な5本の中央値を使う。採用する印の端は
  // 従来どおり中央1本で測り、別の線で欠けを補って採用しない。
  function edge(p: number, step: number, stride: number, room: number, mode: EdgeReading) {
    const center = edgeOffset(data, p, step, room, mode);
    if (reading !== "median") return center;
    const at = (i: number) => edgeOffset(data, p + i * stride, step, room, mode);
    const a = at(-1);
    const b = at(1);
    if (a.offset === center.offset && b.offset === center.offset) return center;
    return [at(-2), a, center, b, at(2)].sort((u, v) => u.offset - v.offset)[2];
  }
  const dx0 = edge(midY * row + left * 4, 4, row, left, readX);
  const dy0 = edge(top * row + midX * 4, row, 4, top, readY);
  const dx1 = edge(midY * row + (right - 1) * 4, -4, row, width - right, readX);
  const dy1 = edge((bottom - 1) * row + midX * 4, -row, 4, height - bottom, readY);
  // 先に端数同士を足し、画像内の位置による桁落ちで66画素の上限を超えないようにする。
  return {
    x: left + dx0.offset, y: top + dy0.offset, midX, midY,
    w: w - (dx0.offset + dx1.offset), h: h - (dy0.offset + dy1.offset),
    leftError: dx0.error, rightError: dx1.error, topError: dy0.error, bottomError: dy1.error,
  };
}

type Corner = { box: Box; cells: Uint8Array };

// 回・段階・隅を問わず、外端の誤差内で印の可能性が残るかだけを調べる。
function possibleDuplicate(frame: RecordingFrame, box: Box) {
  const xs = Array.from({ length: GRID }, (_, x) => centerRange(box.x, box.w, x, box.leftError, box.rightError, true));
  const ys = Array.from({ length: GRID }, (_, y) => centerRange(box.y, box.h, y, box.topError, box.bottomError, true));
  let rows = ODD_ROWS, cols = ODD_COLS;
  let uncertainRows = 0, uncertainCols = 0;
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      let dark = false, light = false;
      for (const py of ys[y]) {
        for (const px of xs[x]) {
          const contrast = interpolate(frame, px, py, true) - MID;
          if (contrast <= -EXTRA_CONTRAST) dark = true;
          if (contrast >= EXTRA_CONTRAST) light = true;
        }
      }
      const ring = Math.min(x, y, GRID - 1 - x, GRID - 1 - y);
      if (ring < 2) {
        if (ring === 0 ? !dark : !light) return false;
        continue;
      }
      if (x === 2 && y === 2) light = false; // 固定点は墨色
      if (!dark && !light) return false;
      // 明暗の両方があり得る行・列は、偶奇だけでは除外できない。
      if (dark && light) {
        uncertainRows |= 1 << (y - 2);
        uncertainCols |= 1 << (x - 2);
      } else if (dark) {
        rows ^= 1 << (y - 2);
        cols ^= 1 << (x - 2);
      }
    }
  }
  return !(rows & ~uncertainRows) && !(cols & ~uncertainCols);
}

// 同じ印を別の走査線から数え直さない。追加探索の結果は不採用にだけ使う。
function hasExtra(frame: RecordingFrame, candidates: Extent[], corners: Corner[]) {
  const checked = new Set<string>();
  for (const extent of candidates) {
    const [left, top, right, bottom] = extent;
    if (corners.some(({ box }) => Math.abs(left - box.x) <= MEASUREMENT_ALLOWANCE &&
        Math.abs(top - box.y) <= MEASUREMENT_ALLOWANCE &&
        Math.abs(right - (box.x + box.w)) <= MEASUREMENT_ALLOWANCE &&
        Math.abs(bottom - (box.y + box.h)) <= MEASUREMENT_ALLOWANCE)) continue;
    const key = extent.join(",");
    if (checked.has(key)) continue;
    checked.add(key);
    const box = measure(frame, ...extent, "median");
    if (isMarker(frame, box) || possibleDuplicate(frame, box)) return true;
  }
  return false;
}

type Interval = { lo: number; hi: number };
type Boundary = Interval & { index: number };

function rowRange(rows: Interval[], sharp = false): Interval | null {
  if (rows.length < 2) return rows[0] ?? null;
  const lows = rows.map((row) => row.lo).sort((a, b) => b - a);
  const highs = rows.map((row) => row.hi).sort((a, b) => a - b);
  if (!exceeds(lows[0], highs[0], 0)) {
    // 鮮明な境界では明→暗と暗→明で丸めが逆になる。中央値を使い、
    // 同数なら中央2行を残す。にじみを補正した区間は共通部分を使う。
    const k = sharp ? Math.floor(rows.length / 2) : 0;
    return { lo: lows[k], hi: highs[k] };
  }
  // 1行を除いて区間が重なるなら、外れたのは最大の下限か最小の上限を
  // 与えた行。どちらを除いても重なるときは、両方を覆う範囲を残す。
  const omitLow = !exceeds(lows[1], highs[0], 0);
  const omitHigh = !exceeds(lows[0], highs[1], 0);
  if (!omitLow && !omitHigh) return null;
  return { lo: lows[omitLow ? 1 : 0], hi: highs[omitHigh ? 1 : 0] };
}

function edgeTransitions(frame: RecordingFrame, { box, cells }: Corner, axis: "x" | "y") {
  const { data, width } = frame;
  const horizontal = axis === "x";
  const step = horizontal ? 4 : width * 4;
  const stride = horizontal ? width * 4 : 4;
  const size = horizontal ? box.w : box.h;
  const startError = horizontal ? box.leftError : box.topError;
  const endError = horizontal ? box.rightError : box.bottomError;
  if (startError !== endError) return null;
  const cross = horizontal ? box.y : box.x;
  const pitch = (horizontal ? box.h : box.w) / GRID;
  const crossBlur = horizontal
    ? box.topError === BLUR_ERROR || box.bottomError === BLUR_ERROR
    : box.leftError === BLUR_ERROR || box.rightError === BLUR_ERROR;
  const bit = (k: number, j: number) => k < 0 || k >= GRID ? 0 : cells[horizontal ? j * GRID + k : k * GRID + j];
  // 標本化で両端が動く分と、隣り合う境界が互いに近づく分を見込む。
  const minPitch = (size - startError - endError - 2 * COVERAGE_ERROR) / GRID - 2 * COVERAGE_ERROR;
  const crossError = 2 * COVERAGE_ERROR + BLUR_ERROR;

  // 直交方向のぼかしで単独の遷移が残らない場合。両端から内分した位置に
  // 最も近い画素は、ぼかしを含めても同じ軸の隣の境界には届かない。
  // 直交方向は隣のマスが混ざる量を上下限で見込み、行ごとに標本の範囲を求める。
  function mixedSample(i: number) {
    const estimate = box[axis] + i * size / GRID;
    const pixel = Math.floor(estimate);
    const blurred = startError === BLUR_ERROR;
    const error = (blurred ? 1.5 : 1) / RANGE; // 元の色と各ぼかしの丸めはそれぞれ最大0.5。
    const unit = (v: number) => Math.max(0, Math.min(1, v));
    const lower = (v: number) => Math.ceil((v - crossError) / SAMPLE_STEP) * SAMPLE_STEP;
    const upper = (v: number) => Math.floor((v + crossError) / SAMPLE_STEP) * SAMPLE_STEP;
    const rows: Interval[] = [];
    for (let j = 1; j < GRID - 1; j++) {
      if (bit(i - 1, j) === bit(i, j)) continue;
      const line = Math.floor(cross + (j + 0.5) * pitch);
      const p = line * stride + pixel * step;
      if (data[p + 3] !== 255) continue;
      const ink = (PAPER - luma(data, p)) / RANGE;
      // 直交方向の両隣は各1画素、重み1/4。占める長さも標本刻みで絞る。
      const before = cross + j * pitch - (line - 1);
      const after = line + 2 - (cross + (j + 1) * pitch);
      const fits = (position: number) => {
        const t = pixel + 1 - position;
        const w = blurred ? (unit(t - 1) + 2 * unit(t) + unit(t + 1)) / 4 : unit(t);
        const row = (n: number) => (1 - w) * bit(i - 1, n) + w * bit(i, n);
        const center = row(j);
        let min = center - error;
        let max = center + error;
        function mix(distance: number, change: number) {
          const a = unit(lower(distance)) * change / 4;
          const b = unit(upper(distance)) * change / 4;
          min += Math.min(a, b);
          max += Math.max(a, b);
        }
        mix(before, row(j - 1) - center);
        mix(after, row(j + 1) - center);
        return ink >= min && ink <= max;
      };
      let lo = lower(estimate);
      let hi = upper(estimate);
      while (lo <= hi && !fits(lo)) lo += SAMPLE_STEP;
      while (lo < hi && !fits(hi)) hi -= SAMPLE_STEP;
      if (lo <= hi) rows.push({ lo, hi });
    }
    return rowRange(rows);
  }

  const bounds: Boundary[] = [];
  const mixed: Boundary[] = [];
  function readLine(line: number, boundary: number, dark: number) {
    const direction = dark ? 1 : -1;
    const inside = line * stride + (dark ? boundary : boundary - 1) * step;
    const delta = direction * step;
    const shift = luma(data, inside) >= MID ? 1 : luma(data, inside - delta) < MID ? -1 : 0;
    const p = inside + shift * delta;
    if (data[p + 3] !== 255 || data[p - delta + 3] !== 255 ||
        luma(data, p) >= MID || luma(data, p - delta) < MID) return null;
    const reading = edgeOffset(data, p, delta, 2, "normal");
    if (reading.error !== startError || (!reading.clear && reading.sum === undefined)) return null;
    const position = boundary + direction * (shift + reading.offset);
    let lo = position - startError;
    let hi = position + startError;
    if (reading.sum !== undefined && minPitch >= 2 + Math.abs(reading.offset) + reading.error) {
      // 2画素とその左右1画素ずつに隣の遷移が届かなければ、和と濃い側の両方を使う。
      const sum = boundary + direction * (shift + reading.sum);
      lo = Math.max(lo, sum - SUM_ERROR);
      hi = Math.min(hi, sum + SUM_ERROR);
    }
    return exceeds(lo, hi, 0) ? null : { lo, hi };
  }

  for (let i = 0; i <= GRID; i++) {
    const outer = i === 0 || i === GRID;
    const boundary = Math.round(box[axis] + i * size / GRID);
    const rows: Interval[] = [];
    let expected = false;
    // 外端は measure と同じ行・列を検査する。別の行で欠測を補わない。
    const first = outer ? Math.floor(GRID / 2) : 1;
    const last = outer ? first : GRID - 2;
    for (let j = first; j <= last; j++) {
      const dark = bit(i, j);
      if (bit(i - 1, j) === dark) continue;
      expected = true;
      const line = outer ? (horizontal ? box.midY : box.midX) : Math.floor(cross + (j + 0.5) * pitch);
      if (!outer && crossBlur) {
        const changes = (n: number) => bit(i, n) !== dark || bit(i - 1, n) === dark;
        if ((line - 1 < cross + j * pitch + crossError && changes(j - 1)) ||
            (line + 2 > cross + (j + 1) * pitch - crossError && changes(j + 1))) continue;
      }
      // 遷移が1マスだけに現れる場合もある。直交方向ににじまない場合は、
      // マスに収まる画素行をそれぞれ独立に読む。
      const single = outer || crossBlur;
      const from = single ? line : Math.ceil(cross + j * pitch - SHARP_ERROR);
      const to = single ? line + 1 : Math.floor(cross + (j + 1) * pitch + SHARP_ERROR);
      for (let k = from; k < to; k++) {
        const interval = readLine(k, boundary, dark);
        if (interval) rows.push(interval);
      }
    }
    const bound = rowRange(rows, startError === SHARP_ERROR);
    if (bound) bounds.push({ index: i, ...bound });
    else if (!outer && expected && crossBlur && minPitch >= 2 + crossError) {
      // 単独で読める行がなければ、隣のマスが混ざっても両立する標本を残す。
      const range = mixedSample(i);
      if (range) mixed.push({ index: i, lo: range.lo - COVERAGE_ERROR, hi: range.hi + COVERAGE_ERROR });
    }
  }
  return bounds.length >= 2 ? { bounds, mixed } : null;
}

// 各境界は原点 + i × ピッチ。全組で原点を消去し、両立するピッチを求める。
function pitchRange(bounds: Boundary[]) {
  let low = -Infinity;
  let high = Infinity;
  for (let i = 0; i < bounds.length; i++) {
    const a = bounds[i];
    for (let j = i + 1; j < bounds.length; j++) {
      const b = bounds[j];
      const cells = b.index - a.index;
      low = Math.max(low, (b.lo - a.hi) / cells);
      high = Math.min(high, (b.hi - a.lo) / cells);
    }
  }
  if (exceeds(low, high, 0)) return null;
  return { bounds, low, high };
}

type Pitch = NonNullable<ReturnType<typeof pitchRange>>;

function axisLimits(frame: RecordingFrame, corner: Corner, axis: "x" | "y", reverse: boolean) {
  const { box } = corner;
  const size = axis === "x" ? box.w : box.h;
  const limit = axis === "x" ? frame.width : frame.height;
  const startError = axis === "x" ? box.leftError : box.topError;
  const endError = axis === "x" ? box.rightError : box.bottomError;
  const gap = size / GRID;
  const start = box[axis];
  const end = start + size;
  const measured = reverse ? start - gap : end + gap;
  const gapError = (startError + endError) / GRID;
  const error = (reverse ? startError : endError) + gapError;
  const position = reverse ? limit - measured : measured;
  const axisInfo = {
    measured, limit, reverse,
    observed: { lo: position - error, hi: position + error },
    shortBefore: exceeds(gap, start, startError + gapError),
    shortAfter: exceeds(end + gap, limit, endError + gapError),
  };
  const endpoints = [
    { index: 0, lo: start - startError, hi: start + startError },
    { index: GRID, lo: end - endError, hi: end + endError },
  ];
  const readings = edgeTransitions(frame, corner, axis);
  const bounds = readings?.bounds ?? endpoints;
  const area = pitchRange(bounds);
  const samples: Boundary[] = [];
  // 面積と競合するときは9色を識別できる場合だけ標本化の幅を認める。
  // 面積では両立しないときは、1行しか読めない境界も元の誤差区間で調べる。
  const correction = area ? SHARP_ERROR - SAMPLED_COLOR_ERROR : 0;
  for (const { index, lo, hi } of bounds) {
    // 行の候補が複数の標本位置にまたがるときも、両端を半標本分ずつ広げる。
    let first = Math.round(lo / SAMPLE_STEP) * SAMPLE_STEP;
    let last = Math.round(hi / SAMPLE_STEP) * SAMPLE_STEP;
    if (exceeds(lo + correction, first, 0)) first += SAMPLE_STEP;
    if (exceeds(last, hi - correction, 0)) last -= SAMPLE_STEP;
    if (first > last) break;
    samples.push({ index, lo: first - COVERAGE_ERROR, hi: last + COVERAGE_ERROR });
  }
  const onGrid = samples.length === bounds.length;
  if (onGrid && readings?.mixed.length) {
    samples.push(...readings.mixed);
    samples.sort((a, b) => a.index - b.index);
  }
  const sampled = onGrid ? pitchRange(samples) : null;
  if (!area && !sampled) {
    // 内部1本だけが他の全境界と矛盾する場合と、SVGの各列が個別に
    // 丸められた場合を区別する。後者は両端を使い、他の軸の制約を残す。
    let points = onGrid ? samples : bounds;
    if (points.some((b, i) => i > 0 && points[i - 1].hi >= b.lo)) return null;
    const direct = pitchRange(endpoints)!;
    const fallback = { ...axisInfo, area: direct, sampled: direct };
    if (!onGrid) {
      // 等間隔かの判別だけに半標本分を見込む。鮮明な軸では縮小時の再量子化も加える。
      const rounding = COVERAGE_ERROR + (startError === SHARP_ERROR ? SHARP_ERROR : 0);
      // 1本のずれを除いて等間隔かどうかも、同じ丸め幅で判定する。
      points = bounds.map(({ index, lo, hi }) => ({ index, lo: lo - rounding, hi: hi + rounding }));
      if (pitchRange(points)) return fallback;
    }
    if (points.some((b) => b.index !== 0 && b.index !== GRID &&
        pitchRange(points.filter((other) => other !== b)))) return null;
    return fallback;
  }
  return { ...axisInfo, area, sampled };
}

type AxisLimits = NonNullable<ReturnType<typeof axisLimits>>;
const PITCH_SPREAD = MAX_SPREAD / GRID;
type Line = Interval & { slope: number };
type Edge = Interval & { lines: Line[]; observed: Interval };

// 方式の選択は寸法・余白を課す前に行う。判定に失敗した方式を緩めて再試行しない。
function fits(axes: AxisLimits[]): Pitch[][] {
  const common: Pitch[][] = [];
  for (const model of ["area", "sampled"] as const) {
    if (axes.every((a) => a[model])) common.push(axes.map((a) => a[model]!));
  }
  if (common.length) return common;
  // 共通の方式がなければ、軸ごとに標本位置を残す。面積だけが合う軸は
  // 各境界を半標本の幅まで広げる。SVGの両端だけを使う軸は上で確定済み。
  return [axes.map(({ area, sampled }) => sampled ?? pitchRange(area!.bounds.map(({ index, lo, hi }) => {
    const center = (lo + hi) / 2;
    return { index, lo: Math.min(lo, center - COVERAGE_ERROR), hi: Math.max(hi, center + COVERAGE_ERROR) };
  }))!)];
}

// 右・下は画像端から反転して測る。内縁 e と境界の距離が k マスなら
// lo + k*p <= e <= hi + k*p。外余白を含めると 13*p <= e <= limit。
// 各軸で許されるピッチ p と、8軸共通の区間 [s, s + PITCH_SPREAD] を交差させる。
function edgeRange(axis: AxisLimits, fit: Pitch, s: Interval): Edge | null {
  const { limit, reverse, observed } = axis;
  // 余白が画像端をまたぎ、両端の実測でも足りない場合は採用を保留する。
  // 内部の境界で余白が確定すれば、標本の丸めだけでは落とさない。
  if (axis.shortBefore && !fit.bounds.some((b) => !exceeds((b.index + 1) * fit.high, b.lo, 0))) return null;
  if (axis.shortAfter && !fit.bounds.some((b) => !exceeds(b.hi + (GRID + 1 - b.index) * fit.high, limit, 0))) return null;
  const span = GRID + 2;
  const low = Math.max(fit.low, MIN_SIDE / GRID);
  let high = Math.min(fit.high, MAX_SIDE / GRID, limit / span);
  const lines: Line[] = [{ slope: span, lo: 0, hi: Infinity }];
  for (const b of fit.bounds) {
    const slope = reverse ? b.index + 1 : GRID + 1 - b.index;
    const lo = reverse ? limit - b.hi : b.lo;
    const hi = reverse ? limit - b.lo : b.hi;
    high = Math.min(high, hi / (span - slope), (limit - lo) / slope);
    lines.push({ slope, lo, hi });
  }
  if (exceeds(low, high, 0)) return null;
  s.lo = Math.max(s.lo, low - PITCH_SPREAD);
  s.hi = Math.min(s.hi, high);

  // 各直線は単調増加。下限は max(low, s)、上限は min(high, s + 幅) で決まる。
  // low と high での値は定数項として残し、他の直線は s の式に直す。
  let lo = 0;
  let hi = limit;
  for (const line of lines) {
    lo = Math.max(lo, line.lo + line.slope * low);
    hi = Math.min(hi, line.hi + line.slope * high);
    line.hi += line.slope * PITCH_SPREAD;
  }
  lines.push({ slope: 0, lo, hi });
  return { lo, hi, lines, observed };
}

// 同じ辺の2軸が指す内縁の差を両方向で調べる。下限の最大と上限の最小の
// 差が2以下になる条件を、全直線の組から s の一次不等式に落とす。
function constrainDrift(a: Edge, b: Edge, s: Interval) {
  if (exceeds(a.lo, b.hi, MAX_EDGE_DRIFT)) return false;
  if (!exceeds(a.hi, b.lo, MAX_EDGE_DRIFT)) return true;
  // ずれが許容値をまたぐ場合も、両端の実測で許容外なら採用しない。
  if (exceeds(a.observed.lo, b.observed.hi, MAX_EDGE_DRIFT)) return false;
  for (const lower of a.lines) {
    for (const upper of b.lines) {
      const delta = lower.slope - upper.slope;
      const room = upper.hi + MAX_EDGE_DRIFT - lower.lo;
      if (delta > 0) s.hi = Math.min(s.hi, room / delta);
      else if (delta < 0) s.lo = Math.max(s.lo, room / delta);
      else if (exceeds(lower.lo, upper.hi, MAX_EDGE_DRIFT)) return false;
    }
  }
  return true;
}

function solve(axes: AxisLimits[], pitches: Pitch[]) {
  const s = { lo: MIN_SIDE / GRID, hi: MAX_SIDE / GRID };
  const edges: Edge[] = [];
  for (const [i, axis] of axes.entries()) {
    const edge = edgeRange(axis, pitches[i], s);
    if (!edge) return null;
    const other = edges[i - 1];
    if (i % 2 && (!constrainDrift(other, edge, s) || !constrainDrift(edge, other, s))) return null;
    edges.push(edge);
  }
  return exceeds(s.lo, s.hi, 0) ? null : edges;
}

function geometry(frame: RecordingFrame, corners: Corner[]) {
  const [tl, tr, bl, br] = corners;
  const axes: AxisLimits[] = [];
  for (const [a, b, axis, reverse] of [
    [tl, bl, "x", false], [tr, br, "x", true], [tl, tr, "y", false], [bl, br, "y", true],
  ] as const) {
    for (const corner of [a, b]) {
      const limits = axisLimits(frame, corner, axis, reverse);
      if (!limits) return null;
      axes.push(limits);
    }
  }
  const solutions = fits(axes).map((pitches) => solve(axes, pitches)).filter((edges) => edges !== null);
  if (!solutions.length) return null;

  const edges: number[] = [];
  for (const [i, axis] of axes.entries()) {
    // 組の制約で絞る前の広い範囲を使い、全方式・全配置で内側になる方を選ぶ。
    const lo = Math.min(...solutions.map((solution) => solution[i].lo));
    const hi = Math.max(...solutions.map((solution) => solution[i].hi));
    if (exceeds(hi, lo, MEASUREMENT_ALLOWANCE)) return null;
    edges.push(axis.reverse
      ? Math.min(axis.limit - hi, axis.measured - MEASUREMENT_ALLOWANCE)
      : Math.max(hi, axis.measured + MEASUREMENT_ALLOWANCE));
  }
  const [l0, l1, r0, r1, t0, t1, b0, b1] = edges;
  const guard = INSET - MEASUREMENT_ALLOWANCE;
  const x = intersectSpan([l0, l1], [r0, r1], frame.width, guard);
  const y = intersectSpan([t0, t1], [b0, b1], frame.height, guard);
  return x && y ? { x, y } : null;
}

/** 同じ一枚からだけ探索・判定する。[x, x + width) × [y, y + height) はこの画像にだけ使う。 */
export function findRecordingCrop(frame: RecordingFrame, target: RecordingTarget): RecordingCrop | null {
  const { width, height, data } = frame;
  if (!validTarget(target) || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < MIN_SIDE * 2 || height < MIN_SIDE * 2 || !ArrayBuffer.isView(data) ||
      data.BYTES_PER_ELEMENT !== 1 || data.length !== width * height * 4) return null;

  const corners: Corner[] = [];
  const candidates: Extent[] = [];
  let largest = MIN_SIDE;
  const maxBarBytes = 4 * Math.max(MIN_SIDE, Math.ceil(Math.min(width, height) / GRID));
  // 走査行の暗い区間を一度ずつたどり、4個そろった後も重複を探す。
  for (let y = STRIDE; y < height - 1; y += STRIDE) {
    const offset = y * width * 4;
    const end = offset + width * 4;
    for (let p = offset; p < end; p += 4) {
      if (luma(data, p) >= MID) continue;
      const start = p;
      p += 4;
      while (p < end && luma(data, p) < MID) p += 4;
      if (p - start > maxBarBytes) continue;
      const left = (start - offset) / 4;
      const right = (p - offset) / 4;
      const box = p === end ? null : locate(frame, left, right, y);
      if (box === "extra") return null;
      if (!box) {
        collectCandidates(frame, left, right, y, candidates);
        continue;
      }

      largest = Math.max(largest, box.w, box.h);
      const corner = (sample(frame, box, 3, 2) < MID ? 1 : 0) | (sample(frame, box, 4, 2) < MID ? 2 : 0);
      if (corners[corner]) return null;
      const cells = recordingMarkerCells(target, recordingCorners[corner]);
      if (!matches(frame, box, cells)) return null;
      corners[corner] = { box, cells };
    }
  }
  const [tl, tr, bl, br] = corners;
  if (!tl || !tr || !bl || !br) return null;
  const spans = geometry(frame, corners);
  if (!spans || hasExtra(frame, candidates, corners)) return null;
  const { x, y } = spans;
  // 内側の余白同士が重なる寸法では必要な表示を収められない。
  const padding = recordingMarker.paddingCss * largest / recordingMarker.sizeCss;
  if (x.end - x.start <= 2 * (padding - INSET) || y.end - y.start <= 2 * (padding - INSET)) return null;
  return { x: x.start, y: y.start, width: x.end - x.start, height: y.end - y.start };
}
