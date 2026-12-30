import { useCallback, useEffect, useId, useState, type ReactNode, type Ref } from "react";
import type { CupRound } from "../../shared/cup";
import { exchangeTeams } from "../../shared/exchange";
import type { LiveGame, LiveResult } from "../../shared/room-live";
import type { RelayView } from "../../shared/relay";
import { GroupStartCue, preventCountdownScroll, StartSignal, TypingGame } from "../components/TypingGame";
import { ExchangeSummary } from "./ExchangeBoard";
import { modes } from "./exchange";
import { RoomMatchClock } from "./MatchClock";
import { CupScores } from "./CupScores";
import { RelaySignal } from "./RelayNotice";
import { roomRunner, type RunnerNotice } from "./relay-notice";
import { TeamLabel } from "./TeamLabel";
import type { Attempt, LiveSession } from "./session";

function Total({ game }: { game: LiveGame }) {
  if (game.exchange || game.cup) return null;
  if (game.count === 2) return <>2人で挑戦中</>;
  if (game.total === undefined) return null;
  return <>みんなで 約<span className="font-mono">{game.total.toLocaleString()}</span>打（速報）</>;
}

export function Outcome({ attempt, previous = false, missedHint = "" }: {
  attempt?: Attempt; previous?: boolean; missedHint?: string;
}) {
  if (!attempt) return null;
  const round = previous ? "この回" : "今回";
  const messages = {
    checking: "送信を確認中…",
    withdrawing: "棄権を確認しています…",
    unconfirmed: "記録が届いたか確認できませんでした。",
    late: `${round}の集計には入りませんでした。`,
    empty: previous ? "正打がなかったため、この回は番付に載りませんでした。" : "正打がなかったため、今回は番付に載りません。",
    missed: "開始に間に合いませんでした。" + missedHint,
    withdrawn: `${round}は棄権しました。`,
    accepted: "記録が届きました。",
  };
  return <p role="status" className="mt-3 text-sm text-ink-muted">
    {previous && attempt.number && <strong>第{attempt.number}回　</strong>}{messages[attempt.outcome]}
    {(previous || ["checking", "unconfirmed", "late"].includes(attempt.outcome)) && attempt.score !== undefined &&
      <span className="ml-1 inline-block">手元の記録　{attempt.score.toLocaleString()}点・{attempt.correctKeys}打</span>}
  </p>;
}

export function Results({ result, attempt, past = false, temporary = false, announce = false, relay, cup, ranking }: {
  ranking?: { viewport: Ref<HTMLDivElement>; expanded: boolean; toggle: () => void };
  result: LiveResult; attempt?: Attempt; past?: boolean; temporary?: boolean; announce?: boolean; relay?: RelayView; cup?: CupRound;
}) {
  const unique = useId();
  const id = past || cup ? unique : "live-results";
  const tableId = past ? unique + "-ranking" : "live-ranking";
  const received = result.rows.length;
  const own = !past && attempt?.id === result.id ? attempt : undefined;
  const [open, setOpen] = useState(false);
  if (cup && cup.number !== result.number) return null;
  const expanded = ranking?.expanded ?? open;
  const mine = result.rows.find(row => row.me);
  const exchange = result.exchange;
  const teamOf = (name: string) => relay ? exchangeTeams(relay.teamCount).find(team => relay.lineup[team][result.number - 1] === name) :
    exchange?.players.find(player => player.name === name)?.team;
  const myTeam = mine && teamOf(mine.name);
  const outcome = own ?? (result.receipt ? { id: result.id, outcome: result.receipt } : undefined);
  const showOutcome = result.participant && outcome?.outcome !== "accepted";
  const missedHint = !temporary ? "" : result.receipt === "withdrawn" ? "今回は棄権扱いです。" :
    !result.receipt ? "今回の集計には入りませんでした。" : "";
  return <section className="live-sheet p-4 sm:px-7 sm:py-6" aria-labelledby={id} data-cup-score={cup ? result.number : undefined}>
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
      <h2 id={id} className="text-lg font-bold">{exchange?.mode === "series" ? `第${result.number}戦の結果` : relay || cup ? "個人得点表" : exchange ? "交流戦の結果" : past ? "この回の番付" : "今回の番付"}</h2>
      <span className="break-all text-sm text-ink-muted">{exchange ? `各${exchange.teamSize}人` : `第${result.number}${relay ? "区" : "回"}`}　{result.title}</span>
    </div>
    {exchange && <ExchangeSummary exchange={exchange} mine={mine?.name ?? exchange.unrankedName} announce={!past && announce} />}
    {cup && <p className="my-3 text-sm text-ink-muted">{received
      ? "この回の得点順です。打鍵杯の順位は対戦ごとの勝敗で決まります。" : "有効な記録はありません。"}</p>}
    {relay && <p className="mb-4 text-sm">{!received && "有効な記録はありません。"}</p>}
    {!relay && ((!exchange && !cup) || showOutcome) && <div className="my-5 text-center" role="status">
      {exchange || cup ? null : received ? <>
        <p className="text-2xl font-bold text-pine sm:text-3xl">{received}人で
          <strong className="mx-1.5 font-mono text-4xl sm:text-5xl">{result.total.toLocaleString()}</strong>打
        </p>
        {received !== result.count && <p className="mt-3 text-sm text-ink-muted">
          参加{result.count}人のうち{received}人の記録で集計しました。速報と異なる場合があります。
        </p>}
      </> : <p className="font-bold">{past ? "この回は集計できる記録がありませんでした" : "今回は集計できる記録がありません"}</p>}
      {showOutcome && <Outcome previous={past} missedHint={missedHint} attempt={outcome ?? { id: result.id, outcome: "late" }} />}
    </div>}
    {exchange && !!received && <h3 className="mt-5 mb-2 text-sm font-bold">個人番付</h3>}
    {received > 5 && <div className="mb-2 flex flex-wrap items-baseline justify-between gap-1 text-xs sm:text-sm">
      {mine && <p className="font-bold text-pine">
        {myTeam && <><TeamLabel team={myTeam} /> </>}自分は{mine.rank}位・{mine.score.toLocaleString()}点
      </p>}
      <button className="ml-auto cursor-pointer font-bold text-ink-muted underline underline-offset-4"
        aria-expanded={expanded} aria-controls={tableId} onClick={ranking?.toggle ?? (() => setOpen(!open))}>
        {expanded ? "番付をたたむ" : `${received}人の番付を広げる`}
      </button>
    </div>}
    {!!received && <div id={tableId} ref={ranking?.viewport} className={received > 5 && !expanded ? "max-h-60 overflow-y-auto" : ""}>
    <table className="live-ranking w-full text-right text-xs sm:text-sm">
      <thead className="sticky top-0 border-y border-rule-strong bg-paper-sub">
        <tr><th scope="col">順位</th><th scope="col" className="w-full text-left">名前</th><th scope="col">得点</th>
          <th scope="col">正打数</th><th scope="col">正確率</th></tr>
      </thead>
      <tbody>
        {result.rows.map((row, i) => {
          const team = teamOf(row.name);
          return <tr key={i} className={`border-b border-rule ${row.me ? "bg-pine-tint text-pine-dark" : ""}`}>
          <td className="font-mono font-bold">{row.rank}</td>
          <th scope="row" className="text-left font-medium">{team && <TeamLabel team={team} />}<bdi>{row.name}</bdi>
            {row.me && <span className="ml-2 inline-block text-xs font-bold text-pine">自分</span>}
          </th>
          <td className="font-mono font-bold">{row.score.toLocaleString()}</td>
          <td className="font-mono">{row.correctKeys.toLocaleString()}</td>
          <td className="font-mono">{row.accuracy.toFixed(1)}%</td>
        </tr>;
        })}
      </tbody>
    </table>
    {cup && <CupScores round={cup} rows={result.rows} />}
    </div>}
  </section>;
}

function Watch({ game, session, runner }: { game: LiveGame; session: LiveSession; runner?: RunnerNotice }) {
  const { view, attempt, exchangeNotice, status, hidden } = session.snapshot();
  const relay = game.exchange?.mode === "relay";
  const own = attempt?.id === game.id ? attempt : game.receipt ? { id: game.id, outcome: game.receipt } : undefined;
  const involved = game.participant || view?.owner;
  // A player waiting for the word order still needs the normal start cue.
  const watching = involved && !relay && (game.exchange || game.cup) && (!game.canPlay || !!own);
  const [now, setNow] = useState(session.now);
  useEffect(() => {
    if (watching) return;
    const timer = window.setInterval(() => setNow(session.now()), 100);
    return () => window.clearInterval(timer);
  }, [session, watching]);
  const ended = now >= game.endsAt || game.received !== undefined || game.exchange?.collecting || game.cup?.collecting;
  // Regular rooms keep the manager's projector free of personal prompts.
  // A temporary host can also move their directing role during a game.
  const guidePlayer = view?.temporary ? !ended : !view?.owner;
  const guide = game.participant && !game.canPlay && !own &&
    <p className="mt-5 text-sm text-ink-muted">{!view?.temporary ? "参加したタブでのみ打てます。ここでは発表をお待ちください。" :
      game.playingElsewhere ? "打つには、参加したタブに戻ってください。" : "ここでは打鍵を再開できません。結果発表をお待ちください。"}</p>;
  const seconds = Math.ceil((Math.min(game.endsAt, Math.max(now, game.startsAt)) - game.startsAt) / 1000);
  const countdown = Math.ceil((game.startsAt - now) / 1000);
  const awaitingOrder = game.canPlay && !own && countdown > 0;
  const pendingSignal = awaitingOrder && runner;
  useCountdownScrollGuard(awaitingOrder);
  return <section className="live-sheet typing-stage live-stage live-watch text-center" data-long={game.title.length > 14}>
    <div className="live-round-heading">
      <p>{relay ? `第${game.number}区` : game.exchange?.mode === "series" ? `第${game.number}戦` : game.exchange ? "交流戦" : `第${game.number}回`}　{game.title}</p>
      <span>{game.exchange?.team && <TeamLabel team={game.exchange.team} />}{game.count}人</span>
    </div>
    {watching ? status === "online" && !hidden && <RoomMatchClock session={session} game={game} finishCue
      title={game.exchange ? modes[game.exchange.mode] : "打鍵杯"}
      playingLabel={exchangeNotice?.kind === "start" ? "交流戦・対戦中" : "対戦中"}>
      {view?.temporary && guide}
    </RoomMatchClock> : ended ? <div role="status">
      <div className="stage-head" />
      <h2 className="stage-cue text-3xl font-bold text-pine">{relay ? "打鍵リレー" : involved ? "そこまで！" : "練習が終わりました"}</h2>
      <p className="mt-4 text-xl font-bold">{relay ? "現在の区間を確認しています…" : "集計中"}{involved && !game.exchange && !game.cup && `　${game.received ?? 0}人／${game.count}人`}</p>
    </div> : <>
      <div className="stage-head">
        {countdown <= 0 && <h2 className="text-xl font-bold">{exchangeNotice?.kind === "start" ? "交流戦・対戦中" :
          relay ? "打鍵リレー" : game.cup ? "対戦中" : game.exchange ? "交流戦" : "練習中"}</h2>}
      </div>
      <div className="stage-cue">
        {countdown > 0 ? !pendingSignal && <GroupStartCue seconds={countdown} count={game.count} /> :
          <p className="live-timer font-mono text-7xl font-bold leading-none text-pine sm:text-8xl">
            {Math.ceil((game.endsAt - now) / 1000)}<span className="ml-1 text-xl">秒</span>
          </p>}
      </div>
      {involved && !game.exchange && !game.cup && countdown <= 0 && <p className="mt-5 text-lg font-bold"><Total game={game} /></p>}
      <div className="mx-auto mt-7 h-1 max-w-sm bg-rule" aria-hidden>
        <div className="h-full bg-pine" style={{ width: `${100 * (1 - seconds * 1000 / (game.endsAt - game.startsAt))}%` }} />
      </div>
    </>}
    {relay && !game.participant ? <p className="mt-5 text-sm text-ink-muted">打順と接続を確認しています…</p> :
      !involved ? <p className="mt-5 text-sm text-ink-muted">{game.exchange
      ? "このルームの参加受付は終了しました。" : "次の回をお待ちください。"}</p> :
      own ? <Outcome attempt={own} missedHint={view?.temporary?.closed ? "結果発表をお待ちください。" : "次の回をお待ちください。"} /> :
      (!watching || !view?.temporary) && guidePlayer && guide}
  </section>;
}

function useCountdownScrollGuard(waiting: boolean) {
  useEffect(() => {
    if (!waiting) return;
    window.addEventListener("keydown", preventCountdownScroll);
    return () => window.removeEventListener("keydown", preventCountdownScroll);
  }, [waiting]);
}

export function RoundView({ game, session }: { game: LiveGame; session: LiveSession }) {
  const { run, status, exchangeNotice, view, hidden, attempt } = session.snapshot();
  const relay = game.exchange?.mode === "relay";
  const confirmed = status === "online" && !hidden;
  const seat = relay && (confirmed || run?.id === game.id) && game.canPlay && game.participant &&
    !game.receipt && attempt?.id !== game.id && view?.relay?.leg === game.number && roomRunner(view.relay);
  const runner = seat && seat.leg === game.number && seat.startsAt === game.startsAt ? seat : undefined;
  const [playing, setPlaying] = useState(false);
  const onPlaying = useCallback((active: boolean) => {
    session.playing(active);
    setPlaying(active);
  }, [session]);
  // Use the same conservative projection as LiveSession.lock until the
  // order freezes it. This read never reserves a start or enables input.
  const relayStart = useCallback(() => {
    const { run: locked, view } = session.snapshot();
    if (locked?.id === game.id) return locked.startMs;
    // Infinity keeps StartSignal on its waiting message without a countdown.
    const current = view?.relay && roomRunner(view.relay);
    if (current?.leg !== game.number || current.startsAt !== game.startsAt) return Infinity;
    return session.openingStartMs(game.startsAt) ?? Infinity;
  }, [session, game.id, game.number, game.startsAt]);
  // Preview history supplies only the animation origin. A late confirmation
  // can already be inside the countdown when the order is still in transit.
  const sharedSignal = !!runner && (run ? run.id === game.id : session.relayCountdownReady &&
    game.received === undefined && !game.exchange?.collecting && performance.now() < relayStart());
  useCountdownScrollGuard(sharedSignal && !run);
  if (!run && !sharedSignal) return <Watch game={game} session={session} runner={runner} />;
  const title = run?.title ?? game.title;
  const signal = runner && sharedSignal ?
    (seconds: number, cue: ReactNode) => seconds <= 3 || confirmed ?
      <RelaySignal now={session.now} owner={session} runner={runner} seconds={seconds} cue={cue}/> : cue : undefined;
  return <section className="live-sheet typing-stage live-stage" data-long={title.length > 14}
    aria-label={game.cup ? "打鍵杯の打鍵画面" : relay ? "打鍵リレーの打鍵画面" : game.exchange?.mode === "series" ? "3戦マッチの打鍵画面" : game.exchange ? "交流戦の打鍵画面" : "全体練習の打鍵画面"}>
    <div className="live-round-heading">
      <h2 className={status === "online" ? undefined : "sr-only"}>{relay ? `第${game.number}区` : game.exchange?.mode === "series" ? `第${game.number}戦` : game.exchange ? "交流戦" : `第${game.number}回`}　{title}</h2>
      {status === "online" ? <p className="text-pine">{game.cup ? `全${Math.log2(game.cup.size)}回` : game.exchange
        ? <>{game.exchange.team && <TeamLabel team={game.exchange.team} />}{exchangeNotice?.kind === "start" && "・対戦中"}</>
        : <Total game={game} />}</p> :
        <p className="w-full text-center text-sm font-bold text-shu" role="status">
          通信が切れています。そのまま打ち続けてください。
        </p>}
    </div>
    {/* Keep the digit and hint mounted at the prompt's sightline while the
        order arms the game underneath. Only the game can start input. */}
    {sharedSignal && !playing && <div className="pointer-events-none relative h-0">
      <div className="stage-head" />
      <StartSignal startMs={relayStart} count={game.count} renderSignal={signal}/>
    </div>}
    {run && <TypingGame words={run.words} scheduled={run} packTitle={run.title} scheduledPrompt={run.prompt}
      renderSignal={sharedSignal ? null : signal}
      onPlayingChange={relay ? onPlaying : session.playing} onKeyJudged={session.judge}
      onComplete={session.finish} onAbort={session.abort} />}
  </section>;
}
