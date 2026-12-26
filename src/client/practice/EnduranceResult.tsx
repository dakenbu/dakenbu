import { useId, useLayoutEffect, useRef } from "react";
import { computeScoreMetrics } from "../../shared/scoring";
import { kanaLabel } from "../components/PracticeMethod";
import { strokeCap, strokeName } from "../lib/kana-keys";
import { CopyResult } from "../components/CopyResult";
import { formatAccuracy } from "../lib/practice";
import { Link } from "../lib/router";
import { siteOrigin } from "../lib/site";
import { endurancePath } from "./routes";
import { MinuteChart } from "./MinuteChart";
import {
  accuracy, accuracyLabel, changeOverRun, minuteMs, timeLabel, totalCounts, type Counts,
} from "./endurance-stats";
import type { EnduranceReport } from "./endurance-storage";

function TrendSummary({ intervals }: { intervals: Counts[] }) {
  const change = changeOverRun(intervals);
  if (!change) return null;
  const { correct, points } = change;
  if (correct === 0 && points === 0) {
    return <p className="endurance-finding">最初の1分と最後の1分で、正打数も正確率も同じでした。</p>;
  }
  return (
    <p className="endurance-finding">
      最後の1分は最初の1分と比べて、
      {correct === 0 ? "正打数は変わらず" : <>
        正打が<strong>{Math.abs(correct)}打</strong>{correct > 0 ? "増え" : "減り"}
      </>}、
      {points === 0 ? "正確率は同じでした。" : <>
        正確率は<strong>{formatAccuracy(Math.abs(points))}ポイント</strong>{points > 0 ? "上がりました。" : "下がりました。"}
      </>}
    </p>
  );
}

function Difference({ value, unit }: { value: number; unit: "打" | "ポイント" }) {
  const sign = value < 0 ? "−" : value > 0 ? "＋" : "±";
  return (
    <dd className={value > 0 ? "text-pine" : "text-ink-muted"}>
      前回比 {sign}{unit === "打" ? Math.abs(value) : formatAccuracy(Math.abs(value))}{unit}
    </dd>
  );
}

function RetriedPairs({ rows, kana }: { rows: EnduranceReport["corrections"]; kana: boolean }) {
  if (!rows.length) return null;
  const keycap = (key: string) => kana
    ? <kbd className="keycap-badge" title={strokeName(key)}>{strokeCap(key)}</kbd>
    : <kbd className="keycap-badge">{key.toUpperCase()}</kbd>;
  return (
    <section className="endurance-retries">
      <h3>打ち直しが多かった並び</h3>
      <table aria-label="打ち直しが多かった並び">
        <thead>
          <tr><th scope="col">並び</th><th scope="col">打ち直し</th><th scope="col">最初の誤打</th></tr>
        </thead>
        <tbody>
          {rows.map(({ pair, count, retries, common }) => {
            const [from, to] = kana ? pair.split("/") : pair;
            return <tr key={pair}>
              <th scope="row">
                <span>{keycap(from)} → {keycap(to)}</span>
              </th>
              <td><span>{count}回中 <span><b>{retries}</b> 回</span></span></td>
              <td>{common
                ? <span>{keycap(common[0])} が {common[1]}回</span>
                : "—"}</td>
            </tr>;
          })}
        </tbody>
      </table>
      <details>
        <summary>ミスと打ち直しの数え方</summary>
        <p>同じ位置で何度間違えても、打ち直しは1か所と数えます。{kana
          ? "「が」を か → ゜ → ゜ → ゛ と打つと、ミスは2回、か → ゛ の打ち直しは1か所です。英数字を打ったときもキーのかなで示します。"
          : "「き」を K → O → O → I と打つと、ミスは2回、K → I の打ち直しは1か所です。"}</p>
        <p>打ち直す前に練習が終わった場合は、ミスだけを数えます。</p>
        <p>最初に押し間違えたキーが打ち直しの半数を超えた場合に、そのキーと回数を「最初の誤打」に表示します。</p>
      </details>
    </section>
  );
}

export function EnduranceResult({ report, packTitle, onRetry, cheer }: {
  cheer?: string;
  report: EnduranceReport;
  packTitle: string;
  onRetry: (edit: boolean) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const storageNotice = useId();
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, []);

  const { completed, durationMs, intervals, previous } = report;
  const full = Math.floor(durationMs / minuteMs);
  const seconds = Math.floor(durationMs / 1000);
  const partial = intervals[full] && {
    label: seconds % 60 ? "最後の" + (seconds % 60) + "秒" : "1秒未満",
    counts: intervals[full],
  };
  const total = totalCounts(intervals);
  const currentAccuracy = accuracy(total);
  const before = completed && previous ? totalCounts(previous) : null;
  const previousAccuracy = before && accuracy(before);
  const { score, keysPerSec } = computeScoreMetrics(total.correct, total.misses, durationMs);
  const kana = report.method === "kana";
  const pack = packTitle === "すべて" ? "すべての問題集" : packTitle;
  const points = score.toLocaleString("ja-JP");
  const correct = total.correct.toLocaleString("ja-JP");
  const accuracyText = accuracyLabel(total);
  const origin = siteOrigin();
  const shareText = completed && currentAccuracy !== null ? [
    `打鍵部の耐久練習「${pack}」を${full}分完走しました！`,
    `${kana ? kanaLabel + "｜" : ""}${points} pt｜正打数 ${correct}打｜正確率 ${accuracyText}`,
    "#打鍵部",
    ...(origin ? [origin + endurancePath] : []),
  ].join("\n") : null;
  return (
    <article className="endurance-result">
      <header className="text-xs font-bold text-ink-muted">
        耐久練習の記録票　<span className="font-medium">{pack}{kana && "　" + kanaLabel}</span>
      </header>
      <div className="mb-3 mt-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 ref={heading} tabIndex={-1} aria-describedby={report.storageError ? storageNotice : undefined}
          className="scroll-mt-32 text-2xl font-bold text-pine outline-none">
          {completed ? <><b className="text-3xl">{full}</b>分完走</>
            : <>途中終了 <b>{seconds ? timeLabel(seconds) : "1秒未満"}</b></>}
        </h2>
        <span className="font-mono text-sm"><b className="text-xl">{points}</b> pt</span>
      </div>
      {cheer && <p role="status" className="mb-3 font-bold text-pine">{cheer}</p>}
      {completed && currentAccuracy !== null && <TrendSummary intervals={intervals} />}
      {!completed && <p className="text-sm text-ink-muted">途中終了のため、完走記録は更新していません。</p>}
      {completed && currentAccuracy === null && <p className="text-sm text-ink-muted">打鍵がなかったため、完走記録は更新していません。</p>}
      <dl className="endurance-stats">
        <div>
          <dt>正打数</dt><dd><b>{correct}</b> 打</dd>
          {before && <Difference value={total.correct - before.correct} unit="打" />}
        </div>
        <div>
          <dt>正確率</dt><dd><b>{accuracyText}</b></dd>
          {previousAccuracy !== null && currentAccuracy !== null &&
            <Difference value={currentAccuracy - previousAccuracy} unit="ポイント" />}
        </div>
        <div><dt>ミス</dt><dd><b className={total.misses ? "text-shu" : ""}>{total.misses}</b> 回</dd></div>
        <div><dt>平均速度</dt><dd><b>{keysPerSec.toFixed(2)}</b> 打/秒</dd></div>
      </dl>
      {currentAccuracy !== null && <MinuteChart intervals={intervals.slice(0, full)} partial={partial} />}
      <RetriedPairs rows={report.corrections} kana={kana} />
      {report.saving && <p role="status" className="mt-4 text-sm">記録を保存しています。</p>}
      {report.storageError && <p id={storageNotice} role="status" className="mt-4 text-sm text-shu">このブラウザに記録をすべて保存できませんでした。</p>}
      <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-4 text-sm font-bold">
        <button type="button" onClick={() => onRetry(false)} className="btn-keycap px-5 py-3">もう一度</button>
        <button type="button" onClick={() => onRetry(true)} className="cursor-pointer text-pine hover:underline">条件を変える</button>
        <Link to="/practice" className="text-ink-muted hover:underline">自主練に戻る</Link>
      </div>
      {shareText && (
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <CopyResult text={shareText} online />
        </div>
      )}
    </article>
  );
}
