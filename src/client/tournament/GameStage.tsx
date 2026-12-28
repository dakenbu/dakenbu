import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { TypingGame } from "../components/TypingGame";
import { CupPrompt, ExchangePrompt } from "../live/ExchangePrompt";
import { TeamLabel } from "../live/TeamLabel";
import { packTitle } from "./parts";
import type { Turn } from "./turn";
import "../live/live.css";

// Keep the engine above the two role-specific subtrees. Only the player's
// authenticated channel can supply an attempt. A director takeover or a
// session check can unmount either subtree without restarting the engine.
export function GameStage({turn}: {turn:Turn}) {
  const {run, suspended, reconnecting} = useSyncExternalStore(turn.subscribe, turn.snapshot);
  const board = useRef<HTMLElement>(null);
  const signal = useMemo(() => run && ({
    startMs:run.startMs, count:run.count, suspended, onMissed:turn.missed,
  }), [run, suspended, turn]);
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
    const timer = window.setInterval(() => turn.sampleAt(performance.now() - run.startMs), 100);
    return () => window.clearInterval(timer);
  }, [run, suspended, turn]);
  if (!run || !signal) return null;
  const title = packTitle(run.packId);
  return <div className="live-page mx-auto max-w-4xl" hidden={suspended}>
    <section ref={board} className="live-sheet typing-stage live-stage" aria-label={run.cup ? "打鍵杯の打鍵画面" : "交流戦の打鍵画面"}>
      {!suspended && <div className="live-round-heading">
        <h2>{run.series ? "3戦マッチ 第"+run.series+"戦" : run.cup ? "打鍵杯 第"+run.cup+"回" : run.leg ? "打鍵リレー 第"+run.leg+"区" : run.wins ? "1対1の勝ち数" : "チーム総得点"}　{title}</h2>
        {reconnecting ? <p role="status" className="text-sm text-shu">接続を確認中です。そのまま打ち続けてください。</p> :
          run.team && <p><TeamLabel team={run.team}/></p>}
      </div>}
      <TypingGame key={run.startMs} words={run.words} scheduled={signal} packTitle={title} scheduledPrompt={run.cup ? CupPrompt : ExchangePrompt}
        onKeyJudged={run.leg ? turn.judge : undefined} onComplete={turn.complete} onAbort={turn.abort}/>
    </section>
  </div>;
}
