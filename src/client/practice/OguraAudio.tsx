import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { PracticeSettings, SettingSwitch, toggleSound, useSoundSettings } from "../components/PracticeSettings";
import { keepTypingFocus } from "../components/TypingGame";
import type { Round } from "./classics";
import { loadingArea, revealLoading } from "./OguraTyping";
import {
  createOguraPlayer, idlePlayback, listeningRange, oguraRecordings, oguraVoices, type OguraStart, type OguraVoice,
} from "./ogura-audio";

const voiceKey = "dakenbu:ogura:voice";
// Keep a failed save across in-app navigation until a successful selection or reload.
let unsavedVoice: OguraVoice | undefined;

function readVoice(): OguraVoice {
  if (unsavedVoice) return unsavedVoice;
  try {
    const saved = localStorage.getItem(voiceKey);
    return oguraVoices.find(voice => voice === saved) ?? "女性C";
  } catch { return "女性C"; }
}

export function useOguraAudio() {
  const [auto, setAuto] = useState(false);
  const [state, report] = useState(idlePlayback);
  const [player] = useState(() => {
    const files = oguraRecordings();
    // Flush only the asynchronous preparation result. A phrase change can
    // report loading (or a missing clip) from a layout effect.
    return files && createOguraPlayer(files, report, ready => flushSync(() => report(ready)));
  });
  const [voice, setVoice] = useState<OguraVoice>(() => player?.hasVoice ? readVoice() : "女性C");
  const [storageError, setStorageError] = useState(!!unsavedVoice);
  function selectVoice(next: OguraVoice) {
    setVoice(next);
    try {
      localStorage.setItem(voiceKey, next);
      unsavedVoice = undefined;
    } catch { unsavedVoice = next; }
    setStorageError(!!unsavedVoice);
  }
  function begin(round: Round, reason: OguraStart) {
    player?.begin(round, auto, reason, voice);
  }
  // The page owns the player across attempts. StrictMode can remount the
  // typing board without replaying (or cancelling) the opening gesture.
  useLayoutEffect(() => player?.connect(), [player]);
  return player && { player, begin, auto, toggle: () => setAuto(value => !value), state, voice, selectVoice, storageError };
}

export type OguraAudio = NonNullable<ReturnType<typeof useOguraAudio>>;

export function OguraSettings({ audio, memory }: { audio: OguraAudio; memory: boolean }) {
  const { enabled } = useSoundSettings();
  if (!audio.player.hasVoice) return null;
  const available = audio.player.voices;
  return <>
    {!memory && <div className="ogura-auto">
      <SettingSwitch label="自動読み上げ" checked={audio.auto} onClick={audio.toggle} />
      {!enabled && <p className="text-sm text-ink-muted">打鍵音がオフです。</p>}
    </div>}
    <PracticeSettings aria-pressed={enabled} onClick={toggleSound} storageError={audio.storageError}>
      <fieldset className="ogura-voices">
        <legend>読み上げの声</legend>
        <div className="settings-choices">
          {oguraVoices.map(voice => <button type="button" key={voice} aria-pressed={voice === audio.voice}
            disabled={!available.includes(voice)} onClick={() => audio.selectVoice(voice)}>{voice}</button>)}
        </div>
        <p className="settings-note">{available.includes(audio.voice)
          ? "選んだ声は練習で聴けます。" : "選んだ声の録音がありません。"}</p>
      </fieldset>
    </PracticeSettings>
  </>;
}

const typingField = ".ogura-typing input, .ogura-typing [data-kana-board]";

function watchLoading(line: HTMLElement, opening: boolean, stop: HTMLButtonElement | null) {
  const sheet = line.closest(".classic-sheet")!;
  const hasPhrase = !!sheet.querySelector('[aria-current="step"]');
  if (hasPhrase && !opening) return;
  const field = sheet.querySelector(typingField);
  const anchor = field ?? stop;
  if (!anchor || (field && document.activeElement !== field)) return;
  // The reader may already have scrolled past the input to reach Listen.
  if (field && !opening && line.hasAttribute("data-below")) return;
  const view = window.visualViewport;
  const events = new AbortController();
  const release = () => events.abort();
  const options = { capture: true, passive: true, signal: events.signal };
  for (const event of ["wheel", "touchstart", "pointerdown", "blur", "pagehide", "visibilitychange"]) {
    window.addEventListener(event, release, options);
  }
  window.addEventListener("keydown", event => {
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) release();
  }, options);
  const restore = () => {
    if (document.hidden || (field && document.activeElement !== field)) return release();
    revealLoading(sheet.querySelector('[aria-current="step"]') ?? anchor, line);
  };
  // WebKit may restore the menu's scroll offset after the board was placed.
  // Only the opening cue needs to follow these scrolls.
  if (opening) {
    window.addEventListener("scroll", restore, { signal: events.signal });
    view?.addEventListener("scroll", restore, { signal: events.signal });
  }
  // The typing board already fits a current phrase. For recall and results,
  // follow the available space, never the input's size or ordinary keystrokes.
  if (!hasPhrase) {
    const header = sheet.closest("main")?.previousElementSibling;
    let area = loadingArea(header);
    let frame = 0;
    const resize = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const next = loadingArea(header);
        if (area.top === next.top && area.bottom === next.bottom && area.width === next.width) return;
        area = next;
        restore();
      });
    };
    if (header && typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(resize);
      observer.observe(header);
      events.signal.addEventListener("abort", () => observer.disconnect());
    }
    window.addEventListener("resize", resize, { signal: events.signal });
    view?.addEventListener("resize", resize, { signal: events.signal });
    events.signal.addEventListener("abort", () => { if (frame) cancelAnimationFrame(frame); });
    // The board already placed the focused field on entry.
    if (!field || line.getBoundingClientRect().bottom > area.bottom) restore();
  }
  return release;
}

export function Listen({ audio, round }: { audio: OguraAudio; round: Round }) {
  const { enabled } = useSoundSettings();
  const canListen = audio.player.hasVoice && listeningRange(round, 0).length > 0;
  const { canStop, failed } = audio.state;
  const primary = useRef<HTMLButtonElement>(null);
  // Keep both buttons in place through the retry click, even if the cue
  // arrives or output unblocks between pointerdown (or Space) and click.
  const [heldRetry, setHeldRetry] = useState<HTMLButtonElement | null>(null);
  const showStop = canStop || (failed && !!heldRetry);
  const pressedStop = useRef<boolean | undefined>(undefined);
  const primaryPointer = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (heldRetry && !showStop) setHeldRetry(null);
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      const button = primaryPointer.current;
      primaryPointer.current = null;
      if (button && (button.disabled || !button.contains(target))) pressedStop.current = undefined;
      if (heldRetry && !heldRetry.contains(target)) setHeldRetry(null);
    };
    window.addEventListener("pointerup", outside, true);
    return () => window.removeEventListener("pointerup", outside, true);
  }, [heldRetry, showStop]);
  const loading = enabled && audio.state.loading;
  const notice = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!loading) return;
    const line = notice.current!;
    const actions = line.parentElement!;
    const header = actions.closest("main")?.previousElementSibling;
    const view = window.visualViewport;
    // Measure the group, not the line that changes sides under the sticky header.
    const place = () => {
      const top = Math.max(view?.offsetTop ?? 0, header?.getBoundingClientRect().bottom ?? 0);
      line.toggleAttribute("data-below", actions.getBoundingClientRect().top < top);
    };
    place();
    window.addEventListener("scroll", place);
    window.addEventListener("resize", place);
    view?.addEventListener("scroll", place);
    view?.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
      view?.removeEventListener("scroll", place);
      view?.removeEventListener("resize", place);
      line.removeAttribute("data-below");
    };
  }, [loading, failed]);
  const opening = useRef(true);
  useLayoutEffect(() => {
    if (loading) return watchLoading(notice.current!, opening.current, primary.current);
    opening.current = false;
  }, [loading]);
  const idlePhrase = useRef<Element | null>(null);
  useLayoutEffect(() => {
    // The board handles a line already visible when it moves. Only an
    // automatic reading that starts loading after that move needs a second pass.
    const line = notice.current!;
    const sheet = line.closest(".classic-sheet")!;
    const phrase = sheet.querySelector('[aria-current="step"]');
    const previous = idlePhrase.current;
    idlePhrase.current = loading ? null : phrase;
    if (loading && previous && phrase && previous !== phrase && !document.hidden &&
        document.activeElement === sheet.querySelector(typingField)) revealLoading(phrase, line);
  }, [audio.state, loading, round]);
  const label = round.status === "done" ? "一首を聴く" : "聴く";
  // Include the five characters' letter spacing when 一首を聴く becomes 停止.
  const width = round.status === "done" ? "min-w-[calc(5.1em+8px)]" : "min-w-[calc(2em+8px)]";
  const hold = (retry: boolean, button: HTMLButtonElement | null) => {
    if (retry) setHeldRetry(button);
    else pressedStop.current = button ? showStop : undefined;
  };
  const action = (retry = false) => <button type="button" className={`action-link disabled:opacity-50 ${width}`} disabled={!enabled} data-listening
    ref={retry ? undefined : primary}
    onPointerDown={event => {
      if (event.button !== 0) return;
      if (!retry) primaryPointer.current = event.currentTarget;
      hold(retry, event.currentTarget);
    }}
    onPointerCancel={() => hold(retry, null)}
    onKeyDown={event => {
      if (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === " " || (!retry && event.key === "Enter")) hold(retry, event.currentTarget);
    }}
    onBlur={() => hold(retry, null)}
    onMouseDown={round.status === "playing" ? event => {
      // The parent intercepts repeated start clicks before onClick.
      if (!event.defaultPrevented) keepTypingFocus(event);
      else hold(retry, null);
    } : undefined}
    onClick={event => {
      const stop = !retry && (pressedStop.current ?? showStop);
      hold(retry, null);
      if (stop) return audio.player.stop();
      if (retry && document.activeElement === event.currentTarget) primary.current?.focus({ preventScroll: true });
      if (!canStop || failed) audio.player.listen(round);
    }}>
    <span>{!retry && showStop ? "停止" : label}</span>
  </button>;
  return <>
    {canListen && action()}
    {canListen && showStop && (failed || heldRetry) && action(true)}
    <span ref={notice} className="ogura-loading text-xs leading-4 text-ink-muted" aria-live="polite" aria-atomic="true">
      {loading && "音声ファイルを読み込み中です。"}
    </span>
    {canListen && !enabled && <span className="basis-full text-sm text-ink-muted">打鍵音がオフです。</span>}
    {canListen && enabled && failed &&
      <span role="alert" className="basis-full text-sm text-shu">再生できませんでした。</span>}
  </>;
}
