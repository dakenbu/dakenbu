import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RelayScoreboard, RelayView } from "../../shared/relay";
import { TeamLabel, ScoreBands, Verdict } from "./TeamLabel";
import { teams, teamNames } from "./exchange";
import { RelayChart } from "./RelayChart";
import {
  emptyHistory, legSeconds, observeRelay, relayMoment, relayTrend,
  type RelayMoment, type RelayPoint, type RelaySplit,
} from "./relay-history";
import "./relay-spectator.css";

interface Props {
  relay: RelayView;
  board: RelayScoreboard;
  session: { now(): number };
  heading: string;
}

function useRelayMoment({ relay, session: { now }, board }: Props) {
  const [latest, setLatest] = useState(now);
  const clock = relayMoment(relay, Math.max(latest, now()));
  const tick = clock.startsAt + clock.elapsed * 1000;
  const stopped = !clock.remaining || board.phase === "final";
  // Read on a new frame as well as on a timer. A clock correction cannot
  // bring back an earlier countdown or restart the five-second recap.
  if (tick > latest) setLatest(tick);
  // A correction can move the next deadline without changing the displayed second.
  useEffect(() => {
    if (stopped) return;
    let timer: number;
    function schedule() {
      const time = now();
      const delay = tick + 1000 - time;
      if (delay <= 0) setLatest(previous => Math.max(previous, time));
      else timer = window.setTimeout(schedule, Math.min(1000, Math.ceil(delay)));
    }
    schedule();
    return () => window.clearTimeout(timer);
  });
  return clock;
}

type OrderProps = { relay: RelayView; leg: number };

function Countdown({ relay, leg, remaining, heading }: OrderProps & { remaining: number; heading: string }) {
  const first = leg === 1;
  return <div className="relay-countdown" data-opening={first}>
    <h2 id={heading}>第{leg}区{leg === relay.teamSize && "（アンカー）"} <span>開始まで</span></h2>
    <p role="timer"><strong className="font-mono">{remaining}</strong><span>秒</span></p>
    {teams.map(team => {
      const outgoing = relay.lineup[team][leg - 2] ?? "—";
      const incoming = relay.lineup[team][leg - 1] ?? "—";
      return <div className="relay-pass" key={team} role="group" aria-label={teamNames[team] + "、" +
        (first ? incoming : outgoing + "から" + incoming + "へ")}>
        <TeamLabel team={team} />
        {!first && <>
          <bdi>{outgoing}</bdi>
          <svg aria-hidden viewBox="0 0 48 26" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 13H45M34 2L45 13 34 24" />
          </svg>
        </>}
        <bdi>{incoming}</bdi>
      </div>;
    })}
  </div>;
}

function Order({ relay, leg }: OrderProps) {
  return <div className="relay-order">
    {[leg, leg + 1].filter(i => i <= relay.teamSize).map(i => <div key={i}>
      <span>{i === leg ? "打者" : "次"}</span>
      {teams.map(team => <span key={team}><TeamLabel team={team} /><bdi>{relay.lineup[team][i - 1]}</bdi></span>)}
    </div>)}
  </div>;
}

function Lead({ gap }: { gap: number }) {
  if (!gap) return <span className="relay-word">同点</span>;
  return <><span><TeamLabel team={gap > 0 ? "blue" : "white"} />が</span>
    <strong className="font-mono">{Math.abs(gap).toLocaleString("ja-JP")}</strong><span>点リード</span></>;
}

function context(points: readonly RelayPoint[], gap: number) {
  const trend = relayTrend(points);
  const ahead = gap > 0 ? "青" : "白";
  if (trend?.turn !== undefined) return "残り" + (legSeconds - trend.turn) + "秒で" + ahead + "が逆転";
  if (trend?.change === undefined) return;
  if (!trend.change) return "5秒前と同じ点差";
  const delta = Math.abs(trend.change).toLocaleString("ja-JP");
  return trend.change > 0 ? ahead + "が5秒でリードを" + delta + "点広げた" :
    (gap > 0 ? "白" : "青") + "が5秒で" + delta + "点詰めた";
}

function panelBounds(note: HTMLElement) {
  const { left, top, width, height } = note.parentElement!.getBoundingClientRect();
  return { left, top, width, height, innerWidth: window.innerWidth, clientWidth: document.documentElement.clientWidth };
}

function locations(note: HTMLElement) {
  const origin = panelBounds(note);
  const boxes = [...note.querySelectorAll<HTMLElement>("[data-piece]")].map(node => {
    const box = node.getBoundingClientRect();
    return { node, width: box.width, height: box.height,
      x: box.left - origin.left + box.width / 2, y: box.top - origin.top + box.height / 2 };
  });
  return { boxes, ...origin };
}

type Locations = ReturnType<typeof locations>;
type PanelBounds = ReturnType<typeof panelBounds>;

function compatibleWidth(before: PanelBounds, after: PanelBounds) {
  if (before.innerWidth !== after.innerWidth || !after.width || !after.height) return false;
  // The vertical scrollbar can come and go as the countdown collapses.
  const available = after.clientWidth - before.clientWidth;
  const change = after.width - before.width;
  if (change === 0 || change === available) return true;
  // At the wrapper's maximum width, the rest goes equally to both margins.
  return change > Math.min(0, available) && change < Math.max(0, available) &&
    2 * (after.left - before.left) === available - change;
}

function Confirmation({ split, clock }: { split: RelaySplit; clock: RelayMoment }) {
  const note = useRef<HTMLDivElement>(null);
  const source = useRef<(Locations & { split: RelaySplit }) | null>(null);
  const compact = clock.elapsed >= 0;
  const lastBeat = clock.elapsed === -1;
  // The same label and two teams stay mounted. Measure only on the last
  // beat and arrival, then let the compositor pack and lift the three pieces.
  useLayoutEffect(() => {
    const element = note.current!;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const before = source.current;
    source.current = null;
    if (!element.animate || motion?.matches || document.hidden) return;
    if (lastBeat) {
      source.current = { ...locations(element), split };
      const interrupt = () => { source.current = null; };
      document.addEventListener("visibilitychange", interrupt);
      return () => document.removeEventListener("visibilitychange", interrupt);
    }
    // Check elapsed only on entry to compact mode. The next tick must not cancel the move.
    if (clock.elapsed !== 0 || !before || before.split !== split) return;
    const after = locations(element);
    // Coordinates are relative to the duel, which can be taller than the viewport.
    const maxTravel = Math.max(before.height, after.height);
    if (!compatibleWidth(before, after) || after.boxes.some((p, i) => {
      const from = before.boxes[i];
      return !p.width || !p.height || !from.width || !from.height || p.node !== from.node ||
        Math.abs(p.x - from.x) > after.width || Math.abs(p.y - from.y) > maxTravel;
    })) return;
    const travel = before.boxes[1].y - after.boxes[1].y;
    if (travel <= 0) return;
    const timing = { duration: 560, easing: "cubic-bezier(.4,0,.2,1)" };
    const animations = after.boxes.map(({ node, x, y, width, height }, i) => {
      const from = before.boxes[i];
      return node.animate([
        { transform: `translate(${from.x - x}px,${from.y - y}px) scale(${from.width / width},${from.height / height})` },
        { transform: `translateY(${from.y - y - travel / 2}px)`, offset: .5 },
        { transform: "none" },
      ], timing);
    });
    // Keep the seat and results in normal flow below the travelling scores.
    // The same easing releases the old space as the three pieces rise.
    if (before.height > after.height) animations.push(element.parentElement!.animate([
      { minHeight: before.height + "px" }, { minHeight: after.height + "px" },
    ], timing));
    const below = element.nextElementSibling;
    if (below) animations.push(below.animate([{ opacity: 0 }, { opacity: 1 }],
      { delay: timing.duration, duration: 130, fill: "backwards" }));
    const cancel = () => animations.forEach(animation => animation.cancel());
    const resize = () => {
      if (!compatibleWidth(after, panelBounds(element))) cancel();
    };
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", cancel);
    motion?.addEventListener?.("change", cancel);
    return () => {
      cancel();
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", cancel);
      motion?.removeEventListener?.("change", cancel);
    };
  }, [compact, lastBeat, split, clock.startsAt]);
  const { gap } = split;
  return <div className="relay-split" data-compact={compact} ref={note}>
    <span className="relay-seal"><span data-piece="leg">第{split.leg}区まで確定</span></span>
    {teams.map(team => <span key={team} className="relay-total" data-piece={team}>
      <TeamLabel team={team} /><strong className="font-mono">{split[team].toLocaleString("ja-JP")}</strong>点
    </span>)}
    {!compact && gap !== undefined && <span className="relay-margin">{gap === 0 ? "同点" :
      (gap > 0 ? "青" : "白") + "が" + Math.abs(gap).toLocaleString("ja-JP") + "点リード"}</span>}
  </div>;
}

function asOf({ leg, second, phase }: RelayScoreboard) {
  if (!Number.isInteger(second) || second < 0 || second >= legSeconds || (!second && phase === "live")) return "第" + leg + "区";
  return "第" + leg + "区" + (second ? "・" + second + "秒時点の速報" : "開始時点");
}

function handoffStatus(board: RelayScoreboard, leg: number) {
  // The tournament can still announce the previous phase after its local
  // comparison expired. No provisional number belongs on this screen.
  const subject = "第" + board.leg + "区 ";
  if (board.phase === "collecting") return subject + "集計中";
  if (board.phase === "no-record") return subject + "両者記録なし";
  if (board.phase === "waiting") return board.leg < leg ? asOf(board) + "・速報待ち" : subject + "速報待ち";
  if (board.phase === "stale") return subject + "更新待ち";
  if (board.phase === "live" && board.leg < leg) return subject + "速報終了・集計待ち";
}

export function RelaySpectator(props: Props) {
  const { relay, board, heading } = props;
  const { phase, values, noRecord, outcome } = board;
  const clock = useRelayMoment(props);
  const { leg, elapsed, remaining } = clock;
  const [options, setOptions] = useState({ full: false, auto: true });
  const [previous, setHistory] = useState(emptyHistory);
  const history = observeRelay(previous, board, clock, relay.teamSize);
  if (history !== previous) setHistory(history);
  const { points, split } = history;
  const current = history.paused ? undefined : points.at(-1);
  const final = phase === "final";
  const countdown = !final && elapsed < 0;
  const handoff = countdown && leg > 1 && !split && handoffStatus(board, leg);
  const start = current?.kind === "start";
  // The start cue does not require a valid comparison, even if both withdrew.
  const openingCue = leg === 1 && elapsed === 0 && board.leg === 1 && board.second === 0 &&
    (phase === "waiting" || phase === "no-record") && values.blue === 0 && values.white === 0;
  const handoffStart = leg > 1 && elapsed === 0 &&
    (phase === "waiting" && board.leg === leg || phase === "confirmed" && board.leg === leg - 1);
  const gap = current && !start && current.kind !== "confirmed" ? current.gap : undefined;
  const detail = !final && gap !== undefined ? context(points, gap) : undefined;
  const label = {
    live: gap === undefined ? "更新待ち" : "速報", stale: "更新待ち", waiting: "速報待ち",
    collecting: "第" + board.leg + "区 集計中", confirmed: "速報待ち",
    "no-record": "両者記録なし", finalizing: "最終集計中", final: "確定",
  }[phase];
  const pending = phase === "finalizing" && Array.from({ length: relay.teamSize }, (_, i) => i + 1)
    .filter(i => !relay.watch?.results.some(row => row.leg === i));
  const showScore = final || (board.leg <= leg && phase !== "confirmed");
  const recapOnly = split && !board.second && split.blue === values.blue && split.white === values.white;
  const chart = !!points.length && (!final || gap !== undefined && points.some(p => p.kind === "live"));
  return <div className="relay-duel" data-state={final ? "final" : gap !== undefined ? "live" : "pending"}>
    {countdown ? <Countdown relay={relay} leg={leg} remaining={remaining} heading={heading} /> : <>
      <div className="relay-top">
        <h2 id={heading}><span role="status" className="relay-phase">{label}</span>
          {final ? "打鍵リレーの結果" : <span>第{leg}区{leg === relay.teamSize ? "　アンカー" : "　全" + relay.teamSize + "区"}</span>}
        </h2>
        <p role="timer">{final ? "試合終了" : remaining ? <>残り<strong className="font-mono">{remaining}</strong>秒</> : "打鍵終了"}</p>
      </div>
      <div className="relay-hero" data-wide={gap !== undefined && Math.abs(gap) >= 100_000}>
        {final ? <p className="relay-lead" role="status">
          {outcome && <Verdict outcome={outcome} headline />}
          {gap !== undefined && (gap === 0 ? <span>同点</span> :
            <span><strong className="font-mono">{Math.abs(gap).toLocaleString("ja-JP")}</strong>点差</span>)}
        </p> : <p className="relay-lead">
          {gap !== undefined ? <Lead gap={gap} /> :
            <span className="relay-word">{start || openingCue || handoffStart ? "スタート" : "点差　—"}</span>}
        </p>}
        {pending && pending.length > 0 && <p>未確定　{pending.map(i => "第" + i + "区").join("、")}</p>}
        {detail && <p>{detail}</p>}
      </div>
    </>}
    {split && <Confirmation key={split.leg} split={split} clock={clock} />}
    {handoff && <p className="relay-collect" role="status">{handoff}</p>}
    {!countdown && <div className="relay-detail">
      {showScore && <>
        <div className="relay-score-head">
          <h3>累計得点</h3>
          {!final && <span>{asOf(board)}{(phase === "collecting" || phase === "finalizing") && "・未確定"}</span>}
        </div>
        {!recapOnly && <ScoreBands values={values} outcome={final ? outcome : undefined}
          noRecord={final ? noRecord : undefined} showDifference={false} live={!final}
          showBars={start || gap !== undefined} />}
        {!final && !!noRecord?.length && phase !== "no-record" && <p className="relay-missing">
          第{board.leg}区・{noRecord.length === 2 ? "両者記録なし" : teamNames[noRecord[0]] + "は記録なし"}
        </p>}
      </>}
      {!final && <Order relay={relay} leg={leg} />}
      {chart && <RelayChart {...options} setOptions={setOptions} points={points} inPlay={!final && remaining > 0}
        current={!!current && current.kind !== "confirmed"} leg={final ? board.leg : leg} size={relay.teamSize} />}
    </div>}
  </div>;
}
