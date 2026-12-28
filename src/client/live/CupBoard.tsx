import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import type { CupLobby, CupView } from "../../shared/cup";
import type { LiveGame, LiveLobby } from "../../shared/room-live";
import { HostSeat, useTarget } from "./TemporaryName";
import { CupBracket, CupPlaces, DrawList, matchTitle, previousVerdict } from "./cup-bracket";
import type { LiveSession } from "./session";
import "./cup.css";

type BoardProps = { session: LiveSession; cup: CupView; beforeStart?: () => void };
type StartProps = { session: LiveSession; cup: CupLobby; lobby: LiveLobby; disabled: boolean; beforeStart?: () => void };
const time = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function Launch({ lobby, cup, session, disabled, beforeStart }: StartProps) {
  const target = useTarget({ id: lobby.id, revision: cup.revision });
  return <button type="button" className="btn-keycap live-launch mt-3 min-h-11 w-full px-3 py-2 text-sm font-bold"
    disabled={disabled || !lobby.canStart} {...target.bind}
    onClick={() => {
      const { id, revision } = target.consume();
      beforeStart?.();
      void session.cup("start", id, revision);
    }}>
    <Play size={15} fill="currentColor" aria-hidden />
    {lobby.number > 1 && lobby.canStart && lobby.seat === "here" && !lobby.ready && "準備OKの人で"}
    {lobby.number === 1 ? "打鍵杯をスタート" : `第${lobby.number}回をスタート`}
  </button>;
}

export function CupStart(props: StartProps) {
  const { lobby, cup, session } = props;
  const { view, paused, cancellingSeat } = session.snapshot();
  if (lobby.seat === "elsewhere") return view?.owner ? <HostSeat lobby={lobby} session={session} /> : null;
  const missing = cup.size - lobby.count;
  const mine = lobby.roster?.find(row => row.me);
  const index = mine ? cup.slots?.indexOf(mine.name) : undefined;
  const opponent = index !== undefined && index >= 0 ? cup.slots?.[index ^ 1] : undefined;
  const message = cancellingSeat ? "取り消しを確認しています…" :
    paused ? "離席中です。「待機に戻る」を押してください。" :
    missing > 0 ? `あと${missing}人で名簿を確認できます。` :
    (mine && !mine.confirmed) || (view?.owner && !cup.hostConfirmed) ? "下の名簿を確認してください。" :
    view?.temporary?.hostAway ? "主催者の再接続を待っています。" :
    !cup.slots ? "全員の確認が済むと、くじで対戦相手が決まります。" :
    lobby.readyCount < lobby.count ? "全員の準備を待っています。" :
    view?.owner ? "全員の準備が整いました。" : "この画面のまま主催者の合図を待ってください。";
  return <>
    <p className="mb-1 text-xs font-bold text-ink-muted">
      初戦の開始期限　<time className="font-mono">{time.format(lobby.expiresAt)}</time>
    </p>
    <p className="text-sm leading-6" role="status">{message}</p>
    {opponent && <p data-cup-next="" className="mt-2 break-all font-bold text-pine">初戦の相手　<bdi>{opponent}</bdi></p>}
    {view?.owner && <Launch {...props} />}
  </>;
}

function SwitchToPractice({ session, lobby, cup, disabled }: StartProps) {
  const [ask, setAsk] = useState(false);
  const target = useTarget({ id: lobby.id, revision: cup.revision });
  return <div className="mt-4 border-t border-rule pt-3 text-sm">
    {ask ? <div role="group" aria-label="打鍵杯の取りやめ">
      <p className="font-bold">この部屋で全体練習を募集しますか？</p>
      <p className="mt-1 leading-6">打鍵杯には戻せません。全員の申し込みを取り消し、改めて参加を受け付けます。</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="min-h-11 cursor-pointer px-2 font-bold underline" onClick={() => setAsk(false)}>キャンセル</button>
        <button type="button" className="btn-keycap-light min-h-11 px-3 font-bold" disabled={disabled} {...target.bind}
          onClick={() => {
            const { id, revision } = target.consume();
            void session.cup("practice", id, revision);
          }}>打鍵杯を取りやめて募集する</button>
      </div>
    </div> : <button type="button" className="min-h-11 cursor-pointer font-bold text-ink-muted underline underline-offset-4"
      disabled={disabled} onClick={() => setAsk(true)}>全体練習に切り替える</button>}
  </div>;
}

export function CupRoster(props: StartProps) {
  const { lobby, cup, session, disabled } = props;
  const { view } = session.snapshot();
  const target = useTarget({ id: lobby.id, revision: cup.revision });
  const { roster } = lobby;
  if (!roster || (!lobby.seat && !view?.owner)) return null;
  const full = lobby.count === cup.size;
  const mine = roster.find(row => row.me);
  const confirmed = (!view?.owner || cup.hostConfirmed) && (!mine || mine.confirmed);
  return <section className="live-sheet cup-board p-4 sm:px-7 sm:py-5" aria-labelledby="cup-roster">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-lg font-bold" id="cup-roster">打鍵杯の名簿</h2>
      <p className="text-sm font-bold text-pine">{cup.size}人・全{Math.log2(cup.size)}回</p>
    </div>
    {cup.slots && <>
      <h3 className="mt-3 text-sm font-bold">初戦の対戦表</h3>
      <DrawList size={cup.size} draw={{ number: 1, slots: cup.slots }} me={mine?.name} />
    </>}
    <ol className="cup-roster mt-3 text-sm">
      {roster.map(row => <li key={row.name} data-own={row.me}>
        <strong><bdi>{row.name}</bdi>{row.me && <small>自分</small>}</strong>
        <span className="text-xs">{row.ready ? "準備OK" : "準備中"}{full && (row.confirmed ? "・確認済み" : "・未確認")}</span>
        {view?.owner && !row.me && row.seatVersion && <button type="button" key={row.seatVersion}
          aria-label={`${row.name}を待機から外す`} disabled={disabled} className="min-h-11 cursor-pointer text-xs text-ink-muted underline"
          onClick={() => void session.manage("remove", { seatVersion: row.seatVersion })}>外す</button>}
      </li>)}
    </ol>
    <div className="mt-3 text-sm leading-6">
      {!full ? <p>募集人数に達したら、主催者と選手全員で名簿を確認します。</p> : <>
        <p role="status">名簿の確認　選手 {roster.filter(row => row.confirmed).length} / {cup.size}人
          <span className="ml-3 inline-block">主催者 {cup.hostConfirmed ? "確認済み" : "未確認"}</span></p>
        {confirmed && !cup.slots && <p className="font-bold text-pine">名簿を確認しました。</p>}
        {lobby.seat !== "elsewhere" && !confirmed && <button type="button" disabled={disabled} {...target.bind}
          className="btn-keycap mt-2 mb-1 min-h-11 w-full px-4 font-bold sm:w-auto"
          onClick={() => {
            const { id, revision } = target.consume();
            void session.cup("confirm", id, revision);
          }}>名簿を確認</button>}
        <p className="mt-2 text-xs text-ink-muted">名簿が変わると全員の再確認が必要です。同じ顔ぶれではくじを引き直しません。</p>
      </>}
    </div>
    {view?.owner && !full && <SwitchToPractice key={cup.revision} {...props} />}
  </section>;
}

function Reply({ session, lobby, cup, disabled, closed }: StartProps & { closed: boolean }) {
  const [ask, setAsk] = useState(false);
  const { view, paused, joining } = session.snapshot();
  const target = useTarget({ id: lobby.id, revision: cup.revision, version: lobby.seatVersion });
  if (view?.temporary?.hostingElsewhere) return <p>進行中のタブに戻ってください。</p>;
  const mayDecline = !closed && (lobby.seat !== "elsewhere" || view?.owner);
  if (ask && mayDecline) return <div role="group" aria-label="打鍵杯の辞退">
    <p className="font-bold">これ以降の試合を辞退しますか？</p>
    <p>辞退すると順位は付きません。再参加はできませんが、対戦表は引き続き見られます。</p>
    <div className="mt-2 flex flex-wrap items-center justify-center gap-4">
      <button type="button" className="min-h-11 cursor-pointer underline" onClick={() => setAsk(false)}>キャンセル</button>
      <button className="btn-keycap-light min-h-11 px-4 font-bold" type="button" disabled={disabled} {...target.bind}
        onClick={() => {
          const { id, revision, version } = target.consume();
          void session.cup("decline", id, revision, version);
        }}>辞退を確定</button>
    </div>
  </div>;
  return <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
    {joining ? <p role="status">参加を確認しています…</p> :
      lobby.seat === "elsewhere" ? <div>
        <p>別のタブで参加中です。</p>
        <button className="btn-keycap-light mt-2 min-h-11 px-3 font-bold" type="button" disabled={disabled || !lobby.seatVersion}
          {...target.bind} onClick={() => session.transfer(target.consume())}>このタブに移す</button>
      </div> :
      !lobby.seat && closed ? <p role="status">参加状況を確認しています…</p> :
      !lobby.seat ? <button className="btn-keycap min-h-11 px-5 font-bold" type="button" disabled={disabled}
        {...target.bind} onClick={() => session.requestSeat(target.consume().id)}>次も参加する</button> :
      paused ? <button className="btn-keycap min-h-11 px-5 font-bold" type="button" disabled={disabled}
        onClick={session.resume}>待機に戻る</button> :
      <p className="font-bold text-pine" role="status">{lobby.ready ? "準備OK・開始待ち" : "打鍵の準備中…"}</p>}
    {mayDecline && <button className="min-h-11 cursor-pointer text-ink-muted underline underline-offset-4" type="button"
      disabled={disabled} onClick={() => setAsk(true)}>辞退する</button>}
  </div>;
}

function MatchPreview({ cup }: Pick<BoardProps, "cup">) {
  const { current, me } = cup;
  if (!me || !current) return null;
  const mine = current.slots.indexOf(me);
  const previous = previousVerdict(cup.rounds.filter(round => round.slots.includes(me)).at(-1), me);
  if (mine < 0 || current.answers?.[mine] === "declined") return <p className="mt-3 text-sm">
    {previous === "記録なし" ? "有効な記録が残らなかったため、出場を終えました。" : "これ以降の試合は辞退扱いです。"}
    順位は付きません。対戦表と最終結果は引き続き見られます。
  </p>;
  const opponent = current.answers?.[mine ^ 1] === "declined" ? null : current.slots[mine ^ 1];
  return <div data-cup-next="" className="cup-preview">
    <div className="flex flex-wrap items-baseline justify-center gap-x-4 gap-y-1 text-sm">
      {previous && <span className="text-ink-muted">前回　{previous}</span>}
      <strong className="text-pine">{matchTitle(cup.size, current.number, Math.floor(mine / 2))}</strong>
    </div>
    <p className="mt-1 text-lg font-bold sm:text-xl">
      {opponent ? <>対戦相手　<bdi>{opponent}</bdi></> :
        current.answers ? "対戦相手なし" : "今回は不戦です"}
    </p>
    {!opponent && current.answers && <p className="mt-1 text-sm">打鍵はありません。順位を得るには参加して準備を済ませてください。</p>}
  </div>;
}

function Waiting({ session, cup, lobby, beforeStart, closed }: BoardProps & { lobby: LiveLobby; closed: boolean }) {
  const { busy, joining, view, cancellingSeat } = session.snapshot();
  const current = cup.current!;
  const answers = current.answers!;
  const index = cup.me ? current.slots.indexOf(cup.me) : -1;
  const answer = answers[index];
  const disabled = busy || !!joining || !!cancellingSeat || !!view?.temporary?.hostingElsewhere;
  const props = { session, cup: lobby.cup!, lobby, disabled, beforeStart };
  const pending = answers.filter(a => a === "pending").length;
  const preparing = answers.filter(a => a === "preparing").length;
  const ready = answers.filter(a => a === "ready").length;
  const hasPair = answers.some((a, i) => i % 2 === 0 && a === "ready" && answers[i + 1] === "ready");
  return <div className="mt-3 text-center text-sm leading-6">
    {answer && answer !== "declined" && <Reply key={lobby.seatVersion} {...props} closed={closed} />}
    <p className="mt-3 text-ink-muted" role="status">
      準備OK {ready}人　準備中 {preparing}人　未回答 {pending}人
    </p>
    {view?.temporary?.hostAway && <p>主催者の再接続を待っています。返答期限は変わりません。</p>}
    {view?.owner && <div className="mx-auto max-w-sm">
      {lobby.canStart && !hasPair && <p>このまま打つ組がなければ、スタートと同時に結果を発表します。</p>}
      {lobby.canStart && preparing > 0 && <p className="font-bold text-shu">
        開始時点で準備中の人は辞退扱いになります。
        {answer === "preparing" && "あなたも準備中です。出場する場合は「準備OK」を待ってください。"}
      </p>}
      <Launch {...props} />
    </div>}
  </div>;
}

function Clock({ now, game, lobby, replyBy }: { now: number; game?: LiveGame; lobby?: LiveLobby; replyBy?: number }) {
  if (game) {
    if (game.cup?.collecting || now >= game.endsAt) return <p className="font-bold text-pine">集計中</p>;
    const countdown = now < game.startsAt;
    const seconds = Math.ceil(((countdown ? game.startsAt : game.endsAt) - now) / 1000);
    return <p className="font-bold text-pine" role="timer">{countdown ? "開始まで" : "残り"}
      <span className="inline-block"><strong className="mx-1 font-mono text-3xl">{seconds}</strong>秒</span></p>;
  }
  if (!lobby?.cup || !replyBy) return null;
  const end = Math.min(replyBy, lobby.expiresAt);
  return <p className="font-bold text-pine" role="timer">
    {now >= end ? "返答締切" : <>{end < replyBy ? "開始期限まで" : "返答期限まで"}
      <span className="inline-block"><strong className="mx-1 font-mono text-3xl">
        {Math.min(lobby.cup.replySeconds, Math.ceil((end - now) / 1000))}
      </strong>秒</span></>}
  </p>;
}

function Caption({ session, notice }: { session: LiveSession; notice: NonNullable<CupView["notice"]> }) {
  const [tick, setTick] = useState(session.now);
  const now = Math.max(tick, session.now());
  const boundary = now < notice.at ? notice.at : notice.expiresAt;
  useEffect(() => {
    if (tick >= notice.expiresAt) return;
    const timer = window.setTimeout(() => setTick(boundary), Math.max(0, boundary - session.now()));
    return () => window.clearTimeout(timer);
  }, [session, tick, boundary, notice.expiresAt]);
  if (notice.output !== "common" || now < notice.at || now >= notice.expiresAt) return null;
  return <p className="mt-2 text-center text-sm font-bold text-pine" role="status">{notice.text}</p>;
}

function CupStage({ session, cup, beforeStart }: BoardProps) {
  const { view } = session.snapshot();
  const round = view?.round;
  const lobby = round?.kind === "lobby" ? round : undefined;
  const game = round?.kind === "game" ? round : undefined;
  const { current, notice } = cup;
  const [timeNow, setTimeNow] = useState(session.now);
  const active = !!current;
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setTimeNow(previous => Math.max(previous, session.now())), 200);
    return () => window.clearInterval(timer);
  }, [session, active]);
  const now = current?.replyClosed && current.replyBy ? Math.max(timeNow, current.replyBy) : timeNow;
  return <>
    {current && <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-lg font-bold">第{current.number}回
          <span className="ml-2 inline-block text-sm text-ink-muted">全{Math.log2(cup.size)}回</span>
        </h2>
        <Clock now={now} game={game} lobby={lobby} replyBy={current.replyBy} />
      </div>
      <MatchPreview cup={cup} />
      {lobby?.cup && current.answers && <Waiting session={session} cup={cup} lobby={lobby} beforeStart={beforeStart}
        closed={now >= Math.min(current.replyBy ?? Infinity, lobby.expiresAt)} />}
      {lobby && current.replyBy && <p className="mt-4 text-xs leading-5 text-ink-muted">
        返答期限　<time className="font-mono">{time.format(current.replyBy)}</time>　開始期限　<time className="font-mono">{time.format(lobby.expiresAt)}</time>
        <span className="block">返答期限に未回答か準備中の人、開始時に準備が整っていない人は辞退扱いです。</span>
      </p>}
    </>}
    {!game && notice && <Caption key={notice.id} session={session} notice={notice} />}
  </>;
}

export function CupBoard(props: BoardProps) {
  const { session, cup } = props;
  const { view, status, hidden, run } = session.snapshot();
  if (view?.cup !== cup || (!view.owner && !cup.me) || status !== "online" || hidden || run) return null;
  const phase = view.round ? view.round.id + view.round.kind : "end";
  return <section className="live-sheet cup-board p-4 sm:px-7 sm:py-5" aria-label="打鍵杯の進行"
    data-cup-announced={cup.rounds.length}>
    {cup.cancelled ? <div role="status">
      <h2 className="text-lg font-bold">開始期限を過ぎたため、打鍵杯は中止になりました。</h2>
      <p>最終順位はありません。</p>
    </div> : <>
      {cup.ranks && <CupPlaces cup={cup} />}
      <CupStage key={phase} {...props} />
    </>}
    <CupBracket key={phase} cup={cup} />
  </section>;
}
