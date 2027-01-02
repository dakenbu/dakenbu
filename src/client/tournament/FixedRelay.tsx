import { useEffect, useLayoutEffect, useReducer, useRef, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { FIXED_WATCH_WINDOW } from "../../shared/fixed-relay-live";
import { FixedSpectator, FixedTyping } from "../live/FixedRelayBoard";
import { TeamLabel } from "../live/TeamLabel";
import type { Link } from "./connection";
import { hasFixedTurnTime, type FixedTurn } from "./fixed-turn";
import { buttons, Key, onResume, panel } from "./parts";
import { boardNow } from "./relay-watch";

function receiptText(turn: FixedTurn) {
  if (turn.play?.phase === "withdrawing" && turn.status === "unsent") return "棄権の申出はまだ送信していません。";
  if (turn.play?.phase === "withdrawing") return turn.canRepeatWithdrawal
    ? "棄権はまだ確定していません。この区間は確認中です。" : "棄権の受付を確認しています。";
  if (turn.play?.phase === "expired" && turn.status !== "rejected") return "競技締切です。結果を確認しています。";
  switch (turn.status) {
    case "unsent": return turn.play ? "打鍵した記録はこの画面に残っています。まだ送信していません。"
      : "区間が終了したため、記録は送信されませんでした。";
    case "accepted": return "提出を確認しました。";
    case "rejected": return turn.canRetry ? "提出は不採用です。締切まで同じ記録を再提出できます。" : "提出は不採用です。";
    case "pending": return "提出は届いています。ルームが記録を確認中です。";
    case "missing": return "提出は届いていません。今は再送できません。";
    case "checking": return "提出の結果は未確認です。元の記録の受付状況を確認しています。";
    case "sent": return "打鍵が終わりました。提出の結果を待っています。";
    default: return turn.match?.me?.checking === "next" ? "次の打者の出場を確認中です。" : "提出の結果を確認中です。";
  }
}

// Mounted outside the short-lived player and director channels. A new
// socket must not reset TypingGame or reveal another runner's keyboard.
export function FixedStage({turn, blocked}: {turn: FixedTurn; blocked: boolean}) {
  useSyncExternalStore(turn.subscribe, turn.snapshot);
  const {match, play} = turn;
  const hidden = blocked || turn.suspended;
  const stage = useRef<HTMLDivElement>(null);
  const typing = play?.phase === "playing";
  const id = match?.id;
  useEffect(() => {
    if (!id || hidden) return;
    const timer = window.setInterval(turn.tick, 100);
    return () => window.clearInterval(timer);
  }, [turn, id, hidden]);
  useLayoutEffect(() => {
    if (hidden || !typing || !stage.current) return;
    const box = stage.current.getBoundingClientRect();
    if (box.top < 70 || box.bottom > innerHeight) stage.current.scrollIntoView?.({block:"start",behavior:"instant"});
  }, [hidden, typing, id]);
  if (!match || !match.me || match.me.phase === "waiting") return null;
  if (typing) return <div className="live-page mx-auto w-full max-w-4xl scroll-mt-20" ref={stage} hidden={hidden}>
    <FixedTyping play={play} match={match} online={turn.online} suspended={hidden}/>
  </div>;
  if (hidden || match.result || (match.me.phase === "done" && !turn.status)) return null;
  return <div className={panel}>
    <p role="status" className="font-bold"><TeamLabel team={match.me.team}/> 第{match.me.leg}区　{receiptText(turn)}</p>
    {!turn.online && <p>再接続を待っています。この画面を開いたままにしてください。</p>}
    {turn.canCheck && <Key onClick={turn.check}>提出の受付状況を確認する</Key>}
    {turn.canRepeatWithdrawal && <Key onClick={turn.repeatWithdrawal}>同じ棄権の申出をもう一度送る</Key>}
    {turn.canRetry && <div className={buttons}>
      <Key primary onClick={turn.retry}>同じ記録を再提出する</Key>
      <Key onClick={() => play?.withdraw("withdrawn")}>棄権する</Key>
    </div>}
  </div>;
}

// A lost handoff frame must still remove the last snapshot before the
// three-second countdown ends. A sleeping tab can miss the timeout.
export function FixedWatch({link}: {link: Link}) {
  const {view, clock} = link;
  const match = view?.fixedRelay;
  const watch = match?.watch;
  const [, redraw] = useReducer(n => n + 1, 0);
  const retired = useRef(-Infinity);
  const until = watch && match ? Math.min(watch.issuedAt + FIXED_WATCH_WINDOW, watch.expiresAt, match.deadline) : 0;
  const remaining = () => {
    if (!watch || !match || link.expired?.() || link.reconnecting ||
        watch.issuedAt <= retired.current || match.me?.phase === "active" || match.result) return 0;
    if (document.hidden || link.canShowFixedWatch?.() === false || !clock.ready) return;
    const local = performance.now();
    const timing = link.gameTiming?.(until, local);
    if (timing?.awaitingSample) return;
    return Math.min(clock.earliestLocal(until) - local, until - boardNow(clock),
      until - (timing?.upper ?? clock.upperBound()));
  };
  const visible = !!watch && (remaining() ?? 0) > 0;
  useLayoutEffect(() => {
    if (!watch) return;
    let timer: number;
    let frame: number;
    const expire = () => {
      if (retired.current >= watch.issuedAt) return;
      retired.current = watch.issuedAt;
      flushSync(redraw);
    };
    const check = () => {
      const left = remaining();
      if (left === undefined) {
        if (visible) flushSync(redraw);
        return;
      }
      if (!(left > 0)) return expire();
      frame = window.requestAnimationFrame(check);
    };
    const resume = () => {
      window.cancelAnimationFrame(frame);
      check();
    };
    const remove = onResume(resume);
    const left = remaining();
    if (left !== undefined && left > 0) {
      timer = window.setTimeout(expire, Math.ceil(left));
      frame = window.requestAnimationFrame(check);
    } else if (visible) {
      // Expired between render and paint. Layout updates are synchronous.
      // Waiting for a clock sample alone does not retire this snapshot.
      if (left !== undefined) retired.current = watch.issuedAt;
      redraw();
    }
    return () => {
      remove();
      window.clearTimeout(timer);
      window.cancelAnimationFrame(frame);
    };
  }, [link, watch, until, visible]);
  if (!view || view.phase !== "playing") return null;
  if (!match) return <p role="status">第1区の出場を確認中です。合図をお待ちください。</p>;
  if (match.me?.phase === "active") return match.me.seat === "elsewhere"
    ? <p role="status">出番の合図を受けた画面に戻ってください。打鍵中の区間は別の画面に移せません。</p>
    : !hasFixedTurnTime(clock) ? <p role="status">試合の時計を合わせています。</p> : null;
  return watch && visible
    ? <FixedSpectator match={match} watch={watch} clock={{ now: () => boardNow(clock) }}/>
    : <p role="status">速報の更新を待っています。</p>;
}
