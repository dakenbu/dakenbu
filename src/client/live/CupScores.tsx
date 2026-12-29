import type { CupRound } from "../../shared/cup";
import { ScoreBars } from "./ScoreBars";
import "./cup.css";

type RecordRow = { name: string; score: number };

// Both arguments belong to one announced round. Only the individual
// score sheet supplies marks. The draw supplies the original slot order.
export function CupScores({ round, rows }: { round: CupRound; rows: readonly RecordRow[] }) {
  function scoreRow(name: string | null) {
    if (!name || round.slots.indexOf(name) !== round.slots.lastIndexOf(name)) return;
    const matches = rows.filter(row => row.name === name);
    if (matches.length !== 1) return;
    const { score } = matches[0];
    if (Number.isSafeInteger(score) && score >= 0) return { label: <bdi>{name}</bdi>, value: score };
  }
  const pairs = round.outcomes.flatMap((outcome, i) => {
    if (!["left", "right", "draw", "draw-left", "draw-right"].includes(outcome)) return [];
    const left = scoreRow(round.slots[2 * i]), right = scoreRow(round.slots[2 * i + 1]);
    if (!left || !right) return [];
    const gap = Math.abs(left.value - right.value);
    return <li key={i}>
      <p><span>第{i + 1}組</span><strong>{gap ? <><span className="font-mono">{gap.toLocaleString("ja-JP")}</span>点差</> : "同点"}</strong></p>
      <ScoreBars rows={[left, right]} />
    </li>;
  });
  return pairs.length ? <ol className="cup-scores" aria-label={`第${round.number}回の組別得点`}>{pairs}</ol> : null;
}
