import { type FormEvent, useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import type {
  RoomMemberInfo,
  RoomPublicInfo,
  RoomTraining,
  ScoreSubmissionPayload,
} from "../../shared/types";
import { PageLinkIcon } from "../components/PageLinkIcon";
import { ScoreResult } from "../components/ScoreResult";
import { TypingGame, type TypingRunSummary } from "../components/TypingGame";
import { beginMemberJoin, readStoredMember, watchStoredMember, withMemberRename, type ActiveAdmission, type Admission } from "../lib/room-member";
import type { KanaSlot } from "../training/kana/history";
import { isCurrentWeek, practiceResult, type PracticeResult } from "../lib/practice";
import { useJstWeek } from "../lib/useJstWeek";
import { randomRequestId } from "../lib/request-id";
import { ApiError, api, canRetryScore } from "../lib/api";
import { getJstWeekKey } from "../../shared/scoring";
import { roomRound } from "../../shared/room-greeting";
import { includeRank, rankName, type TrainingRank } from "../../shared/training-rank";
import { initialPackId, packLinks } from "../../shared/pack-links";
import { Link, navigate, useLocation } from "../lib/router";
import { trainingPage } from "../training/route";

interface RoomPlayPageProps {
  slug: string;
  training?: boolean;
}

// A save can finish after switching views. Merge just its rank into the current membership.
export function withSavedPass(training: RoomTraining, rank: TrainingRank, pass: RoomTraining["passes"][number]): RoomTraining {
  const previous = training.passes.find(p => p.examId === pass.examId);
  if (previous && (!previous.guided || pass.guided)) return training;
  return {
    ...training,
    ...includeRank(training, rank),
    passes: [...training.passes.filter(p => p.examId !== pass.examId), pass],
  };
}

type RoomList = RoomPublicInfo & { listRevision: number; weekKey: string };
type LoadedPack = Awaited<ReturnType<typeof api.getPackWords>> & { listRevision: number };

export function RoomPlayPage({ slug, training = false }: RoomPlayPageProps) {
  const { search } = useLocation();
  const [room, setRoom] = useState<RoomList | null>(null);
  const [roomError, setRoomError] = useState<string | null>(null);
  // Receipts and room totals may straddle Monday midnight. Remember the
  // newest server week even after closing the receipt or changing players.
  const [serverWeekKey, observeWeek] = useReducer(
    (known: string, next: string | undefined) => next && next > known ? next : known, "",
  );
  const [restoring, setRestoring] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [member, setMember] = useState<(RoomMemberInfo & { sessionOnly?: boolean }) | null>(null);
  const [admission, setAdmission] = useState<ActiveAdmission & { kanaSlot: KanaSlot }>();
  const lifetime = useRef<AbortController | null>(null);
  const anonymousToken = admission?.token ?? "";
  const pendingJoin = useRef<AbortController | null>(null);
  const entryRequest = useRef<{ nickname: string; key: string } | null>(null);
  const [nickname, setNickname] = useState("");
  const [renaming, setRenaming] = useState(false);
  const entryToken = useRef<string | undefined>(undefined);
  const [formRevision, resetForm] = useReducer(n => n + 1, 0);
  const [joining, setJoining] = useState<Destination | null>(null);

  useLayoutEffect(() => {
    const cancel = () => {
      entryRequest.current = null;
      pendingJoin.current?.abort();
      pendingJoin.current = null;
      setJoining(null);
      // The right to rename is scoped to the form opened by 名前変更.
      // The admission still owns any writes waiting for the browser lock.
      setRenaming(false);
    };
    window.addEventListener("popstate", cancel);
    window.addEventListener("pagehide", cancel);
    return () => {
      window.removeEventListener("popstate", cancel);
      window.removeEventListener("pagehide", cancel);
      pendingJoin.current?.abort();
      pendingJoin.current = null;
      // A local write already queued for this admission can finish
      // after navigation if its participant is still the same.
      lifetime.current?.abort("left-room");
      lifetime.current = null;
    };
  }, [slug]);

  const rejoin = useCallback((interrupted = false) => {
    entryRequest.current = null;
    pendingJoin.current?.abort();
    pendingJoin.current = null;
    setJoining(null);
    lifetime.current?.abort();
    lifetime.current = null;
    setMember(null);
    setRenaming(false);
    setAdmission(undefined);
    const saved = readStoredMember(slug);
    entryToken.current = saved?.anonymousToken;
    setNickname(saved?.nickname ?? "");
    resetForm();
    setError((interrupted ? "前の入室情報が使えなくなりました。未保存の結果は引き継ぎません。" : "") +
      "参加者を確認するため、もう一度入室してください。");
  }, [slug]);

  // Start observing synchronously with the successful join, before any
  // lazy import. Switching views changes neither the member nor the queue.
  const admit = useCallback((visit: Admission, participant: RoomMemberInfo) => {
    lifetime.current?.abort();
    lifetime.current = visit.end;
    const watch = watchStoredMember(slug, participant.id, visit, () => rejoin(true), name => {
      setNickname(name);
      resetForm(); // Reset an ordinary entry form, but preserve explicit rename edits.
      setMember(current => current && current.id === participant.id ? { ...current, nickname: name } : current);
    }, () => setMember(current => current?.sessionOnly ? { ...current, sessionOnly: false } : current));
    const kanaSlot: KanaSlot = { checkMember: watch.check, currentNickname: watch.currentNickname };
    visit.end.signal.addEventListener("abort", () => kanaSlot.current?.leave(), { once: true });
    setAdmission({ ...visit, kanaSlot, watch, memberId: participant.id });
    setNickname(visit.nickname);
    setMember({ ...participant, nickname: visit.nickname, sessionOnly: !visit.remembered });
  }, [rejoin, slug]);

  // Joining, finishing a run and handling a hidden pack can all refresh
  // the same list. An older response must not undo a rename or a removal.
  const refreshId = useRef(0);
  const refreshRoom = useCallback(async (receiptWeek?: string) => {
    if (receiptWeek) observeWeek(receiptWeek);
    const request = ++refreshId.current;
    const totalsWeek = getJstWeekKey();
    const data = await api.getRoomPublic(slug).catch(err => {
      if (request === refreshId.current) {
        setRoomError(err instanceof ApiError && err.status === 404
          ? "ルームが見つかりません。招待元にルームのURLを確認してください。"
          : err instanceof ApiError ? err.message : "ルームの読み込みに失敗しました。");
      }
    });
    if (!data) return;
    // Even a superseded read can be the first to confirm the new week.
    // Only the latest request can replace the room, its totals and errors.
    observeWeek(data.room.weekKey);
    if (request !== refreshId.current) return;
    setRoomError(null);
    setRoom({ ...data.room, listRevision: request, weekKey: data.room.weekKey ?? totalsWeek });
    return data.room;
  }, [slug]);

  // A word response also carries a title. Only a list requested after
  // that read can supersede it, even when the two responses arrive late.
  const loadPack = useCallback(async (id: string): Promise<LoadedPack> => {
    const listRevision = refreshId.current;
    return { ...await api.getPackWords(slug, id), listRevision };
  }, [slug]);

  const week = useJstWeek();
  useEffect(() => {
    void refreshRoom();
    return () => { refreshId.current++; };
  }, [week, refreshRoom]);

  // Either the browser clock or a score receipt may already say Monday.
  // Use the room immediately. Each GET, including this one retry, gets its
  // own list revision so it can pick up intervening pack changes.
  const retriedWeek = useRef("");
  const expectedWeek = serverWeekKey > week ? serverWeekKey : week;
  useEffect(() => {
    if (!room || room.weekKey >= expectedWeek || retriedWeek.current === expectedWeek) return;
    const timer = window.setTimeout(() => {
      if (room.listRevision !== refreshId.current) return;
      retriedWeek.current = expectedWeek;
      void refreshRoom();
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [room, expectedWeek, refreshRoom]);

  const reentryError = "入室結果と基礎練習の合格記録を確認できませんでした。同じタブで名前を確認し、もう一度入室してください。合格を確認するには「基礎練習をする」を選びます。";

  // Restore once for the first usable list, regardless of which read won.
  const loadedSlug = room?.slug;
  useLayoutEffect(() => {
    if (!loadedSlug) return;
    const request = beginMemberJoin(loadedSlug);
    const saved = request.saved;
    if (!saved) {
      if (request.unreadable) {
        setError("入室情報を読み込めず、合格記録を確認できませんでした。このまま入室すると別の参加者になることがあります。入力前なら、同じタブでページを再読み込みすると確認し直せます。");
      }
      request.cancel();
      setRestoring(false);
      return;
    }
    let cancelled = false;
    entryToken.current = saved.anonymousToken;
    setNickname(saved.nickname);
    void api.joinRoom(loadedSlug, { nickname: saved.nickname, anonymousToken: saved.anonymousToken, expectedNickname: saved.nickname }).then(joined => {
      if (cancelled) return;
      const visit = request.confirm(joined.member.id, {
        anonymousToken: joined.anonymousToken, nickname: joined.member.nickname, nicknameRevision: joined.member.nicknameRevision,
      });
      if (!visit) return rejoin();
      admit(visit, joined.member);
    }).catch(() => {
      if (!cancelled) setError(reentryError);
    }).finally(() => {
      request.cancel();
      if (!cancelled) setRestoring(false);
    });
    return () => { cancelled = true; request.cancel(); };
  }, [loadedSlug, rejoin, admit]);

  const handleJoin = async (e: FormEvent<HTMLFormElement>, destination: Destination) => {
    e.preventDefault();
    if (joining || pendingJoin.current) return;
    setError(null);
    const entryUrl = window.location.href;
    const fields = new FormData(e.currentTarget);
    const pending = new AbortController();
    pendingJoin.current = pending;
    setJoining(destination);
    if (destination === "training") void trainingPage.preload();
    let checkingPasses = false;
    const submit = async () => {
      // Read the name and identity after any queued rename has completed.
      if (pending.signal.aborted || window.location.href !== entryUrl || (admission && !admission.watch.check())) return;
      const requestedName = String(fields.get("nickname") ?? "").trim();
      const request = beginMemberJoin(slug, admission);
      pending.signal.addEventListener("abort", request.cancel, { once: true });
      // On rename, use the confirmed identity even if its write failed
      // and the prior participant is still in localStorage.
      // Never use a participant who appeared after the form was shown:
      // posting a nickname with that token would rename the other person.
      if (admission) {
        if (!request.accepts()) return rejoin();
        if (!renaming && admission.watch.currentNickname() !== nickname) {
          setNickname(admission.watch.currentNickname());
          resetForm();
          setError("名前が変わりました。確認してから入室してください。");
          return;
        }
      } else if (request.saved?.anonymousToken !== entryToken.current || (request.saved?.nickname ?? "") !== nickname) {
        // The same token may have been renamed while the stale form was open.
        return rejoin();
      }
      // Only "名前変更" may submit a different name with an existing
      // credential. Rejoining under another name is a fresh admission.
      const returning = admission
        ? (renaming || requestedName === nickname) && admission.token
        : request.saved?.nickname === requestedName && request.saved.anonymousToken;
      checkingPasses = !!returning && !renaming;
      const expectedNickname = returning ? admission?.watch.currentNickname() ?? nickname : undefined;
      // Play and basic training are two destinations for the same admission.
      // Keep only the unresolved first entry, never a restore or rename.
      if (returning) entryRequest.current = null;
      else if (entryRequest.current?.nickname !== requestedName) {
        entryRequest.current = { nickname: requestedName, key: randomRequestId() };
      }
      const res = await api.joinRoom(slug, {
        nickname: requestedName, expectedNickname,
        anonymousToken: returning || undefined,
        joinRequest: entryRequest.current?.key,
        passcode: String(fields.get("passcode") ?? "").trim() || undefined,
      });

      // A late response must not take someone back from a different page.
      if (pending.signal.aborted || window.location.href !== entryUrl) return;
      entryRequest.current = null;
      const visit = request.confirm(res.member.id, {
        anonymousToken: res.anonymousToken, nickname: res.member.nickname, nicknameRevision: res.member.nicknameRevision,
      });
      if (!visit) return rejoin();
      if (admission && !admission.end.signal.aborted && admission.memberId === res.member.id &&
          admission.token === visit.token) {
        // Renaming is not a departure. Keep the watch, queued writes,
        // temporary progress and any erase failure with the same person.
        visit.end.abort();
        admission.watch.acceptName(visit);
        if (!admission.watch.check()) return;
        const currentName = admission.watch.currentNickname();
        setNickname(currentName);
        if (renaming && requestedName !== currentName) {
          setError("名前が先に変更されました。現在の名前は「" + currentName + "」です。入力した名前を確認してから、もう一度入室してください。");
          return;
        }
        setMember({ ...res.member, nickname: currentName, sessionOnly: !admission.watch.remembered() });
      } else admit(visit, res.member);
      setRenaming(false);
      // Change views only once the shared admission has succeeded.
      if ((destination === "training") !== training) {
        navigate(`/r/${slug}${destination === "training" ? "/training" : ""}${search}`, { replace: true });
      }
      // Refresh room header stats (e.g. memberCount) right after joining
      void refreshRoom();
    };
    try {
      if (admission && renaming) await withMemberRename(admission.memberId, pending.signal, submit);
      else await submit();
    } catch (err) {
      if (pendingJoin.current === pending) {
        if (err instanceof ApiError && err.status === 409) entryRequest.current = null;
        setError(err instanceof ApiError && err.status < 500 ? err.message :
          checkingPasses ? reentryError : "参加結果を確認できませんでした。参加者を確認するため、同じ名前でもう一度入室してください。");
      }
    } finally {
      pending.abort();
      if (pendingJoin.current === pending) {
        pendingJoin.current = null;
        setJoining(null);
      }
    }
  };

  if (!room && roomError) {
    return (
      <div className="mx-auto max-w-md px-5 py-16 text-center">
        <h1 className="text-xl font-bold text-[#202622]">ルームを開けませんでした</h1>
        <p className="mt-2 text-sm text-[#58605A]">{roomError}</p>
        <button type="button" className="mt-3 text-sm font-bold text-pine underline" onClick={() => {
          setRoomError(null);
          void refreshRoom();
        }}>ルームを再読み込み</button>
      </div>
    );
  }

  if (!room || restoring) {
    return (
      <div className="mx-auto max-w-4xl px-5 py-14 text-center text-sm text-ink-muted">
        読み込み中…
      </div>
    );
  }

  const packId = initialPackId(room.packs, search);
  const links = packLinks(`/r/${slug}`, packId);
  if (!member || !admission) {
    return <RoomEntry key={renaming ? "rename" : formRevision} renaming={renaming} training={training} room={room} links={links} nickname={nickname} error={error} joining={joining} onSubmit={handleJoin} />;
  }

  if (training) {
    return <trainingPage.Page key={member.id} room={{
      slug, name: room.name, member, anonymousToken, kanaSlot: admission.kanaSlot, returnTo: links.play,
      admissionSignal: admission.end.signal, checkRetryMember: admission.watch.checkRetry,
      onRejoin: admission.watch.expire,
      onPassSaved: (rank, pass) => setMember(current => !admission.end.signal.aborted && current?.id === member.id ? {
        ...current, training: withSavedPass(current.training, rank, pass),
      } : current),
    }} />;
  }

  return <RoomPlayer key={JSON.stringify([member.id, search])} room={room} serverWeekKey={serverWeekKey} member={member} anonymousToken={anonymousToken}
    initialPack={packId} refreshFailed={!!roomError} refreshRoom={refreshRoom} loadPack={loadPack}
    changeName={() => {
      setRenaming(true);
      setMember(null);
    }} />;
}

type Destination = "play" | "training";

export function RoomEntry({ training, room, links, nickname, joining, error, onSubmit, renaming }: {
  renaming?: boolean;
  training: boolean;
  room: Pick<RoomPublicInfo, "name" | "hasPasscode" | "slug">;
  links: ReturnType<typeof packLinks>;
  nickname: string;
  joining: Destination | null;
  error: string | null;
  onSubmit: (e: FormEvent<HTMLFormElement>, destination: Destination) => void;
}) {
  // Enter activates the first submit button. Keep its DOM order and fallback in sync.
  const destinations: Destination[] = training ? ["training", "play"] : ["play", "training"];
  function submit(e: FormEvent<HTMLFormElement>) {
    const value = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
    onSubmit(e, value === "play" || value === "training" ? value : destinations[0]);
  }

  return (
    <div className="mx-auto max-w-md px-5 py-10 sm:py-14">
      <div className="border-y-2 border-ink bg-paper-white px-6 py-8 sm:px-8">
        <div className="text-xs font-bold text-pine">{renaming ? "名前変更" : "参加受付"}</div>
        <h1 className="mt-1 break-words text-2xl font-bold text-ink">{room.name}</h1>
        <p className="mt-1.5 text-xs leading-5 text-ink-muted">
          {renaming ? "名前を変えても、これまでの記録は引き継がれます。" : "アカウント登録は不要です。"}<br />
          プレイと基礎練習で同じ名前を使います。
          <br />
          {room.hasPasscode && "合言葉は入室用です。番付は入室前でも閲覧できます。"}
          管理者が番付APIを有効にすると、専用キーを持つ人は順位・ニックネーム・得点を取得できます。
        </p>
        {error && <p role="alert" className="mt-4 border-l-2 border-shu bg-[#FBECE9] px-3.5 py-2.5 text-xs font-medium text-shu">
          {error}
        </p>}

        <form method="post" onSubmit={submit} className="mt-5">
          <label className="block text-xs font-bold text-ink">
            名前（ニックネーム）
            <input type="text" name="nickname" required maxLength={24} defaultValue={nickname}
              placeholder="例：田中（B4）"
              className="mt-1 block w-full border border-rule-strong bg-paper px-3 py-2 text-sm font-normal text-ink" />
          </label>
          {room.hasPasscode && <label className="mt-4 block text-xs font-bold text-ink">
            合言葉
            <input type="password" name="passcode" required placeholder="管理者から共有された合言葉"
              className="mt-1 block w-full border border-rule-strong bg-paper px-3 py-2 text-sm font-normal text-ink" />
          </label>}

          {destinations.map((destination, index) => (
            <div key={destination} className={index === 0 ? "mt-4" : "mt-6"}>
              <button type="submit" value={destination} disabled={!!joining}
                aria-describedby={destination === "training" ? "room-training-hint" : undefined}
                className={`${index === 0 ? "btn-keycap" : "btn-keycap-light"} w-full py-2.5 text-sm font-bold`}>
                {joining === destination ? "入室中…" : destination === "training" ? "基礎練習をする" : "入室する"}
              </button>
              {destination === "training" && (
                <p id="room-training-hint" className="mt-3 text-center text-xs text-ink-muted">
                  英字・ローマ字の合格はルームに記録します。かな入力の記録はこのブラウザーにだけ残ります。
                </p>
              )}
            </div>
          ))}
        </form>

        <div className="mt-5 flex flex-wrap justify-center gap-x-5 gap-y-3 border-t border-rule pt-4 text-center">
          <Link to={`/r/${room.slug}/live`} className="action-link">
            <span>全体練習を開く<PageLinkIcon /></span>
          </Link>
          <Link to={links.ranking} className="action-link">
            <span>今週の番付を見る<PageLinkIcon /></span>
          </Link>
          <Link to="/training" {...trainingPage.intent} navigationState={{ trainingFrom: links.play }}
            className="action-link">
            <span>個人練習（通知なし）<PageLinkIcon /></span>
          </Link>
        </div>
      </div>
    </div>
  );
}

// Keep gameplay local to this view. Switching to practice ends play, but not membership.
function RoomPlayer({ room, serverWeekKey, member, anonymousToken, initialPack, refreshFailed, refreshRoom, loadPack, changeName }: {
  room: RoomList;
  serverWeekKey: string;
  member: RoomMemberInfo;
  anonymousToken: string;
  initialPack: string;
  refreshFailed: boolean;
  refreshRoom: (receiptWeek?: string) => Promise<RoomPublicInfo | undefined>;
  loadPack: (id: string) => Promise<LoadedPack>;
  changeName: () => void;
}) {
  const { slug } = room;
  const [error, setError] = useState<string | null>(null);
  // A repeated selection also retries a failed request for the same pack.
  const [selection, setSelection] = useState({ id: initialPack });
  const selectedPackId = selection.id;
  const [loadedPack, setLoadedPack] = useState<LoadedPack | null>(null);
  const [titles, setTitles] = useState(() => new Map<string, { title: string; listRevision: number }>());
  const [loadingWords, setLoadingWords] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [runKey, setRunKey] = useState(0);
  const [submittingScore, setSubmittingScore] = useState(false);
  const [lastResult, setLastResult] = useState<(PracticeResult & { packTitle: string }) | null>(null);
  const [pending, setPending] = useState<ScoreSubmissionPayload | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  const selectedPack = room.packs.find((p) => p.id === selectedPackId) ?? null;

  function titleFor(pack: RoomPublicInfo["packs"][number]) {
    const detail = titles.get(pack.id);
    return detail && detail.listRevision >= room.listRevision ? detail.title : pack.title;
  }
  const packTitle = selectedPack ? titleFor(selectedPack) : loadedPack?.pack.title ?? "問題集";
  const activeSession = useRef<{ id: string; packTitle: string } | null>(null);
  const startRequest = useRef(0);

  // A room refresh can land after the next game has started. Keep the
  // loaded board through that run, then choose a visible pack while idle.
  const fallback = room.packs[0]?.id ?? "";
  useEffect(() => {
    if (isPlaying || lastResult || selectedPack || selectedPackId === fallback) return;
    startRequest.current++;
    activeSession.current = null;
    setError(null);
    setLoadedPack(null);
    setSelection({ id: fallback });
  }, [fallback, isPlaying, lastResult, selectedPack, selectedPackId]);

  useEffect(() => {
    if (!selection.id) {
      setLoadingWords(false);
      return;
    }
    let cancelled = false;
    setLoadingWords(true);
    void loadPack(selection.id)
      .then((res) => {
        if (cancelled) return;
        setLoadedPack(res);
        setTitles(previous => new Map(previous).set(res.pack.id, {
          title: res.pack.title, listRevision: res.listRevision,
        }));
      })
      .catch(() => {
        if (!cancelled) setError("お題を読み込めませんでした。問題集を選び直してください。");
      })
      .finally(() => {
        if (!cancelled) setLoadingWords(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selection, loadPack]);

  const handleStartSession = useCallback(async () => {
    const request = ++startRequest.current;
    activeSession.current = null;
    setError(null);
    try {
      if (!anonymousToken || !selectedPackId) throw new Error("Missing room or pack");
      const res = await api.startSession(slug, {
        anonymousToken, packId: selectedPackId, firstWordId: loadedPack?.words[0]?.id,
      });
      // A new pack mounts a new game but shares this room's session ref.
      if (request !== startRequest.current) return;
      if (!res.sessionId) throw new Error("Missing session");
      activeSession.current = { id: res.sessionId, packTitle };
    } catch (err) {
      if (request === startRequest.current) {
        setError(err instanceof ApiError ? err.message : "開始できませんでした。もう一度お試しください。");
        if (err instanceof ApiError && err.status === 409) {
          setLoadedPack(null);
          setSelection({ id: selectedPackId });
        } else if (err instanceof ApiError && err.status === 404) {
          setLoadedPack(null);
          void refreshRoom().then(room => {
            if (!room || request !== startRequest.current) return;
            setSelection({ id: room.packs[0]?.id ?? "" });
          });
        }
      }
      throw err;
    }
  }, [anonymousToken, selectedPackId, slug, loadedPack, packTitle, refreshRoom]);

  const sendScore = useCallback(async (payload: ScoreSubmissionPayload) => {
    setSubmittingScore(true);
    setError(null);
    try {
      const { result } = await api.submitScore(slug, { anonymousToken, ...payload });
      setLastResult(previous => previous && { ...previous, result });
      setPending(null);
      void refreshRoom(result.serverWeekKey ?? result.weekKey);
    } catch (err) {
      setCanRetry(canRetryScore(err));
      setError(err instanceof ApiError && err.code !== "response_unreadable" ? err.message : null);
    } finally {
      setSubmittingScore(false);
    }
  }, [anonymousToken, slug, refreshRoom]);

  const handleComplete = (summary: TypingRunSummary) => {
    const session = activeSession.current;
    if (!session || !anonymousToken) return;
    activeSession.current = null;
    const payload = {
      sessionId: session.id, submissionId: randomRequestId(),
      durationMs: summary.durationMs, correctKeys: summary.correctKeys, missKeys: summary.missKeys,
      completedWords: summary.completedWords, missKeyCounts: summary.missKeyCounts, wordLogs: summary.wordLogs,
    };
    setLastResult({ ...practiceResult(summary), packTitle: session.packTitle });
    setPending(payload);
    void sendScore(payload);
  };

  const resetResult = () => {
    setPending(null);
    setLastResult(null);
    setError(null);
    setRunKey(k => k + 1);
  };

  const trainingPath = packLinks(`/r/${slug}/training`, selectedPackId).play;

  return (
    <div className="mx-auto max-w-4xl px-5 py-8 sm:px-6">
      {/* Keep the header and selected pack in place while the board changes. */}
      <div inert={isPlaying} className="wrap-anywhere inert:opacity-50">
        <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-[#202622] pb-4">
          <div>
            <h1 className="text-2xl font-bold text-[#202622]">{room.name}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-4 text-xs text-[#58605A]">
              <span>
                <strong className="text-[#202622]">{member.nickname}</strong>{" "}
                <button
                  type="button"
                  disabled={submittingScore || !!pending}
                  onClick={changeName}
                  className="ml-1 text-[11px] text-ink-muted underline hover:text-[#202622] cursor-pointer"
                >
                  名前変更
                </button>
              </span>
              <span>部員 {room.memberCount} 名</span>
              {!refreshFailed && isCurrentWeek(room.weekKey, serverWeekKey) ? (
                <span className="font-mono">今週合計 {room.weeklyTotalKeys.toLocaleString()} 打鍵</span>
              ) : (
                <button type="button" className="font-bold text-pine underline" onClick={() => void refreshRoom()}>
                  今週合計を再取得
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Link to={`/r/${slug}/live`} className="btn-scissor-light text-xs">
              <span className="px-3.5 py-1.5">全体練習を開く <PageLinkIcon /></span>
            </Link>
            <Link to={trainingPath} {...trainingPage.intent} className="btn-scissor text-xs">
              <span className="px-3.5 py-1.5">
                基礎練習へ{(member.training.bestDan || member.training.bestGrade) &&
                  `　腕前 ${rankName({ grade: member.training.bestGrade ?? undefined, dan: member.training.bestDan })}`} <PageLinkIcon />
              </span>
            </Link>
            <Link
              to={packLinks(`/r/${slug}`, selectedPackId).ranking}
              className="btn-scissor-light text-xs"
            >
              <span className="px-3.5 py-1.5">今週の番付を見る <PageLinkIcon /></span>
            </Link>
          </div>
        </div>
        {member.training.unavailable && <p role="status" className="mt-3 text-sm text-shu">
          入室時に基礎練習の合格記録を確認できませんでした。時間をおいて同じタブでルームに入り直すと、もう一度確認できます。
        </p>}
      </div>

      {error && !pending && (
        <div role="alert" className="mt-4 border-l-2 border-[#B83B2A] bg-[#FBECE9] px-4 py-2.5 text-sm text-[#B83B2A]">
          {error}
        </div>
      )}

      <div inert={isPlaying} className="mt-6 flex flex-wrap gap-x-6 gap-y-2 border-b border-[#D6D3C7] text-sm wrap-anywhere inert:opacity-50">
        {room.packs.map((pack) => {
          const active = pack.id === selectedPackId;
          return (
            <button
              key={pack.id}
              type="button"
              disabled={submittingScore || !!pending}
              onClick={() => {
                startRequest.current++;
                activeSession.current = null;
                setError(null);
                setLoadedPack(null);
                setSelection({ id: pack.id });
                setLastResult(null);
                setRunKey((k) => k + 1);
              }}
              className={`-mb-px border-b-2 pb-2.5 transition cursor-pointer ${
                active
                  ? "border-[#176448] font-bold text-[#202622]"
                  : "border-transparent font-medium text-ink-muted hover:text-[#202622]"
              }`}
            >
              {titleFor(pack)}
              {pack.roomId !== null && (
                <span className="ml-1.5 font-mono text-[10px] text-[#176448]">[専用]</span>
              )}
            </button>
          );
        })}
      </div>

      {/* Typing Stage or Score Slip — stays mounted in the exact same tree position */}
      <div className="mt-4">
        {submittingScore ? (
          <div className="py-16 text-center text-sm text-[#58605A]">記録を集計中…</div>
        ) : lastResult ? (
          <div className="py-4">
            <ScoreResult
              packTitle={lastResult.packTitle}
              result={{ ...lastResult.result, serverWeekKey }}
              maxCombo={lastResult.maxCombo}
              missKeyCounts={lastResult.missKeyCounts}
              completedHints={lastResult.completedHints}
              isDemo={!!pending}
              rankingHref={!pending && selectedPack ? packLinks(`/r/${slug}`, selectedPackId).ranking : undefined}
              rankingPanel={pending && (
                <div role="alert" className="mt-4 text-sm text-[#B83B2A]">
                  {error && <p>{error}</p>}
                  <p>{canRetry ? "スコアの登録を確認できませんでした。期限内なら同じ内容で再送できます。"
                    : "この記録票からは、スコアの登録結果をこれ以上確認できません。"}</p>
                  <p>この記録票は端末で計算したものです。{canRetry && "画面を離れると再送できません。"}</p>
                </div>
              )}
              practiceAction={pending && <>
                {canRetry && <button type="button" className="btn-keycap px-5 py-2.5 text-sm font-bold"
                  onClick={() => void sendScore(pending)}>記録を再送</button>}
                <button type="button" className="action-link" onClick={resetResult}><span>記録票を閉じる</span></button>
              </>}
              onRetry={pending ? undefined : resetResult}
            />
          </div>
        ) : loadingWords ? (
          <div className="py-16 text-center text-sm text-ink-muted">お題を読み込み中…</div>
        ) : loadedPack && loadedPack.words.length > 0 ? (
          <RoomGame
            key={`${selectedPackId}-${runKey}`}
            packTitle={packTitle}
            packId={selectedPackId}
            words={loadedPack.words}
            onStartSession={handleStartSession}
            onFocusModeChange={setIsPlaying}
            onComplete={handleComplete}
          />
        ) : !error && (
          <p className="py-12 text-center text-sm text-[#58605A]">現在プレイできる問題がありません。</p>
        )}
      </div>
    </div>
  );
}

type RoomGameProps = Extract<React.ComponentProps<typeof TypingGame>, { mode?: "timed" }> & { packId: string };

function RoomGame({ packId, words, ...props }: RoomGameProps) {
  // Keep the greeting fixed across time boundaries until the next selection or retry.
  const [round] = useState(() => roomRound(packId, words, Date.now()));
  return <TypingGame {...props} {...round} />;
}
