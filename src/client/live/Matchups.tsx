import { ArrowLeft, ArrowRight } from "lucide-react";
import type { ExchangePair, ExchangeOutcome, ExchangeResult } from "../../shared/exchange";
import { outcomes, teamNames } from "./exchange";

function MatchResult({ outcome }: { outcome?: ExchangeOutcome }) {
  if (!outcome) return <span className="text-ink-muted">対</span>;
  if (outcome === "draw" || outcome === "void") return <strong>{outcomes[outcome]}</strong>;
  return <span className="exchange-verdict exchange-band grid-flow-col gap-0.5" data-exchange-team={outcome}>
    {outcome === "blue" && <ArrowLeft size="1.15em" strokeWidth={2.5} aria-hidden />}
    勝ち
    {outcome === "white" && <ArrowRight size="1.15em" strokeWidth={2.5} aria-hidden />}
  </span>;
}

export function Matchups({ pairs, mine, players }: {
  pairs: (ExchangePair & { outcome?: ExchangeOutcome })[]; mine?: string; players?: ExchangeResult["players"];
}) {
  function player(name: string, won: boolean) {
    const record = players?.find(player => player.name === name);
    return <td className="exchange-player break-all py-2" data-winner={won}>
      <bdi>{name}</bdi>
      {record && <span className="block whitespace-nowrap text-xs font-medium sm:inline-block">
        <span className="hidden sm:inline">（</span>
        {record.status === "accepted"
          ? <><span className="font-mono text-sm">{record.score.toLocaleString()}</span>点</> : "記録なし"}
        <span className="hidden sm:inline">）</span>
      </span>}
    </td>;
  }
  return <div className="mt-4 border-t border-rule pt-4 text-sm">
    <table className="exchange-matchups w-full table-fixed border-separate border-spacing-0 text-center">
      <caption className="pb-2 text-left"><h3 className="font-bold">対戦表</h3></caption>
      <thead>
        <tr>
          <th scope="col" className="exchange-band py-2 text-base" data-exchange-team="blue">{teamNames.blue}</th>
          <th scope="col" className="w-16 bg-paper-sub text-xs text-ink-muted sm:w-20 sm:text-sm">
            {pairs.some(pair => pair.outcome) ? "勝敗" : <span className="sr-only">組み合わせ</span>}
          </th>
          <th scope="col" className="exchange-band py-2 text-base" data-exchange-team="white">{teamNames.white}</th>
        </tr>
      </thead>
      <tbody>
        {pairs.map(({ blue, white, outcome }) => <tr key={blue}
          className={mine === blue || mine === white ? "bg-pine-tint font-bold text-pine" : undefined}>
          {player(blue, outcome === "blue")}
          <td className="text-xs sm:text-sm" aria-label={outcome && outcomes[outcome]}>
            <MatchResult outcome={outcome} />
          </td>
          {player(white, outcome === "white")}
        </tr>)}
      </tbody>
    </table>
  </div>;
}
