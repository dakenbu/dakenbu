import { CupResults } from "./Cup";
import { RelayResults } from "./Relay";
import { teamsWithoutRecords, type TotalPlayer, type MatchResult } from "../../shared/tournament";
import type { TournamentView } from "../../shared/tournament/live";
import { Matchups } from "../live/ExchangeBoard";
import { ScoreBands, TeamLabel, Verdict } from "../live/TeamLabel";
import "../live/live.css";

const absent = {empty:"正打なし", withdrawn:"棄権", missing:"未提出"};

export function ranking(players: TotalPlayer[]) {
  const points = (p: TotalPlayer) => p.status === "accepted" ? p.score : -1;
  const sorted = [...players].sort((a,b) => points(b) - points(a) || a.number - b.number);
  let rank = 0;
  return sorted.map((p,i) => {
    if (i === 0 || points(sorted[i-1]) !== points(p)) rank = i+1;
    return {player:p, rank:p.status === "accepted" ? rank : undefined};
  });
}

// Consume only official results. The server omits player rows for the
// director who is also competing. Never reconstruct them from a roster.
export function Results({ result, individualsOnly, self }: {
  result: MatchResult | {outcome:"void"}; individualsOnly?: boolean; self?: number;
}) {
  if (result.outcome === "void") return individualsOnly ? null :
    <p className="text-base font-bold">不成立（競技終了）　有効な記録がありません。</p>;
  if (result.mode === "cup") return <CupResults result={result} individualsOnly={individualsOnly} self={self}/>;
  if (result.mode === "relay") return <RelayResults result={result} individualsOnly={individualsOnly} self={self}/>;
  const {values, outcome, players, pairs} = result;
  const noRecord = teamsWithoutRecords(result);
  return <div className="space-y-4">
    {!individualsOnly && <div className="text-center">
      <p className="font-bold text-ink-muted">{pairs ? "1対1の勝ち数" : "チーム総得点"}</p>
      <p className="mt-2 text-2xl font-bold"><Verdict outcome={outcome} headline/></p>
      <ScoreBands values={values} outcome={outcome} wins={!!pairs} noRecord={pairs ? [] : noRecord}/>
    </div>}
    {!individualsOnly && pairs && <Matchups pairs={pairs} players={players} mine={players?.find(p => p.number === self)?.name}/>}
    {players && <section>
      <h3 className="border-b border-ink pb-2 text-base font-bold">個人番付</h3>
      <ol className="divide-y divide-rule">
        {ranking(players).map(({player:p, rank}) => <li key={p.number}
          className={"flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2" +
            (self === p.number ? " bg-pine-tint font-bold text-pine" : "")}>
          <div className="min-w-0"><span className="mr-2 inline-block w-9 text-right font-mono">{rank ? rank+"位" : "―"}</span>
            <TeamLabel team={p.team}/>　<bdi>{p.name}</bdi>{self === p.number && "（自分）"}
            <span className="ml-2 inline-block text-xs text-ink-muted">選手番号 {p.number}</span>
          </div>
          {p.status === "accepted" ? <p><span className="sr-only">提出済み　</span><strong className="font-mono text-base">{p.score.toLocaleString("ja-JP")}</strong> 点</p> :
            <p className="text-ink-muted">記録なし（{absent[p.status]}）</p>}
        </li>)}
      </ol>
    </section>}
  </div>;
}

export function Publication({view, individualsOnly}: {view:TournamentView; individualsOnly?:boolean}) {
  switch (view.phase) {
    case "saving": return <p role="status"><strong>保存待ち</strong>　結果の発表までお待ちください。</p>;
    case "checking": return <p role="status"><strong>確認中</strong>　結果の保存を確認しています。</p>;
    case "failed": return <p role="status"><strong>未保存</strong>　{view.role === "director" ?
      "結果を保存できませんでした。同じ結果の保存をもう一度試すか、成績を残さずに中止できます。" : "運営者の対応をお待ちください。"}</p>;
    case "published": return view.result ? <Results result={view.result} individualsOnly={individualsOnly} self={view.roster.findIndex(p => p.self)+1}/> :
      <p role="status">発表された結果を確認しています。</p>;
    default: return null;
  }
}
