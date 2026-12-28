import type { TotalPlayer } from "../../shared/tournament";
import { TeamLabel } from "../live/TeamLabel";

const absent = { empty: "正打なし", withdrawn: "棄権", missing: "未提出" };

export function ranking(players: TotalPlayer[]) {
  const points = (p: TotalPlayer) => (p.status === "accepted" ? p.score : -1);
  const sorted = [...players].sort((a, b) => points(b) - points(a) || a.number - b.number);
  let rank = 0;
  return sorted.map((p, i) => {
    if (i === 0 || points(sorted[i - 1]) !== points(p)) rank = i + 1;
    return { player: p, rank: p.status === "accepted" ? rank : undefined };
  });
}

export function IndividualTable({ players, self }: { players: TotalPlayer[]; self?: number }) {
  return (
    <section>
      <h3 className="border-b border-ink pb-2 text-base font-bold">個人番付</h3>
      <ol className="divide-y divide-rule">
        {ranking(players).map(({ player: p, rank }) => (
          <li
            key={p.number}
            className={
              "flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2" +
              (self === p.number ? " bg-pine-tint font-bold text-pine" : "")
            }
          >
            <div className="min-w-0">
              <span className="mr-2 inline-block w-9 text-right font-mono">{rank ? rank + "位" : "―"}</span>
              <TeamLabel team={p.team} />　<bdi>{p.name}</bdi>
              {self === p.number && "（自分）"}
              <span className="ml-2 inline-block text-xs text-ink-muted">選手番号 {p.number}</span>
            </div>
            {p.status === "accepted" ? (
              <p>
                <span className="sr-only">提出済み　</span>
                <strong className="font-mono text-base">{p.score.toLocaleString("ja-JP")}</strong> 点
              </p>
            ) : (
              <p className="text-ink-muted">記録なし（{absent[p.status]}）</p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
