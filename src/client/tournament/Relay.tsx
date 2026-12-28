import { exchangeTeams, mapTeams } from "../../shared/exchange";
import type { RelayView } from "../../shared/relay";
import type { RaceResult, Runner } from "../../shared/tournament/relay";
import { RelayBoard } from "../live/RelayBoard";
import { ScoreBands, TeamLabel, Verdict } from "../live/TeamLabel";
import type { Link } from "./connection";

const reason = {
  empty: "正打なし",
  missing: "未提出",
  withdrawn: "棄権",
  absent: "欠場",
  invalid: "無効",
  failed: "開始できず",
};

function Splits({ rows, self }: { rows?: Runner[]; self?: number }) {
  if (!rows?.length) return null;
  return (
    <div className="space-y-4">
      {[...new Set(rows.map((p) => p.leg))].map((leg) => (
        <section key={leg}>
          <h3 className="border-b border-ink pb-2 font-bold">第{leg}区の個人得点表</h3>
          <ul className="divide-y divide-rule">
            {rows
              .filter((row) => row.leg === leg)
              .map((row) => (
                <li key={row.number} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                  <span className="min-w-0 break-all">
                    <TeamLabel team={row.team} />　<bdi>{row.name}</bdi>
                    {row.number === self && "（自分）"}
                    <span className="ml-2 text-xs text-ink-muted">選手番号 {row.number}</span>
                  </span>
                  {row.status === "accepted" ? (
                    <strong className="font-mono">{row.score.toLocaleString("ja-JP")}点</strong>
                  ) : (
                    <span className="text-ink-muted">{reason[row.status]}</span>
                  )}
                </li>
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function RunningRelay({ link, rowsOnly }: { link: Link; rowsOnly?: boolean }) {
  const view = link.view;
  const race = view?.race;
  if (!view || !race?.watch || view.match.config.mode !== "relay") return null;
  const { roster, role } = view;
  const { teamCount, teamSize } = view.match.config;
  const teams = exchangeTeams(teamCount);
  const index = roster.findIndex((r) => (role === "director" ? r.organizer : r.self));
  const me = roster[index];
  const relay: RelayView = {
    id: view.matchId,
    teamCount,
    teamSize,
    leg: race.leg,
    firstStartsAt: race.firstStartsAt,
    watch: race.watch,
    lineup: mapTeams(teams, (team) =>
      roster
        .filter((r) => r.team === team)
        .sort((a, b) => a.leg! - b.leg!)
        .map((r) => r.name),
    ),
    ...(me && {
      me: { team: me.team!, leg: me.leg!, ready: me.confirmed, seat: "here", seatVersion: view.revision },
    }),
  };
  return (
    <>
      {!rowsOnly && (
        <RelayBoard
          relay={relay}
          board={race.watch.board}
          session={{
            now: () => link.clock.now(),
            snapshot: () => ({ view: { owner: role === "director" } }),
            focusRelay: (team) => link.race?.({ type: "focus", team }),
          }}
        />
      )}
      <Splits rows={race.watch.rows} self={index + 1} />
    </>
  );
}

export function RelayResults({
  result,
  individualsOnly,
  self,
}: {
  result: RaceResult;
  individualsOnly?: boolean;
  self?: number;
}) {
  const { outcome, values, noRecord, ranks } = result;
  const teams = exchangeTeams(Object.keys(values).length);
  const leaders = teams.filter((team) => ranks?.[team] === 1);
  return (
    <div className="space-y-4">
      {!individualsOnly && (
        <section className="text-center">
          <h3 className="font-bold">打鍵リレーの結果</h3>
          {outcome === "ranked" ? (
            <>
              <p className="mt-2 text-xl font-bold text-pine">
                {leaders.length > 1 ? "同時優勝" : "優勝"}
                {leaders.map((team) => (
                  <span className="ml-2" key={team}>
                    <TeamLabel team={team} />
                  </span>
                ))}
              </p>
              <ol className="mt-4 divide-y divide-rule">
                {teams.map((team) => (
                  <li key={team} className="flex items-center justify-between gap-2 py-2">
                    <TeamLabel team={team} />
                    {ranks?.[team] ? (
                      <>
                        <b>{ranks[team]}位</b>
                        <span className="font-mono">{values[team].toLocaleString("ja-JP")}点</span>
                      </>
                    ) : (
                      <span>記録なし</span>
                    )}
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <>
              <p className="mt-2 text-2xl font-bold">
                <Verdict outcome={outcome} headline />
              </p>
              <ScoreBands values={values} outcome={outcome} noRecord={noRecord} />
            </>
          )}
        </section>
      )}
      <Splits rows={result.players} self={self} />
    </div>
  );
}
