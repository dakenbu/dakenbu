import { AlertCircle, Keyboard, Lock, Sparkles, Trophy, User, Users } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type {
  RoomMemberInfo,
  RoomPublicInfo,
  ScoreResultData,
  WordItem,
} from "../../shared/types";
import { ScoreResult } from "../components/ScoreResult";
import { TypingGame, type TypingRunSummary } from "../components/TypingGame";
import { ApiError, api } from "../lib/api";
import { Link } from "../lib/router";

interface RoomPlayPageProps {
  slug: string;
}

function getMemberStorageKey(slug: string) {
  return `dakenbu_member_${slug}`;
}

interface StoredMember {
  anonymousToken: string;
  nickname: string;
}

export function RoomPlayPage({ slug }: RoomPlayPageProps) {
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
  const [runKey, setRunKey] = useState(0);
  const [submittingScore, setSubmittingScore] = useState(false);
  const [lastResult, setLastResult] = useState<{
    result: ScoreResultData;
    missKeyCounts: Record<string, number>;
  } | null>(null);

  const activeSessionIdRef = useRef<string | null>(null);

  // Load room info & auto-restore returning member
  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.getRoomPublic(slug);
        if (cancelled) return;
        setRoom(res.room);
        if (res.room.packs[0]) {
          setSelectedPackId(res.room.packs[0].id);
        }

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
              // Fall back to join form if token was invalidated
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
  }, [slug]);

  // Load words whenever selected pack changes
  useEffect(() => {
    if (!selectedPackId || !room) return;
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
  }, [room, selectedPackId, slug]);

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
          ...summary,
        });
        setLastResult({
          result: res.result,
          missKeyCounts: summary.missKeyCounts,
        });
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
      <div className="mx-auto max-w-4xl px-4 py-14 text-center text-sm text-slate-400">
        ルームを読み込み中...
      </div>
    );
  }

  if (!room) {
    return (
      <div className="mx-auto max-w-md px-4 py-16 text-center">
        <AlertCircle className="mx-auto h-10 w-10 text-rose-400" />
        <h1 className="mt-3 text-xl font-bold text-white">ルームが見つかりません</h1>
        <p className="mt-1 text-sm text-slate-400">{error || "招待URLをご確認ください。"}</p>
      </div>
    );
  }

  // Entry / Join Form
  if (!member) {
    return (
      <div className="mx-auto max-w-md px-4 py-14">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/85 p-7 shadow-2xl">
          <div className="text-center">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-cyan-400 text-slate-950">
              <Keyboard className="h-6 w-6" />
            </div>
            <h1 className="text-2xl font-extrabold text-white">{room.name}</h1>
            <p className="mt-1 text-xs text-slate-400">
              ログイン不要・ニックネーム入力だけで今すぐ参加できます
            </p>
          </div>

          {error && (
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={(e) => void handleJoin(e)} className="mt-6 space-y-4">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                ニックネーム（ランキングやSlack通知に表示されます）
              </label>
              <div className="relative">
                <User className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-500" />
                <input
                  type="text"
                  required
                  maxLength={24}
                  value={nicknameInput}
                  onChange={(e) => setNicknameInput(e.target.value)}
                  placeholder="例: たろう (B4)"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2.5 pr-3 pl-9 text-sm text-white placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            {room.hasPasscode && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  ルームの合言葉
                </label>
                <div className="relative">
                  <Lock className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-500" />
                  <input
                    type="password"
                    required
                    value={passcodeInput}
                    onChange={(e) => setPasscodeInput(e.target.value)}
                    placeholder="管理者から共有された合言葉"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2.5 pr-3 pl-9 text-sm text-white placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={joining}
              className="w-full rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 py-3 text-sm font-bold text-slate-950 shadow-lg shadow-indigo-500/20 transition hover:brightness-110 disabled:opacity-50 cursor-pointer"
            >
              {joining ? "参加中..." : "ルームに入ってプレイする"}
            </button>
          </form>

          <div className="mt-5 text-center">
            <Link
              to={`/r/${slug}/ranking`}
              className="inline-flex items-center gap-1 text-xs font-semibold text-amber-300 hover:underline"
            >
              <Trophy className="h-3.5 w-3.5" />
              <span>現在のランキングを見る</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const selectedPack = room.packs.find((p) => p.id === selectedPackId) ?? null;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      {/* Room Top Bar */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/60 px-5 py-4">
        <div>
          <h1 className="text-xl font-extrabold text-white">{room.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-400">
            <span className="inline-flex items-center gap-1 text-indigo-300">
              <User className="h-3.5 w-3.5" />
              <strong>{member.nickname}</strong>
              <button
                type="button"
                onClick={() => setMember(null)}
                className="ml-1 text-[11px] text-slate-500 underline hover:text-slate-300 cursor-pointer"
              >
                変更
              </button>
            </span>
            <span className="inline-flex items-center gap-1">
              <Users className="h-3.5 w-3.5 text-cyan-400" />
              参加者 {room.memberCount} 名
            </span>
            <span>今週の全員合計: {room.weeklyTotalKeys.toLocaleString()} 打鍵</span>
          </div>
        </div>

        <Link
          to={`/r/${slug}/ranking`}
          className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2 text-xs font-bold text-amber-300 transition hover:bg-amber-500/20"
        >
          <Trophy className="h-4 w-4" />
          <span>ランキング・成長賞</span>
        </Link>
      </div>

      {error && (
        <div className="mb-5 flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Pack Selector */}
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {room.packs.map((pack) => {
          const active = pack.id === selectedPackId;
          const isCustom = pack.roomId !== null;
          return (
            <button
              key={pack.id}
              type="button"
              onClick={() => {
                setSelectedPackId(pack.id);
                setLastResult(null);
                setRunKey((k) => k + 1);
              }}
              className={`rounded-xl border p-4 text-left transition cursor-pointer ${
                active
                  ? "border-indigo-500 bg-indigo-950/45 shadow-md shadow-indigo-500/15"
                  : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-white">{pack.title}</span>
                {isCustom && (
                  <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold text-cyan-300">
                    <Sparkles className="h-2.5 w-2.5" />
                    専用
                  </span>
                )}
              </div>
              <p className="mt-1 line-clamp-2 text-xs text-slate-400">{pack.description}</p>
              <div className="mt-2 text-[11px] font-medium text-indigo-300">
                全 {pack.wordCount} 問
              </div>
            </button>
          );
        })}
      </div>

      {/* Main Game / Result */}
      {submittingScore ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-12 text-center text-sm text-slate-300">
          スコアを検証・集計中...
        </div>
      ) : lastResult && selectedPack ? (
        <ScoreResult
          packTitle={selectedPack.title}
          result={lastResult.result}
          missKeyCounts={lastResult.missKeyCounts}
          rankingHref={`/r/${slug}/ranking`}
          onRetry={() => {
            setLastResult(null);
            setRunKey((k) => k + 1);
          }}
        />
      ) : loadingWords ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-12 text-center text-sm text-slate-400">
          お題を読み込み中...
        </div>
      ) : selectedPack && packWords.length > 0 ? (
        <TypingGame
          key={`${selectedPack.id}-${runKey}`}
          packTitle={selectedPack.title}
          words={packWords}
          onStartSession={handleStartSession}
          onComplete={(s) => void handleComplete(s)}
        />
      ) : null}
    </div>
  );
}
