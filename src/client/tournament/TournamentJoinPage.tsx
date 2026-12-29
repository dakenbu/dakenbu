import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { hasInvitationFragment, takeInvitation } from "../tournament-invite";
import { Reception, type ReceptionView } from "./admission";
import { Application } from "./Application";
import { Alert, Key, LoginInNewTab } from "./parts";
import { GameStage } from "./GameStage";
import { PlayerArea } from "./PlayerArea";
import { SeatAccess } from "./seat-access";

function InvalidReception({reception, view}: {reception: Reception; view: ReceptionView}) {
  const pending = reception.pendingApplication;
  const access = pending?.access;
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (!pending?.access.requiresLogin || !pending.access.canReload) return;
    const timer = setTimeout(() => setUnavailable(true), Math.max(0, pending.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [pending]);
  const canReload = () => {
    if (!pending || pending !== reception.pendingApplication || pending.expiresAt <= Date.now() ||
        hasInvitationFragment() || !access?.canReload) return false;
    // Restoring an unreadable entry clears it. Check storage availability first.
    if (access.requiresLogin) {
      try { sessionStorage.getItem(""); } catch { return false; }
    }
    return access.currentApplication();
  };
  const guest = "運営者としてログイン中のため、申込状況を確認できません。";
  if (unavailable || !canReload()) return <p role="alert">{access && !access.requiresLogin ? guest :
    "この画面からは参加できません。招待リンクをもう一度開いてください。"}</p>;
  if (view === "checking-login") return <p role="status">ログインを確認しています。</p>;
  if (access?.requiresLogin) {
    const label = "本人を確認して席を読み直す";
    const confirm = () => {
      if (!canReload()) {
        if (!hasInvitationFragment()) setUnavailable(true);
        return;
      }
      void reception.confirmApplicant(() => {
        if (canReload()) location.reload();
        else setUnavailable(true);
      });
    };
    if (view === "relogin") return <>
      <Alert text="申込時と同じアカウントでログインし直してください。"/>
      <LoginInNewTab onConfirm={confirm} confirmLabel={label}/>
    </>;
    return <>
      <Alert text={(view === "check-failed" ? "通信に失敗し、本人を確認できませんでした。" : "") +
        "招待リンクを開き直さず、このタブで席を確認してください。申込時と同じアカウントならページを読み直します。"}/>
      <Key primary onClick={confirm}>{label}</Key>
    </>;
  }
  return <>
    <Alert text={guest + "招待リンクを開き直さず、このタブで席を確認してください。"}/>
    <Key primary onClick={() => { if (canReload()) location.reload(); }}>再読み込みして席を確認する</Key>
  </>;
}

export function TournamentJoinPage({parentId, signOutRevision}: {parentId?: string | null; signOutRevision?: number}) {
  const [view, setView] = useState<ReceptionView>("loading");
  const [seat, setSeat] = useState<SeatAccess>();
  const [restoration, setRestoration] = useState(0);
  const [end, setEnd] = useState("");
  const reception = useRef<Reception | null>(null);
  const parent = useRef({parentId, signOutRevision});
  useLayoutEffect(() => {
    if (parent.current.signOutRevision !== signOutRevision) reception.current?.observeSignedOut();
    parent.current = {parentId, signOutRevision};
    reception.current?.observeParent(parentId);
  }, [parentId, signOutRevision]);
  const first = useRef<string | null | undefined>(undefined);
  const release = useCallback((text: string) => { setSeat(undefined); setEnd(text); }, []);
  useLayoutEffect(() => {
    if (first.current === undefined) first.current = takeInvitation();
    return () => reception.current?.dispose();
  }, []);
  useEffect(() => {
    let active = true;
    const enter = (invite: string | null) => {
      const awaitingLogin = reception.current?.awaitingFirstLogin(parent.current.parentId);
      reception.current?.dispose();
      setEnd("");
      const saved = invite === null ? SeatAccess.restore() : undefined;
      setSeat(saved);
      if (saved) {
        // React may batch pagehide and pageshow. A restored access needs
        // its own player state and input screen even without an empty render.
        setRestoration(n => n + 1);
        return;
      }
      const next = new Reception(setView);
      reception.current = next;
      if (!invite) return next.invalidate();
      setView("loading");
      void next.enter(invite, {...parent.current, awaitingLogin});
    };
    queueMicrotask(() => {
      if (!active || first.current === undefined) return;
      const invite = first.current;
      first.current = undefined;
      enter(invite);
    });
    const fragment = () => {
      if (!hasInvitationFragment()) return;
      first.current = undefined;
      // Unmount the old player or form before handling a delayed reply.
      flushSync(() => enter(takeInvitation()));
    };
    const hide = () => {
      first.current = undefined;
      reception.current?.invalidate();
      setSeat(undefined);
    };
    const show = (e: PageTransitionEvent) => { if (e.persisted) enter(null); };
    const focus = () => void reception.current?.recheck();
    const logout = () => reception.current?.logout();
    const storage = (e: StorageEvent) => { if (e.key === "dakenbu_logout") logout(); };
    window.addEventListener("hashchange", fragment);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    window.addEventListener("focus", focus);
    window.addEventListener("storage", storage);
    window.addEventListener("dakenbu-logout", logout);
    return () => {
      active = false;
      window.removeEventListener("hashchange", fragment);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      window.removeEventListener("focus", focus);
      window.removeEventListener("storage", storage);
      window.removeEventListener("dakenbu-logout", logout);
    };
  }, []);
  const current = reception.current;
  const proof = current?.proof();
  return <section className="mx-auto max-w-3xl space-y-5 px-5 py-10 text-sm leading-relaxed wrap-anywhere">
    <h1 className="border-b-2 border-pine pb-3 text-2xl font-bold">{seat ? "大会の試合" : "大会の受付"}</h1>
    {seat ? <Fragment key={restoration}>
      <GameStage turn={seat.turn}/>
      <PlayerArea access={seat} onEnd={release} parentId={parentId} signOutRevision={signOutRevision}/>
    </Fragment> : end ? <p role="status">{end}</p> : <>
      {view === "loading" && <p role="status">受付を確認しています。</p>}
      {(view === "login" || view === "signed-out") && <>
        <p className="font-bold text-pine">この大会はログインが必要です。</p>
        {view === "signed-out" && <p role="alert">まだログインを確認できません。</p>}
        <LoginInNewTab onConfirm={() => void reception.current?.confirm()} />
      </>}
      {view === "unknown" && <>
        <p role="status">受付が済んだかどうかを確認します。</p>
        <Key primary onClick={() => void reception.current?.confirm()}>受付状況を確認する</Key>
      </>}
      {current && (view === "invalid" || view === "checking-login" || view === "check-failed" || view === "relogin") &&
        <InvalidReception reception={current} view={view}/>}
      {view === "owner" && <p role="alert">運営者は進行画面の「自分も打つ」から申し込んでください。</p>}
      {current && proof && view === "admitted" && <Application key={proof.receipt} proof={proof} reception={current} onSeated={access => {
        if (current !== reception.current || !current.proof()) return;
        current.dispose();
        reception.current = null;
        setSeat(access);
      }}/>}
    </>}
  </section>;
}
