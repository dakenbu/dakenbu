import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyEvent } from "react";
import { physicalKey, type Layout } from "../../shared/training-keyboard";
import { Hands } from "./Hands";
import { KeyboardDiagram, LayoutPicker, displayKeys, keyHint } from "./KeyboardDiagram";
import { soundEngine } from "../lib/sound";
import { begin, classifyKey, lessons, position, strike, type Lesson, type Run } from "./lessons";

interface Props {
  id: Lesson;
  initial: Run;
  guide: boolean;
  layout: Layout;
  examNotice?: React.ReactNode;
  onLayout: (layout: Layout) => void;
  onGuide: (show: boolean) => void;
  onDone: (run: Run) => void;
  onExit: () => void;
}

export function Practice({ id, initial, guide, layout, examNotice, onLayout, onGuide, onDone, onExit }: Props) {
  const field = useRef<HTMLInputElement>(null);
  const [run, setRun] = useState(initial);
  const [pause, setPause] = useState<"hidden" | "blur" | null>(null);
  const [notice, setNotice] = useState("");
  const [sound, setSound] = useState(() => soundEngine.isEnabled());
  const key = run.target[run.correct];
  const { stage, title, exam, practice } = lessons[id];
  const { index, at, word } = position(run);
  const term = run.terms?.[index];
  const next = run.terms?.[index + 1]?.target ?? run.groups[index + 1];
  const keys = exam?.keys ?? initial.target;
  const chooseLayout = /[+=]/.test(keys);

  function interrupt(reason: "hidden" | "blur") {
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
    if (pause || document.hidden) return;
    switch (classifyKey(e.nativeEvent)) {
      case "ime": setNotice("日本語入力をオフにして、半角英数に切り替えてください。"); return;
      case "exit": e.preventDefault(); onExit(); return;
      case "ignore": return;
    }
    e.preventDefault();
    const nextRun = strike(run, e.key, performance.now());
    const hit = nextRun.correct !== run.correct;
    const cleared = at + 1 === nextRun.groups[index].length;
    soundEngine.press(e.code || e.key, e.key, !hit ? "miss" : cleared ? "clear" : "hit");
    if (nextRun.correct === nextRun.target.length) {
      soundEngine.playFinish();
      onDone(nextRun);
      return;
    }
    setRun(nextRun);
    const expected = physicalKey(key, layout);
    if (hit) setNotice("");
    else if (/[+=]/.test(key) && e.code === expected.code && e.shiftKey === expected.shift) {
      setNotice("配列が違うかもしれません。JIS・US の選択と端末の設定を確認してください。");
    } else if (e.getModifierState("CapsLock") && /[a-z]/.test(key) && e.key === key.toUpperCase()) {
      setNotice("Caps Lock がオンです。解除してみましょう。");
    } else setNotice("同じ文字をもう一度。");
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
          {exam ? `正確率 ${exam.threshold}% 以上で合格` : "時間制限なし"}　・　ミス {run.misses} 回
        </p>
        {term && <p className="text-lg font-bold">{term.target}
          {term.target !== term.reading && <span className="ml-3 text-sm font-normal text-ink-muted">{term.reading}</span>}
        </p>}
        <div className="drill-spelling mt-3 font-mono text-5xl leading-tight sm:text-6xl" aria-hidden="true">
          <span className="text-pine">{displayKeys(word.slice(0, at))}</span>
          <span className={`drill-cursor ${notice ? "wrong" : ""}`}>{displayKeys(key)}</span>
          <span className="text-ink-muted">{displayKeys(word.slice(at + 1))}</span>
        </div>
        <p className="mt-3 text-sm text-ink-muted">次　<span className="font-mono">{next ? displayKeys(next) : "これで最後"}</span></p>
      </div>
      {guide && (
        <KeyboardDiagram active={key} layout={layout} keys={keys}>
          <Hands active={key} keys={keys} correct={run.correct} paused={!!pause} layout={layout} />
        </KeyboardDiagram>
      )}
      <p className="mt-4 text-center font-bold text-pine" id="drill-hint">
        {guide ? keyHint(key, layout) : key === " " ? "␣ は空白です" : "ガイドなし"}
      </p>
      <p className="sr-only" id="drill-target">お題 {word} の {at + 1} 文字目、{key === " " ? "空白" : key}</p>
      <div className="mx-auto mt-3 max-w-md text-center">
        <input ref={field} aria-label="練習用入力欄" readOnly={pause === "hidden"} aria-describedby="drill-target drill-hint"
          className="w-full rounded-sm border border-rule-strong bg-paper px-3 py-2 text-center text-sm placeholder:text-ink-muted focus:outline-2 focus:outline-pine"
          autoCapitalize="none" autoComplete="off" autoCorrect="off" spellCheck={false} lang="en"
          placeholder={pause ? "一時停止中" : term ? "半角英数でローマ字を入力してください" : "半角英数でお題を打ってください"}
          onFocus={() => setPause(prev => prev === "hidden" ? prev : null)}
          onBlur={() => interrupt("blur")} onKeyDown={type}
          onKeyUp={e => soundEngine.release(e.code || e.key)}
          onPaste={e => e.preventDefault()} onDrop={e => e.preventDefault()}
          onCompositionStart={() => setNotice("日本語入力をオフにして、半角英数に切り替えてください。")}
          onCompositionEnd={e => { e.currentTarget.value = ""; }}
          onInput={e => { if (!(e.nativeEvent as InputEvent).isComposing) e.currentTarget.value = ""; }}
        />
        <div role="status" className={`mt-2 min-h-6 text-sm font-medium ${pause || notice ? "text-shu" : "text-ink-muted"}`}>
          {pause ? (pause === "hidden" ? "練習を一時停止しました。" : "練習欄に戻ると再開できます。")
            : notice || (guide && practice?.tip)}
        </div>
        {pause === "hidden" && <button className="btn-keycap px-6 py-2" onClick={() => {
          setPause(null);
          field.current?.focus();
        }}>再開</button>}
      </div>
      <div className="drill-controls mt-4 border-t border-rule pt-4">
        <button {...toggleProps} aria-pressed={guide} onClick={() => {
          if (!guide) setRun(prev => ({ ...prev, guided: true }));
          onGuide(!guide);
        }}>ガイド {guide ? "あり" : "なし"}</button>
        <button {...toggleProps} aria-pressed={sound} onClick={() => {
          soundEngine.setEnabled(!sound);
          setSound(!sound);
        }}>打鍵音 {sound ? "ON" : "OFF"}</button>
        <LayoutPicker layout={layout} onLayout={mode => { onLayout(mode); setNotice(""); }} />
        {chooseLayout && <button {...toggleProps} onClick={() => {
          soundEngine.cancelPending();
          setRun(begin(id, guide));
          setPause(null);
          setNotice("");
          field.current?.focus({ preventScroll: true });
        }}>やり直す</button>}
        <button className="sm:ml-auto" onClick={onExit}>中断して一覧へ</button>
      </div>
    </section>
  );
}
