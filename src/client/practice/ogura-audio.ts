import { ogura, type OguraPoem } from "../../shared/ogura";
import { soundEngine } from "../lib/sound";
import { memoryMode, type Round } from "./classics";

// Only URLs enter the page bundle. Even the short opening cue stays a separate file.
const urls = import.meta.glob<string>("/src/client/audio/cheers/_ogura/*.mp3", {
  eager: true, query: "?url&no-inline", import: "default",
});
const folder = "/src/client/audio/cheers/_ogura/";

export const oguraVoices = ["男性A", "女性C", "女性D"] as const;
export type OguraVoice = typeof oguraVoices[number];
const prefixes: Record<OguraVoice, string> = { 男性A: "male-a_", 女性C: "", 女性D: "female-d_" };

export function oguraRecordings(files: Record<string, string | undefined> = urls) {
  function verse(item: OguraPoem, index: number, voice: OguraVoice) {
    const number = String(item.number).padStart(3, "0");
    return files[`${folder}${prefixes[voice]}${number}_${item.revision}_${index + 1}.mp3`];
  }
  const koto = files[folder + "koto.mp3"];
  const voices = oguraVoices.filter(voice => ogura.some(item => item.segments.some((_, i) => verse(item, i, voice))));
  if (!koto && !voices.length) return;
  return { koto, voices, verse };
}

// Revealing the model never expands the audible clue.
export function listeningRange(round: Round, current: number) {
  if (round.status === "done" || round.mode === "author") return [0, 1, 2, 3, 4];
  if (round.mode === "lower") return [0, 1, 2];
  if (round.mode === "kimari") return [];
  return [current];
}

// Output can be blocked or a voice can fail while the cue is still loading.
export type Playback = { loading: boolean; canStop: boolean; failed: boolean };
export const idlePlayback: Playback = { loading: false, canStop: false, failed: false };
export type OguraPlayer = ReturnType<typeof createOguraPlayer>;
export type OguraStart = "menu" | "continue" | "restore" | "correct";

async function loadClip(ctx: AudioContext, url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("音声を取得できませんでした");
  const bytes = await response.arrayBuffer();
  signal.throwIfAborted();
  return ctx.decodeAudioData(bytes);
}

export function createOguraPlayer(files: NonNullable<ReturnType<typeof oguraRecordings>>,
  report: (state: Playback) => void, commitPrepared: typeof report) {
  let context: AudioContext | undefined;
  let active: { controller: AbortController; reading: boolean } | undefined;
  let automatic: OguraPoem | undefined;
  let interrupted = false;
  let voice: OguraVoice;
  const hasVoice = files.voices.length > 0;
  let current = 0;

  // A new phrase or manual reading can share the opening until it starts.
  let pendingCue: { controller: AbortController; loading: boolean; buffer: Promise<AudioBuffer | undefined> } | undefined;

  function cancel(keepCue = false) {
    active?.controller.abort();
    active = undefined;
    if (!keepCue) {
      pendingCue?.controller.abort();
      pendingCue = undefined;
    }
  }

  function finish() {
    cancel();
    report(idlePlayback);
  }

  function stop() {
    interrupted = true;
    finish();
  }

  function allowed() {
    return soundEngine.isEnabled() && !document.hidden;
  }

  function play(verses: (string | undefined)[], cue?: "begin" | "carry") {
    if (!allowed()) return stop();
    cancel(cue === "carry");
    const koto = cue === "begin" && files.koto;
    const reading = verses.length > 0;
    const complete = verses.every(url => url !== undefined);
    if (!koto && !pendingCue && (!reading || !complete)) return report({ ...idlePlayback, failed: reading });

    active = { controller: new AbortController(), reading };
    const { signal } = active.controller;
    let cueStarted = false;
    let voiceFailed = !complete;
    let loading = !!koto || !!pendingCue?.loading || (reading && complete);
    let blocked = false;

    function progress(publish = report) {
      if (signal.aborted) return;
      if (!allowed()) return stop();
      publish({ loading, canStop: reading && (!voiceFailed || loading), failed: voiceFailed || blocked });
    }

    function requireOutput(ctx: AudioContext) {
      if (ctx.state !== "running") throw new Error("音声を再生できませんでした");
    }

    // Request output during the gesture. A pending resume can require another
    // gesture even after decoding finishes. Never time out a valid recording.
    async function resume(ctx: AudioContext) {
      if (ctx.state === "running") return;
      const timer = reading ? setTimeout(() => {
        blocked = true;
        progress();
      }, 5000) : undefined;
      const clear = () => clearTimeout(timer);
      signal.addEventListener("abort", clear, { once: true });
      try {
        await ctx.resume();
        requireOutput(ctx);
        if (blocked) {
          blocked = false;
          progress();
        }
      } finally {
        clear();
        signal.removeEventListener("abort", clear);
      }
    }

    async function prepare(ctx: AudioContext) {
      if (koto) {
        const controller = new AbortController();
        const cue = {
          controller, loading: true,
          buffer: loadClip(ctx, koto, controller.signal).catch(() => undefined).finally(() => { cue.loading = false; }),
        };
        pendingCue = cue;
      }
      const intro = pendingCue?.buffer;
      // A broken clue cancels the other voices without cancelling the opening.
      const group = intro && verses.length > 1 ? new AbortController() : undefined;
      const voiceSignal = group ? AbortSignal.any([signal, group.signal]) : signal;
      const voices = complete ? await Promise.all(verses.map(url => loadClip(ctx, url, voiceSignal))).catch(error => {
        if (!intro) throw error;
        group?.abort();
        voiceFailed = true;
        progress();
        return [];
      }) : [];
      const opening = await intro;
      loading = false;
      // Commit the cleared notice even if output permission is still pending.
      progress(commitPrepared);
      return { opening, voices };
    }

    async function read() {
      if (!context || context.state === "closed") context = new AudioContext();
      const ctx = context;
      const [, { opening, voices }] = await Promise.all([resume(ctx), prepare(ctx)]);
      // The commit itself can cancel or supersede this reading.
      if (signal.aborted) return;
      if (!allowed()) return stop();
      requireOutput(ctx);
      pendingCue = undefined;

      // Anchor every start to the same audio clock, including the overlap.
      let at = ctx.currentTime;
      function schedule(buffer: AudioBuffer, last: boolean) {
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        if (last) source.onended = () => { if (!signal.aborted) finish(); };
        source.start(at, 0, buffer.duration);
        signal.addEventListener("abort", () => {
          source.onended = null;
          try { source.stop(); } catch { source.disconnect(); }
        }, { once: true });
      }
      if (opening) {
        try {
          schedule(opening, !reading);
          cueStarted = true;
          at += 1.15;
        } catch { /* A failed opening must not suppress the voice. */ }
      }
      if (!cueStarted && !voices.length) return fail();
      for (const [i, buffer] of voices.entries()) {
        // Each clip already has about 80 ms of silence at each end.
        if (i) at += i === 3 ? 0.75 : 0.23;
        schedule(buffer, i === voices.length - 1);
        at += buffer.duration;
      }
    }

    function fail() {
      if (signal.aborted) return;
      if (!reading || !allowed()) return stop();
      if (!cueStarted) cancel();
      report({ ...idlePlayback, failed: true });
    }

    progress();
    void read().catch(fail);
  }

  function begin(round: Round, auto: boolean, reason: OguraStart, selected: OguraVoice) {
    voice = selected;
    current = 0;
    automatic = auto && hasVoice && !memoryMode(round.mode) ? round.item : undefined;
    // A restored board still needs the selected voice and automatic reading
    // for the next keystrokes. A progress correction is not a new gesture.
    if (reason === "restore" || (reason === "correct" && interrupted)) return stop();
    interrupted = false;
    if (reason === "correct") return readCurrent("carry");
    readCurrent(reason === "menu" ? "begin" : undefined);
  }

  function readCurrent(cue?: "begin" | "carry") {
    if (cue === "carry" && !automatic && pendingCue && !active?.reading) return;
    play(automatic ? [files.verse(automatic, current, voice)] : [], cue);
  }

  function move(index: number) {
    if (current === index) return;
    current = index;
    readCurrent("carry");
  }

  function listen(round: Round) {
    play(listeningRange(round, current).map(i => files.verse(round.item, i, voice)), "carry");
  }

  function connect() {
    const silence = () => { if (!allowed()) stop(); };
    const unsubscribe = soundEngine.subscribe(silence);
    document.addEventListener("visibilitychange", silence);
    window.addEventListener("pagehide", stop);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", silence);
      window.removeEventListener("pagehide", stop);
      cancel();
      void context?.close().catch(() => {});
      context = undefined;
    };
  }

  return { begin, move, listen, stop, connect, hasVoice, voices: files.voices };
}
