import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import type { AuthUser } from "../../shared/types";
import type { Control, LiveCommand, LiveReply, LiveScope, TournamentView } from "../../shared/tournament/live";
import { enabledForTournament, type TournamentDetail, type TournamentMatch, type TournamentSummary } from "../../shared/tournament";
import { Link } from "../lib/router";
import { type Disconnect } from "./connection";
import { Director } from "./Director";
import { description, MatchForm, OpenForm, TournamentForm } from "./forms";
import { availableActions, matchStatus, movePending, rematch, useManagement } from "./management";
import { Alert, buttons, Deadlines, formatJst, Key, link, listPath, LoginInNewTab, panel, useNow } from "./parts";
import { GameStage } from "./GameStage";
import { PlayerArea } from "./PlayerArea";
import { Results } from "./Results";
import { pruneSeats, sameRoom, SeatAccess } from "./seat-access";
import { useOperation } from "./use-operation";
import { type Identity, useTournamentSession } from "./use-session";

type OrganizerProps = { user: AuthUser | null; tournamentId?: string };
type OwnerProps = { identity: Identity; tournamentId?: string; seat?: SeatAccess; setSeat: (seat?: SeatAccess) => void; leave: (text: string) => void };
type Data = ReturnType<typeof useManagement>;

export function TournamentOrganizerPage({ user, tournamentId }: OrganizerProps) {
  const identity = useTournamentSession(true);
  useEffect(() => pruneSeats(), []);
  const [seat, setSeat] = useState(() => tournamentId ? SeatAccess.restore(Date.now(), tournamentId) : undefined);
  const [notice, setNotice] = useState("");
  const leave = useCallback((text: string) => { setSeat(undefined); setNotice(text); }, []);
  const { session, failed, check } = identity;
  useEffect(() => {
    if (session && (user?.id ?? null) !== session.userId) void check();
  }, [user?.id, check, session]);
  return <div className="mx-auto flex max-w-5xl flex-col gap-5 px-5 py-9 text-sm leading-relaxed wrap-anywhere sm:px-6">
    <div className="flex flex-wrap items-center justify-between gap-x-5 border-b-2 border-pine pb-3">
      <h1 className="text-2xl font-bold">{tournamentId ? "大会の運営" : "大会一覧"}</h1>
      <Link className={link} to={tournamentId ? listPath : "/dashboard"}>
        {tournamentId ? "大会一覧へ" : "管理画面へ"}
      </Link>
    </div>
    {seat && <GameStage turn={seat.turn}/>}
    {!session && (!seat || identity.continuing) && (failed ?
      <div className={panel}><p>ログインを確認できません。</p><Key onClick={() => void check()}>もう一度確認</Key></div> :
      <p role="status">ログインを確認しています。</p>)}
    {session && !session.userId && !seat && <div className={panel}>
      <p>大会を運営するにはログインが必要です。</p>
      <LoginInNewTab onConfirm={() => void check()}/>
    </div>}
    {identity.ownerKey && <DirectorAccess key={identity.ownerKey} identity={identity} tournamentId={tournamentId} seat={seat} leave={leave}
      setSeat={next => { setNotice(""); setSeat(next); }}/>}
    {notice && <p role="status">{notice}</p>}
    {!identity.ownerKey && seat && <PlayerArea access={seat} organizer={identity} onEnd={leave}/>}
  </div>;
}

// Mounted only for one verified user and login. A transient authentication
// outage unmounts the management data, connection and actions, but not a
// separate player connection. Logout or a changed login destroys both.
function DirectorAccess(props: OwnerProps) {
  const [control, setControl] = useState<Control>();
  const [closed, setClosed] = useState<LiveScope>();
  const [shownRevision, showRoster] = useState<number>();
  const application = useOperation();
  const {identity, seat, leave} = props;
  return <>
    {identity.session?.userId && <Owner {...props} closed={closed} showRoster={showRoster} control={control} setControl={setControl} application={application}/>}
    {identity.session?.userId && !control && !seat && (application.busy ?
      <p role="status">この画面で申し込んだ選手席を確認しています。</p> : <Alert text={application.error}/>)}
    {seat && <PlayerArea access={seat} organizer={identity} onEnd={leave} onClosed={setClosed}
      combined={control && seat.scope && sameRoom(control, seat.scope) ? {shownRevision} : undefined}/>}
  </>;
}

function Owner({identity, tournamentId, seat, setSeat, closed, showRoster, control, setControl, application}: OwnerProps & {
  closed?: LiveScope; control?: Control; setControl: (value?: Control) => void; application: ReturnType<typeof useOperation>;
  showRoster: (revision?: number) => void;
}) {
  const [phase, setPhase] = useState<TournamentView["phase"]>();
  const [notice, setNotice] = useState("");
  const { handoff, reset, pendingMatch } = application;
  // Keep a pending first opening alive while the old draft is hidden.
  // Only an authoritative refusal (or a login change) discards the proof.
  const operation = useOperation();
  const owner = useManagement(identity, tournamentId, () => {
    operation.reset("closed");
    reset("closed");
    setControl(undefined);
    seat?.forget();
    setSeat(undefined);
  });
  const { data, update, blocked } = owner;
  const resetOperation = operation.reset;
  useLayoutEffect(() => {
    if (!blocked) return;
    // A withdrawn approval affects the director, not a previously seated player.
    resetOperation("signed-out");
    reset("signed-out");
    setControl(undefined);
    showRoster(undefined);
    setNotice("");
  }, [blocked, resetOperation, reset, setControl, showRoster]);
  const now = useNow(data);
  const tournament = data && "tournament" in data ? data.tournament : undefined;
  const expired = !!tournament && now >= tournament.expiresAt;
  // An opening can commit before the draft deadline and extend it while
  // its reply is in transit. Hide stale data now and recheck with a GET.
  useEffect(() => { if (expired) void update(); }, [expired, update]);
  const release = useCallback((cause: Disconnect) => {
    setControl(undefined);
    if (cause === "replaced") {
      // The management response and the director socket can arrive in
      // either order. The same in-memory player operation survives both.
      handoff();
      setNotice("別の画面が進行を引き取りました。");
    } else if (cause === "closed") {
      reset("closed");
      setNotice("閉室しました。");
      if (seat?.scope && control && sameRoom(seat.scope, control)) { seat.forget(); setSeat(undefined); }
    } else {
      reset("signed-out");
      setNotice("ログインを確認して、進行を引き取ってください。");
      if (cause === "wrong-user") { seat?.forget(); setSeat(undefined); }
      identity.logout();
      void identity.check();
    }
  }, [handoff, reset, seat, setSeat, identity, setControl, control]);
  useLayoutEffect(() => {
    if (!tournament) return;
    const applying = pendingMatch();
    if (applying && tournament.matches.some(m => m.id === applying && m.status === "closed")) reset("closed");
    // The previous director may still play here after a takeover. A
    // management read can learn of closure before that player's socket.
    const matchFor = (scope: LiveScope) => tournament.id === scope.tournamentId ?
      tournament.matches.find(m => m.id === scope.matchId && m.generation === scope.generation) : undefined;
    if (seat?.scope && matchFor(seat.scope)?.status === "closed") {
      seat.forget();
      setSeat(undefined);
      setNotice("閉室しました。");
    }
    if (!control) return;
    const match = matchFor(control);
    if (match?.status === "closed") release("closed");
    else if ((match?.controlGeneration ?? 0) > control.controlGeneration) release("replaced");
  }, [tournament, control, release, pendingMatch, reset, seat, setSeat]);
  useEffect(() => {
    if (!tournament?.matches.some(m => m.status === "opening" || (m.status === "closed" && !m.outcome))) return;
    const timer = setTimeout(() => void update(undefined,true), 2000);
    return () => clearTimeout(timer);
  }, [tournament, update]);

  const end = useCallback((cause: Disconnect) => {
    release(cause);
    void update(undefined, true, true);
  }, [release, update]);

  // Either channel can learn that the room has closed first. A delayed
  // reply from a previous match must never close the current director.
  useLayoutEffect(() => {
    if (closed && control && sameRoom(closed, control)) end("closed");
  }, [closed, control, end]);

  if (blocked) return <div className={panel} role="status">
    <p>大会を運営するには、申請と打鍵部の承認が必要です。</p>
    <Link className={link} to="/dashboard?tab=organizer">大会運営の申請・確認</Link>
  </div>;
  if (!data || expired) return <>
    <Alert text={owner.error}/>
    {owner.busy ? <p role="status">読み込み中です。</p> :
      !owner.invalid && <Key onClick={() => void update()}>最新の状態を読み直す</Key>}
  </>;
  return <>
    <Alert text={owner.error}/>
    {notice && <p role="status">{notice}</p>}
    {tournament && <>
      <Heading item={tournament}/>
      {control && <Director key={control.controlProof} control={control} application={application} onPhase={setPhase}
        onEnd={end} showRoster={showRoster} playing={!!seat?.scope && sameRoom(control, seat.scope)} onSeated={setSeat}/>}
      <div className="order-last space-y-5">
        <Details key={owner.revision} tournament={tournament} owner={owner} operation={operation} now={now} directing={!!control} phase={phase}
          onControl={proof => {
            setPhase(undefined);
            setControl(proof);
            setNotice("");
            void update(undefined,true,true);
          }}/>
      </div>
    </>}
    {"tournaments" in data && <List items={data.tournaments.filter(t => t.expiresAt > now)} now={now} owner={owner}/>}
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

function List({items, now, owner}: {items: TournamentSummary[]; now:number; owner:Data}) {
  const [creating, setCreating] = useState(false);
  return <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p>試合ごとに専用のルームを開きます。最初の開室から24時間は開催でき、31日後まで結果を閲覧できます。</p>
      {!creating && <Key primary onClick={() => setCreating(true)}>大会を作る</Key>}
    </div>
    {creating && <TournamentForm busy={owner.busy} now={now} onCancel={() => setCreating(false)} onSave={input => void owner.update(input)}/>}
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

type Editor = {kind:"settings"; original:TournamentDetail} | {kind:"new"; listVersion:number} | {kind:"edit" | "open"; match: TournamentMatch; version: number};
function Details({ tournament: t, owner, operation, now, directing, phase, onControl }: {
  tournament: TournamentDetail; owner: Data; operation: ReturnType<typeof useOperation>;
  now: number; directing: boolean; phase?: TournamentView["phase"]; onControl: (a: Control) => void;
}) {
  const [editor, setEditor] = useState<Editor>();
  const [deleting, setDeleting] = useState(false);
  const [endVersion, setEndVersion] = useState<number>();
  const { active, ended, edit, finish, open, pending, opening, resolving } = availableActions(t, now);
  const busy = owner.busy || operation.busy;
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
    }, () => { void owner.update(undefined,true); });
  };
  const move = (match: TournamentMatch, direction: -1 | 1) => {
    const matchIds = movePending(t, match.id, direction);
    if (matchIds) void owner.update({op:"reorder", listVersion:t.listVersion, matchIds});
  };
  return <>
    {operation.checking && <p role="status">操作の結果を確認中です。</p>}
    <Alert text={operation.error}/>
    {active && !directing && !ended && <section className={panel}>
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
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink pb-3">
        <h2 className="text-lg font-bold">試合一覧</h2>
        {!ended && <Key primary disabled={busy} onClick={() => setEditor({kind:"new", listVersion:t.listVersion})}>試合を追加</Key>}
      </div>
      {editor?.kind === "new" && !ended && <MatchForm busy={busy} onCancel={cancel}
        onSave={input => void owner.update({op:"add", listVersion:editor.listVersion, input})}/>}
      {!t.matches.length && <p className="py-4 text-ink-muted">まだ試合がありません。</p>}
      <ol className="divide-y divide-rule">
        {t.matches.map((match, i) => {
          const here = directing && match.id === t.currentMatch;
          const current = here && phase ? {...match, phase} : match;
          const position = pending.findIndex(m => m.id === match.id);
          const editing = editor && "match" in editor && editor.match.id === match.id ? editor : null;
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
              <Key disabled={busy} onClick={() => setEditor({kind:"edit",match,version:t.version})}>編集</Key>
              {pending.length > 1 && <>
                <Key disabled={busy || position === 0} onClick={() => move(match,-1)}>上へ</Key>
                <Key disabled={busy || position === pending.length-1} onClick={() => move(match,1)}>下へ</Key>
              </>}
              <Key disabled={busy} onClick={() => {
                if (confirm("「" + match.name + "」を試合一覧から削除しますか？")) {
                  void owner.update({op:"remove", matchId:match.id, version:match.version, listVersion:t.listVersion});
                }
              }}>試合を削除</Key>
            </div>}
            {editing && position >= 0 && !ended && (editing.kind === "edit" ?
              <MatchForm original={editing.match} busy={busy} onCancel={cancel}
                onSave={input => void owner.update({op:"editMatch", matchId:match.id, version:editing.match.version, input})}/> :
              open && editing.version === t.version && editing.match.version === match.version &&
              <OpenForm tournament={t} match={match} busy={busy} now={now} onCancel={cancel}
                onSave={passcode => requestControl(match,passcode)}/>)}
          </li>;
        })}
      </ol>
    </section>
    {finish && !directing && <section className="space-y-3 border-t border-rule pt-5">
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
    <section className="space-y-4 border-t border-rule py-5">
      <h2 className="text-base font-bold">大会の削除</h2>
      {deleting ? <div className={panel}>
        <p>「{t.name}」を削除します。開室中の試合は直ちに終了し、選手も退出します。全試合の設定と成績を24時間以内に消去します。取り消せません。</p>
        <div className={buttons}>
          <Key disabled={owner.busy} onClick={() => void owner.update({op:"delete",confirmed:true})}>確認して大会を削除</Key>
          <Key disabled={owner.busy} onClick={() => setDeleting(false)}>キャンセル</Key>
        </div>
      </div> : <Key disabled={owner.busy} onClick={() => setDeleting(true)}>大会を削除</Key>}
    </section>
  </>;
}
