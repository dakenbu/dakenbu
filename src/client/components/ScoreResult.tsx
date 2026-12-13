import { type ReactNode, useEffect, useRef } from "react";
import type { ScoreResultData } from "../../shared/types";
import { Link } from "../lib/router";
import { PageLinkIcon } from "./PageLinkIcon";

interface ScoreResultProps {
  packTitle: string;
  result: ScoreResultData;
  maxCombo?: number;
  missKeyCounts: Record<string, number>;
  completedHints?: Array<{ display: string; hint: string }>;
  rankingHref?: string;
  rankingPanel?: ReactNode;
  isDemo?: boolean;
  practiceAction?: ReactNode;
  notesTitle?: string;
  onRetry: () => void;
}

export function ScoreResult({
  packTitle,
  result,
  maxCombo,
  missKeyCounts,
  completedHints = [],
  rankingHref,
  rankingPanel,
  isDemo,
  practiceAction,
  notesTitle = "今回打った用語メモ",
  onRetry,
}: ScoreResultProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const alignStart = Boolean(practiceAction);

  useEffect(() => {
    // A list of six notes can be taller than a phone's entire screen.
    containerRef.current?.scrollIntoView({ behavior: "smooth", block: alignStart ? "start" : "center" });
  }, [alignStart]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("a, button, input, textarea, select, [role='button'], [role='switch']")) {
        return;
      }
      if ((e.key === " " || e.key === "Enter") && !e.repeat) {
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
    <div
      ref={containerRef}
      className="mx-auto max-w-2xl border-y-2 border-[#202622] bg-[#FCFBF7] px-6 py-8 sm:px-8"
    >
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

        <div className="rank-stamp">
          <span className="text-[10px] font-bold tracking-[0.2em]">評価</span>
          <span className="mt-0.5 font-mono text-3xl font-bold leading-none">
            {result.rankGrade}
          </span>
        </div>
      </div>

      {result.notifiedReason && !isDemo && (
        <div className="mt-5 border-l-2 border-[#176448] bg-[#E7F0EC] px-3.5 py-2 text-xs font-medium text-[#114D37]">
          通知送信済み：{result.notifiedReason}
        </div>
      )}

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

      {rankingPanel}

      {/* Sculpted PBT keycaps for missed keys */}
      {topMissed.length > 0 && (
        <div className="mt-5 flex flex-wrap items-center gap-3 text-xs text-[#58605A]">
          <span>ミスの多いキー：</span>
          <div className="flex flex-wrap items-center gap-2.5">
            {topMissed.map(([key, count]) => (
              <span key={key} className="inline-flex items-center gap-1.5">
                <kbd className="keycap-badge uppercase">
                  {key === " " ? "Space" : key}
                </kbd>
                <span className="font-mono text-[11px] font-bold text-[#B83B2A]">×{count}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {completedHints.length > 0 && (
        <div className="mt-5 border-t border-[#D6D3C7] pt-4">
          <div className="text-xs font-bold text-[#58605A]">{notesTitle}</div>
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

      <div className="mt-7 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onRetry}
          className="btn-keycap px-5 py-2.5 text-sm font-bold"
        >
          <span>もう一度打つ</span>
          <kbd className="keycap-badge-on-pine">Space</kbd>
        </button>

        {rankingHref ? (
          <Link to={rankingHref} className="btn-keycap-light px-5 py-2.5 text-sm font-bold">
            今週の番付を見る
          </Link>
        ) : (
          practiceAction ??
          (isDemo && (
            <Link
              to="/login?mode=register"
              className="btn-keycap-light px-5 py-2.5 text-sm font-bold"
            >
              ルームを作る
              <PageLinkIcon />
            </Link>
          ))
        )}
      </div>
    </div>
  );
}
