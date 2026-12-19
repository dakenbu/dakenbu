import { type FormEvent, lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type {
  RoomMemberInfo,
  RoomPublicInfo,
  RoomTraining,
  ScoreResultData,
  WordItem,
} from "../../shared/types";
import { PageLinkIcon } from "../components/PageLinkIcon";
import { ScoreResult } from "../components/ScoreResult";
import { TypingGame, type TypingRunSummary } from "../components/TypingGame";
import { ApiError, api } from "../lib/api";
import { roomRound } from "../../shared/room-greeting";
import { includeRank, rankName, type TrainingRank } from "../../shared/training-rank";
import { initialPackId, packLinks } from "../../shared/pack-links";
import { Link, navigate, useLocation } from "../lib/router";

const TrainingPage = lazy(() => import("../training/TrainingPage"));

interface RoomPlayPageProps {
  slug: string;
  training?: boolean;
}

function getMemberStorageKey(slug: string) {
  return `dakenbu_member_${slug}`;
}

interface StoredMember {
  anonymousToken: string;
  nickname: string;
}

function readStoredMember(slug: string): StoredMember | undefined {
  try {
    const raw = window.localStorage.getItem(getMemberStorageKey(slug));
    const saved = raw && JSON.parse(raw);
    if (typeof saved?.anonymousToken === "string" && typeof saved?.nickname === "string") {
      return { anonymousToken: saved.anonymousToken, nickname: saved.nickname };
    }
  } catch { /* The room can still be used without persistent storage. */ }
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

export function RoomPlayPage({ slug, training = false }: RoomPlayPageProps) {
  const { search } = useLocation();
  const [room, setRoom] = useState<RoomPublicInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [member, setMember] = useState<RoomMemberInfo | null>(null);
  const [anonymousToken, setAnonymousToken] = useState<string>("");
  const [nickname, setNickname] = useState("");
  const [joining, setJoining] = useState<Destination | null>(null);

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.getRoomPublic(slug);
        if (cancelled) return;
        setRoom(res.room);

        const saved = readStoredMember(slug);
        if (saved) {
          setNickname(saved.nickname);
          try {
            const joined = await api.joinRoom(slug, saved);
            if (!cancelled) {
              setMember(joined.member);
              setAnonymousToken(joined.anonymousToken);
            }
          } catch {
            // Fall back to the same entry form on either route.
          }
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : "ルームの読み込みに失敗しました");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const handleJoin = async (e: FormEvent<HTMLFormElement>, destination: Destination) => {
    e.preventDefault();
    if (joining) return;
    setError(null);
    const entryUrl = window.location.href;
    const fields = new FormData(e.currentTarget);
    setJoining(destination);
    try {
      const res = await api.joinRoom(slug, {
        nickname: String(fields.get("nickname") ?? "").trim(),
        anonymousToken: anonymousToken || readStoredMember(slug)?.anonymousToken,
        passcode: String(fields.get("passcode") ?? "").trim() || undefined,
      });

      // A late response must not take someone back from a different page.
      if (window.location.href !== entryUrl) return;
      setNickname(res.member.nickname);
      setMember(res.member);
      setAnonymousToken(res.anonymousToken);
      try {
        window.localStorage.setItem(getMemberStorageKey(slug), JSON.stringify({
          anonymousToken: res.anonymousToken,
          nickname: res.member.nickname,
        }));
      } catch { /* Keep the membership for this visit. */ }
      // Change views only once the shared admission has succeeded.
      if ((destination === "training") !== training) {
        navigate(`/r/${slug}${destination === "training" ? "/training" : ""}${search}`, { replace: true });
      }
      // Refresh room header stats (e.g. memberCount) right after joining
      void api
        .getRoomPublic(slug)
        .then((updated) => setRoom(updated.room))
        .catch(() => undefined);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "参加に失敗しました");
    } finally {
      setJoining(null);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl px-5 py-14 text-center text-sm text-[#7E857F]">
        読み込み中…
      </div>
    );
  }

  if (!room) {
    return (
      <div className="mx-auto max-w-md px-5 py-16 text-center">
        <h1 className="text-xl font-bold text-[#202622]">ルームが見つかりません</h1>
        <p className="mt-2 text-sm text-[#58605A]">{error || "招待URLをご確認ください。"}</p>
      </div>
    );
  }

  const packId = initialPackId(room.packs, search);
  const links = packLinks(`/r/${slug}`, packId);
  if (!member) {
    return <RoomEntry training={training} room={room} links={links} nickname={nickname} error={error} joining={joining} onSubmit={handleJoin} />;
  }

  if (training) {
    return <Suspense fallback={<p className="p-10 text-center text-sm text-ink-muted">基礎練習を読み込み中…</p>}>
      <TrainingPage key={member.id} room={{
        slug, name: room.name, member, anonymousToken, returnTo: links.play,
        onPassSaved: (rank, pass) => setMember(current => current?.id === member.id ? {
          ...current, training: withSavedPass(current.training, rank, pass),
        } : current),
      }} />
    </Suspense>;
  }

  return <RoomPlayer key={packId} room={room} member={member} anonymousToken={anonymousToken}
    initialPack={packId} setRoom={setRoom} changeName={() => setMember(null)} />;
}

type Destination = "play" | "training";

export function RoomEntry({ training, room, links, nickname, joining, error, onSubmit }: {
  training: boolean;
  room: Pick<RoomPublicInfo, "name" | "hasPasscode">;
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
        <div className="text-xs font-bold text-pine">参加受付</div>
        <h1 className="mt-1 break-words text-2xl font-bold text-ink">{room.name}</h1>
        <p className="mt-1.5 text-xs leading-5 text-ink-muted">
          アカウント登録は不要です。<br />
          プレイと基礎練習で同じ名前を使います。
          <br />
          {room.hasPasscode
            ? "合言葉は入室用です。番付は入室前でも閲覧できます。"
            : "管理者が番付APIを有効にすると、専用キーを持つ人は順位・ニックネーム・得点を取得できます。"}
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
                  合格した級・段位をこのルームに記録します。
                </p>
              )}
            </div>
          ))}
        </form>

        <div className="mt-5 flex flex-wrap justify-center gap-x-5 gap-y-3 border-t border-rule pt-4 text-center">
          <Link to={links.ranking} className="inline-flex items-center gap-1 text-xs font-bold text-pine hover:underline">
            今週の番付を見る <PageLinkIcon />
          </Link>
          <Link to="/training" navigationState={{ trainingFrom: links.play }}
            className="inline-flex items-center gap-1 text-xs text-ink-muted hover:underline">
            個人練習（通知なし）<PageLinkIcon />
          </Link>
        </div>
      </div>
    </div>
  );
}

// Keep gameplay local to this view. Switching to practice ends play, but not membership.
function RoomPlayer({ room, member, anonymousToken, initialPack, setRoom, changeName }: {
  room: RoomPublicInfo;
  member: RoomMemberInfo;
  anonymousToken: string;
  initialPack: string;
  setRoom: (room: RoomPublicInfo) => void;
  changeName: () => void;
}) {
  const { slug } = room;
  const [error, setError] = useState<string | null>(null);
  // A repeated selection also retries a failed request for the same pack.
  const [selection, setSelection] = useState({ id: initialPack });
  const selectedPackId = selection.id;
  const [packWords, setPackWords] = useState<WordItem[]>([]);
  const [loadingWords, setLoadingWords] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [runKey, setRunKey] = useState(0);
  const [submittingScore, setSubmittingScore] = useState(false);
  const [lastResult, setLastResult] = useState<{
    result: ScoreResultData;
    maxCombo: number;
    missKeyCounts: Record<string, number>;
    completedHints: Array<{ display: string; hint: string }>;
  } | null>(null);

  const activeSessionIdRef = useRef<string | null>(null);
  const startRequest = useRef(0);

  useEffect(() => {
    if (!selection.id) return;
    let cancelled = false;
    setLoadingWords(true);
    void api
      .getPackWords(slug, selection.id)
      .then((res) => {
        if (!cancelled) setPackWords(res.words);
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
  }, [selection, slug]);

  const handleStartSession = useCallback(async () => {
    const request = ++startRequest.current;
    activeSessionIdRef.current = null;
    setError(null);
    try {
      if (!anonymousToken || !selectedPackId) throw new Error("Missing room or pack");
      const res = await api.startSession(slug, { anonymousToken, packId: selectedPackId });
      // A new pack mounts a new game but shares this room's session ref.
      if (request !== startRequest.current) return;
      if (!res.sessionId) throw new Error("Missing session");
      activeSessionIdRef.current = res.sessionId;
    } catch (err) {
      if (request === startRequest.current) {
        setError(err instanceof ApiError ? err.message : "開始できませんでした。もう一度お試しください。");
      }
      throw err;
    }
  }, [anonymousToken, selectedPackId, slug]);

  const handleComplete = useCallback(
    async (summary: TypingRunSummary) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId || !anonymousToken) return;
      activeSessionIdRef.current = null;
      setSubmittingScore(true);
      setError(null);
      try {
        const res = await api.submitScore(slug, {
          anonymousToken,
          sessionId,
          durationMs: summary.durationMs,
          correctKeys: summary.correctKeys,
          missKeys: summary.missKeys,
          completedWords: summary.completedWords,
          missKeyCounts: summary.missKeyCounts,
          wordLogs: summary.wordLogs,
        });
        setLastResult({
          result: res.result,
          maxCombo: summary.maxCombo,
          missKeyCounts: summary.missKeyCounts,
          completedHints: summary.completedHints,
        });
        // Immediately refresh room header counts (memberCount & weeklyTotalKeys)
        void api
          .getRoomPublic(slug)
          .then((updated) => setRoom(updated.room))
          .catch(() => undefined);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : "スコア送信に失敗しました");
      } finally {
        setSubmittingScore(false);
      }
    },
    [anonymousToken, slug, setRoom],
  );

  const trainingPath = packLinks(`/r/${slug}/training`, selectedPackId).play;
  const selectedPack = room.packs.find((p) => p.id === selectedPackId) ?? null;

  return (
    <div className="mx-auto max-w-4xl px-5 py-8 sm:px-6">
      {/* Room header — hidden during active play for focus */}
      {!isPlaying && (
        <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-[#202622] pb-4">
          <div>
            <h1 className="text-2xl font-bold text-[#202622]">{room.name}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-4 text-xs text-[#58605A]">
              <span>
                <strong className="text-[#202622]">{member.nickname}</strong>{" "}
                <button
                  type="button"
                  onClick={changeName}
                  className="ml-1 text-[11px] text-[#7E857F] underline hover:text-[#202622] cursor-pointer"
                >
                  名前変更
                </button>
              </span>
              <span>部員 {room.memberCount} 名</span>
              <span className="font-mono">
                今週合計 {room.weeklyTotalKeys.toLocaleString()} 打鍵
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Link to={trainingPath} className="btn-keycap px-3.5 py-1.5 text-xs font-bold">
              基礎練習へ{(member.training.bestDan || member.training.bestGrade) &&
                `　腕前 ${rankName({ grade: member.training.bestGrade ?? undefined, dan: member.training.bestDan })}`} <PageLinkIcon />
            </Link>
            <Link
              to={packLinks(`/r/${slug}`, selectedPackId).ranking}
              className="btn-keycap-light px-3.5 py-1.5 text-xs font-bold"
            >
              今週の番付を見る
              <PageLinkIcon />
            </Link>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="mt-4 border-l-2 border-[#B83B2A] bg-[#FBECE9] px-4 py-2.5 text-sm text-[#B83B2A]">
          {error}
        </div>
      )}

      {/* Pack selector — hidden during active play */}
      {!isPlaying && (
        <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 border-b border-[#D6D3C7] text-sm">
          {room.packs.map((pack) => {
            const active = pack.id === selectedPackId;
            return (
              <button
                key={pack.id}
                type="button"
                disabled={submittingScore}
                onClick={() => {
                  startRequest.current++;
                  activeSessionIdRef.current = null;
                  setError(null);
                  setPackWords([]);
                  setSelection({ id: pack.id });
                  setLastResult(null);
                  setRunKey((k) => k + 1);
                }}
                className={`-mb-px border-b-2 pb-2.5 transition cursor-pointer ${
                  active
                    ? "border-[#176448] font-bold text-[#202622]"
                    : "border-transparent font-medium text-[#7E857F] hover:text-[#202622]"
                }`}
              >
                {pack.title}
                {pack.roomId !== null && (
                  <span className="ml-1.5 font-mono text-[10px] text-[#176448]">[専用]</span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Typing Stage or Score Slip — stays mounted in the exact same tree position */}
      <div className={isPlaying ? "" : "mt-4"}>
        {submittingScore ? (
          <div className="py-16 text-center text-sm text-[#58605A]">記録を集計中…</div>
        ) : lastResult && selectedPack ? (
          <div className="py-4">
            <ScoreResult
              packTitle={selectedPack.title}
              result={lastResult.result}
              maxCombo={lastResult.maxCombo}
              missKeyCounts={lastResult.missKeyCounts}
              completedHints={lastResult.completedHints}
              rankingHref={packLinks(`/r/${slug}`, selectedPackId).ranking}
              onRetry={() => {
                setLastResult(null);
                setRunKey((k) => k + 1);
              }}
            />
          </div>
        ) : loadingWords ? (
          <div className="py-16 text-center text-sm text-[#7E857F]">お題を読み込み中…</div>
        ) : selectedPack && packWords.length > 0 ? (
          <RoomGame
            key={`${selectedPack.id}-${runKey}`}
            packTitle={selectedPack.title}
            packId={selectedPack.id}
            words={packWords}
            onStartSession={handleStartSession}
            onPlayingChange={setIsPlaying}
            onComplete={(s) => void handleComplete(s)}
          />
        ) : null}
      </div>
    </div>
  );
}

type RoomGameProps = Extract<React.ComponentProps<typeof TypingGame>, { mode?: "timed" }> & { packId: string };

function RoomGame({ packId, words, ...props }: RoomGameProps) {
  // Freeze the preview until the next pack selection or retry.
  const [round] = useState(() => roomRound(packId, words, Date.now()));
  return <TypingGame {...props} {...round} />;
}
