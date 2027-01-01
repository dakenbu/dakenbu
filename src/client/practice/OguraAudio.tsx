import { useLayoutEffect, useRef, useState } from "react";
import { SettingSwitch, useSoundSettings } from "../components/PracticeSettings";
import { keepTypingFocus } from "../components/TypingGame";
import type { Round } from "./classics";
import { createOguraPlayer, idlePlayback, listeningRange, oguraRecordings, type OguraPlayer } from "./ogura-audio";

export function useOguraAudio() {
  const [auto, setAuto] = useState(false);
  const [state, report] = useState(idlePlayback);
  const [player] = useState(() => {
    const files = oguraRecordings();
    return files && createOguraPlayer(files, report);
  });
  // The page owns the player across attempts. StrictMode can remount the
  // typing board without replaying (or cancelling) the opening gesture.
  useLayoutEffect(() => player?.connect(), [player]);
  return player && { player, auto, toggle: () => setAuto(value => !value), state };
}

export type OguraAudio = NonNullable<ReturnType<typeof useOguraAudio>>;

export function AutoReading({ audio }: { audio: OguraAudio }) {
  const { enabled } = useSoundSettings();
  if (!audio.player.hasVoice) return null;
  return <div className="ogura-auto">
    <SettingSwitch label="自動読み上げ" checked={audio.auto} onClick={audio.toggle} />
    {!enabled && <p className="text-sm text-ink-muted">打鍵音がオフです。</p>}
  </div>;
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

export function useOguraPhrase(player: OguraPlayer | undefined, index: number | undefined) {
  useLayoutEffect(() => {
    if (index !== undefined) player?.move(index);
  }, [player, index]);
}
