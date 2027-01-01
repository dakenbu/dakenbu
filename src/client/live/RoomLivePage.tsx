import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Keyboard } from "lucide-react";
import { lobbyCapacity } from "./exchange";
import type { RoomPublicInfo } from "../../shared/types";
import { UsageNotice } from "../components/UsageNotice";
import { useRegistrationClicks } from "../lib/usage";
import { api, ApiError } from "../lib/api";
import { Link, navigate } from "../lib/router";
import { CheckRoom, StepBar } from "./EntrySteps";
import { HostInvitation, Invite } from "./Invitation";
import { capacityNotice, reasons, stepCount, TemporaryName } from "./TemporaryName";
import { Entry, Lobby, Recruit, waitingAtBoard } from "./Lobby";
import { History } from "./History";
import { HostPhraseControl } from "./HostPhraseControl";
import { FinishRoom, Registration, temporaryFallback } from "./TemporaryRoom";
import { Outcome, Results, RoundView } from "./RoundView";
import { CupBoard } from "./CupBoard";
import { SeriesBoard } from "./SeriesBoard";
import { WaitingNotice } from "./RelayNotice";
import { listenForDismissals, roomRunner } from "./relay-notice";
import { FixedRelayBoard } from "./FixedRelayBoard";
import { RelayBoard } from "./RelayBoard";
import { LiveSession } from "./session";
import "./live.css";

const roomTime = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export default function RoomLivePage({ slug, ownerName, temporary = false, signedIn = false }: {
  slug: string; ownerName?: string; temporary?: boolean; signedIn?: boolean | null;
}) {
  const clicked = useRegistrationClicks();
  const [session] = useState(() => new LiveSession(slug, temporary));
  useLayoutEffect(() => temporary ? listenForDismissals(session, true) : undefined, [session, temporary]);
  const [room, setRoom] = useState<RoomPublicInfo>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const { status, view, run, result, issue, joinIssue, cancellingSeat, attempt, previous, hidden, checkDelayed,
    missedStart, missedExchange, missedCup, fixedCancelled, exchangeNotice, relayBoard, moved, joining: pending, busy } = useSyncExternalStore(session.subscribe, session.snapshot);
  const record = attempt?.score !== undefined ? attempt : previous;
  const round = run?.relayGame ?? view?.round;
  const relay = view?.relay;
  const fixed = view?.fixedRelay;
  const fixedActive = fixed?.me?.phase === "active";
  const cup = view?.cup;
  const series = view?.series;
  const seriesMode = round?.exchange?.mode === "series";
  // Roster details are removed while a page is being revalidated. Never
  // let that turn an intermission back into an open recruitment.
  const fixedRoster = !!cup || !!series || (!!round && (round.cup || seriesMode) && (round.kind === "game" || round.number > 1));
  const matchBoard = fixedRoster && (round?.kind !== "game" || !round.participant);
  const [playAlong, setPlayAlong] = useState(false);
  const hostLobby = temporary && !fixedRoster && !!view?.owner && round?.kind === "lobby" && !round.seat;
  const steps = view?.owner ? (round?.kind === "lobby" && round.seat === "here" ? 1 : 3) : stepCount(session);
  // Before the first snapshot, only a verified invitation tells us the step.
  // Afterwards remember the open form, never its contents. Zero means the
  // person has already finished or dismissed it on this page.
  const verifiedEntry = temporary && !session.hasHostKey && session.entryRoute !== "link";
  const [lastEntry, setLastEntry] = useState<number>();
  const unfinished = lastEntry ?? (verifiedEntry ? steps : 0);
  // An offered rematch should survive disconnection without implying
  // the director has begun a new application when closing the room.
  const [offeredRematch, setOfferedRematch] = useState(false);
  const hostRematch = hostLobby && !!view.nickname && (hidden || status !== "online"
    ? offeredRematch : !!result?.participant && result.packId === round.packId);
  const [fullRematch, setFullRematch] = useState<string>();
  useLayoutEffect(() => {
    // Keep the last confirmed capacity through an interruption. A
    // different pack or round must not inherit the opening notice.
    if (!hostRematch || pending) setFullRematch(undefined);
    else if (!hidden && status === "online" && round.count >= lobbyCapacity(round)) setFullRematch(round.id);
  }, [hostRematch, pending, hidden, status, round]);
  // An unfinished host application gets the same final-round notice as a
  // guest, alongside the director's live board.
  const hostEntry = temporary && !!view?.owner && playAlong && round && !relay && !fixedRoster && !hostRematch &&
    (round.kind === "lobby" ? !round.seat : !round.participant);
  const expiredHostSeat = hostLobby && (view.temporary?.seatNotice === "expired" || view.temporary?.seatNotice === "disconnected");
  const hadExpiredSeat = useRef(false);
  useLayoutEffect(() => {
    // A loss can outlive the rematch controls. Changing packs or expiring
    // standings must not turn that same loss into a new application.
    if (round?.kind === "lobby" && round.seat) setPlayAlong(false);
    else if (expiredHostSeat && !hadExpiredSeat.current && !hostRematch) setPlayAlong(true);
    hadExpiredSeat.current = expiredHostSeat;
  }, [round?.kind, round?.kind === "lobby" && round.seat, expiredHostSeat, hostRematch]);
  // Keep the same form mounted across full/available, pack changes, lost
  // connections and other people's games, including during IME composition.
  const nameStep = temporary && !!view && !view.owner && !relay && !fixedRoster && round &&
    (round.kind === "game" ? !round.participant : !round.seat || view.temporary?.hostingElsewhere);
  const staged = !nameStep && !matchBoard && (round?.kind === "game" || (round?.kind === "lobby" && waitingAtBoard(round, !!view?.owner)));
  useLayoutEffect(() => {
    if (!temporary) return;
    setOfferedRematch(hostRematch);
    if (view?.temporary?.hostingElsewhere) setLastEntry(0);
    else if (nameStep) setLastEntry(steps);
    else if (hostEntry || (hostRematch && pending)) setLastEntry(1);
    else if (round) setLastEntry(0);
    else if (view?.temporary) {
      // History can coexist with a new application. Only infer the step
      // when the page first opens after recruitment has already closed.
      const returning = view.owner || view.nickname || view.temporary.hasHistory;
      setLastEntry(previous => previous ?? (returning ? 0 : steps));
    } else if (status === "entry") setLastEntry(undefined);
  }, [temporary, nameStep, hostEntry, hostRematch, pending, round, view, status, steps]);
  // The roster can arrive before the word order. Keep the previous results
  // below the board while this tab is waiting for its own run to be armed.
  const joining = round?.kind === "lobby" ? round.seat === "here" : !!round?.canPlay;
  const otherSeat = round?.kind === "lobby" && round.seat === "elsewhere";
  const guestHeading = otherSeat
    ? (moved ? "別のタブで待機中" : "待機中の席があります")
    : "待機を受け付けました";
  const resultsFirst = !fixedRoster && (!staged || (!!result && !joining));
  const page = useRef<HTMLDivElement>(null);
  const hostStart = useRef<{ id: string; top: number } | null>(null);
  function rememberBoard() {
    const board = page.current?.querySelector(".live-stage");
    hostStart.current = !joining && board && round && !round.cup && !seriesMode ? { id: round.id, top: board.getBoundingClientRect().top } : null;
  }
  // An announcement may replace a long invitation, the typing surface or
  // a previous score sheet. Show the new decision once, not on every reply.
  const announcedPhase = useRef<string | undefined>(undefined);
  const matchPhase = matchBoard && (cup || series) && !run && !hidden && status === "online"
    ? (round ? round.id + round.kind : "end") : undefined;
  useLayoutEffect(() => {
    // A tab returning to the same result must not interrupt reading the score sheet.
    if (!matchPhase || announcedPhase.current === matchPhase) return;
    const board = page.current?.querySelector(".cup-board, [data-series-announced]");
    if (!board) return;
    announcedPhase.current = matchPhase;
    const { top } = board.getBoundingClientRect();
    const inset = parseFloat(getComputedStyle(board).scrollMarginTop) || 0;
    if (top < inset || top > window.innerHeight / 2) {
      board.scrollIntoView?.({ block: "start", behavior: "instant" });
    }
  }, [matchPhase]);
  // Returning players may have scrolled down to the previous results or the
  // warm-up field. Don't reset scroll if the board is already in view.
  useLayoutEffect(() => {
    const start = round?.kind === "game" && hostStart.current?.id === round.id ? hostStart.current : null;
    // The first thing a non-playing host needs to see is the invitation.
    if (temporary && !joining && view?.owner && round?.kind === "lobby") return;
    if (!start && (resultsFirst || (!joining && !view?.owner && !relay))) return;
    const root = page.current;
    const board = root?.querySelector(".live-stage");
    if (!root || !board) return;
    const box = board.getBoundingClientRect();
    const navbar = root.closest("main")?.previousElementSibling;
    const top = Math.max(0, navbar?.getBoundingClientRect().bottom ?? 0);
    // Submitting a long form can leave its completion message under
    // the sticky navbar. Show it with the board when both fit. Keep
    // the board in place from this point through the countdown.
    if (temporary && round?.kind === "lobby" && joining) {
      const steps = root.querySelector("header .live-steps")?.getBoundingClientRect();
      const inset = Math.max(top, parseFloat(getComputedStyle(board).scrollMarginTop) || 0) + 8;
      if (steps?.height && steps.top < inset && box.bottom - steps.top <= window.innerHeight - inset) {
        window.scrollBy({ top: steps.top - inset, behavior: "instant" });
        return;
      }
    }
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
    // After a host has scrolled back to the invitation, preserve the visible
    // title through the countdown if the cue and a full guide row already fit.
    if (temporary && view?.owner && joining && round?.kind === "game" && box.top >= top) {
      const cue = board.querySelector(".stage-cue");
      if (cue) {
        const guideHeight = parseFloat(getComputedStyle(cue).scrollMarginBottom);
        if (cue.getBoundingClientRect().bottom + guideHeight <= window.innerHeight) return;
      }
    }
    if (box.top < top || box.bottom > window.innerHeight) {
      board.scrollIntoView?.({ block: box.height > window.innerHeight - top ? "start" : "nearest", behavior: "instant" });
    }
  }, [resultsFirst, joining, view?.owner, round?.kind, round?.id, run?.id, temporary, relay?.id]);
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
  const editingName = useRef(false);
  const endNotice = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    // No round remains to render the inline notice in TemporaryName.
    // Only replace focus when the nickname field itself disappeared.
    if (nameStep || hostEntry || !editingName.current) return;
    if (document.activeElement === document.body) endNotice.current?.focus();
    if (round || endNotice.current) editingName.current = false;
  }, [nameStep, hostEntry, round, gone, hidden, away]);
  // A verified number or passphrase already determines the last step,
  // even when the first socket state is slow. A fresh invitation URL
  // alone does not yet tell us whether the room needs a passphrase.
  const checkedEntry = verifiedEntry && !view && status === "connecting";
  const seatHint = away || hidden ? "接続を確認中" : pending ? "移動を確認中" :
    busy ? "操作を確認中" : "このタブに移せます";
  const signedOut = status === "signed-out";
  const fallback = temporary ? temporaryFallback : "通常のルームでも練習できます。";
  const confirmed = !!view && !hidden && status === "online" && !run && !fixedActive;
  const nextRunner = relay && confirmed && session.canShowWaitingNotice && roomRunner(relay);
  const showResults = confirmed && round?.kind !== "game" && (!fixed || (!!fixed.result && session.fixedClockReady));
  // At capacity the name form gives its own notice, and a disconnected
  // participant cannot act on instructions for the last known lobby.
  const showIssue = nameStep
    ? status === "online" && !hidden && round?.kind === "lobby" && round.count < lobbyCapacity(round) &&
      (!issue?.includes("満員") || !!round.exchange)
    : !staged || round?.kind !== "lobby" || status !== "online" || hidden;
  const applicationError = hostEntry && joinIssue && !showIssue && round.kind === "lobby" && round.count < lobbyCapacity(round)
    ? issue : undefined;
  // During the last game, keep earlier results available to spectators and
  // anyone whose turn here is over. A delayed order must still hide them.
  const watchingFinal = confirmed && !!view.temporary?.closed && round?.kind === "game" &&
    (!round.canPlay || attempt?.id === round.id);
  const showHistory = (relay ? confirmed && !!relayBoard : showResults || watchingFinal) &&
    (!temporary || !!view?.temporary?.hasHistory);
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
          {round?.kind === "lobby" && <>
            {!view.owner && "スタートは"}
            {roomTime.format(round.expiresAt)}
            {view.owner ? "までにスタートしてください。" : "まで。"}
            {!fixedRoster && (round.exchange || round.cup) && "開始期限を過ぎると不成立となり、この部屋は終了します。試合を始めた場合、"}
            {series && "期限を過ぎた場合は中止です。"}
          </>}
          一時ルームの終了予定は{roomTime.format(view.temporary.closesAt ?? view.temporary.expiresAt)}です。
          {round?.kind === "lobby" && (round.exchange?.wordsPerLeg
            ? "競技締切から2分後までは、必要に応じて終了予定を延長します。"
            : round.exchange?.mode === "relay"
            ? "アンカーの開始時に残り2分を切っていれば、その開始から2分後まで延長します。"
            : "残り2分を切って開始すると、その開始から2分後まで延長します。")}
          {(cup || series || result?.exchange || relay) && "結果発表後に主催者との通信が2分間途絶えると、予定より早く終了することがあります。"}
          一時ルームが終了すると全員の成績が消えます。
        </p>
      </div>
      {!session.canReload && <p role="alert" className="mt-2 text-sm text-shu">このブラウザでは、再読み込みすると参加情報や主催者の権限が失われます。</p>}
    </>}
    {!temporary && !result && round?.kind !== "game" && !gone &&
      <p className="mt-3 text-sm leading-6 text-ink-muted">管理者の合図で、みんなで同じお題を60秒間打ちます。</p>}
  </>;
  const cupRound = cup?.rounds.find(round => round.number === result?.number);
  const previousResults = <>
    {result && !run && !hidden && (!cup || (confirmed && cupRound)) && <div className="my-6">
      <Results key={result.id} result={result} attempt={previous?.id === result.id ? previous : attempt} temporary={temporary} cup={cupRound}
        announce={exchangeNotice?.kind === "result"} />
      {result.saveHistory && <p className="mt-2 text-sm font-bold text-pine">全体練習の履歴に保存しました。</p>}
    </div>}
    {record && record.id !== result?.id && record.id !== round?.id &&
      <div className="mb-5"><Outcome attempt={record} previous /></div>}
  </>;
  return <div ref={page} className={`live-page mx-auto px-4 py-6 text-ink sm:px-6 sm:py-8 ${temporary && (nameStep || !view) && !result ? "max-w-xl" : "max-w-4xl"}`}>
    <header className={staged || fixedActive ? "live-stage-banner" : "mb-6"} inert={!!run || fixedActive}
      data-multi-relay={(relay?.teamCount ?? 2) > 2 || undefined}>
      <div className={`flex flex-wrap justify-between gap-2 ${temporary && view?.owner ? "min-h-11 items-center" : "items-baseline"}`}>
        {temporary && view && !gone ? <div>
          <Link className={link} to="/live">← 全体練習に戻る</Link>
          {(pending || cancellingSeat) && <p className="text-sm text-ink-muted" role="status">画面を離れると、待機が取り消されていない場合があります。</p>}
        </div> :
          <Link className={link} to={gone || temporary ? "/" : `/r/${slug}`}>{gone || temporary ? "← トップへ" : "← 通常のルームに戻る"}</Link>}
        {view?.owner && room && <Link className={link} to={`/dashboard/rooms/${room.id}`}>ルームの管理へ</Link>}
        {view?.temporary && view.owner && (showResults || (fixed && confirmed)) && <FinishRoom key={round?.id} session={session} />}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          {room && !gone && <p className="mb-1 break-all text-sm font-bold text-pine">{room.name}</p>}
          {temporary && <p className="mb-1 text-sm font-bold text-pine">一時ルーム{view?.owner && " · 主催者"}</p>}
          <h1 className="flex items-center gap-2.5 text-3xl font-bold"><Keyboard size={32} strokeWidth={1.7} aria-hidden />
            {fixed || round?.exchange?.wordsPerLeg ? "固定題数リレー" : cup || round?.cup ? "打鍵杯" : series || seriesMode ? "3戦マッチ" : relay || round?.exchange?.mode === "relay" ? "打鍵リレー" : round?.exchange || result?.exchange ? "交流戦" : "全体練習"}</h1>
        </div>
        {view?.owner && !temporary && <div className={round?.kind === "game" ? "invisible" : ""}>
          <Invite path={`/r/${slug}/live`} />
        </div>}
        {hostLobby && status === "online" && !hidden && !hostEntry && !hostRematch &&
          <button type="button" className="btn-scissor-light text-xs sm:text-sm"
            disabled={busy || !!pending || round.count >= lobbyCapacity(round)}
            onClick={() => setPlayAlong(true)}><span className="px-3 py-2">自分も打つ</span></button>}
      </div>
      {!fixedRoster && view?.owner && view.temporary && round && <HostInvitation slug={slug} code={view.temporary.code}
        linkFirst={session.linkFirst} reserve={round.kind === "game" || status !== "online" || !!hidden} />}
      {!fixedRoster && view?.owner && view.temporary?.code && round && session.phrase &&
        <HostPhraseControl phrase={session.phrase} reserve={round.kind === "game" || status !== "online" || !!hidden} />}
      {temporary && !fixedRoster && (staged || otherSeat && !nameStep) && !hostEntry &&
      <section className={`mt-3 ${round?.kind === "game" ? "invisible" : ""}`}>
        {hostRematch ? <StepBar total={1} done={0} label="再戦" hint={pending ? "受付を確認中" :
          hidden || status !== "online" ? "接続を確認中" : round.count >= lobbyCapacity(round) ? "空き待ち" : "参加の確認"} /> :
        <StepBar done={steps} total={steps} reserve={round?.kind === "game"}
          label={view?.owner && !joining && !otherSeat ? "招待できます" : guestHeading}
          hint={otherSeat ? seatHint : undefined} />}
      </section>}
      {hostLobby && !hostEntry && <div className="text-sm [&>p:first-child]:mt-2" role="status">
        {status === "online" && !hidden && <>
          {!hostRematch && view.nickname && <p className="break-all font-bold">登録名　<bdi>{view.nickname}</bdi></p>}
          {view.temporary?.seatNotice && <p>{reasons[view.temporary.seatNotice]}</p>}
          {round.count >= lobbyCapacity(round) ? <p>{capacityNotice(issue)}進行は続けられます。</p> :
            hostRematch && fullRematch === round.id && !pending && !busy && <p>空きが出ました。「次も参加する」を押せます。</p>}
        </>}
      </div>}
      {!staged && !nameStep && !matchBoard && !fixedActive && details}
    </header>
    {temporary && unfinished > 0 && !round && (checkedEntry || gone || away || !!view) && <div className="mb-5">
      <StepBar done={unfinished - 1} total={unfinished} label="参加の確認"
        hint={gone ? "ルーム終了" : checkedEntry || away ? "接続を確認中" : "受付終了"} />
    </div>}
    {temporary && (gone || signedOut) ? <>
      <section className="live-sheet px-6 py-10 text-center">
        <h2 ref={endNotice} tabIndex={-1} className="text-xl font-bold" role="status">この一時ルームは終了しました</h2>
        {fixedCancelled && <p className="mt-2 text-sm">固定題数リレーは結果の確定前に中止されました。</p>}
        {missedStart && <p className="mt-2 text-sm">{missedCup ? "初戦の開始期限を過ぎたため、打鍵杯は不成立です。" : missedExchange
          ? "開始期限に間に合わなかったため、交流戦は不成立です。" : "開始されないまま受付を終了しました。"}</p>}
        <p className="mt-2 text-sm text-ink-muted">この招待リンクは使えません。</p>
        <Link to="/live" className="btn-keycap mt-6 px-5 py-3 text-sm font-bold">全体練習に戻る</Link>
      </section>
      <Registration signedIn={signedIn} onRegister={() => clicked("ended")} />
    </> : signedOut ? <p role="alert" className="text-sm text-shu">
      ログインが終了したため、全体練習の接続を閉じました。
      {signedIn ? "右上の「ログアウト」を押し、トップからログインし直してください。" :
        <a href="/login" className="ml-2 inline-flex min-h-11 items-center font-bold text-pine underline">ログインし直す</a>}
    </p> : gone ? <p role="alert" className="text-sm text-shu">
      {status === "deleted" ? "このルームは削除されました。" : "ルームが見つかりません。"}
      {status !== "deleted" && retry}
    </p> : <div className={temporary && staged ? "live-board-area" : undefined}>
      {roomError && <p role="alert" className="text-sm text-shu">{roomError}{retry}</p>}
      {temporary && !run && !away && hidden && checkDelayed && <p className="mb-4 text-sm text-shu" role="status">
        状況の確認に時間がかかっています。
        <button type="button" className="ml-2 cursor-pointer font-bold underline" onClick={session.reconnect}>接続し直す</button>
      </p>}
      {!run && away && <p className="mb-4 border-l-2 border-shu bg-shu-tint px-4 py-3 text-sm" role="status">
        {status === "unsupported" ? "リアルタイム通信（WebSocket）を利用できません。" + fallback :
          status === "host-active" ? "別のタブで進行中なら、元のタブで続けてください。進行中のタブがなければ、「接続し直す」で再開できます。" :
          status === "tabs" ? "タブの上限に達しました。このルームを開いているほかのタブを閉じてください。自動で再接続します。" :
          status === "crowded" ? "接続が混み合っています。少し待って自動で再接続します。" :
          status === "unavailable" ? "接続に時間がかかっています。自動で再試行しています。" + fallback :
          status === "retrying" ? "ルームに接続できませんでした。自動で再試行しています。" :
          "通信が切れました。再接続しています…"}
        {status !== "unsupported" &&
          <button type="button" className="ml-2 cursor-pointer font-bold underline" onClick={session.reconnectFromButton}>
            {pending ? "もう一度確認する" : "接続し直す"}
          </button>}
      </p>}
      {temporary && (away || checkedEntry) && !view && <Link className="btn-keycap-light mb-4 min-h-11 px-4 font-bold" to="/live">全体練習に戻る</Link>}
      {issue && !run && showIssue &&
        <p role="alert" className="mb-4 border-l-2 border-shu bg-shu-tint px-4 py-3 text-sm text-shu">{issue}</p>}
      {!away && !memberIdle && !roomError && !round && !result && (!temporary || (!view && status !== "entry")) && (!room || (!view && status !== "entry")) &&
        <p role="status" className="my-10 text-center text-sm text-ink-muted">{temporary ? "状況を確認しています…" : "接続中…"}</p>}
      {temporary && status === "entry" && <CheckRoom invitation={session.invitation} back={() => navigate("/live")} />}
      {room && status === "entry" && <Entry room={room} session={session} />}
      {resultsFirst && previousResults}
      {(nameStep || hostEntry) && view &&
        <TemporaryName view={view} session={session} editing={editingName} stopPlaying={() => setPlayAlong(false)} applicationError={applicationError} />}
      {fixed && <FixedRelayBoard match={fixed} session={session} />}
      {nextRunner && relay && nextRunner.leg === relay.leg + 1 &&
        <WaitingNotice owner={session} runner={nextRunner} now={session.now}/>}
      {matchBoard ? confirmed && (series ? <SeriesBoard series={series} session={session} beforeStart={rememberBoard} /> :
        cup && <CupBoard cup={cup} session={session} beforeStart={rememberBoard} />) :
        relay && relayBoard && confirmed ? <RelayBoard relay={relay} board={relayBoard} session={session} /> :
        !nameStep && round?.kind === "game" && <RoundView key={round.id} game={round} session={session} />}
      {(room || memberIdle) && view && !round && (view.reopening ?
        <p role="status" className="text-center text-sm text-ink-muted">次の募集を準備中…</p> :
        <Recruit room={room} session={session} />)}
      {!fixedRoster && !nameStep && round?.kind === "lobby" && <Lobby key={temporary ? round.number : round.id} lobby={round} session={session}
        ownerName={ownerName} beforeStart={rememberBoard} issue={applicationError ? undefined : issue} />}
      {matchBoard && confirmed && details}
      {!resultsFirst && !series && previousResults}
      {(nameStep || staged) && round?.kind === "lobby" && details}
      {temporary && !view?.owner && !run && !fixed && (nameStep || status === "entry" || (view && !round)) && <details className="mt-5 text-sm text-ink-muted">
        <summary className="cursor-pointer font-bold">主催者の方へ</summary>
        <p className="mt-2 leading-6">進行中のタブに戻ってください。元のタブでも進行できない場合は、新しい部屋を作ってください。</p>
      </details>}
      {view?.temporary && !round && !fixed && !away && hidden && <p role="status" className="text-center text-sm text-ink-muted">
        ルームの状態を確認しています…
      </p>}
      {view?.temporary && !round && !fixed && !away && !hidden && <section className="live-sheet p-5">
        <h2 ref={endNotice} tabIndex={-1} role="status" className="font-bold">
          {series ? (series.cancelled ? "3戦マッチは中止になりました。" : "3戦マッチは終了しました。") :
            cup ? (cup.cancelled ? "打鍵杯は中止になりました。" : "打鍵杯は終了しました。") : relay ? "打鍵リレーは終了しました。" : result?.exchange ? "交流戦は終了しました。" : missedStart ? "開始されないまま受付を終了しました。" : "今回の募集は終了しました。"}
          {showHistory ? "一時ルームが終了するまで" + (relay || cup || series ? "個人得点表" : "履歴") + "を見られます。" : "このルームの参加受付は終了しました。"}
        </h2>
        <Link to="/live" className="mt-4 inline-block text-sm font-bold text-pine underline">全体練習に戻る</Link>
      </section>}
      {showHistory && !cup && !series && !relay && !result?.exchange && view?.temporary?.best !== undefined && <p className="mt-5 text-sm font-bold text-pine">
        このルームでの自己ベスト　<span className="font-mono text-lg">{view.temporary.best.toLocaleString()}</span>点
      </p>}
      {view && <History key={String(view.owner)} session={session} temporary={temporary} visible={showHistory} />}
      {showResults && temporary && ((!series && view.temporary?.hasHistory) || !round) && <Registration signedIn={signedIn} onRegister={() => clicked("result")} />}
    </div>}
    {!run && !fixedActive && <UsageNotice page={temporary ? "invitation" : "room"} />}
  </div>;
}
