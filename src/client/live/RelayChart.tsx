import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { relayTiming } from "../../shared/relay";
import { legSeconds, type RelayPoint } from "./relay-history";
import { useMovingLimit } from "./ScoreBars";

export type ChartOptions = { full: boolean; auto: boolean };
type PlotProps = ChartOptions & {
  points: readonly RelayPoint[];
  leg: number;
  size: number;
  current: boolean;
  inPlay: boolean;
};

const side = (gap: number) => gap > 0 ? "青" : "白";
const start = (leg: number) => relayTiming(0, leg).startsAt / 1000;
const legLabel = (leg: number) => "第" + leg + "区";
const inRange = (gap: number, bound: number) => Math.max(-bound, Math.min(bound, gap));

// Keep the time coordinate in seconds, including the scheduled exchanges.
// A segment ends at its last observation, even while the room clock runs on.
function plotData(visible: readonly RelayPoint[], full: boolean, leg: number, size: number, width: number, bound: number) {
  const duration = full ? start(size) + legSeconds : legSeconds;
  const x = (time: number) => 4 + (width - 8) * time / duration;
  const position = (p: RelayPoint) => x((full ? start(p.leg) : 0) + p.second);
  const paths = { blue: "", white: "", line: "" };
  const dots = [], turns = [];
  for (const [i, point] of visible.entries()) {
    const at = position(point);
    const previous = visible[i - 1];
    const gap = inRange(point.gap, bound);
    if (point.joined && previous) {
      const prior = inRange(previous.gap, bound);
      if (prior) paths[prior > 0 ? "blue" : "white"] += "M" + position(previous) + " 0V" + -prior + "H" + at + "V0Z";
      paths.line += "H" + at + "V" + -gap;
    } else {
      paths.line += "M" + at + " " + -gap;
    }
    if (point.turn) turns.push(point);
    if (point.turn || !visible[i + 1]?.joined || point.kind === "start" || gap !== point.gap) dots.push(point);
  }
  const lines = full ? Array.from({ length: size }, (_, i) => x(start(i + 1))) :
    Array.from({ length: 5 }, (_, i) => x(legSeconds * i / 4));
  const ticks: { x: number; text: string; active: boolean }[] = [];
  const indices = lines.map((_, i) => i);
  // Prioritise the current leg and the endpoints when ten labels cannot fit.
  const order = full ? [leg - 1, 0, size - 1, ...indices] : [0, 4, 2, 1, 3];
  const spacing = full ? 52 : 40;
  for (const i of new Set(order)) {
    const center = full ? x(start(i + 1) + legSeconds / 2) : lines[i];
    const at = Math.max(spacing / 2, Math.min(width - spacing / 2, center));
    if (ticks.some(t => Math.abs(t.x - at) < spacing)) continue;
    ticks.push({ x: at, text: full ? legLabel(i + 1) : legSeconds * i / 4 + "秒", active: full && leg === i + 1 });
  }
  ticks.sort((a, b) => a.x - b.x);
  const notes: { point: RelayPoint; x: number; text: string }[] = [];
  const margin = full ? 49 : 28;
  for (let i = turns.length - 1; i >= 0 && notes.length < (full ? 1 : 3) && width >= margin * 2; --i) {
    const point = turns[i];
    const at = Math.min(width - margin, Math.max(margin, position(point)));
    if (notes.some(n => n.point.gap * point.gap > 0 && Math.abs(n.x - at) < margin * 2 + 4)) continue;
    notes.push({ point, x: at, text: side(point.gap) + " " + (full ? legLabel(point.leg) + " " : "") + point.second + "秒" });
  }
  return { paths, dots, turns, lines, ticks, notes, position, handoff: x(start(2)) - x(legSeconds) };
}

function Plot({ leg, size, full, auto, points, current, inPlay }: PlotProps) {
  const id = useId();
  const plot = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 320, height: 110 });
  useLayoutEffect(() => {
    if (!window.ResizeObserver) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setSize({ width, height });
    });
    observer.observe(plot.current!);
    return () => observer.disconnect();
  }, []);
  const visible = useMemo(() => full ? points : points.filter(p => p.leg === leg), [points, full, leg]);
  const peak = visible.reduce((n, point) => Math.max(n, Math.abs(point.gap)), 0);
  const target = auto ? Math.max(30, peak + 20) : Math.max(200, peak);
  // Losing the current comparison settles the axis immediately. While paused,
  // only a range change can move it, including a reversal before it settles.
  const scope = full ? "full" : "leg";
  const [restingScope, setRestingScope] = useState<"leg" | "full" | "moving">(scope);
  const moveAxis = current || (inPlay && scope !== restingScope);
  const bound = useMovingLimit(peak, target, auto, moveAxis);
  const nextScope = current || bound === target ? scope : "moving";
  if (restingScope !== nextScope) setRestingScope(nextScope);
  // Rebuild the path during overflow only. Once every point fits, a single
  // transform moves the curve and both fills with the symmetric axis.
  const cap = Math.min(peak, bound);
  const { paths, dots, turns, lines, ticks, notes, position, handoff } =
    useMemo(() => plotData(visible, full, leg, size, width, cap), [visible, full, leg, size, width, cap]);
  const label = Math.round(bound).toLocaleString("ja-JP");
  const scale = height / (2 * bound);
  const transform = `translate(0 ${height / 2}) scale(1 ${scale})`;
  const y = (point: RelayPoint) => height / 2 * (1 - inRange(point.gap, bound) / bound);
  const head = current ? visible.at(-1) : undefined;
  const description = [
    (full ? "全区間" : legLabel(leg)) + "の点差。上が青、下が白。縦軸は同点から各" + label + "点まで",
    ...turns.map(p => legLabel(p.leg) + p.second + "秒に" + side(p.gap) + "が逆転"),
    head ? (head.gap ? side(head.gap) + "が" + Math.abs(head.gap) + "点上" : "同点") : "現在の点差は未表示",
  ].join("。");
  return <div className="relay-plot" role="img" aria-label={description} data-scope={scope} data-bound={bound}>
    <div className="relay-y" aria-hidden>
      <span>青 {label}点</span><span>同点</span><span>白 {label}点</span>
    </div>
    <div className="relay-graph" ref={plot} aria-hidden>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        <defs>
          <pattern id={id} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
            <rect width="6" height="6" fill="white" /><path d="M0 0V6" stroke="#798580" strokeWidth="2.2" />
          </pattern>
          <clipPath id={id + "-white"}><path d={paths.white} transform={transform} /></clipPath>
          <clipPath id={id + "-frame"}><rect width={width} height={height} /></clipPath>
        </defs>
        {full && lines.slice(1).map(at => <rect key={at} x={at - handoff} width={handoff} height={height} fill="var(--color-paper-sub)" />)}
        {lines.map(at => <line key={at} x1={at} x2={at} y2={height} strokeDasharray="2 4" />)}
        {[0, 1, 2, 3, 4].map(i => <line key={i} y1={height * i / 4} y2={height * i / 4} x2={width}
          className={i === 2 ? "relay-zero" : undefined} strokeDasharray={i % 2 ? "2 4" : undefined} />)}
        <g clipPath={peak > bound ? `url(#${id}-frame)` : undefined}>
          <path d={paths.blue} transform={transform} fill="#155e83" opacity=".7" />
          <rect width={width} height={height} fill={`url(#${id})`} clipPath={`url(#${id}-white)`} />
          <path className="relay-curve" d={paths.line} transform={transform} vectorEffect="non-scaling-stroke" />
        </g>
        {head && <line className="relay-cursor" x1={position(head)} x2={position(head)} y2={height} />}
        {notes.map(({ point, x, text }) => {
          const blue = point.gap > 0;
          return <g key={point.second}>
            <line x1={position(point)} x2={position(point)} y1={y(point)} y2={blue ? -4 : height + 4} strokeDasharray="2 2" />
            <text x={x} y={blue ? -7 : height + 16} textAnchor="middle" fill={blue ? "#155e83" : "currentColor"}>{text}</text>
          </g>;
        })}
        {dots.map(point => {
          const key = point.leg + "-" + point.second;
          const data = { "data-leg": point.leg, "data-second": point.second, "data-kind": point.kind, "data-turn": point.turn || undefined };
          const active = point === head;
          if (Math.abs(point.gap) > bound) return <path key={key} {...data}
            className={active ? "relay-continuation relay-current" : "relay-continuation"}
            transform={`translate(${position(point)} ${y(point)}) scale(1 ${point.gap > 0 ? 1 : -1})`}
            d="M0 1 3.5 6.5H1.5V13H-1.5V6.5H-3.5Z" />;
          return <circle key={key} {...data} cx={position(point)} cy={y(point)}
            className={active ? "relay-current" : undefined} r={active ? 4.5 : full ? 2 : 2.8} />;
        })}
      </svg>
      {ticks.map(tick => <span className="relay-x font-mono" key={tick.text} style={{ left: tick.x / width * 100 + "%" }}
        aria-current={tick.active || undefined}>{tick.text}</span>)}
    </div>
  </div>;
}

export function RelayChart({ setOptions, ...props }: PlotProps & { setOptions: (options: ChartOptions) => void }) {
  const { auto, full, leg } = props;
  return <section className="relay-chart">
    <div className="relay-chart-controls">
      <h3>点差の推移</h3>
      <button type="button" className="relay-axis" role="switch" aria-label="縦軸を自動調整"
        aria-checked={auto} onClick={() => setOptions({ full, auto: !auto })}>
        <span>縦軸<i aria-hidden />{auto ? "自動" : "固定"}</span>
      </button>
      <div className="relay-scopes" role="group" aria-label="点差を表示する範囲">
        {[false, true].map(all => <button type="button" key={String(all)} aria-pressed={all === full}
          onClick={() => setOptions({ auto, full: all })}><span>{all ? "全区間" : legLabel(leg)}</span></button>)}
      </div>
    </div>
    {/* A range change remaps time immediately but keeps the last rendered vertical scale. */}
    <Plot key={String(auto) + leg} {...props} />
  </section>;
}
