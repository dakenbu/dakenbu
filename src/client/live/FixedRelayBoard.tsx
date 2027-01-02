import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { exchangeTeamNames, type ExchangeTeam } from "../../shared/exchange";
import type { FixedOutcome } from "../../shared/fixed-relay";
import { FIXED_WATCH_WINDOW, fixedRelayGap, type FixedPersonal, type FixedRelayView, type FixedResult, type FixedRow } from "../../shared/fixed-relay-live";
import { TEMP_PACKS } from "../../shared/room-live";
import { TypingGame } from "../components/TypingGame";
import { TeamLabel } from "./TeamLabel";
import { useTarget } from "./use-target";
import type { FixedRelayAttempt } from "./fixed-relay-session";
import type { LiveSession } from "./session";

const reasons = { absent: "欠場", timeout: "時間切れ", withdrawn: "棄権", unable: "開始不能" };
const submissions = {
  ...reasons, accepted: "提出済み", rejected: "不採用", missing: "未提出", "not-called": "出番なし",
};

function time(ms: number) {
  const min = Math.floor(ms / 60_000);
  return <span className="font-mono tabular-nums">{min}:{((ms % 60_000) / 1000).toFixed(3).padStart(6, "0")}</span>;
}

function outcome(row: FixedOutcome) {
  if (row.status === "finished") return <>完走　{time(row.timeMs)}</>;
  return <>未完走・第{row.leg}区・{reasons[row.reason]}</>;
}

export function FixedResults({ result }: { result: FixedResult }) {
  const { winners, status, standings } = result;
  const names = winners.map(team => exchangeTeamNames[team]).join("・");
  const headline = status === "void" ? "試合不成立" : status === "draw" ? "引き分け" :
    names + (standings.length === 2 ? "の勝ち" : winners.length > 1 ? "が同時優勝" : "の優勝");
  return <section className="live-sheet p-5 sm:p-7" aria-label="固定題数リレーの結果">
    <p className="text-sm font-bold text-ink-muted">公式結果</p>
    <h2 className="mt-1 text-3xl font-bold text-pine" role="status">{headline}</h2>
    <p className="mt-2 text-sm leading-6 text-ink-muted">{status === "void"
      ? "完走したチームがいないため、勝者はありません。"
      : "公式タイムは通信の遅れを補正した各区間の合計に、交代ごとに3秒を加えた記録です。提出の確認待ちは含みません。"}</p>
    <ul className="mt-5 divide-y divide-rule border-y border-rule">
      {standings.map(row => <li key={row.team} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-4 font-bold">
        <TeamLabel team={row.team} />
        {row.status === "finished" && <span>{row.rank}位</span>}
        <span className="ml-auto sm:text-xl">{outcome(row)}</span>
      </li>)}
    </ul>
  </section>;
}

export function FixedRecords({ rows }: { rows: FixedPersonal[] }) {
  return <ul className="divide-y divide-rule">
    {rows.map(row => <li key={row.team + row.leg} className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 py-3">
      <p className="flex min-w-0 flex-wrap items-center gap-2 font-bold">
        <TeamLabel team={row.team} />第{row.leg}区 <bdi className="break-all">{row.name}</bdi>
      </p>
      <p>{submissions[row.status]}</p>
      <p className="flex flex-wrap gap-x-4">
        <span>区間　{row.elapsedMs === undefined ? "—" : time(row.elapsedMs)}</span>
        <span>公式累計　{row.cumulativeMs === undefined ? "—" : time(row.cumulativeMs)}</span>
        {row.correctionMs !== undefined && <span>区間から差し引いた時間　{row.correctionMs}ミリ秒</span>}
      </p>
    </li>)}
  </ul>;
}

function Gap({ from, to }: { from: FixedRow; to: FixedRow }) {
  const gap = fixedRelayGap(from, to);
  if (!gap) return <span>通過差　—</span>;
  const { leg, differenceMs } = gap;
  return <span>第{leg}区通過時、{differenceMs === 0 ? "同着" :
    <>{exchangeTeamNames[differenceMs < 0 ? from.team : to.team]}が{(Math.abs(differenceMs) / 1000).toFixed(3)}秒先</>}</span>;
}

function progress(row: FixedRow, now: number, startsAt: number) {
  if (row.outcome) return outcome(row.outcome);
  if (row.phase === "confirming") return row.checking === "next" ? "次の打者を確認中" : "完了を確認中";
  if (row.phase === "awaiting") return "提出待ち";
  if (row.phase === "countdown") {
    const seconds = Math.ceil((row.startsAt! - now) / 1000);
    return seconds > 0 ? (row.leg === 1 ? "開始まで" : "交代まで") + seconds + "秒" : "開始を確認中";
  }
  if (row.stale || row.at === undefined || now - row.at >= FIXED_WATCH_WINDOW) return "更新待ち";
  return <>打鍵中　{time(row.at - startsAt)} 時点</>;
}

export function FixedSpectator({ match, watch, clock }: {
  match: FixedRelayView; watch: NonNullable<FixedRelayView["watch"]>; clock: {now(): number};
}) {
  const { me, config, startsAt, deadline } = match;
  const { rows } = watch;
  const [reference, setReference] = useState<ExchangeTeam>();
  const from = rows.find(row => row.team === (me?.team ?? reference)) ?? rows[0];
  const [, refresh] = useReducer(n => n + 1, 0);
  useEffect(() => {
    const interval = window.setInterval(refresh, 100);
    return () => window.clearInterval(interval);
  }, []);
  const now = clock.now();
  const remaining = Math.max(0, Math.ceil((deadline - Math.max(now, startsAt)) / 1000));
  const next = me?.phase === "waiting" && me.leg === from.leg + 1 && !from.outcome;
  const total = config.wordsPerLeg * config.teamSize;
  return <section aria-label="固定題数リレーの速報" className="live-sheet p-4 sm:p-6">
    {next && me.ready && me.seat === "here" && <p className="mb-4 border-l-4 border-pine bg-pine-tint p-3 font-bold text-pine" role="status">
      次はあなたの番です。第{me.leg}区の合図をお待ちください。
    </p>}
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-lg font-bold">チーム速報</h2>
      <p className="text-sm font-bold" role="timer">競技締切まで
        <span className="ml-2 font-mono text-xl">{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}</span>
      </p>
    </div>
    <ul className="mt-2 divide-y divide-rule border-y border-rule">
      {rows.map(row => <li key={row.team} className="py-4" data-exchange-team={row.team}>
        <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <TeamLabel team={row.team} />
            {!row.outcome && <>第{row.leg}区 <bdi className="break-all">{row.current}</bdi>
              <span className="font-mono">{row.completed}/{config.wordsPerLeg}題</span></>}
          </div>
          <p className="text-sm">{progress(row, now, startsAt)}</p>
        </div>
        <div className="mt-3 h-2 overflow-hidden rounded-sm bg-paper-sub" aria-hidden>
          <div className="h-full bg-[var(--team-edge)]" style={{ width: row.total / total * 100 + "%" }} />
        </div>
        <div className="mt-2 flex flex-wrap justify-between gap-x-3 gap-y-1 text-sm text-ink-muted">
          <p>通算{row.total}/{total}題</p>
          {row.next && <p className="break-all">次の打者　<bdi>{row.next}</bdi></p>}
          {rows.length > 2 && row !== from && <Gap from={from} to={row} />}
        </div>
      </li>)}
    </ul>
    {rows.length === 2 ? <p className="mt-4 font-bold text-pine"><Gap from={rows[0]} to={rows[1]} /></p> :
      <label className="mt-4 flex flex-wrap items-center gap-2 text-sm">通過差の基準
        {me ? <TeamLabel team={me.team} /> : <select className="min-h-11 rounded border border-rule px-3"
          value={from.team} onChange={e => setReference(e.target.value as ExchangeTeam)}>
          {rows.map(row => <option key={row.team} value={row.team}>{exchangeTeamNames[row.team]}</option>)}
        </select>}
      </label>}
    {me?.phase === "done" && from.outcome?.status === "finished" && <p className="mt-3 text-sm" role="status">
      完走しました。ほかのチームの結果を待っています。
    </p>}
    <p className="mt-3 text-xs leading-5 text-ink-muted">各区の最終題はルームが提出を確認した時点で加算します。通過差は両チームが通過した最後の共通区間までの公式累計の差です。</p>
  </section>;
}

export function FixedTyping({ play, match, online, suspended }: {
  play: FixedRelayAttempt; match: FixedRelayView; online: boolean; suspended?: boolean;
}) {
  const [started, setStarted] = useState(false);
  const me = match.me!;
  const title = TEMP_PACKS.find(pack => pack.id === match.config.packId)!.title;
  return <section className="live-sheet typing-stage live-stage" aria-label="固定題数リレーの打鍵画面">
    {!suspended && <div className="live-round-heading">
      <h2><TeamLabel team={me.team} /> 第{me.leg}区　{title}</h2>
      {online ? <span>共通の締切までに{match.config.wordsPerLeg}題</span> :
        <p className="text-shu" role="status">通信が切れています。そのまま打ち続けてください。</p>}
    </div>}
    <TypingGame words={play.words} scheduled={suspended ? {...play.schedule, suspended: true} : play.schedule} scheduledPrompt={play.prompt} durationSec={play.durationSec}
      packTitle={title} onWordComplete={play.wordComplete} onPlayingChange={setStarted}
      onComplete={play.finish} onAbort={() => play.withdraw("withdrawn")}
      renderSignal={(seconds, cue) => seconds <= 3 ? cue :
        <p role="status" className="stage-notice text-xl font-bold text-pine">第{me.leg}区、まもなくスタート</p>} />
    {!suspended && !started && <button type="button" className="mt-2 min-h-11 cursor-pointer text-sm underline"
      onClick={() => play.withdraw("unable")}>開始できないため棄権する</button>}
  </section>;
}

function FixedTurn({ match, session }: { match: FixedRelayView; session: LiveSession }) {
  const { fixedPlay: play, hidden, status, paused } = session.snapshot();
  const online = !hidden && status === "online";
  if (match.me?.seat !== "here") return <p role="status">打鍵中の画面に戻ってください。この区間は別の画面に移せません。</p>;
  if (play?.phase === "playing") return <FixedTyping play={play} match={match} online={online} />;
  const retry = play?.phase === "rejected";
  return <section className="live-sheet p-6 text-center">
    <h2 role="status" className="text-lg font-bold">{!play ? "打鍵の準備中…" :
      retry ? "提出が受理されませんでした" : play.phase === "withdrawing" ? "棄権を確認中" :
      play.phase === "expired" ? "競技締切です。結果を確認しています。" :
      play.phase === "accepted" ? "提出を確認しました" : "完了を確認中"}</h2>
    {!online && <p className="mt-2 text-sm">再接続するまでこの画面を開いておいてください。</p>}
    {online && retry && <div className="mt-4 flex flex-wrap items-center justify-center gap-4">
      <button type="button" className="btn-keycap px-5 py-3 font-bold" onClick={play.retry}>同じ記録を再提出する</button>
      <button type="button" className="min-h-11 cursor-pointer text-sm underline"
        onClick={() => play.withdraw("withdrawn")}>棄権する</button>
    </div>}
    {online && !play && paused && <button className="btn-keycap mt-4 px-5 py-3 font-bold" onClick={session.resume}>待機に戻る</button>}
  </section>;
}

export function FixedRelayBoard({ match, session }: { match: FixedRelayView; session: LiveSession }) {
  const { status, view, hidden, fixedWatch, fixedCheck, paused, busy, joining } = session.snapshot();
  const { me, result } = match;
  const target = useTarget({ id: match.id, version: me?.seatVersion });
  const panel = useRef<HTMLDivElement>(null);
  const active = me?.phase === "active";
  useLayoutEffect(() => {
    if (!active && !result) return;
    panel.current?.scrollIntoView?.({ block: "start", behavior: "instant" });
  }, [active, !!result]);
  const online = status === "online" && !hidden && session.fixedClockReady;
  return <div ref={panel} className="scroll-mt-20" data-fixed-relay="">
    {online && me?.phase === "done" && me.seat === "here" && fixedCheck && <p role="status" className="mb-3 text-sm">
      第{me.leg}区の提出　{fixedCheck.status === "checking" ? "確認中…" :
        fixedCheck.status === "accepted" ? "受理されました" : fixedCheck.status === "missing" ? "未提出" : "不採用"}
    </p>}
    {active ? <FixedTurn match={match} session={session} /> : online && (result ? <FixedResults result={result} /> : <>
      {me?.phase === "waiting" && <div className="mb-4 flex flex-wrap items-center gap-3 text-sm font-bold">
        <TeamLabel team={me.team} />あなたは第{me.leg}区{me.leg === match.config.teamSize && "（アンカー）"}
        {me.seat === "elsewhere" ? view?.temporary?.hostingElsewhere ? "進行中のタブに戻ってください。" :
          <button type="button" className="btn-keycap-light min-h-11 px-4" disabled={busy || !!joining} {...target.bind}
            onClick={() => session.transfer(target.consume())}>このタブに移す</button> :
          paused ? <button type="button" className="btn-keycap-light min-h-11 px-4" onClick={session.resume}>待機に戻る</button> :
          me.ready ? "準備OK" : "準備中…"}
      </div>}
      {fixedWatch ? <FixedSpectator match={match} clock={session} watch={fixedWatch} /> :
        <p role="status">{paused ? "離席中です。出番までに待機に戻ってください。" : "速報の更新を待っています…"}</p>}
    </>)}
  </div>;
}
