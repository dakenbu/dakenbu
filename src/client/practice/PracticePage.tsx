import { ArrowUpRight } from "lucide-react";
import { lazy, useEffect, useMemo, useRef, useState } from "react";
import { UsageNotice } from "../components/UsageNotice";
import { useUsage } from "../lib/usage";
import { CopyResult } from "../components/CopyResult";
import { ScoreStats } from "../components/ScoreStats";
import { TypingGame, type TypingRunSummary } from "../components/TypingGame";
import { practiceMetrics } from "../lib/practice";
import { Link } from "../lib/router";
import { siteOrigin } from "../lib/site";
import { passages, published, passageWords, type Passage } from "./catalog";
import { longTextPath, practiceMenus, previewOnly, type practiceRoute } from "./routes";
import { PassageBoard } from "./PassageBoard";
import "./passage.css";

const EndurancePractice = lazy(() => import("./EndurancePractice"));
const OvertimePractice = lazy(() => import("./OvertimePractice"));
const row = "block border-b border-rule bg-paper-white p-5 hover:bg-pine-tint focus-visible:outline-pine";

function PassageList() {
  useUsage(published.length && !previewOnly ? "library" : null);
  if (!passages.length) return <p>ただいま原稿を準備しています。</p>;
  const subjects = [...new Set(passages.map(item => item.subject))];
  return (
    <>
      <p className="mb-5 text-sm text-ink-muted">教養編・学部編・専門編は、文章を読むときに必要な予備知識の目安です。</p>
      {subjects.map(subject => (
        <section key={subject} className="mb-8">
          <h2 className="mb-2 border-l-4 border-pine pl-3 font-bold text-pine">{subject}</h2>
          {passages.filter(item => item.subject === subject).map(item => (
            <Link key={item.id} to={longTextPath + "/" + item.id} className={row}>
              <span className="flex flex-wrap items-baseline gap-3">
                <span className="text-xs font-bold text-pine">{item.level}</span>
                <span className="font-bold">{item.title}</span>
                <span className="ml-auto text-sm text-ink-muted">
                  {item.segments.reduce((n, segment) => n + Array.from(segment.display).length, 0)}字
                </span>
              </span>
            </Link>
          ))}
        </section>
      ))}
    </>
  );
}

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
                <ArrowUpRight size={17} className="col-start-[-2] row-start-1 mt-1 text-pine" aria-hidden />
                <span className="sr-only">新しいタブで開く</span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function PassageRun({ passage }: { passage: Passage }) {
  const [result, setResult] = useState<TypingRunSummary | null>(null);
  const usage = useUsage(!previewOnly && published.some(item => item.id === passage.id) ? "passage" : null, passage.id, !result);
  const words = useMemo(() => passageWords(passage), [passage]);
  useEffect(() => { document.title = passage.title + " | 打鍵部"; }, [passage.title]);
  return (
    <>
      {result
        ? <PassageResult passage={passage} result={result} onRetry={() => setResult(null)} />
        : <TypingGame mode="ordered" board={PassageBoard} packTitle={passage.title} words={words}
            onPlayingChange={playing => { if (playing) usage("start", passage.id); }}
            onComplete={summary => { usage("finish", passage.id); setResult(summary); }} />}
      <PassageReferences references={passage.references} />
    </>
  );
}

export function PassageResult({ passage, result, onRetry }: {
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
    `${duration}｜${score} pt｜正確率 ${metrics.accuracy}%`,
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
      <div className="mt-5 text-xs text-ink-muted">スコア</div>
      <div className="mt-1 font-mono text-4xl font-bold">
        {score} <span className="text-base font-medium text-ink-muted">pt</span>
      </div>
      <ScoreStats showSpeed={false} result={{ ...metrics, correctKeys: result.correctKeys, missKeys: result.missKeys }}>
        <div>
          <dt className="text-[11px] text-ink-faint">所要時間</dt>
          <dd className="mt-0.5 font-mono text-lg font-bold">{duration}</dd>
        </div>
      </ScoreStats>
      <div className="mt-6 flex flex-wrap items-center gap-5">
        <button type="button" className="btn-keycap px-5 py-3" onClick={onRetry}>もう一度打つ</button>
        <Link to={longTextPath} className="font-bold text-pine">別の文章を選ぶ</Link>
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <CopyResult text={shareText} online={!previewOnly} />
      </div>
    </section>
  );
}

export default function PracticePage({ route }: { route: NonNullable<ReturnType<typeof practiceRoute>> }) {
  const passage = route.page === "passage" ? passages.find(item => item.id === route.id) : undefined;
  const endurance = route.page === "endurance";
  const overtime = route.page === "overtime";
  const practiceClass = overtime ? " overtime-page" : endurance ? " endurance-page" : "";
  return (
    <div className={`mx-auto px-5 py-8 sm:py-12 ${passage ? "max-w-[908px] passage-page" : "max-w-3xl"}${practiceClass}`}>
      <nav aria-label="現在の位置" className="mb-4 flex gap-2 text-sm font-bold text-pine">
        <Link to="/">打鍵部</Link>
        {route.page !== "menu" && <> / <Link to="/practice">自主練</Link></>}
        {route.page === "passage" && <> / <Link to={longTextPath}>長文打ち</Link></>}
      </nav>
      <h1 className="text-2xl font-bold">{passage?.title ?? route.title}</h1>
      <p className="mb-6 mt-2 text-sm text-ink-muted">
        {passage && <span className="mr-4 inline-block">{passage.subject} · {passage.level}</span>}
        <span className="inline-block">{route.page === "list" || passage
          ? "ログイン不要 · 時間制限なし · 番付なし" : "ログイン不要 · 番付なし"}</span>
      </p>
      {route.page === "menu" && practiceMenus.map(menu => (
        <Link key={menu.path} to={menu.path} className={row}>
          <h2 className="text-lg font-bold text-pine">{menu.title}{!menu.available && "（準備中）"}</h2>
          <p className="mt-2 text-sm">{menu.description}</p>
        </Link>
      ))}
      {route.page === "list" && <PassageList />}
      {passage && <PassageRun key={passage.id} passage={passage} />}
      {endurance && <EndurancePractice />}
      {overtime && <OvertimePractice />}
      {(endurance || (!previewOnly && (passage || route.page === "list"))) && <UsageNotice page="practice" />}
    </div>
  );
}
