import { useEffect, useState } from "react";
import { computeScoreMetrics } from "../../shared/scoring";
import type { AuthUser, ScoreResultData, WordPackDetail } from "../../shared/types";
import { ScoreResult } from "../components/ScoreResult";
import { TypingGame, type TypingRunSummary } from "../components/TypingGame";
import { api } from "../lib/api";
import { Link } from "../lib/router";

interface HomePageProps {
  user: AuthUser | null;
}

const PACK_TAB_LABELS: Record<string, string> = {
  "preset-ja-academic": "論文・レポート",
  "preset-ja-it-ai": "情報科学・AI",
  "preset-ja-daily": "日常",
};

export function HomePage({ user }: HomePageProps) {
  const [packs, setPacks] = useState<WordPackDetail[]>([]);
  const [selectedPackId, setSelectedPackId] = useState<string>("preset-ja-academic");
  const [isPlaying, setIsPlaying] = useState(false);
  const [runKey, setRunKey] = useState(0);
  const [lastResult, setLastResult] = useState<{
    result: ScoreResultData;
    maxCombo: number;
    missKeyCounts: Record<string, number>;
    completedHints: Array<{ display: string; hint: string }>;
  } | null>(null);

  useEffect(() => {
    void api.getDemoPacks().then((res) => {
      const order = ["preset-ja-academic", "preset-ja-it-ai", "preset-ja-daily"];
      const sorted = [...res.packs].sort((a, b) => {
        const ai = order.indexOf(a.id);
        const bi = order.indexOf(b.id);
        return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
      });
      setPacks(sorted);
      if (sorted[0]) setSelectedPackId(sorted[0].id);
    });
  }, []);

  const selectedPack = packs.find((p) => p.id === selectedPackId) ?? packs[0] ?? null;

  const handleComplete = (summary: TypingRunSummary) => {
    const metrics = computeScoreMetrics(
      summary.correctKeys,
      summary.missKeys,
      summary.durationMs,
    );
    setLastResult({
      result: {
        id: "practice",
        ...metrics,
        correctKeys: summary.correctKeys,
        missKeys: summary.missKeys,
        completedWords: summary.completedWords,
        weeklyRank: 1,
        allTimeRank: 1,
        isPersonalBest: false,
        personalBestDiff: null,
        isNewWeeklyLeader: false,
        notifiedReason: null,
      },
      maxCombo: summary.maxCombo,
      missKeyCounts: summary.missKeyCounts,
      completedHints: summary.completedHints,
    });
  };

  if (isPlaying && selectedPack) {
    return (
      <div className="mx-auto max-w-3xl px-5 py-6 sm:px-6">
        <TypingGame
          key={`${selectedPack.id}-${runKey}`}
          packTitle={selectedPack.title}
          words={selectedPack.words}
          onPlayingChange={setIsPlaying}
          onComplete={handleComplete}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-[calc(100vh-3.5rem)] max-w-3xl flex-col justify-between px-5 py-10 sm:px-6 sm:py-14">
      {/* Centered Practice Stage */}
      <div>
        <div className="flex items-center justify-center gap-6 border-b border-[#D6D3C7] pb-2.5 text-sm">
          {packs.map((pack) => {
            const active = pack.id === selectedPack?.id;
            const shortLabel = PACK_TAB_LABELS[pack.id] ?? pack.title;
            return (
              <button
                key={pack.id}
                type="button"
                onClick={() => {
                  setSelectedPackId(pack.id);
                  setLastResult(null);
                  setRunKey((k) => k + 1);
                }}
                className={`-mb-[11px] border-b-2 pb-2.5 transition cursor-pointer ${
                  active
                    ? "border-[#176448] font-bold text-[#202622]"
                    : "border-transparent font-medium text-[#7E857F] hover:text-[#202622]"
                }`}
              >
                {shortLabel}
              </button>
            );
          })}
        </div>

        <div className="pt-6 sm:pt-10">
          {selectedPack &&
            (lastResult ? (
              <ScoreResult
                packTitle={selectedPack.title}
                result={lastResult.result}
                maxCombo={lastResult.maxCombo}
                missKeyCounts={lastResult.missKeyCounts}
                completedHints={lastResult.completedHints}
                isDemo
                onRetry={() => {
                  setLastResult(null);
                  setRunKey((k) => k + 1);
                }}
              />
            ) : (
              <TypingGame
                key={`${selectedPack.id}-${runKey}`}
                packTitle={selectedPack.title}
                words={selectedPack.words}
                onPlayingChange={setIsPlaying}
                onComplete={handleComplete}
              />
            ))}
        </div>
      </div>

      {/* Single quiet footer bar: what rooms do + CTA */}
      <footer className="mt-12 border-t border-[#D6D3C7] pt-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="text-xs leading-relaxed text-[#58605A]">
            <p className="font-bold text-[#202622]">
              研究室やチームの番付をつけて、Slack・Discord に通知できます。
            </p>
            <p className="mt-0.5 text-[#7E857F]">
              専門用語リストの追加・週間ランキング・王座交代通知に対応。参加者の登録は不要です。
            </p>
          </div>
          <Link
            to={user ? "/dashboard" : "/login?mode=register"}
            className="shrink-0 text-sm font-bold text-[#176448] underline-offset-4 hover:underline"
          >
            {user ? "管理画面へ →" : "ルームを作る →"}
          </Link>
        </div>
      </footer>
    </div>
  );
}
