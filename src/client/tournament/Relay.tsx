import { useCallback, useLayoutEffect, useReducer, useState } from "react";
import { flushSync } from "react-dom";
import { boardNow, boardTiming, watchWindow } from "./relay-watch";
import { exchangeTeams, mapTeams } from "../../shared/exchange";
import type { RelayView } from "../../shared/relay";
import type { RaceResult, Runner } from "../../shared/tournament/relay";
import { RelayBoard } from "../live/RelayBoard";
import { ScoreBands, TeamLabel, Verdict } from "../live/TeamLabel";
import type { Link } from "./connection";

const reason = {
  empty: "正打なし",
  missing: "未提出",
  withdrawn: "棄権",
  absent: "欠場",
  invalid: "無効",
  failed: "開始できず",
};

function Splits({ rows, self }: { rows?: Runner[]; self?: number }) {
  if (!rows?.length) return null;
  return (
    <div className="space-y-4">
      {[...new Set(rows.map((p) => p.leg))].map((leg) => (
        <section key={leg}>
          <h3 className="border-b border-ink pb-2 font-bold">第{leg}区の個人得点表</h3>
          <ul className="divide-y divide-rule">
            {rows
              .filter((row) => row.leg === leg)
              .map((row) => (
                <li key={row.number} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                  <span className="min-w-0 break-all">
                    <TeamLabel team={row.team} />　<bdi>{row.name}</bdi>
                    {row.number === self && "（自分）"}
                    <span className="ml-2 text-xs text-ink-muted">選手番号 {row.number}</span>
                  </span>
                  {row.status === "accepted" ? (
                    <strong className="font-mono">{row.score.toLocaleString("ja-JP")}点</strong>
                  ) : (
                    <span className="text-ink-muted">{reason[row.status]}</span>
                  )}
                </li>
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// Recheck both access and the next comparison deadline before paint,
// even when only the child clock would otherwise update.
function useWatch({ view, clock, reconnecting, expired }: Link, me?: RelayView["me"]) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const race = view?.race;
  const config = view?.match.config;
  const watch = !reconnecting && race?.watch && view && config?.mode === "relay" &&
    watchWindow(view, clock)?.before !== false && !expired?.() ? race.watch : undefined;
  let visible = watch;
  let deadline = Infinity;
  if (watch && view && race && config?.mode === "relay") {
    const now = boardNow(clock);
    if (!Number.isFinite(now)) visible = undefined;
    else {
      const timing = boardTiming(clock, view);
      const context = { ...config, firstStartsAt: race.firstStartsAt, me };
      const comparison = timing.update(view.role, context, watch.board, now);
      const board = comparison.board;
      deadline = comparison.deadline;
      // Collection and handoff are announced by the tournament room.
      // At the local finish remove comparisons without advancing its phase.
      const ended = board.phase === "collecting" || board.phase === "finalizing";
      // A confirmed total belongs only to the leg the room announced.
      const phase = watch.board.phase === "confirmed" && board.leg > watch.board.leg
        ? "waiting" : watch.board.phase;
      visible = { ...watch, board: ended ? { ...board, phase } : board };
    }
  }
  useLayoutEffect(() => {
    if (!view || !visible) return;
    const changed = () => watchWindow(view, clock)?.before === false || boardNow(clock) >= deadline;
    // A concurrent render may have crossed the cutoff before commit.
    if (changed()) return redraw();
    const check = () => {
      if (changed()) flushSync(redraw);
    };
    let frame: number;
    const tick = () => {
      frame = requestAnimationFrame(tick);
      check();
    };
    frame = requestAnimationFrame(tick);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    window.addEventListener("focus", check);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("focus", check);
    };
  });
  return visible;
}

// The director and player sockets update independently. Track only mounted
// team announcements in this tab, never the personal rows or the link.
const directorBoards = new Map<string, number>();
const listeners = new Set<() => void>();
function useDuplicateBoard(key?: string) {
  const [duplicate, setDuplicate] = useState(false);
  useLayoutEffect(() => {
    if (!key) return;
    // Both sockets can change in one commit. Check again before paint
    // even if the director registered the new board before we subscribed.
    const check = () => setDuplicate(directorBoards.has(key));
    listeners.add(check);
    check();
    return () => { listeners.delete(check); };
  }, [key]);
  return !!key && duplicate;
}

function changeBoard(key: string, delta: number) {
  const count = (directorBoards.get(key) ?? 0) + delta;
  if (count) directorBoards.set(key, count);
  else directorBoards.delete(key);
  listeners.forEach(listener => listener());
}

export function RunningRelay({ link, rowsOnly, showRelay, directorVisible }: {
  link: Link; rowsOnly?: boolean; directorVisible?: boolean; showRelay?: (visible: boolean) => void;
}) {
  const view = link.view;
  const race = view?.race;
  const config = view?.match.config;
  const index = view?.roster.findIndex(r => view.role === "director" ? r.organizer : r.self) ?? -1;
  const runner = view?.roster[index];
  const me: RelayView["me"] = runner && view && {
    team: runner.team!, leg: runner.leg!, ready: runner.confirmed, seat: "here", seatVersion: view.revision,
  };
  const watch = useWatch(link, me);
  const now = useCallback(() => link.clock.now(), [link.clock]);
  const key = watch && view && race && runner?.organizer && (showRelay || directorVisible)
    ? JSON.stringify([view.tournamentId, view.matchId, view.generation, race.firstStartsAt, runner.seatNumber, race.leg, watch.board, watch.results])
    : undefined;
  const duplicate = useDuplicateBoard(directorVisible ? key : undefined);
  const boardVisible = !!watch && !rowsOnly && !duplicate;
  useLayoutEffect(() => {
    if (!boardVisible || !showRelay || !key) return;
    changeBoard(key, 1);
    return () => changeBoard(key, -1);
  }, [boardVisible, showRelay, key]);
  useLayoutEffect(() => {
    if (!boardVisible || !showRelay) return;
    showRelay(true);
    return () => showRelay(false);
  }, [boardVisible, showRelay]);
  if (!watch || !view || !race || config?.mode !== "relay") return null;
  const { roster, role } = view;
  const { teamCount, teamSize } = config;
  const teams = exchangeTeams(teamCount);
  const relay: RelayView = {
    id: view.matchId,
    teamCount,
    teamSize,
    leg: race.leg,
    firstStartsAt: race.firstStartsAt,
    watch,
    lineup: mapTeams(teams, team => Array.from({ length: teamSize }, (_, i) =>
      roster.find(r => r.team === team && r.leg === i + 1)?.name ?? "—")),
    me,
  };
  return (
    <>
      {boardVisible && (
        <RelayBoard
          key={JSON.stringify([view.tournamentId, view.matchId, view.generation, role, runner?.seatNumber, runner?.organizer, race.absent])}
          relay={relay}
          board={watch.board}
          session={{
            now,
            snapshot: () => ({ view: { owner: role === "director" } }),
            focusRelay: (team) => link.race?.({ type: "focus", team }),
          }}
        />
      )}
      <Splits rows={watch.rows} self={index + 1} />
    </>
  );
}

export function RelayResults({
  result,
  individualsOnly,
  self,
}: {
  result: RaceResult;
  individualsOnly?: boolean;
  self?: number;
}) {
  const { outcome, values, noRecord, ranks } = result;
  const teams = exchangeTeams(Object.keys(values).length);
  const leaders = teams.filter((team) => ranks?.[team] === 1);
  return (
    <div className="space-y-4">
      {!individualsOnly && (
        <section className="text-center">
          <h3 className="font-bold">打鍵リレーの結果</h3>
          {outcome === "ranked" ? (
            <>
              <p className="mt-2 text-xl font-bold text-pine">
                {leaders.length > 1 ? "同時優勝" : "優勝"}
                {leaders.map((team) => (
                  <span className="ml-2" key={team}>
                    <TeamLabel team={team} />
                  </span>
                ))}
              </p>
              <ol className="mt-4 divide-y divide-rule">
                {teams.map((team) => (
                  <li key={team} className="flex items-center justify-between gap-2 py-2">
                    <TeamLabel team={team} />
                    {ranks?.[team] ? (
                      <>
                        <b>{ranks[team]}位</b>
                        <span className="font-mono">{values[team].toLocaleString("ja-JP")}点</span>
                      </>
                    ) : (
                      <span>記録なし</span>
                    )}
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <>
              <p className="mt-2 text-2xl font-bold">
                <Verdict outcome={outcome} headline />
              </p>
              <ScoreBands values={values} outcome={outcome} noRecord={noRecord} />
            </>
          )}
        </section>
      )}
      <Splits rows={result.players} self={self} />
    </div>
  );
}
