import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check, Copy, Keyboard } from "lucide-react";
import type { RoomPublicInfo } from "../../shared/types";
import { UsageNotice } from "../components/UsageNotice";
import { useRegistrationClicks } from "../lib/usage";
import { api, ApiError } from "../lib/api";
import { copyToClipboard } from "../lib/clipboard";
import { Link } from "../lib/router";
import { Entry, Lobby, Recruit, waitingAtBoard } from "./Lobby";
import { History } from "./History";
import { FinishRoom, Registration, temporaryFallback } from "./TemporaryRoom";
import { Outcome, Results, RoundView } from "./RoundView";
import { LiveSession } from "./session";
import "./live.css";

const roomTime = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function Invite({ path }: { path: string }) {
  const [copied, setCopied] = useState<boolean>();
  const url = location.origin + path;
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(undefined), 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return <div>
    <button type="button" className="btn-keycap-light px-3 py-2 text-xs font-bold sm:text-sm"
      onClick={async () => setCopied(await copyToClipboard(url))}>
      {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
      {copied ? "コピーしました" : "招待URLをコピー"}
    </button>
    {copied === false && <label className="mt-3 block text-xs">こちらをコピーしてください
      <input aria-label="全体練習の招待URL" readOnly value={url} className="mt-1 block border border-rule bg-paper-white px-2 py-1"
        onFocus={e => e.currentTarget.select()} /></label>}
  </div>;
}

export default function RoomLivePage({ slug, ownerName, temporary = false, signedIn = false }: {
  slug: string; ownerName?: string; temporary?: boolean; signedIn?: boolean | null;
}) {
  const clicked = useRegistrationClicks();
  const [session] = useState(() => new LiveSession(slug, temporary));
  const [room, setRoom] = useState<RoomPublicInfo>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const { status, view, run, result, issue, attempt, previous, hidden } = useSyncExternalStore(session.subscribe, session.snapshot);
  const record = attempt?.score !== undefined ? attempt : previous;
  const round = view?.round;
  const staged = round?.kind === "game" || (round?.kind === "lobby" && waitingAtBoard(round, !!view?.owner));
  // The roster can arrive before the word order. Keep the previous results
  // below the board while this tab is waiting for its own run to be armed.
  const joining = round?.kind === "lobby" ? round.seat === "here" : !!round?.canPlay;
  const resultsFirst = !staged || (!!result && !joining);
  const page = useRef<HTMLDivElement>(null);
  const hostStart = useRef<{ id: string; top: number } | null>(null);
  function rememberBoard() {
    const board = page.current?.querySelector(".live-stage");
    hostStart.current = !joining && board && round ? { id: round.id, top: board.getBoundingClientRect().top } : null;
  }
  // Returning players may have scrolled down to the previous results or the
  // warm-up field. Don't reset scroll if the board is already in view.
  useLayoutEffect(() => {
    const start = round?.kind === "game" && hostStart.current?.id === round.id ? hostStart.current : null;
    if (!start && (resultsFirst || (!joining && !view?.owner))) return;
    const root = page.current;
    const board = root?.querySelector(".live-stage");
    if (!root || !board) return;
    const box = board.getBoundingClientRect();
    const navbar = root.closest("main")?.previousElementSibling;
    const top = Math.max(0, navbar?.getBoundingClientRect().bottom ?? 0);
    // Hosts running a rematch without playing can start below a previous
    // ranking. Restore the visible board without retaining expired results.
    if (start) {
      hostStart.current = null;
      const delta = start.top - box.top;
      const cue = board.querySelector(".stage-cue")?.getBoundingClientRect();
      const banner = root.querySelector("header");
      if (banner && cue && cue.top + delta >= top && cue.bottom + delta <= window.innerHeight) {
        // On a tall screen there may be too little scroll available to
        // compensate for the removed table. Reserve only the visible gap.
        const gap = Math.max(0, delta - Math.max(0, window.scrollY - top));
        if (gap) banner.style.paddingBottom = `clamp(0px, 100svh - ${cue.bottom}px, ${gap}px)`;
        // Removing the lobby controls can also clamp an existing scroll.
        if (delta < 0) root.style.marginBottom = `${-delta}px`;
        if (gap !== delta) window.scrollBy({ top: gap - delta, behavior: "instant" });
        return () => {
          banner.style.paddingBottom = "";
          root.style.marginBottom = "";
        };
      }
    }
    if (box.top < top || box.bottom > window.innerHeight) {
      board.scrollIntoView?.({ block: box.height > window.innerHeight - top ? "start" : "nearest", behavior: "instant" });
    }
  }, [resultsFirst, joining, view?.owner, round?.kind, round?.id, run?.id]);
  const recruiting = view?.owner && !round && !view.reopening ? view.version : 0;
  // Fetch entry details after the ticket response. A delayed 401 must not
  // open a form using a snapshot from before the room was deleted.
  const needsRoom = !temporary && (status === "entry" || status === "online");
  useEffect(session.mount, [session]);
  useEffect(() => {
    if (!needsRoom || (room && !recruiting)) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && session.snapshot().status === status;
    const timer = window.setTimeout(() => {
      if (current() && !room) setError("ルームを読み込めませんでした。通信を確認してやり直してください。");
      controller.abort();
    }, 8000);
    setError("");
    void api.getRoomPublic(slug, controller.signal).then(({ room: info }) => {
      if (!info) throw new Error("missing room details");
      if (current()) setRoom(info);
    }).catch(err => {
      if (!current()) return;
      if (err instanceof ApiError && err.status === 404) session.markMissing();
      else if (!room) setError(err instanceof ApiError ? err.message : "ルームを読み込めませんでした。");
    }).finally(() => window.clearTimeout(timer));
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [slug, recruiting, reload, needsRoom, status, session]);

  const away = status === "unsupported" || status === "unavailable" || status === "retrying" || status === "reconnecting" ||
    status === "crowded" || status === "tabs" || status === "host-active" || (temporary && !!view && status === "connecting");
  const gone = status === "deleted" || status === "missing";
  const signedOut = status === "signed-out";
  const fallback = temporary ? temporaryFallback : "通常のルームでも練習できます。";
  const showResults = !!view && !hidden && status === "online" && !run && round?.kind !== "game";
  const showHistory = showResults && (!temporary || !!view.temporary?.hasHistory);
  // The live snapshot already supplies the lobby, game and results. A
  // failure to load the room name or pack list must not hide them.
  const memberIdle = !temporary && status === "online" && view && !view.owner && !round;
  const roomError = needsRoom && !room && !round && !memberIdle && error;
  const retry = <button className="ml-2 cursor-pointer underline" onClick={() => {
    setError("");
    setRoom(undefined);
    setReload(n => n + 1);
    session.reconnect();
  }}>再読み込み</button>;
  const link = "text-xs font-bold text-ink-muted hover:text-pine hover:underline";
  const details = <>
    {view?.temporary && round?.kind !== "game" && <>
      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm leading-6 text-ink-muted">
          {view.owner && round && "リンクを知っている人は誰でも参加できます。"}
          {round?.kind === "lobby" && <>
            {!view.owner && "スタートは"}
            {roomTime.format(round.expiresAt)}
            {view.owner ? "までにスタートしてください。" : "まで。"}
          </>}
          一時ルームの終了予定は{roomTime.format(view.temporary.closesAt ?? view.temporary.expiresAt)}です。
          {round?.kind === "lobby" && "残り2分を切って開始すると、その開始から2分後まで延長します。"}
          一時ルームが終了すると全員の成績が消えます。
        </p>
      </div>
      {!session.canReload && <p role="alert" className="mt-2 text-sm text-shu">このブラウザでは、再読み込みすると参加情報や主催者の権限が失われます。</p>}
    </>}
    {!temporary && !result && round?.kind !== "game" && !gone &&
      <p className="mt-3 text-sm leading-6 text-ink-muted">管理者の合図で、みんなで同じお題を60秒間打ちます。</p>}
  </>;
  const previousResults = <>
    {result && !run && !hidden && <div className="my-6">
      <Results key={result.id} result={result} attempt={previous?.id === result.id ? previous : attempt} temporary={temporary} />
      {result.saveHistory && <p className="mt-2 text-sm font-bold text-pine">全体練習の履歴に保存しました。</p>}
    </div>}
    {record && record.id !== result?.id && record.id !== round?.id &&
      <div className="mb-5"><Outcome attempt={record} previous /></div>}
  </>;
  return <div ref={page} className="live-page mx-auto max-w-4xl px-4 py-6 text-ink sm:px-6 sm:py-8">
    <header className={staged ? "live-stage-banner" : "mb-6"} inert={!!run}>
      <div className={`flex flex-wrap justify-between gap-2 ${temporary && view?.owner ? "min-h-11 items-center" : "items-baseline"}`}>
        <Link className={link} to={gone || temporary ? "/" : `/r/${slug}`}>{gone || temporary ? "← トップへ" : "← 通常のルームに戻る"}</Link>
        {view?.owner && room && <Link className={link} to={`/dashboard/rooms/${room.id}`}>ルームの管理へ</Link>}
        {view?.temporary && view.owner && showResults && <FinishRoom key={round?.id} session={session} />}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          {room && !gone && <p className="mb-1 break-all text-sm font-bold text-pine">{room.name}</p>}
          {temporary && <p className="mb-1 text-sm font-bold text-pine">一時ルーム{view?.owner && " · 主催者"}</p>}
          <h1 className="flex items-center gap-2.5 text-3xl font-bold"><Keyboard size={32} strokeWidth={1.7} aria-hidden />全体練習</h1>
        </div>
        {view?.owner && (!temporary || (round && status === "online" && !hidden)) &&
          <div className={round?.kind === "game" ? "invisible" : ""}>
            <Invite path={temporary ? `/live/${slug}` : `/r/${slug}/live`} />
          </div>}
      </div>
      {!staged && details}
    </header>
    {temporary && (gone || signedOut) ? <>
      <section className="live-sheet px-6 py-10 text-center">
        <h2 className="text-xl font-bold" role="status">この一時ルームは終了しました</h2>
        <p className="mt-2 text-sm text-ink-muted">このURLでは参加や成績の確認はできません。</p>
        <Link to="/live" className="btn-keycap mt-6 px-5 py-3 text-sm font-bold">新しく一時ルームを作る</Link>
      </section>
      <Registration signedIn={signedIn} onRegister={() => clicked("ended")} />
    </> : gone || signedOut ? <p role="alert" className="text-sm text-shu">
      {status === "deleted" ? "このルームは削除されました。" : status === "missing" ? "ルームが見つかりません。" :
        "ログインが終了したため、全体練習の接続を閉じました。右上に「ログアウト」が表示されている場合は、もう一度ログアウトしてください。"}
      {status !== "deleted" && retry}
    </p> : <>
      {roomError && <p role="alert" className="text-sm text-shu">{roomError}{retry}</p>}
      {!run && away && <p className="mb-4 border-l-2 border-shu bg-shu-tint px-4 py-3 text-sm" role="status">
        {status === "unsupported" ? "リアルタイム通信（WebSocket）を利用できません。" + fallback :
          status === "host-active" ? "別のタブで進行中なら、元のタブで続けてください。進行中のタブがなければ、「接続し直す」で再開できます。" :
          status === "tabs" ? "タブの上限に達しました。このルームを開いているほかのタブを閉じてください。自動で再接続します。" :
          status === "crowded" ? "接続が混み合っています。少し待って自動で再接続します。" :
          status === "unavailable" ? "接続に時間がかかっています。自動で再試行しています。" + fallback :
          status === "retrying" ? "ルームに接続できませんでした。自動で再試行しています。" :
          "通信が切れました。再接続しています…"}
        {status !== "unsupported" &&
          <button type="button" className="ml-2 cursor-pointer font-bold underline" onClick={session.reconnectFromButton}>接続し直す</button>}
      </p>}
      {issue && !run && (!staged || round?.kind !== "lobby" || status !== "online" || hidden) &&
        <p role="alert" className="mb-4 border-l-2 border-shu bg-shu-tint px-4 py-3 text-sm text-shu">{issue}</p>}
      {!away && !memberIdle && !roomError && !round && !result && (!temporary || !view) && (!room || (!view && status !== "entry")) &&
        <p role="status" className="my-10 text-center text-sm text-ink-muted">接続中…</p>}
      {room && status === "entry" && <Entry room={room} session={session} />}
      {resultsFirst && previousResults}
      {round?.kind === "game" && <RoundView key={round.id} game={round} session={session} />}
      {(room || memberIdle) && view && !round && (view.reopening ?
        <p role="status" className="text-center text-sm text-ink-muted">次の募集を準備中…</p> :
        <Recruit room={room} session={session} />)}
      {round?.kind === "lobby" && <Lobby key={temporary ? round.number : round.id} lobby={round} session={session}
        ownerName={ownerName} beforeStart={rememberBoard} />}
      {!resultsFirst && previousResults}
      {staged && round?.kind === "lobby" && details}
      {view?.temporary && !round && !away && hidden && <p role="status" className="text-center text-sm text-ink-muted">
        ルームの状態を確認しています…
      </p>}
      {view?.temporary && !round && !away && !hidden && <section className="live-sheet p-5">
        <p className="font-bold">今回の募集は終了しました。{showHistory && "一時ルームが終了するまで履歴を見られます。"}</p>
      </section>}
      {showHistory && view?.temporary?.best !== undefined && <p className="mt-5 text-sm font-bold text-pine">
        このルームでの自己ベスト　<span className="font-mono text-lg">{view.temporary.best.toLocaleString()}</span>点
      </p>}
      {view && <History key={String(view.owner)} session={session} temporary={temporary} visible={showHistory} />}
      {showResults && temporary && (view.temporary?.hasHistory || !round) && <Registration signedIn={signedIn} onRegister={() => clicked("result")} />}
    </>}
    {!run && <UsageNotice page={temporary ? "invitation" : "room"} />}
  </div>;
}
