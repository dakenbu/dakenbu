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
  const wasCompact = useRef(false);
  // Keep the same field through the countdown. The game checks the start
  // deadline even if the first input arrives before the timer callback.
  const active = inFocusMode(phase);

  // When the keyboard closes, the sticky navbar returns. Only reposition
  // a board whose controls would be covered, even if the field just blurred.
  useLayoutEffect(() => {
    const board = exercise.current;
    if (wasCompact.current && !compact && active && mode === "timed" && board &&
        board.getBoundingClientRect().top < parseFloat(getComputedStyle(board).scrollMarginTop)) {
      board.scrollIntoView({ block: "start", behavior: "instant" });
    }
    wasCompact.current = compact;
  }, [active, compact, mode]);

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
      setCompact(false);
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
      const short = mode === "ordered" ? height <= 440 :
        (height <= 440 && window.matchMedia("(pointer: coarse)").matches) ||
        (height < 600 && height < window.innerHeight - 80);
      if (compact !== short) {
        setCompact(short);
        if (!short) setStatusBelow(false);
        return;
      }
      const rect = field.current?.getBoundingClientRect();
      if (!rect) return;
      const top = viewport?.offsetTop ?? 0;
      if (document.activeElement !== field.current) {
        // A physical keyboard can start before the short layout takes effect.
        if (mode === "timed" && compact && phase === "countdown" && exercise.current) {
          const box = exercise.current.getBoundingClientRect();
          if (box.top < top || rect.bottom + 120 > top + height) {
            window.scrollBy({ top: box.top - top - 8, behavior: "instant" });
          }
        }
        return;
      }
      if (compact && exercise.current) {
        const box = exercise.current.getBoundingClientRect();
        // On short screens place the clock below the prompt from the first
        // tick. A long wrapped prompt may need this on taller screens too.
        if (mode === "timed" && !statusBelow &&
            (height < 300 || (phase === "playing" && rect.bottom - box.top > height - 16))) {
          setStatusBelow(true);
          return;
        }
        // The clock may follow a wrapped input. Include it in the visible
        // region, using the outer padding only if there is enough space.
        const clock = statusBelow ? exercise.current.querySelector(".exercise-stats") : null;
        const clockBottom = clock?.getBoundingClientRect().bottom ?? rect.bottom;
        // If a long guide leaves no room for the clock, keep the controls
        // and the guide together instead of centring the input alone.
        const last = clockBottom <= box.top + height ? Math.max(rect.bottom, clockBottom) : rect.bottom;
        if (last - box.top <= height - (statusBelow ? 0 : 16)) {
          const bottom = Math.min(box.bottom, box.top + height - 16);
          const offset = box.top - top - Math.min(8, height - (last - box.top));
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
