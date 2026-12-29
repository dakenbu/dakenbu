import { Trophy } from "lucide-react";
import type { ExchangeOutcome, ExchangeTeam, TeamNumbers } from "../../shared/exchange";
import { outcomes, teamNames } from "./exchange";
import { ScoreBars } from "./ScoreBars";

// The team ID, never a nickname, rank or win, selects the colours in live.css.
export function TeamLabel({ team }: { team: ExchangeTeam }) {
  return <span className="exchange-team exchange-band" data-exchange-team={team}>{teamNames[team]}</span>;
}

export function Verdict({ outcome, headline = false }: { outcome: ExchangeOutcome; headline?: boolean }) {
  const winner = outcome === "draw" || outcome === "void" ? undefined : outcome;
  return <span data-exchange-team={winner}
    className={`exchange-verdict${winner && !headline ? " exchange-band" : ""}`}>{outcomes[outcome]}</span>;
}

export function ScoreBands({ values, outcome, wins = false, noRecord = [], showDifference = true, showBars = true, live }: {
  values: TeamNumbers; outcome?: ExchangeOutcome; wins?: boolean; noRecord?: ExchangeTeam[];
  showDifference?: boolean; showBars?: boolean; live?: boolean;
}) {
  const unit = wins ? "勝" : "点";
  const plot = showBars && outcome !== "void";
  const gap = plot && showDifference && outcome && !noRecord.length
    ? Math.abs(values.blue - values.white) : null;
  function row(team: "blue" | "white") {
    const winner = team === outcome;
    const missing = noRecord.includes(team);
    return {
      team, winner,
      label: <span className="exchange-score-name">
        <span>{teamNames[team]}</span>
        {winner && <Trophy size="1.1em" aria-hidden />}
      </span>,
      // A team with no accepted submissions still has a count of wins.
      value: missing && !wins ? null : values[team],
      note: missing ? "記録なし" : undefined,
    };
  }
  return <ScoreBars className="exchange-score mt-4" rows={[row("blue"), row("white")]}
    unit={unit} showBars={plot} live={live && !outcome}>
    {gap !== null && <p className="score-difference">
      {gap ? <><span className="font-mono">{gap.toLocaleString("ja-JP")}</span>{unit}差</> :
        wins ? <span className="score-equal" role="img" aria-label="勝ち数は同じ" /> : "同点"}
    </p>}
  </ScoreBars>;
}
