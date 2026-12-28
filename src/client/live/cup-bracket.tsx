import { useId, useState } from "react";
import { Trophy } from "lucide-react";
import type { CupAnswer, CupOutcome, CupRound, CupSize, CupSlots, CupView } from "../../shared/cup";
import { cupBand } from "../../shared/cup-rules";

type Draw = {
  number: number;
  slots: CupSlots;
  answers?: (CupAnswer | null)[];
  outcomes?: CupOutcome[];
};

const answers = { pending: "未回答", preparing: "準備中", ready: "準備OK", declined: "辞退" };

// The server has already resolved every match, including ties and byes.
// A draw into the top half is not a victory. No scores enter the draw.
const verdicts: Record<CupOutcome, [string, string]> = {
  left: ["勝ち", "負け"], right: ["負け", "勝ち"],
  "left-only": ["勝ち", "記録なし"], "right-only": ["記録なし", "勝ち"],
  "draw-left": ["抽選で進出", "下位側へ"], "draw-right": ["下位側へ", "抽選で進出"],
  draw: ["同順位", "同順位"], bye: ["不戦", "不戦"],
  void: ["記録なし", "記録なし"], empty: ["", ""],
};

function label(draw: Draw, index: number) {
  const outcome = draw.outcomes?.[Math.floor(index / 2)];
  const answer = draw.answers?.[index];
  if (outcome) return verdicts[outcome][index % 2];
  if (answer) return answers[answer];
  return draw.slots[index ^ 1] === null ? "不戦" : "";
}

export function matchTitle(size: CupSize, number: number, pair: number) {
  const { first, last } = cupBand(size, number, pair);
  if (last === first + 1) return first === 1 ? "決勝" : first + "位決定戦";
  if (first === 1 && last === 4) return "準決勝";
  return number === 1 ? "初戦" : first + "〜" + last + "位";
}

export function previousVerdict(round: CupRound | undefined, me: string) {
  if (!round) return;
  const index = round.slots.indexOf(me);
  if (index < 0) return;
  const verdict = label(round, index);
  return round.outcomes[Math.floor(index / 2)].startsWith("draw-") ? "引き分け・" + verdict : verdict;
}

function Player({ draw, index, me }: { draw: Draw; index: number; me?: string }) {
  const name = draw.slots[index];
  if (name === null) return <span className="cup-player text-ink-muted">空席</span>;
  const result = label(draw, index);
  return <span className="cup-player" data-own={name === me} data-win={result === "勝ち"}>
    <span><bdi>{name}</bdi>{name === me && <small>自分</small>}</span>
    {result && <span className="cup-verdict">{result}</span>}
  </span>;
}

export function DrawList({ size, draw, me }: { size: CupSize; draw: Draw; me?: string }) {
  return <ol className="cup-draw" aria-label={`第${draw.number}回の対戦表`}>
    {Array.from({ length: draw.slots.length / 2 }, (_, pair) => {
      const left = pair * 2;
      const outcome = draw.outcomes?.[pair];
      const tie = outcome?.startsWith("draw");
      const solo = draw.slots[left] === null || draw.slots[left + 1] === null ||
        draw.answers?.[left] === "declined" || draw.answers?.[left + 1] === "declined";
      const own = me === draw.slots[left] || me === draw.slots[left + 1];
      return <li key={pair} data-cup-round={draw.number} data-cup-pair={pair} data-own={own}>
        <div className="cup-match-title">
          <span>第<span className="font-mono">{pair + 1}</span>組</span>
          <strong>{matchTitle(size, draw.number, pair)}</strong>
        </div>
        <Player draw={draw} index={left} me={me} />
        <span className="cup-duel">{tie ? "引き分け" : outcome === "void" ? "不成立" : solo ? "—" : "対"}</span>
        <Player draw={draw} index={left + 1} me={me} />
      </li>;
    })}
  </ol>;
}

export function CupBracket({ cup }: { cup: Pick<CupView, "rounds"|"current"|"me"|"size"> }) {
  const heading = useId();
  const { me, size, current, rounds } = cup;
  const [past, setPast] = useState<number>();
  const latest = current ?? rounds.at(-1);
  if (!latest) return null;
  const draw = rounds.find(round => round.number === past) ?? latest;
  return <section className="mt-5" aria-labelledby={heading}>
    <h3 id={heading} className="text-base font-bold">対戦表</h3>
    {latest.number > 1 && <div className="cup-rounds" role="group" aria-label="対戦表の回を選ぶ">
      {[...rounds, ...(current ? [current] : [])].map(round => {
        const index = me ? round.slots.indexOf(me) : -1;
        return <button key={round.number} type="button" aria-pressed={draw.number === round.number}
          onClick={() => setPast(round.number === latest.number ? undefined : round.number)}>
          第{round.number}回
          {me && <small>{index < 0 ? "出場なし" : round === current ? "今回" : label(round, index)}</small>}
        </button>;
      })}
    </div>}
    <DrawList size={size} draw={draw} me={me} />
  </section>;
}

export function CupPlaces({ cup, embedded }: { cup: Pick<CupView, "rounds"|"ranks"|"me">; embedded?: boolean }) {
  const { ranks, rounds, me } = cup;
  if (!ranks) return null;
  const leaders = ranks[0];
  const placed = ranks.flat();
  const unranked = rounds[0].slots.filter((name): name is string => name !== null && !placed.includes(name));
  return <>
    <h2 id={embedded ? undefined : "live-results"} className="text-center text-lg font-bold">打鍵杯の結果</h2>
    <div className="cup-winner">
      <p className="flex items-center justify-center gap-2 font-bold">
        {!!leaders.length && <Trophy size={20} aria-hidden />}
        {leaders.length > 1 ? "同時優勝" : leaders.length ? "優勝" : placed.length ? "優勝者なし" : "全員順位なし"}
      </p>
      {leaders.map(name => <bdi className="block text-2xl font-bold sm:text-3xl" key={name}>{name}</bdi>)}
    </div>
    <h3 className="mt-5 font-bold">最終順位</h3>
    <ol className="cup-places" style={{ gridTemplateRows: `repeat(${ranks.length / 2}, auto)` }}>
      {ranks.map((names, i) => <li key={i} data-cup-rank={i + 1} data-own={me && names.includes(me)}>
        <strong><span className="font-mono">{i + 1}</span>位</strong>
        <div>{names.length ? names.map(name => <p key={name}>
          <bdi>{name}</bdi>{name === me && <small>自分</small>}
        </p>) : <span className="text-ink-muted">空席</span>}</div>
      </li>)}
    </ol>
    {!!unranked.length && <p className="mt-3 text-sm">
      <strong>順位なし　</strong>
      {unranked.map((name, i) => <span key={name} className={name === me ? "font-bold text-pine" : ""}>
        {i > 0 && "、"}<bdi>{name}</bdi>{name === me && "（自分）"}
      </span>)}
    </p>}
  </>;
}
