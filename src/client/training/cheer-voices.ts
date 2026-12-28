import { collectVoices, type CheerVoice } from "../../shared/cheer-voices";
import clips from "virtual:cheer-clips";
import { heckleKinds, type CheerStyle } from "../../shared/training-cheers";
import { lines, type CheerPlayback } from "./cheers";
import { createVoicePreview, PREVIEW_TIMEOUT_MS } from "./voice-preview";

export type { CheerVoice } from "../../shared/cheer-voices";

// Even tiny clips stay separate from the JS. The browser only loads the clip it plays.
export const voices = collectVoices(
  lines,
  import.meta.glob<string>("/src/client/audio/cheers/[^.]*/{name,description}.txt", {
    exhaustive: true, eager: true, query: "?raw", import: "default",
  }),
  clips,
);

export function previewClip(voice: CheerVoice, style: CheerStyle = "normal") {
  const { name, clips } = voice;
  if (style === "heckle" && clips.has("heckle-0")) return clips.get("heckle-0");
  const short = clips.get("good-0");
  const sample = name.startsWith("男性") ? short : clips.get("done-5") ?? short;
  if (sample) return sample;
  // Prefer an ordinary sample even if a partial catalog starts with a heckle.
  const first = lines.find(line => clips.has(line.id) && !heckleKinds.some(kind => line.kind === kind))
    ?? (style === "heckle" ? lines.find(line => clips.has(line.id)) : undefined);
  return first && clips.get(first.id);
}

type Playback = CheerPlayback | "preview" | "result";
type Cue = { src: string; kind: Playback; onError?: () => void; onLoading?: (busy: boolean) => void };
type PlayOptions = Partial<Omit<Cue, "src">>;
type Playing = Cue & { clip: HTMLAudioElement; started: boolean; result?: Cue };

export function createCheerPlayer() {
  let preview: ReturnType<typeof createVoicePreview>;
  let mediaPreview: string | undefined;
  let current: Playing | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;

  function clearDeadline() {
    if (deadline === undefined) return;
    clearTimeout(deadline);
    deadline = undefined;
    current?.onLoading?.(false);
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
    preview?.stop();
    preview = undefined;
    const clip = release();
    if (!clip) return;
    clip.pause();
    clip.removeAttribute("src");
    clip.load();
  }

  // Hiding the tab stops playback. Changing the cue or closing settings
  // also forgets which sample needed the media element.
  function reset() {
    stop();
    mediaPreview = undefined;
  }

  function play(src?: string, { kind = "praise", onError, onLoading }: PlayOptions = {}) {
    if (kind === "preview" && current?.kind === "preview" && current.src === src && deadline !== undefined) return;
    if (kind === "preview" && src && src !== mediaPreview && typeof AudioContext !== "undefined") {
      if (preview?.src !== src) {
        reset();
        preview = createVoicePreview(src);
      }
      if (preview) return preview.play(reason => {
        preview = undefined;
        // Switch playback paths only on the next explicit click, never on a late error.
        if (reason === "audio") mediaPreview = src;
        onError?.();
      }, onLoading);
    }
    const cue = src ? { src, kind, onError, onLoading } : undefined;
    // Finish an audible cue, but don't start a late practice cue on the result screen.
    if (kind === "result" && current?.started && (current.kind === "praise" || current.kind === "miss" || current.kind === "heckle")) {
      current.result = cue;
      return;
    }
    reset();
    if (kind === "preview") mediaPreview = src;
    if (cue) start(cue);
  }

  function start(cue: Cue, previous?: HTMLAudioElement) {
    const { src, kind, onError, onLoading } = cue;
    try {
      // Reuse the element that was started by a keystroke. Each play still has its own callbacks.
      const clip = previous ?? new Audio(src);
      if (previous) clip.src = src;
      const playing: Playing = { ...cue, clip, started: false };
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
        if (current !== playing || deadline !== undefined) return;
        deadline = setTimeout(failed, kind === "preview" ? PREVIEW_TIMEOUT_MS : 1500);
        onLoading?.(true);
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
    if (preview || current?.kind === "preview" || (!hit && current?.kind === "praise")
      || (hit && current?.kind === "heckle" && !current.started)) stop();
  }

  return {
    play, stop, reset, onStrike,
    get playingTimedCue() {
      if (current?.kind !== "time") return false;
      // A keystroke may beat either the waiting or playing event to the handler.
      const { clip } = current;
      return !clip.paused && !clip.ended && !clip.seeking && clip.playbackRate !== 0
        && clip.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA;
    },
  };
}
