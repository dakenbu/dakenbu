import { useLayoutEffect, useRef } from "react";
import { kanaLabel, RetryMethod, type PersonalMethod } from "../components/PracticeMethod";
import type { InputMethod } from "../training/input-method";
import { CopyResult } from "../components/CopyResult";
import { Link } from "../lib/router";
import { siteOrigin } from "../lib/site";
import { RecordingResult } from "../recording/Recording";
import type { Recording } from "../recording/useRecording";
import { elapsedLabel, initialSeconds, timeLabel, type OvertimeReport } from "./overtime";
import type { saveOvertimeBest } from "./overtime-storage";
import { overtimePath } from "./routes";

export type Result = OvertimeReport & { method?: InputMethod; saved?: Awaited<ReturnType<typeof saveOvertimeBest>> };

// Returning to the very top expands Navbar from h-13 to h-20. Leave room
// for that change before deciding whether the whole introduction fits.
export function showOvertimeSection(start: Element, through: Element) {
  const bottom = through.getBoundingClientRect().bottom + window.scrollY;
  const headerGrowth = window.scrollY > 12 ? 28 * (through.currentCSSZoom ?? 1) : 0;
  const target = bottom + headerGrowth <= window.innerHeight ? document.documentElement : start;
  target.scrollIntoView({ block: "start", behavior: "instant" });
}

export function OvertimeResult({ personal, report, packTitle, onRetry, recording }: {
  personal: PersonalMethod;
  report: Result;
  packTitle: string;
  onRetry: (edit: boolean) => void;
  recording?: Recording;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    // Leave the title fully visible if the actions fit. On short screens
    // align the card just below the sticky header, even after the keyboard closes.
    const section = heading.current?.closest("section");
    if (section) showOvertimeSection(section, section.querySelector(".overtime-actions")!);
  }, []);

  const { complete, durationMs, correctKeys, missKeys, accuracy, extraSeconds, singles, doubles, saved } = report;
  const total = complete ? timeLabel(durationMs / 1000) : elapsedLabel(durationMs);
  const scored = complete && correctKeys > 0;
  const headline = extraSeconds ? total : `${total}で正しく${correctKeys}打`;
  const origin = siteOrigin();
  const method = report.method === "kana" ? "　" + kanaLabel : "";
  const hint = report.method === "kana" && !correctKeys ? "IMEをオフにして、最初のお題からもう一度" : report.hint;
  const shareText = [
    `打鍵部の延長戦「${packTitle}」${method}`,
    extraSeconds ? `${total}（延長${extraSeconds}秒）｜正打${correctKeys}打` : headline,
    `正確率 ${accuracy}%`,
    "#打鍵部",
    ...(origin ? [origin + overtimePath] : []),
  ].join("\n");

  return (
    <section className="overtime-result">
      <p className="text-sm font-bold text-pine">{packTitle}{method}</p>
      <h2 tabIndex={-1} ref={heading} data-scored={scored}>
        {scored ? headline : complete ? "時間切れ" : "途中終了"}
      </h2>
      {!scored && <p>経過時間　{total}</p>}
      {scored && extraSeconds > 0 && (
        <div className="overtime-breakdown">
          <span>{initialSeconds}秒 ＋ 延長{extraSeconds}秒</span>
          {doubles > 0 && <span>＋2秒 × {doubles}回</span>}
          {singles > 0 && <span>＋1秒 × {singles}回</span>}
        </div>
      )}
      <p role="status" className="overtime-best">
        {saved && <>このブラウザの最長 {timeLabel(saved.best)}
          {saved.gain > 0 && <> <strong>最長更新 ＋{saved.gain}秒</strong></>}</>}
        {saved === null && "最長記録を保存できませんでした。"}
      </p>
      <dl>
        <div><dt>正打</dt><dd>{correctKeys}打</dd></div>
        <div><dt>ミス</dt><dd>{missKeys}回</dd></div>
        {correctKeys > 0 && <div><dt>正確率</dt><dd>{accuracy}%</dd></div>}
        {scored && <div><dt>スコア</dt><dd>{report.score.toLocaleString("ja-JP")} pt</dd></div>}
      </dl>
      {hint && <p className="mt-4 font-bold text-pine">{hint}</p>}
      <RetryMethod choice={personal} previous={report.method ?? "roman"} />
      <div className="overtime-actions">
        <button type="button" className="btn-keycap px-6 py-3" onClick={() => onRetry(false)}>もう一度</button>
        <button type="button" className="action-link" onClick={() => onRetry(true)}><span>問題集を変える</span></button>
        <Link to="/practice" className="action-link"><span>自主練に戻る</span></Link>
      </div>
      {report.eligible && <div className="mt-6 flex flex-wrap items-center gap-3">
        <CopyResult text={shareText} online />
      </div>}
      <RecordingResult recording={recording} />
    </section>
  );
}
