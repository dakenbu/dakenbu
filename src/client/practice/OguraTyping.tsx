import { useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import type { TypingDisplayState } from "../../shared/typing-engine";
import { RomajiGuide, TypingInput } from "../components/TypingInput";
import { useTypingInput } from "../components/useTypingInput";
import { memoryMode, type Round } from "./classics";
import { createOguraTyping, oguraGuide } from "./ogura-typing";
import "../components/typing-exercise.css";

function Guide({ state, showModel }: { state: TypingDisplayState; showModel: boolean }) {
  const { typed, confirmed, remaining, reading } = oguraGuide(state, showModel);
  return <>
    <div className="ogura-reading"><span className="text-pine">{confirmed}</span>{reading}</div>
    <RomajiGuide typed={typed} remaining={remaining} showCursor={!state.isCompleted} />
  </>;
}

type Answer = TypingDisplayState & { missedOnFinish?: boolean };

export function OguraAnswer({ answer }: { answer: Answer }) {
  return <div className="ogura-typing mb-3">
    <Guide state={answer} showModel={false} />
    {answer.missedOnFinish && <p aria-live="polite" className="font-bold text-shu">最後の入力にミスがありました。</p>}
  </div>;
}

function lastLine(board: HTMLElement, selector: string) {
  const span = board.querySelector(selector);
  if (!span?.textContent) return;
  const lines = span.getClientRects();
  return lines[lines.length - 1];
}

// A wrapped guide can be taller than the space above the keyboard. Start
// with the current key and include the latest correct text before the notice.
function revealInput(board: HTMLElement, input: HTMLInputElement) {
  const view = window.visualViewport;
  const offset = view ? Math.max(0, view.pageTop - window.scrollY) : 0;
  const top = Math.max(offset, board.closest("main")?.previousElementSibling?.getBoundingClientRect().bottom ?? 0);
  const bottom = offset + (view?.height ?? window.innerHeight);
  const box = input.getBoundingClientRect();
  const status = board.querySelector('[role="status"]');
  let notice: DOMRect | undefined;
  if (status?.textContent) {
    // The text can fit even when the paragraph's line box does not.
    const range = document.createRange();
    range.selectNodeContents(status);
    notice = range.getBoundingClientRect?.() ?? status.getBoundingClientRect();
  }
  if (!box.height || bottom <= top || (box.top >= top && (notice ?? box).bottom <= bottom)) return false;

  const cursor = board.querySelector(".prompt-cursor")?.getBoundingClientRect();
  const typed = lastLine(board, ".prompt-done");
  let { top: first, bottom: last } = cursor ?? typed ?? box;
  for (const part of [typed, lastLine(board, ".ogura-reading > span"), notice, !cursor && box]) {
    if (!part) continue;
    const start = Math.min(first, part.top);
    const end = Math.max(last, part.bottom);
    if (end - start <= bottom - top) {
      first = start;
      last = end;
    }
  }
  const delta = first < top ? Math.floor(first - top) : last > bottom ? Math.ceil(last - bottom) : 0;
  if (delta) window.scrollBy({ top: delta, behavior: "instant" });
  // The cursor can move to another line without resizing the model.
  return !!cursor && (box.top - delta < top || box.bottom - delta > bottom);
}

// One engine per attempt. Revealing the model, changing writing direction
// and receiving another tab's progress all leave this component mounted.
export function OguraTyping({ round, vertical, complete, close }: {
  round: Round;
  vertical: boolean;
  complete: (answer: Answer) => void;
  close: () => void;
}) {
  const [{ word, engine }] = useState(() => createOguraTyping(round));
  const [state, setState] = useState(() => engine.getDisplayState());
  const [notice, setNotice] = useState("");
  const instruction = useId();
  const guide = useId();
  const target = round.mode === "author" ? "肩書を含む作者名"
    : round.mode === "lower" || round.mode === "kimari" ? "下の句" : "全文";

  function judge(letters: string) {
    if (document.hidden || document.activeElement !== field.current || engine.isCompleted()) return;
    let missed = false;
    for (const key of letters) {
      const result = engine.inputKey(key);
      if (!result.accepted) missed = true;
      if (result.wordCompleted) {
        const answer = engine.getDisplayState();
        complete(missed ? { ...answer, missedOnFinish: true } : answer);
        return;
      }
    }
    setNotice(missed ? "ミス！ もう一度" : "");
    setState(engine.getDisplayState());
  }

  // Use the same composition and held-key handling as overtime, without
  // starting a timed game. Only the focused input receives keystrokes.
  const { exercise, field, inputProps } = useTypingInput({
    phase: "playing", mode: "ordered", word, onStart: () => {}, onAbort: close,
    onIme: () => setNotice("半角英字に切り替えてください"),
    onType(key, _code, _time, source) {
      if (source !== "repeat") judge(key);
    },
  }, true, { liveComposition: { hidePreedit: memoryMode(round.mode), onLetters: judge } });

  // Only explicit changes to the prompt return focus. In particular, never
  // move it back from a link or a button just because progress refreshed.
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.scrollIntoView?.({ block: "nearest", behavior: "instant" });
  }, [field, round.usedModel, vertical]);

  const checkOnKey = useRef(false);
  const position = useEffectEvent(() => {
    const input = field.current;
    if (!input || !exercise.current || document.hidden || document.activeElement !== input) return;
    checkOnKey.current = revealInput(exercise.current, input);
  });

  // Observe wrapping instead of measuring on every correct key. Scrolling
  // to read the poem only marks the position for the next keystroke.
  useLayoutEffect(() => {
    if (!exercise.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(position);
    observer.observe(exercise.current);
    const moved = () => { checkOnKey.current = true; };
    const view = window.visualViewport;
    const viewport = view ?? window;
    let frame = 0;
    const resized = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(position); // after useTypingInput positions the field
    };
    viewport.addEventListener("resize", resized);
    view?.addEventListener("scroll", moved);
    window.addEventListener("scroll", moved);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      viewport.removeEventListener("resize", resized);
      view?.removeEventListener("scroll", moved);
      window.removeEventListener("scroll", moved);
    };
  }, [exercise]);
  useLayoutEffect(() => {
    if (notice || checkOnKey.current) position();
  }, [state, notice]);

  return <section ref={exercise} className="ogura-typing">
    <p id={instruction} className="text-sm font-bold">
      {target}をローマ字で打ちます。<span className="inline-block">空白・句読点は不要です。</span>
    </p>
    <div className="typing-line prompt-roman" data-miss={!!notice}>
      <div id={guide}><Guide state={state} showModel={round.usedModel} /></div>
      <TypingInput {...inputProps} aria-describedby={instruction + " " + guide} />
    </div>
    <p role="status" className="min-h-7 font-bold text-shu">{notice}</p>
  </section>;
}
