import { useEffect, useState } from "react";
import type { TournamentView } from "../../shared/tournament/live";
import type { SeriesRow, SeriesStanding } from "../../shared/tournament/series";
import { SeriesChase, SeriesOutcome, SeriesPrizes, SeriesRoster, SeriesScores } from "../live/SeriesBoard";
import { ScoreBands, Verdict } from "../live/TeamLabel";
import type { Link } from "./connection";
import { IndividualTable } from "./History";
import { formatJst } from "./parts";

function Records({ rows = [], self }: { rows?: SeriesRow[]; self?: number }) {
  if (!rows.length) return null;
  return (
    <section className="mt-4">
      <h3 className="text-base font-bold">各戦の個人得点表</h3>
      {[...new Set(rows.map((p) => p.round))].map((n) => (
        <details key={n} className="border-b border-rule">
          <summary className="cursor-pointer py-3 font-bold">第{n}戦の個人得点</summary>
          <IndividualTable players={rows.filter((p) => p.round === n)} self={self} />
        </details>
      ))}
    </section>
  );
}

export function seriesRest(view: TournamentView) {
  const series = view.series;
  if (view.phase !== "break" || !series?.resumeAt) return;
  const elapsed = series.restElapsed ?? view.canStart;
  return {
    at: series.resumeAt,
    transition: elapsed ? series.resumeAt : (view.breakTransition ?? series.resumeAt),
    elapsed,
  };
}

function Rest({ at, transition, clock, elapsed }: {
  at: number;
  transition: number;
  clock: Link["clock"];
  elapsed: boolean;
}) {
  const [now, setNow] = useState(() => clock.now());
  useEffect(() => {
    if (elapsed) return;
    const timer = window.setInterval(() => setNow(clock.now()), 500);
    return () => window.clearInterval(timer);
  }, [clock, elapsed]);
  const seconds = Math.max(0, Math.ceil((transition - now) / 1000));
  return (
    <div className="mt-4 space-y-1">
      <p className="text-center text-lg font-bold text-pine">
        {elapsed ? (
          "休憩が終わりました。"
        ) : seconds ? (
          <>
            休憩　あと約
            <span className="font-mono">
              {Math.floor(seconds / 60)}分{String(seconds % 60).padStart(2, "0")}秒
            </span>
          </>
        ) : (
          "休憩の終了を確認しています。"
        )}
      </p>
      <p>再開できるのは{formatJst(at)}（日本時間）からです。休憩が終わり、選手全員がそれぞれ準備を済ませたら、進行役だけが次の試合を始められます。</p>
    </div>
  );
}

export function SeriesLive({ link, rowsOnly }: { link: Link; rowsOnly?: boolean }) {
  const view = link.view,
    series = view?.series;
  if (!series || !view) return null;
  const n = series.rounds.length;
  const rest = seriesRest(view);
  const self = view.roster.findIndex((p) => p.self) + 1;
  return (
    <div className="series-board">
      {!rowsOnly && (
        <>
          {n > 0 && (
            <>
              <h3 className="text-base font-bold">
                第{n}戦の結果　
                <Verdict outcome={series.rounds[n - 1].outcome} />
              </h3>
              {n > 1 && <p className="mt-1 text-center font-bold">第{n}戦までの累計</p>}
              <ScoreBands values={series.values} noRecord={series.noRecord} />
              <SeriesChase series={series} />
              <SeriesScores series={series} />
            </>
          )}
          {rest && (
            <>
              <Rest {...rest} clock={link.clock} />
              <SeriesRoster series={series} waiting />
            </>
          )}
        </>
      )}
      <Records rows={series.players} self={self} />
    </div>
  );
}

export function SeriesResults({
  result,
  individualsOnly,
  self,
}: {
  result: SeriesStanding;
  individualsOnly?: boolean;
  self?: number;
}) {
  const me = result.players?.find((p) => p.number === self)?.name;
  return (
    <div className="series-board">
      {!individualsOnly && (
        <>
          <h3 className="text-lg font-bold">3戦マッチの結果</h3>
          <SeriesOutcome series={result} />
          <ScoreBands values={result.values} noRecord={result.noRecord} outcome={result.outcome} />
          <SeriesPrizes series={{ ...result, me }} />
          <SeriesScores series={result} />
        </>
      )}
      <Records rows={result.players} self={self} />
    </div>
  );
}
