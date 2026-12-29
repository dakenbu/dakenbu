import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { liveLimitAt, liveScoreTicks, scoreLimit, scoreTicks } from "./score-scale";
import "./score-bars.css";

type ScoreRow = {
  value: number | null;
  label?: ReactNode;
  note?: string;
  team?: "blue" | "white";
  winner?: boolean;
};

// Six monospaced digits and the comma. The grid measures the gap and
// Japanese unit separately, so neither track shifts as a score grows.
const liveDigits = { display: "inline-block", width: "7ch" };

// A paused chart still has a visible scale to resume from, unlike hidden bars.
export function useMovingLimit(peak: number, target: number, live: boolean, current = true) {
  const [limit, setLimit] = useState(target);
  const previous = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (!live) {
      previous.current = null;
      return;
    }
    function show(next: number) {
      previous.current = next;
      setLimit(next);
    }
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!current || previous.current === null || previous.current === target || motion?.matches || !window.requestAnimationFrame) {
      show(target);
      return;
    }
    // Another update can arrive even before the first requested frame.
    const from = previous.current;
    const start = performance.now();
    let frame: number;
    function draw(time: number) {
      const next = liveLimitAt(from, peak, time - start, target);
      show(next);
      if (next !== target) frame = window.requestAnimationFrame(draw);
    }
    function finish() {
      window.cancelAnimationFrame(frame);
      show(target);
    }
    frame = window.requestAnimationFrame(draw);
    motion?.addEventListener?.("change", finish);
    return () => {
      window.cancelAnimationFrame(frame);
      motion?.removeEventListener?.("change", finish);
    };
  }, [live, current, peak, target]);

  return live && current ? limit : target;
}

export function ScoreBars({ rows, unit = "点", live = false, showBars = true, className = "", children }: {
  rows: readonly [ScoreRow, ScoreRow];
  unit?: "点" | "勝";
  live?: boolean;
  showBars?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const peak = Math.max(rows[0].value ?? 0, rows[1].value ?? 0);
  const plot = showBars && rows.some(row => row.value !== null);
  const moving = live && plot && unit === "点";
  const limit = useMovingLimit(peak, scoreLimit(peak, moving), moving);
  const ticks = moving ? [] : scoreTicks(limit);
  const middle = ticks.reduce((a, b) => Math.abs(b - limit / 2) < Math.abs(a - limit / 2) ? b : a, 0);
  return <div className={`score-bars ${className}`} role="group" aria-label={unit === "勝" ? "勝ち数" : "得点"}>
    {rows.map(({ value, label, note, team, winner }, i) =>
      <div className="score-row" key={i} data-exchange-team={team} data-winner={winner}>
        {label && <div className="score-label">{label}</div>}
        {plot && value !== null && <div className="score-track" aria-hidden>
          <div className="score-fill" style={{ width: Math.min(value, limit) / limit * 100 + "%" }}>
            {moving && value > limit && <svg className="score-continuation" viewBox="0 0 16 16" fill="none"
              stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
              <path d="M2 8H14M8 2L14 8 8 14" />
            </svg>}
          </div>
        </div>}
        <div className="score-value">
          {value !== null && <span className="score-amount">
            <strong className="font-mono" style={moving ? liveDigits : undefined}>{value.toLocaleString("ja-JP")}</strong>{unit}
          </span>}
          {note && <span className="score-note">{note}</span>}
        </div>
      </div>)}
    {plot && <div className="score-ticks font-mono" aria-hidden data-limit={limit}>
      {moving ? liveScoreTicks(limit).map(({ value, alpha, narrow }) =>
        <span key={value} data-mark={value.toLocaleString("ja-JP")} className="score-live-mark" data-middle={narrow > 0}
          style={{ left: value / limit * 100 + "%", "--mark": alpha, "--compact-mark": narrow } as CSSProperties} />) :
        ticks.map(value => <span key={value} data-mark={value.toLocaleString("ja-JP")} data-middle={value === middle}
        style={{ left: value / limit * 100 + "%" }} />)}
    </div>}
    {children}
  </div>;
}
