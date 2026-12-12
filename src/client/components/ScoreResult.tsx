import { Award, Bell, Crown, Flame, RotateCcw, Trophy } from "lucide-react";
import { useEffect } from "react";
import type { RankGrade, ScoreResultData } from "../../shared/types";
import { Link } from "../lib/router";

interface ScoreResultProps {
  packTitle: string;
  result: ScoreResultData;
  missKeyCounts: Record<string, number>;
  rankingHref?: string;
  isDemo?: boolean;
  onRetry: () => void;
}

const GRADE_STYLE: Record<RankGrade, string> = {
  "S+": "from-amber-300 via-yellow-400 to-orange-400 text-slate-950 shadow-amber-500/30",
  S: "from-fuchsia-400 to-indigo-400 text-slate-950 shadow-indigo-500/30",
  A: "from-cyan-400 to-emerald-400 text-slate-950 shadow-cyan-500/25",
  B: "from-sky-400 to-blue-500 text-white shadow-sky-500/20",
  C: "from-slate-500 to-slate-600 text-white shadow-slate-500/10",
  D: "from-slate-700 to-slate-800 text-slate-200 shadow-none",
};

export function ScoreResult({
  packTitle,
  result,
  missKeyCounts,
  rankingHref,
  isDemo,
  onRetry,
}: ScoreResultProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === " " || e.key === "Enter") {
        e.preventDefault();
        onRetry();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onRetry]);

  const topMissed = Object.entries(missKeyCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4);

  return (
    <div className="mx-auto max-w-2xl rounded-2xl border border-slate-800 bg-slate-900/85 p-6 shadow-2xl sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          RESULT · {packTitle}
        </span>
        <div className="flex flex-wrap gap-2">
          {result.isNewWeeklyLeader && !isDemo && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-3 py-1 text-xs font-bold text-amber-300">
              <Crown className="h-3.5 w-3.5" />
              今週の1位を奪還！
            </span>
          )}
          {result.isPersonalBest && !isDemo && (
            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/20 px-3 py-1 text-xs font-bold text-indigo-300">
              <Flame className="h-3.5 w-3.5" />
              {result.personalBestDiff
                ? `自己ベスト +${result.personalBestDiff} pt!`
                : "初記録達成！"}
            </span>
          )}
        </div>
      </div>

      {/* Main Score + Rank Grade */}
      <div className="mt-6 flex flex-col items-center gap-6 sm:flex-row sm:justify-center">
        <div
          className={`flex h-24 w-24 items-center justify-center rounded-2xl bg-gradient-to-br text-4xl font-black shadow-xl ${GRADE_STYLE[result.rankGrade]}`}
        >
          {result.rankGrade}
        </div>
        <div className="text-center sm:text-left">
          <div className="text-xs font-medium text-slate-400">スコア</div>
          <div className="font-mono text-5xl font-black tracking-tight text-white">
            {result.score.toLocaleString()}
            <span className="ml-1.5 text-lg font-bold text-indigo-400">pt</span>
          </div>
          {!isDemo && (
            <div className="mt-1.5 flex items-center justify-center gap-3 text-xs text-slate-300 sm:justify-start">
              <span className="inline-flex items-center gap-1">
                <Trophy className="h-3.5 w-3.5 text-amber-400" />
                今週 <strong>{result.weeklyRank}位</strong>
              </span>
              <span className="text-slate-600">|</span>
              <span className="inline-flex items-center gap-1">
                <Award className="h-3.5 w-3.5 text-cyan-400" />
                歴代 <strong>{result.allTimeRank}位</strong>
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Webhook notification feedback */}
      {result.notifiedReason && !isDemo && (
        <div className="mt-5 flex items-center justify-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-emerald-300">
          <Bell className="h-4 w-4 shrink-0" />
          <span>チャット通知を送信しました：{result.notifiedReason}</span>
        </div>
      )}

      {/* Metrics Grid */}
      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-center">
          <div className="text-[11px] text-slate-400">打鍵速度</div>
          <div className="mt-0.5 font-mono text-xl font-bold text-cyan-300">
            {result.keysPerSec}
            <span className="ml-0.5 text-[11px] font-normal text-slate-400">打/秒</span>
          </div>
          <div className="text-[11px] text-slate-500">{result.wpm} WPM</div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-center">
          <div className="text-[11px] text-slate-400">正確率</div>
          <div className="mt-0.5 font-mono text-xl font-bold text-emerald-300">
            {result.accuracy}%
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-center">
          <div className="text-[11px] text-slate-400">正打 / ミス</div>
          <div className="mt-0.5 font-mono text-xl font-bold text-white">
            {result.correctKeys}
            <span className="mx-1 text-slate-600">/</span>
            <span className="text-rose-400">{result.missKeys}</span>
          </div>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-center">
          <div className="text-[11px] text-slate-400">完走ワード</div>
          <div className="mt-0.5 font-mono text-xl font-bold text-indigo-300">
            {result.completedWords}
            <span className="ml-0.5 text-[11px] font-normal text-slate-400">問</span>
          </div>
        </div>
      </div>

      {/* Weak keys insight */}
      {topMissed.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2 rounded-xl border border-slate-800/80 bg-slate-950/40 px-4 py-2.5 text-xs text-slate-400">
          <span>ミスが多かったキー:</span>
          {topMissed.map(([key, count]) => (
            <span
              key={key}
              className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 font-mono text-rose-300"
            >
              <strong>{key === " " ? "Space" : key}</strong>
              <span className="text-[10px] text-rose-400/80">×{count}</span>
            </span>
          ))}
        </div>
      )}

      {/* Actions */}
      <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-6 py-3 text-sm font-bold text-white shadow-lg shadow-indigo-500/20 transition hover:bg-indigo-500 cursor-pointer"
        >
          <RotateCcw className="h-4 w-4" />
          <span>もう一度挑戦</span>
          <kbd className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[10px]">Space</kbd>
        </button>

        {rankingHref && (
          <Link
            to={rankingHref}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800/70 px-5 py-3 text-sm font-semibold text-slate-200 transition hover:bg-slate-800"
          >
            <Trophy className="h-4 w-4 text-amber-400" />
            <span>ランキングを見る</span>
          </Link>
        )}
      </div>
    </div>
  );
}
