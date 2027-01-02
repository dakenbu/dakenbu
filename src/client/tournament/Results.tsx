import { CupResults } from "./Cup";
import { FixedRecords, FixedResults } from "../live/FixedRelayBoard";
import { RelayResults } from "./Relay";
import { SERIES_GAMES } from "../../shared/series";
import { teamsWithoutRecords, type MatchResult } from "../../shared/tournament";
import type { TournamentView } from "../../shared/tournament/live";
import { Matchups } from "../live/Matchups";
import { MatchClock, type ClockDetails } from "../live/MatchClock";
import { modes } from "../live/exchange";
import { ScoreBands, Verdict } from "../live/TeamLabel";
import "../live/live.css";

import { IndividualTable } from "./History";
import type { Link } from "./connection";
import { packTitle } from "./parts";
import { seriesRest, SeriesResults } from "./Series";
export {ranking} from "./History";

export function TournamentClock({ link, children }: { link?: Link; children?: ClockDetails }) {
  const view = link?.view;
  if (!link || !view?.game || !link.clock.ready || link.reconnecting || link.expired?.() ||
      (view.phase !== "playing" && view.phase !== "saving") || view.match.config.mode === "relay") {
    return children ? <MatchClock details={children}/> : null;
  }
  const { game, match, series } = view;
  const mode = match.config.mode;
  // CupLive already identifies the current round next to the draw.
  const label = mode === "cup" ? "" : mode === "series" && series && series.rounds.length < SERIES_GAMES
    ? `3戦マッチ　第${series.rounds.length + 1}戦　` : modes[mode] + "　";
  const roundId = JSON.stringify([view.tournamentId, view.matchId, view.generation, game.roundId]);
  return <MatchClock clock={link.clock} game={game} roundId={roundId} teams={mode !== "cup"}
    title={label + packTitle(match.packId)} collecting={view.phase === "saving"} details={children} />;
}

// Compare only public display metadata. Each room has one final publication.
export function displayKey(view: TournamentView): string | undefined {
  const scope = [view.tournamentId, view.matchId, view.generation, view.revision, view.phase, view.match.config.mode];
  if (view.phase === "published") {
    const result = view.result;
    if (!result) return;
    return JSON.stringify([...scope, result.outcome, result.outcome === "void" ? null : result.mode]);
  }
  // Published rounds are fixed. Only compare shared live fields, never me or players.
  if (view.cup?.current && view.phase !== "lobby") {
    const { number, slots, answers, replyBy, replyClosed } = view.cup.current;
    const deadline = replyBy && (replyClosed ? "closed" : replyBy);
    return JSON.stringify([...scope, "cup", number, view.cup.rounds.length, deadline,
      slots.map((name, i) => name ? [name, answers?.[i]] : null)]);
  }
  if (view.series) {
    const rest = seriesRest(view);
    const waiting = rest && view.series.roster.map(({ team, name, state }) => [team, name, state]);
    return JSON.stringify([...scope, "series", view.series.rounds.length, rest, waiting]);
  }
}

// Consume only official results. The server omits player rows for the
// director who is also competing. Never reconstruct them from a roster.
export function Results({ result, individualsOnly, self }: {
  result: MatchResult | {outcome:"void"}; individualsOnly?: boolean; self?: number;
}) {
  if (result.outcome === "void") return individualsOnly ? null :
    <p className="text-base font-bold">不成立（競技終了）　有効な記録がありません。</p>;
  if (result.mode === "series") return <SeriesResults result={result} individualsOnly={individualsOnly} self={self}/>;
  if (result.mode === "cup") return <CupResults result={result} individualsOnly={individualsOnly} self={self}/>;
  if (result.mode === "fixed-relay") return <>
    {!individualsOnly && <FixedResults result={{ status: result.outcome === "draw" ? "draw" : "decided",
      standings: result.standings, winners: result.winners }}/>}
    {!!result.players?.length && <section aria-label="固定題数リレーの区間記録" className="mt-4">
      <h3 className="text-base font-bold">{self ? "自分の区間記録" : "区間記録"}</h3>
      <FixedRecords rows={result.players}/>
    </section>}
  </>;
  if (result.mode === "relay") return <RelayResults result={result} individualsOnly={individualsOnly} self={self}/>;
  const {values, outcome, players, pairs} = result;
  const noRecord = teamsWithoutRecords(result);
  const restrictedWins = !!pairs && !players && !result.noRecord;
  const hideBars = restrictedWins && (values.blue === 0 || values.white === 0);
  return <div className="space-y-4">
    {!individualsOnly && <div className="text-center">
      <p className="font-bold text-ink-muted">{pairs ? "1対1の勝ち数" : "チーム総得点"}</p>
      <p className="mt-2 text-2xl font-bold"><Verdict outcome={outcome} headline/></p>
      <ScoreBands values={values} outcome={outcome} wins={!!pairs} noRecord={noRecord}
        showDifference={!restrictedWins} showBars={!hideBars}/>
      {hideBars && <p className="mt-2 text-sm text-ink-muted">この欄では記録の有無を表示していません。</p>}
    </div>}
    {!individualsOnly && pairs && <Matchups pairs={pairs} players={players} mine={players?.find(p => p.number === self)?.name}/>}
    {players && <IndividualTable players={players} self={self}/>}
  </div>;
}

export function Publication({view, individualsOnly}: {view:TournamentView; individualsOnly?:boolean}) {
  switch (view.phase) {
    case "saving": return <p role="status"><strong>保存待ち</strong>　結果の発表までお待ちください。</p>;
    case "checking": return <p role="status"><strong>確認中</strong>　結果の保存を確認しています。</p>;
    case "failed": return <p role="status"><strong>未保存</strong>　{view.role === "director" ?
      "結果を保存できませんでした。同じ結果の保存をもう一度試すか、成績を残さずに中止できます。" : "運営者の対応をお待ちください。"}</p>;
    case "published": {
      const empty = view.fixedVoid ?? view.fixedRelay?.result;
      if (view.result?.outcome === "void" && empty?.status === "void") {
        return individualsOnly ? null : <FixedResults result={empty}/>;
      }
      return view.result ? <Results result={view.result} individualsOnly={individualsOnly} self={view.roster.findIndex(p => p.self)+1}/> :
        <p role="status">発表された結果を確認しています。</p>;
    }
    default: return null;
  }
}
