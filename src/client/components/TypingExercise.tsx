import { Keyboard, Volume2, VolumeX, X } from "lucide-react";
import { type ReactNode, useId } from "react";
import { soundButtonProps, type TypingBoardProps } from "./TypingGame";
import { TypingInput } from "./TypingInput";
import { useTypingInput } from "./useTypingInput";
import "./typing-exercise.css";

export function TypingExercise({ board, number, status, nextLabel }: {
  board: TypingBoardProps;
  number: ReactNode;
  status: ReactNode;
  nextLabel: string;
}) {
  const {
    phase, word, nextWord, reading, typed, remaining, missFlash, imeWarning, soundOn, onToggleSound, onAbort,
  } = board;
  const { inputProps, focused, compact, begin, focus } = useTypingInput(board);
  const playing = phase === "playing";
  const readingId = useId();

  return (
    <section className="exercise" data-playing={playing} data-compact={playing && compact} aria-label="タイピング">
      <div className="exercise-controls">
        <span className="exercise-number">{number}</span>
        <div className="exercise-buttons">
          <button {...soundButtonProps(phase, soundOn, onToggleSound)}>
            {soundOn ? <Volume2 size={17} aria-hidden /> : <VolumeX size={17} aria-hidden />}
            打鍵音 {soundOn ? "ON" : "OFF"}
          </button>
          {playing && <button type="button" onClick={onAbort}><X size={16} aria-hidden />中断</button>}
        </div>
      </div>
      {playing && status}
      <div className="prompt">
        <div className="prompt-japanese" data-long={(word?.display.length ?? 0) >= 10}>{word?.display}</div>
        <div className="prompt-reading" id={readingId}>
          {imeWarning ? <span role="status" className="text-shu">半角英字に切り替えてください</span> : reading}
        </div>
        <div className="typing-line prompt-roman" data-miss={missFlash}>
          <div className="prompt-guide" aria-hidden="true">
            <span className="prompt-done">{typed}</span>
            {playing && <span className="prompt-cursor">{remaining[0] === " " ? "␣" : remaining[0]}</span>}
            <span>{playing ? remaining.slice(1) : remaining}</span>
          </div>
          <TypingInput {...inputProps} aria-describedby={readingId} />
        </div>
      </div>
      {playing ? (
        <div className="exercise-bottom">
          {!focused && (
            <button className="reopen-keyboard" type="button" onClick={focus}>
              <Keyboard size={16} aria-hidden />タップしてキーボードを開く
            </button>
          )}
          {nextWord && <p className="next-prompt"><span>{nextLabel}</span>{nextWord.display}</p>}
        </div>
      ) : (
        <div className="exercise-ready">
          <button
            type="button"
            disabled={!word || phase !== "ready"}
            onClick={begin}
            className="btn-keycap exercise-start"
          >
            <kbd className="keycap-badge-on-pine">Space</kbd>
            {phase === "starting" ? "準備中…" : "スタート"}
          </button>
          <p className="keyboard-tip">
            <Keyboard size={16} aria-hidden />
            <span className="desktop-tip">半角英字で入力　·　Esc で中断</span>
            <span className="phone-tip">端末の英字キーボードで入力</span>
          </p>
        </div>
      )}
    </section>
  );
}
