import { useEffect, useMemo, useRef, useState } from "react";
import { kanaLabel, romanReady, usePersonalMethod } from "../components/PracticeMethod";
import { PageLinkIcon } from "../components/PageLinkIcon";
import { useUsage } from "../lib/usage";
import { CopyResult } from "../components/CopyResult";
import { ScoreStats } from "../components/ScoreStats";
import { TypingGame, type TypingRunSummary } from "../components/TypingGame";
import { practiceMetrics } from "../lib/practice";
import { Link } from "../lib/router";
import { siteOrigin } from "../lib/site";
import { passages, published, passageWords, type Passage } from "./catalog";
import { longTextPath, previewOnly, type PracticeRoute } from "./routes";
import { PracticeLayout } from "./PracticeLayout";
import { PassageBoard } from "./PassageBoard";
import "./passage.css";

function PassageReferences({ references }: Pick<Passage, "references">) {
  if (!references?.length) return null;
  return (
    <section className="passage-references mt-10" aria-labelledby="passage-references-title">
      <h2 id="passage-references-title" className="mb-3 border-l-4 border-pine pl-3 font-bold text-pine">参考文献</h2>
      <ul className="divide-y divide-rule border-y border-rule">
        {references.map(({ title, citation, url, page, locator }) => {
          const href = page ? url + "#page=" + page : url;
          return (
            <li key={href}>
              <a href={href} target="_blank" rel="noopener noreferrer"
                className="group grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 py-4 text-ink-muted focus-visible:outline-pine sm:grid-cols-[1fr_auto_auto] sm:gap-x-4">
                <span className="text-balance font-bold text-pine underline-offset-4 group-hover:underline">{title}</span>
                <span className="col-start-1 row-start-2 text-balance text-sm sm:col-span-3">{citation}</span>
                {(page || locator) && (
                  <span className="col-start-1 text-xs sm:col-start-2 sm:row-start-1 sm:self-center">
                    {[page && `PDF ${page}頁`, locator].filter(Boolean).join(" · ")}
                  </span>
                )}
                <PageLinkIcon newTab className="col-start-[-2] row-start-1 mt-1 text-pine" />
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function PassageRun({ passage }: { passage: Passage }) {
  const [result, setResult] = useState<(TypingRunSummary & { kana: boolean }) | null>(null);
  const personal = usePersonalMethod();
  const kana = personal?.method === "kana";
  const usage = useUsage(!previewOnly && published.some(item => item.id === passage.id) ? "passage" : null, passage.id, romanReady(personal) && !result);
  const words = useMemo(() => passageWords(passage), [passage]);
  useEffect(() => { document.title = passage.title + " | 打鍵部"; }, [passage.title]);
  if (!personal) return null;
  return (
    <>
      {result
        ? <PassageResult kana={result.kana} passage={passage} result={result} onRetry={() => setResult(null)} />
        : <TypingGame personal={personal} mode="ordered" board={PassageBoard} packTitle={passage.title} words={words}
            onPlayingChange={playing => { if (playing && !kana) usage("start", passage.id); }}
            onComplete={summary => { if (!kana) usage("finish", passage.id); setResult({ ...summary, kana }); }} />}
      <PassageReferences references={passage.references} />
    </>
  );
}

export function PassageResult({ passage, result, onRetry, kana }: {
  kana?: boolean;
  passage: Pick<Passage, "id" | "title" | "level">;
  result: Pick<TypingRunSummary, "correctKeys" | "missKeys" | "durationMs">;
  onRetry: () => void;
}) {
  const metrics = practiceMetrics(result.correctKeys, result.missKeys, result.durationMs);
  const seconds = Math.round(result.durationMs / 1000);
  const duration = `${Math.floor(seconds / 60)}分${seconds % 60}秒`;
  const score = metrics.score.toLocaleString("ja-JP");
  const origin = siteOrigin();
  const shareText = [
    `打鍵部の長文打ちで「${passage.title}」（${passage.level}）を最後まで打ちました！`,
    `${kana ? kanaLabel + "｜" : ""}${duration}｜${score} pt｜正確率 ${metrics.accuracy}%`,
    "#打鍵部",
    ...(origin && !previewOnly ? [`${origin}${longTextPath}/${passage.id}`] : []),
  ].join("\n");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, []);
  return (
    <section role="status" className="border-t-[3px] border-pine bg-paper-white p-6">
      <h2 ref={heading} tabIndex={-1} className="scroll-mt-24 text-lg font-bold">最後まで打ちました</h2>
      {kana && <p className="mt-1 text-sm font-bold text-pine">{kanaLabel}</p>}
      <div className="mt-5 text-xs text-ink-muted">スコア</div>
      <div className="mt-1 font-mono text-4xl font-bold">
        {score} <span className="text-base font-medium text-ink-muted">pt</span>
      </div>
      <ScoreStats showSpeed={false} result={{ ...metrics, correctKeys: result.correctKeys, missKeys: result.missKeys }}>
        <div>
          <dt>所要時間</dt>
          <dd className="mt-0.5 font-mono text-lg font-bold">{duration}</dd>
        </div>
      </ScoreStats>
      <div className="mt-6 flex flex-wrap items-center gap-5">
        <button type="button" className="btn-keycap px-5 py-3" onClick={onRetry}>もう一度打つ</button>
        <Link to={longTextPath} className="action-link"><span>別の文章を選ぶ</span></Link>
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <CopyResult text={shareText} online={!previewOnly} />
      </div>
    </section>
  );
}

export { passages };

export default function LongTextPage({ route }: { route: Extract<PracticeRoute, { page: "passage" }> }) {
  const passage = passages.find(item => item.id === route.id);
  return (
    <PracticeLayout route={route} passage={passage}>
      {passage && <PassageRun key={passage.id} passage={passage} />}
    </PracticeLayout>
  );
}
