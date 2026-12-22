import { type ComponentPropsWithRef, type FormEvent, useLayoutEffect, useRef, useState } from "react";
import { romanEdit, typingKey } from "../lib/roman-input";
import { inFocusMode, type TypingBoardProps } from "./TypingGame";

// Match the existing sound engine's keyup codes when a physical keyboard
// is used with the focused text field.
function keyCodeForSound(key: string) {
  if (key === ",") return "Comma";
  if (key === ".") return "Period";
  if (key === "-") return "Minus";
  if (key === "'") return "Quote";
  if (key === "/") return "Slash";
  if (key === " ") return "Space";
  if (/^[0-9]$/.test(key)) return "Digit" + key;
  return "Key" + key.toUpperCase();
}

export function useTypingInput({
  phase, word, onStart, onAbort, onType, onIme, onInputBreak, mode = "timed",
}: TypingBoardProps) {
  const allowFullWidthDigits = mode === "ordered";
  const exercise = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const prefix = useRef("");
  const skipTiming = useRef(false);
  const endedDigit = useRef("");
  const [focused, setFocused] = useState(false);
  const [compact, setCompact] = useState(false);
  const [statusBelow, setStatusBelow] = useState(false);
  // Keep the same field through the countdown. The game checks the start
  // deadline even if the first input arrives before the timer callback.
  const active = inFocusMode(phase);

  // Mobile browsers need a focus call in the original tap event. Keep this
  // input mounted across ready → playing and never focus it from a timer.
  const begin = () => {
    field.current?.focus({ preventScroll: true });
    onStart();
  };
  const clear = () => {
    prefix.current = "";
    skipTiming.current = false;
    endedDigit.current = "";
    if (field.current) field.current.value = "";
  };

  useLayoutEffect(() => {
    // Stay focused while the session request is pending, but release the
    // keyboard if it fails and the board returns to the ready state.
    if (phase === "starting") return;
    if (phase === "ready") {
      field.current?.blur();
      setStatusBelow(false);
      clear();
      return;
    }
    const viewport = window.visualViewport;
    const position = () => {
      // A software keyboard can shrink only the visual viewport, leaving
      // CSS height queries and the layout viewport unchanged.
      if (viewport && viewport.scale !== 1) return;
      const height = viewport?.height ?? window.innerHeight;
      // Measure after compact styles take effect, not with the old prompt size.
      if (compact !== (height <= 440)) {
        setCompact(height <= 440);
        return;
      }
      const rect = field.current?.getBoundingClientRect();
      if (!rect || document.activeElement !== field.current) return;
      const top = viewport?.offsetTop ?? 0;
      if (compact && exercise.current) {
        const box = exercise.current.getBoundingClientRect();
        // The first prompt can wrap. Measure it when it actually appears,
        // before paint, then keep the timer below it if space is tight.
        if (phase === "playing" && mode === "timed" && !statusBelow && rect.bottom - box.top > height - 16) {
          setStatusBelow(true);
          return;
        }
        // Keep the controls as well as the input above the keyboard when they fit.
        if (rect.bottom - box.top <= height - 16) {
          const bottom = Math.min(box.bottom, box.top + height - 16);
          const offset = box.top - top - 8;
          // Leave room for the timer below the field on short screens.
          const delta = statusBelow ? offset : Math.min(0, offset) || Math.max(0, bottom - (top + height - 8));
          if (delta) window.scrollBy({ top: delta, behavior: "instant" });
          return;
        }
      }
      if (rect.top < top || rect.bottom > top + height - 8) {
        field.current?.scrollIntoView({ block: "center", behavior: "instant" });
      }
    };
    position();
    const target = viewport ?? window;
    target.addEventListener("resize", position);
    return () => target.removeEventListener("resize", position);
  }, [phase, word?.id, compact, statusBelow, mode]);

  const input = (event: FormEvent<HTMLInputElement>) => {
    const change = event.nativeEvent as InputEvent;
    // Replacing the composing text can insert a deletion between the two
    // commit notifications. Preserve which digit has already been counted.
    if (endedDigit.current && (change.inputType === "deleteByComposition" || change.inputType === "deleteCompositionText")) return;
    // WebKit can send a final input after compositionend already counted
    // this digit. Keep accepting commits that arrive without a prefix.
    if (!active || (change.inputType === "insertFromComposition" && endedDigit.current &&
        event.currentTarget.value === endedDigit.current)) {
      clear();
      return;
    }
    const direct = !skipTiming.current && !change.isComposing && !prefix.current &&
      (!change.inputType || change.inputType === "insertText");
    const edit = romanEdit(event.currentTarget.value, change.inputType, change.isComposing, prefix.current, allowFullWidthDigits);
    prefix.current = edit.prefix;
    if (!change.isComposing) clear();
    if (edit.warn && phase === "playing") onIme();
    if (edit.key) onType(edit.key, keyCodeForSound(edit.key), change.timeStamp, direct);
  };

  const inputProps: ComponentPropsWithRef<"input"> = {
    ref: field,
    "aria-label": "ローマ字入力",
    tabIndex: active ? 0 : -1,
    onFocus: () => setFocused(true),
    onBlur: () => { setFocused(false); clear(); },
    onCompositionStart: () => { endedDigit.current = ""; },
    onCompositionEnd: e => {
      // Some IMEs finish with compositionend alone. A prior final input
      // event has already cleared the prefix in browsers that send both.
      const commit = active && allowFullWidthDigits && e.data === prefix.current && /^[０-９]$/.test(e.data);
      clear();
      if (commit) {
        endedDigit.current = e.data;
        const digit = e.data.normalize("NFKC");
        onType(digit, keyCodeForSound(digit), e.nativeEvent.timeStamp, false);
      }
    },
    onInput: input,
    onKeyUp: () => { skipTiming.current = false; },
    onKeyDown: e => {
      const action = typingKey(e.nativeEvent, active, allowFullWidthDigits);
      skipTiming.current = e.repeat || action === "ime";
      if (action === "ime") {
        // Some keyboards emit Process/229 without compositionstart, even
        // for Latin input. Break timing without blocking or warning on it.
        onInputBreak?.();
      } else if (active && action === "abort") {
        e.preventDefault();
        onAbort();
      } else if (active && action === "type" && e.cancelable && e.code && e.code !== "Unidentified"
        && !prefix.current && /^[!-~]$/.test(e.key)) {
        // WebKit can restore focus without resuming text insertion after a
        // dialog. Consume a physical key once and pair its code with keyup.
        // Software keyboards, composition and Space retain native input.
        e.preventDefault();
        endedDigit.current = "";
        onType(e.key.toLowerCase(), e.code, e.nativeEvent.timeStamp, !e.repeat);
      }
    },
  };
  return { exercise, inputProps, focused, compact, statusBelow: compact && statusBelow, begin, focus: () => field.current?.focus() };
}
