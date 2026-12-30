import { useState, type FormEvent } from "react";
import { Check, Keyboard, Play } from "lucide-react";
import { LIVE_CAPACITY, type LiveLobby } from "../../shared/room-live";
import type { RoomPublicInfo } from "../../shared/types";
import { readStoredMember } from "../lib/room-member";
import { PresetSelect } from "./TemporaryRoom";
import { HostPresence, HostSeat, useTarget } from "./TemporaryName";
import { CupRoster, CupStart } from "./CupBoard";
import { ExchangeRoster, ExchangeStart } from "./ExchangeBoard";
import { lobbyCapacity, modes } from "./exchange";
import type { LiveSession } from "./session";

const field = "mt-1.5 block w-full border border-rule-strong bg-paper px-3 py-2.5 text-sm text-ink";
const submit = "btn-keycap w-full px-4 py-2.5 text-sm font-bold";
const notice = "開始の合図で自動的に始まります。名前と準備状況は待機中の人と管理者に、練習後の番付は参加者と管理者に表示します。週間・歴代の番付には載らず、チャットにも通知されません。";
const recording = (number: number) => `第${number}回の名前と成績は、ルームを削除するまで全体練習の履歴に残ります。見られるのはその回の参加者と管理者だけです。`;

export function Entry({ room, session }: { room: RoomPublicInfo; session: LiveSession }) {
  const { busy } = session.snapshot();
  function enter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void session.enter(String(fields.get("nickname")).trim(), fields.get("passcode")?.toString().trim());
  }
  return <form className="live-sheet mx-auto max-w-md p-6 sm:p-8" onSubmit={enter}>
    <h2 className="text-xl font-bold">ルームに入室</h2>
    <p className="mt-2 text-sm leading-6 text-ink-muted">アカウント登録は不要です。入室後に今回の練習に参加するか選べます。</p>
    <label className="mt-5 block text-sm font-bold">ニックネーム
      <input className={field} name="nickname" autoComplete="nickname" defaultValue={readStoredMember(room.slug)?.nickname}
        required maxLength={24} pattern=".*\S.*" placeholder="例　田中（B4）" />
    </label>
    {room.hasPasscode && <label className="mt-4 block text-sm font-bold">合言葉
      <input className={field} type="password" name="passcode" autoComplete="off" required maxLength={32} />
    </label>}
    <button disabled={busy} className={`${submit} mt-6`}>{busy ? "入室中…" : "入室する"}</button>
  </form>;
}

export function Recruit({ room, session }: { room?: RoomPublicInfo; session: LiveSession }) {
  const { view, busy, status } = session.snapshot();
  const packs = room?.packs.filter(p => p.isActive && p.wordCount) ?? [];
  const [selected, setSelected] = useState("");
  const [saveHistory, setSaveHistory] = useState(false);
  const id = packs.find(p => p.id === selected)?.id ?? packs[0]?.id;
  if (!view?.owner) return <section className="live-sheet px-5 py-12 text-center" role="status">
    <h2 className="text-xl font-bold">今は募集していません</h2>
    <p className="mt-3 text-sm leading-6 text-ink-muted">管理者が募集を始めると、ここから参加できます。</p>
  </section>;
  return <section className="live-sheet p-6 sm:p-8">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-xl font-bold">参加者を募集する</h2>
      <span className="text-sm font-bold text-pine">2〜{LIVE_CAPACITY}人・60秒</span>
    </div>
    <p className="mt-2 text-sm leading-6 text-ink-muted">問題集を選んで募集を始め、招待URLを共有してください。管理者も一緒に打てます。</p>
    {view.result && <p className="mt-3 text-sm font-bold leading-6" role="status">
      次の募集を自動で開けなかったため、ここからは新しい募集です。
      {view.result.saveHistory && !saveHistory && "前回の成績は保存しました。今回も残すには、もう一度下の項目にチェックを入れてください。"}
    </p>}
    <label className="mt-5 flex cursor-pointer items-start gap-2.5 bg-paper-sub px-4 py-3 text-sm">
      <input className="mt-1 size-4 shrink-0 accent-pine" type="checkbox" checked={saveHistory} disabled={busy}
        onChange={event => setSaveHistory(event.target.checked)} aria-describedby="live-save-hint" />
      <span><strong>全体練習の成績を保存する</strong>
        <span id="live-save-hint" className="mt-1 block text-xs leading-5 text-ink-muted">
          再戦も含め、ルームを削除するまで各回の番付を残します。見られるのはその回の参加者と管理者だけです。週間・歴代の番付、番付API、チャット通知には使いません。
        </span>
      </span>
    </label>
    <div className="mt-5 flex flex-wrap items-end gap-4">
      <label className="min-w-0 grow basis-56 text-sm font-bold">問題集
        <select className={field} value={id ?? ""} disabled={!id || busy} onChange={e => setSelected(e.target.value)}>
          {packs.map(p => <option key={p.id} value={p.id}>{p.title}（{p.wordCount}問）</option>)}
        </select>
      </label>
      <button className="btn-keycap mb-1 px-6 py-2.5 text-sm font-bold" disabled={!id || busy || status !== "online"}
        onClick={() => void session.manage("create", { packId: id, saveHistory })}>募集を始める</button>
    </div>
    <p className="mt-4 text-xs leading-5 text-ink-muted">{id ? "募集は10分間です。スタートを押すまで練習は始まりません。" : "公開中の問題集がありません。"}</p>
  </section>;
}

function Participate({ lobby, session, ownerName }: { lobby: LiveLobby; session: LiveSession; ownerName?: string }) {
  const { paused, status, view, busy, issue, joining, cancellingSeat } = session.snapshot();
  const disabled = busy || !!joining || status !== "online";
  const [test, setTest] = useState("");
  const target = useTarget({ id: lobby.id, version: lobby.seatVersion });
  if (lobby.seat === "here") return <div>
    <div role="status" className="font-bold text-pine">
      {cancellingSeat ? "待機の取り消しを確認しています…" : paused ? "離席中" : lobby.ready ?
        lobby.exchange || lobby.cup ? "打鍵の準備OK" : "準備OK・開始待ち" : "準備中"}
    </div>
    {cancellingSeat ? null : paused ? <>
      <p className="mt-2 text-sm">離席したまま30秒たつと、待機を取り消します。</p>
      <button className={`${submit} mt-4`} disabled={disabled} onClick={session.resume}>待機に戻る</button>
    </> : lobby.ready ? <>
      {!lobby.exchange && !lobby.cup && <p className="mt-1 text-sm leading-6">この画面のまま合図を待ってください。</p>}
      <label className="mt-4 block text-xs text-ink-muted">
        <span className="flex items-center gap-1.5"><Keyboard size={16} aria-hidden />試し打ち（記録されません）</span>
        <input className={`${field} font-mono`} value={test} onChange={e => setTest(e.target.value)} maxLength={80}
          autoCapitalize="off" spellCheck={false} autoComplete="off" placeholder="abc" />
      </label>
      {/[^\x20-\x7e]/.test(test) && <p className="mt-1 text-xs text-shu" role="status">半角英数に切り替えてください。</p>}
    </> : <p className="mt-1 text-sm">{lobby.exchange?.wordsPerLeg
      ? "入力欄を準備し、時計を合わせています。" : "お題を読み込み、時計を合わせています。"}{issue &&
      <button className="ml-1 cursor-pointer underline" onClick={session.reconnect}>やり直す</button>}</p>}
    <button type="button" className="mt-4 cursor-pointer text-xs font-bold text-ink-muted underline underline-offset-4"
      disabled={cancellingSeat} onClick={session.leave}>待機をやめる</button>
    {view?.temporary && <p className="mt-1 text-xs leading-5 text-ink-muted">{lobby.exchange?.mode === "relay"
      ? "試合開始後は打順を変更できません。"
      : "開始が決まった後、打鍵終了までに取り消しが届くと棄権になります。"}</p>}
  </div>;
  if (view?.temporary && lobby.seat === "elsewhere" && view.owner) return null;
  if (lobby.seat === "elsewhere") return <div>
    <p className="font-bold" role="status">{session.snapshot().moved ? "別のタブへ移しました。" :
      view?.temporary ? "前の画面か別のタブに席が残っています。" : "別のタブで参加中"}</p>
    <p className="mt-1 text-sm text-ink-muted">{view?.temporary ? "ここで続けるには「このタブに移す」を押してください。" :
      "参加したタブに戻るか、こちらに移してください。"}</p>
    <button className="btn-keycap-light mt-4 w-full py-2.5 text-sm font-bold"
      {...target.bind}
      onClick={() => view?.temporary ? session.transfer(target.consume()) : session.join()}
      disabled={disabled}>このタブに移す</button>
  </div>;
  if (view?.temporary) return null;
  if (lobby.count >= LIVE_CAPACITY) return <div role="status">
    <p className="font-bold">今回は満員です</p>
    <p className="mt-2 text-sm text-ink-muted">空きが出るか、次の募集が始まるまでお待ちください。</p>
  </div>;
  return <form onSubmit={event => {
    event.preventDefault();
    if (view?.nickname) session.join();
    else void session.enter(String(new FormData(event.currentTarget).get("nickname")).trim(), undefined, lobby.id);
  }}>
    {view?.nickname ? <h3 className="break-all font-bold">{view.nickname} さん</h3> :
      <label className="block text-sm font-bold">{view?.owner ? "自分も打つときのニックネーム" : "ニックネーム"}
        <input className={field} name="nickname" autoComplete="off" defaultValue={ownerName?.slice(0, 24)} required maxLength={24} pattern=".*\S.*" />
      </label>}
    <p id="live-notice" className="mt-2 text-[13px] leading-6 text-ink-muted">
      {notice}
      {lobby.saveHistory && <strong className="mt-1 block text-pine">{recording(lobby.number)}</strong>}
    </p>
    <button className={`${view?.owner ? "btn-keycap-light" : "btn-keycap"} mt-4 w-full px-4 py-2.5 text-sm font-bold`}
      disabled={disabled} aria-describedby="live-notice">参加して待機</button>
  </form>;
}

export function waitingAtBoard(lobby: LiveLobby, owner: boolean) {
  return lobby.seat === "here" || owner;
}

export function Lobby({ lobby, session, ownerName, beforeStart, issue }: {
  lobby: LiveLobby; session: LiveSession; ownerName?: string; beforeStart?: () => void; issue?: string;
}) {
  const { view, status, busy, paused, hidden, cancellingSeat, joining } = session.snapshot();
  const target = useTarget(lobby.id);
  if (status !== "online" || hidden) return <section className="live-sheet px-5 py-6 sm:px-7">
    <h2 className="break-all text-lg font-bold">第{lobby.number}回　{lobby.title}</h2>
    <p className="mt-2 text-sm" role="status">{joining ? "待機できたか確認しています…" : status === "online" ? "ルームの状態を確認しています…" :
      "接続が戻るまで、待機人数や準備状況を確認できません。"}</p>
    {lobby.seat === "here" && <>
      {paused && <p className="mt-2 text-sm">離席中です。接続が戻ったら「待機に戻る」を押してください。</p>}
      <button type="button" onClick={session.leave} disabled={busy}
        className="mt-4 cursor-pointer text-xs font-bold underline">待機をやめる</button>
    </>}
  </section>;
  const result = view?.result?.packId === lobby.packId && !session.snapshot().hidden ? view.result : undefined;
  const waiting = lobby.count - lobby.readyCount;
  const disable = busy || !!joining;
  const rematch = result?.participant && view?.nickname && !lobby.seat && (!!view.temporary || lobby.count < LIVE_CAPACITY);
  const staged = waitingAtBoard(lobby, !!view?.owner);
  const { exchange, cup } = lobby;
  const manage = view?.owner && (!view.temporary || !lobby.count);
  const otherSeat = !!view?.temporary && !!view.owner && lobby.seat === "elsewhere";
  const hasActions = !otherSeat && (manage || (!rematch && (!view?.temporary || lobby.seat)));
  const start = <>
    {otherSeat ? <HostSeat session={session} lobby={lobby} /> : <p className="mb-3 min-h-12 text-sm leading-6 sm:min-h-6" role="status">
      {cancellingSeat ? "自分の待機を取り消せたか確認してからスタートできます。" :
        lobby.readyCount < 2 ? "準備OKが2人そろうと始められます。" :
        !lobby.canStart ? "自分の準備を終えるか、待機を取り消してください。" :
        waiting ? `今始めると、準備中の${waiting}人は今回の練習に参加できません。` :
        `${lobby.readyCount}人の準備ができました。`}
    </p>}
    <button type="button" className={submit + " live-launch" + (otherSeat ? " mt-3" : "")} disabled={otherSeat || !lobby.canStart || disable || cancellingSeat}
      onClick={() => { beforeStart?.(); void session.manage("start"); }}>
      <Play size={15} fill="currentColor" aria-hidden />準備OKの人でスタート
    </button>
  </>;
  const readiness = view?.temporary && view.owner ? <HostPresence lobby={lobby} session={session} /> :
    <p className="text-sm font-bold text-pine" role="status">準備OK {lobby.readyCount}人／{lobby.count}人</p>;
  const details = <span className="text-sm font-bold">
    {!view?.temporary && <span className="mr-3 text-xs text-pine">{lobby.saveHistory ? "履歴に保存" : "履歴なし"}</span>}
    {exchange?.wordsPerLeg ? `1人${exchange.wordsPerLeg}題` : exchange?.mode === "relay" ? "1人60秒" : "60秒"}{exchange?.mode === "series" && "×3戦"}・待機 {lobby.count}{(cup || exchange) && ` / ${lobbyCapacity(lobby)}`}人
  </span>;
  const again = rematch &&
    <button type="button" className="btn-keycap mb-1 px-5 py-2.5 text-sm font-bold" disabled={disable || lobby.count >= LIVE_CAPACITY}
      {...target.bind}
      aria-describedby="live-again" onClick={() => view.temporary ? session.requestSeat(target.consume()) : session.join()}>
      {view.temporary && joining ? "確認中…" : "次も参加する"}</button>;
  return <>
    {staged && <section className="live-sheet typing-stage live-stage" data-long={lobby.title.length > 14}
      aria-label={cup ? "打鍵杯の開始待ち" : exchange ? "交流戦の開始待ち" : "全体練習の開始待ち"}>
      <div className="live-round-heading">
        <span>{cup ? "打鍵杯　初戦" : exchange?.wordsPerLeg ? "固定題数リレー" : exchange ? modes[exchange.mode] : `${result ? "次の募集" : "募集中"}　第${lobby.number}回`}</span>
        {details}
      </div>
      <div className="stage-head live-readiness">
        {readiness}
        {issue && !(view?.temporary && lobby.count >= lobbyCapacity(lobby) && issue.includes("満員")) &&
          <p role="alert" className="text-center text-sm text-shu">{issue}</p>}
      </div>
      <div className="stage-cue"><h2 className="stage-title" data-long={lobby.title.length > 24}>{lobby.title}</h2></div>
      <div className="mx-auto max-w-xs text-center">
        {cup ? <CupStart session={session} lobby={lobby} cup={cup} beforeStart={beforeStart}
          disabled={disable || !!cancellingSeat} /> : exchange ? <ExchangeStart session={session} lobby={lobby} exchange={exchange} beforeStart={beforeStart}
          disabled={disable || !!cancellingSeat} /> : view?.owner ? start : <p className="text-sm leading-6 text-ink-muted">
          {cancellingSeat ? "取り消しの結果が届くまで、この画面のままお待ちください。" :
            view?.temporary?.hostAway ? "主催者の再接続を待っています。" : paused ? "離席中です。待機に戻ると参加できます。" :
            lobby.ready ? "人数の表示後、3秒のカウントダウンが始まります。" : "開始の準備をしています…"}
        </p>}
      </div>
    </section>}
    {cup || exchange ? <div className="mt-4">
      {lobby.roster && cup && <CupRoster session={session} lobby={lobby} cup={cup} disabled={disable || !!cancellingSeat} />}
      {lobby.roster && exchange && <ExchangeRoster session={session} lobby={lobby} exchange={exchange} disabled={disable || !!cancellingSeat} />}
      {lobby.seat && !otherSeat && <section className="mx-auto mt-4 max-w-lg px-2">
        <Participate session={session} lobby={lobby} />
      </section>}
    </div> : <section className={staged ? "mt-4" : "live-sheet"}>
      {!staged && <header className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-7">
        <h2 className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-lg font-bold">
          <span className="text-sm text-pine">{result ? "次の募集" : "募集中"}　第{lobby.number}回</span>
          <span className="break-all">{lobby.title}</span>
        </h2>
          <div className="flex flex-wrap items-center gap-3 text-sm font-bold">{details}{again}</div>
      </header>}
      {staged && again && <div className="px-5 pb-3 pt-2 sm:px-7">{again}</div>}
      {rematch && <p id="live-again" className="px-5 pb-4 text-xs leading-5 text-ink-muted sm:px-7">
        {view.temporary && <span className="mb-1 block break-all text-sm font-bold text-ink">登録名　<bdi>{view.nickname}</bdi></span>}
        {view?.temporary ? "次の回の成績も一時ルームが終了するまで見られます。" : lobby.saveHistory ? recording(lobby.number) :
          `${result.saveHistory ? "新しく募集した" : ""}第${lobby.number}回の番付は履歴に残りません。`}
        参加すると、{view?.temporary ? "主催者" : "管理者"}の合図で自動的に始まります。
      </p>}
      {(!rematch || lobby.roster) && <div className="border-t border-rule">
        <div className={lobby.roster && hasActions ? "grid md:grid-cols-[minmax(0,1fr)_20rem]" : "mx-auto max-w-lg"}>
          {lobby.roster && <div className={`min-w-0 border-rule px-5 py-5 sm:px-7${hasActions ? " border-b md:border-r md:border-b-0" : ""}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-1">
              <h3 className="font-bold">みんなの準備</h3>
              {!staged && readiness}
            </div>
            {lobby.count === 0 && <p className="mt-5 text-sm leading-6 text-ink-muted">
              参加者を待っています。{!view?.temporary && "招待URLを共有してください。"}進行だけをする場合は、参加の操作は不要です。
            </p>}
            <ul className="mt-3 max-h-80 divide-y divide-rule overflow-y-auto">
              {lobby.roster.map((s, i) => <li key={s.seatVersion ?? i} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <span className="min-w-0 break-all font-medium">{s.name}{s.me && <small className="ml-2 font-bold text-pine">自分</small>}</span>
                <div className="flex shrink-0 items-center gap-3">
                  {s.ready ? <span className="flex items-center gap-1 font-bold text-pine">
                    <Check size={16} aria-hidden />準備OK
                  </span> : <span className="text-ink-muted">準備中</span>}
                  {view?.temporary && view.owner && (!s.me || lobby.seat === "elsewhere") && s.seatVersion && <button type="button"
                    aria-label={s.me ? "自分の待機を取り消す" : `${s.name}を待機から外す`}
                    disabled={disable} className="cursor-pointer text-xs text-ink-muted underline"
                    onClick={() => void session.manage("remove", { seatVersion: s.seatVersion })}>外す</button>}
                </div>
              </li>)}
            </ul>
          </div>}
          {hasActions && <div className="min-w-0 px-5 py-5 sm:px-7">
            {manage && <div className={rematch || (view.temporary && !lobby.seat) ? "" : "mb-5 border-b border-rule pb-5"}>
              {view.temporary ?
                <PresetSelect selected={lobby.packId} disabled={disable} choose={packId => void session.manage("pack", { packId })} /> :
                <button type="button" className="block w-full cursor-pointer text-xs text-ink-muted underline underline-offset-4"
                  disabled={disable} onClick={() => void session.manage("close")}>募集を閉じる</button>}
            </div>}
            {!rematch && <Participate session={session} lobby={lobby} ownerName={ownerName} />}
          </div>}
        </div>
      </div>}
    </section>}
  </>;
}
