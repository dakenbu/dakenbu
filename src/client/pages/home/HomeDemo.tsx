import {
  type MouseEvent, type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore,
} from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import { GAME_DURATION_SEC } from "../../../shared/scoring";
import type { AuthUser, WordPackDetail } from "../../../shared/types";
import { PageLinkIcon } from "../../components/PageLinkIcon";
import { PracticeSettings } from "../../components/PracticeSettings";
import { RetryButton, ScoreResult } from "../../components/ScoreResult";
import { TypingGame, type FirstKeyPreview } from "../../components/TypingGame";
import { api } from "../../lib/api";
import { practiceResult, type PracticeResult } from "../../lib/practice";
import { Link } from "../../lib/router";
import { useVisit } from "../../lib/useVisit";
import { Introduction, PublicCourses } from "./Intro";

const DAILY = "preset-ja-daily";
const labels = new Map([
  [DAILY, "日常"],
  ["preset-ja-academic", "論文・レポート"],
  ["preset-ja-it-ai", "情報科学・AI"],
]);
const packOrder = [...labels.keys()];
function orderOf(pack: WordPackDetail) {
  const index = packOrder.indexOf(pack.id);
  return index < 0 ? packOrder.length : index;
}

// Keep the tab order in sync with the visible order, including on a phone
// rotated to landscape. Only the course links move, never the running game.
const compact = typeof matchMedia === "function" ? matchMedia("(width < 40rem), (pointer: coarse)") : undefined;
function watchLayout(onChange: () => void) {
  compact?.addEventListener("change", onChange);
  return () => compact?.removeEventListener("change", onChange);
}
const coursesFirst = () => compact?.matches ?? false;

// A pointer choice releases the previous button so Space can start the demo
// or scroll past it. Tab and keyboard activation keep their native behavior.
function keepPageShortcut(event: MouseEvent<HTMLButtonElement>) {
  if (event.button !== 0) return;
  event.preventDefault();
  const previous = document.activeElement;
  if (previous instanceof HTMLElement && previous !== document.body) previous.blur();
}

function DemoStart({ packs, selected, onSelect, preview, pickAgain }: {
  packs: WordPackDetail[];
  selected: WordPackDetail;
  onSelect: (id: string) => void;
  preview: FirstKeyPreview;
  pickAgain: boolean;
}) {
  const [expanded, setExpanded] = useState(pickAgain);
  const title = selected.id === DAILY ? "日常のことば" : labels.get(selected.id) ?? selected.title;
  const choices = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!pickAgain) return;
    // Keep the shortcut in view without making Space reselect the current pack.
    choices.current?.focus({ preventScroll: true });
    choices.current?.scrollIntoView?.({ block: "center", behavior: "instant" });
  }, [pickAgain]);
  return (
    <section className="home-demo" aria-label={`${GAME_DURATION_SEC}秒の腕試し`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 sm:gap-x-3">
        <button type="button" onClick={preview.onStart} className="home-try btn-keycap min-h-11 px-4 py-2.5 text-[15px] font-bold"
          aria-describedby="demo-requirements">
          {title}で試す <ArrowRight size={18} aria-hidden="true" />
        </button>
        <p id="demo-requirements" className="flex-1 text-xs leading-relaxed text-ink-muted sm:text-[13px]">
          登録不要<span className="block">パソコンか<span className="inline-block whitespace-nowrap">外付けキーボードで</span></span>
        </p>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-4">
        <span className="home-shortcut text-xs text-ink-muted"><kbd ref={preview.shortcutRef} className="keycap-badge">Space</kbd> でも開始</span>
        <button type="button" aria-expanded={expanded} aria-controls="demo-options" onMouseDown={keepPageShortcut}
          onClick={() => setExpanded(!expanded)}
          className="inline-flex min-h-11 cursor-pointer items-center gap-1 text-[13px] font-bold text-pine hover:underline">
          お題を選ぶ・設定 <ChevronDown size={16} aria-hidden="true" className={expanded ? "rotate-180" : ""} />
        </button>
      </div>
      <div id="demo-options" hidden={!expanded} className="mt-1 border-y border-rule py-3 text-center">
        <div ref={choices} tabIndex={-1} role="group" aria-label="腕試しのお題" className="flex flex-wrap justify-center gap-x-1">
          {packs.map(pack => (
            <button type="button" key={pack.id} onMouseDown={keepPageShortcut} onClick={() => onSelect(pack.id)}
              aria-pressed={pack.id === selected.id}
              className="min-h-11 min-w-11 scroll-mt-40 cursor-pointer border-b-2 border-transparent px-2 text-sm text-ink-muted hover:text-pine aria-pressed:border-pine aria-pressed:font-bold aria-pressed:text-pine">
              {labels.get(pack.id) ?? pack.title}
            </button>
          ))}
        </div>
        <div className="my-3" aria-live="polite">
          <p className="text-xs text-ink-muted">最初のお題（全{selected.words.length}問）</p>
          <p className="mt-1 text-lg font-bold">{preview.word.display}</p>
          {preview.word.reading !== preview.word.display && <p className="text-xs text-ink-muted">{preview.word.reading}</p>}
          <p className="font-mono text-pine [overflow-wrap:anywhere]">{preview.romaji}</p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2">
          <PracticeSettings {...preview.sound} onMouseDown={keepPageShortcut} />
          <button type="button" onClick={preview.onStart} aria-describedby="demo-input"
            className="btn-keycap-light px-3 py-2 text-sm font-bold">このお題で試す <ArrowRight size={16} aria-hidden="true" /></button>
        </div>
        <p id="demo-input" className="mt-3 text-xs text-ink-muted">パソコンか外付けキーボードで、半角英数を入力してください。</p>
      </div>
    </section>
  );
}

export interface DemoProps {
  user: AuthUser | null;
  focused: boolean;
  onFocusModeChange: (active: boolean) => void;
  resetDemo?: Ref<() => void>;
}

export function HomeDemo({ user, focused, onFocusModeChange, resetDemo }: DemoProps) {
  const visit = useVisit("home");
  const compactLayout = useSyncExternalStore(watchLayout, coursesFirst, () => false);
  const [packs, setPacks] = useState<WordPackDetail[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState(DAILY);
  const [lastResult, setLastResult] = useState<PracticeResult | null>(null);
  const [pickAgain, setPickAgain] = useState(false);
  const abort = useRef<() => void>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => {
    if (lastResult) resultHeading.current?.focus({ preventScroll: true });
  }, [lastResult]);

  // The wordmark can return to the introduction without a reload or a second visit.
  useImperativeHandle(resetDemo, () => () => {
    abort.current?.();
    setLastResult(null);
    setPickAgain(false);
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  useEffect(() => {
    let current = true;
    void api.getDemoPacks().then(res => {
      if (current) setPacks(res.packs.filter(pack => pack.words.length > 0).sort((a, b) => orderOf(a) - orderOf(b)));
    }).catch(() => {
      if (current) setPacks([]);
    });
    return () => { current = false; };
  }, [attempt]);

  const selected = packs?.find(pack => pack.id === selectedId) ?? packs?.[0];
  const start = !focused && !lastResult;
  const leadWithCourses = start && compactLayout;
  // Each layout has its own course slot. A shared key would force React to
  // move the demo DOM, taking an open settings dialog out of the top layer.
  const courses = !focused && <PublicCourses />;
  return (
    <div className={start ? "home-start" : undefined} data-courses-first={leadWithCourses || undefined}>
      {start ? <Introduction /> : !lastResult && <h1 className="sr-only">{GAME_DURATION_SEC}秒の腕試し</h1>}
      {leadWithCourses && courses}
      {/* Keep the game mounted as its preview turns into the first prompt. */}
      {!packs ? (
        <p role="status" className="home-demo text-sm text-ink-muted">お題を読み込み中…</p>
      ) : !selected ? (
        <div className="home-demo text-sm" role="status">
          お題を読み込めませんでした。
          <button type="button" className="min-h-11 cursor-pointer font-bold text-pine underline" onClick={() => {
            setPacks(null);
            setAttempt(value => value + 1);
          }}>再読み込み</button>
        </div>
      ) : (
        <TypingGame
          packTitle={selected.title}
          words={selected.words}
          startMode="firstKey"
          abortRef={abort}
          renderFirstKeyPreview={preview => lastResult ? (
            <section aria-label="腕試しの記録票" className="py-6 [&>div]:scroll-mt-24 [&_dt]:text-ink-muted">
              <ScoreResult
                packTitle={selected.title}
                heading={
                  <h1 ref={resultHeading} tabIndex={-1} className="text-lg font-black text-pine focus:outline-hidden">
                    <span className="sr-only">腕試しの結果、</span>
                    {GAME_DURATION_SEC}秒で{lastResult.result.completedWords}問
                    <span className="sr-only">、{lastResult.result.score}点</span>
                  </h1>
                }
                result={lastResult.result}
                maxCombo={lastResult.maxCombo}
                missKeyCounts={lastResult.missKeyCounts}
                completedHints={lastResult.completedHints}
                isDemo
                // TypingGame stays mounted and owns the shortcut on the result screen too.
                practiceAction={<>
                  <RetryButton shortcutRef={preview.shortcutRef} onRetry={preview.onStart} />
                  <button type="button" className="btn-keycap-light px-4 py-2.5 text-sm font-bold" onClick={() => {
                    setPickAgain(true);
                    setLastResult(null);
                  }}>お題を選び直す</button>
                  {user ? (
                    <Link to="/dashboard" className="inline-flex min-h-11 items-center gap-1 text-sm font-bold text-pine hover:underline">
                      管理画面を開く <PageLinkIcon />
                    </Link>
                  ) : (
                    <a href="#room-guide" className="inline-flex min-h-11 items-center gap-1 text-sm font-bold text-pine hover:underline">
                      ルームの使い方 <span aria-hidden="true">↓</span>
                    </a>
                  )}
                </>}
              />
            </section>
          ) : (
            <DemoStart packs={packs} selected={selected} onSelect={setSelectedId} preview={preview} pickAgain={pickAgain} />
          )}
          onFocusModeChange={active => {
            if (active) {
              setLastResult(null);
              setPickAgain(false);
              window.scrollTo({ top: 0, behavior: "instant" });
            }
            onFocusModeChange(active);
          }}
          onPlayingChange={playing => { if (playing) visit("start"); }}
          onComplete={summary => {
            visit("finish");
            setLastResult(practiceResult(summary));
          }}
        />
      )}
      {!leadWithCourses && courses}
    </div>
  );
}
