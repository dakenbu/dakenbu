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
    <dl className={`mt-6 gap-y-4 border-y border-[#D6D3C7] py-4 ${layout}`}>
      {showSpeed && (
        <div>
          <dt className="text-[11px] text-[#7E857F]">打鍵速度</dt>
          <dd className="mt-0.5 font-mono text-lg font-bold text-[#202622]">
            {result.keysPerSec} <span className="text-xs font-normal text-[#58605A]">打/秒</span>
          </dd>
          <dd className="font-mono text-[11px] text-[#7E857F]">{result.wpm} WPM</dd>
        </div>
      )}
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
      {children}
    </dl>
  );
}
