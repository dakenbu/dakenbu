import { type ComponentPropsWithRef, type FormEvent, useLayoutEffect, useRef, useState } from "react";
import { isKanaPrefix } from "../../shared/typing-engine";
import { romanEdit, typingKey } from "../lib/roman-input";
import { inFocusMode, type TypingBoardProps, type TypingSource } from "./TypingGame";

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
  phase, word, onStart, onAbort, onType, onIme, onInputBreak, mode = "timed", startMode,
}: TypingBoardProps) {
  const allowFullWidthDigits = mode === "ordered";
  const firstKey = startMode === "firstKey";
  const exercise = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const prefix = useRef("");
  const keySource = useRef<TypingSource>("direct");
  const endedDigit = useRef("");
  // Without a physical key, a single preedit could be the start of either
  // a Japanese conversion or a phone keyboard's growing Latin prefix.
  const conversion = useRef<"physical" | "pending" | "forwarded" | "ignored" | null>(null);
  // Only characters we have actually observed arriving one at a time.
  const pendingLetters = useRef("");
  const pendingTimer = useRef<number | undefined>(undefined);
  const [waitingForMore, setWaitingForMore] = useState(false);
  const composing = useRef(false);
  const leavingField = useRef(false);
  const justCommitted = useRef("");
  const commitTimer = useRef<number | undefined>(undefined);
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
  function holdLetters(letters: string) {
    if (letters === pendingLetters.current) return;
    if (!letters.trim()) {
      window.clearTimeout(pendingTimer.current);
      setWaitingForMore(false);
    } else if (!pendingLetters.current.trim() && phase === "waiting") {
      // Avoid flashing a hint between ordinary keystrokes.
      pendingTimer.current = window.setTimeout(() => setWaitingForMore(true), 450);
    }
    pendingLetters.current = letters;
  }
  const clear = () => {
    prefix.current = "";
    keySource.current = "direct";
    conversion.current = null;
    holdLetters("");
    composing.current = false;
    leavingField.current = false;
    justCommitted.current = "";
    endedDigit.current = "";
    if (field.current) field.current.value = "";
  };
  useLayoutEffect(() => () => {
    window.clearTimeout(commitTimer.current);
    window.clearTimeout(pendingTimer.current);
  }, []);

  // Focus changes can auto-commit a consonant just before blur. Only block
  // that commit: a cancelled tap or the sound toggle can keep the field
  // focused and the very same composition in progress.
  useLayoutEffect(() => {
    if (!firstKey || !active) return;
    const leave = (e: MouseEvent) => {
      // The sound toggle keeps the field focused even if a drag ends
      // without a click, or a phone commits the letter during the tap.
      const keepsFocus = e.target instanceof Element && e.target.closest("[data-keep-typing-focus]");
      leavingField.current = !keepsFocus && e.target !== field.current && (composing.current || !!prefix.current);
    };
    const deactivate = () => { leavingField.current = composing.current || !!prefix.current; };
    const resume = () => { leavingField.current = false; };
    window.addEventListener("blur", deactivate);
    window.addEventListener("focus", resume);
    // A drag can finish without click. A tap can send mousedown *after*
    // pointerup, and opening a dialog can commit inside its click handler.
    document.addEventListener("pointerdown", leave, true);
    document.addEventListener("pointerup", resume, true);
    document.addEventListener("pointercancel", resume, true);
    document.addEventListener("mousedown", leave, true);
    document.addEventListener("click", leave, true);
    document.addEventListener("click", resume);
    return () => {
      window.removeEventListener("blur", deactivate);
      window.removeEventListener("focus", resume);
      document.removeEventListener("pointerdown", leave, true);
      document.removeEventListener("pointerup", resume, true);
      document.removeEventListener("pointercancel", resume, true);
      document.removeEventListener("mousedown", leave, true);
      document.removeEventListener("click", leave, true);
      document.removeEventListener("click", resume);
    };
  }, [firstKey, active]);

  function typeComposed(letters: string, eventMs: number) {
    for (const key of letters.toLowerCase()) onType(key, keyCodeForSound(key), eventMs, "composition");
  }

  function commitText(value: string, eventMs: number) {
    if (!firstKey || (!composing.current && !prefix.current)) return false;
    // Accept a single ASCII character even if the provisional form differed.
    // For longer commits require the exact letters already seen one by one.
    // Either kind of keyboard may commit "n " in a single notification.
    const needsCommit = conversion.current === "pending" || conversion.current === "physical";
    const held = needsCommit && pendingLetters.current;
    const confirmed = held && (value === held || value === held + " ");
    const space = conversion.current === "forwarded" && /^[ -~]+$/.test(prefix.current) && value === prefix.current + " ";
    if (!confirmed && !space && !/^[ -~]$/.test(value)) return false;
    const keys = needsCommit ? value : space ? " " : "";
    const judge = !leavingField.current && keySource.current !== "repeat";
    clear();
    // Some engines send a final insertText *after* compositionend. Ignore
    // only that commit, never the next keydown or a later independent edit.
    justCommitted.current = value;
    window.clearTimeout(commitTimer.current);
    commitTimer.current = window.setTimeout(() => { justCommitted.current = ""; }, 0);
    if (judge) typeComposed(keys, eventMs);
    return true;
  }

  // A page-level Space/Enter shortcut bypasses the start button's tap handler.
  useLayoutEffect(() => {
    if (phase === "waiting") {
      field.current?.focus({ preventScroll: true });
      const board = exercise.current;
      if (!board) return;
      const box = board.getBoundingClientRect();
      if (box.top < parseFloat(getComputedStyle(board).scrollMarginTop) || box.bottom > window.innerHeight) {
        board.scrollIntoView({ block: "start", behavior: "instant" });
      }
    }
  }, [phase]);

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
      // CSS magnification enlarges the board without shrinking the viewport.
      // Switch layouts before scrolling a tall guide over the clock and controls.
      const zoom = exercise.current?.currentCSSZoom ?? 1;
      // Measure after compact styles take effect, not with the old prompt size.
      const short = mode === "ordered" ? height <= 440 :
        (zoom > 1 && height / zoom <= 500) ||
        (height <= 440 && window.matchMedia("(pointer: coarse)").matches) ||
        (height < 600 && height < window.innerHeight - 80);
      if (compact !== short) {
        setCompact(short);
        if (!short) setStatusBelow(false);
        return;
      }
      const rect = field.current?.getBoundingClientRect();
      if (!rect) return;
      // Safari can already include the keyboard's viewport offset in
      // scrollY and the client rects. Subtract it only once, or every
      // new prompt scrolls the board back to the previous position.
      const top = viewport ? Math.max(0, viewport.pageTop - window.scrollY) : 0;
      if (document.activeElement !== field.current) {
        // A physical keyboard can start before the short layout takes effect.
        if (mode === "timed" && compact && phase === "countdown" && exercise.current) {
          const box = exercise.current.getBoundingClientRect();
          if (box.top < top || rect.bottom + 120 > top + height) {
            window.scrollTo({ top: window.scrollY + box.top - top - 8, behavior: "instant" });
          }
        }
        return;
      }
      if (compact && exercise.current) {
        const box = exercise.current.getBoundingClientRect();
        // On short screens place the clock below the prompt from the first
        // tick. A long wrapped prompt may need this on taller screens too.
        if (mode === "timed" && !statusBelow &&
            (height < 300 || ((phase === "playing" || phase === "waiting") && rect.bottom - box.top > height - 16))) {
          setStatusBelow(true);
          return;
        }
        // The clock may follow a wrapped input. Include it in the visible
        // region, using the outer padding only if there is enough space.
        const clock = statusBelow ? exercise.current.querySelector(firstKey ? ".exercise-status" : ".exercise-stats") : null;
        const clockBottom = clock?.getBoundingClientRect().bottom ?? rect.bottom;
        // If a long guide leaves no room for the clock, keep the controls
        // and the guide together instead of centring the input alone.
        const last = clockBottom <= box.top + height ? Math.max(rect.bottom, clockBottom) : rect.bottom;
        if (last - box.top <= height - (statusBelow ? 0 : 16)) {
          const bottom = Math.min(box.bottom, box.top + height - 16);
          const margin = firstKey && statusBelow ? 4 : 8;
          const offset = box.top - top - Math.min(margin, height - (last - box.top));
          const delta = statusBelow ? offset : Math.min(0, offset) || Math.max(0, bottom - (top + height - 8));
          // Safari can report an intermediate scrollY while opening the
          // keyboard. Repeating a relative move would overshoot the board.
          if (delta) window.scrollTo({ top: window.scrollY + delta, behavior: "instant" });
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
  }, [phase, word?.id, compact, statusBelow, mode, firstKey]);

  const input = (event: FormEvent<HTMLInputElement>) => {
    const change = event.nativeEvent as InputEvent;
    const value = event.currentTarget.value;
    const final = !change.isComposing && (!change.inputType || change.inputType === "insertText" ||
      change.inputType === "insertFromComposition" || change.inputType === "insertCompositionText");
    // Replacing the composing text may insert a deletion between notifications.
    if ((endedDigit.current || justCommitted.current || conversion.current) &&
        (change.inputType === "deleteByComposition" || change.inputType === "deleteCompositionText")) return;
    // WebKit can send a final input after compositionend already counted
    // this digit. Keep accepting commits that arrive without a prefix.
    if (!active || (final && justCommitted.current && value === justCommitted.current) ||
        (change.inputType === "insertFromComposition" && endedDigit.current && value === endedDigit.current)) {
      clear();
      return;
    }
    if (firstKey && change.isComposing && (document.hidden || keySource.current === "repeat")) conversion.current = "ignored";
    if (final && commitText(value, change.timeStamp)) return;
    const source = keySource.current !== "direct" ? keySource.current :
      change.isComposing || prefix.current || (change.inputType && change.inputType !== "insertText")
        ? "composition" : "direct";
    const previous = prefix.current;
    const edit = romanEdit(value, change.inputType, change.isComposing, previous, allowFullWidthDigits);
    prefix.current = edit.prefix;
    // Some keyboards omit compositionstart. An unscored non-ASCII preedit
    // may still become one committed ASCII letter.
    if (firstKey && change.isComposing && edit.warn) conversion.current ??= "pending";
    // "a" → "aa" is two Latin edits. Keep "k" → "ky" provisional until
    // it becomes either "きょ" or "kyo". Never replay a suggestion.
    // Keep the observed prefix even when a physical key becomes identifiable
    // halfway through. In that case only an actual commit can release it.
    if ((conversion.current === "pending" || conversion.current === "physical") && change.isComposing && value !== previous) {
      const appended = !!edit.key && previous === pendingLetters.current;
      if (conversion.current === "pending" && appended && previous && !isKanaPrefix(value)) {
        conversion.current = "forwarded";
        typeComposed(previous, change.timeStamp);
        holdLetters("");
      } else {
        holdLetters(appended || /^[!-~]$/.test(value) ? value : "");
      }
    }
    const provisional = conversion.current === "ignored" || conversion.current === "pending" ||
      (conversion.current === "physical" && (change.isComposing || composing.current || !!previous));
    if (!change.isComposing) clear();
    if (edit.warn && (phase === "playing" || phase === "waiting")) onIme();
    if (edit.key && !provisional) {
      if (firstKey && change.isComposing) conversion.current = "forwarded";
      onType(edit.key, keyCodeForSound(edit.key), change.timeStamp, source);
    }
  };

  const inputProps: ComponentPropsWithRef<"input"> = {
    ref: field,
    "aria-label": "ローマ字入力",
    tabIndex: active ? 0 : -1,
    onFocus: () => setFocused(true),
    onBlur: () => { setFocused(false); clear(); },
    onCompositionStart: () => {
      endedDigit.current = justCommitted.current = "";
      holdLetters("");
      composing.current = true;
      if (firstKey) conversion.current ??= "pending";
    },
    onCompositionEnd: e => {
      if (firstKey && justCommitted.current === e.data && e.data) return;
      if (active && commitText(e.data, e.nativeEvent.timeStamp)) return;
      if (active && firstKey && e.data !== prefix.current && /[^\x00-\x7F]/.test(e.data)) onIme();
      // Some IMEs finish with compositionend alone. A prior final input
      // event has already cleared the prefix in browsers that send both.
      const commit = active && allowFullWidthDigits && e.data === prefix.current && /^[０-９]$/.test(e.data);
      clear();
      if (commit) {
        endedDigit.current = e.data;
        const digit = e.data.normalize("NFKC");
        onType(digit, keyCodeForSound(digit), e.nativeEvent.timeStamp, "composition");
      }
    },
    onInput: input,
    onKeyUp: e => {
      keySource.current = "direct";
      if (e.key === "Tab" || e.code === "Tab") leavingField.current = false;
    },
    onKeyDown: e => {
      const action = typingKey(e.nativeEvent, active, allowFullWidthDigits);
      justCommitted.current = "";
      keySource.current = e.repeat ? "repeat" : action === "ime" ? "composition" : "direct";
      // IMEs can report a focus-moving Tab as Process/229. If Tab only
      // cycles candidates, its keyup still reaches this field and resumes it.
      const tab = e.key === "Tab" || e.code === "Tab";
      if (firstKey) leavingField.current = tab && (composing.current || !!prefix.current);
      if (action === "ime") {
        if (firstKey && !tab && e.code && e.code !== "Unidentified" && (!conversion.current || conversion.current === "pending")) {
          conversion.current = "physical";
        }
        // Some keyboards emit Process/229 without compositionstart, even
        // for Latin input. Break timing without blocking or warning on it.
        onInputBreak?.();
      } else if (active && action === "abort") {
        if (firstKey && composing.current) return;
        e.preventDefault();
        onAbort();
      } else if (active && action === "type" && e.cancelable && e.code && e.code !== "Unidentified"
        && !prefix.current && (!firstKey || !composing.current)
        && (/^[!-~]$/.test(e.key) || (firstKey && phase === "playing" && e.key === " "))) {
        // WebKit can restore focus without resuming text insertion after a
        // dialog. Consume a physical key once and pair its code with keyup.
        // In the first-key board this includes Space in a running prompt.
        // Waiting keeps native input for Space. The game ignores it.
        e.preventDefault();
        endedDigit.current = "";
        onType(e.key.toLowerCase(), e.code, e.nativeEvent.timeStamp, keySource.current);
      }
    },
  };
  return { exercise, field, inputProps, focused, compact, statusBelow: compact && statusBelow, waitingForMore, begin, focus: () => field.current?.focus() };
}
