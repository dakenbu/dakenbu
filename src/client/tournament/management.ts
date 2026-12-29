import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { MatchInput, TournamentCommand, TournamentDetail, TournamentInput, TournamentListResponse, TournamentMatch, TournamentResponse } from "../../shared/tournament";
import { enabledForTournament, matchOutcomeLabel, tournamentDeadlines } from "../../shared/tournament";
import type { Control, LiveScope } from "../../shared/tournament/live";
import { navigate } from "../lib/router";
import type { matchFields } from "./forms";
import { latestTime, listPath, onResume, startRequestClock } from "./parts";
import { management, ManagementError } from "./transport";
import type { CreationCheck, Identity } from "./use-session";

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

type OwnerData = (TournamentListResponse | TournamentResponse) & ReturnType<typeof startRequestClock> & { deadlines: number[]; stale?: boolean };

function invalidations() {
  try { return new BroadcastChannel("dakenbu-tournament-invalidated"); }
  catch { return; } // Blocked storage. The next focus or poll still rechecks access.
}

// The list and all other controls still remount per login. Keep only the
// creation request and its outcome above that boundary, never list data.
export function useCreation(identity: Identity, enabled: boolean) {
  const {session, verifyCreator, currentCreator, creator, suspendLogin} = identity;
  const pending = useRef<(CreationCheck & {controller:AbortController}) | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [revision, refresh] = useState(0);
  const [refused, setRefused] = useState<typeof session>();

  useLayoutEffect(() => {
    setRefused(undefined);
    setBusy(false);
    setNotice("");
    return () => {
      pending.current?.controller.abort();
      pending.current = undefined;
    };
  }, [creator, enabled]);

  // Retire the old list immediately. Only this operation may wait for a
  // fresh login, and a second refusal must not start a retry loop.
  const recoverList = useCallback(() => {
    const operation = pending.current;
    if (!operation || !session || operation.recovery) return false;
    operation.recovery = suspendLogin(session);
    return !!operation.recovery;
  }, [session, suspendLogin]);

  async function save(input: TournamentInput) {
    // The old form can still receive a submit before React commits a renewed login.
    if (!enabled || pending.current || !session?.userId || !currentCreator(session.userId)) return;
    const expectedUserId = session.userId;
    const operation: CreationCheck & {controller:AbortController} = {controller:new AbortController()};
    pending.current = operation;
    const {signal} = operation.controller;
    setBusy(true);
    setNotice("");
    try {
      const login = await verifyCreator(expectedUserId, signal, operation);
      if (operation.recovery && !await operation.recovery) return;
      if (!login && !signal.aborted) setNotice("大会の作成指示は送信していません。「大会を作る」からやり直してください。");
      if (!login || signal.aborted || !currentCreator(expectedUserId)) return;
      const clock = startRequestClock();
      let result: TournamentResponse | ManagementError;
      try {
        operation.sent = true;
        const reply = await management(signal, undefined, {expectedUserId, input});
        result = "tournament" in reply ? reply : new ManagementError(503);
      } catch (e) {
        result = e instanceof ManagementError ? e : new ManagementError(503);
      }
      clock.elapsed();
      if (signal.aborted) return;
      if (result instanceof ManagementError) {
        if (result.status === 401) {
          if (identity.isCurrent(login)) identity.invalidateLogin(login);
          return;
        }
        // A 403 may also come from the origin guard. Drop only the list
        // and its pending reads. A fresh GET decides organizer access.
        if (result.status === 403 && identity.isCurrent(login)) flushSync(() => setRefused(login));
      }
      const confirmed = await verifyCreator(expectedUserId, signal, operation);
      if (operation.recovery && !await operation.recovery) return;
      if (signal.aborted) return;
      // A failed check hides this notice until the same account returns.
      // Never retain tournament details or replay a POST to recover a reply.
      const verified = confirmed && currentCreator(expectedUserId);
      if (result instanceof ManagementError) {
        setNotice(result.message);
        if (result.status !== 400 && result.status !== 403) refresh(n => n + 1);
      } else if (verified && result.tournament.expiresAt > latestTime({now:result.now, ...clock})) {
        navigate(listPath + "/" + result.tournament.id);
      } else {
        setNotice("大会を作成しました。大会一覧をご確認ください。");
        refresh(n => n + 1);
      }
    } finally {
      if (!signal.aborted) {
        pending.current = undefined;
        setRefused(undefined);
        setBusy(false);
      }
    }
  }
  return {busy, notice, revision, save, recoverList, checkingAccess: enabled && !!refused && refused === session};
}

const unsentEdit = "入力中の変更は保存されていません。最新の内容から編集し直してください。";
const checkEdit = "試合の保存結果を確認できません。もう一度保存する前に、試合一覧で最新の内容をご確認ください。";
const readError = "最新の大会情報を取得できませんでした。「最新の状態を読み直す」を押してください。";

export type MatchDraft = {id:string; version:number; fields:React.RefObject<ReturnType<typeof matchFields>>};
export type MatchAddition = {kind:"new"; listVersion:number; fields:MatchDraft["fields"]};
export type MatchEdits = {draft?:MatchDraft; adding?:{editor:MatchAddition; stale:boolean; resume?:boolean}; unconfirmed?:boolean};

export function matchFor(tournament: TournamentDetail, room: LiveScope) {
  if (tournament.id !== room.tournamentId) return;
  return tournament.matches.find(m => m.id === room.matchId && m.generation === room.generation);
}

type ManagementOptions = {
  currentControl: React.RefObject<Control | undefined>;
  onReplaced: (room: LiveScope) => void;
  onUnavailable: () => void;
  recoverList?: () => boolean;
};

export function useManagement(identity: Identity, id: string | undefined, edits: React.RefObject<MatchEdits>,
  {currentControl, onReplaced, onUnavailable, recoverList}: ManagementOptions) {
  const {session, verify, logout, isCurrent, check} = identity;
  const [data, setData] = useState<OwnerData>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [revision, setRevision] = useState(0);
  const pending = useRef<AbortController | null>(null);
  const pendingClock = useRef<ReturnType<typeof startRequestClock> | null>(null);
  useLayoutEffect(() => onResume(() => pendingClock.current?.elapsed()), []);
  const writing = useRef(false);
  const pendingEdit = useRef<{reread:boolean} | null>(null);
  const [editNotice, setEditNotice] = useState("");
  const invalid = useRef(false);
  const end = useRef(onUnavailable);
  end.current = onUnavailable;

  const revoke = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    invalid.current = true;
    edits.current = {};
    setEditNotice("");
    setData(undefined);
    setBusy(false);
    setError("この大会の閲覧は終了しました。");
    end.current();
  }, [edits]);
  const update = useCallback(async function update(input?: TournamentCommand, silent = false, force = false) {
    if (!session?.userId || !isCurrent(session) || invalid.current || (pending.current && ((!force && silent) || writing.current))) return false;
    pending.current?.abort();
    writing.current = !!input;
    const saving = input?.op === "editMatch" ? {reread:false} : null;
    if (input) setEditNotice("");
    const controller = new AbortController();
    const {signal} = controller;
    pending.current = controller;
    if (!silent) {
      setBusy(true);
      setError("");
    }
    let saved = false;
    try {
      if (input && (!await verify(session, signal) || signal.aborted || !isCurrent(session))) return false;
      if (input?.op === "add" && edits.current.adding) {
        // Keep the mounted form registered for a validation refusal. An
        // interrupted POST may have succeeded, so drop it before a handoff.
        const submitted = edits.current;
        signal.addEventListener("abort", () => { submitted.adding = undefined; }, {once:true});
      } else if (input) edits.current = {};
      pendingEdit.current = saving;
      for (let attempt = 0; attempt < 2; attempt++) {
        const clock = startRequestClock();
        pendingClock.current = clock;
        // An old response permits a new read, never a replay of the write.
        const response = await management(signal, id, attempt ? undefined : input);
        if (signal.aborted || !isCurrent(session)) return false;
        if (input?.op === "add") edits.current.adding = undefined;
        if ("ok" in response) {
          const channel = invalidations();
          channel?.postMessage(id);
          channel?.close();
          revoke();
          navigate(listPath, {replace:true});
          return true;
        }
        // Preserve a gap seen at receipt even if the clock changes during verification.
        clock.elapsed();
        // Verification can unmount this owner before it returns.
        if (saving && !saved) edits.current = {unconfirmed:true};
        // A newer director can retire this control immediately. Keep the
        // response private until this same request finishes verification.
        const held = currentControl.current;
        if (held && "tournament" in response && response.tournament.id === id &&
            response.tournament.expiresAt > latestTime({now:response.now, ...clock})) {
          const match = matchFor(response.tournament, held);
          if (match?.status === "open" && (match.controlGeneration ?? 0) > held.controlGeneration) {
            flushSync(() => {
              setData(undefined);
              setBusy(true);
              onReplaced(held);
            });
          }
        }
        if (!await verify(session, signal) || signal.aborted || !isCurrent(session)) return false;
        if (saving) {
          edits.current = {};
          saved = true;
          setEditNotice("試合の変更を保存しました。");
          // A handoff invalidates the snapshot, even if the edit succeeded.
          if (saving.reread) return true;
        }
        if ("editSaved" in response) {
          // Keep the director and deadline while fetching a newly authorized snapshot.
          if (!saving) throw new ManagementError(503);
          setData(previous => previous && {...previous, stale:true});
          setRevision(n => n+1);
          saving.reread = true;
          return true;
        }
        const items = "tournament" in response ? [response.tournament] : response.tournaments;
        const deadlines = items.map(t => t.expiresAt);
        const now = latestTime({ now: response.now, ...clock });
        if (deadlines.some(end => !(end > now))) {
          if ("tournament" in response) {
            edits.current.draft = undefined;
            edits.current.adding = undefined;
          }
          setData(undefined);
          if (!attempt) continue;
          if ("tournament" in response) throw new ManagementError(503);
          response.tournaments = response.tournaments.filter(t => t.expiresAt > now);
        }
        setData({ ...response, ...clock, deadlines });
        if (edits.current.unconfirmed) {
          edits.current = {};
          setEditNotice(checkEdit);
        }
        setBlocked(false);
        if (silent) setError(previous => previous === readError ? "" : previous);
        if (!silent && (input || !(edits.current.draft || edits.current.adding?.stale))) setRevision(n => n+1);
        return true;
      }
      return false;
    } catch (e) {
      if (signal.aborted || !isCurrent(session)) return false;
      const failure = e instanceof ManagementError ? e : new ManagementError(503);
      if (input?.op === "add" && failure.status !== 400) edits.current.adding = undefined;
      if (failure.status === 401 || failure.status === 403) {
        edits.current = {};
        setEditNotice("");
        if (saving) saving.reread = false;
      }
      if (failure.status === 401) {
        setData(undefined);
        if (id || input || !recoverList?.()) logout();
        return false;
      }
      if (failure.status === 403) {
        setData(undefined);
        setBlocked(true);
        void check();
        setError("");
        return false;
      }
      if (failure.status === 404) { revoke(); return false; }
      const detailRead = id && !input && !silent;
      if ((failure.status === 409 && !silent) || ((input || detailRead) && failure.status >= 500)) {
        // List changes and reads cannot end the live match. Hide the details
        // without resetting the director, the original clock or the deadline.
        const op = input && "op" in input ? input.op : undefined;
        if (detailRead || op === "editMatch" || op === "add" || op === "reorder" || op === "remove") {
          setData(previous => previous && {...previous, stale:true});
        } else setData(undefined);
        if (!detailRead || !(edits.current.draft || edits.current.adding?.stale)) setRevision(n => n+1);
      }
      if (saved || (id && !input && (failure.status === 409 || failure.status >= 500))) {
        setError(readError);
      } else if (saving && failure.status === 409) {
        setEditNotice("別の画面で変更がありました。試合の変更は保存されませんでした。最新の試合一覧から「編集」を押してやり直してください。");
      } else if (saving && failure.status >= 500) {
        setEditNotice(checkEdit);
      } else if (saving?.reread) setEditNotice(failure.message);
      else setError(failure.message);
      return false;
    } finally {
      if (!signal.aborted) {
        setBusy(false);
        pending.current = null;
        pendingClock.current = null;
        writing.current = false;
        pendingEdit.current = null;
        if (saving?.reread) void update();
      }
    }
  }, [session, id, verify, logout, revoke, isCurrent, check, recoverList, edits, currentControl, onReplaced]);

  // Hide the old view immediately. For an edit already sent, wait for
  // its outcome before reading so a GET cannot race ahead of the write.
  const recheck = useCallback(() => {
    if (!session || !isCurrent(session) || invalid.current) return;
    setData(undefined);
    void check();
    if (pendingEdit.current) {
      pendingEdit.current.reread = true;
      setEditNotice("試合の変更を保存できたか確認しています。");
      return;
    }
    if (edits.current.draft) {
      edits.current = {};
      setEditNotice(previous => previous || unsentEdit);
    }
    pending.current?.abort();
    pending.current = null;
    void update();
  }, [session, isCurrent, check, update, edits]);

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
  return { data, busy, blocked, revision, error, editNotice, setEditNotice, edits, update, recheck, invalid: invalid.current };
}
