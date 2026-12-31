import { Keyboard, X } from "lucide-react";
import { type ComponentProps, type ReactNode, type TouchEvent, useId } from "react";
import { flushSync } from "react-dom";
import { RecordingLayout, RecordingStart } from "../recording/Recording";
import { recordingLayout } from "../recording/useRecording";
import { kanaBoardProps, KanaHint } from "./KanaBoard";
import { kanaRequirements, PracticeMethod } from "./PracticeMethod";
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

export function TypingExercise({ board, overtime = false, number, status, announcement, settings, readyOptions, illustration, title, promptDisplay, promptFeedback, nextLabel, abortLabel = "中断" }: {
  board: TypingBoardProps;
  overtime?: boolean;
  number: ReactNode;
  status: ReactNode;
  announcement?: ReactNode;
  illustration?: ReactNode;
  readyOptions?: ReactNode;
  title?: ReactNode;
  promptDisplay?: ReactNode;
  promptFeedback?: ReactNode;
  settings?: Pick<ComponentProps<typeof PracticeSettings>, "label" | "children" | "stopVoice" | "storageError" | "onDismiss">;
  nextLabel?: string;
  abortLabel?: string;
}) {
  const {
    phase, word, nextWord, reading, typed, remaining, missFlash, imeWarning, soundOn, onToggleSound, onAbort,
    personal, kanaBoard, pendingKanaRef, unavailable, recording,
  } = board;
  const { exercise, field, inputProps, focused, compact, statusBelow, begin, focus } = useTypingInput(board, overtime);
  const showCursor = phase === "playing" || phase === "waiting";
  const kana = personal?.method === "kana";
  const rest = showCursor ? remaining.slice(1) : remaining;
  const active = inFocusMode(phase);
  const framed = recordingLayout(recording?.state);
  // Settings can close before the server responds. Return to the same prompt
  // without adding a tab stop or binding kana keys ahead of the countdown.
  const prompt = pendingKanaRef ? { ref: pendingKanaRef, tabIndex: -1 } : kanaBoardProps(kanaBoard);
  const resumeField = !kana && ((overtime && active) || recording?.confirmed);
  const resumeInput = kanaBoard?.ref ?? pendingKanaRef ?? (resumeField ? field : undefined);
  const disabled = !!unavailable || !board.words.length || phase !== "ready";
  const timed = board.mode !== "ordered";
  const stage = timed && !(active && compact);
  const readingId = useId();
  const methods = phase === "ready" && personal && <PracticeMethod choice={personal} />;

  const exerciseBoard = (
    <section ref={exercise} className={stage ? "exercise typing-stage" : "exercise"} aria-label="タイピング"
      data-playing={active} data-compact={active && compact} data-timed={timed}>
      <div className={stage ? "stage-head" : undefined}>
        <div className="exercise-controls" onTouchEnd={overtime && active ? ignoreControlGap : undefined}>
          <span className="exercise-number">{word && number}</span>
          <div className="exercise-buttons">
            {active && <button type="button" className="exercise-abort" onMouseDown={overtime ? keepTypingFocus : undefined} onClick={onAbort}>
              <X size={16} aria-hidden />{abortLabel}
            </button>}
            {overtime && active && !kana && (
              <button type="button" className="keyboard-toggle" aria-label="キーボードを開く" onMouseDown={keepTypingFocus} onClick={() => {
                // Dismissing a phone keyboard can leave the invisible input focused.
                field.current?.blur();
                focus();
              }}>
                <Keyboard size={18} aria-hidden />
              </button>
            )}
            <PracticeSettings {...soundButtonProps(phase, soundOn, onToggleSound)} timing={phase === "playing"}
              onOpen={framed ? () => flushSync(() => recording?.actions.stop("settings")) : undefined}
              resumeInput={resumeInput} {...settings} />
          </div>
          {timed && methods}
        </div>
        {!timed && methods}
        {!active && !framed && readyOptions}
        {(active || framed) && !statusBelow && status}
      </div>
      {illustration}
      <div className="prompt" {...prompt}>
        {word && <div className={stage ? "prompt-japanese stage-cue" : "prompt-japanese"} data-long={word.display.length >= 10}>{promptDisplay ?? word.display}</div>}
        {word && <div className="prompt-reading" id={readingId}>
          {!kana && imeWarning ? <>
            <span className="invisible" aria-hidden>{reading}</span>
            <span role="status" className="text-shu">半角英字に切り替えてください</span>
          </> : reading}
        </div>}
        {/* Keep the same focused input from the start tap through the reveal. */}
        <div className={word ? "typing-line prompt-roman" : stage ? "prompt-start stage-cue" : "prompt-start"} data-miss={missFlash}>
          {word ? <div className="prompt-guide" aria-hidden={!kana}>
            <span className="prompt-done">{kana ? typed.replaceAll(" ", "␣") : typed}</span>
            {showCursor && <span className="prompt-cursor">{remaining[0] === " " ? "␣" : remaining[0]}</span>}
            <span>{overtime || kana ? rest.replaceAll(" ", "␣") : rest}</span>
          </div> : board.startSignal ?? (framed ? <p className="stage-title">ここにお題が出ます</p>
            : board.words.length ? title : "お題を読み込み中…")}
          <TypingInput {...inputProps} hidden={kana} disabled={kana} aria-describedby={word && !kana ? readingId : undefined} />
          {promptFeedback}
        </div>
        {kanaBoard && <KanaHint board={kanaBoard} imeWarning={imeWarning} />}
      </div>
      {active || framed ? (
        <div className="exercise-bottom">
          {statusBelow && status}
          {active && !kana && !overtime && !focused && (
            <button className="reopen-keyboard" type="button" onClick={focus}>
              <Keyboard size={16} aria-hidden />タップしてキーボードを開く
            </button>
          )}
          {nextLabel && nextWord && <p className="next-prompt"><span>{nextLabel}</span>{nextWord.display}</p>}
        </div>
      ) : (
        <div className="exercise-ready">
          {unavailable ? <p role="alert" className="mb-3 text-sm text-shu">{unavailable}</p>
            : timed && !word && !!board.words.length && <StartHint />}
          <button type="button" disabled={disabled} onClick={kana ? board.onStart : begin}
            className="btn-keycap exercise-start">
            <kbd ref={board.shortcutRef} className="keycap-badge-on-pine">Space</kbd>
            {phase === "starting" ? "準備中…" : "スタート"}
          </button>
          {recording?.available && <RecordingStart recording={recording} disabled={disabled} soundOn={soundOn} overtime={overtime} />}
          <p className="keyboard-tip">
            <Keyboard size={16} aria-hidden />
            {kana ? <span>{kanaRequirements}　練習盤で Esc を押すと{abortLabel}できます。</span> : <>
              <span className="desktop-tip">半角英字で入力　·　Esc で{abortLabel}</span>
              <span className="phone-tip">端末の英字キーボードで入力</span>
            </>}
          </p>
        </div>
      )}
      {/* Keep the live region mounted when the on-screen keyboard moves the clock. */}
      {announcement}
    </section>
  );
  return recording
    ? <RecordingLayout recording={recording} input={resumeInput ?? field} active={active}>{exerciseBoard}</RecordingLayout>
    : exerciseBoard;
}
