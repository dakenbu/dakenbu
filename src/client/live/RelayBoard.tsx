import { useEffect, useState, type ReactNode } from "react";
import { relayTiming, type RelayScoreboard, type RelayView } from "../../shared/relay";
import { ScoreBands } from "./ExchangeBoard";
import { MultiRelayBoard, type RelayMonitor } from "./MultiRelayBoard";
import { useTarget } from "./TemporaryName";
import { TeamLabel, Verdict } from "./TeamLabel";
import { teamNames, teams } from "./exchange";
import type { LiveSession } from "./session";

type RelayProps = { relay: RelayView; session: LiveSession | RelayMonitor };
const reasons = {
  absent: "欠場のため加点なし", withdrawn: "棄権のため加点なし", missing: "未提出のため加点なし",
  empty: "正打なしのため加点なし", failed: "開始できず加点なし", invalid: "有効な記録がないため加点なし",
};

function RelaySeat({ relay, session, leg = relay.leg }: { relay: RelayView; leg?: number; session:LiveSession }) {
  const { me, id } = relay;
  const { attempt, paused, joining, view } = session.snapshot();
  const target = useTarget({ id, version: me?.seatVersion });
  if (!me) return null;
  if (me.absent) return <p role="status" className="mt-3 text-sm font-bold">
    第{me.leg}区の開始前に準備を確認できなかったため、欠場となりました。
  </p>;
  if (me.leg <= leg) {
    if (attempt?.number !== me.leg || relay.watch?.results.some(row => row.leg === me.leg)) return null;
    return <p role="status" className="mt-3 text-sm text-ink-muted">
      {attempt.outcome === "checking" ? "記録を送信しています…" :
        attempt.outcome === "accepted" || attempt.outcome === "empty" ? "記録が届きました。" : "提出結果は区間の確定後にご確認ください。"}
    </p>;
  }
  const elsewhere = me.seat === "elsewhere";
  return <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 bg-pine-tint px-3 py-3 text-sm">
    <div role="status">
      <p className="font-bold text-pine-dark">
        <TeamLabel team={me.team} /> 第{me.leg}区　{me.leg === leg + 1 ? "次はあなたの番" : "あなたの出番を待っています"}
      </p>
      <p className="mt-1 text-balance">{elsewhere ? "打鍵に使うタブに戻ってください。" :
        paused ? "離席中です。前の区間が終わるまでに準備を済ませてください。" :
        me.ready ? "準備OK。このままお待ちください。" : "打鍵の準備中です…"}</p>
    </div>
    {elsewhere && !view?.temporary?.hostingElsewhere ?
      <button type="button" className="btn-keycap-light min-h-11 px-4 font-bold" disabled={!!joining}
        {...target.bind} onClick={() => session.transfer(target.consume())}>
        {joining ? "移動を確認中" : "このタブに移す"}
      </button> :
      !elsewhere && paused && <button type="button" className="btn-keycap min-h-11 px-4 font-bold" onClick={session.resume}>
        待機に戻る
      </button>}
  </div>;
}

// The clock and batting order keep moving while the previous leg is
// collected. Only the room's simultaneous snapshot can change the points.
function RelayClock({ relay, session, children }: RelayProps & { children?: (leg: number) => ReactNode }) {
  const { firstStartsAt, lineup, teamSize } = relay;
  const [elapsed, setElapsed] = useState(() => Math.floor((session.now() - firstStartsAt) / 1000));
  useEffect(() => {
    const timer = window.setInterval(() => {
      const seconds = Math.floor((session.now() - firstStartsAt) / 1000);
      setElapsed(previous => Math.max(previous, seconds));
    }, 100);
    return () => window.clearInterval(timer);
  }, [session, firstStartsAt]);
  let timing = relayTiming(firstStartsAt, relay.leg);
  const now = Math.max(timing.countdownAt, firstStartsAt + elapsed * 1000);
  while (now >= timing.endsAt && timing.leg < teamSize) timing = relayTiming(firstStartsAt, timing.leg + 1);
  const { leg, startsAt, endsAt } = timing;
  const countdown = now < startsAt;
  const remaining = Math.max(0, Math.ceil(((countdown ? startsAt : endsAt) - now) / 1000));
  const next = leg < teamSize;
  return <>
    <div className="flex flex-wrap items-baseline justify-between gap-x-4">
      <h2 id="relay-heading" className="text-lg font-bold sm:text-xl">第{leg}区
        <span className="ml-2 text-sm text-ink-muted">{next ? "全" + teamSize + "区" : "アンカー"}</span>
      </h2>
      <p className="font-bold text-pine" role="timer">
        {countdown ? leg === 1 ? "開始まで" : "交代まで" : "残り"}
        <strong className="mx-1 font-mono text-3xl sm:text-4xl">{remaining}</strong>秒
      </p>
    </div>
    <div className="my-3 h-1 bg-rule" aria-hidden>
      <div className="h-full bg-pine" style={{ width: (countdown ? 100 : remaining * 100 / 60) + "%" }} />
    </div>
    {children ? children(leg) : <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 text-sm">
      {[leg, ...(next ? [leg + 1] : [])].map(position =>
        <div key={position} className={position === leg ? "contents text-base font-bold sm:text-lg" : "contents text-ink-muted"}>
          <bdi className="break-all">{lineup.blue[position - 1]}</bdi>
          <span className="text-xs font-bold text-ink-muted">{position === leg ? "打者" : "次"}</span>
          <bdi className="break-all">{lineup.white[position - 1]}</bdi>
        </div>)}
    </div>}
  </>;
}

function Status({ board, relay }: { board: RelayScoreboard; relay: RelayView }) {
  const { phase, leg, second } = board;
  if (phase === "final") return null;
  const pending = phase === "finalizing" && Array.from({ length: relay.teamSize }, (_, i) => i + 1)
    .filter(i => !relay.watch?.results.some(row => row.leg === i));
  const label = {
    live: "速報", waiting: "速報待ち", stale: "更新待ち", collecting: "第" + leg + "区 集計中",
    "no-record": "両者記録なし", confirmed: "第" + leg + "区まで確定", finalizing: "最終集計中",
  }[phase];
  return <div className="mt-5 flex flex-wrap items-baseline justify-center gap-x-3 gap-y-1 text-sm">
    <strong className="text-pine">{label}</strong>
    <span className="text-ink-muted">累計得点{phase !== "confirmed" &&
      `　第${leg}区${second ? "・" + second + "秒時点" : "開始時点"}`}</span>
    {pending && <p className="w-full text-xs text-ink-muted">未確定　{pending.map(i => "第" + i + "区").join("、")}</p>}
  </div>;
}

function Difference({ board }: { board: RelayScoreboard }) {
  const { phase, gap, leader, noRecord, leg } = board;
  const final = phase === "final";
  const comparable = (phase === "live" || phase === "confirmed" || final) && gap !== undefined && leader;
  if (final && !comparable) return null;
  return <div className="mt-3">
    <p className="text-lg font-bold sm:text-xl">
      {!comparable ? "点差　—" : leader === "draw" ? "同点" :
        final ? gap.toLocaleString() + "点差" :
        <><TeamLabel team={leader} />が<span className="mx-1 font-mono">{gap.toLocaleString()}</span>点リード</>}
    </p>
    {!final && !!noRecord?.length && phase !== "no-record" && <p className="mt-1 text-sm text-ink-muted">
      第{leg}区・{noRecord.length === 2 ? "両者記録なし" : teamNames[noRecord[0]] + "は記録なし"}
    </p>}
  </div>;
}

function LegResults({ relay }: { relay: RelayView }) {
  const results = relay.watch?.results;
  if (!results?.length) return null;
  return <table className="mt-5 w-full table-fixed border-separate border-spacing-0 text-center text-sm">
    <caption className="mb-2 text-left font-bold">確定した区間</caption>
    <thead>
      <tr>
        <th scope="col" className="exchange-band py-1" data-exchange-team="blue">青</th>
        <th scope="col" className="w-14 bg-paper-sub text-xs">区間</th>
        <th scope="col" className="exchange-band py-1" data-exchange-team="white">白</th>
      </tr>
    </thead>
    <tbody>
      {results.map(({ leg, status, recalculated }) => {
        const player = (team: typeof teams[number]) => {
          const result = status[team];
          const me = relay.me?.team === team && relay.me.leg === leg;
          return <td className={`border-b border-rule px-1 py-2 ${me ? "bg-pine-tint" : ""}`}>
            <bdi className="break-all font-bold">{relay.lineup[team][leg - 1]}</bdi>
            {me && <small className="ml-1 font-bold text-pine">自分</small>}
            <p className="mt-0.5 text-xs text-ink-muted">
              {result === "accepted" ? recalculated.includes(team) ? "提出記録で再計算" : "記録あり" : reasons[result]}
            </p>
          </td>;
        };
        return <tr key={leg}>
          {player("blue")}
          <th scope="row" className="border-b border-rule text-xs">第{leg}区</th>
          {player("white")}
        </tr>;
      })}
    </tbody>
  </table>;
}

export function RelayBoard({ relay, session, board }: RelayProps & { board: RelayScoreboard }) {
  const final = board.phase === "final";
  const field = (leg: number) => <>
    {!final && "transfer" in session && <div className="text-center"><RelaySeat relay={relay} session={session} leg={leg} /></div>}
    <MultiRelayBoard relay={relay} board={board} leg={leg} session={session} reasons={reasons} />
  </>;
  return <section className={final ? "relay-board live-sheet my-5 p-4 sm:p-7" : "relay-board live-sheet live-stage"}
    aria-labelledby={final ? "live-results" : "relay-heading"} data-phase={board.phase}
    data-leg={board.leg} data-second={board.second} data-teams={relay.teamCount}>
    {board.multi ? final ? field(relay.leg) : <RelayClock relay={relay} session={session}>{field}</RelayClock> : <>
    <div className="text-center">
      {final ? <>
        <h2 id="live-results" className="text-lg font-bold">打鍵リレーの結果</h2>
        {board.outcome && <p className="mt-2 text-3xl font-bold" role="status"><Verdict outcome={board.outcome} headline /></p>}
      </> : <RelayClock relay={relay} session={session} />}
      <Status relay={relay} board={board} />
      <ScoreBands values={board.values} outcome={final ? board.outcome : undefined} noRecord={final ? board.noRecord : undefined} />
      <Difference board={board} />
      {!final && "transfer" in session && <RelaySeat relay={relay} session={session} />}
    </div>
    <LegResults relay={relay} />
    </>}
  </section>;
}
