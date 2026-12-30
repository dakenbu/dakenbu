import { type ReactNode, type Ref, useEffect, useRef } from "react";
import type { ScoreResultData } from "../../shared/types";
import { scoreWeekLabel } from "../lib/practice";
import { Link } from "../lib/router";
import { ScoreStats } from "./ScoreStats";
import { PageLinkIcon } from "./PageLinkIcon";

interface ScoreResultProps {
  packTitle: string;
  heading?: ReactNode;
  headingAction?: ReactNode;
  result: ScoreResultData;
  scoreLabel?: string;
  maxCombo?: number;
  missKeyCounts: Record<string, number>;
  completedHints?: Array<{ display: string; hint: string }>;
  rankingHref?: string;
  rankingPanel?: ReactNode;
  isDemo?: boolean;
  practiceAction?: ReactNode;
  notesTitle?: string;
  onRetry?: () => void;
}

export function RetryButton({ onRetry, shortcutRef, ref }: {
  onRetry: () => void; shortcutRef?: Ref<HTMLElement>; ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button ref={ref} type="button" onClick={onRetry} className="btn-keycap px-5 py-2.5 text-sm font-bold">
      <span>もう一度打つ</span>
      {shortcutRef && <kbd ref={shortcutRef} className="keycap-badge-on-pine">Space</kbd>}
    </button>
  );
}

export function ScoreResult({
  packTitle,
  heading,
  headingAction,
  result,
  scoreLabel = "スコア",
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
  const titleRef = useRef<HTMLHeadingElement>(null);
  const weekLabel = scoreWeekLabel(result);

  useEffect(() => {
    // Only the home demo supplies its own focused heading and visible shortcut.
    // Keep Space available for reading notes before registering a score.
    titleRef.current?.focus({ preventScroll: true });
    containerRef.current?.scrollIntoView?.({
      behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      block: "start",
    });
  }, []);

  const topMissed = Object.entries(missKeyCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  return (
    <div
      ref={containerRef}
      className="mx-auto max-w-2xl scroll-mt-24 border-y-2 border-[#202622] bg-[#FCFBF7] px-6 py-8 sm:px-8"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[#D6D3C7] pb-3">
        {heading ? <>
          <span className="text-xs font-bold tracking-[0.06em] text-ink-muted">記録票　{packTitle}</span>
          {heading}
        </> : (
          <h2 ref={titleRef} tabIndex={-1} className="text-sm font-bold text-ink-muted focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-pine">
            記録票　{packTitle}
          </h2>
        )}
        {!isDemo && (
          <span className="font-mono text-xs text-[#58605A]">
            {weekLabel} {result.weeklyRank}位 ／ 歴代 {result.allTimeRank}位
          </span>
        )}
        {headingAction}
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-6">
        <div>
          <div className="text-xs text-[#58605A]">{scoreLabel}</div>
          <div className="mt-1 font-mono text-5xl font-bold text-[#202622]">
            {result.score.toLocaleString()}
            <span className="ml-1.5 text-base font-medium text-[#58605A]">pt</span>
          </div>

          {!isDemo && (result.isNewWeeklyLeader || result.isPersonalBest) && (
            <div className="mt-2 flex flex-wrap gap-3 text-xs font-bold text-[#176448]">
              {result.isNewWeeklyLeader && <span>{weekLabel}の1位を更新</span>}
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
          {result.notifiedReason}の通知を依頼しました
        </div>
      )}

      <ScoreStats result={result}>
        <div>
          <dt>完走 ／ 最大連続</dt>
          <dd className="mt-0.5 font-mono text-lg font-bold text-[#202622]">
            {result.completedWords}
            <span className="text-xs font-normal text-[#58605A]">問</span>
            {typeof maxCombo === "number" && (
              <span className="ml-1.5 text-xs font-normal text-ink-muted">({maxCombo}打)</span>
            )}
          </dd>
        </div>
      </ScoreStats>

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
        {onRetry && <RetryButton onRetry={onRetry} />}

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
