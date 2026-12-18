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

type Playback = "praise" | "miss" | "preview";

export function createCheerPlayer() {
  let current: { clip: HTMLAudioElement; kind: Playback } | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;

  function stop() {
    clearTimeout(deadline);
    if (!current) return;
    const { clip } = current;
    current = undefined;
    clip.onended = null;
    clip.pause();
    clip.removeAttribute("src");
    clip.load();
  }

  function play(src?: string, { kind = "praise", onError }: { kind?: Playback; onError?: () => void } = {}) {
    stop();
    if (!src) return;
    try {
      const clip = new Audio(src);
      current = { clip, kind };
      clip.onended = () => {
        if (current?.clip !== clip) return;
        clearTimeout(deadline);
        current = undefined;
      };
      const failed = () => {
        if (current?.clip !== clip) return;
        stop();
        onError?.();
      };
      // A late start would describe a different part of the exercise.
      deadline = setTimeout(failed, 1500);
      void clip.play().then(() => {
        if (current?.clip === clip) clearTimeout(deadline);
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
