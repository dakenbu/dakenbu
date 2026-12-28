import type { ExchangeOutcome, ExchangeTeam } from "../../shared/exchange";
import { outcomes, teamNames } from "./exchange";

// The team ID, never a nickname, rank or win, selects the colours in live.css.
export function TeamLabel({ team }: { team: ExchangeTeam }) {
  return <span className="exchange-team exchange-band" data-exchange-team={team}>{teamNames[team]}</span>;
}

export function Verdict({ outcome, headline = false }: { outcome: ExchangeOutcome; headline?: boolean }) {
  const winner = outcome === "draw" || outcome === "void" ? undefined : outcome;
  return <span data-exchange-team={winner}
    className={`exchange-verdict${winner && !headline ? " exchange-band" : ""}`}>{outcomes[outcome]}</span>;
}
