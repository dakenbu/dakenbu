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

type Placement = { checkOnKey: boolean; notice?: { center: number; height: number; scrollY: number } };

// A wrapped guide can be taller than the space above the keyboard.
function revealInput(board: HTMLElement, input: HTMLInputElement, previous?: Placement): Placement {
  const view = window.visualViewport;
  const scrollY = window.scrollY;
  const offset = view ? Math.max(0, view.pageTop - scrollY) : 0;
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
  const center = notice ? notice.top + notice.height / 2 : 0;
  const noticeAt = (delta: number, keepClipped = false) =>
    notice && (keepClipped || (notice.top - delta >= top && notice.bottom - delta <= bottom))
      ? { center: center - delta, height: notice.height, scrollY: scrollY + delta } : undefined;
  if (previous) {
    const last = previous.notice;
    if (!notice || !last) return previous;
    // Allow for scroll anchoring and changes in font metrics, but respect a manual scroll.
    if (scrollY !== last.scrollY && Math.abs(center - last.center) > Math.abs(notice.height - last.height) + 2) return previous;
    if (notice.top >= top && notice.bottom <= bottom) return { ...previous, notice: noticeAt(0) };
  }
  if (!box.height || bottom <= top || (box.top >= top && (notice ?? box).bottom <= bottom)) {
    return { checkOnKey: false, notice: noticeAt(0) };
  }

  const cursor = board.querySelector(".prompt-cursor")?.getBoundingClientRect();
  const typed = lastLine(board, ".prompt-done");
  const kana = lastLine(board, ".ogura-reading > span");
  let { top: first, bottom: last } = cursor ?? typed ?? notice ?? box;
  // While recalling the answer, keep the notice with the last correct letters before adding kana.
  const parts = !cursor && notice ? [notice, kana] : [typed, kana, notice, !cursor && box];
  for (const part of parts) {
    if (!part) continue;
    const start = Math.min(first, part.top);
    const end = Math.max(last, part.bottom);
    if (end - start <= bottom - top) {
      first = start;
      last = end;
    } else if (part === notice) break;
  }
  const delta = first < top ? Math.floor(first - top) : last > bottom ? Math.ceil(last - bottom) : 0;
  // A clipped notice may fit beside the last correct letters once the font loads.
  const placed = noticeAt(delta, !cursor && !!typed);
  if (previous && !placed) return previous;
  if (delta) window.scrollBy({ top: delta, behavior: "instant" });
  // The cursor can move to another line without resizing the model.
  const checkOnKey = !!cursor && (box.top - delta < top || box.bottom - delta > bottom);
  return { checkOnKey, notice: placed };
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
  const { exercise, field, inputProps, compact } = useTypingInput({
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

  const placement = useRef<Placement>({ checkOnKey: false });
  const position = useEffectEvent((noticeResize = false) => {
    if (noticeResize && !notice) return;
    const input = field.current;
    if (!input || !exercise.current || document.hidden || document.activeElement !== input) return;
    placement.current = revealInput(exercise.current, input, noticeResize ? placement.current : undefined);
  });

  // Observe wrapping instead of measuring on every correct key. Scrolling
  // to read the poem only marks the position for the next keystroke.
  useLayoutEffect(() => {
    if (!exercise.current || typeof ResizeObserver === "undefined") return;
    const status = exercise.current.querySelector('[role="status"]')!;
    const input = field.current!;
    const observer = new ResizeObserver(entries => {
      // A wrapping notice can resize its parent without changing the input itself.
      position(entries.some(entry => entry.target === status) && !entries.some(entry => entry.target === input));
    });
    observer.observe(exercise.current);
    observer.observe(input);
    // fit-content tracks the font's width, normal line height tracks it when the width is capped.
    observer.observe(status);
    const moved = () => {
      // Don't undo our own scroll when the next correct key clears the notice.
      const last = placement.current.notice;
      if (!last || window.scrollY !== last.scrollY) placement.current.checkOnKey = true;
    };
    const view = window.visualViewport;
    const viewport = view ?? window;
    let frame = 0;
    const resized = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => position()); // after useTypingInput positions the field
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
  }, [exercise, field]);
  const wasCompact = useRef(compact);
  useLayoutEffect(() => {
    // The shared layout effect may have just centered the input over the keyboard.
    if (wasCompact.current !== compact || notice || placement.current.checkOnKey) position();
    wasCompact.current = compact;
  }, [state, notice, compact]);

  return <section ref={exercise} className="ogura-typing">
    <p id={instruction} className="text-sm font-bold">
      {target}をローマ字で打ちます。<span className="inline-block">空白・句読点は不要です。</span>
    </p>
    <div className="typing-line prompt-roman" data-miss={!!notice}>
      <div id={guide}><Guide state={state} showModel={round.usedModel} /></div>
      <TypingInput {...inputProps} aria-describedby={instruction + " " + guide} />
    </div>
    <p role="status" style={{ width: "fit-content", lineHeight: "normal" }} className="min-h-7 font-bold text-shu">{notice}</p>
  </section>;
}
