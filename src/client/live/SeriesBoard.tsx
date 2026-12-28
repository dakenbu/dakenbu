import { Play } from "lucide-react";
import { useEffect, useState } from "react";
import type { LiveGame, LiveLobby, LiveResult } from "../../shared/room-live";
import { SERIES_GAMES, type SeriesAward, type SeriesSummary, type SeriesView } from "../../shared/series";
import { ScoreBands } from "./ExchangeBoard";
import { TeamLabel, Verdict } from "./TeamLabel";
import { useTarget } from "./TemporaryName";
import { teamNames, teams } from "./exchange";
import type { LiveSession } from "./session";
import "./series.css";

interface BoardProps {
  session: LiveSession;
  series: SeriesView;
  beforeStart?: () => void;
}

const clock = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const labels = { ready: "準備OK", preparing: "準備中", pending: "未回答" };
const points = (n: number) => n.toLocaleString("ja-JP") + "点";

function Scores({ series }: {series: SeriesSummary}) {
  if (!series.rounds.length) return null;
  return <table className="series-scores mt-5 w-full table-fixed text-center text-sm">
    <caption className="pb-2 text-left font-bold">各戦の得点</caption>
    <thead>
      <tr>
        <th scope="col">試合</th>
        {teams.map(team => <th key={team} scope="col" className="exchange-band" data-exchange-team={team}>{teamNames[team]}</th>)}
        <th scope="col">勝敗</th>
      </tr>
    </thead>
    <tbody>{series.rounds.map(({ outcome, values, noRecord }, i) =>
      <tr key={i} className="border-b border-rule">
        <th scope="row">第{i + 1}戦</th>
        {teams.map(team => <td key={team} className={outcome === team ? "font-bold" : undefined}>
          {noRecord.includes(team) ? "記録なし" : <span className="font-mono">{points(values[team])}</span>}
        </td>)}
        <td><Verdict outcome={outcome} /></td>
      </tr>)}
    </tbody>
  </table>;
}

function Chase({ series }: {series: SeriesSummary}) {
  const { chase, rounds, noRecord } = series;
  if (!chase) return <p className="series-chase">
    {noRecord.length === 2 ? "両チームとも、まだ記録がありません。" :
      noRecord.length === 1 ? `${noRecord[0] === "blue" ? "白" : "青"}だけに有効な記録があります。` : "ここまで同点です。"}
  </p>;
  const other = chase.team === "blue" ? "white" : "blue";
  return <p className="series-chase">
    <strong className="mr-3">{points(chase.needed - 1)}差</strong>
    {teamNames[chase.team]}は{rounds.length === 1 ? "残り2戦の合計" : "第3戦"}で{teamNames[other]}より
    <strong>{points(chase.needed)}</strong>多く取れば逆転です。
  </p>;
}

function Outcome({ series }: {series: SeriesSummary}) {
  const { outcome, values, noRecord, rounds } = series;
  if (!outcome) return null;
  const last = rounds[2].values;
  const margin = values.blue - values.white;
  const before = margin - (last.blue - last.white);
  return <div className="mt-2 text-center" role="status">
    <p className="series-winner font-bold"><Verdict outcome={outcome} headline /></p>
    {outcome === "void" ? <p>両チームとも3戦を通して記録がありません。</p> :
      outcome === "draw" ? <p>3戦の累計は同点です。</p> :
      noRecord.length ? <p>{teamNames[outcome]}だけに有効な記録がありました。</p> :
      <p className="mt-1 font-bold text-pine">{points(Math.abs(margin))}差{margin * before < 0 && "で逆転勝ち"}</p>}
  </div>;
}

function Prize({ winners, me, mvp = false }: {
  winners: (SeriesAward & { improvement?: number })[]; me?: string; mvp?: boolean;
}) {
  if (!winners.length) return null;
  return <section className="series-prize mt-5">
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <h3 className="text-xl font-bold text-pine">{mvp ? "MVP" : "殊勲賞"}
        {winners.length > 1 && <small className="ml-2 text-sm">共同受賞</small>}
      </h3>
      <p className="text-sm text-ink-muted">{mvp ? "両チームで3戦の合計得点が最も高かった選手" : "逆転したチームで、第3戦に自己最高点を最も伸ばした選手"}</p>
    </div>
    <ol>{winners.map(({ team, name, total, scores, improvement }) =>
      <li key={name} data-series-award={mvp ? "mvp" : "comeback"} data-own={me === name}>
        <div className="flex min-w-0 items-center gap-2">
          <TeamLabel team={team} />
          <strong className="min-w-0 text-lg"><bdi>{name}</bdi>{me === name && <small>自分</small>}</strong>
        </div>
        <div className="text-sm">
          {improvement === undefined ? <>
            <strong className="font-mono text-lg">合計 {points(total)}</strong>
            <p>第1戦から順に{scores.map((score, i) =>
              <span key={i} className="inline-block">{points(score)}{i + 1 < scores.length && "、"}</span>)}</p>
          </> : <>
            <strong className="font-mono text-lg">{points(improvement)}アップ</strong>
            <p>第2戦までの自己最高<span className="inline-block">{points(Math.max(scores[0], scores[1]))}から、</span>
              <span className="inline-block">第3戦で{points(scores[2])}に</span></p>
          </>}
        </div>
      </li>)}
    </ol>
  </section>;
}

export function SeriesPrizes({series}: {series: SeriesSummary & {me?:string}}) {
  if (!series.awards) return null;
  return <>
      <p className="mt-5 text-sm text-ink-muted">{series.awards.mvps.length
        ? "表彰の対象は3戦すべてに記録がある選手です。0点も記録に含みます。"
        : "3戦すべてに記録がある選手がいないため、今回は表彰がありません。"}</p>
      <Prize winners={series.awards.mvps} me={series.me} mvp />
      <Prize winners={series.awards.comebacks} me={series.me} />
  </>;
}

function Roster({ series, waiting }: Pick<BoardProps, "series"> & { waiting: boolean }) {
  return <div className="series-roster mt-5 text-sm">
    {teams.map(team => <div className="min-w-0" key={team}>
      <h3 className="exchange-band px-3 py-2 font-bold" data-exchange-team={team}>{teamNames[team]}</h3>
      <ul>{series.roster.filter(row => row.team === team).map(row =>
        <li key={row.name} data-own={row.name === series.me}>
          <strong className="min-w-0"><bdi>{row.name}</bdi>{row.name === series.me && <small>自分</small>}</strong>
          {waiting && <span className="text-xs">{labels[row.state]}</span>}
        </li>)}</ul>
    </div>)}
  </div>;
}

function Reply({ session, lobby, disabled }: { session: LiveSession; lobby: LiveLobby; disabled: boolean }) {
  const { paused, joining, cancellingSeat } = session.snapshot();
  const target = useTarget({ id: lobby.id, version: lobby.seatVersion });
  if (cancellingSeat || joining) return <p role="status">{cancellingSeat ? "待機を取り消しています…" : "参加を確認しています…"}</p>;
  if (lobby.seat === "elsewhere") return <>
    <p>別のタブで参加中です。</p>
    <button type="button" className="btn-keycap-light mt-2 min-h-11 px-4 font-bold" disabled={disabled || !lobby.seatVersion}
      {...target.bind} onClick={() => session.transfer(target.consume())}>このタブに移す</button>
  </>;
  if (!lobby.seat) return <button type="button" className="btn-keycap min-h-11 px-5 font-bold" disabled={disabled}
    {...target.bind} onClick={() => session.requestSeat(target.consume().id)}>次も参加する</button>;
  return <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
    {paused ? <button type="button" className="btn-keycap min-h-11 px-4 font-bold" disabled={disabled}
      onClick={session.resume}>待機に戻る</button> :
      <p role="status" className="font-bold text-pine">{lobby.ready ? "準備OK・開始待ち" : "打鍵の準備中…"}</p>}
    <button type="button" className="min-h-11 cursor-pointer text-ink-muted underline underline-offset-4"
      disabled={disabled} onClick={session.leave}>待機をやめる</button>
  </div>;
}

function Break({ session, series, lobby, beforeStart }: BoardProps & { lobby: LiveLobby }) {
  const { busy, joining, cancellingSeat, view, paused } = session.snapshot();
  const target = useTarget({ id: lobby.id, revision: lobby.exchange!.revision });
  const [now, setNow] = useState(session.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(session.now()), 250);
    return () => window.clearInterval(timer);
  }, [session]);
  const until = series.resumeAt!;
  const remaining = Math.max(0, Math.ceil((until - now) / 1000));
  const disabled = busy || !!joining || !!cancellingSeat;
  const allReady = lobby.readyCount === series.roster.length;
  return <section className="mt-4 border-y border-rule py-4 text-center text-sm">
    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
      <h3 className="text-lg font-bold">第{lobby.number}戦</h3>
      <p className="font-bold text-pine" role="timer">
        {remaining ? <>休憩あと <strong className="font-mono text-2xl">{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}</strong></>
          : "休憩終了"}
      </p>
    </div>
    <p className="my-3 flex flex-wrap justify-center gap-x-6 text-xs text-ink-muted">
      <span>開始できる時刻　<time className="font-mono">{clock.format(until)}</time></span>
      <span>開始期限　<time className="font-mono">{clock.format(lobby.expiresAt)}</time></span>
    </p>
    {now > lobby.expiresAt ? <p>開始期限を過ぎました。</p> :
      view?.temporary?.hostingElsewhere ? <p>進行中のタブに戻ってください。</p> : <>
        {series.me && <Reply key={lobby.seatVersion} session={session} lobby={lobby} disabled={disabled} />}
        <p className="mt-2" role="status">
          準備OK {lobby.readyCount} / {series.roster.length}人
          <span className="ml-3 inline-block">未回答 {series.roster.filter(row => row.state === "pending").length}人</span>
        </p>
        <p className="mt-1 text-ink-muted">{view?.temporary?.hostAway ? "主催者の再接続を待っています。" :
          remaining && view?.owner ? "休憩中もこの画面を開いておいてください。5分たち、全員の準備がそろったら開始できます。" :
          remaining ? "休憩後、全員の準備がそろったら主催者の合図で始まります。" :
          !allReady ? "全員の参加と準備を待っています。" : view?.owner ? "全員の準備が整いました。" : "このまま主催者の合図を待ってください。"}</p>
        {view?.owner && <button type="button" className="btn-keycap live-launch mt-3 min-h-11 w-full max-w-sm px-4 font-bold"
          disabled={disabled || paused || !lobby.canStart || !allReady || remaining > 0} {...target.bind}
          onClick={() => { beforeStart?.(); void session.manage({ op: "start", ...target.consume() }); }}>
          <Play aria-hidden size={15} fill="currentColor" />第{lobby.number}戦をスタート
        </button>}
      </>}
  </section>;
}

function Playing({ session, game }: { session: LiveSession; game: LiveGame }) {
  const [now, setNow] = useState(session.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(session.now()), 200);
    return () => window.clearInterval(timer);
  }, [session]);
  const start = now < game.startsAt;
  const ended = now >= game.endsAt || game.exchange?.collecting;
  return <>
    <div className="flex flex-wrap items-baseline justify-between gap-x-4">
      <h2 className="text-lg font-bold">第{game.number}戦<span className="ml-2 text-sm text-ink-muted">全{SERIES_GAMES}戦</span></h2>
      <p className="text-sm">{game.count}人で対戦</p>
    </div>
    <div className="mt-3 border-y border-pine bg-pine-tint px-2 py-5 text-center">
      <p role="timer" className="text-lg font-bold text-pine">{ended ? "集計中" : <>
        {start ? "開始まで" : "残り"}<strong className="mx-2 font-mono text-4xl">{Math.ceil(((start ? game.startsAt : game.endsAt) - now) / 1000)}</strong>秒
      </>}</p>
      <p className="mt-2 text-sm">得点は集計後に発表します。</p>
    </div>
  </>;
}

function Own({ series, result }: Pick<BoardProps, "series"> & { result?: LiveResult }) {
  if (!series.me || !result?.participant || result.number !== series.rounds.length) return null;
  const mine = result.rows.find(row => row.me && row.name === series.me);
  const team = series.roster.find(row => row.name === series.me)?.team;
  return <p className="mt-3 text-center text-sm" data-series-own="">
    {team && <span className="mr-2"><TeamLabel team={team} /></span>}
    第{result.number}戦の自分の得点　<strong>{mine ? points(mine.score) : "記録なし"}</strong>
  </p>;
}

export function SeriesBoard(props: BoardProps) {
  const { session, series } = props;
  const { view, status, hidden, run } = session.snapshot();
  if (view?.series !== series || !view.temporary || (!view.owner && !series.me) || status !== "online" || hidden || run) return null;
  const { round } = view;
  const lobby = round?.kind === "lobby" && round.exchange?.mode === "series" ? round : undefined;
  const game = round?.kind === "game" ? round : undefined;
  const final = !round && !series.cancelled && series.rounds.length === SERIES_GAMES && series.outcome;
  return <section className="live-sheet series-board p-4 sm:px-7 sm:py-5" aria-label="3戦マッチの進行"
    data-series-announced={series.rounds.length}>
    {game ? <Playing key={game.id} session={session} game={game} /> :
      series.cancelled ? <div role="status">
        <h2 className="text-lg font-bold">3戦マッチは中止になりました</h2>
        <p className="mt-2 text-sm">次の試合を期限内に開始できないため、総合勝敗は付きません。</p>
      </div> : <>
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="text-lg font-bold">{final ? "3戦マッチの結果" : `第${series.rounds.length}戦の結果`}</h2>
          {!final && series.rounds.length > 0 && <Verdict outcome={series.rounds.at(-1)!.outcome} />}
        </div>
        {final ? <Outcome series={series} /> :
          series.rounds.length > 1 && <p className="mt-1 text-center text-sm font-bold">第{series.rounds.length}戦までの累計</p>}
        <ScoreBands values={series.values} outcome={series.outcome} noRecord={series.noRecord} />
        {lobby && <Chase series={series} />}
      </>}
    {!game && <Own series={series} result={view.result} />}
    {lobby && series.resumeAt && !series.cancelled && <Break key={lobby.id} {...props} lobby={lobby} />}
    {final && <SeriesPrizes series={series}/>}
    <Scores series={series} />
    {round && !series.cancelled && <Roster series={series} waiting={!!lobby} />}
  </section>;
}

export { Scores as SeriesScores, Outcome as SeriesOutcome, Chase as SeriesChase, Roster as SeriesRoster };
