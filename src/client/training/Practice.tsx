import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyEvent } from "react";
import { physicalKey, type Layout } from "../../shared/training-keyboard";
import { TypingInput } from "../components/TypingInput";
import { TrainingSettings, type TrainingSettingsProps } from "./TrainingSettings";
import { Hands } from "./Hands";
import { KeyboardDiagram, displayKeys, keyHint, missFeedback, type Feedback } from "./KeyboardDiagram";
import { soundEngine } from "../lib/sound";
import { begin, classifyKey, lessons, position, strike, type Lesson, type Run } from "./lessons";
import { stageLabel } from "./plan";
import { isMissCheer, playbackKind, type Cheer, type createCheers } from "./cheers";

const imeNotice = { message: "日本語入力をオフにして、半角英数に切り替えてください。" };

function movementTip(guide: string, previous: string | undefined, layout: Layout) {
  const drill = previous?.match(/^([a-z])([a-z])\1\2\1$/);
  if (!drill) return;
  const [, home, key] = drill;
  const { finger, home: assigned } = physicalKey(key, layout);
  if (assigned !== home) return; // L and P use different fingers.
  if (guide.includes(home + key)) return `${guide} の ${home.toUpperCase()} から ${key.toUpperCase()} へ、${finger}を動かします。`;
  if (guide.includes(key + home)) return `${guide} の ${key.toUpperCase()} から ${home.toUpperCase()} へ、${finger}を戻します。`;
}

// Use the spelling being typed, including a learner's alternative romaji.
function pairIndex(word: string, pair: string) {
  const forward = word.indexOf(pair), back = word.indexOf(pair[1] + pair[0]);
  return forward < 0 ? back : back < 0 ? forward : Math.min(forward, back);
}

function markedKeys(text: string, offset: number) {
  const keys = displayKeys(text);
  if (offset < -1 || offset >= text.length) return keys;
  const start = Math.max(0, offset);
  return <>{keys.slice(0, start)}<span className="underline decoration-pine underline-offset-4">
    {keys.slice(start, offset + 2)}</span>{keys.slice(offset + 2)}</>;
}

function danTip(pair: string, drill: boolean, layout: Layout) {
  const [a, b] = pair;
  const finger = (k: string) => k === " " ? "親指" : physicalKey(k, layout).finger;
  const first = finger(a), second = finger(b);
  const label = (key: string) => /[A-Za-z0-9 ]/.test(key) ? displayKeys(key) : `「${key}」`;
  const from = label(a), to = label(b);
  if (first === second) return drill
    ? `${first}で ${from} と ${to} を2往復。`
    : `${first}で ${from} から ${to} へ。`;
  return `${from} は${first}、${to} は${second}で。`;
}

interface Props extends Omit<TrainingSettingsProps, "guide"> {
  id: Lesson;
  initial: Run;
  reload?: boolean;
  checkVersion: () => Promise<boolean>;
  cheers: ReturnType<typeof createCheers>;
  examNotice?: React.ReactNode;
  onStart?: () => void;
  onDone: (run: Run) => void;
  onExit: () => void;
}

export function Practice({
  id, initial, reload, checkVersion, cheer, cheerStyle, cheers, voice, player, onCheer, layout, examNotice,
  onLayout, onGuide, onStart, onDone, onExit, storageError,
}: Props) {
  const field = useRef<HTMLInputElement>(null);
  const [run, setRun] = useState(initial);
  const [pause, setPause] = useState<"hidden" | "blur" | null>(null);
  const [notice, setNotice] = useState<Feedback | null>(null);
  const [cue, setCue] = useState<Cheer>();
  useEffect(() => {
    if (!cue) return;
    const timer = window.setTimeout(() => setCue(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [cue]);
  const key = run.target[run.correct];
  const { stage, title, exam, practice } = lessons[id];
  // run.guided records any use of the guide, even if it was later hidden.
  const [guide, setGuide] = useState(initial.guided);
  // A late version response must not reset newer input or a different exercise.
  const restart = useRef(0);
  useLayoutEffect(() => () => { restart.current++; }, [run, guide, pause]);
  const { index, at, word } = position(run);
  const term = run.terms?.[index]?.reading ? run.terms[index] : undefined;
  const byQuestion = !!(stage.dan || term);
  const next = run.terms?.[index + 1]?.target ?? run.groups[index + 1];
  const drill = practice?.words[index].drill;
  const movement = drill ?? practice?.words[index - 1]?.drill;
  const focus = guide && movement && !drill ? pairIndex(word, movement) : -1;
  const pair = guide && practice?.words[index].transition?.toUpperCase();
  const motion = pair ? `${word} の最後の ${pair[0]} から、次の ${pair[1]} へ。`
    : guide && drill ? danTip(drill, true, layout)
    : focus >= 0 ? danTip(word.slice(focus, focus + 2), false, layout)
    : guide && practice?.add && movementTip(word, practice.words[index - 1]?.guide, layout);
  const keys = exam?.length ? exam.keys : initial.target;
  const allowRestart = stage.dan || /[+=]/.test(keys);
  const instruction = term?.parts ? "日本語は小文字のローマ字で、英数字と記号は見本どおりに打ちます。"
    : term && run.lowercaseRomaji ? "半角英数のまま、小文字のローマ字で入力してください"
    : term ? "半角英数でローマ字を入力してください" : "半角英数でお題を打ってください";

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
    if (run.start === null && nextRun.start !== null) onStart?.();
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
      const message = cheers.strike(hit, nextRun.target.length - nextRun.correct, nextRun.end, cheerStyle);
      if (message) {
        setCue(message);
        player.play(voice?.clips.get(message.id), { kind: playbackKind(message) });
      } else if (!hit && cue && !isMissCheer(cue)) {
        setCue(undefined);
      }
    }
    setRun(nextRun);
    setNotice(hit ? null : missFeedback(nextRun.caseCorrection ?? key, layout, guide ? keys : null, e.nativeEvent));
  }

  const toggleProps = {
    type: "button" as const,
    onMouseDown: (e: React.MouseEvent) => {
      if (document.activeElement === field.current) e.preventDefault();
    },
  };
  return (
    <section className="drill-sheet drill-practice" data-japanese={!!term || practice?.japanese || undefined} data-dan={stage.dan}>
      <div className="drill-heading">
        <h2 className="drill-title font-bold">{exam ? title : `${stageLabel(stage)}　${title}`}</h2>
        <TrainingSettings onMouseDown={toggleProps.onMouseDown} guide={guide} guideLocked={!!exam?.dan} cheer={cheer}
          layout={layout} cheerStyle={cheerStyle} voice={voice} player={player} storageError={storageError}
          onGuide={show => {
            setGuide(show);
            if (show) setRun(prev => ({ ...prev, guided: true }));
            setNotice(null);
            onGuide(show);
          }}
          onCheer={change => {
            setCue(undefined);
            if ("cheer" in change || ("cheerStyle" in change && change.cheerStyle !== cheerStyle)) cheers.resetRun();
            onCheer(change);
          }}
          onLayout={mode => { onLayout(mode); setNotice(null); }} />
      </div>
      {exam && examNotice && <div className="mt-1 text-xs">{examNotice}</div>}
      <progress className="mt-3 block h-1.5 w-full accent-pine" aria-label={byQuestion ? "お題の進み具合" : "正しく打った文字数"}
        max={byQuestion ? run.groups.length : run.target.length} value={byQuestion ? index + at / word.length : run.correct} />
      <div className="drill-prompt my-5 text-center">
        <p className="flex flex-wrap items-baseline justify-center gap-x-3 text-xs text-ink-muted">
          <span className="font-mono">{byQuestion
            ? `${index + 1} / ${run.groups.length} ${stage.dan ? "問" : "語"}` : `${run.correct} / ${run.target.length} 打`}</span>
          {exam?.dan && <span>ガイドなし</span>}
          {movement && <span className="font-bold text-pine">{drill ? "2往復" : "例題"}</span>}
          <span className={movement ? "max-sm:sr-only" : undefined}>{exam ? `正確率 ${exam.threshold}% 以上で合格` : "時間制限なし"}</span>
          <span className="relative">ミス {run.misses} 回
            {notice?.outside && <kbd className="drill-missed-key" aria-hidden="true">{notice.outside}</kbd>}
          </span>
        </p>
        {term && <p className="flex flex-wrap items-baseline justify-center gap-x-3 text-lg font-bold">{term.target}
          {term.target !== term.reading && <span className="drill-reading text-sm font-normal text-ink-muted">{run.activeReading ?? term.reading}</span>}
        </p>}
        {drill && practice?.japanese && <p className="flex flex-wrap items-baseline justify-center gap-x-3 text-lg font-bold">
          指の運び<span className="drill-reading text-sm font-normal text-ink-muted">半角英数で打ちます</span>
        </p>}
        <div className="typing-line drill-spelling mt-3 bg-paper font-mono text-5xl leading-tight sm:text-6xl"
          style={stage.dan ? { fontSize: `clamp(1rem, calc((100cqw - 20px) / ${word.length * 0.64}), 2.375rem)` } : undefined}>
          <div aria-hidden="true" className="pointer-events-none">
            <span className="text-pine">{focus < 0 ? displayKeys(word.slice(0, at)) : markedKeys(word.slice(0, at), focus)}</span>
            <span className={`drill-cursor ${notice && !guide ? "wrong" : ""}`}>{displayKeys(key)}</span>
            <span className="text-ink-muted">{markedKeys(word.slice(at + 1), focus - at - 1)}</span>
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
        <div className="drill-next mt-3">
          <p className="text-sm text-ink-muted">次　<span className="font-mono">{next ? displayKeys(next) : "これで最後"}</span>
            {pair && <b className="ml-3 whitespace-nowrap font-mono text-pine">{pair[0]} → {pair[1]}</b>}
          </p>
          {cheer && <div className="drill-cheer" role="status">
            {cue && <span key={cue.id} data-long={cue.text.length > 12 || undefined}>{cue.text}</span>}
          </div>}
        </div>
      </div>
      {guide && (
        <KeyboardDiagram active={key} layout={layout} keys={keys} missed={notice?.missed}>
          <Hands active={key} keys={keys} correct={run.correct} paused={!!pause} layout={layout} />
        </KeyboardDiagram>
      )}
      <p className="mt-4 text-center font-bold text-pine" id="drill-hint">
        {guide ? keyHint(key, layout, run.target[run.correct + 1]) : key === " " ? "␣ は空白です" : exam?.dan ? "時間制限なし" : "ガイドなし"}
      </p>
      <p className="sr-only" id="drill-target">お題 {word} の {at + 1} 文字目、{key === " " ? "空白" : key}</p>
      <div className="mx-auto max-w-md text-center">
        <div role="status" className={`mt-2 min-h-6 text-sm font-medium ${pause || notice ? "text-shu" : "text-ink-muted"}`}>
          {pause ? (pause === "hidden" ? "練習を一時停止しました。" : "お題をクリックするか、Tab キーでお題に戻ると再開します。")
            : notice?.message || motion || (guide && practice?.tip) || instruction}
        </div>
        {pause === "hidden" && <button className="btn-keycap px-6 py-2" onClick={() => {
          setPause(null);
          field.current?.focus();
        }}>再開</button>}
      </div>
      <div className="drill-controls mt-4 border-t border-rule pt-4">
        {reload && <span role="status">教材が更新されました。今の課題は最後まで打てます。</span>}
        {!reload && allowRestart && <button {...toggleProps} onClick={async () => {
          const attempt = ++restart.current;
          const ready = await checkVersion();
          if (!ready || restart.current !== attempt) return;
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
      </div>
    </section>
  );
}
