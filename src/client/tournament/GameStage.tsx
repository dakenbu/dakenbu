import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { TypingGame } from "../components/TypingGame";
import { CupPrompt, ExchangePrompt } from "../live/ExchangePrompt";
import { noticeKey } from "../live/relay-notice";
import { RelaySignal } from "../live/RelayNotice";
import { TeamLabel } from "../live/TeamLabel";
import { packTitle } from "./parts";
import { FixedStage } from "./FixedRelay";
import type { Turn } from "./turn";
import "../live/live.css";

// Keep the engine above the two role-specific subtrees. Only the player's
// authenticated channel can supply an attempt. A director takeover or a
// session check can unmount either subtree without restarting the engine.
export function GameStage({turn, isBlocked}: {turn:Turn; isBlocked?:()=>boolean}) {
  const [stage] = useState(() => Symbol());
  const {run:scheduled, relayCue, activeStage, suspended:paused, reconnecting} = useSyncExternalStore(turn.subscribe, turn.snapshot);
  const blocked = isBlocked?.() ?? false;
  const suspended = blocked || paused;
  useLayoutEffect(() => { if (blocked) turn.suspend(); }, [blocked, turn]);
  const run = !activeStage || activeStage === stage ? scheduled : undefined;
  const board = useRef<HTMLElement>(null);
  const signal = useMemo(() => relayCue ? {
    startMs:relayCue.startMs, count:relayCue.count, relayCountdown:true,
    suspended:true, cueOnly:!suspended, onMissed:() => {},
  } : run && ({
    startMs:run.startMs, relayCountdown:!!run.runner, now:run.now, roomEnded:run.roomEnded, count:run.count,
    suspended, onMissed:() => turn.missed(run),
    confirmStart:(raw?:number) => turn.confirmStart(run, stage, raw),
    tryAbort:(elapsed:number, at:number) => turn.snapshot().run === run && turn.abort(elapsed, at),
  }), [run, relayCue, suspended, stage, turn]);
  useLayoutEffect(() => {
    if (!run || suspended) return;
    const node = board.current;
    if (!node) return;
    const box = node.getBoundingClientRect();
    if (box.top < 70 || box.bottom > innerHeight) node.scrollIntoView?.({behavior:"instant", block:"start"});
  }, [run, suspended]);
  useLayoutEffect(() => () => turn.suspend(), [turn]);
  useEffect(() => {
    if (!run?.leg || suspended) return;
    const timer = window.setInterval(() => turn.sampleAt(run.now() - run.startMs), 100);
    return () => window.clearInterval(timer);
  }, [run, suspended, turn]);
  const display = run ?? relayCue;
  if (!display || !signal) return <FixedStage turn={turn.fixed} blocked={blocked}/>;
  const title = packTitle(display.packId);
  return <div className="live-page mx-auto max-w-4xl" hidden={suspended}>
    <section ref={board} className="live-sheet typing-stage live-stage" aria-label={display.cup ? "打鍵杯の打鍵画面" : "交流戦の打鍵画面"}>
      {!suspended && <div className="live-round-heading">
        <h2>{display.series ? "3戦マッチ 第"+display.series+"戦" : display.cup ? "打鍵杯 第"+display.cup+"回" : display.leg ? "打鍵リレー 第"+display.leg+"区" : display.wins ? "1対1の勝ち数" : "チーム総得点"}　{title}</h2>
        {reconnecting ? <p role="status" className="text-sm text-shu">接続を確認中です。そのまま打ち続けてください。</p> :
          display.team && <p><TeamLabel team={display.team}/></p>}
      </div>}
      <TypingGame key={display.runner ? noticeKey(display.runner) : display.startMs} words={run?.words ?? []} scheduled={signal} packTitle={title} scheduledPrompt={display.cup ? CupPrompt : ExchangePrompt}
        renderSignal={display.runner && !suspended ?
          (seconds, cue) => seconds <= 3 || (!reconnecting && turn.showRelayNotice) ?
            <RelaySignal now={turn.relayNow} owner={turn} runner={display.runner!} seconds={seconds} cue={cue}/> : cue : undefined}
        onKeyJudged={run?.leg ? turn.judge : undefined} onComplete={turn.complete}/>
    </section>
  </div>;
}
