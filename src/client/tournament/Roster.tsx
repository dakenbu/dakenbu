import { exchangeTeams } from "../../shared/exchange";
import { TeamLabel } from "../live/TeamLabel";
import type { TournamentView } from "../../shared/tournament/live";
import { Matchups } from "../live/ExchangeBoard";
import { DrawList } from "../live/cup-bracket";
import { Key } from "./parts";

type Entry = TournamentView["roster"][number];

export const fullRoster = (view: TournamentView) =>
  view.match.config.mode === "cup" ? view.roster.length === view.match.config.size : view.roster.length === (view.match.config.teamCount ?? 2) * view.match.config.teamSize;

export function Roster({view, busy, remove}: {
  view: TournamentView; busy: boolean; remove?: (entry: Entry) => void;
}) {
  const {config} = view.match;
  const teams = config.mode === "cup" ? [undefined] : exchangeTeams(config.mode === "relay" ? config.teamCount : 2);
  const count = config.mode === "cup" ? config.size : config.teamSize;
  return <section className="space-y-3">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4">
      <h3 className="text-base font-bold">出場名簿</h3>
      <p>運営者の確認　{view.hostConfirmed ? "済み" : "未確認"}</p>
    </div>
    <div className={config.mode === "cup" ? "" : "grid grid-cols-1 gap-5 sm:grid-cols-2"}>
      {teams.map(team => {
        const rows = view.roster.filter(row => row.team === team).sort((a,b) => (a.leg ?? 0) - (b.leg ?? 0));
        return <div key={team ?? "cup"} className="min-w-0">
          <h4 className="border-y border-ink py-2 font-bold">
            {team ? <><TeamLabel team={team}/>チーム</> : "打鍵杯"}　<span className="font-mono">{rows.length} / {count}</span> 人
          </h4>
          {!rows.length && <p className="py-3 text-ink-muted">申込待ち</p>}
          <ul className="divide-y divide-rule">
            {rows.map(row => <li key={row.seatNumber} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div className="min-w-0">
                <p className="font-bold">{row.leg && "第"+row.leg+"区　"}{row.name}{row.self && "（自分）"}{row.organizer && "（運営者）"}</p>
                {view.role === "director" && row.affiliation && <p className="text-ink-muted">所属　{row.affiliation}</p>}
                <p className={row.connected && row.confirmed ? "font-bold text-pine" : "text-ink-muted"}>
                  {!row.connected ? "未接続" : row.confirmed ? "準備OK" : "確認待ち"}
                </p>
              </div>
              {remove && <Key disabled={busy} aria-label={row.name + "の申込を取り消す"} onClick={() => remove(row)}>申込取消</Key>}
            </li>)}
          </ul>
        </div>;
      })}
    </div>
    {config.mode === "cup" && (view.cup?.current
      ? <div className="cup-board"><h4 className="font-bold">初戦の対戦表</h4>
        <DrawList size={config.size} draw={view.cup.current}
          me={view.roster.find(row=>row.self || (view.role==="director" && row.organizer))?.name}/></div>
      : <p>全員が名簿を確認すると初戦の対戦表が決まります。同じ顔ぶれでは抽選をやり直しません。</p>)}
    {view.match.config.mode === "wins" && (view.pairs
      ? <Matchups pairs={view.pairs} mine={view.roster.find(row => row.self || (view.role === "director" && row.organizer))?.name}/>
      : <p>全員が名簿を確認すると、くじで対戦相手が決まります。</p>)}
    <p className="text-ink-muted">募集中に選手の接続が切れると、10秒後に席が空きます。戻れなかった場合は、もう一度申し込んでください。</p>
    <p className="text-ink-muted">{!fullRoster(view) && "全員の申込がそろうと確認できます。"}名簿が変わるたびに、運営者と選手全員の確認が必要です。</p>
  </section>;
}
