import { type FormEvent, lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type {
  RoomMemberInfo,
  RoomPublicInfo,
  ScoreResultData,
  WordItem,
} from "../../shared/types";
import { PageLinkIcon } from "../components/PageLinkIcon";
import { ScoreResult } from "../components/ScoreResult";
import { TypingGame, type TypingRunSummary } from "../components/TypingGame";
import { ApiError, api } from "../lib/api";
import { initialPackId, packLinks } from "../../shared/pack-links";
import { Link, useLocation } from "../lib/router";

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

export function RoomPlayPage({ slug, training = false }: RoomPlayPageProps) {
  const { search } = useLocation();
  const [room, setRoom] = useState<RoomPublicInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [member, setMember] = useState<RoomMemberInfo | null>(null);
  const [anonymousToken, setAnonymousToken] = useState<string>("");
  const [nicknameInput, setNicknameInput] = useState("");
  const [passcodeInput, setPasscodeInput] = useState("");
  const [joining, setJoining] = useState(false);

  const [selectedPackId, setSelectedPackId] = useState<string>("");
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

  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.getRoomPublic(slug);
        if (cancelled) return;
        setRoom(res.room);
        setSelectedPackId(initialPackId(res.room.packs, search));

        const raw = window.localStorage.getItem(getMemberStorageKey(slug));
        if (raw) {
          const saved = JSON.parse(raw) as StoredMember;
          if (saved.anonymousToken && saved.nickname) {
            setNicknameInput(saved.nickname);
            try {
              const joined = await api.joinRoom(slug, {
                nickname: saved.nickname,
                anonymousToken: saved.anonymousToken,
              });
              if (!cancelled) {
                setMember(joined.member);
                setAnonymousToken(joined.anonymousToken);
              }
            } catch {
              // Fall back to join form
            }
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
  }, [slug, search]);

  useEffect(() => {
    if (training || !selectedPackId || !room) return;
    let cancelled = false;
    setLoadingWords(true);
    void api
      .getPackWords(slug, selectedPackId)
      .then((res) => {
        if (!cancelled) setPackWords(res.words);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoadingWords(false);
      });
    return () => {
      cancelled = true;
    };
  }, [room, selectedPackId, slug, training]);

  const handleJoin = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setJoining(true);
    try {
      const existingRaw = window.localStorage.getItem(getMemberStorageKey(slug));
      const existingToken = existingRaw
        ? (JSON.parse(existingRaw) as Partial<StoredMember>).anonymousToken
        : undefined;

      const res = await api.joinRoom(slug, {
        nickname: nicknameInput.trim(),
        anonymousToken: existingToken,
        passcode: passcodeInput.trim() || undefined,
      });

      setMember(res.member);
      setAnonymousToken(res.anonymousToken);
      window.localStorage.setItem(
        getMemberStorageKey(slug),
        JSON.stringify({
          anonymousToken: res.anonymousToken,
          nickname: res.member.nickname,
        }),
      );
      // Refresh room header stats (e.g. memberCount) right after joining
      void api
        .getRoomPublic(slug)
        .then((updated) => setRoom(updated.room))
        .catch(() => undefined);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "参加に失敗しました");
    } finally {
      setJoining(false);
    }
  };

  const handleStartSession = useCallback(async () => {
    if (!anonymousToken || !selectedPackId) return;
    setError(null);
    const res = await api.startSession(slug, {
      anonymousToken,
      packId: selectedPackId,
    });
    activeSessionIdRef.current = res.sessionId;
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
    [anonymousToken, slug],
  );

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

  const roomPath = packLinks(`/r/${slug}`, selectedPackId).play;
  const trainingPath = packLinks(`/r/${slug}/training`, selectedPackId).play;

  if (!member) {
    return (
      <div className="mx-auto max-w-md px-5 py-14">
        <div className="border-y-2 border-[#202622] bg-[#FCFBF7] px-6 py-8 sm:px-8">
          <div className="text-xs font-bold text-[#176448]">参加受付</div>
          <h1 className="mt-1 text-2xl font-bold text-[#202622]">{room.name}</h1>
          <p className="mt-1.5 text-xs text-[#58605A]">
            {training ? "このルームで基礎練習を始めます。合格した級を記録する名前を入力してください。"
              : "アカウント登録は不要です。番付に表示される名前を入力してください。"}
          </p>
          {!training && <Link to={trainingPath} className="mt-3 inline-flex items-center gap-1 text-sm font-bold text-pine hover:underline">
            このルームで基礎練習をする <PageLinkIcon />
          </Link>}

          {error && (
            <div className="mt-4 border-l-2 border-[#B83B2A] bg-[#FBECE9] px-3.5 py-2.5 text-xs font-medium text-[#B83B2A]">
              {error}
            </div>
          )}

          <form onSubmit={(e) => void handleJoin(e)} className="mt-5 space-y-4">
            <div>
              <label className="mb-1 block text-xs font-bold text-[#202622]">名前（ニックネーム）</label>
              <input
                type="text"
                required
                maxLength={24}
                value={nicknameInput}
                onChange={(e) => setNicknameInput(e.target.value)}
                placeholder="例：田中（B4）"
                className="w-full border border-[#B8B4A4] bg-[#F7F6F0] px-3 py-2 text-sm text-[#202622] placeholder:text-[#7E857F] focus:border-[#176448] focus:outline-none"
              />
            </div>

            {room.hasPasscode && (
              <div>
                <label className="mb-1 block text-xs font-bold text-[#202622]">合言葉</label>
                <input
                  type="password"
                  required
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  placeholder="管理者から共有された合言葉"
                  className="w-full border border-[#B8B4A4] bg-[#F7F6F0] px-3 py-2 text-sm text-[#202622] placeholder:text-[#7E857F] focus:border-[#176448] focus:outline-none"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={joining}
              className="btn-keycap w-full py-2.5 text-sm font-bold"
            >
              {joining ? "入室中…" : training ? "入室して基礎練習を始める" : "入室する"}
            </button>
          </form>

          <div className="mt-5 flex flex-wrap justify-center gap-4 border-t border-[#D6D3C7] pt-4 text-center">
            <Link to="/training" navigationState={{ trainingFrom: roomPath }}
              className="inline-flex items-center gap-1 text-xs font-bold text-pine hover:underline">
              入室せずに基礎練習を試す <PageLinkIcon />
            </Link>
            <Link
              to={packLinks(`/r/${slug}`, selectedPackId).ranking}
              className="inline-flex items-center gap-1 text-xs font-bold text-[#176448] hover:underline"
            >
              今週の番付を見る
              <PageLinkIcon />
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (training) {
    return <Suspense fallback={<p className="p-10 text-center text-sm text-ink-muted">基礎練習を読み込み中…</p>}>
      <TrainingPage key={member.id} room={{ slug, name: room.name, member, anonymousToken, returnTo: roomPath }} />
    </Suspense>;
  }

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
                  onClick={() => setMember(null)}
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
              基礎練習へ{member.training.bestGrade && `　腕前 ${member.training.bestGrade}級`} <PageLinkIcon />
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
        <div className="mt-4 border-l-2 border-[#B83B2A] bg-[#FBECE9] px-4 py-2.5 text-sm text-[#B83B2A]">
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
                onClick={() => {
                  setSelectedPackId(pack.id);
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
          <TypingGame
            key={`${selectedPack.id}-${runKey}`}
            packTitle={selectedPack.title}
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
