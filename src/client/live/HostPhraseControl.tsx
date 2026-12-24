import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Eye, EyeOff } from "lucide-react";
import type { HostPhrase } from "./host-phrase";

export function HostPhraseControl({ phrase, reserve }: { phrase: HostPhrase; reserve: boolean }) {
  const stage = useSyncExternalStore(phrase.subscribe, phrase.snapshot);
  const waiting = stage === "waiting";
  const shown = stage === "shown";
  const toggle = useRef<HTMLButtonElement>(null);
  const word = useRef<HTMLElement | null>(null);
  const attach = useCallback((node: HTMLElement | null) => {
    word.current = node;
    phrase.attach(node);
  }, [phrase]);
  const [scrollable, setScrollable] = useState(false);
  const press = useRef<{ operation: number; button: HTMLButtonElement; pointer?: number } | null>(null);
  const available = !reserve && stage !== "none" && stage !== "legacy";
  const disabled = stage === "blocked" || stage === "cooldown";
  // A paint can precede delayed timers, including on return from sleep.
  useLayoutEffect(() => { phrase.tick(); });
  // Overlay scrollbars can be invisible. Mark only overflowing text as a
  // keyboard stop, and let the host know there's more to read.
  useLayoutEffect(() => {
    const node = word.current;
    if (!shown || !node) {
      if (node && document.activeElement === node && document.hasFocus() && !document.hidden) {
        toggle.current?.focus({ preventScroll: true });
      }
      setScrollable(false);
      return;
    }
    const measure = () => setScrollable(node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight);
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : undefined;
    observer?.observe(node);
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer?.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [shown]);
  useLayoutEffect(() => {
    if (!waiting && !shown) return;
    let frame = requestAnimationFrame(check);
    function check() {
      frame = requestAnimationFrame(check);
      phrase.tick();
    }
    return () => cancelAnimationFrame(frame);
  }, [phrase, waiting, shown]);
  // A press released outside the button produces no click. Don't let it
  // consume the next independent activation from assistive technology.
  useLayoutEffect(() => {
    if (!available) return;
    const released = (event: PointerEvent) => {
      const held = press.current;
      if (held && held.pointer === event.pointerId &&
          (event.type === "pointercancel" || !event.composedPath().includes(held.button))) press.current = null;
    };
    window.addEventListener("pointerup", released, true);
    window.addEventListener("pointercancel", released, true);
    return () => {
      press.current = null;
      window.removeEventListener("pointerup", released, true);
      window.removeEventListener("pointercancel", released, true);
    };
  }, [available]);
  const Icon = shown ? EyeOff : Eye;
  // Preserve the space above the board during countdown. Never reserve it
  // by leaving a hidden copy of the word (or a focusable button) in the DOM.
  if (reserve || stage === "none") return <section className="live-host-phrase" aria-hidden />;
  if (stage === "legacy") return <section className="live-host-phrase">
    <p className="col-span-full text-sm text-ink-muted">このルームでは合言葉を再表示できません。</p>
  </section>;
  return <section className="live-host-phrase">
    <button type="button" ref={toggle} className="btn-keycap-light min-h-11 w-full justify-center text-sm font-bold aria-disabled:opacity-60"
      aria-describedby={!shown && !waiting ? "live-phrase-note" : undefined} aria-disabled={disabled}
      onPointerDown={event => {
        if (event.button !== 0) return;
        press.current = { operation: phrase.currentOperation(), button: event.currentTarget, pointer: event.pointerId };
      }}
      onBlur={() => { if (press.current?.pointer === undefined) press.current = null; }}
      onKeyDown={event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        if (event.repeat) event.preventDefault();
        else press.current = { operation: phrase.currentOperation(), button: event.currentTarget };
      }}
      onClick={() => {
        const operation = press.current?.operation;
        press.current = null;
        if (!disabled && phrase.snapshot() === stage) phrase.act(operation);
      }}>
      <Icon size={16} aria-hidden />
      {shown ? "隠す" : waiting ? "取り消す" : "合言葉を表示"}
    </button>
    <div className="min-w-0">
      <div role="status" className="text-xs leading-4 text-ink-muted sm:leading-5">
        {shown ? <span className="sr-only">合言葉を表示しています</span> :
          waiting ? "確認中…" : stage === "cooldown" ? "少し待つと再表示できます" :
            stage === "retry" ? <span className="text-shu">合言葉を確認できませんでした。もう一度お試しください。</span> : null}
      </div>
      {!shown && !waiting && <p id="live-phrase-note" className="text-xs leading-4 text-ink-muted sm:leading-5">
        最長10秒間、この画面に表示します。画面を共有している相手にも見えます。
      </p>}
      {shown && <span className="block text-xs font-bold leading-4 text-pine">
        合言葉{scrollable && "（スクロール可）"}
      </span>}
      <bdi ref={attach} tabIndex={scrollable ? 0 : undefined}
        onKeyDown={event => {
          if (!shown || !scrollable || event.nativeEvent.isComposing || event.keyCode === 229 ||
              event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          const el = event.currentTarget;
          const dx = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
          const dy = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
          if ((dx && el.scrollWidth > el.clientWidth) || (dy && el.scrollHeight > el.clientHeight)) {
            event.preventDefault();
            el.scrollBy(dx * el.clientWidth * 0.75, dy * el.clientHeight * 0.75);
          }
        }}
        className="live-host-word block font-bold leading-6 text-ink sm:text-lg" />
    </div>
  </section>;
}
