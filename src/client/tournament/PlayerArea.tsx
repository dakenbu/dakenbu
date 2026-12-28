import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { LiveReply, LiveScope, Seat } from "../../shared/tournament/live";
import { soundEngine } from "../lib/sound";
import { type Disconnect, useRoom } from "./connection";
import { Alert, buttons, formatJst, Key, LoginInNewTab, panel } from "./parts";
import { CupLive, CupReply } from "./Cup";
import { SeriesLive } from "./Series";
import { RunningRelay } from "./Relay";
import { Publication } from "./Results";
import { fullRoster, Roster } from "./Roster";
import { SeatAccess } from "./seat-access";
import { disconnectReason, perform, refusal } from "./transport";
import { useOperation } from "./use-operation";
import { anonymous, type Identity, useTournamentSession } from "./use-session";

type PlayerProps = {
  access: SeatAccess; onEnd: (text: string) => void; organizer?: Identity; combined?: { shownRevision?: number };
  onClosed?: (scope: LiveScope) => void;
};

export function PlayerArea({ access, onEnd, organizer, combined, onClosed }: PlayerProps) {
  const isOwner = !!organizer;
  const own = useTournamentSession(!isOwner && access.requiresLogin);
  const {session, continuing, check, failed, verify, logout} = organizer ?? own;
  const [seat, setSeat] = useState(access.seat);
  const retrying = !!(continuing && seat && seat === access.seat && access.validSession(continuing));
  const login = access.requiresLogin ? session ?? (retrying ? continuing : undefined) : anonymous;
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [reauth, setReauth] = useState(false);

  useLayoutEffect(() => {
    if (!login) return access.turn.suspend();
    if (access.otherAccount(login)) {
      access.forget();
      onEnd("アカウントが変わりました。元の席には戻れません。");
    } else if (access.requiresLogin && (!login.userId || (seat && !access.validSession(login)))) {
      access.signedOut();
      setSeat(undefined);
      setReauth(true);
    }
  }, [access, login, seat, onEnd]);

  const finish = useCallback((cause: Disconnect) => {
    if (cause === "signed-out" && access.requiresLogin) {
      access.signedOut();
      setSeat(undefined);
      setReauth(true);
      logout();
      void check();
      return;
    }
    if (cause === "wrong-user") {
      logout();
      void check();
    }
    if (cause === "closed" && access.scope) onClosed?.(access.scope);
    access.forget();
    onEnd(cause === "closed" ? "この試合のルームは閉じました。" :
      cause === "wrong-user" ? "アカウントが変わりました。" : "この画面の選手席は解除されました。");
  }, [access, check, logout, onClosed, onEnd]);

  useEffect(() => {
    if (seat || reauth || !login || (access.requiresLogin && !login.userId)) return;
    const controller = new AbortController();
    const {signal} = controller;
    const resume = async () => {
      if (signal.aborted) return;
      setError("");
      const command = access.beginReturn(login);
      if (!command) return onEnd("元の席に戻れません。");
      const result = await perform(command, signal, () => {});
      if (signal.aborted) return;
      if (result.status === "seated") {
        if (access.requiresLogin && !await verify(login, signal)) return;
        if (access.seated(result, login)) {
          setSeat(access.seat);
          return;
        }
      }
      const cause = disconnectReason(result);
      if (cause) return finish(cause);
      if (result.status === "denied") {
        const next = access.rejected(result.reason);
        if (next === "previous" || next === "retry") return setRetry(n => n+1);
        if (result.reason === "invalid" || result.reason === "expired") {
          return onEnd("元の席に戻れません。募集中なら、" + (isOwner ? "進行画面の「自分も打つ」" : "招待リンク") + "からもう一度申し込んでください。");
        }
      }
      access.forget();
      onEnd(refusal(result));
    };
    // Do not rotate a seat from a superseded StrictMode mount.
    queueMicrotask(() => void resume().catch(() => {
      if (!signal.aborted) setError("接続を確認できません。");
    }));
    return () => controller.abort();
  }, [access, seat, retry, reauth, login, verify, onEnd, isOwner, finish]);

  if (!login && failed) return <div className={panel}><p>ログイン状態を確認できません。</p><Key onClick={() => void check()}>再確認</Key></div>;
  if (reauth || (access.requiresLogin && login && !login.userId)) return <section className={panel}>
    <h2 className="text-lg font-bold">元の選手席に戻る</h2>
    <p>申し込んだアカウントでログインしてください。募集中は切断から10秒で席が空きます。試合が始まっている場合は、ログイン中も時計が進みます。</p>
    <LoginInNewTab onConfirm={() => void check().then(value => {
      if (value?.userId) setReauth(false);
      else setError("まだログインを確認できません。");
    })}/>
    <Alert text={error}/>
  </section>;
  if (!login || !seat || !access.validSession(login)) return <section className={panel}>
    <p role="status">選手席への復帰待ちです。別の画面がまだ接続している場合は、その画面を閉じてください。募集中は切断から10秒で席が空きます。</p>
    {error && <><Alert text={error}/><Key onClick={() => setRetry(n => n + 1)}>復帰を確認する</Key></>}
  </section>;
  return <PlayingSeat access={access} seat={seat} combined={combined} retrying={retrying} onDisconnect={finish} onLeave={() => {
    access.forget();
    onEnd("参加を取り消しました。");
  }}/>;
}

function PlayingSeat({ access, seat, onDisconnect, onLeave, combined, retrying }: {
  access: SeatAccess; seat: Seat; retrying: boolean; combined?: PlayerProps["combined"]; onDisconnect: (cause: Disconnect) => void; onLeave: () => void;
}) {
  const link = useRoom(seat, onDisconnect);
  const request = useOperation();
  const view = link?.view;
  const {notice} = useSyncExternalStore(access.turn.subscribe, access.turn.snapshot);
  const disconnect = useRef(onDisconnect);
  disconnect.current = onDisconnect;
  useLayoutEffect(() => {
    if (link && access.seat === seat) access.turn.sync(seat, link, cause => disconnect.current(cause));
  }, [access, seat, link]);
  if (retrying) return <p role="status">ログイン状態を再確認しています。打鍵中はそのまま続けてください。</p>;
  if (!view) return <p role="status">選手席の接続を確認中です。募集中は、申込後30秒以内に接続できないときや、切断から10秒たっても再接続できないときに席が空きます。</p>;
  const self = view.roster.find(player => player.seatNumber === seat.seatNumber);
  // On a combined screen only the director's roster is visible. The
  // player must confirm that exact revision, even across reconnections.
  const shown = !combined || view.phase !== "lobby" || combined.shownRevision === view.revision;
  const canPrepare = shown && link.clock.ready && !request.busy && fullRoster(view) && !!self && !self.confirmed;
  const handleEnd = (reply: LiveReply) => {
    const cause = disconnectReason(reply);
    if (!cause) return;
    onDisconnect(cause);
    return true;
  };
  const prepare = () => {
    if (!canPrepare || !link.clock.ready) return;
    const credentials = access.prepareInput(view.revision);
    if (!credentials) return;
    void soundEngine.prepare();
    void request.run({ ...credentials, action: "confirm", revision: view.revision }, () => {}, handleEnd);
  };
  return <section className={panel}>
    <div>
      <p className="font-bold text-pine">選手席</p>
      <h2 className="mt-1 text-xl font-bold">{view.match.name}　{self?.name}</h2>
      {!combined && view.phase === "lobby" && <p>開始期限　{formatJst(view.startBy)}（日本時間）</p>}
    </div>
    {!access.canReload && <p role="alert">この端末では、再読み込みすると席に戻れません。</p>}
    {view.phase === "lobby" && <>
      {!combined && <Roster view={view} busy={request.busy}/>}
      {!shown && <p role="status">最新の出場名簿を確認しています。</p>}
      {!link.clock.ready && <p role="status">試合の時計を合わせています。</p>}
      {shown && self?.confirmed && <p>試合が始まったらこのタブで打ちます。再読み込みすると打ち直せません。</p>}
      <div className={buttons}>
        <Key primary onClick={prepare} disabled={!canPrepare}>
          {shown && self?.confirmed ? "準備OK" : "名簿を確認して準備OK"}
        </Key>
        <Key disabled={request.busy} onClick={() => {
          if (confirm("参加を取り消して席を空けますか？")) {
            void request.run({ ...seat, action:"leave" }, onLeave, handleEnd);
          }
        }}>参加を取り消す</Key>
      </div>
    </>}
    {view.series && <>
      {view.phase==="break" && (self?.confirmed ?
        <p className="font-bold text-pine">第{view.series.rounds.length+1}戦の準備OK　この画面で合図をお待ちください。</p> :
        <Key primary disabled={!canPrepare} onClick={prepare}>次も参加する</Key>)}
      <SeriesLive link={link} rowsOnly={!!combined}/>
    </>}
    {view.cup && view.phase !== "lobby" && <>
      <CupReply view={view} busy={request.busy || !link.clock.ready} prepare={prepare} decline={()=>{
        if (confirm("これ以降の出場を辞退しますか？ 順位が付かなくなります。取り消せません。")) {
          void request.run({...seat,action:"decline",revision:view.revision,confirmed:true},()=>{},handleEnd);
        }
      }}/>
      <CupLive view={view} rowsOnly={!!combined}/>
    </>}
    {view.race && self && <>
      {self.leg! > view.race.leg && <>
        <p className="font-bold text-pine">第{self.leg}区　{self.leg === view.race.leg+1 ? "次はあなたの番です。" : "出番をお待ちください。"}
          {self.confirmed && "準備OK"}</p>
        {!self.confirmed && <Key primary disabled={request.busy || !link.clock.ready} onClick={prepare}>この画面で準備する</Key>}
      </>}
      {view.race.absent && <p role="status">第{self.leg}区は欠場です。</p>}
      <RunningRelay link={link} rowsOnly={!!combined}/>
    </>}
    {view.phase === "playing" && notice && <p role="status">{notice}</p>}
    {(!combined || view.phase === "published") && <Publication view={view} individualsOnly={!!combined}/>}
    <Alert text={request.error}/>
  </section>;
}
