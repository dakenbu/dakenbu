import { Keyboard, Timer, Volume2, VolumeX, X } from "lucide-react";
import { type FormEvent, useLayoutEffect, useRef, useState } from "react";
import { romanEdit } from "../lib/roman-input";
import type { GameBoardProps } from "./TypingGame";

// Match the existing sound engine's keyup codes when a physical keyboard
// is used with the focused text field.
function keyCodeForSound(key: string) {
  if (key === "-") return "Minus";
  if (key === "'") return "Quote";
  if (key === " ") return "Space";
  if (/^[0-9]$/.test(key)) return "Digit" + key;
  return "Key" + key.toUpperCase();
}

export function ChallengeBoard({
  phase, word, nextWord, typed, remaining, timeLeftMs, durationSec, accuracy, kps, completed,
  missFlash, imeWarning, soundOn, onToggleSound, onStart, onAbort, onType, onIme,
}: GameBoardProps) {
  const field = useRef<HTMLInputElement>(null);
  const prefix = useRef("");
  const [focused, setFocused] = useState(false);
  const [compact, setCompact] = useState(false);
  const playing = phase === "playing";
  const number = String(completed + 1).padStart(2, "0");

  // Mobile browsers need a focus call in the original tap event. Keep this
  // input mounted across ready → playing and never focus it from a timer.
  const begin = () => {
    field.current?.focus({ preventScroll: true });
    onStart();
  };
  const clear = () => {
    prefix.current = "";
    if (field.current) field.current.value = "";
  };

  useLayoutEffect(() => {
    if (!playing) {
      field.current?.blur();
      clear();
      return;
    }
    const viewport = window.visualViewport;
    const position = () => {
      // A software keyboard can shrink only the visual viewport, leaving
      // CSS height queries and the layout viewport unchanged.
      if (viewport && viewport.scale !== 1) return;
      const height = viewport?.height ?? window.innerHeight;
      setCompact(height <= 440);
      const rect = field.current?.getBoundingClientRect();
      if (!rect || document.activeElement !== field.current) return;
      const top = viewport?.offsetTop ?? 0;
      if (rect.top < top || rect.bottom > top + height - 8) {
        field.current?.scrollIntoView({ block: "center", behavior: "instant" });
      }
    };
    position();
    const target = viewport ?? window;
    target.addEventListener("resize", position);
    return () => target.removeEventListener("resize", position);
  }, [playing, word?.id]);

  const input = (event: FormEvent<HTMLInputElement>) => {
    const change = event.nativeEvent as InputEvent;
    if (!playing) {
      clear();
      return;
    }
    const edit = romanEdit(event.currentTarget.value, change.inputType, change.isComposing, prefix.current);
    prefix.current = edit.prefix;
    if (!change.isComposing) clear();
    if (edit.warn) onIme();
    if (edit.key) onType(edit.key, keyCodeForSound(edit.key));
  };

  return (
    <section className="exercise" data-compact={playing && compact} aria-label="タイピング">
      <div className="exercise-controls">
        <span className="exercise-number"><span aria-hidden="true">Q.</span>{number}</span>
        <div className="exercise-buttons">
          <button
            type="button"
            aria-pressed={soundOn}
            onClick={onToggleSound}
            onMouseDown={e => { if (playing && focused) e.preventDefault(); }}
          >
            {soundOn ? <Volume2 size={17} aria-hidden /> : <VolumeX size={17} aria-hidden />}
            打鍵音 {soundOn ? "ON" : "OFF"}
          </button>
          {playing && <button type="button" onClick={onAbort}><X size={16} aria-hidden />中断</button>}
        </div>
      </div>
      {playing && (
        <div className="exercise-status">
          <div className="exercise-track">
            <div style={{ width: (timeLeftMs / (durationSec * 1000) * 100) + "%" }} data-ending={timeLeftMs < 10000} />
          </div>
          <div className="exercise-stats">
            <span><Timer size={17} aria-hidden /><b>{(timeLeftMs / 1000).toFixed(1)}</b> 秒</span>
            <span><b>{kps}</b> 打/秒</span>
            <span><b>{accuracy}</b> %</span>
            <span><b>{completed}</b> 問</span>
          </div>
        </div>
      )}
      <div className="prompt">
        <div className="prompt-japanese" data-long={(word?.display.length ?? 0) >= 10}>{word?.display}</div>
        <div className="prompt-reading" id="challenge-reading">
          {imeWarning ? <span role="status" className="text-shu">半角英字に切り替えてください</span> : word?.reading}
        </div>
        <div className="prompt-roman" data-miss={missFlash}>
          <div className="prompt-guide" aria-hidden="true">
            <span className="prompt-done">{typed}</span>
            {playing && <span className="prompt-cursor">{remaining[0]}</span>}
            <span>{playing ? remaining.slice(1) : remaining}</span>
          </div>
          <input
            ref={field}
            aria-label="ローマ字入力"
            aria-describedby="challenge-reading"
            type="text"
            inputMode="text"
            lang="en"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            tabIndex={playing ? 0 : -1}
            onFocus={() => setFocused(true)}
            onBlur={() => { setFocused(false); clear(); }}
            onPaste={e => e.preventDefault()}
            onDrop={e => e.preventDefault()}
            onCompositionEnd={clear}
            onInput={input}
            onKeyDown={e => {
              if (e.key === "Escape" && !e.isDefaultPrevented() && !e.nativeEvent.isComposing) {
                e.preventDefault();
                onAbort();
              }
            }}
          />
        </div>
      </div>
      {playing ? (
        <div className="exercise-bottom">
          {!focused && (
            <button className="reopen-keyboard" type="button" onClick={() => field.current?.focus()}>
              <Keyboard size={16} aria-hidden />タップしてキーボードを開く
            </button>
          )}
          <p className="next-prompt"><span>次の問題</span>{nextWord?.display}</p>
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
