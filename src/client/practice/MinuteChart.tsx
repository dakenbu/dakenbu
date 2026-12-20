import { useLayoutEffect, useRef, useState } from "react";
import { formatAccuracy } from "../lib/practice";
import { accuracy, accuracyLabel, type Counts } from "./endurance-stats";

function chartTicks(values: number[], percent: boolean) {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500].find(s => s * 3 >= high - low)
    ?? Math.ceil((high - low) / 3);
  let bottom = Math.floor(low / step) * step;
  let top = Math.ceil(high / step) * step;
  if (top - bottom < 2 * step) {
    bottom = Math.max(0, bottom - step);
    top += step;
  }
  if (percent) top = Math.min(top, 100);
  const ticks = [bottom];
  while (ticks.length < 8 && ticks[ticks.length - 1] < top) {
    ticks.push(Math.min(top, ticks[ticks.length - 1] + step));
  }
  return ticks;
}

function Trend({ intervals, percent }: { intervals: Counts[]; percent: boolean }) {
  const ref = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(600);
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const measure = () => {
      // Hidden charts can report zero until the page is visible again.
      const measured = Math.round(svg.getBoundingClientRect().width);
      if (measured > 0) setWidth(measured);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);

  const values = intervals.map(row => percent ? accuracy(row) : row.correct);
  const numbers = values.filter((v): v is number => v !== null);
  const ticks = chartTicks(numbers.length ? numbers : [0, 100], percent);
  const label = (v: number) => percent ? formatAccuracy(v) + "%" : v.toString();
  // Reserve room for the y-axis ticks and the first/last value labels (100.0%).
  const span = Math.max(1, width - 92);
  const x = (i: number) => 64 + span * i / (values.length - 1);
  const y = (v: number) => 121 - 97 * (v - ticks[0]) / (ticks[ticks.length - 1] - ticks[0]);
  const stride = Math.max(1, Math.ceil(48 * (values.length - 1) / span));
  const description = values.map((value, index) =>
    `${index + 1}分目 ${value === null ? "打鍵なし" : label(value) + (percent ? "" : "打")}`).join("、");

  return (
    <svg ref={ref} className="endurance-trend" width="100%" height="154" role="img"
      aria-label={(percent ? "正確率 " : "正打数 ") + description}>
      {!numbers.length && <text x={width / 2} y={68} textAnchor="middle">この区間に打鍵はありません</text>}
      {ticks.map(tick => (
        <g key={tick}>
          <line x1={36} x2={width - 2} y1={y(tick)} y2={y(tick)} stroke="var(--color-rule)"
            strokeDasharray={tick === ticks[0] ? undefined : "3 4"} />
          <text x={31} y={y(tick) + 4} textAnchor="end">{tick}{percent && "%"}</text>
        </g>
      ))}
      {values.map((v, i) => {
        const before = values[i - 1];
        return i && v !== null && before !== null
          ? <line key={i} x1={x(i - 1)} x2={x(i)} y1={y(before)} y2={y(v)} stroke="var(--color-pine)" strokeWidth="2.4" />
          : null;
      })}
      {values.map((v, i) => {
        const last = values.length - 1;
        const show = i === last || (i % stride === 0 && last - i >= stride);
        return (
          <g key={i} textAnchor="middle">
            {v !== null && <circle cx={x(i)} cy={y(v)} r={stride > 1 ? 3 : 4} fill="var(--color-pine)">
              <title>{`${i + 1}分目　${intervals[i].correct}打　ミス${intervals[i].misses}回　${accuracyLabel(intervals[i])}`}</title>
            </circle>}
            {show && stride === 1 && v !== null &&
              <text className="trend-value" x={x(i)} y={y(v) - 11}>{label(v)}</text>}
            {show && <text className="trend-minute" x={x(i)} y={145}>{i + 1}分目</text>}
          </g>
        );
      })}
    </svg>
  );
}

interface BreakdownProps {
  intervals: Counts[];
  partial?: { label: string; counts: Counts };
}

function Breakdown({ intervals, partial }: BreakdownProps) {
  const rows = intervals.map((counts, i) => ({ label: (i + 1) + "分目", counts }));
  if (partial) rows.push(partial);
  return (
    <table aria-label="時間ごとの内訳">
      <thead><tr><th scope="col">時間</th><th scope="col">正打数</th><th scope="col">ミス数</th><th scope="col">正確率</th></tr></thead>
      <tbody>
        {rows.map(({ label, counts }) => (
          <tr key={label}><th scope="row">{label}</th><td>{counts.correct}</td><td>{counts.misses}</td><td>{accuracyLabel(counts)}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

export function MinuteChart({ intervals, partial }: BreakdownProps) {
  const [percent, setPercent] = useState(false);
  if (!intervals.length) return null;
  if (intervals.length === 1) {
    return (
      <section className="endurance-minutes">
        <h3>時間ごとの内訳</h3>
        <Breakdown intervals={intervals} partial={partial} />
      </section>
    );
  }
  return (
    <section className="endurance-minutes">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3>1分ごとの推移</h3>
        <div className="endurance-switch" role="group" aria-label="グラフの表示項目">
          <button type="button" aria-pressed={!percent} onClick={() => setPercent(false)}>正打数</button>
          <button type="button" aria-pressed={percent} onClick={() => setPercent(true)}>正確率</button>
        </div>
      </div>
      <Trend intervals={intervals} percent={percent} />
      <details>
        <summary>1分ごとの内訳</summary>
        <Breakdown intervals={intervals} />
      </details>
      {partial && <p className="mt-3 text-sm text-ink-muted">
        {partial.label}　正打 {partial.counts.correct}打 · ミス {partial.counts.misses}回 · 正確率 {accuracyLabel(partial.counts)}
      </p>}
    </section>
  );
}
