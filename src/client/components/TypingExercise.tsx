import { Keyboard, X } from "lucide-react";
import { type ComponentProps, type ReactNode, useId } from "react";
import { PracticeSettings } from "./PracticeSettings";
import { inFocusMode, soundButtonProps, StartHint, type TypingBoardProps } from "./TypingGame";
import { TypingInput } from "./TypingInput";
import { useTypingInput } from "./useTypingInput";
import "./typing-exercise.css";

export function TypingExercise({ board, number, status, settings, title, nextLabel, abortLabel = "中断" }: {
  board: TypingBoardProps;
  number: ReactNode;
  status: ReactNode;
  title?: ReactNode;
  settings?: Pick<ComponentProps<typeof PracticeSettings>, "children" | "stopVoice" | "storageError" | "onDismiss">;
  nextLabel: string;
  abortLabel?: string;
}) {
  const {
    phase, word, nextWord, reading, typed, remaining, missFlash, imeWarning, soundOn, onToggleSound, onAbort,
  } = board;
  const { exercise, inputProps, focused, compact, statusBelow, begin, focus } = useTypingInput(board);
  const playing = phase === "playing";
  const active = inFocusMode(phase);
  const timed = board.mode !== "ordered";
  const stage = timed && !(active && compact);
  const readingId = useId();

  return (
    <section ref={exercise} className={stage ? "exercise typing-stage" : "exercise"} aria-label="タイピング"
      data-playing={active} data-compact={active && compact} data-timed={timed}>
      <div className={stage ? "stage-head" : undefined}>
        <div className="exercise-controls">
          <span className="exercise-number">{word && number}</span>
          <div className="exercise-buttons">
            <PracticeSettings {...soundButtonProps(phase, soundOn, onToggleSound)} timing={playing} {...settings} />
            {active && <button type="button" onClick={onAbort}><X size={16} aria-hidden />{abortLabel}</button>}
          </div>
        </div>
        {active && !statusBelow && status}
      </div>
      <div className="prompt">
        {word && <div className={stage ? "prompt-japanese stage-cue" : "prompt-japanese"} data-long={word.display.length >= 10}>{word.display}</div>}
        {word && <div className="prompt-reading" id={readingId}>
          {imeWarning ? <span role="status" className="text-shu">半角英字に切り替えてください</span> : reading}
        </div>}
        {/* Keep the same focused input from the start tap through the reveal. */}
        <div className={word ? "typing-line prompt-roman" : stage ? "prompt-start stage-cue" : "prompt-start"} data-miss={missFlash}>
          {word ? <div className="prompt-guide" aria-hidden="true">
            <span className="prompt-done">{typed}</span>
            {playing && <span className="prompt-cursor">{remaining[0] === " " ? "␣" : remaining[0]}</span>}
            <span>{playing ? remaining.slice(1) : remaining}</span>
          </div> : board.startSignal ?? (board.words.length ? title : "お題を読み込み中…")}
          <TypingInput {...inputProps} aria-describedby={word ? readingId : undefined} />
        </div>
      </div>
      {active ? (
        <div className="exercise-bottom">
          {statusBelow && status}
          {!focused && (
            <button className="reopen-keyboard" type="button" onClick={focus}>
              <Keyboard size={16} aria-hidden />タップしてキーボードを開く
            </button>
          )}
          {nextWord && <p className="next-prompt"><span>{nextLabel}</span>{nextWord.display}</p>}
        </div>
      ) : (
        <div className="exercise-ready">
          {timed && !!board.words.length && <StartHint />}
          <button
            type="button"
            disabled={!board.words.length || phase !== "ready"}
            onClick={begin}
            className="btn-keycap exercise-start"
          >
            <kbd className="keycap-badge-on-pine">Space</kbd>
            {phase === "starting" ? "準備中…" : "スタート"}
          </button>
          <p className="keyboard-tip">
            <Keyboard size={16} aria-hidden />
            <span className="desktop-tip">半角英字で入力　·　Esc で{abortLabel}</span>
            <span className="phone-tip">端末の英字キーボードで入力</span>
          </p>
        </div>
      )}
    </section>
  );
}
