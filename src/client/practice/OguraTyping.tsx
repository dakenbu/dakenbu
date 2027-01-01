import { memo, useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyInputResult, TypingDisplayState } from "../../shared/typing-engine";
import { kanaBoardProps, KanaHint, useKanaBoard } from "../components/KanaBoard";
import { RomajiGuide, TypingInput } from "../components/TypingInput";
import { keyCodeForSound, useTypingInput } from "../components/useTypingInput";
import { hasOpenDialog } from "../lib/kana-input";
import { strokeId } from "../lib/kana-keys";
import { soundEngine } from "../lib/sound";
import { authorReadings, memoryMode, promptFor, type Answer, type Round } from "./classics";
import type { OguraPlayer } from "./ogura-audio";
import { createOguraKana, createOguraTyping, createPhraseGuide, oguraGuide } from "./ogura-typing";
import "../components/typing-exercise.css";

export const OguraPaper = memo(function OguraPaper({ round, vertical, current, currentId }: {
  round: Round; vertical: boolean; current?: number; currentId?: string;
}) {
  const paper = useRef<HTMLDivElement>(null);
  const { segments } = promptFor(round);
  const showAuthor = round.mode === "author" && round.usedModel && round.status === "playing";

  useLayoutEffect(() => {
    const box = paper.current;
    if (!vertical || current === undefined || !box) return;
    const phrase = box.querySelector('[aria-current="step"]')!;
    // Only scroll the paper. Moving the page here would displace the input.
    const follow = () => {
      if (box.scrollWidth <= box.clientWidth) return;
      const left = box.getBoundingClientRect().left + box.clientLeft;
      const right = left + box.clientWidth;
      const inset = parseFloat(getComputedStyle(box).paddingLeft);
      const rect = phrase.getBoundingClientRect();
      if (rect.left < left + inset) box.scrollLeft += Math.floor(rect.left - left - inset);
      else if (rect.right > right - inset) box.scrollLeft += Math.ceil(rect.right - right + inset);
    };
    follow();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(follow);
    observer.observe(box);
    observer.observe(phrase);
    return () => observer.disconnect();
  }, [current, vertical]);

  return <div ref={paper} className="classic-paper" data-vertical={vertical}>
    <div className="classic-lines">
      {showAuthor && <p><span>{round.item.author}</span>
        <span className="classic-reading">{authorReadings(round.item).join("／")}</span></p>}
      {segments.map(({ text, reading }, i) => <p key={i}
        id={i === current ? currentId : undefined}
        aria-current={i === current ? "step" : undefined}
        className={current !== undefined && i < current ? "text-ink-muted" : undefined}>
        <span>{text}</span><span className="classic-reading">{reading}</span>
      </p>)}
    </div>
  </div>;
});

function Guide({ state, showModel }: { state: TypingDisplayState; showModel: boolean }) {
  const { typed, confirmed, remaining, reading } = oguraGuide(state, showModel);
  return <>
    <div className="ogura-reading"><span className="text-pine">{confirmed}</span>{reading}</div>
    <RomajiGuide typed={typed} remaining={remaining} showCursor={!state.isCompleted} />
  </>;
}

function lastLine(board: HTMLElement, selector: string) {
  const span = board.querySelector(selector);
  if (!span?.textContent) return;
  const lines = span.getClientRects();
  return lines[lines.length - 1];
}

type Placement = { checkOnKey: boolean; notice?: { center: number; height: number; scrollY: number } };

// Keep the space made for loading through the first resize observation and
// subsequent keystrokes, even after the message has disappeared.
const loadingFit = new WeakMap<HTMLElement, { current: Element; height: number; width: number; vertical?: string }>();

function fitPaperHeight(paper: HTMLElement, current: Element, height: number, lower: HTMLElement | { shrink: number }) {
  const frame = paper.getBoundingClientRect();
  const phrase = current.getBoundingClientRect();
  const vertical = paper.dataset.vertical;
  if ("shrink" in lower) {
    const limit = frame.height - lower.shrink;
    // Only borrow space below the current phrase. Never scroll it out of the paper.
    if (phrase.top < frame.top || phrase.bottom > frame.top + limit) return false;
    paper.style.maxHeight = `${limit}px`;
    loadingFit.set(paper, { current, height, width: frame.width, vertical });
    return true;
  }
  // Reserve the whole guide and any wrapped notice, including the gap below the paper.
  const room = height - (lower.getBoundingClientRect().bottom - frame.bottom);
  const fit = loadingFit.get(paper);
  if (fit) {
    if (fit.current === current && fit.height === height && fit.width === frame.width && fit.vertical === vertical &&
        frame.bottom - phrase.top <= room) return;
    loadingFit.delete(paper);
  }
  // Compare in the unscrolled poem's coordinates. scrollHeight rounds to whole pixels.
  const start = phrase.top - frame.top + paper.scrollTop;
  if (paper.scrollHeight > Math.round(start + room)) {
    const limit = Math.max(Math.ceil(phrase.height), Math.floor(room));
    paper.style.maxHeight = `${limit}px`;
    if (start < paper.scrollTop) paper.scrollTop = Math.floor(start);
    else if (start + phrase.height > paper.scrollTop + limit) paper.scrollTop = Math.ceil(start + phrase.height - limit);
    return;
  }
  if (paper.style.maxHeight) {
    paper.style.maxHeight = "";
    paper.scrollTop = 0;
  }
}

function loadingLine(element: Element) {
  return element.closest(".classic-sheet")?.querySelector(".ogura-loading");
}

export function loadingArea(header: Element | null | undefined) {
  const view = window.visualViewport;
  const offset = view?.offsetTop ?? 0;
  const top = Math.max(offset, header?.getBoundingClientRect().bottom ?? 0);
  const bottom = offset + (view?.height ?? window.innerHeight);
  return { top, bottom, width: view?.width ?? window.innerWidth };
}

// The sticky header may finish shrinking after the viewport resize. Its
// height can change without resizing the input or its guide.
function watchLoadingHeader(input: HTMLElement, observer: ResizeObserver, line = loadingLine(input)) {
  const header = input.closest("main")?.previousElementSibling;
  if (!line || !header) return;
  let placed: { index: number; area: ReturnType<typeof loadingArea>; events: AbortController } | undefined;

  function clear() {
    placed?.events.abort();
    placed = undefined;
  }
  // The sibling loading line can appear or disappear without a change of phrase.
  const sync = (index: number | undefined) => {
    const active = line.textContent ? index : undefined;
    if (placed?.index === active) return;
    clear();
    if (active === undefined || document.hidden || document.activeElement !== input) return;
    const events = new AbortController();
    placed = { index: active, area: loadingArea(header), events };
    observer.observe(header);
    // As in watchLoading, a gesture takes precedence over automatic placement.
    // Keep the aborted entry until this load or phrase ends.
    const release = () => events.abort();
    events.signal.addEventListener("abort", () => observer.unobserve(header));
    const options = { capture: true, passive: true, signal: events.signal };
    for (const event of ["wheel", "touchstart", "pointerdown", "blur", "pagehide", "visibilitychange"]) {
      window.addEventListener(event, release, options);
    }
    window.addEventListener("keydown", event => {
      if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) release();
    }, options);
  };
  const changed = () => {
    if (!placed || placed.events.signal.aborted || !line.textContent ||
        document.hidden || document.activeElement !== input) return false;
    const { top, bottom } = loadingArea(header);
    return placed.area.top !== top || placed.area.bottom !== bottom;
  };
  function remember() {
    if (placed && !placed.events.signal.aborted) placed.area = loadingArea(header);
  }
  return { header, sync, changed, remember, clear };
}

export function revealLoading(first: Element, line = loadingLine(first)) {
  if (!line?.textContent) return;
  const { top, bottom } = loadingArea(line.closest("main")?.previousElementSibling);
  // The notice follows the input but can sit on either side of Stop.
  const anchor = first.getBoundingClientRect();
  const notice = line.getBoundingClientRect();
  let min = Math.ceil(Math.max(anchor.bottom, notice.bottom) - bottom);
  let max = Math.floor(Math.min(anchor.top, notice.top) - top);
  if (min > max && first instanceof HTMLButtonElement) {
    // In a very short result, keep Stop operable even without the notice.
    min = Math.ceil(anchor.bottom - bottom);
    max = Math.floor(anchor.top - top);
  } else if (min > 0 && min > max) {
    // Keep the board's cursor placement if the whole input cannot fit.
    const paper = first.closest<HTMLElement>(".classic-paper");
    if (!paper || !fitPaperHeight(paper, first, bottom - top, { shrink: min - max })) return;
    min = Math.ceil(line.getBoundingClientRect().bottom - bottom);
    max = Math.floor(first.getBoundingClientRect().top - top);
  }
  if (min > max) return;
  // Include Listen/Stop below the notice only when the current phrase
  // and the input still fit. Never shorten the paper to fit the button.
  const control = line.parentElement?.querySelector("[data-listening]");
  if (control && first.matches('[aria-current="step"]')) {
    const withControl = Math.ceil(control.getBoundingClientRect().bottom - bottom);
    if (withControl <= max) min = Math.max(min, withControl);
  }
  const delta = Math.max(min, Math.min(0, max));
  if (delta) window.scrollBy({ top: delta, behavior: "instant" });
}

// A wrapped guide can be taller than the space above the keyboard.
function revealInput(board: HTMLElement, input: HTMLElement, current: HTMLElement | null | undefined,
  fitPaper: boolean, previous?: Placement): Placement {
  const view = window.visualViewport;
  const height = view?.height ?? window.innerHeight;
  const paper = current?.closest<HTMLElement>(".classic-paper");
  // Decide stickiness from the viewport alone, then measure the space below the header.
  const compactHeight = 280;
  const releaseHeader = !!paper && height < compactHeight;
  if (releaseHeader) paper.dataset.compact = "viewport";
  else if (paper?.dataset.compact === "viewport") paper.dataset.compact = "";
  const scrollY = window.scrollY;
  const offset = view ? Math.max(0, view.pageTop - scrollY) : 0;
  const headerBottom = releaseHeader ? 0 : board.closest("main")?.previousElementSibling?.getBoundingClientRect().bottom ?? 0;
  const top = Math.max(offset, headerBottom);
  const bottom = offset + height;
  const status = board.querySelector('[role="status"]');
  // The keyboard may resize only the visual viewport. Fit the poem before measuring either row.
  if (paper && current) {
    paper.toggleAttribute("data-compact", bottom - top < compactHeight);
    paper.style.setProperty("--ogura-height", `${bottom - top}px`);
    if (fitPaper) fitPaperHeight(paper, current, bottom - top, status?.textContent ? board : input);
  }
  const phrase = current?.getBoundingClientRect();
  const box = input.getBoundingClientRect();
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
  if (!box.height || bottom <= top || ((phrase ?? box).top >= top && Math.max(box.bottom, notice?.bottom ?? 0) <= bottom)) {
    return { checkOnKey: false, notice: noticeAt(0) };
  }

  const cursor = board.querySelector(".prompt-cursor")?.getBoundingClientRect();
  const typed = lastLine(board, ".prompt-done");
  const kana = lastLine(board, ".ogura-reading > span");
  let { top: first, bottom: last } = cursor ?? typed ?? notice ?? box;
  // While recalling the answer, keep the notice with the last correct letters before adding kana.
  // Include the current phrase when it fits above the whole input.
  const parts = !cursor && notice ? [notice, kana] : [typed, kana, notice, (!cursor || phrase) && box, phrase];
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

interface TypingProps {
  round: Round;
  player?: OguraPlayer;
  vertical: boolean;
  complete: (answer: Answer) => void;
  close: () => void;
}

function useOguraPhrase(player: OguraPlayer | undefined, index: number | undefined) {
  useLayoutEffect(() => {
    if (index !== undefined) player?.move(index);
  }, [player, index]);
}

function playKey(code: string, key: string, result: KeyInputResult) {
  const sound = !result.accepted ? "miss" : result.wordCompleted ? "clear" : "hit";
  soundEngine.press(code, key, sound);
}

// One engine per attempt. Revealing the model, changing writing direction
// and receiving another tab's progress all leave this component mounted.
export function OguraTyping(props: TypingProps) {
  return props.round.method === "kana" ? <KanaTyping {...props} /> : <RomanTyping {...props} />;
}

// Recall exercises have a clue on the paper but no current phrase.
function revealKanaStart(board: HTMLElement) {
  const sheet = board.closest(".classic-sheet");
  const box = board.getBoundingClientRect();
  if (!sheet || !box.height) return false;
  const { top, bottom } = loadingArea(board.closest("main")?.previousElementSibling);
  for (const selector of ["h3", ".classic-paper"]) {
    const start = sheet.querySelector(selector)?.getBoundingClientRect().top;
    if (start === undefined || box.bottom - start > bottom - top) continue;
    const delta = start < top ? Math.floor(start - top) : box.bottom > bottom ? Math.ceil(box.bottom - bottom) : 0;
    if (delta) window.scrollBy({ top: delta, behavior: "instant" });
    return true;
  }
  return false;
}

function KanaTyping({ round, vertical, complete, close, player }: TypingProps) {
  const [{ engine, guide }] = useState(() => createOguraKana(round));
  const [state, setState] = useState(engine.display);
  const [notice, setNotice] = useState<"miss" | "ime">();
  const { index, typed, remaining, nextKey } = guide(state, round.usedModel);
  useOguraPhrase(player, index);
  const prompt = useId();
  const initialPlacement = useRef(true);
  const checkOnKey = useRef(false);
  const loading = useRef<ReturnType<typeof watchLoadingHeader>>(undefined);

  // Choosing a poem starts play on mount. Set the clock before useKanaBoard binds.
  useLayoutEffect(() => {
    start.current = { mode: "untimed", startMs: performance.now() };
  }, []);
  const { ref, start, hintId, unsupported } = useKanaBoard(true, stroke => {
    const result = engine.input(stroke);
    if (!result) return;
    playKey(stroke.code, strokeId(stroke), result);
    // Repeating the same miss won't trigger a render.
    if (!result.accepted) return notice === "miss" ? followKey() : setNotice("miss");
    const display = engine.display();
    if (result.wordCompleted) return complete({ isCompleted: true, kana: display.reading });
    setNotice(undefined);
    setState(display);
  }, () => setNotice("ime"), close, () => setNotice(undefined));
  const board = { ref, hintId, unsupported, nextKey };

  useLayoutEffect(() => {
    if (hasOpenDialog(document)) return;
    ref.current?.focus({ preventScroll: true });
    if (!initialPlacement.current) ref.current?.scrollIntoView?.({ block: "nearest", behavior: "instant" });
  }, [ref, round.usedModel, vertical]);

  const followKey = useEffectEvent((resized = false) => {
    const node = ref.current;
    if ((!resized && !checkOnKey.current) || !node || document.hidden || document.activeElement !== node) return;
    const { top, bottom } = loadingArea(node.closest("main")?.previousElementSibling);
    const box = node.getBoundingClientRect();
    // Only a board taller than the viewport can advance out of view without resizing.
    checkOnKey.current = box.height > bottom - top;
    let target: Pick<DOMRect, "top" | "bottom"> | undefined = box;
    if (checkOnKey.current) {
      target = node.querySelector(".prompt-cursor")?.getBoundingClientRect() ?? lastLine(node, ".prompt-done");
      // Keep the current line first, then visible warnings and the key hint if they fit.
      for (const selector of ['[aria-live]:not(:empty)', '[role="status"]:not(:empty)', ".kana-hint [id]"]) {
        const part = node.querySelector(selector)?.getBoundingClientRect();
        if (!part?.height) continue;
        if (!target) target = part;
        const first = Math.min(target.top, part.top);
        const last = Math.max(target.bottom, part.bottom);
        if (last - first > bottom - top) break;
        target = { top: first, bottom: last };
      }
    }
    if (!target || target.top === target.bottom) return;
    const delta = target.top < top ? Math.floor(target.top - top) : target.bottom > bottom ? Math.ceil(target.bottom - bottom) : 0;
    if (delta) window.scrollBy({ top: delta, behavior: "instant" });
  });
  useLayoutEffect(() => { followKey(); }, [state, notice, unsupported]);

  useLayoutEffect(() => {
    const node = ref.current!;
    const position = () => {
      if (document.hidden || document.activeElement !== node) return;
      const current = document.getElementById(prompt);
      if (initialPlacement.current) {
        initialPlacement.current = false;
        if (revealKanaStart(node)) return current;
      }
      if (!current) return followKey(true);
      checkOnKey.current = revealInput(node, node, current, true).checkOnKey;
      return current;
    };
    const placePaper = () => {
      const current = position();
      if (current) {
        loading.current?.remember();
        revealLoading(current);
      }
    };
    placePaper();
    const hint = node.querySelector(".kana-hint")!;
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(entries => {
      if (loading.current?.changed()) return placePaper();
      // The shared kana board can scroll to a resized key hint independently.
      if (entries.some(entry => entry.target === node)) position();
      else if (entries.some(entry => entry.target === hint)) followKey(true);
    }) : undefined;
    observer?.observe(node);
    observer?.observe(hint);
    if (observer && index !== undefined) loading.current = watchLoadingHeader(node, observer);
    // Let the reader scroll freely until the next stroke.
    const moved = () => { checkOnKey.current = true; };
    const view = window.visualViewport;
    const viewport = view ?? window;
    window.addEventListener("scroll", moved);
    view?.addEventListener("scroll", moved);
    viewport.addEventListener("resize", placePaper);
    node.addEventListener("focus", position);
    return () => {
      loading.current?.clear();
      loading.current = undefined;
      observer?.disconnect();
      window.removeEventListener("scroll", moved);
      view?.removeEventListener("scroll", moved);
      viewport.removeEventListener("resize", placePaper);
      node.removeEventListener("focus", position);
    };
  }, [ref, prompt, index, round.usedModel, vertical]);
  useLayoutEffect(() => loading.current?.sync(index));

  return <>
    <OguraPaper round={round} vertical={vertical} current={index} currentId={prompt} />
    <section className="ogura-typing ogura-kana">
      {index === undefined && <p className="text-sm font-bold">
        {round.mode === "author" ? "肩書を含む作者名" : "下の句"}をかなで打ちます。<span className="inline-block">空白・句読点は不要です。</span>
      </p>}
      <div {...kanaBoardProps(board)}>
        <div className="typing-line prompt-roman" data-miss={notice === "miss"}>
          <RomajiGuide typed={typed} remaining={remaining} />
        </div>
        <div className="flex flex-wrap items-baseline justify-center">
          <KanaHint board={board} imeWarning={notice === "ime"} />
          <span aria-live="polite" className="font-bold text-shu">{notice === "miss" && "ミス！ もう一度"}</span>
        </div>
      </div>
    </section>
  </>;
}

function RomanTyping({ round, vertical, complete, close, player }: TypingProps) {
  const [{ word, engine }] = useState(() => createOguraTyping(round));
  const [phraseGuide] = useState(() => memoryMode(round.mode) ? undefined : createPhraseGuide(round.item.segments));
  function snapshot() {
    const state = engine.getDisplayState();
    return { state, phrase: phraseGuide?.(state) };
  }
  const [{ state, phrase }, setView] = useState(snapshot);
  useOguraPhrase(player, phrase?.index);
  const [notice, setNotice] = useState("");
  const prompt = useId();
  const guide = useId();
  const target = round.mode === "author" ? "肩書を含む作者名" : "下の句";

  // An IME can deliver several letters together. Only a unique, still-held
  // key can pair a letter's sound with the physical keyup in Classics.
  const heldKeys = useRef(new Map<string, string>());
  useLayoutEffect(() => {
    const keys = heldKeys.current;
    const forget = (event: KeyboardEvent) => keys.delete(event.code);
    const clear = () => keys.clear();
    window.addEventListener("keyup", forget);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keyup", forget);
      window.removeEventListener("blur", clear);
      clear();
    };
  }, []);

  function imeSoundCode(key: string) {
    const matches = [...heldKeys.current].filter(([, letter]) => letter === key);
    return matches.length === 1 ? matches[0][0] : keyCodeForSound(key);
  }

  function judge(letters: string, code?: string) {
    if (document.hidden || document.activeElement !== field.current || engine.isCompleted()) return;
    let missed = false;
    let view;
    for (const key of letters) {
      const result = engine.inputKey(key);
      playKey(code ?? imeSoundCode(key), key, result);
      if (!result.accepted) {
        missed = true;
        continue;
      }
      if (result.wordCompleted) {
        const answer = engine.getDisplayState();
        complete(missed ? { ...answer, missedOnFinish: true } : answer);
        return;
      }
      // A single IME update can cross a phrase boundary.
      view = snapshot();
    }
    setNotice(missed ? "ミス！ もう一度" : "");
    if (view) setView(view);
  }

  // Use the same composition and held-key handling as overtime, without
  // starting a timed game. Only the focused input receives keystrokes.
  const { exercise, field, inputProps, focused, compact } = useTypingInput({
    phase: "playing", mode: "ordered", word, onStart: () => {}, onAbort: close,
    onIme: () => setNotice("半角英字に切り替えてください"),
    onType(key, code, _time, source) {
      if (source !== "repeat") judge(key, source === "composition" ? undefined : code);
    },
  }, true, { liveComposition: { hidePreedit: memoryMode(round.mode), onLetters: judge } });

  // Only explicit changes to the prompt return focus. In particular, never
  // move it back from a link or a button just because progress refreshed.
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.scrollIntoView?.({ block: "nearest", behavior: "instant" });
  }, [field, round.usedModel, vertical]);

  const placement = useRef<Placement>({ checkOnKey: false });
  const loading = useRef<ReturnType<typeof watchLoadingHeader>>(undefined);
  const position = useEffectEvent((reason?: "paper" | "guide" | "noticeResize") => {
    if (reason === "noticeResize" && !notice) return;
    const input = field.current;
    if (!input || !exercise.current || document.hidden || document.activeElement !== input) return;
    const current = phrase && document.getElementById(prompt);
    placement.current = revealInput(exercise.current, input, current, reason === "paper" || reason === "guide",
      reason === "noticeResize" ? placement.current : undefined);
    if (reason === "paper" && current) {
      loading.current?.remember();
      revealLoading(current);
    }
  });

  // Observe wrapping instead of measuring on every correct key. Scrolling
  // to read the poem only marks the position for the next keystroke.
  useLayoutEffect(() => {
    if (!exercise.current || typeof ResizeObserver === "undefined") return;
    const status = exercise.current.querySelector('[role="status"]')!;
    const input = field.current!;
    const line = phraseGuide && loadingLine(input);
    const observer = new ResizeObserver(entries => {
      if (loading.current?.changed()) return position("paper");
      if (entries.every(entry => entry.target === loading.current?.header)) return;
      // An alternate spelling can wrap the guide within the same phrase.
      if (entries.some(entry => entry.target === input)) return position("guide");
      // A wrapping notice can resize its parent without changing the input itself.
      position(entries.some(entry => entry.target === status) ? "noticeResize" : undefined);
    });
    observer.observe(exercise.current);
    observer.observe(input);
    // fit-content tracks the font's width, normal line height tracks it when the width is capped.
    observer.observe(status);
    if (line) loading.current = watchLoadingHeader(input, observer, line);
    const moved = () => {
      // Let the reader scroll away during preparation without pulling them
      // back on the next ordinary key. A tall guide still tracks its cursor.
      if (line?.textContent) return;
      // Don't undo our own scroll when the next correct key clears the notice.
      const last = placement.current.notice;
      if (!last || window.scrollY !== last.scrollY) placement.current.checkOnKey = true;
    };
    const view = window.visualViewport;
    const viewport = view ?? window;
    let frame = 0;
    const resized = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => position("paper")); // after useTypingInput positions the field
    };
    viewport.addEventListener("resize", resized);
    view?.addEventListener("scroll", moved);
    window.addEventListener("scroll", moved);
    return () => {
      loading.current?.clear();
      loading.current = undefined;
      observer.disconnect();
      cancelAnimationFrame(frame);
      viewport.removeEventListener("resize", resized);
      view?.removeEventListener("scroll", moved);
      window.removeEventListener("scroll", moved);
    };
  }, [exercise, field, phraseGuide]);

  // Refit the input on refocus, but only a new phrase should bring the
  // loading line back after the reader moved away.
  const index = phrase?.index;
  useLayoutEffect(() => loading.current?.sync(index));
  const paperVertical = phrase && vertical;
  const paperNotice = phrase && notice;
  const lastLayout = useRef<{
    index?: number; focused: boolean; paperVertical?: boolean; paperNotice?: string; compact: boolean;
  }>({ compact, focused: false });
  useLayoutEffect(() => {
    const last = lastLayout.current;
    // The shared layout effect may have just centered the input over the keyboard.
    if (focused && index !== undefined &&
        (!last.focused || last.index !== index || last.paperVertical !== paperVertical || last.paperNotice !== paperNotice)) {
      position(last.index !== index ? "paper" : "guide");
    } else if (last.compact !== compact || (notice && !paperNotice) || placement.current.checkOnKey) {
      position();
    }
    lastLayout.current = { index: focused ? index : last.index, focused, paperVertical, paperNotice, compact };
  }, [state, notice, compact, focused, index, paperVertical, paperNotice]);

  return <>
    <OguraPaper round={round} vertical={vertical} current={phrase?.index} currentId={prompt} />
    <section ref={exercise} className="ogura-typing">
      {!phrase && <p id={prompt} className="text-sm font-bold">
        {target}をローマ字で打ちます。<span className="inline-block">空白・句読点は不要です。</span>
      </p>}
      <div className="typing-line prompt-roman" data-miss={!!notice}>
        <div id={guide}>{phrase
          ? <RomajiGuide typed={phrase.typed} remaining={phrase.remaining} />
          : <Guide state={state} showModel={round.usedModel} />}</div>
        <TypingInput {...inputProps} aria-describedby={prompt + " " + guide}
          onKeyDownCapture={({ code, key }) => {
            if (!code || code === "Unidentified") return;
            if (/^[ -~]$/.test(key)) heldKeys.current.set(code, key.toLowerCase());
            else heldKeys.current.delete(code);
          }}
          onBlurCapture={() => heldKeys.current.clear()} />
      </div>
      <p role="status" style={{ width: "fit-content", lineHeight: "normal" }} className="min-h-7 font-bold text-shu">{notice}</p>
    </section>
  </>;
}
