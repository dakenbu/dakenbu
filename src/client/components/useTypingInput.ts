import { type ComponentPropsWithRef, type FormEvent, useLayoutEffect, useRef, useState } from "react";
import { isKanaPrefix } from "../../shared/typing-engine";
import { romanEdit, typingKey } from "../lib/roman-input";
import { inFocusMode, type TypingBoardProps, type TypingSource } from "./TypingGame";

// Match the existing sound engine's keyup codes when a physical keyboard
// is used with the focused text field.
export function keyCodeForSound(key: string) {
  if (key === ",") return "Comma";
  if (key === ".") return "Period";
  if (key === "-") return "Minus";
  if (key === "'") return "Quote";
  if (key === "/") return "Slash";
  if (key === " ") return "Space";
  if (/^[0-9]$/.test(key)) return "Digit" + key;
  return "Key" + key.toUpperCase();
}

// An IME can change the width and case of the entire string at commit.
// Match printable ASCII and its full-width equivalents. Never normalize
// arbitrary Japanese text or expand one character into multiple keys.
function foldAscii(text: string) {
  return text.replace(/[A-Z\u3000\uFF01-\uFF5E]/g, char => char.normalize("NFKC").toLowerCase());
}

function matchesPrefix(value: string, prefix: string) {
  if (value.startsWith(prefix)) return true;
  return value.length >= prefix.length && foldAscii(value.slice(0, prefix.length)) === foldAscii(prefix);
}

export function useTypingInput({
  phase, word, kanaBoard, onStart, onAbort, onType, onIme, onInputBreak, mode = "timed", startedAtMs = 0,
}: Pick<TypingBoardProps, "phase" | "word" | "kanaBoard" | "onStart" | "onAbort" | "onType" | "onIme" | "onInputBreak" | "mode" | "startedAtMs">,
overtime: boolean, { focusOnCountdown = overtime, liveComposition }: {
  focusOnCountdown?: boolean;
  // A single edit can release several keys. Report them together so a
  // correct key in that edit cannot erase feedback for a preceding miss.
  liveComposition?: { hidePreedit: boolean; onLetters: (letters: string) => void };
} = {}) {
  const allowFullWidthDigits = mode === "ordered";
  const hidePreedit = liveComposition?.hidePreedit;
  const exercise = useRef<HTMLElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const kanaRef = kanaBoard?.ref;
  const prefix = useRef("");
  // A single IME preedit may contain early text and auto-repeats between
  // valid letters. Keep their positions so a commit cannot replay them.
  const preedit = useRef("");
  const unscored = useRef<{ at: number; text: string }[]>([]);
  const earlyEdit = useRef(false);
  const keySource = useRef<TypingSource>("direct");
  const imeKey = useRef<{ code: string; text: string; repeatUntil: number } | null>(null);
  const endedDigit = useRef("");
  // Without a physical key, a single preedit could be the start of either
  // a Japanese conversion or a phone keyboard's growing Latin prefix.
  const conversion = useRef<"physical" | "pending" | "forwarded" | "ignored" | null>(null);
  // Only characters we have actually observed arriving one at a time.
  const pendingLetters = useRef("");
  const composing = useRef(false);
  const compositionRestarted = useRef(false);
  const leavingField = useRef(false);
  const justCommitted = useRef("");
  const inputTimer = useRef<number | undefined>(undefined);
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
    preedit.current = "";
    unscored.current.length = 0;
    earlyEdit.current = false;
    keySource.current = "direct";
    imeKey.current = null;
    conversion.current = null;
    pendingLetters.current = "";
    composing.current = false;
    compositionRestarted.current = false;
    leavingField.current = false;
    justCommitted.current = "";
    endedDigit.current = "";
    if (field.current) field.current.value = "";
  };
  // A composition start, repeat or duplicate commit only describes
  // notifications from this action. A phone may send no intervening keydown.
  function expireAction() {
    window.clearTimeout(inputTimer.current);
    inputTimer.current = window.setTimeout(() => {
      earlyEdit.current = false;
      justCommitted.current = "";
      if (keySource.current === "repeat") keySource.current = "direct";
    }, 0);
  }
  useLayoutEffect(() => () => window.clearTimeout(inputTimer.current), []);

  // Focus changes can auto-commit a consonant just before blur. Only block
  // that commit: a cancelled tap or the sound toggle can keep the field
  // focused and the very same composition in progress.
  useLayoutEffect(() => {
    if (!overtime || !active || field.current?.disabled) return;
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
  }, [overtime, active]);

  function typeComposed(letters: string, eventMs: number) {
    if (!letters) return;
    if (liveComposition) return liveComposition.onLetters(letters.toLowerCase());
    for (const key of letters.toLowerCase()) onType(key, keyCodeForSound(key), eventMs, "composition");
  }

  function skipPrefix(raw: string) {
    preedit.current = raw;
    // An empty compositionstart excludes only the edit from that action.
    unscored.current = raw ? [{ at: 0, text: raw }] : [];
    prefix.current = pendingLetters.current = "";
  }

  function typedPart(raw: string) {
    let from = 0, letters = "";
    for (const { at, text } of unscored.current) {
      // A conversion replacing the original text isn't a new Latin edit.
      if (!matchesPrefix(raw.slice(at), text)) return null;
      letters += raw.slice(from, at);
      from = at + text.length;
    }
    return letters + raw.slice(from);
  }

  function commitText(raw: string, eventMs: number) {
    const filtered = earlyEdit.current || unscored.current.length > 0;
    if (!overtime || (!composing.current && !prefix.current && !filtered)) return false;
    const typed = typedPart(raw);
    const value = typed ?? "";
    // Accept a single ASCII character even if the provisional form differed.
    // For longer commits require the exact letters already seen one by one.
    // Either kind of keyboard may commit "n " in a single notification.
    const needsCommit = conversion.current === "pending" || conversion.current === "physical";
    const converted = /^[\u3000\uFF01-\uFF5E]$/.test(prefix.current) ? foldAscii(prefix.current) : "";
    const held = needsCommit && (pendingLetters.current.toLowerCase() || converted);
    const ascii = /^[ -~]+$/.test(value) ? value.toLowerCase() : "";
    const confirmed = held && (ascii === held || ascii === held + " ");
    const space = conversion.current === "forwarded" && /^[ -~]+$/.test(prefix.current) && ascii === prefix.current.toLowerCase() + " ";
    // A pre-signal conversion on its own, even if normalized to a single
    // letter, cannot prove a new keystroke. Require an observed suffix.
    const single = !filtered && /^[ -~]$/.test(value);
    if (!confirmed && !space && !single && !filtered) return false;
    const keys = confirmed || (needsCommit && single) ? value : space ? " " : "";
    const judge = !leavingField.current && (keySource.current !== "repeat" || (confirmed && ascii === held));
    // A retained Japanese prefix or an excluded repeat says nothing about
    // the active keyboard. A replacement can still be a new conversion.
    if (filtered && phase === "playing" && raw !== preedit.current && /[^\x00-\x7F]/.test(typed ?? raw)) onIme();
    clear();
    // Some engines send a final insertText *after* compositionend. Ignore
    // only that commit, never the next keydown or a later independent edit.
    justCommitted.current = raw;
    expireAction();
    if (judge) typeComposed(keys, eventMs);
    return true;
  }

  // A page-level Space/Enter shortcut bypasses the start button's tap handler.
  useLayoutEffect(() => {
    if (focusOnCountdown && phase === "countdown" && !field.current?.disabled) field.current?.focus({ preventScroll: true });
  }, [phase, focusOnCountdown]);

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
    const kana = kanaRef?.current;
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
      // Kana focuses the board after mount. Include its key hint in the
      // visible area without focusing or measuring the disabled text field.
      if (kana && document.activeElement !== kana) return;
      const line = kana ? kana.querySelector<HTMLElement>(".kana-hint") : field.current;
      const rect = line?.getBoundingClientRect();
      if (!rect) return;
      // Safari can already include the keyboard's viewport offset in
      // scrollY and the client rects. Subtract it only once, or every
      // new prompt scrolls the board back to the previous position.
      const top = viewport ? Math.max(0, viewport.pageTop - window.scrollY) : 0;
      if (overtime && !compact && phase === "countdown" && exercise.current && rect.height) {
        // Large text can wrap both the navbar and the controls beyond the
        // countdown's scroll margins. Move only enough to reveal the buttons.
        const controls = exercise.current.querySelector(".exercise-controls");
        const header = exercise.current.closest("main")?.previousElementSibling;
        const edge = Math.max(top, header?.getBoundingClientRect().bottom ?? 0);
        const delta = controls ? controls.getBoundingClientRect().top - edge - 4 : 0;
        if (delta < 0 && rect.bottom - delta <= top + height) {
          window.scrollTo({ top: window.scrollY + delta, behavior: "instant" });
          return;
        }
      }
      if (!kana && document.activeElement !== field.current) {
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
        const clock = statusBelow ? exercise.current.querySelector(overtime ? ".exercise-status" : ".exercise-stats") : null;
        const clockBottom = clock?.getBoundingClientRect().bottom ?? rect.bottom;
        // If a long guide leaves no room for the clock, keep the controls
        // and the guide together instead of centring the input alone.
        const last = clockBottom <= box.top + height ? Math.max(rect.bottom, clockBottom) : rect.bottom;
        if (last - box.top <= height - (statusBelow ? 0 : 16)) {
          const bottom = Math.min(box.bottom, box.top + height - 16);
          const margin = overtime && statusBelow ? 4 : 8;
          const offset = box.top - top - Math.min(margin, height - (last - box.top));
          const delta = statusBelow ? offset : Math.min(0, offset) || Math.max(0, bottom - (top + height - 8));
          // Safari can report an intermediate scrollY while opening the
          // keyboard. Repeating a relative move would overshoot the board.
          if (delta) window.scrollTo({ top: window.scrollY + delta, behavior: "instant" });
          return;
        }
      }
      if (rect.top < top || rect.bottom > top + height - 8) {
        if (kana) {
          const delta = rect.top < top ? rect.top - top - 8 : rect.bottom - (top + height - 8);
          window.scrollTo({ top: window.scrollY + delta, behavior: "instant" });
        } else field.current?.scrollIntoView({ block: "center", behavior: "instant" });
      }
    };
    position();
    const target = viewport ?? window;
    target.addEventListener("resize", position);
    kana?.addEventListener("focus", position);
    return () => {
      target.removeEventListener("resize", position);
      kana?.removeEventListener("focus", position);
    };
  }, [phase, word?.id, compact, statusBelow, mode, overtime, kanaRef]);

  // Include events delivered late, even after the board has updated.
  const beforeStart = (eventMs: number) => eventMs < startedAtMs ||
    (phase === "countdown" && performance.now() < startedAtMs);

  const input = (event: FormEvent<HTMLInputElement>) => {
    const change = event.nativeEvent as InputEvent;
    const raw = event.currentTarget.value;
    // The focused textbox is also exposed to assistive technology. Keep
    // provisional text only in the refs, including on ignored edits.
    if (hidePreedit) event.currentTarget.value = "";
    const final = !change.isComposing && (!change.inputType || change.inputType === "insertText" ||
      change.inputType === "insertFromComposition" || change.inputType === "insertCompositionText");
    // Replacing the composing text may insert a deletion between notifications.
    if ((endedDigit.current || justCommitted.current || conversion.current || unscored.current.length) &&
        (change.inputType === "deleteByComposition" || change.inputType === "deleteCompositionText")) return;
    const restarted = compositionRestarted.current;
    compositionRestarted.current = false;
    // A final input after compositionend can repeat the same letter
    // with different capitalization. A new keydown clears justCommitted.
    const committed = justCommitted.current;
    const duplicate = final && committed && (raw === committed ||
      (liveComposition && foldAscii(raw) === foldAscii(committed)));
    if (!active || duplicate ||
        (change.inputType === "insertFromComposition" && endedDigit.current && raw === endedDigit.current)) {
      clear();
      return;
    }
    if (overtime && (change.isComposing || final)) {
      const key = imeKey.current;
      const until = key?.repeatUntil ?? 0;
      const previous = preedit.current;
      const oneMore = raw.length === previous.length + 1;
      const added = key && oneMore ? foldAscii(raw.slice(-1)) : "";
      if (key) {
        key.repeatUntil = 0;
        // The previous press can update the preedit after this keydown.
        // Match the last letter appended before the repeat, including
        // shifted symbols and characters specific to the keyboard layout.
        if (!until && change.isComposing && added && matchesPrefix(raw, previous)) key.text = added;
      }
      if (change.isComposing && (beforeStart(change.timeStamp) || earlyEdit.current)) {
        earlyEdit.current = false;
        skipPrefix(raw);
        return;
      }
      if (change.isComposing) preedit.current = raw;
      const parts = unscored.current;
      // An IME can deliver the edit in a later task. Only match the next
      // single addition from this physical key, never an unrelated edit.
      const delayedRepeat = key && added && until > 0 && performance.now() <= until &&
        (key.text ? key.text === added : keyCodeForSound(added) === key.code);
      if (change.isComposing && raw.length < previous.length && matchesPrefix(previous, raw)) {
        // Backspace may be reported as a replacement of the whole preedit.
        // Remove any exclusion for a position the user can now type again.
        while (parts.length && parts.at(-1)!.at >= raw.length) parts.pop();
        const last = parts.at(-1);
        if (last) last.text = last.text.slice(0, raw.length - last.at);
      } else if ((change.isComposing || (previous && oneMore)) &&
          (keySource.current === "repeat" || delayedRepeat) && matchesPrefix(raw, previous)) {
        const last = parts.at(-1);
        const extra = raw.slice(previous.length);
        if (last && last.at + last.text.length === previous.length) last.text += extra;
        else if (extra) parts.push({ at: previous.length, text: extra });
        // A repeat can also end the preedit. Commit the pending letters
        // after excluding that repeat, just as for a later compositionend.
        if (final) commitText(raw, change.timeStamp);
        return;
      } else if (change.isComposing && keySource.current === "repeat") {
        conversion.current = "ignored";
      }
      // A later compositionend carries no inputType. Do not let it turn
      // a prediction or paste into an individually typed letter.
      const replacement = liveComposition && /^(insertReplacementText|insertFromPaste|insertFromDrop)$/.test(change.inputType);
      if (change.isComposing && (document.hidden || replacement)) conversion.current = "ignored";
    }
    // Some keyboards omit both composition boundaries. A new insertText
    // can replace the old value or append to it. Require the inserted
    // character and the field value to agree, even after width conversion.
    const inserted = change.data;
    if (overtime && final && change.inputType === "insertText" && inserted && /^[ -~]$/.test(inserted) &&
        preedit.current && (!composing.current || hidePreedit) && !leavingField.current &&
        keySource.current !== "repeat" && conversion.current !== "ignored" &&
        (conversion.current === "forwarded" || prefix.current === pendingLetters.current)) {
      const old = preedit.current;
      // A replacement of Japanese text (e.g. ー → -) may be a conversion
      // of the early key. A visible one-character append is unambiguous.
      const replaced = !prefix.current && raw === inserted && /^[ -~]+$/.test(foldAscii(old)) &&
        !matchesPrefix(old, inserted);
      const appended = raw.length === old.length + 1 && raw.endsWith(inserted) && matchesPrefix(raw, old);
      // Clearing the field can suppress compositionend on cancellation.
      // A tap can replace the preedit, but committing the one letter
      // left after Backspace must not score it again.
      const tap = hidePreedit && conversion.current === "forwarded" && raw === inserted && foldAscii(raw) !== foldAscii(old);
      if (replaced || appended || tap) {
        // Process/229 may include a physical key code without starting a
        // composition. Release only letters observed individually and
        // still pending, never a suggestion or an already scored prefix.
        const keys = pendingLetters.current + inserted;
        clear();
        typeComposed(keys, change.timeStamp);
        return;
      }
    }
    if (final && commitText(raw, change.timeStamp)) return;
    const typed = typedPart(raw);
    if (typed === null) conversion.current = "ignored";
    const value = typed ?? raw;
    const source = keySource.current !== "direct" ? keySource.current :
      change.isComposing || prefix.current || (change.inputType && change.inputType !== "insertText")
        ? "composition" : "direct";
    const previous = prefix.current;
    const edit = romanEdit(value, change.inputType, change.isComposing, previous, allowFullWidthDigits);
    prefix.current = edit.prefix;
    // Some keyboards omit compositionstart. An unscored non-ASCII preedit
    // may still become one committed ASCII letter. In live practice the
    // first Latin letter can also be the start of a conversion ("k" → "か").
    if (overtime && change.isComposing && (edit.warn || liveComposition)) conversion.current ??= "pending";
    // Within one composition, deleting either end can leave a scored
    // letter. After a restart, keep only a matching prefix as scored.
    if (liveComposition && change.isComposing && conversion.current === "forwarded" && value.length <= 1) {
      const retained = restarted ? matchesPrefix(previous, value) : foldAscii(previous).includes(foldAscii(value));
      if (!value || !retained) conversion.current = "pending";
    }
    // "a" → "aa" is two Latin edits. Keep "k" → "ky" provisional until
    // it becomes either "きょ" or "kyo". Never replay a suggestion.
    if ((conversion.current === "pending" || conversion.current === "physical") && change.isComposing && value !== previous) {
      const appended = !!edit.key && previous === pendingLetters.current;
      // Live practice accepts growth even with Process/229 + code, but
      // a standalone "nn" may still become "ん". Timed boards wait for
      // a commit when a physical key is identifiable.
      const canForward = liveComposition ? value.toLowerCase() !== "nn" : conversion.current === "pending";
      if (canForward && appended && previous && !isKanaPrefix(value)) {
        conversion.current = "forwarded";
        pendingLetters.current = "";
        if (liveComposition) return typeComposed(value, change.timeStamp);
        typeComposed(previous, change.timeStamp);
      } else {
        const shortened = previous === pendingLetters.current && previous.startsWith(value);
        pendingLetters.current = appended || shortened || /^[!-~]$/.test(value) ? value : "";
      }
    }
    const provisional = conversion.current === "ignored" || conversion.current === "pending" ||
      (conversion.current === "physical" && (change.isComposing || composing.current || !!previous));
    if (!change.isComposing) clear();
    if (edit.warn && (phase === "playing" || phase === "waiting")) onIme();
    if (edit.key && !provisional) {
      if (overtime && change.isComposing) conversion.current = "forwarded";
      onType(edit.key, keyCodeForSound(edit.key), change.timeStamp, source);
    }
  };

  const inputProps: ComponentPropsWithRef<"input"> = {
    ref: field,
    "aria-label": "ローマ字入力",
    tabIndex: active ? 0 : -1,
    onFocus: () => setFocused(true),
    onBlur: () => { setFocused(false); clear(); },
    onCompositionStart: e => {
      endedDigit.current = justCommitted.current = "";
      composing.current = true;
      // Chromium can restart on every update after the textbox was
      // emptied. Keep the prefix until the next edit shows what changed.
      if (liveComposition && preedit.current) {
        compositionRestarted.current = true;
        return;
      }
      pendingLetters.current = "";
      if (overtime) {
        if (beforeStart(e.timeStamp) || keySource.current === "repeat") {
          skipPrefix(e.data || "");
          // The first composing input can follow this event across the signal.
          earlyEdit.current = !e.data;
          expireAction();
        }
        conversion.current ??= "pending";
      }
    },
    onCompositionEnd: e => {
      if (overtime && justCommitted.current === e.data && e.data) return;
      if (active && commitText(e.data, e.nativeEvent.timeStamp)) return;
      if (phase === "playing" && overtime && e.data !== prefix.current && /[^\x00-\x7F]/.test(e.data)) onIme();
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
      // Releasing the preceding key ends the current repeat check, but the
      // held key can still repeat its layout-specific character later.
      const key = imeKey.current;
      if (key && e.code && e.code !== key.code && !/^(Unidentified|Shift|Alt|Control|Meta)/.test(e.code)) {
        key.repeatUntil = 0;
      } else imeKey.current = null;
      earlyEdit.current = false;
      if (e.key === "Tab" || e.code === "Tab") leavingField.current = false;
    },
    onKeyDown: e => {
      const action = typingKey(e.nativeEvent, active, allowFullWidthDigits);
      if (hidePreedit && action === "type" && !e.repeat && preedit.current) clear();
      // The hidden field is already empty, so deleting the last letter
      // can produce a Backspace without an input event.
      if (hidePreedit && conversion.current === "forwarded" && preedit.current.length === 1 &&
          e.key === "Backspace" && action !== "ime" && !e.defaultPrevented &&
          !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) clear();
      justCommitted.current = "";
      earlyEdit.current = false;
      keySource.current = e.repeat ? "repeat" : action === "ime" ? "composition" : "direct";
      // Limit the fallback to an ongoing preedit. If keyup is lost, a
      // subsequent phone edit without a keydown must still be accepted.
      imeKey.current = overtime && action === "ime" && e.code && e.code !== "Unidentified" ? {
        code: e.code,
        text: e.repeat && imeKey.current?.code === e.code ? imeKey.current.text : "",
        repeatUntil: e.repeat && (composing.current || preedit.current) ? performance.now() + 100 : 0,
      } : null;
      if (overtime && e.repeat) expireAction();
      // IMEs can report a focus-moving Tab as Process/229. If Tab only
      // cycles candidates, its keyup still reaches this field and resumes it.
      const tab = e.key === "Tab" || e.code === "Tab";
      if (overtime) leavingField.current = tab && (composing.current || !!prefix.current);
      if (action === "ime") {
        if (overtime && !tab && e.code && e.code !== "Unidentified" && (!conversion.current || conversion.current === "pending")) {
          conversion.current = "physical";
        }
        // Some keyboards emit Process/229 without compositionstart, even
        // for Latin input. Break timing without blocking or warning on it.
        onInputBreak?.();
      } else if (active && action === "abort") {
        if (overtime && (composing.current || (liveComposition && prefix.current))) return;
        e.preventDefault();
        onAbort();
      } else if (active && action === "type" && e.cancelable && e.code && e.code !== "Unidentified"
        && !prefix.current && (!overtime || !composing.current)
        && (/^[!-~]$/.test(e.key) || (overtime && e.key === " "))) {
        // WebKit can restore focus without resuming text insertion after a
        // dialog. Consume a physical key once and pair its code with keyup.
        e.preventDefault();
        if (!e.repeat && unscored.current.length) clear();
        endedDigit.current = "";
        onType(e.key.toLowerCase(), e.code, e.nativeEvent.timeStamp, keySource.current);
      }
    },
  };
  return { exercise, field, inputProps, focused, compact, statusBelow: compact && statusBelow, begin, focus: () => field.current?.focus() };
}
