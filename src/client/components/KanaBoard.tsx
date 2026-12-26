import { type RefObject, useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import type { GuideKey, Stroke } from "../../shared/kana-layout";
import { attachKanaInput, type KanaStart } from "../lib/kana-input";
import { strokeId, strokeName } from "../lib/kana-keys";

export interface KanaBoard {
  ref: RefObject<HTMLDivElement | null>;
  hintId: string;
  nextKey?: GuideKey;
  unsupported: boolean;
}

export function kanaBoardProps(board?: KanaBoard) {
  if (!board) return;
  return {
    ref: board.ref, role: "group", "aria-label": "かな入力の練習盤", "data-kana-board": "",
    "aria-describedby": board.nextKey ? board.hintId : undefined,
  };
}

export function KanaHint({ board, imeWarning }: { board: KanaBoard; imeWarning: boolean }) {
  const key = board.nextKey;
  const name = key?.label === "゛" ? "濁点" : key?.label === "゜" ? "半濁点" : "次のキー";
  return <div className="kana-hint">
    <span className="kana-return">練習盤をクリックするか、Tab キーで戻ってください</span>
    <span role="status" className="text-shu">
      {imeWarning && "IMEをオフにしてください。"}
      {board.unsupported && "このキーは使えません。"}
    </span>
    {/* Describe the current key on focus. Keep live warnings separate from rapid keystrokes. */}
    {key && <span id={board.hintId}>{name}　<b>{strokeName(strokeId(key))}</b></span>}
  </div>;
}

type Clock = { eventMs: number; nowMs: number };

// One binding for the whole round, including the countdown or first-key
// wait. Settings and timer renders must not reset composition or deadlines.
export function useKanaBoard(
  active: boolean, onStroke: (stroke: Stroke, clock: Clock) => void, onIme: () => void,
  onEscape: (beforeStart: boolean) => void, onInputBreak?: () => void,
) {
  const hintId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const start = useRef<KanaStart | null>(null);
  const binding = useRef<ReturnType<typeof attachKanaInput> | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const stroke = useEffectEvent((key: Stroke, timing: Clock) => {
    setUnsupported(false);
    onStroke(key, timing);
  });
  const onUnsupported = useEffectEvent(() => {
    // No miss, but the adjacent strokes no longer measure a direct transition.
    onInputBreak?.();
    setUnsupported(true);
  });
  const ime = useEffectEvent(onIme);
  const escape = useEffectEvent(onEscape);
  useLayoutEffect(() => {
    if (!active || !ref.current || !start.current) return;
    setUnsupported(false);
    const input = attachKanaInput(ref.current, {
      start: start.current, onStroke: stroke, onIme: ime, onEscape: escape,
      onUnsupported,
    });
    binding.current = input;
    // Warnings, shifted keys and a longer next word can add lines at
    // high zoom. Measure on resize, not on every keystroke or clock tick.
    const node = ref.current;
    const viewport = window.visualViewport ?? window;
    const reveal = () => {
      if (document.activeElement !== node) return;
      const hint = node.querySelector(".kana-hint");
      if (!hint?.querySelector("b")) return;
      const view = window.visualViewport;
      if (view && view.scale !== 1) return;
      const bounds = hint.getBoundingClientRect();
      const top = view ? Math.max(0, view.pageTop - window.scrollY) : 0;
      if (bounds.top < top || bounds.bottom > top + (view?.height ?? window.innerHeight)) {
        hint.scrollIntoView?.({ block: "nearest", behavior: "instant" });
      }
    };
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(reveal) : undefined;
    observer?.observe(node);
    const hint = node.querySelector(".kana-hint");
    if (hint) observer?.observe(hint);
    node.addEventListener("focus", reveal);
    viewport.addEventListener("resize", reveal);
    if (node.classList.contains("demo-prompt")) reveal();
    return () => {
      observer?.disconnect();
      node.removeEventListener("focus", reveal);
      viewport.removeEventListener("resize", reveal);
      binding.current = null;
      input.detach();
    };
  }, [active]);
  return { ref, start, binding, unsupported, hintId };
}
