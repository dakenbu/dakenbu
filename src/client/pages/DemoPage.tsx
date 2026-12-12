import { Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { computeScoreMetrics } from "../../shared/scoring";
import type { ScoreResultData, WordPackDetail } from "../../shared/types";
import { ScoreResult } from "../components/ScoreResult";
import { TypingGame, type TypingRunSummary } from "../components/TypingGame";
import { api } from "../lib/api";
import { Link } from "../lib/router";

export function DemoPage() {
  const [packs, setPacks] = useState<WordPackDetail[]>([]);
  const [selectedPackId, setSelectedPackId] = useState<string>("");
  const [runKey, setRunKey] = useState(0);
  const [lastResult, setLastResult] = useState<{
    result: ScoreResultData;
    missKeyCounts: Record<string, number>;
  } | null>(null);

  useEffect(() => {
    void api.getDemoPacks().then((res) => {
      setPacks(res.packs);
      if (res.packs[0]) setSelectedPackId(res.packs[0].id);
    });
  }, []);

  const selectedPack = packs.find((p) => p.id === selectedPackId) ?? null;

  const handleComplete = (summary: TypingRunSummary) => {
    const metrics = computeScoreMetrics(
      summary.correctKeys,
      summary.missKeys,
      summary.durationMs,
    );
    setLastResult({
      result: {
        id: "demo",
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
      missKeyCounts: summary.missKeyCounts,
    });
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-cyan-400">
            <Sparkles className="h-3.5 w-3.5" />
            <span>NO-SIGNUP DEMO</span>
          </div>
          <h1 className="mt-1 text-2xl font-extrabold text-white">お試しタイピングプレイ</h1>
        </div>
        <Link
          to="/login"
          className="rounded-lg border border-indigo-500/40 bg-indigo-500/15 px-4 py-2 text-xs font-bold text-indigo-300 transition hover:bg-indigo-500/25"
        >
          研究室ルームを作ってSlack連携する →
        </Link>
      </div>

      {/* Pack selector */}
      <div className="mb-6 grid gap-3 sm:grid-cols-3">
        {packs.map((pack) => {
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
              className={`rounded-xl border p-4 text-left transition cursor-pointer ${
                active
                  ? "border-indigo-500 bg-indigo-950/40 shadow-md shadow-indigo-500/10"
                  : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
              }`}
            >
              <div className="text-sm font-bold text-white">{pack.title}</div>
              <div className="mt-1 line-clamp-2 text-xs text-slate-400">{pack.description}</div>
              <div className="mt-2 text-[11px] font-medium text-indigo-300">
                全 {pack.wordCount} 問
              </div>
            </button>
          );
        })}
      </div>

      {selectedPack &&
        (lastResult ? (
          <ScoreResult
            packTitle={selectedPack.title}
            result={lastResult.result}
            missKeyCounts={lastResult.missKeyCounts}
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
            onComplete={handleComplete}
          />
        ))}
    </div>
  );
}
