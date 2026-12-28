import { Trophy } from "lucide-react";
import type { ExchangeOutcome, ExchangeTeam, TeamNumbers } from "../../shared/exchange";
import { outcomes, teamNames, teams } from "./exchange";

// The team ID, never a nickname, rank or win, selects the colours in live.css.
export function TeamLabel({ team }: { team: ExchangeTeam }) {
  return <span className="exchange-team exchange-band" data-exchange-team={team}>{teamNames[team]}</span>;
}

export function Verdict({ outcome, headline = false }: { outcome: ExchangeOutcome; headline?: boolean }) {
  const winner = outcome === "draw" || outcome === "void" ? undefined : outcome;
  return <span data-exchange-team={winner}
    className={`exchange-verdict${winner && !headline ? " exchange-band" : ""}`}>{outcomes[outcome]}</span>;
}

// Scores stay in equal columns until the room announces a winner.
export function ScoreBands({ values, outcome, wins = false, noRecord = [] }: {
  values: TeamNumbers; outcome?: ExchangeOutcome; wins?: boolean; noRecord?: ExchangeTeam[];
}) {
  return <div className="exchange-score mt-4 flex" data-long={Math.max(values.blue, values.white) >= 10000}>
    {teams.map(team => <div key={team} data-exchange-team={team} data-winner={outcome === team}
      className="exchange-band grid min-w-0 flex-1 content-center gap-1.5 py-4">
      <p className="exchange-score-name flex items-center justify-center gap-1.5 font-bold">
        {outcome === team && <Trophy size="1.1em" aria-hidden />}
        {teamNames[team]}
      </p>
      {(!noRecord.includes(team) || wins) && <p className="text-sm sm:text-base">
        <strong className="mr-1 font-mono leading-none">{values[team].toLocaleString()}</strong>
        {wins ? "勝" : "点"}
      </p>}
      {noRecord.includes(team) && <p className="text-sm">記録なし</p>}
    </div>)}
  </div>;
}
