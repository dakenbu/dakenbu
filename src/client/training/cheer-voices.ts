import { collectVoices, type CheerVoice } from "../../shared/cheer-voices";
import { lines } from "./cheers";

export type { CheerVoice } from "../../shared/cheer-voices";

// Even tiny clips stay separate from the JS. The browser only loads the clip it plays.
export const voices = collectVoices(
  lines,
  import.meta.glob<string>("../audio/cheers/*/name.txt", { eager: true, query: "?raw", import: "default" }),
  import.meta.glob<string>("../audio/cheers/*/*-*.{mp3,wav}", { eager: true, query: "?url&no-inline", import: "default" }),
);

export function previewClip(voice: CheerVoice) {
  const { name, clips } = voice;
  const short = clips.get("good-0");
  const sample = name.startsWith("男性") ? short : clips.get("done-5") ?? short;
  return sample ?? clips.values().next().value;
}

type Playback = "praise" | "time" | "miss" | "preview" | "result";
type Cue = { src: string; kind: Playback; onError?: () => void };
type Playing = { clip: HTMLAudioElement; kind: Playback; started: boolean; result?: Cue };

export function createCheerPlayer() {
  let current: Playing | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;

  function clearDeadline() {
    clearTimeout(deadline);
    deadline = undefined;
  }

  function release() {
    if (!current) return;
    clearDeadline();
    const { clip } = current;
    current = undefined;
    clip.onended = null;
    clip.onerror = null;
    clip.onwaiting = null;
    clip.onplaying = null;
    return clip;
  }

  function stop() {
    const clip = release();
    if (!clip) return;
    clip.pause();
    clip.removeAttribute("src");
    clip.load();
  }

  function play(src?: string, { kind = "praise", onError }: { kind?: Playback; onError?: () => void } = {}) {
    const cue = src ? { src, kind, onError } : undefined;
    // Finish an audible cue, but don't start a late practice cue on the result screen.
    if (kind === "result" && current?.started && (current.kind === "praise" || current.kind === "miss")) {
      current.result = cue;
      return;
    }
    stop();
    if (cue) start(cue);
  }

  function start({ src, kind, onError }: Cue, previous?: HTMLAudioElement) {
    try {
      // Reuse the element that was started by a keystroke. Each play still has its own callbacks.
      const clip = previous ?? new Audio(src);
      if (previous) clip.src = src;
      const playing: Playing = { clip, kind, started: false };
      current = playing;
      const finish = (failed: boolean) => {
        if (current !== playing) return;
        if (failed) stop();
        else release();
        if (playing.result) start(playing.result, clip);
        if (failed) onError?.();
      };
      const failed = () => finish(true);
      clip.onended = () => finish(false);
      clip.onerror = failed;
      // Bound loading and buffering, never the length of the spoken line.
      const waiting = () => {
        if (current === playing) deadline ??= setTimeout(failed, 1500);
      };
      const started = () => {
        if (current !== playing) return;
        playing.started = true;
        clearDeadline();
      };
      clip.onwaiting = waiting;
      clip.onplaying = started;
      waiting();
      void clip.play().then(() => {
        if (!playing.started) started();
      }, failed);
    } catch {
      stop();
      onError?.();
    }
  }

  // The text can expire before the recording ends or even starts.
  function onStrike(hit: boolean) {
    if (current?.kind === "preview" || (!hit && current?.kind === "praise")) stop();
  }

  return { play, stop, onStrike };
}
