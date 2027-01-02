import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { AuthUser } from "../../shared/types";
import type { Control, LiveCommand, LiveReply, LiveScope, TournamentView } from "../../shared/tournament/live";
import { enabledForTournament, type TournamentDetail, type TournamentMatch, type TournamentSummary } from "../../shared/tournament";
import { Link } from "../lib/router";
import { type Disconnect } from "./connection";
import { Director } from "./Director";
import { description, matchFields, MatchForm, OpenForm, TournamentForm } from "./forms";
import { availableActions, type MatchAddition, type MatchDraft, type MatchEdits, matchFor, matchStatus, movePending, rematch, useCreation, useManagement } from "./management";
import { Alert, buttons, Deadlines, formatJst, Key, link, listPath, LoginInNewTab, panel, useNow } from "./parts";
import { GameStage } from "./GameStage";
import { PlayerArea } from "./PlayerArea";
import { Results } from "./Results";
import { pruneSeats, sameRoom, SeatAccess } from "./seat-access";
import { disconnectReason } from "./transport";
import { useOperation } from "./use-operation";
import { type Identity, useTournamentSession } from "./use-session";

type OrganizerProps = { user: AuthUser | null | undefined; signOutRevision?: number; tournamentId?: string };
type OwnerProps = { creation: ReturnType<typeof useCreation>; edits: React.RefObject<MatchEdits>; identity: Identity; tournamentId?: string; seat?: SeatAccess; currentSeat: () => SeatAccess | undefined; setSeat: (seat?: SeatAccess) => void; leave: (text: string) => void };
type Data = ReturnType<typeof useManagement>;
type DirectorState = {control: Control; replaced?: true};

export function TournamentOrganizerPage({ user, signOutRevision, tournamentId }: OrganizerProps) {
  const identity = useTournamentSession(true, user === null ? null : user?.id, signOutRevision);
  useEffect(() => pruneSeats(), []);
  const [savedSeat, saveSeat] = useState(() => tournamentId ? SeatAccess.restore(Date.now(), tournamentId) : undefined);
  // The seat can be granted between a close request and its reply, even
  // before React commits the next render.
  const latestSeat = useRef(savedSeat);
  const currentSeat = useCallback(() => latestSeat.current, []);
  const setSeat = useCallback((next?: SeatAccess) => {
    latestSeat.current = next;
    saveSeat(next);
  }, []);
  const [restoration, setRestoration] = useState(0);
  // An unanswered application has a stored proof but no SeatAccess here yet.
  const lastOwner = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (identity.session?.userId) lastOwner.current = identity.session.userId;
  }, [identity.session]);
  // Logout may have unmounted the operation before its lookup replied.
  // Only a newly verified login may resume that unanswered application.
  useLayoutEffect(() => {
    if (!identity.ownerKey || !tournamentId || latestSeat.current) return;
    const pending = SeatAccess.restore(Date.now(), tournamentId);
    if (pending?.applicantId && pending.applicantId === lastOwner.current) setSeat(pending);
  }, [identity.ownerKey, tournamentId, setSeat]);
  // A socket reconnect keeps the turn. A history return must use the
  // same stored proof and server checks as a reload, even mid-application.
  useLayoutEffect(() => {
    if (!tournamentId) return;
    const hide = () => {
      const seat = latestSeat.current;
      seat?.turn.clear();
      seat?.signedOut();
    };
    const show = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      const restored = SeatAccess.restore(Date.now(), tournamentId, lastOwner.current);
      setSeat(restored);
      // PlayerArea owns local seat state even when React batches both events.
      if (restored) setRestoration(n => n + 1);
    };
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
    };
  }, [setSeat, tournamentId]);
  const [notice, setNotice] = useState("");
  const leave = useCallback((text: string) => { setSeat(undefined); setNotice(text); }, [setSeat]);
  const { session, failed, check } = identity;
  const creation = useCreation(identity, !tournamentId);
  // Keep only an unsent edit or the need to check its result across a login outage.
  const edits = useRef<MatchEdits>({});
  useLayoutEffect(() => { edits.current = {}; }, [identity.creator, tournamentId]);
  useLayoutEffect(() => { edits.current.adding = undefined; }, [identity.ownerKey]);
  const pendingElsewhere = savedSeat?.applicantId &&
    (savedSeat.applicantId !== session?.userId || savedSeat.scope?.tournamentId !== tournamentId);
  const seat = identity.mismatch || pendingElsewhere ? undefined : savedSeat;
  const login = session ?? identity.continuing;
  // PlayerArea can renew the seat without rendering this parent. Check
  // the current binding when GameStage receives the fresh room sync.
  const isBlocked = () => !seat?.seat || !login?.userId || !seat.validSession(login);
  return <div key={restoration} className="mx-auto flex max-w-5xl flex-col gap-5 px-5 py-9 text-sm leading-relaxed wrap-anywhere sm:px-6">
    <div className="flex flex-wrap items-center justify-between gap-x-5 border-b-2 border-pine pb-3">
      <h1 className="text-2xl font-bold">{tournamentId ? "大会の運営" : "大会一覧"}</h1>
      <Link className={link} to={tournamentId ? listPath : "/dashboard"}>
        {tournamentId ? "大会一覧へ" : "管理画面へ"}
      </Link>
    </div>
    {savedSeat && <GameStage turn={savedSeat.turn} isBlocked={isBlocked}/>}
    {identity.mismatch ? <div className={panel}>
      <p>{failed ? "ログインを確認できません。" : "ログイン中のアカウントを確認しています。"}</p>
      <Key onClick={() => void check()}>もう一度確認</Key>
    </div> : !session && (!seat || identity.continuing) && (failed ?
      <div className={panel}><p>ログインを確認できません。</p><Key onClick={() => void check()}>もう一度確認</Key></div> :
      <p role="status">ログインを確認しています。</p>)}
    {session && !session.userId && !seat && <div className={panel}>
      <p>大会を運営するにはログインが必要です。</p>
      <LoginInNewTab onConfirm={() => void check()}/>
    </div>}
    {!tournamentId && session?.userId && creation.notice && <p role="status">{creation.notice}</p>}
    {identity.ownerKey && <DirectorAccess creation={creation} edits={edits} key={identity.ownerKey + ":" + creation.revision} identity={identity} tournamentId={tournamentId} seat={seat} currentSeat={currentSeat} leave={leave}
      setSeat={next => { setNotice(""); setSeat(next); }}/>}
    {notice && <p role="status">{notice}</p>}
    {!identity.ownerKey && seat && <PlayerArea access={seat} organizer={identity} onEnd={leave}/>}
  </div>;
}

// Commands and credentials also carry proofs. Keep only the room identity.
function roomScope({tournamentId, matchId, generation}: LiveScope): LiveScope {
  return {tournamentId, matchId, generation};
}

// Mounted only for one verified user and login. A transient authentication
// outage unmounts the management data, connection and actions, but not a
// separate player connection. Logout or a changed login destroys both.
function DirectorAccess(props: OwnerProps) {
  const [phase, setPhase] = useState<TournamentView["phase"]>();
  const [director, setDirector] = useState<DirectorState>();
  const control = director?.control;
  const [closed, setClosed] = useState<LiveScope>();
  const recordClosed = useCallback((room: LiveScope) => setClosed(roomScope(room)), []);
  const [relayShown, showRelay] = useState(false);
  const [shownResult, showResult] = useState<string>();
  const [shownRevision, showRoster] = useState<number>();
  const login = props.identity.session;
  const operation = useOperation(() => {
    if (login) props.identity.invalidateLogin(login);
  });
  const applying = useRef<LiveScope | undefined>(undefined);
  const application = {...operation, recover: props.setSeat, run: useCallback<typeof operation.run>((request, success, rejected, ...callbacks) => {
    if (request.action !== "apply") return operation.run(request, success, rejected, ...callbacks);
    const room = roomScope(request);
    applying.current = room;
    return operation.run(request, success, (reply, queried) => {
      const handled = rejected?.(reply, queried);
      // A reconnect can remount just the reception. Each takeover creates
      // a new Control, even when the same screen retakes the same room.
      if (disconnectReason(reply) === "replaced" && control && sameRoom(control, room)) {
        setDirector(current => current?.control === control ? {control, replaced:true} : current);
        return true;
      }
      // A lookup can confirm closure after the director has unmounted.
      if (!handled && reply.status === "closed") recordClosed(room);
      return handled;
    }, ...callbacks);
  }, [operation.run, recordClosed, control])};
  const pendingRoom = useCallback(() => applying.current?.matchId === operation.pendingMatch()
    ? applying.current : undefined, [operation.pendingMatch]);
  const {identity, seat, leave} = props;
  return <>
    {props.creation.checkingAccess ? <p role="status">大会の閲覧権限を確認しています。</p> :
      identity.session?.userId && <Owner {...props} phase={phase} setPhase={setPhase} pendingRoom={pendingRoom} closed={closed} recordClosed={recordClosed} showRoster={showRoster} showResult={showResult} showRelay={showRelay} director={director} setDirector={setDirector} application={application}/>}
    {identity.session?.userId && !control && !seat && (application.busy ?
      <p role="status">この画面で申し込んだ選手席を確認しています。</p> : <Alert text={application.error}/>)}
    {seat && <PlayerArea access={seat} organizer={identity} onEnd={leave} onClosed={recordClosed}
      combined={control && seat.scope && sameRoom(control, seat.scope) ? {phase, shownRevision, shownResult, relayShown} : undefined}/>}
  </>;
}

function Owner({creation, edits, phase, setPhase, identity, tournamentId, seat, currentSeat, setSeat, pendingRoom, closed, recordClosed, showRoster, showResult, showRelay, director, setDirector, application}: OwnerProps & {
  phase?: TournamentView["phase"]; setPhase: (phase?: TournamentView["phase"]) => void;
  pendingRoom: () => LiveScope | undefined;
  closed?: LiveScope; recordClosed: (room: LiveScope) => void;
  director?: DirectorState; setDirector: (next?: DirectorState) => void; application: ReturnType<typeof useOperation>;
  showRelay: (visible: boolean) => void;
  showResult: (key?: string) => void;
  showRoster: (revision?: number) => void;
}) {
  // Only a confirmed handoff can be shown while recheck hides the old details.
  const [notice, setNotice] = useState<{text: string; handoff?: LiveScope}>();
  const { handoff, reset } = application;
  const control = director?.control;
  // A takeover starts a read before React commits the new director.
  const currentControl = useRef(control);
  const setControl = useCallback((next?: Control) => {
    currentControl.current = next;
    setDirector(next && {control:next});
  }, [setDirector]);
  const replaced = useCallback((room: LiveScope) => {
    if (edits.current.adding) edits.current.adding.resume = true;
    setControl(undefined);
    handoff();
    setNotice({text:"別の画面が進行を引き取りました。", handoff:roomScope(room)});
  }, [edits, handoff, setControl]);
  // Keep a pending first opening alive while the old draft is hidden.
  // Only an authoritative refusal (or a login change) discards the proof.
  const operation = useOperation();
  const owner = useManagement(identity, tournamentId, edits, {
    currentControl, onReplaced:replaced, recoverList:creation.recoverList,
    onUnavailable: () => {
      operation.reset("closed");
      reset("closed");
      setControl(undefined);
      seat?.forget();
      setSeat(undefined);
    },
  });
  const { data, update, blocked, recheck } = owner;
  const resetOperation = operation.reset;
  useLayoutEffect(() => {
    if (!blocked) return;
    // The room may already have seated the player before approval was withdrawn.
    resetOperation("signed-out");
    handoff();
    setControl(undefined);
    showRoster(undefined);
    setNotice(undefined);
  }, [blocked, resetOperation, handoff, setControl, showRoster]);
  const tournament = data && "tournament" in data ? data.tournament : undefined;
  const tournaments = data && "tournaments" in data ? data.tournaments : undefined;
  const now = useNow(data, tournament ? [tournament] : tournaments);
  const expired = !!tournament && now >= tournament.expiresAt;
  useLayoutEffect(() => {
    if (!expired) return;
    edits.current.draft = undefined;
    edits.current.adding = undefined;
  }, [expired, edits]);
  // An opening can commit before the draft deadline and extend it while
  // its reply is in transit. Hide stale data now and recheck with a GET.
  useEffect(() => { if (expired) void update(); }, [expired, update]);
  const closeRoom = useCallback((room: LiveScope) => {
    recordClosed(room);
    const applying = pendingRoom();
    if (applying && sameRoom(applying, room)) reset("closed");
    const player = currentSeat();
    if (player?.scope && sameRoom(player.scope, room)) {
      player.forget();
      setSeat(undefined);
    }
    if (currentControl.current && sameRoom(currentControl.current, room)) setControl(undefined);
    setNotice({text:"閉室しました。"});
  }, [recordClosed, currentSeat, pendingRoom, reset, setSeat, setControl]);
  const release = useCallback((cause: Disconnect) => {
    if (cause === "closed") {
      if (control) closeRoom(control);
      return;
    }
    if (cause === "replaced") {
      // The management response and the director socket can arrive in
      // either order. The same in-memory player operation survives both.
      if (control) replaced(control);
      return;
    }
    setControl(undefined);
    if (cause === "signed-out") {
      // The director channel also uses signed-out for a vacant role.
      // Keep checking the same application while the login is rechecked.
      handoff();
      setNotice({text:"進行権を確認できません。運営の承認状況を確認してください。"});
    } else {
      reset("signed-out");
      setNotice({text:"ログインを確認して、進行を引き取ってください。"});
      seat?.forget();
      setSeat(undefined);
      identity.logout();
      void identity.check();
    }
  }, [handoff, reset, seat, setSeat, identity, setControl, control, closeRoom, replaced]);
  useLayoutEffect(() => {
    if (!tournament) return;
    const match = control && matchFor(tournament, control);
    if (control && match?.status === "closed") return closeRoom(control);
    // The previous director may still play here after a takeover. A
    // management read can learn of closure before that player's socket.
    const closing = [seat?.scope, pendingRoom(), notice?.handoff].find(room =>
      room && matchFor(tournament, room)?.status === "closed");
    if (closing) closeRoom(closing);
    else if (notice?.handoff && (expired || matchFor(tournament, notice.handoff)?.status !== "open")) setNotice(undefined);
    if (control && (match?.controlGeneration ?? 0) > control.controlGeneration) release("replaced");
  }, [tournament, control, release, pendingRoom, closeRoom, seat, notice?.handoff, expired]);
  useEffect(() => {
    if (!tournament?.matches.some(m => m.status === "opening" || (m.status === "closed" && !m.outcome))) return;
    const timer = setTimeout(() => void update(undefined,true), 2000);
    return () => clearTimeout(timer);
  }, [tournament, update]);

  const loginRequired = useCallback((takeover = false) => {
    const login = identity.session;
    if (!login || !identity.isCurrent(login)) return;
    // Stop the shared turn before checking the cookie. A matching login
    // can resume on the same player socket without taking back control.
    if (takeover && pendingRoom()) identity.invalidateLogin(login);
    else if (currentSeat()?.requiresLogin) identity.suspendLogin(login);
    else recheck();
  }, [identity, currentSeat, pendingRoom, recheck]);

  const end = useCallback((cause: Disconnect) => {
    // A late notification must not abort a newer director's verification.
    if (cause === "replaced" && control !== currentControl.current) return;
    release(cause);
    if (cause === "signed-out") loginRequired();
    else if (cause === "replaced") recheck();
    else void update(undefined, true, true);
  }, [control, release, update, loginRequired, recheck]);

  // Either channel can learn that the room has closed first. A delayed
  // reply from a previous match must never close the current director.
  useLayoutEffect(() => {
    if (closed && control && sameRoom(closed, control)) end("closed");
    else if (director?.replaced) end("replaced");
    if (closed && notice?.handoff && sameRoom(closed, notice.handoff)) setNotice(undefined);
  }, [closed, control, director?.replaced, end, notice?.handoff]);

  if (blocked) return <div className={panel} role="status">
    <p>大会を運営するには、申請と打鍵部の承認が必要です。</p>
    <Link className={link} to="/dashboard?tab=organizer">大会運営の申請・確認</Link>
  </div>;
  const reload = owner.busy ? <p role="status">読み込み中です。</p> :
    !owner.invalid && <Key onClick={() => void update()}>最新の状態を読み直す</Key>;
  const status = notice && <p role="status">{notice.text}</p>;
  // A confirmed first room outlives the cached draft. Keep its socket mounted
  // while waiting for the extended deadline, without showing the draft.
  if (!data || (expired && !(control && tournament?.status === "draft"))) return <>
    <Alert text={owner.editNotice}/>
    <Alert text={owner.error}/>
    {!data && !owner.invalid && notice?.handoff && status}
    {reload}
  </>;
  // Any confirmation of closure can arrive on either side of the handoff read.
  // Keep pre-close details hidden until a normal refresh catches up.
  const knownClosed = closed && tournament && matchFor(tournament, closed);
  const stale = !!data.stale || knownClosed?.status === "open" || knownClosed?.status === "opening";
  return <>
    <Alert text={owner.editNotice}/>
    <Alert text={owner.error}/>
    {status}
    {tournament && <>
      {!expired && !stale && <Heading item={tournament}/>}
      {control && <Director identity={identity} key={control.controlProof} control={control} application={application} onPhase={setPhase}
        onEnd={end} showRoster={showRoster} showResult={showResult} showRelay={showRelay} playing={!!seat?.scope && sameRoom(control, seat.scope)} onSeated={setSeat}/>}
      <div className="order-last space-y-5">
        {(expired || stale) && reload}
        {!expired && tournament.id === tournamentId && <Details key={owner.revision} tournament={tournament} owner={owner} stale={stale} operation={operation} now={now} directing={!!control} phase={phase}
          onClosed={closeRoom}
          onLoginRequired={() => loginRequired(true)}
          onWrongUser={() => {
            if (identity.session && identity.isCurrent(identity.session)) release("wrong-user");
          }}
          onControl={proof => {
            setPhase(undefined);
            setControl(proof);
            setNotice(undefined);
            void update(undefined,true,true);
          }}/>}
      </div>
    </>}
    {tournaments && <List creation={creation} items={tournaments.filter(t => t.expiresAt > now)} now={now} owner={owner}/>}
  </>;
}

const statuses = { draft:"準備中", active:"開催中", ended:"終了" };

function Heading({item}: {item:TournamentSummary}) {
  return <header className="space-y-2">
    <p className="font-bold text-pine">{statuses[item.status]}　／　{item.loginRequired ? "ログイン必須" : "ゲスト参加可"}</p>
    <h2 className="text-xl font-bold">{item.name}</h2>
    <p>運営者　{item.organizerName}　／　予定　{item.scheduledAt === null ? "未定" : formatJst(item.scheduledAt) + "（日本時間）"}</p>
    <Deadlines createdAt={item.createdAt} openedAt={item.openedAt} ended={item.status === "ended"}/>
    <p className="text-ink-muted">{item.openedAt === null ? "下書き" : "閲覧"}の期限から24時間以内に大会の記録を消去します。</p>
  </header>;
}

function List({creation, items, now, owner}: {creation: ReturnType<typeof useCreation>; items: TournamentSummary[]; now:number; owner:Data}) {
  const [creating, setCreating] = useState(false);
  return <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p>試合ごとに専用のルームを開きます。最初の開室から24時間は開催でき、31日後まで結果を閲覧できます。</p>
      {!creating && !creation.busy && <Key primary onClick={() => setCreating(true)}>大会を作る</Key>}
    </div>
    {creation.busy && <p role="status">大会を作成しています。</p>}
    {creating && <TournamentForm busy={owner.busy || creation.busy} now={now} onCancel={() => setCreating(false)} onSave={input => void creation.save(input)}/>}
    {!items.length && !creating && <p className="py-8 text-center text-ink-muted">まだ大会がありません。</p>}
    {(["draft","active","ended"] as const).map(status => {
      const rows = items.filter(item => item.status === status);
      return !rows.length ? null : <section key={status}>
        <h2 className="border-b border-ink pb-2 text-lg font-bold">{statuses[status]}　{rows.length}件</h2>
        <ul className="divide-y divide-rule">
          {rows.map(item => <li key={item.id} className="space-y-1 py-4">
            <Link className={link + " text-lg"} to={listPath + "/" + item.id}>{item.name}</Link>
            <p>{item.matchCount}試合　／　予定　{item.scheduledAt === null ? "未定" : formatJst(item.scheduledAt) + "（日本時間）"}</p>
            {item.currentMatch && <p className="font-bold text-pine">現在の試合　{item.currentMatchName ?? "開室中"}</p>}
            <Deadlines createdAt={item.createdAt} openedAt={item.openedAt} ended={status === "ended"}/>
          </li>)}
        </ul>
      </section>;
    })}
  </>;
}

function RemoveMatch({name, busy, onRemove}: {name:string; busy:boolean; onRemove:() => void}) {
  const descriptionId = useId();
  const [step, setStep] = useState<"idle" | "asking" | "cancelled">("idle");
  if (step !== "asking") return <Key autoFocus={step === "cancelled"} disabled={busy}
    onClick={() => setStep("asking")}>試合を削除</Key>;
  const cancel = () => setStep("cancelled");
  return <div role="group" aria-label="試合削除の確認" className="space-y-3 border-l-2 border-pine bg-paper p-3"
    onKeyDown={event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        cancel();
      }
      if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
    }}>
    <p id={descriptionId} className="break-words">「<bdi>{name}</bdi>」を試合一覧から削除しますか？</p>
    <div className={buttons}>
      <Key primary autoFocus aria-describedby={descriptionId} onClick={cancel}>キャンセル</Key>
      <Key disabled={busy} aria-describedby={descriptionId} onClick={event => {
        if (event.detail > 1) return;
        setStep("idle");
        onRemove();
      }}>削除を確定</Key>
    </div>
  </div>;
}

type Editor = {kind:"settings"; original:TournamentDetail} | MatchAddition |
  {kind:"edit"; match:MatchDraft} | {kind:"open"; match:TournamentMatch; version:number};
function Details({ tournament: t, owner, stale, operation, now, directing, phase, onControl, onClosed, onLoginRequired, onWrongUser }: {
  tournament: TournamentDetail; owner: Data; stale: boolean; operation: ReturnType<typeof useOperation>;
  now: number; directing: boolean; phase?: TournamentView["phase"]; onControl: (a: Control) => void; onClosed: (room: LiveScope) => void; onLoginRequired: () => void; onWrongUser: () => void;
}) {
  const {edits} = owner;
  const [editor, setEditor] = useState<Editor | undefined>(() => {
    const {draft, adding} = edits.current;
    if (draft) return {kind:"edit", match:draft};
    if (adding?.resume) return adding.editor;
  });
  const { active, ended, edit, finish, open, pending, opening, resolving } = availableActions(t, now);
  const draft = editor?.kind === "edit" ? editor.match : undefined;
  const editable = draft && !ended && pending.some(match => match.id === draft.id);
  useLayoutEffect(() => {
    edits.current.draft = editable ? draft : undefined;
    if (draft && !editable) setEditor(undefined);
  }, [edits, draft, editable]);
  const [deleting, setDeleting] = useState(false);
  const [endVersion, setEndVersion] = useState<number>();
  // A closing read keeps the form mounted. Only a handoff may carry its
  // unsent fields and original list version through a hidden management view.
  useLayoutEffect(() => {
    edits.current.adding = editor?.kind === "new" && !ended ? {editor, stale} : undefined;
    return () => { if (!edits.current.adding?.resume) edits.current.adding = undefined; };
  }, [stale, editor, ended, edits]);
  useLayoutEffect(() => {
    if (stale) {
      setDeleting(false);
      setEndVersion(undefined);
    }
  }, [stale]);
  if (stale && editor?.kind !== "edit" && editor?.kind !== "new") return null;
  const busy = owner.busy || operation.busy || stale;
  const count = t.matches.filter(m => m.status === "pending").length;
  const cancel = () => setEditor(undefined);
  const requestControl = (match: TournamentMatch, passcode?: string) => {
    const proof = crypto.randomUUID();
    const common = { tournamentId:t.id, matchId:match.id, operationId:crypto.randomUUID(), controlProof:proof };
    const request: LiveCommand = match.status === "open"
      ? { ...common, action:"takeover", generation:match.generation!, controlGeneration:match.controlGeneration! }
      : { ...common, action:"open", generation:t.generation, tournamentVersion:t.version,
          matchVersion:match.version, confirmed:true, ...(passcode && {passcode}) };
    void operation.run(request, (reply: LiveReply) => {
      if (reply.status !== "opened" || reply.matchId !== match.id || reply.tournamentId !== t.id ||
        (match.status === "open" && reply.generation !== match.generation)) {
        return operation.setError("開室の状態を確認できません。最新の状態を読み直してください。");
      }
      cancel();
      onControl({ tournamentId:t.id, matchId:match.id, generation:reply.generation,
        role:"director", controlProof:proof, controlGeneration:reply.controlGeneration });
    }, reply => {
      const cause = disconnectReason(reply);
      if (cause === "closed" && request.action === "takeover") {
        onClosed(request);
        void owner.update(undefined,true,true);
        return true;
      }
      if (cause === "wrong-user") onWrongUser();
      else if (request.action === "takeover" && reply.status === "denied" && reply.reason === "login-required") onLoginRequired();
      else if (cause === "signed-out" || cause === "replaced" ||
          (reply.status === "denied" && reply.reason === "changed")) owner.recheck();
      else void owner.update(undefined,true);
    });
  };
  const move = (match: TournamentMatch, direction: -1 | 1) => {
    const matchIds = movePending(t, match.id, direction);
    if (matchIds) void owner.update({op:"reorder", listVersion:t.listVersion, matchIds});
  };
  const controls = !stale && <>
    {operation.checking && <p role="status">操作の結果を確認中です。</p>}
    <Alert text={operation.error}/>
    {active && enabledForTournament(active.config) && !directing && !ended && <section className={panel}>
      <h3 className="text-base font-bold">{active.name}　{matchStatus(active)}</h3>
      <p>進行は同時に1画面だけで行えます。選手の席と打鍵は元の画面に残ります。</p>
      <Key primary disabled={busy || active.controlGeneration === null} onClick={() => requestControl(active)}>進行を引き取る</Key>
    </section>}
    {(opening || resolving) && <p role="status">
      {opening ? "開室を確認中です。" : "記録確認中です。"}確認が済むまで次の試合を開室できません。
    </p>}
    <div className={buttons}>
      {edit && <Key disabled={busy} onClick={() => setEditor({kind:"settings", original:t})}>大会の設定を編集</Key>}
      <Key disabled={busy} onClick={() => void owner.update()}>最新の状態を読み直す</Key>
    </div>
    {editor?.kind === "settings" && edit && <TournamentForm original={editor.original} busy={busy} now={now} onCancel={cancel}
      onSave={input => void owner.update({op:"edit", version:editor.original.version, input})}/>}
  </>;
  return <>
    {controls}
    <section className="space-y-3">
      {!stale && <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink pb-3">
        <h2 className="text-lg font-bold">試合一覧</h2>
        {!ended && <Key primary disabled={busy} onClick={() => setEditor({kind:"new", listVersion:t.listVersion, fields:{current:matchFields()}})}>試合を追加</Key>}
      </div>}
      {editor?.kind === "new" && !ended && <MatchForm adding draft={editor.fields} busy={busy} onCancel={cancel}
        onSave={input => { if (!busy) void owner.update({op:"add", listVersion:editor.listVersion, input}); }}/>}
      {!stale && !t.matches.length && <p className="py-4 text-ink-muted">まだ試合がありません。</p>}
      <ol role={stale ? "presentation" : undefined} className="divide-y divide-rule">
        {t.matches.map((match, i) => {
          const here = directing && match.id === t.currentMatch;
          const current = here && phase ? {...match, phase} : match;
          const position = pending.findIndex(m => m.id === match.id);
          const editing = editor && "match" in editor && editor.match.id === match.id ? editor : null;
          const form = editing?.kind === "edit" && position >= 0 && !ended &&
            <MatchForm key={editing.match.version} draft={editing.match.fields} busy={busy} onCancel={cancel}
              onSave={input => void owner.update({op:"editMatch", matchId:match.id, version:editing.match.version, input})}/>;
          // Keep the same keyed form mounted without exposing the stale rows.
          if (stale) return form && <li key={match.id}>{form}</li>;
          return <li key={match.id} className="space-y-3 py-4">
            <div>
              <p className="font-bold text-pine">{matchStatus(current)}</p>
              <h3 className="mt-1 text-base font-bold">{i+1}　{match.name}</h3>
              <p>{description(match)}</p>
              {current.phase === "lobby" && match.startDeadline !== null && <p>開始期限　{formatJst(match.startDeadline)}（日本時間）</p>}
              {match.closedAt !== null && <p>閉室　{formatJst(match.closedAt)}（日本時間）</p>}
            </div>
            {match.outcome === "completed" && match.result && match.publishedAt !== null &&
              (match.status === "closed" || (!directing && match.phase === "published")) &&
              <Results result={match.result}/>}
            {match.status === "closed" && match.outcome && t.status === "active" && !ended &&
              enabledForTournament(match.config) && <div className={buttons}>
              <Key disabled={busy} onClick={() => void owner.update({op:"add", listVersion:t.listVersion, input:rematch(match)})}>再試合を追加</Key>
              <p className="text-ink-muted">設定だけを複製します。名簿、招待リンク、合言葉、成績は引き継ぎません。</p>
            </div>}
            {position >= 0 && !ended && <div className={buttons}>
              {open && !directing && <Key primary disabled={busy} onClick={() => setEditor({kind:"open",match,version:t.version})}>開室する</Key>}
              <Key disabled={busy} onClick={() => {
                owner.setEditNotice("");
                setEditor({kind:"edit",match:{id:match.id,version:match.version,fields:{current:matchFields(match)}}});
              }}>編集</Key>
              {pending.length > 1 && <>
                <Key disabled={busy || position === 0} onClick={() => move(match,-1)}>上へ</Key>
                <Key disabled={busy || position === pending.length-1} onClick={() => move(match,1)}>下へ</Key>
              </>}
              <RemoveMatch key={JSON.stringify([t.id,t.version,t.listVersion,match.id,match.version])}
                name={match.name} busy={busy} onRemove={() => void owner.update({
                  op:"remove", matchId:match.id, version:match.version, listVersion:t.listVersion,
                })}/>
            </div>}
            {editing?.kind === "edit" && position >= 0 && !ended && editing.match.version !== match.version &&
              <p role="status">別の画面で試合が変更されました。「編集」を押すと、入力中の内容を破棄して最新の内容から編集し直せます。</p>}
            {form}
            {editing?.kind === "open" && position >= 0 && !ended && open && editing.version === t.version && editing.match.version === match.version &&
              <OpenForm tournament={t} match={match} busy={busy} now={now} onCancel={cancel}
                onSave={passcode => requestControl(match,passcode)}/>}
          </li>;
        })}
      </ol>
    </section>
    {!stale && finish && !directing && <section className="space-y-3 border-t border-rule pt-5">
      {endVersion === t.listVersion ? <div className={panel}>
        <h2 className="text-base font-bold">「{t.name}」を終了しますか？</h2>
        <p>未開室の試合{count}件は「未開催」になります。終了すると試合の追加や開室はできません。結果の閲覧期限は変わりません。</p>
        <div className={buttons}>
          <Key primary disabled={busy} onClick={() => void owner.update({op:"end",listVersion:endVersion,pendingCount:count})}>確認して大会を終了</Key>
          <Key disabled={busy} onClick={() => setEndVersion(undefined)}>キャンセル</Key>
        </div>
      </div> : <>
        {endVersion !== undefined && <p role="alert">試合一覧が変わりました。内容を確認してください。</p>}
        <Key disabled={busy} onClick={() => setEndVersion(t.listVersion)}>大会を終了</Key>
      </>}
    </section>}
    {!stale && <section className="space-y-4 border-t border-rule py-5">
      <h2 className="text-base font-bold">大会の削除</h2>
      {deleting ? <div className={panel}>
        <p>「{t.name}」を削除します。開室中の試合は直ちに終了し、選手も退出します。全試合の設定と成績を24時間以内に消去します。取り消せません。</p>
        <div className={buttons}>
          <Key disabled={owner.busy} onClick={() => void owner.update({op:"delete",confirmed:true})}>確認して大会を削除</Key>
          <Key disabled={owner.busy} onClick={() => setDeleting(false)}>キャンセル</Key>
        </div>
      </div> : <Key disabled={owner.busy} onClick={() => setDeleting(true)}>大会を削除</Key>}
    </section>}
  </>;
}
