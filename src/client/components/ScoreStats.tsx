import type { ReactNode } from "react";
import type { ScoreResultData } from "../../shared/types";

export function ScoreStats({ result, children, showSpeed = true }: {
  result: Pick<ScoreResultData, "keysPerSec" | "wpm" | "accuracy" | "correctKeys" | "missKeys">;
  children: ReactNode;
  showSpeed?: boolean;
}) {
  const layout = showSpeed
    ? "grid grid-cols-2 sm:grid-cols-4"
    : "flex flex-wrap justify-between gap-x-4 sm:grid sm:grid-cols-3";
  return (
    <dl className={`mt-6 gap-y-4 border-y border-rule py-4 [&_dt]:text-[0.8125rem] [&_dt]:text-ink-muted ${layout}`}>
      {showSpeed && (
        <div>
          <dt>打鍵速度</dt>
          <dd className="mt-0.5 font-mono text-lg font-bold text-[#202622]">
            {result.keysPerSec} <span className="text-xs font-normal text-[#58605A]">打/秒</span>
          </dd>
          <dd className="font-mono text-xs text-ink-muted">{result.wpm} WPM</dd>
        </div>
      )}
      <div>
        <dt>正確率</dt>
        <dd className="mt-0.5 font-mono text-lg font-bold text-[#202622]">
          {result.accuracy}%
        </dd>
      </div>
      <div>
        <dt>正打 ／ ミス</dt>
        <dd className="mt-0.5 font-mono text-lg font-bold text-[#202622]">
          {result.correctKeys}
          <span className="mx-1 text-ink-muted">/</span>
          <span className={result.missKeys > 0 ? "text-[#B83B2A]" : "text-[#58605A]"}>
            {result.missKeys}
          </span>
        </dd>
      </div>
      {children}
    </dl>
  );
}
