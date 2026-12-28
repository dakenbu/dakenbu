import { useState } from "react";
import { ArrowLeft, ArrowRight, Play, Trophy } from "lucide-react";
import { exchangeTeams, type ExchangeLobby, type ExchangePair, type ExchangeOutcome, type ExchangeResult, type ExchangeTeam, type TeamNumbers } from "../../shared/exchange";
import type { LiveLobby } from "../../shared/room-live";
import { HostSeat, useTarget } from "./TemporaryName";
import { exchangeTitle, lobbyCapacity, modes, outcomes, teamNames, teams } from "./exchange";
import { TeamLabel, Verdict } from "./TeamLabel";
import type { LiveSession } from "./session";

type BoardProps = {
  session: LiveSession;
  lobby: LiveLobby;
  exchange: ExchangeLobby;
  disabled: boolean;
};

export function ExchangeStart({ lobby, exchange, session, disabled, beforeStart }: BoardProps & { beforeStart?: () => void }) {
  const { view, paused, cancellingSeat } = session.snapshot();
  const target = useTarget({ id: lobby.id, revision: exchange.revision });
  if (lobby.seat === "elsewhere") return <HostSeat lobby={lobby} session={session} />;
  const missing = lobbyCapacity(lobby) - lobby.count;
  const mine = lobby.roster?.find(row => row.me);
  const pairing = mine && exchange.pairs?.find(pair => pair.blue === mine.name || pair.white === mine.name);
  const opponentTeam = mine?.team === "blue" ? "white" : "blue";
  const allConfirmed = exchange.hostConfirmed && lobby.roster?.every(row => row.confirmed);
  const needsConfirmation = !missing && ((mine && !mine.confirmed) || (view?.owner && !exchange.hostConfirmed));
  const message = cancellingSeat ? "取り消しの結果を待っています。" :
    paused ? "離席中です。「待機に戻る」を押してください。" :
    view?.temporary?.hostAway ? "主催者の再接続を待っています。" :
    missing > 0 ? `あと${missing}人で名簿を確認できます。` :
    needsConfirmation ? exchange.mode === "relay" ? "下の名簿で所属・打順・名前を確認してください。" : "下の名簿で所属と名前を確認してください。" :
    !allConfirmed ? "全員が名簿を確認するまでお待ちください。" :
    lobby.readyCount < lobby.count ? "全員の準備を待っています。" :
    view?.owner ? "全員の確認と準備が終わりました。" : "この画面のまま主催者の合図を待ってください。";
  return <>
    <p className="mb-1 text-xs font-bold text-ink-muted">
      {mine?.team && <span className="mr-3">自分　<TeamLabel team={mine.team} />{mine.leg && ` 第${mine.leg}区`}</span>}
      開始期限　<time className="font-mono">{new Date(lobby.expiresAt).toLocaleTimeString("ja-JP")}</time>
    </p>
    <p className="text-sm leading-6" role="status">{message}</p>
    {pairing && <p className="mt-1 break-all text-sm font-bold">
      自分の対戦相手　<TeamLabel team={opponentTeam} /> <bdi>{pairing[opponentTeam]}</bdi>
    </p>}
    {view?.owner && <button type="button" className="btn-keycap live-launch mt-3 w-full px-4 py-2.5 text-sm font-bold"
      disabled={disabled || !lobby.canStart} {...target.bind}
      onClick={() => { beforeStart?.(); void session.manage({ op: "start", ...target.consume() }); }}>
      <Play size={15} fill="currentColor" aria-hidden />{exchange.mode === "series" ? "第1戦をスタート" : "交流戦をスタート"}
    </button>}
  </>;
}

function MatchResult({ outcome }: { outcome?: ExchangeOutcome }) {
  if (!outcome) return <span className="text-ink-muted">対</span>;
  if (outcome === "draw" || outcome === "void") return <strong>{outcomes[outcome]}</strong>;
  return <span className="exchange-verdict exchange-band grid-flow-col gap-0.5" data-exchange-team={outcome}>
    {outcome === "blue" && <ArrowLeft size="1.15em" strokeWidth={2.5} aria-hidden />}
    勝ち
    {outcome === "white" && <ArrowRight size="1.15em" strokeWidth={2.5} aria-hidden />}
  </span>;
}

function Matchups({ pairs, mine, players }: {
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
            {players ? "勝敗" : <span className="sr-only">組み合わせ</span>}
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

export function ExchangeSummary({ exchange, mine, announce }: {
  exchange: ExchangeResult; mine?: string; announce: boolean;
}) {
  const { mode, values, players, outcome, pairs } = exchange;
  const absent = players.filter(row => row.status !== "accepted");
  return <>
    <div aria-live={announce ? "polite" : "off"} className="my-5 text-center">
      <p className="text-sm font-bold text-ink-muted">{mode === "series" ? "この試合のチーム総得点" : modes[mode]}</p>
      <p className="mt-2 text-3xl font-bold"><Verdict outcome={outcome} headline /></p>
      <ScoreBands values={values} outcome={outcome} wins={mode === "wins"}
        noRecord={teams.filter(team => !players.some(row => row.team === team && row.status === "accepted"))} />
      {outcome === "void" && <p className="mt-2 text-sm">両チームとも有効な記録がありません。</p>}
    </div>
    {pairs && <Matchups pairs={pairs} mine={mine} players={players} />}
    {!!absent.length && <section className="mt-4 border-t border-rule pt-4 text-sm">
      <h3 className="font-bold">記録なし</h3>
      <ul className="mt-1 text-ink-muted">
        {absent.map(row => <li key={row.name} className={`break-all py-1 ${mine === row.name ? "font-bold text-pine" : ""}`}>
          <TeamLabel team={row.team} /> <bdi>{row.name}</bdi>（{row.status === "withdrawn" ? "棄権" : row.status === "empty" ? "正打なし" : "未提出"}）
          {mine === row.name && <span className="ml-1 text-xs">自分</span>}
        </li>)}
      </ul>
    </section>}
  </>;
}

function CancelExchange({ lobby, exchange, session, disabled }: BoardProps) {
  const [ask, setAsk] = useState(false);
  const target = useTarget({ id: lobby.id, revision: exchange.revision });
  return <div className="mt-5 border-t border-rule pt-2 text-sm">
    {ask ? <div role="group" aria-label="交流戦の取りやめ" className="mt-2">
      <p className="font-bold">この部屋で全体練習を募集しますか？</p>
      <p className="mt-1 leading-6">交流戦には戻せません。全員の申し込みを取り消します。参加する人は改めてお申し込みください。</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="min-h-11 cursor-pointer px-2 font-bold underline" onClick={() => setAsk(false)}>キャンセル</button>
        <button type="button" className="btn-keycap-light min-h-11 px-3 font-bold" disabled={disabled} {...target.bind}
          onClick={() => void session.manage({ op: "practice", ...target.consume() })}>交流戦を取りやめて募集する</button>
      </div>
    </div> : <button type="button" className="min-h-11 cursor-pointer font-bold text-ink-muted underline underline-offset-4"
      disabled={disabled} onClick={() => setAsk(true)}>全体練習に切り替える</button>}
  </div>;
}

export function ExchangeRoster(props: BoardProps) {
  const { lobby, exchange, session, disabled } = props;
  const { view } = session.snapshot();
  const target = useTarget({ id: lobby.id, revision: exchange.revision });
  const full = lobby.count === lobbyCapacity(lobby);
  const mine = lobby.roster?.find(row => row.me);
  const confirmed = (!view?.owner || exchange.hostConfirmed) && (!mine || mine.confirmed);
  return <section aria-labelledby="exchange-roster" className="live-sheet p-4 sm:px-7 sm:py-5">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-lg font-bold" id="exchange-roster">交流戦の名簿</h2>
      <p className="text-sm font-bold text-pine">{exchangeTitle(exchange)}</p>
    </div>
    {exchange.mode === "relay" && <p className="mt-2 text-sm">
      1人60秒、交代は3秒です。打順を確認し、自分の出番が来るまでこの画面を開いておいてください。
    </p>}
    <div className="mt-4 grid gap-4 sm:grid-cols-2 sm:gap-6">
      {exchangeTeams(exchange.teamCount).map(team => <div key={team} className="min-w-0">
        <h3 data-exchange-team={team} className="exchange-band flex items-baseline justify-between px-3 py-2 font-bold">
          {teamNames[team]}<span className="font-mono text-sm">{exchange.counts[team]} / {exchange.teamSize}人</span>
        </h3>
        <ol className="divide-y divide-rule">
          {lobby.roster?.filter(row => row.team === team).sort((a, b) => (a.leg ?? 0) - (b.leg ?? 0)).map(row =>
            <li key={row.name} className={`flex flex-wrap items-center gap-2 px-3 py-2 text-sm ${row.me ? "bg-pine-tint text-pine" : ""}`}>
              {row.leg && <span className="text-xs font-bold">第{row.leg}区</span>}
              <span className="min-w-0 grow basis-24 break-all font-bold">
                <bdi>{row.name}</bdi>{row.me && <small className="ml-2">自分</small>}
              </span>
              <span className="text-xs">{row.ready ? "準備OK" : "準備中"}{full && (row.confirmed ? "・確認済み" : "・未確認")}</span>
              {view?.owner && !row.me && row.seatVersion && <button type="button"
                aria-label={`${row.name}を待機から外す`} key={row.seatVersion} disabled={disabled}
                className="min-h-9 cursor-pointer text-xs text-ink-muted underline"
                onClick={() => void session.manage("remove", { seatVersion: row.seatVersion })}>外す</button>}
            </li>)}
        </ol>
      </div>)}
    </div>
    <div className="mt-4 text-sm leading-6">
      {!full ? <p className="text-ink-muted">募集人数に達したら、主催者と選手全員で名簿を確認します。</p> : <>
        <p role="status">名簿の確認　選手 {lobby.roster?.filter(row => row.confirmed).length} / {lobby.count}人
          <span className="ml-3 inline-block">主催者 {exchange.hostConfirmed ? "確認済み" : "未確認"}</span></p>
        {lobby.seat !== "elsewhere" && (confirmed ? <p className="font-bold text-pine">名簿を確認しました。</p> :
          <button type="button" className="btn-keycap mt-2 min-h-11 w-full px-4 font-bold sm:w-auto" disabled={disabled}
            {...target.bind} onClick={() => void session.manage({ op: "confirm", ...target.consume() })}>名簿を確認</button>)}
      </>}
      {exchange.mode === "wins" && !exchange.pairs && <p>全員の確認後に、くじで対戦相手を決めます。</p>}
      {lobby.seat === "here" && <p className="mt-2 text-xs leading-5 text-ink-muted">所属{exchange.mode === "relay" && "や打順"}を直すには「待機をやめる」を押し、申し込み直してください。名簿が変わると全員の再確認が必要です。</p>}
    </div>
    {exchange.pairs && <Matchups pairs={exchange.pairs} mine={mine?.name} />}
    {view?.owner && !full && <CancelExchange key={exchange.revision} {...props} />}
  </section>;
}
