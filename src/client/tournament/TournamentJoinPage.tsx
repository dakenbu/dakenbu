import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { hasInvitationFragment, takeInvitation } from "../tournament-invite";
import { Reception, type ReceptionView } from "./admission";
import { Application } from "./Application";
import { Key, LoginInNewTab } from "./parts";
import { GameStage } from "./GameStage";
import { PlayerArea } from "./PlayerArea";
import { SeatAccess } from "./seat-access";

export function TournamentJoinPage() {
  const [view, setView] = useState<ReceptionView>("loading");
  const [seat, setSeat] = useState<SeatAccess>();
  const [end, setEnd] = useState("");
  const reception = useRef<Reception | null>(null);
  const first = useRef<string | null | undefined>(undefined);
  const release = useCallback((text: string) => { setSeat(undefined); setEnd(text); }, []);
  useLayoutEffect(() => { if (first.current === undefined) first.current = takeInvitation(); }, []);
  useEffect(() => {
    let active = true;
    const enter = (invite: string | null) => {
      reception.current?.dispose();
      setEnd("");
      const saved = invite === null ? SeatAccess.restore() : undefined;
      setSeat(saved);
      if (saved) return;
      const next = new Reception(setView);
      reception.current = next;
      if (!invite) return next.invalidate();
      setView("loading");
      void next.enter(invite);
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
    const logout = () => reception.current?.logout();
    const storage = (e: StorageEvent) => { if (e.key === "dakenbu_logout") logout(); };
    window.addEventListener("hashchange", fragment);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    window.addEventListener("storage", storage);
    window.addEventListener("dakenbu-logout", logout);
    return () => {
      active = false;
      reception.current?.dispose();
      window.removeEventListener("hashchange", fragment);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      window.removeEventListener("storage", storage);
      window.removeEventListener("dakenbu-logout", logout);
    };
  }, []);
  const proof = reception.current?.proof();
  return <section className="mx-auto max-w-3xl space-y-5 px-5 py-10 text-sm leading-relaxed wrap-anywhere">
    <h1 className="border-b-2 border-pine pb-3 text-2xl font-bold">{seat ? "大会の試合" : "大会の受付"}</h1>
    {seat && <GameStage turn={seat.turn}/>}
    {seat ? <PlayerArea access={seat} onEnd={release}/> : end ? <p role="status">{end}</p> : <>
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
      {view === "invalid" && <p role="alert">この画面からは参加できません。招待リンクをもう一度開いてください。</p>}
      {view === "owner" && <p role="alert">運営者は進行画面の「自分も打つ」から申し込んでください。</p>}
      {proof && view === "admitted" && <Application key={proof.receipt} proof={proof} onGuest={reception.current?.confirmGuest} onSeated={access => {
        reception.current?.dispose();
        reception.current = null;
        setSeat(access);
      }}/>}
    </>}
  </section>;
}
