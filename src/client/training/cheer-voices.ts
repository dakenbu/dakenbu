import { collectVoices } from "../../shared/cheer-voices";
import { lines } from "./cheers";

export type { CheerVoice } from "../../shared/cheer-voices";

// Even tiny clips stay separate from the JS. The browser only loads the clip it plays.
export const voices = collectVoices(
  lines,
  import.meta.glob<string>("../audio/cheers/*/name.txt", { eager: true, query: "?raw", import: "default" }),
  import.meta.glob<string>("../audio/cheers/*/*-*.{mp3,wav}", { eager: true, query: "?url&no-inline", import: "default" }),
);

export function createCheerPlayer() {
  let current: HTMLAudioElement | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;

  function stop() {
    clearTimeout(deadline);
    if (!current) return;
    const clip = current;
    current = undefined;
    clip.pause();
    clip.removeAttribute("src");
    clip.load();
  }

  function play(src?: string, onError?: () => void) {
    stop();
    if (!src) return;
    try {
      const clip = new Audio(src);
      current = clip;
      const failed = () => {
        if (current !== clip) return;
        stop();
        onError?.();
      };
      // A late start would describe a different part of the exercise.
      deadline = setTimeout(failed, 1500);
      void clip.play().then(() => {
        if (current === clip) clearTimeout(deadline);
      }, failed);
    } catch {
      stop();
      onError?.();
    }
  }

  return { play, stop };
}
