import { exchangeTeams, type ExchangeTeam } from "../../shared/exchange";
import type { RelayFocus, RelayNotice, RelayScoreboard, RelayStatus, RelayView } from "../../shared/relay";
import { TeamLabel } from "./TeamLabel";
import { teamNames } from "./exchange";
export interface RelayMonitor {
  now(): number;
  focusRelay(team: ExchangeTeam): void;
  snapshot(): {
    view?: {owner:boolean; temporary?:{hostingElsewhere?:boolean}};
    relaySwitch?: {team: ExchangeTeam};
    relayNotice?: RelayNotice;
  };
}
import "./multi-relay.css";

interface Props {
  relay: RelayView;
  board: RelayScoreboard;
  /** The clock can advance before the preceding leg's scores are confirmed. */
  leg: number;
  session: RelayMonitor;
  reasons: Record<Exclude<RelayStatus, "accepted">, string>;
}

function Points({ value }: { value: number }) {
  return <><span className="font-mono">{value.toLocaleString()}</span>点</>;
}

function caption(cue?: RelayNotice) {
  if (!cue) return;
  switch (cue.kind) {
    case "start": return "まもなくスタート";
    case "next": return "まもなく交代です";
    case "handoff": return "第" + cue.leg + "区の打者に交代します";
    case "confirmed": return "第" + cue.leg + "区の記録が確定しました";
    case "pause": return "同じ秒の速報を待っています";
    case "resume": return "全体順位の速報を再開しました";
    case "lead": return cue.leaders?.length && cue.second ?
      cue.second + "秒時点の首位は" + cue.leaders.map(team => teamNames[team]).join("・") : undefined;
  }
}

function Announcement({ board, relay, session }: Pick<Props, "board" | "relay" | "session">) {
  const { phase, leg, second } = board;
  if (phase === "final") {
    const leaders = board.multi!.leaders ?? [];
    return <div className="text-center">
      <h2 id="live-results" className="text-lg font-bold">打鍵リレーの結果</h2>
      <div className="relay-champions mt-2" role="status">
        <p className="text-xl font-bold text-pine">{leaders.length > 1 ? "同時優勝" : leaders.length ? "優勝" : "不成立"}</p>
        {leaders.length ? <div className="mt-2 flex flex-wrap justify-center gap-1">
          {leaders.map(team => <div key={team} className="exchange-band" data-exchange-team={team} data-winner>
            {teamNames[team]}<strong className="ml-3"><Points value={board.values[team]} /></strong>
          </div>)}
        </div> : <p className="mt-1 text-sm">全チームが記録なしのため、順位は付きません。</p>}
      </div>
    </div>;
  }
  const label = {
    live: "速報", waiting: "速報待ち", stale: "全体順位待ち", collecting: "第" + leg + "区 集計中",
    confirmed: "第" + leg + "区まで確定", finalizing: "最終集計中", "no-record": "この区間は全員記録なし",
  }[phase];
  const pending = phase === "finalizing" && Array.from({ length: relay.teamSize }, (_, i) => i + 1)
    .filter(i => !relay.watch?.results.some(row => row.leg === i));
  return <div className="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
    <h3 className="font-bold text-pine">{label}</h3>
    <span className="text-ink-muted">
      {phase === "live" ? "第" + leg + "区・" + second + "秒時点" :
        phase === "stale" ? "第" + leg + "区・チームごとの速報" :
        pending ? "未確定　" + pending.map(number => "第" + number + "区").join("、") :
        phase === "waiting" || phase === "no-record" ? "第" + leg + "区開始時点" : null}
    </span>
    <p className="relay-caption ml-auto text-sm font-bold" role="status">{caption(session.snapshot().relayNotice)}</p>
  </div>;
}

function Target({ focus }: { focus: RelayFocus }) {
  const goal = focus.target!;
  const opponent = goal.teams.length > 1 ? "同率" + goal.rank + "位" :
    goal.rank + "位の" + teamNames[goal.teams[0]];
  return <p className="relay-target font-bold">
    <TeamLabel team={focus.team} /> は
    {goal.kind === "tied" ? "同率1位" : goal.kind === "ahead" ? <>{opponent}に<Points value={goal.gap} />差で首位</> :
      <>あと<Points value={goal.gap} />で{opponent}に並びます</>}
  </p>;
}

function Field({ relay, board, leg }: Pick<Props, "relay" | "board" | "leg">) {
  const { phase, multi, focus, values } = board;
  const { ranks, seconds, excluded } = multi!;
  const final = phase === "final";
  const timed = phase === "stale" || phase === "collecting" || phase === "finalizing";
  return <table className="relay-field" data-final={final}>
    <caption className="sr-only">{final ? "最終順位" : "全チームの番付と打順"}</caption>
    <thead>
      <tr>
        <th scope="col">順位</th><th scope="col">チーム</th>
        <th scope="col">{final ? "総得点" : "累計"}</th><th scope="col">首位差</th>
        {!final && <><th scope="col">第{leg}区の打者</th><th scope="col">次の打者</th></>}
      </tr>
    </thead>
    <tbody>
      {exchangeTeams(relay.teamCount).map(team => {
        const ranking = ranks?.[team];
        const reason = excluded[team];
        const sample = reason === "withdrawn" ? "棄権・速報分を除外" : reason === "failed" ? "開始できず" :
          reason === "absent" ? "欠場" : timed ? seconds[team] ? seconds[team] + "秒時点" : "未着" : undefined;
        return <tr key={team} data-exchange-team={team} data-focus={focus?.team === team}>
          <td className="relay-rank">{ranking ? <><span className="font-mono">{ranking.rank}</span>位</> : "—"}</td>
          <th scope="row"><TeamLabel team={team} /></th>
          <td>
            <strong className="relay-points">{final && !ranking ? "記録なし" : <Points value={values[team]} />}</strong>
            {sample && <span className="relay-sample block text-xs text-ink-muted">{sample}</span>}
          </td>
          <td className="relay-first-gap">{ranking && ranking.rank > 1 ? <Points value={ranking.gap} /> : "—"}</td>
          {!final && <>
            <td className="relay-now"><span className="relay-small-label">打者</span><bdi>{relay.lineup[team][leg - 1]}</bdi></td>
            <td className="relay-next"><span className="relay-small-label">次</span><bdi>{relay.lineup[team][leg] ?? "—"}</bdi></td>
          </>}
        </tr>;
      })}
    </tbody>
  </table>;
}

function Comparisons({ relay, board }: Pick<Props, "relay" | "board">) {
  const { phase, focus } = board;
  if (!focus || !["live", "stale", "confirmed", "final"].includes(phase)) return null;
  const { team, pairs } = focus;
  const individual = phase === "stale";
  if (phase === "final" && !pairs.length) return null;
  return <section className="relay-comparisons mt-5 text-sm" data-focus={team}>
    <h3 className="font-bold"><TeamLabel team={team} /> と各チームの点差
      <span className="ml-2 text-xs font-medium text-ink-muted">
        {individual ? "同じ秒で比べられる組だけ表示" : phase === "live" ? board.second + "秒時点" : "確定得点"}
      </span>
    </h3>
    <ul className="mt-2" data-individual={individual}>
      {exchangeTeams(relay.teamCount).filter(t => t !== team).map(opponent => {
        const pair = pairs.find(p => p.opponent === opponent);
        return <li key={opponent} data-opponent={opponent} data-second={pair?.second}>
          <TeamLabel team={opponent} />
          {pair && individual && <span className="relay-pair-time text-xs text-ink-muted">
            {pair.second ? pair.second + "秒時点" : "確定累計"}　{teamNames[team]}<Points value={pair.base} />、
            {teamNames[opponent]}<Points value={pair.other} />
          </span>}
          <strong>{!pair ? "—" : pair.leader === "draw" ? "同点" :
            <>{teamNames[pair.leader]}が<Points value={pair.gap} />上</>}</strong>
        </li>;
      })}
    </ul>
  </section>;
}

function ConfirmedLegs({ relay, reasons }: Pick<Props, "relay" | "reasons">) {
  const results = relay.watch?.results;
  if (!results?.length) return null;
  return <section className="relay-legs mt-5 text-sm">
    <h3 className="font-bold">確定した区間</h3>
    {results.map(({ leg, status, recalculated }) => <div key={leg} className="mt-3">
      <h4 className="border-y border-rule bg-paper-sub px-2 py-1 font-bold">第{leg}区</h4>
      <ul>{exchangeTeams(relay.teamCount).map(team => {
        const result = status[team];
        const mine = relay.me?.team === team && relay.me.leg === leg;
        return <li key={team} className={mine ? "bg-pine-tint" : undefined}>
          <TeamLabel team={team} />
          <strong className="break-all"><bdi>{relay.lineup[team][leg - 1]}</bdi>
            {mine && <small className="ml-1 text-pine">自分</small>}
          </strong>
          <span className="text-right text-xs text-ink-muted">{result === "accepted" ?
            recalculated.includes(team) ? "提出記録で再計算" : "記録あり" : reasons[result]}</span>
        </li>;
      })}</ul>
    </div>)}
  </section>;
}

export function MultiRelayBoard({ board, relay, leg, session, reasons }: Props) {
  const { view, relaySwitch } = session.snapshot();
  const director = view?.owner && !relay.me;
  const focus = board.focus;
  return <div className="relay-field-wrap">
    <Announcement relay={relay} board={board} session={session} />
    <div className="relay-focus flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-sm">
      {director && <label className="inline-flex min-h-11 items-center gap-2 font-bold">
        点差の基準
        <select name="relayFocus" className="min-h-11 rounded border border-rule bg-paper-white px-3"
          disabled={view.temporary?.hostingElsewhere || !!relaySwitch || !focus} value={relaySwitch?.team ?? focus?.team}
          onChange={event => session.focusRelay(event.target.value as ExchangeTeam)}>
          {exchangeTeams(relay.teamCount).map(team => <option key={team} value={team}>{teamNames[team]}</option>)}
        </select>
      </label>}
      {relaySwitch && <p className="text-ink-muted" role="status">点差を確認中…</p>}
      {focus?.target && <Target focus={focus} />}
    </div>
    <Field relay={relay} board={board} leg={leg} />
    <Comparisons relay={relay} board={board} />
    <ConfirmedLegs relay={relay} reasons={reasons} />
  </div>;
}
