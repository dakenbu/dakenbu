import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyEvent } from "react";
import type { Layout } from "../../shared/training-keyboard";
import { TypingInput } from "../components/TypingInput";
import { Hands } from "./Hands";
import { KeyboardDiagram, LayoutPicker, displayKeys, keyHint, missFeedback, type Feedback } from "./KeyboardDiagram";
import { soundEngine } from "../lib/sound";
import { begin, classifyKey, lessons, position, strike, type Lesson, type Run } from "./lessons";
import { voices, type CheerVoice, type createCheerPlayer } from "./cheer-voices";
import type { Cheer, createCheers } from "./cheers";

const imeNotice = { message: "日本語入力をオフにして、半角英数に切り替えてください。" };

function isMissCheer(cue: Cheer) {
  return cue.kind === "easy" || cue.kind === "close";
}

interface Props {
  id: Lesson;
  initial: Run;
  guide: boolean;
  cheer: boolean;
  cheers: ReturnType<typeof createCheers>;
  voice?: CheerVoice;
  player: ReturnType<typeof createCheerPlayer>;
  onCheer: (enabled: boolean, voiceId: string | null) => void;
  layout: Layout;
  examNotice?: React.ReactNode;
  onLayout: (layout: Layout) => void;
  onGuide: (show: boolean) => void;
  onDone: (run: Run) => void;
  onExit: () => void;
}

export function Practice({
  id, initial, guide, cheer, cheers, voice, player, onCheer, layout, examNotice, onLayout, onGuide, onDone, onExit,
}: Props) {
  const field = useRef<HTMLInputElement>(null);
  const [run, setRun] = useState(initial);
  const [pause, setPause] = useState<"hidden" | "blur" | null>(null);
  const [notice, setNotice] = useState<Feedback | null>(null);
  const [sound, setSound] = useState(() => soundEngine.isEnabled());
  const [previewFailed, setPreviewFailed] = useState(false);
  const [cue, setCue] = useState<Cheer>();
  useEffect(() => {
    if (!cue) return;
    const timer = window.setTimeout(() => setCue(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [cue]);
  const key = run.target[run.correct];
  const { stage, title, exam, practice } = lessons[id];
  const { index, at, word } = position(run);
  const term = run.terms?.[index];
  const next = run.terms?.[index + 1]?.target ?? run.groups[index + 1];
  const keys = exam?.keys ?? initial.target;
  const chooseLayout = /[+=]/.test(keys);
  const instruction = term ? "半角英数でローマ字を入力してください" : "半角英数でお題を打ってください";

  function changeCheer(enabled: boolean, nextVoice: CheerVoice | undefined) {
    player.stop();
    setPreviewFailed(false);
    setCue(undefined);
    if (enabled !== cheer) cheers.resetRun();
    onCheer(enabled, nextVoice?.id ?? null);
  }

  function interrupt(reason: "hidden" | "blur") {
    setNotice(null);
    setCue(undefined);
    player.stop();
    setPause(prev => prev === "hidden" ? prev : reason);
    setRun(prev => prev.start === null ? prev : { ...prev, interrupted: true });
    soundEngine.cancelPending();
  }

  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    const visibility = () => {
      if (document.hidden) interrupt("hidden");
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      soundEngine.cancelPending();
    };
  }, []);

  function type(e: ReactKeyEvent<HTMLInputElement>) {
    if (document.hidden) return;
    switch (classifyKey(e.nativeEvent, !!pause)) {
      case "ime": setNotice(imeNotice); return;
      case "exit": e.preventDefault(); onExit(); return;
      case "ignore": return;
    }
    e.preventDefault();
    const nextRun = strike(run, e.key, performance.now());
    const hit = nextRun.correct !== run.correct;
    player.onStrike(hit);
    const cleared = at + 1 === nextRun.groups[index].length;
    soundEngine.press(e.code || e.key, e.key, !hit ? "miss" : cleared ? "clear" : "hit");
    if (nextRun.correct === nextRun.target.length) {
      soundEngine.playFinish();
      onDone(nextRun);
      return;
    }
    if (cheer) {
      const message = cheers.strike(hit, nextRun.target.length - nextRun.correct, nextRun.end);
      if (message) {
        setCue(message);
        player.play(voice?.clips.get(message.id), { kind: isMissCheer(message) ? "miss" : "praise" });
      } else if (!hit && cue && !isMissCheer(cue)) {
        setCue(undefined);
      }
    }
    setRun(nextRun);
    setNotice(hit ? null : missFeedback(key, layout, guide ? keys : null, e.nativeEvent));
  }

  const toggleProps = {
    type: "button" as const,
    onMouseDown: (e: React.MouseEvent) => {
      if (document.activeElement === field.current) e.preventDefault();
    },
  };
  return (
    <section className="drill-sheet drill-practice" data-japanese={!!term || undefined}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">
          {exam ? title : `${stage.grade ? stage.grade + "級" : stage.label ?? stage.title}　${title}`}
        </h2>
        {exam && examNotice && <div className="order-last w-full text-xs sm:order-none sm:w-auto">{examNotice}</div>}
        <span className="text-sm font-mono">{term
          ? `${index + 1} / ${run.groups.length} 語` : `${run.correct} / ${run.target.length} 打`}</span>
      </div>
      <progress className="mt-3 block h-1.5 w-full accent-pine" aria-label={term ? "単語の進み具合" : "正しく打った文字数"}
        max={term ? run.groups.length : run.target.length} value={term ? index + at / word.length : run.correct} />
      <div className="drill-prompt my-5 text-center">
        <p className="text-xs text-ink-muted">
          {exam ? `正確率 ${exam.threshold}% 以上で合格` : "時間制限なし"}　・　<span className="relative">ミス {run.misses} 回
            {notice?.outside && <kbd className="drill-missed-key" aria-hidden="true">{notice.outside}</kbd>}
          </span>
        </p>
        {term && <p className="text-lg font-bold">{term.target}
          {term.target !== term.reading && <span className="ml-3 text-sm font-normal text-ink-muted">{run.activeReading ?? term.reading}</span>}
        </p>}
        <div className="typing-line drill-spelling mt-3 bg-paper font-mono text-5xl leading-tight sm:text-6xl">
          <div aria-hidden="true" className="pointer-events-none">
            <span className="text-pine">{displayKeys(word.slice(0, at))}</span>
            <span className={`drill-cursor ${notice && !guide ? "wrong" : ""}`}>{displayKeys(key)}</span>
            <span className="text-ink-muted">{displayKeys(word.slice(at + 1))}</span>
          </div>
          <TypingInput
            ref={field}
            aria-label="練習用入力欄"
            aria-describedby="drill-target drill-hint"
            readOnly={pause === "hidden"}
            onFocus={() => setPause(prev => prev === "hidden" ? prev : null)}
            onBlur={() => interrupt("blur")}
            onKeyDown={type}
            onKeyUp={e => soundEngine.release(e.code || e.key)}
            onCompositionStart={() => setNotice(imeNotice)}
            onCompositionEnd={e => { e.currentTarget.value = ""; }}
            onInput={e => { if (!(e.nativeEvent as InputEvent).isComposing) e.currentTarget.value = ""; }}
          />
        </div>
        <div className="relative mt-3">
          <p className="text-sm text-ink-muted">次　<span className="font-mono">{next ? displayKeys(next) : "これで最後"}</span></p>
          {cheer && <div className="drill-cheer" role="status">
            {cue && <span key={cue.id}>{cue.text}</span>}
          </div>}
        </div>
      </div>
      {guide && (
        <KeyboardDiagram active={key} layout={layout} keys={keys} missed={notice?.missed}>
          <Hands active={key} keys={keys} correct={run.correct} paused={!!pause} layout={layout} />
        </KeyboardDiagram>
      )}
      <p className="mt-4 text-center font-bold text-pine" id="drill-hint">
        {guide ? keyHint(key, layout) : key === " " ? "␣ は空白です" : "ガイドなし"}
      </p>
      <p className="sr-only" id="drill-target">お題 {word} の {at + 1} 文字目、{key === " " ? "空白" : key}</p>
      <div className="mx-auto max-w-md text-center">
        <div role="status" className={`mt-2 min-h-6 text-sm font-medium ${pause || notice ? "text-shu" : "text-ink-muted"}`}>
          {pause ? (pause === "hidden" ? "練習を一時停止しました。" : "お題をクリックするか、Tab キーでお題に戻ると再開します。")
            : notice?.message || (guide && practice?.tip) || instruction}
        </div>
        {pause === "hidden" && <button className="btn-keycap px-6 py-2" onClick={() => {
          setPause(null);
          field.current?.focus();
        }}>再開</button>}
      </div>
      <div className="drill-controls mt-4 border-t border-rule pt-4">
        <button {...toggleProps} aria-pressed={guide} onClick={() => {
          if (!guide) setRun(prev => ({ ...prev, guided: true }));
          setNotice(null);
          onGuide(!guide);
        }}>ガイド {guide ? "あり" : "なし"}</button>
        <button {...toggleProps} aria-pressed={sound} onClick={() => {
          soundEngine.setEnabled(!sound);
          setSound(!sound);
        }}>打鍵音 {sound ? "ON" : "OFF"}</button>
        <button {...toggleProps} aria-pressed={cheer} onClick={() => changeCheer(!cheer, voice)}>
          応援 {cheer ? "ON" : "OFF"}
        </button>
        <LayoutPicker layout={layout} onLayout={mode => { onLayout(mode); setNotice(null); }} />
        {chooseLayout && <button {...toggleProps} onClick={() => {
          soundEngine.cancelPending();
          player.stop();
          setCue(undefined);
          cheers.resetRun();
          setRun(begin(id, guide));
          setPause(null);
          setNotice(null);
          field.current?.focus({ preventScroll: true });
        }}>やり直す</button>}
        <button className="sm:ml-auto" onClick={onExit}>中断して一覧へ</button>
        {cheer && voices.length > 0 && (
          <div className="drill-voices flex w-full flex-wrap items-center gap-1.5" role="group" aria-label="応援の声">
            <span className="font-bold max-[360px]:sr-only">応援の声</span>
            <button {...toggleProps} aria-pressed={!voice} onClick={() => changeCheer(true, undefined)}>文字のみ</button>
            {voices.map(item => (
              <button key={item.id} {...toggleProps} aria-pressed={voice?.id === item.id}
                onClick={() => changeCheer(true, item)}>{item.name}</button>
            ))}
            {voice && <button {...toggleProps} onClick={() => {
              setPreviewFailed(false);
              player.play(voice.clips.get("good-0") ?? voice.clips.values().next().value, {
                kind: "preview", onError: () => setPreviewFailed(true),
              });
            }}>試聴</button>}
            {previewFailed && <span role="status" className="text-shu">試聴できませんでした。</span>}
          </div>
        )}
      </div>
    </section>
  );
}
