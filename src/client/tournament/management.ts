import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MatchInput, TournamentCommand, TournamentDetail, TournamentInput, TournamentListResponse, TournamentMatch, TournamentResponse } from "../../shared/tournament";
import { enabledForTournament, matchOutcomeLabel, tournamentDeadlines } from "../../shared/tournament";
import { navigate } from "../lib/router";
import { latestTime, listPath } from "./parts";
import { management, ManagementError } from "./transport";
import type { Identity } from "./use-session";

const reasons: Record<string,string> = {
  signup:"開始期限を過ぎました", absence:"進行画面との通信が途切れました", timeout:"閉室時刻になりました",
  lost:"試合の進行を続けられませんでした", quota:"開室枠が失効しました", manual:"運営者が試合を取りやめました",
  abort:"結果を保存せずに閉室しました",
};
export function matchStatus(match: TournamentMatch) {
  if (match.outcome) {
    const reason = match.reason && Object.hasOwn(reasons, match.reason) && reasons[match.reason];
    return matchOutcomeLabel[match.outcome] + (reason ? "　" + reason : "");
  }
  if (match.status === "closed") return "記録確認中";
  if (match.status === "opening") return "開室を確認中";
  if (match.status === "pending") return "未開室";
  switch (match.phase) {
    case "saving": return "保存待ち";
    case "checking": return "確認中";
    case "failed": return "未保存";
    case "playing": return "競技中";
    case "break": return "次の回の準備中";
    case "published": return "発表済み";
    default: return "募集中";
  }
}

export function rematch({name, config, packId, passcodeRequired}: TournamentMatch): MatchInput {
  return { name: name.slice(0, 75).replace(/[\ud800-\udbff]$/, "") + "（再試合）", config, packId, passcodeRequired };
}

export function availableActions(t: TournamentDetail, now: number) {
  const {lastOpenAt, endsAt} = tournamentDeadlines(t.createdAt, t.openedAt);
  const ended = t.status === "ended" || now >= t.expiresAt || (endsAt !== null && now >= endsAt);
  const active = t.matches.find(m => m.status === "open");
  const opening = t.matches.some(m => m.status === "opening");
  const resolving = t.matches.some(m => m.status === "closed" && !m.outcome);
  const free = !ended && !active && !opening && !resolving;
  return {
    ended, active, opening, resolving, edit: !ended && !opening && t.status === "draft",
    finish: free && t.status === "active",
    open: free && (lastOpenAt === null || now <= lastOpenAt),
    pending: t.matches.filter(m => m.status === "pending" && enabledForTournament(m.config)),
  };
}

export function movePending(t: TournamentDetail, id: string, direction: -1 | 1) {
  const order = t.matches.map(m => m.id);
  const pending = t.matches.filter(m => m.status === "pending");
  const index = pending.findIndex(m => m.id === id);
  const other = pending[index + direction];
  if (index === -1 || !other) return;
  const from = order.indexOf(id);
  const to = order.indexOf(other.id);
  [order[from], order[to]] = [order[to], order[from]];
  return order;
}

type OwnerData = (TournamentListResponse | TournamentResponse) & { requestedAt: number; deadlines: number[] };
type Input = TournamentCommand | TournamentInput;
function invalidations() {
  try { return new BroadcastChannel("dakenbu-tournament-invalidated"); }
  catch { return; } // Blocked storage. The next focus or poll still rechecks access.
}

export function useManagement(identity: Identity, id: string | undefined, onUnavailable: () => void) {
  const {session, verify, logout} = identity;
  const [data, setData] = useState<OwnerData>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [revision, setRevision] = useState(0);
  const pending = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const invalid = useRef(false);
  const end = useRef(onUnavailable);
  end.current = onUnavailable;

  const revoke = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    invalid.current = true;
    setData(undefined);
    setBusy(false);
    setError("この大会の閲覧は終了しました。");
    end.current();
  }, []);
  const update = useCallback(async (input?: Input, silent = false, force = false) => {
    if (!session?.userId || invalid.current || (pending.current && ((!force && silent) || writing.current))) return false;
    pending.current?.abort();
    writing.current = !!input;
    const controller = new AbortController();
    const {signal} = controller;
    pending.current = controller;
    if (!silent) {
      setBusy(true);
      setError("");
    }
    try {
      if (input && !await verify(session, signal)) return false;
      for (let attempt = 0; attempt < 2; attempt++) {
        const requestedAt = performance.now();
        // An old response permits a new read, never a replay of the write.
        const response = await management(signal, id, attempt ? undefined : input);
        if (signal.aborted) return false;
        if ("ok" in response) {
          const channel = invalidations();
          channel?.postMessage(id);
          channel?.close();
          revoke();
          navigate(listPath, {replace:true});
          return true;
        }
        if (!await verify(session, signal) || signal.aborted) return false;
        const items = "tournament" in response ? [response.tournament] : response.tournaments;
        const deadlines = items.map(t => t.expiresAt);
        const now = latestTime({ now: response.now, requestedAt });
        if (deadlines.some(end => !(end > now))) {
          setData(undefined);
          if (!attempt) continue;
          if ("tournament" in response) throw new ManagementError(503);
          response.tournaments = response.tournaments.filter(t => t.expiresAt > now);
        }
        if (!id && input && "tournament" in response) {
          navigate(listPath + "/" + response.tournament.id);
        } else {
          setData({ ...response, requestedAt, deadlines });
          setBlocked(false);
          if (!silent) setRevision(n => n+1);
        }
        return true;
      }
      return false;
    } catch (e) {
      if (signal.aborted) return false;
      const failure = e instanceof ManagementError ? e : new ManagementError(503);
      if (failure.status === 401) {
        setData(undefined);
        logout();
      }
      if (failure.status === 403) {
        setData(undefined);
        setBlocked(true);
        setError("");
        return false;
      }
      if (failure.status === 404) { revoke(); return false; }
      if ((failure.status === 409 && !silent) || (input && failure.status >= 500)) {
        setData(undefined);
        setRevision(n => n+1);
      }
      setError(failure.message);
      return false;
    } finally {
      if (!signal.aborted) {
        setBusy(false);
        pending.current = null;
        writing.current = false;
      }
    }
  }, [session, id, verify, logout, revoke]);

  useLayoutEffect(() => {
    const channel = invalidations();
    if (channel) channel.onmessage = event => {
      if (id && event.data === id) revoke();
      else if (!id) {
        if (!writing.current) pending.current?.abort();
        if (!writing.current) pending.current = null;
        setData(undefined);
        void update();
      }
    };
    return () => {
      channel?.close();
      pending.current?.abort();
      pending.current = null;
    };
  }, [id, update, revoke]);
  useEffect(() => {
    void update();
    const focus = () => void update(undefined, true);
    const timer = setInterval(() => { if (!document.hidden) focus(); }, id ? 5000 : 15000);
    window.addEventListener("focus", focus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", focus);
    };
  }, [update]);
  return { data, busy, blocked, revision, error, update, invalid: invalid.current };
}
