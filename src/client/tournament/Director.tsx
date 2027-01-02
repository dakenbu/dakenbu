import { useId, useLayoutEffect, useState } from "react";
import type { Control, LiveReply, Reception, TournamentView } from "../../shared/tournament/live";
import { useInviteCopy } from "../lib/clipboard";
import { siteOrigin } from "../lib/site";
import { Application } from "./Application";
import { type Disconnect, type Link, useRoom } from "./connection";
import { Alert, buttons, formatJst, Key, panel } from "./parts";
import { CupLive } from "./Cup";
import { SeriesLive } from "./Series";
import { FixedWatch } from "./FixedRelay";
import { description } from "./forms";
import { RunningRelay } from "./Relay";
import { displayKey, Publication, TournamentClock } from "./Results";
import { fullRoster, Roster } from "./Roster";
import { sameRoom, type SeatAccess } from "./seat-access";
import { disconnectReason } from "./transport";
import type { Identity } from "./use-session";
import { useOperation } from "./use-operation";

function Invite({ value }: {value:string}) {
  const { copied, copy, Icon } = useInviteCopy();
  const url = siteOrigin() + "/tournaments/join#" + value;
  return <div className="space-y-2">
    <div className={buttons}>
      <Key primary onClick={() => void copy(url)}>
        <span className="inline-flex items-center gap-2"><Icon size={16} aria-hidden />招待リンクをコピー</span>
      </Key>
      {copied && <span role="status">コピーしました。</span>}
    </div>
    {copied === false && <label className="block">このリンクを選択してコピーしてください。
      <input className="block w-full bg-paper p-2 font-mono text-xs" readOnly value={url} onFocus={e => e.currentTarget.select()}/>
    </label>}
  </div>;
}

type Props = {
  identity?: Identity;
  control: Control;
  playing: boolean;
  application: ReturnType<typeof useOperation>;
  onEnd: (cause: Disconnect) => void;
  onPhase: (phase?: TournamentView["phase"]) => void;
  showRelay?: (visible: boolean) => void;
  showResult?: (key?: string) => void;
  showRoster: (revision?: number) => void;
  onSeated: (access: SeatAccess) => void;
};

// Keep the watch cutoff and player input running while the director decides.
function RelayClose({control, link, busy, onClose, matchName}: {
  control: Control; link: Link; busy: boolean; onClose: () => void; matchName: string;
}) {
  const description = useId();
  // The previous view can remain until useRoom receives the replacement's first frame.
  const [owner, setOwner] = useState({control, clock:link.clock, socket:link.race});
  const [step, setStep] = useState<"idle" | "asking" | "cancelled">("idle");
  if (owner.clock !== link.clock || owner.socket !== link.race) {
    setOwner({control, clock:link.clock, socket:link.race});
    setStep("idle");
  }
  if (owner.control !== control) return null;
  if (step !== "asking") return <Key autoFocus={step === "cancelled"} disabled={busy}
    onClick={() => setStep("asking")}>中止して閉室</Key>;
  const cancel = () => setStep("cancelled");
  return <div role="group" aria-label="中止の確認" className="space-y-3 border-l-2 border-pine bg-paper p-3"
    onKeyDown={event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        cancel();
      }
      if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
    }}>
    <p id={description} className="break-words">「<bdi>{matchName}</bdi>」を中止して閉室しますか？ 成績は残りません。この試合のルームは開き直せません。</p>
    <div className={buttons}>
      <Key primary autoFocus aria-describedby={description} onClick={cancel}>キャンセル</Key>
      <Key disabled={busy} aria-describedby={description} onClick={event => {
        if (event.detail > 1) return;
        setStep("idle");
        onClose();
      }}>中止を確定して閉室</Key>
    </div>
  </div>;
}

export function Director({identity, control, playing, onEnd, onPhase, showResult, showRelay, showRoster, onSeated, application}: Props) {
  const link = useRoom(control, onEnd);
  const [proof, setProof] = useState<Reception>();
  const action = useOperation();
  const view = link?.view;
  const phase = view?.phase;
  const current = view && !link.reconnecting && sameRoom(control, view);
  const displayed = current ? displayKey(view) : undefined;
  useLayoutEffect(() => {
    showResult?.(displayed);
    return () => showResult?.(undefined);
  }, [displayed, showResult, control]);
  const revision = view?.phase === "lobby" ? view.revision : undefined;
  useLayoutEffect(() => {
    showRoster(revision);
    return () => showRoster(undefined);
  }, [revision, showRoster]);
  useLayoutEffect(() => {
    onPhase(phase);
    return () => onPhase(undefined);
  }, [phase, onPhase, control]);
  useLayoutEffect(() => { if (playing) setProof(undefined); }, [playing]);
  if (!view) return <p role="status" className={panel}>進行画面の接続を確認中です。</p>;
  const player = view.roster.find(row => row.organizer);
  // A combined screen leaves the countdown to the seat, except when its
  // cup player has no opponent and only the director receives a game.
  const draw = view.cup?.current;
  const index = draw && player ? draw.slots.indexOf(player.name) : -1;
  const watching = !playing || (draw && player && (index < 0 || !draw.slots[index ^ 1]));
  const { mode } = view.match.config;
  const fixed = view.match.config.mode === "relay" && view.match.config.wordsPerLeg !== undefined;
  const timedNotice = mode === "total" || mode === "wins" || mode === "series";
  const series = view.series && <SeriesLive link={link}/>;
  const register = () => {
    if (!identity?.session || !identity.isCurrent(identity.session)) return;
    application.setError("");
    const screenProof = crypto.randomUUID();
    void action.run({ ...control, action: "self", screenProof }, reply => {
      if (reply.status !== "admitted" || !sameRoom(control, reply)) return action.setError("この試合の受付を確認できません。");
      const {tournamentId, matchId, generation, receipt} = reply;
      setProof({ tournamentId, matchId, generation, screenProof, receipt });
    }, handleEnd);
  };
  const handleEnd = (reply: LiveReply) => {
    const cause = disconnectReason(reply);
    if (!cause) return;
    onEnd(cause);
    return true;
  };
  const sendClose = () => {
    if (view.phase !== "lobby" && view.phase !== "playing" && view.phase !== "break" && view.phase !== "published") return;
    void action.run({ ...control, action: "close", phase: view.phase, ...((view.cup || view.series) && {revision:view.revision}), operationId: crypto.randomUUID() }, () => onEnd("closed"), handleEnd);
  };
  const close = () => {
    if (view.phase === "published" || confirm("「" + view.match.name + "」を中止して閉室しますか？ 成績は残りません。この試合のルームは開き直せません。")) sendClose();
  };
  const decide = (decision: "retry" | "abort") => {
    if (view.phase !== "failed" || view.choice === undefined) return;
    if (decision === "abort" && !confirm("「" + view.match.name + "」を中止して閉室しますか？ 出場した選手の成績は残りません。取り消せません。")) return;
    void action.run({ ...control, action: decision, choice: view.choice, confirmed: true, operationId: crypto.randomUUID() },
      () => { if (decision === "abort") onEnd("closed"); else link.refresh?.(); }, handleEnd);
  };
  return <section className="space-y-4">
    <div className={panel}>
      <div>
        <p className="font-bold text-pine">この画面で進行中</p>
        <h2 className="mt-1 text-xl font-bold">{view.match.name}</h2>
        {fixed && <p>{description(view.match)}</p>}
        {view.phase === "lobby" ? <p>開始期限　{formatJst(view.startBy)}（日本時間）</p> :
          <p>閉室予定　{formatJst(view.closesAt)}（日本時間）</p>}
        {["lobby", "break", "failed", "published"].includes(view.phase) && <p>進行画面との通信が2分間途切れると閉室します。</p>}
      </div>
      {view.phase === "lobby" && <>
        <div className="space-y-3 border-y border-rule py-4">
          <p>{view.tournament.loginRequired ? "ログイン必須" : "ゲスト参加可"}。
            {view.match.passcodeRequired ? "招待リンクと合言葉を選手に知らせてください。" : "招待リンクを選手に知らせてください。"}</p>
          {view.invite && <Invite key={view.revision} value={view.invite}/>}
          {player ? <p>選手として申込済みです。{!playing && "準備や打鍵は申し込んだ画面で行ってください。"}</p>
            : !proof && !playing && !application.busy && <p className={buttons}>現在は進行専任です。<Key onClick={register} disabled={action.busy}>自分も打つ</Key></p>}
        </div>
        <Roster view={view} busy={action.busy} remove={entry => {
          if (confirm("「" + entry.name + "」の申込を取り消しますか？ 全員が名簿を確認し直す必要があります。")) {
            void action.run({ ...control, action: "remove", revision: view.revision, seatNumber: entry.seatNumber }, () => {}, handleEnd);
          }
        }}/>
        <p>所属や代表資格は、選手の申告をもとに運営者が確認してください。</p>
        <div className={buttons}>
          <Key key={view.revision} primary disabled={action.busy || !fullRoster(view) || view.hostConfirmed} onClick={() => {
            void action.run({ ...control, action: "confirm", revision: view.revision }, () => {}, handleEnd);
          }}>{view.hostConfirmed ? "名簿を確認済み" : "運営者として名簿を確認"}</Key>
          <Key disabled={action.busy} onClick={close}>中止して閉室</Key>
        </div>
        {view.canStart && <>
          <p role="status">全員の準備が整いました。</p>
          <button type="button" className="btn-keycap live-launch w-full px-4 py-2.5 text-sm font-bold"
            disabled={action.busy} onClick={() => void action.run({ ...control, action:"start", revision:view.revision,
              operationId:crypto.randomUUID() }, () => link.refresh?.(), handleEnd)}>
            試合を始める
          </button>
        </>}
      </>}
      <TournamentClock link={current && watching ? link : undefined}>
        {inPlay => <>
          {series}
          {view.phase === "playing" && !fixed && !view.race && !view.cup &&
            <p role="status">{(!timedNotice || (!playing && inPlay !== false)) && "競技中です。"}全員が60秒間打ったあと、提出された記録を確認します。</p>}
        </>}
      </TournamentClock>
      {current && view.cup && <CupLive view={view}/>}
      {view.phase === "break" && <>
        <p>次の回の開始期限　{formatJst(view.startBy)}（日本時間）</p>
        <div className={buttons}>
          <Key primary disabled={action.busy || !view.canStart} onClick={() => void action.run({ ...control, action:"start",
            revision:view.revision, operationId:crypto.randomUUID() }, () => link.refresh?.(), handleEnd)}>
            {view.series ? "第"+(view.series.rounds.length+1)+"戦を始める" : "第"+view.cup?.current?.number+"回を始める"}
          </Key>
          <Key disabled={action.busy} onClick={close}>中止して閉室</Key>
        </div>
      </>}
      {view.phase === "playing" && <>
        {fixed && !playing && <FixedWatch link={link}/>}
        {view.race ? <RunningRelay link={link} showRelay={showRelay}/> : view.cup &&
          <p role="status">対戦相手がいる組だけが打ちます。集計と発表をお待ちください。</p>}
        {view.race || fixed ? <RelayClose key={[view.matchId, view.generation, view.revision, view.race?.firstStartsAt, view.race?.leg, view.fixedRelay?.id].join(":")}
          control={control} link={link} busy={action.busy} matchName={view.match.name} onClose={sendClose}/> :
          <Key disabled={action.busy} onClick={close}>中止して閉室</Key>}
      </>}
      {(view.match.config.mode !== "cup" || current) && <Publication view={view}/>}
      {view.phase === "failed" && view.choice !== undefined && <div className={buttons}>
        <Key primary disabled={action.busy} onClick={() => decide("retry")}>再試行</Key>
        <Key disabled={action.busy} onClick={() => decide("abort")}>中止して閉室</Key>
      </div>}
      {view.phase === "published" && <>
        {player && <p>選手を兼ねる場合、進行画面と大会の記録で全員の{fixed ? "区間記録" : "個人得点表"}を確認できるのは閉室後です。</p>}
        <p>閉室すると選手は結果を見られなくなります。</p>
        <Key primary disabled={action.busy} onClick={close}>結果を残して閉室</Key>
      </>}
      {action.checking && <p role="status">操作の結果を確認中です。</p>}
      <Alert text={action.error}/>
      {!proof && !playing && <Alert text={application.error}/>}
    </div>
    {proof && !playing && view.phase === "lobby" && <Application identity={identity} organizer={application} proof={proof} onDirectorEnd={onEnd}
      onCancel={() => { application.setError(""); setProof(undefined); }} onSeated={onSeated}/>}
  </section>;
}
