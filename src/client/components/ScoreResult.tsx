import { useEffect } from "react";
import type { ScoreResultData } from "../../shared/types";
import { Link } from "../lib/router";

interface ScoreResultProps {
  packTitle: string;
  result: ScoreResultData;
  maxCombo?: number;
  missKeyCounts: Record<string, number>;
  completedHints?: Array<{ display: string; hint: string }>;
  rankingHref?: string;
  isDemo?: boolean;
  onRetry: () => void;
}

export function ScoreResult({
  packTitle,
  result,
  maxCombo,
  missKeyCounts,
  completedHints = [],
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
    .slice(0, 5);

  return (
    <div className="mx-auto max-w-2xl border-y-2 border-[#202622] bg-[#FCFBF7] px-6 py-8 sm:px-8">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#D6D3C7] pb-3">
        <span className="text-xs font-bold tracking-[0.06em] text-[#58605A]">
          記録票　{packTitle}
        </span>
        {!isDemo && (
          <span className="font-mono text-xs text-[#58605A]">
            今週 {result.weeklyRank}位 ／ 歴代 {result.allTimeRank}位
          </span>
        )}
      </div>

      {/* Main score + rank stamp */}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-6">
        <div>
          <div className="text-xs text-[#58605A]">スコア</div>
          <div className="mt-1 font-mono text-5xl font-bold text-[#202622]">
            {result.score.toLocaleString()}
            <span className="ml-1.5 text-base font-medium text-[#58605A]">pt</span>
          </div>

          {!isDemo && (result.isNewWeeklyLeader || result.isPersonalBest) && (
            <div className="mt-2 flex flex-wrap gap-3 text-xs font-bold text-[#176448]">
              {result.isNewWeeklyLeader && <span>今週の1位を更新</span>}
              {result.isPersonalBest && (
                <span>
                  {result.personalBestDiff
                    ? `自己ベスト +${result.personalBestDiff} pt`
                    : "初記録"}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex h-20 w-20 flex-col items-center justify-center border-2 border-[#176448] text-[#176448]">
          <span className="text-[10px] font-bold tracking-widest">評価</span>
          <span className="font-mono text-3xl font-bold leading-none">{result.rankGrade}</span>
        </div>
      </div>

      {result.notifiedReason && !isDemo && (
        <div className="mt-5 border-l-2 border-[#176448] bg-[#E7F0EC] px-3.5 py-2 text-xs font-medium text-[#114D37]">
          通知送信済み：{result.notifiedReason}
        </div>
      )}

      {/* Ruled metrics row */}
      <dl className="mt-6 grid grid-cols-2 gap-y-4 border-y border-[#D6D3C7] py-4 sm:grid-cols-4">
        <div>
          <dt className="text-[11px] text-[#7E857F]">打鍵速度</dt>
          <dd className="mt-0.5 font-mono text-lg font-bold text-[#202622]">
            {result.keysPerSec} <span className="text-xs font-normal text-[#58605A]">打/秒</span>
          </dd>
          <dd className="font-mono text-[11px] text-[#7E857F]">{result.wpm} WPM</dd>
        </div>
        <div>
          <dt className="text-[11px] text-[#7E857F]">正確率</dt>
          <dd className="mt-0.5 font-mono text-lg font-bold text-[#202622]">
            {result.accuracy}%
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-[#7E857F]">正打 ／ ミス</dt>
          <dd className="mt-0.5 font-mono text-lg font-bold text-[#202622]">
            {result.correctKeys}
            <span className="mx-1 text-[#B8B4A4]">/</span>
            <span className={result.missKeys > 0 ? "text-[#B83B2A]" : "text-[#58605A]"}>
              {result.missKeys}
            </span>
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-[#7E857F]">完走 ／ 最大連続</dt>
          <dd className="mt-0.5 font-mono text-lg font-bold text-[#202622]">
            {result.completedWords}
            <span className="text-xs font-normal text-[#58605A]">問</span>
            {typeof maxCombo === "number" && (
              <span className="ml-1.5 text-xs font-normal text-[#7E857F]">({maxCombo}打)</span>
            )}
          </dd>
        </div>
      </dl>

      {/* Weak keys */}
      {topMissed.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-[#58605A]">
          <span>ミスの多いキー：</span>
          {topMissed.map(([key, count]) => (
            <span
              key={key}
              className="border border-[#D6D3C7] bg-[#F7F6F0] px-2 py-0.5 font-mono text-[#202622]"
            >
              {key === " " ? "Space" : key}
              <span className="ml-1 text-[#7E857F]">×{count}</span>
            </span>
          ))}
        </div>
      )}

      {/* Terms review (moved out of active play for focus) */}
      {completedHints.length > 0 && (
        <div className="mt-5 border-t border-[#D6D3C7] pt-4">
          <div className="text-xs font-bold text-[#58605A]">今回打った用語メモ</div>
          <ul className="mt-2 space-y-1 text-xs text-[#58605A]">
            {completedHints.map((item) => (
              <li key={item.display} className="flex flex-wrap gap-x-2">
                <strong className="text-[#202622]">{item.display}</strong>
                <span>— {item.hint}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Actions */}
      <div className="mt-7 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onRetry}
          className="rounded-sm bg-[#176448] px-5 py-2.5 text-sm font-bold text-[#F7F6F0] transition hover:bg-[#114D37] cursor-pointer"
        >
          もう一度打つ（Space）
        </button>

        {rankingHref ? (
          <Link
            to={rankingHref}
            className="rounded-sm border border-[#B8B4A4] bg-[#F7F6F0] px-5 py-2.5 text-sm font-bold text-[#202622] transition hover:bg-[#EFECE2]"
          >
            今週の番付を見る
          </Link>
        ) : (
          isDemo && (
            <Link
              to="/login?mode=register"
              className="rounded-sm border border-[#B8B4A4] bg-[#F7F6F0] px-5 py-2.5 text-sm font-bold text-[#202622] transition hover:bg-[#EFECE2]"
            >
              研究室のルームを作る →
            </Link>
          )
        )}
      </div>
    </div>
  );
}
