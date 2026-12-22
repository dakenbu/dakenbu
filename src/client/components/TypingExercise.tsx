import { Keyboard, X } from "lucide-react";
import { type ComponentProps, type ReactNode, type TouchEvent, useId } from "react";
import { PracticeSettings } from "./PracticeSettings";
import { inFocusMode, keepTypingFocus, soundButtonProps, StartHint, type TypingBoardProps } from "./TypingGame";
import { TypingInput } from "./TypingInput";
import { useTypingInput } from "./useTypingInput";
import "./typing-exercise.css";

// Touch adjustment can turn a tap on the divider into a click on End.
// Check the finger's actual position on release, leaving scroll gestures,
// dialog controls, keyboard activation and taps on the buttons alone.
function ignoreControlGap(event: TouchEvent<HTMLDivElement>) {
  if (!event.cancelable || event.touches.length || event.changedTouches.length !== 1) return;
  const { clientX, clientY } = event.changedTouches[0];
  const hit = document.elementFromPoint(clientX, clientY);
  if (hit && event.currentTarget.contains(hit) && !hit.closest("button, dialog")) event.preventDefault();
}

export function TypingExercise({ board, number, status, announcement, settings, title, promptFeedback, nextLabel, abortLabel = "中断" }: {
  board: TypingBoardProps;
  number: ReactNode;
  status: ReactNode | ((waitingForMore: boolean) => ReactNode);
  announcement?: (waitingForMore: boolean) => ReactNode;
  title?: ReactNode;
  promptFeedback?: ReactNode;
  settings?: Pick<ComponentProps<typeof PracticeSettings>, "children" | "stopVoice" | "storageError" | "onDismiss">;
  nextLabel: string;
  abortLabel?: string;
}) {
  const {
    phase, word, nextWord, reading, typed, remaining, missFlash, imeWarning, soundOn, onToggleSound, onAbort,
  } = board;
  const { exercise, field, inputProps, focused, compact, statusBelow, waitingForMore, begin, focus } = useTypingInput(board);
  const statusContent = typeof status === "function" ? status(waitingForMore) : status;
  const firstKey = board.startMode === "firstKey";
  const showCursor = phase === "playing" || phase === "waiting";
  const rest = showCursor ? remaining.slice(1) : remaining;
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
          <div className="exercise-buttons" onTouchEnd={firstKey && active ? ignoreControlGap : undefined}>
            {firstKey && active && (
              <button type="button" className="keyboard-toggle" aria-label="キーボードを開く" onMouseDown={keepTypingFocus} onClick={() => {
                // Dismissing a phone keyboard can leave the invisible input focused.
                field.current?.blur();
                focus();
              }}>
                <Keyboard size={18} aria-hidden />
              </button>
            )}
            <PracticeSettings {...soundButtonProps(phase, soundOn, onToggleSound)} timing={phase === "playing"}
              resumeInput={firstKey && active ? field : undefined} {...settings} />
            {active && <button type="button" onMouseDown={firstKey ? keepTypingFocus : undefined} onClick={onAbort}>
              <X size={16} aria-hidden />{abortLabel}
            </button>}
          </div>
        </div>
        {active && !statusBelow && statusContent}
      </div>
      <div className="prompt">
        {word && <div className={stage ? "prompt-japanese stage-cue" : "prompt-japanese"} data-long={word.display.length >= 10}>{word.display}</div>}
        {word && <div className="prompt-reading" id={readingId}>
          {imeWarning ? <>
            <span className="invisible" aria-hidden>{reading}</span>
            <span role="status" className="text-shu">半角英字に切り替えてください</span>
          </> : reading}
        </div>}
        {/* Keep the same focused input from the start tap through the reveal. */}
        <div className={word ? "typing-line prompt-roman" : stage ? "prompt-start stage-cue" : "prompt-start"} data-miss={missFlash}>
          {word ? <div className="prompt-guide" aria-hidden="true">
            <span className="prompt-done">{typed}</span>
            {showCursor && <span className="prompt-cursor">{remaining[0] === " " ? "␣" : remaining[0]}</span>}
            <span>{firstKey ? rest.replaceAll(" ", "␣") : rest}</span>
          </div> : board.startSignal ?? (board.words.length ? title : "お題を読み込み中…")}
          <TypingInput {...inputProps} aria-describedby={word ? readingId : undefined} />
          {promptFeedback}
        </div>
      </div>
      {active ? (
        <div className="exercise-bottom">
          {statusBelow && statusContent}
          {!firstKey && !focused && (
            <button className="reopen-keyboard" type="button" onClick={focus}>
              <Keyboard size={16} aria-hidden />タップしてキーボードを開く
            </button>
          )}
          {nextWord && <p className="next-prompt"><span>{nextLabel}</span>{nextWord.display}</p>}
        </div>
      ) : (
        <div className="exercise-ready">
          {timed && !word && !!board.words.length && <StartHint />}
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
      {/* Keep the live region mounted when the on-screen keyboard moves the clock. */}
      {announcement?.(waitingForMore)}
    </section>
  );
}
