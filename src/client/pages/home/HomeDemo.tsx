import {
  type MouseEvent, type Ref, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore,
} from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import { GAME_DURATION_SEC } from "../../../shared/scoring";
import type { AuthUser, WordPackDetail } from "../../../shared/types";
import { useButtonActivation } from "../../training/button-activation";
import { PageLinkIcon } from "../../components/PageLinkIcon";
import { kanaLabel, kanaRequirements, PracticeMethod, RetryMethod, usePersonalMethod, type PersonalMethod } from "../../components/PracticeMethod";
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

function DemoStart({ packs, selected, onSelect, preview, pickAgain, personal }: {
  personal: PersonalMethod;
  packs: WordPackDetail[];
  selected: WordPackDetail;
  onSelect: (id: string) => void;
  preview: FirstKeyPreview;
  pickAgain: boolean;
}) {
  const [expanded, setExpanded] = useState(pickAgain);
  const kana = personal.method === "kana";
  const title = selected.id === DAILY ? "日常のことば" : labels.get(selected.id) ?? selected.title;
  const choices = useRef<HTMLDivElement>(null);
  const activation = useButtonActivation();
  useLayoutEffect(() => {
    if (!pickAgain) return;
    // Keep the shortcut in view without making Space reselect the current pack.
    choices.current?.focus({ preventScroll: true });
    choices.current?.scrollIntoView?.({ block: "center", behavior: "instant" });
  }, [pickAgain]);
  return (
    <section {...activation} className="home-demo" aria-label={`${GAME_DURATION_SEC}秒の腕試し`}>
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <button type="button" aria-expanded={expanded} aria-controls="demo-options" onMouseDown={keepPageShortcut}
          onClick={() => setExpanded(!expanded)}
          className="inline-flex min-h-11 cursor-pointer items-center gap-1 text-[13px] font-bold text-pine hover:underline">
          お題を選ぶ <ChevronDown size={16} aria-hidden="true" className={expanded ? "rotate-180" : ""} />
        </button>
        <PracticeSettings {...preview.sound} onMouseDown={keepPageShortcut} />
      </div>
      <PracticeMethod choice={personal} />
      {preview.unavailable && <p role="alert" className="mt-2 text-sm text-shu">{preview.unavailable}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 sm:gap-x-3">
        <button type="button" onClick={preview.onStart} disabled={!!preview.unavailable} className="home-try btn-keycap min-h-11 px-4 py-2.5 text-[15px] font-bold"
          aria-describedby="demo-requirements">
          {title}で試す <ArrowRight size={18} aria-hidden="true" />
        </button>
        <p id="demo-requirements" className="flex-1 text-xs leading-relaxed text-ink-muted sm:text-[13px]">
          登録不要<span className="block">{kana ? "JIS配列・IMEオフ" : <>パソコンか<span className="inline-block whitespace-nowrap">外付けキーボードで</span></>}</span>
        </p>
      </div>
      <p className="home-shortcut mt-2 text-xs text-ink-muted"><kbd ref={preview.shortcutRef} className="keycap-badge">Space</kbd> でも開始</p>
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
          {preview.reading && preview.reading !== preview.word.display && <p className="text-xs text-ink-muted">{preview.reading}</p>}
          <p className="font-mono text-pine [overflow-wrap:anywhere]">{kana ? preview.guide.replaceAll(" ", "␣") : preview.guide}</p>
        </div>
        <button type="button" onClick={preview.onStart} disabled={!!preview.unavailable} aria-describedby="demo-input"
          className="btn-keycap-light px-3 py-2 text-sm font-bold">このお題で試す <ArrowRight size={16} aria-hidden="true" /></button>
        <p id="demo-input" className="mt-3 text-xs text-ink-muted">{kana ? kanaRequirements : "パソコンか外付けキーボードで、半角英数を入力してください。"}</p>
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
  const retryActivation = useButtonActivation();
  const personal = usePersonalMethod();
  const kana = personal?.method === "kana";
  const compactLayout = useSyncExternalStore(watchLayout, coursesFirst, () => false);
  const [packs, setPacks] = useState<WordPackDetail[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState(DAILY);
  const [lastResult, setLastResult] = useState<(PracticeResult & { method: PersonalMethod["method"] }) | null>(null);
  const [pickAgain, setPickAgain] = useState(false);
  const abort = useRef<() => void>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const focusRetry = useRef(false);

  useLayoutEffect(() => {
    if (!focusRetry.current) return;
    focusRetry.current = false;
    retryButton.current?.focus();
  }, [kana, lastResult]);

  useLayoutEffect(() => {
    if (lastResult) resultHeading.current?.focus({ preventScroll: true });
  }, [lastResult]);

  // The wordmark can return to the introduction without a reload or a second visit.
  useImperativeHandle(resetDemo, () => () => {
    abort.current?.();
    setLastResult(null);
    setPickAgain(false);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void api.getDemoPacks(controller.signal).then(res => {
      if (!controller.signal.aborted) setPacks(res.packs.filter(pack => pack.words.length > 0).sort((a, b) => orderOf(a) - orderOf(b)));
    }).catch(() => {
      if (!controller.signal.aborted) setPacks([]);
    });
    return () => controller.abort();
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
      {!packs || !personal ? (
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
          personal={personal}
          packTitle={selected.title}
          words={selected.words}
          startMode="firstKey"
          abortRef={abort}
          renderFirstKeyPreview={preview => lastResult ? (
            <section {...retryActivation} aria-label="腕試しの記録票" className="py-6 [&>div]:scroll-mt-24">
              <ScoreResult
                packTitle={lastResult.method === "kana" ? selected.title + "　" + kanaLabel : selected.title}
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
                  <RetryMethod previous={lastResult.method} unavailable={preview.unavailable}
                    choice={{ ...personal, select: method => {
                      focusRetry.current = !!preview.unavailable && method === "roman";
                      personal.select(method);
                    } }} />
                  {!preview.unavailable &&
                    <RetryButton ref={retryButton} shortcutRef={preview.shortcutRef} onRetry={preview.onStart} />}
                  <button type="button" className="btn-keycap-light px-4 py-2.5 text-sm font-bold" onClick={() => {
                    setPickAgain(true);
                    setLastResult(null);
                  }}>お題を選び直す</button>
                  {user ? (
                    <Link to="/dashboard" className="inline-flex min-h-11 items-center gap-1 text-sm font-bold text-pine hover:underline">
                      管理画面を開く <PageLinkIcon />
                    </Link>
                  ) : (
                    <Link to="#room-guide" className="inline-flex min-h-11 items-center gap-1 text-sm font-bold text-pine hover:underline">
                      ルームの使い方 <span aria-hidden="true">↓</span>
                    </Link>
                  )}
                </>}
              />
            </section>
          ) : (
            <DemoStart personal={personal} packs={packs} selected={selected} onSelect={setSelectedId} preview={preview} pickAgain={pickAgain} />
          )}
          onFocusModeChange={active => {
            if (active) {
              setLastResult(null);
              setPickAgain(false);
              window.scrollTo({ top: 0, behavior: "instant" });
            }
            onFocusModeChange(active);
          }}
          onPlayingChange={playing => { if (playing && !kana) visit("start"); }}
          onComplete={summary => {
            if (!kana) visit("finish");
            setLastResult({ ...practiceResult(summary), method: personal.method });
          }}
        />
      )}
      {!leadWithCourses && courses}
    </div>
  );
}
