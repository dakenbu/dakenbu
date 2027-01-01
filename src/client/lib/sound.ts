import { cleanup } from "../recording/capture";
import type { RecordingSound } from "../recording/session";

const soundKeys = {
  enabled: "dakenbu_sound_enabled",
  keyboard: "dakenbu_sound_keyboard",
  miss: "dakenbu_sound_miss",
};
const samples = {
  mechanical: audioFile(new URL("../audio/mechanical-keys.wav", import.meta.url)),
  pantograph: audioFile(new URL("../audio/pantograph-keys.wav", import.meta.url)),
  capacitive: audioFile(new URL("../audio/capacitive-keys.wav", import.meta.url)),
};
export type KeyboardSound = keyof typeof samples;
type KeyBank = { buffer: AudioBuffer; missGain: readonly number[] };
export const missSounds = ["low", "pop", "buzz", "silent"] as const;
export type MissSound = typeof missSounds[number];
const REFLECTIONS = new URL("../audio/desk-reflections.wav", import.meta.url);

// Each key has two adjacent 80 ms samples, down then up. Keep repeated letters consistent.
const SAMPLE_SECONDS = 0.08;
const KEY_GROUPS = ["dtj", "wgv", "np", "ey", "oz", "kh", "am", "rq", "bc", "il", "ux", "fs"];
// Match the energy of a low miss over 300 ms after the pitch shift and 1750 Hz filter.
// The laptop's F/S pair loses an extra 3.5 dB in that filter.
const lowMissGain: Record<KeyboardSound, readonly number[]> = {
  mechanical: KEY_GROUPS.map(() => 1.25),
  pantograph: KEY_GROUPS.map(group => group === "fs" ? 3.2 : 2.1),
  capacitive: KEY_GROUPS.map(() => 1.2),
};
const STALLED_AFTER_MS = 500;
// Short C5–G5 pickup. The second note ends 160 ms after the game begins.
const START_NOTES = [
  { hz: 523.25, offset: 0, level: 0.10, duration: 0.08 },
  { hz: 783.99, offset: 0.055, level: 0.12, duration: 0.105 },
];
const BONUS_NOTES = [
  { hz: 1046.5, offset: 0, level: 0.12, duration: 0.11 },
];
// The start action has the weight of a space bar and a softer return.
const keySounds = {
  hit:   { rate: 1,     release: 0.88, fallbackHz: 1560 },
  clear: { rate: 0.89,  release: 0.88, fallbackHz: 1200 },
  miss:  { rate: 0.735, release: 0.72, fallbackHz: 680 },
  start: { rate: 0.84,  release: 0.50, fallbackHz: 970 },
};
type KeySound = keyof typeof keySounds;
type HeldKey = { timer: number; release: () => void };
type SoundSettings = Readonly<{ enabled: boolean; keyboard: KeyboardSound; miss: MissSound }>;

// Share one fetch across preview mounts. Let the next load retry a failed asset.
function audioFile(url: URL) {
  let request: Promise<ArrayBuffer | null> | undefined;
  let loading: Promise<void> | undefined;

  function preload() {
    request ??= fetch(url)
      .then(response => response.ok ? response.arrayBuffer() : null)
      .catch(() => null);
    return request;
  }

  function load(install: (bytes: ArrayBuffer) => Promise<void>) {
    // A preview can join the decode already started on the ready screen.
    loading ??= preload().then(bytes => {
      if (!bytes) throw new Error("Audio unavailable");
      return install(bytes);
    }).catch(() => {
      loading = undefined;
      request = undefined;
    });
    return loading;
  }

  return { preload, load };
}

function filter(ctx: AudioContext, type: "lowpass" | "highshelf", hz: number, gain = 0) {
  const node = ctx.createBiquadFilter();
  node.type = type;
  node.frequency.value = Math.min(hz, ctx.sampleRate * 0.46);
  node.Q.value = -0.5;
  node.gain.value = gain;
  return node;
}

function createOutput(ctx: AudioContext, destination: AudioNode = ctx.destination) {
  const master = ctx.createGain();
  // DynamicsCompressorNode buffers 6 ms. Limit only overlapping peaks,
  // sample by sample, without look-ahead or oversampling filters.
  const limiter = ctx.createWaveShaper();
  limiter.oversample = "none";
  limiter.curve = Float32Array.from({ length: 2049 }, (_, i) => {
    const x = i / 1024 - 1;
    const excess = Math.abs(x) - 0.6;
    return excess <= 0 ? x : Math.sign(x) * (0.6 + 0.4 * Math.tanh(excess / 0.4));
  });
  master.connect(limiter);

  const keys = ctx.createGain();
  keys.gain.value = 0.62;
  const direct = ctx.createGain();
  direct.gain.value = 0.95;
  keys.connect(filter(ctx, "highshelf", 2900, -1.4))
    .connect(filter(ctx, "lowpass", 12500)).connect(direct).connect(master);
  const miss = filter(ctx, "lowpass", 1750);
  miss.connect(keys);
  limiter.connect(destination);
  return { ctx, master, keys, miss, limiter, impulse: undefined as AudioBuffer | undefined };
}

type Output = ReturnType<typeof createOutput>;

function addReflections(output: Output, impulse: AudioBuffer) {
  const { ctx, keys, master } = output;
  const room = ctx.createConvolver();
  room.normalize = false;
  room.buffer = impulse;
  const wet = ctx.createGain();
  // The stereo impulse is stored at 8x gain at 48 kHz. Compensate for resampling.
  wet.gain.value = 48000 / ctx.sampleRate / 8;
  keys.connect(filter(ctx, "lowpass", 7500))
    .connect(filter(ctx, "highshelf", 2300, -0.8)).connect(room).connect(wet).connect(master);
  output.impulse = impulse;
}

type RecordingInput = (last: AudioScheduledSourceNode | undefined) => void;
// Capture this function at keydown / cue request, never at keyup or on resume.
type RecordingSend = (source: AudioNode, path: "keys" | "miss" | "master") => RecordingInput | undefined;

// Connect before start(). A failed start has no ended event to wait for.
function schedule<T extends AudioScheduledSourceNode | undefined>(input: RecordingInput | undefined, play: () => T) {
  if (!input) return play();
  let last: T | undefined;
  try {
    last = play();
    return last;
  } finally {
    input(last);
  }
}

function createRecordingMix(speaker: Output, signal: AbortSignal, onInterrupted: () => void, release: () => void) {
  const { ctx } = speaker;
  const destination = ctx.createMediaStreamDestination();
  const inputs = new Set<() => void>();
  let tracks: MediaStreamTrack[] = [];
  let mix: Output | undefined;
  let closed = false;
  let notified = false;

  function interrupt() {
    if (closed || notified) return;
    notified = true;
    cleanup(onInterrupted);
  }

  function checkState() {
    if (ctx.state !== "running") interrupt();
  }

  function disconnect() {
    if (closed) return;
    closed = true;
    release();
    cleanup(() => signal.removeEventListener("abort", disconnect));
    cleanup(() => ctx.removeEventListener("statechange", checkState));
    for (const detach of inputs) detach();
    if (mix) {
      for (const node of [mix.keys, mix.miss, mix.master, mix.limiter]) cleanup(() => node.disconnect());
      mix = undefined;
    }
  }

  try {
    tracks = destination.stream.getTracks();
    const [track] = tracks;
    if (tracks.length !== 1 || track.kind !== "audio" || track.readyState !== "live" || track.muted || !track.enabled) {
      throw new Error();
    }
    mix = createOutput(ctx, destination);
    // Only the impulse data is shared. The speaker's convolver may still have a tail.
    if (speaker.impulse) addReflections(mix, speaker.impulse);
    ctx.addEventListener("statechange", checkState);
    signal.addEventListener("abort", disconnect, { once: true });
    signal.throwIfAborted();
    if (ctx.state !== "running") throw new Error();
    const send: RecordingSend = (source, path) => {
      if (!mix || closed) return;
      const target = mix[path];
      let end: AudioScheduledSourceNode | undefined;
      function detach() {
        if (!inputs.delete(detach)) return;
        // The same gain also feeds the speaker.
        cleanup(() => source.disconnect(target));
        cleanup(() => {
          if (end?.onended === detach) end.onended = null;
          else end?.removeEventListener("ended", detach);
        });
      }
      try { source.connect(target); } catch { interrupt(); return; }
      inputs.add(detach);
      return last => {
        if (!last || closed) return detach();
        end = last;
        try {
          if (last.onended) last.addEventListener("ended", detach, { once: true });
          else last.onended = detach;
        } catch {
          detach();
          interrupt();
        }
      };
    };
    return { track, mix, send, interrupt, disconnect };
  } catch (error) {
    disconnect();
    // No handoff took place. After success RecordingSession owns track.stop().
    if (!tracks.length) cleanup(() => { tracks = destination.stream.getAudioTracks(); });
    for (const track of tracks) cleanup(() => track.stop());
    throw error;
  }
}

// Let the cue carry past the next key click without a loud initial spike.
// The square wave needs a shorter tail than the sine.
function missTone(output: Output, sound: "pop" | "buzz", send?: RecordingSend) {
  const { ctx, keys, miss } = output;
  const now = ctx.currentTime;
  const pop = sound === "pop";
  const end = now + (pop ? 0.3 : 0.18);
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = pop ? "sine" : "square";
  osc.frequency.setValueAtTime(pop ? 690 : 165, now);
  osc.frequency.exponentialRampToValueAtTime(pop ? 360 : 115, now + 0.06);
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(pop ? 0.225 : 0.2, now + 0.003);
  gain.gain.exponentialRampToValueAtTime(pop ? 0.036 : 0.074, now + (pop ? 0.21 : 0.132));
  gain.gain.exponentialRampToValueAtTime(0.0001, end);
  osc.connect(gain).connect(pop ? keys : miss);
  return schedule(send?.(gain, pop ? "keys" : "miss"), () => {
    osc.start(now);
    osc.stop(end);
    return osc;
  });
}

function recordedKey(output: Output, bank: KeyBank, key: string, kind: KeySound, start: number, send?: RecordingSend) {
  const { ctx, keys, miss } = output;
  const letter = key.toLowerCase();
  const charCode = letter.charCodeAt(0);
  const group = KEY_GROUPS.findIndex(letters => letters.includes(letter));
  const index = group < 0 ? charCode % KEY_GROUPS.length : group;
  const variation = kind === "hit" ? ((charCode % 9) - 4) * 0.008 : 0;
  const rate = keySounds[kind].rate + variation;
  const level = kind === "clear" ? 1.085 : kind === "miss" ? bank.missGain[index] : 1;
  const tap = (part: 0 | 1, when: number, volume: number, speed: number) => {
    const src = ctx.createBufferSource();
    src.buffer = bank.buffer;
    src.playbackRate.value = speed;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    src.connect(gain).connect(kind === "miss" ? miss : keys);
    return schedule(send?.(gain, kind === "miss" ? "miss" : "keys"), () => {
      src.start(when, (index * 2 + part) * SAMPLE_SECONDS, SAMPLE_SECONDS);
      return src;
    });
  };
  return {
    press: tap(0, start, level, rate),
    release: (when = ctx.currentTime) =>
      tap(1, Math.max(when, start + 0.023), level * keySounds[kind].release, rate * 0.986),
  };
}

class SoundEngine {
  private output: Output | null = null;
  private recording?: ReturnType<typeof createRecordingMix>;
  private recordingGeneration = 0;
  private sendToRecording?: RecordingSend;
  private keyboard: KeyboardSound = "mechanical";
  private missSound: MissSound = "buzz";
  private readonly banks = new Map<KeyboardSound, KeyBank>();
  // Previews and the start tap have no keyup. Cancel their scheduled
  // sources together on the next action, mute, blur or cancellation.
  private readonly previewAndStart: AudioScheduledSourceNode[] = [];
  private previewId = 0;
  private activeCue: { node: GainNode; stopOnKey: boolean } | null = null;
  private bonusId = 0;
  private reflections = audioFile(REFLECTIONS);
  private retryKeysAt = 0;
  private lastAudioTime = -1;
  private awaitingResume = false;
  private lastProgressAt = 0;
  private nextRecoveryAt = 0;
  private readonly held = new Map<string, HeldKey>();
  private enabled = true;
  private readonly storageIssues = new Map<keyof SoundSettings, "read" | "write">();
  private settings?: SoundSettings;
  private readonly listeners = new Set<() => void>();

  constructor() {
    if (typeof window === "undefined") return;
    this.enabled = this.read("enabled") !== "false";
    const saved = this.read("keyboard");
    if (saved && Object.hasOwn(samples, saved)) this.keyboard = saved as KeyboardSound;
    const miss = this.read("miss");
    this.missSound = missSounds.find(sound => sound === miss) ?? this.missSound;
  }

  private read(key: keyof SoundSettings) {
    try {
      return window.localStorage.getItem(soundKeys[key]);
    } catch {
      this.storageIssues.set(key, "read");
      return null;
    }
  }

  public hasStorageError() {
    return this.storageIssues.size > 0;
  }

  public storageIssue(key: keyof SoundSettings) {
    return this.storageIssues.get(key);
  }

  public isEnabled() {
    return this.enabled;
  }

  public getKeyboard() {
    return this.keyboard;
  }

  public getMissSound() {
    return this.missSound;
  }

  // The home guide and the ready board can both be mounted at once.
  public readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  public readonly getSettings = () => this.settings ??= {
    enabled: this.isEnabled(), keyboard: this.getKeyboard(), miss: this.getMissSound(),
  };

  public selectKeyboard(keyboard: KeyboardSound) {
    this.cancelPending();
    this.keyboard = keyboard;
    this.retryKeysAt = 0;
    this.save("keyboard", keyboard);
    return this.playPreview("hit");
  }

  public selectMissSound(sound: MissSound) {
    this.cancelPending();
    this.missSound = sound;
    this.save("miss", sound);
    if (sound !== "silent") return this.playPreview(sound);
  }

  private save(key: keyof SoundSettings, value: string) {
    try {
      window.localStorage.setItem(soundKeys[key], value);
      this.storageIssues.delete(key);
    } catch {
      // Keep the in-memory setting for this page.
      this.storageIssues.set(key, "write");
    }
    // Reselecting the same sound can also reveal a storage failure.
    this.settings = undefined;
    for (const listener of this.listeners) listener();
  }

  private async playPreview(kind: "hit" | Exclude<MissSound, "silent">) {
    const audio = this.prepareOutput();
    if (!audio) return;
    const { output, resumed, keys } = audio;
    const id = this.previewId;
    const deadline = performance.now() + 1000;
    // A cached bank may be ready before the speaker resumes. Reflections can join later.
    const tone = kind === "pop" || kind === "buzz";
    try {
      await Promise.all([resumed, tone ? undefined : keys]);
      if (id !== this.previewId || performance.now() > deadline || output.ctx.state !== "running") return;
      if (tone) {
        this.previewAndStart.push(missTone(output, kind));
        return;
      }
      const bank = this.banks.get(this.keyboard);
      if (!bank) return;
      // Use real press/release pairs and the same levels and pitch as a typed key.
      const letters = kind === "low" ? "d" : "dw";
      for (let i = 0; i < letters.length; i++) {
        const start = output.ctx.currentTime + i * 0.16;
        const pair = recordedKey(output, bank, letters[i], kind === "low" ? "miss" : "hit", start);
        this.previewAndStart.push(pair.press);
        this.previewAndStart.push(pair.release(start + 0.07));
      }
    } catch {
      // A device can disappear mid-preview. Never cancel a newer selection.
      if (id === this.previewId) this.stopPreview();
    }
  }

  public stopPreview() {
    this.previewId++;
    for (const source of this.previewAndStart) {
      try {
        source.stop();
      } catch {
        // An already stopped source must not block the next key or the other samples.
      }
    }
    this.previewAndStart.length = 0;
  }

  public setEnabled(value: boolean) {
    this.enabled = value;
    this.save("enabled", String(value));
    if (!value) this.cancelPending();
    if (this.output) this.output.master.gain.value = value ? 1 : 0;
    const recording = this.recording;
    if (recording) {
      try { recording.mix.master.gain.value = value ? 1 : 0; } catch {
        recording.interrupt();
        recording.disconnect();
      }
    }
    if (value) void this.prepare();
  }

  private loadKeys(ctx?: AudioContext) {
    const keyboard = this.keyboard;
    return samples[keyboard].load(async bytes => {
      // Decode at the native rate on the ready screen without opening a speaker.
      const decoder = ctx ?? new window.OfflineAudioContext(1, 1, 32000);
      this.banks.set(keyboard, { buffer: await decoder.decodeAudioData(bytes), missGain: lowMissGain[keyboard] });
    });
  }

  public preload() {
    if (!this.enabled || this.output || typeof window === "undefined") return;
    if (!window.AudioContext && !("webkitAudioContext" in window)) return;
    if (window.OfflineAudioContext) void this.loadKeys();
    else void samples[this.keyboard].preload();
    // ConvolverNode requires the playback sample rate, which we don't know yet.
    void this.reflections.preload();
  }

  // WebKit can report "running" while its render clock is frozen after
  // backgrounding. Sample on user actions so idle tabs need no polling.
  private checkOutput() {
    if (!this.output) return;
    const { ctx, master } = this.output;
    if (ctx.state !== "closed") {
      const now = performance.now();
      const needsResume = ctx.state !== "running";
      if (needsResume) this.recording?.interrupt();
      const stateChanged = needsResume !== this.awaitingResume;
      this.awaitingResume = needsResume;
      // A successful resume may precede the first rendered audio frame.
      if (stateChanged || ctx.currentTime !== this.lastAudioTime) {
        this.lastAudioTime = ctx.currentTime;
        this.lastProgressAt = now;
        return;
      }
      // Give resume() time to work and bound retries on a broken device.
      if (now - this.lastProgressAt < STALLED_AFTER_MS || now < this.nextRecoveryAt) return;
      this.nextRecoveryAt = now + 5000;
      try {
        master.gain.value = 0;
        void ctx.close().catch(() => {});
      } catch {
        // An unavailable device must not prevent opening its replacement.
      }
    }
    // A track cannot follow the speaker to a replacement AudioContext.
    const recording = this.recording;
    recording?.interrupt();
    recording?.disconnect();
    this.cancelPending();
    this.output = null;
    this.retryKeysAt = 0;
    // Reconnect the convolver at the new output device's sample rate.
    this.reflections = audioFile(REFLECTIONS);
  }

  private prepareOutput() {
    if (!this.enabled || typeof window === "undefined") return;
    try {
      this.checkOutput();
      if (!this.output) {
        const AudioCtx = window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        this.output = createOutput(new AudioCtx({ latencyHint: "interactive" }));
        this.awaitingResume = this.output.ctx.state !== "running";
        this.lastAudioTime = this.output.ctx.currentTime;
        this.lastProgressAt = performance.now();
      }
      const output = this.output;
      const { ctx } = output;
      const resumed = ctx.state === "running" ? undefined : ctx.resume().then(() => true, () => false);
      const keys = this.loadKeys(ctx);
      const reflections = this.reflections.load(async bytes => {
        const impulse = await ctx.decodeAudioData(bytes);
        addReflections(output, impulse);
        const recording = this.recording;
        if (recording?.mix.ctx === ctx) {
          try { addReflections(recording.mix, impulse); } catch { recording.interrupt(); }
        }
      });
      return { output, resumed, keys, reflections };
    } catch {
      // Audio is optional. Starting a game must work without an output device.
    }
  }

  public async prepare() {
    const audio = this.prepareOutput();
    if (audio) await Promise.all([audio.resumed, audio.keys, audio.reflections]);
  }

  private async resumeRecording() {
    const audio = this.prepareOutput();
    if (!audio || (await audio.resumed) === false || audio.output.ctx.state !== "running") throw new Error();
    return audio.output;
  }

  /** Create once per share. Activate synchronously on the session's "recording" notification.
   * Interruptions can also occur in preview, after the track has been handed off. */
  public createRecordingSound(onInterrupted: () => void): RecordingSound & { activate(): void } {
    let ready: Promise<Output> | undefined;
    let recording: typeof this.recording;
    return {
      resume: async () => { await (ready ??= this.resumeRecording()); },
      prepare: async signal => {
        signal.throwIfAborted();
        const pending = ready;
        ready = undefined;
        const speaker = await pending;
        signal.throwIfAborted();
        if (!speaker || this.recording || !this.enabled || this.output !== speaker || !this.canPlayNow()) {
          throw new Error();
        }
        recording = this.recording = createRecordingMix(speaker, signal, onInterrupted, () => {
          if (recording && this.recording === recording) {
            this.sendToRecording = undefined;
            this.recording = undefined;
          }
          recording = undefined;
        });
        this.recordingGeneration++;
        return { track: recording.track, disconnect: recording.disconnect };
      },
      activate: () => {
        if (!recording || this.recording !== recording) return;
        this.sendToRecording = recording.send;
        if (!this.canPlayNow()) recording.interrupt();
      },
    };
  }

  // A timer is not a user gesture. Skip a stale cue without tearing down
  // an output that is waiting for the next real key to resume it.
  private canPlayNow() {
    const ctx = this.output?.ctx;
    return ctx?.state === "running" &&
      (ctx.currentTime !== this.lastAudioTime || performance.now() - this.lastProgressAt < STALLED_AFTER_MS);
  }

  public playStartKey() {
    if (!this.enabled) return;
    this.checkOutput();
    const tap = () => this.press("Space", " ", "start");
    if (this.output?.ctx.state === "running") return tap();
    this.stopPreview();
    const audio = this.prepareOutput();
    if (!audio) return;
    if (!audio.resumed) return tap();
    // A suspended audio clock queues sounds indefinitely. As for an
    // extension, only play a prompt response to the original gesture.
    const id = this.previewId;
    const deadline = performance.now() + 80;
    void audio.resumed.then(() => {
      if (id === this.previewId && performance.now() <= deadline && audio.output.ctx.state === "running") tap();
    });
  }

  public playStart({ skipIfSuspended = false } = {}) {
    if (skipIfSuspended && !this.canPlayNow()) {
      this.recording?.interrupt();
      return this.stopPreview();
    }
    this.playCue(START_NOTES, true, this.sendToRecording);
  }

  public playBonus() {
    if (!this.enabled) return;
    const send = this.sendToRecording;
    const generation = this.recording && this.recordingGeneration;
    this.checkOutput();
    // A bonus may be the first key after a device change or a suspended tab.
    // Resume now, but never replay a stale award after a slow recovery.
    const resume = this.output?.ctx.state === "running" ? undefined : this.prepareOutput()?.resumed;
    const id = ++this.bonusId;
    if (!resume) {
      if (this.output?.ctx.state === "running") this.playCue(BONUS_NOTES, false, send);
      return;
    }
    const deadline = performance.now() + 80;
    void resume.then(() => {
      // Stopping recording alone leaves the speaker playing. A new round owns its own cue.
      if (generation !== undefined && generation !== this.recordingGeneration) return;
      if (id === this.bonusId && performance.now() <= deadline && this.output?.ctx.state === "running") {
        this.playCue(BONUS_NOTES, false, send);
      }
    });
  }

  private playCue(notes: typeof START_NOTES, stopOnKey: boolean, send: RecordingSend | undefined) {
    this.stopPreview();
    if (!this.enabled || !this.output) return;
    const { ctx, master } = this.output;
    this.fadeCue();
    try {
      // Synthesize the cue even when the keyboard samples are still loading.
      const cue = ctx.createGain();
      cue.connect(master);
      this.activeCue = { node: cue, stopOnKey };
      const now = ctx.currentTime;
      schedule(send?.(cue, "master"), () => {
        // Both start notes share one gain. Keep it connected through the last note.
        let last: OscillatorNode | undefined;
        for (const { hz, offset, level, duration } of notes) {
          const start = now + offset;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(hz, start);
          gain.gain.setValueAtTime(0, start);
          gain.gain.linearRampToValueAtTime(level, start + 0.003);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
          osc.connect(gain).connect(cue);
          osc.start(start);
          osc.stop(start + duration);
          last = osc;
        }
        return last;
      });
    } catch {
      // Keep accepting input even if the audio device is unavailable.
      this.fadeCue();
    }
  }

  private fadeCue() {
    if (!this.activeCue || !this.output) return;
    // Fade the entire cue, including any note that has not started yet.
    try {
      this.activeCue.node.gain.setTargetAtTime(0, this.output.ctx.currentTime, 0.002);
    } catch {
      // The previous device may be gone by the time the first key arrives.
    }
    this.activeCue = null;
  }

  public press(code: string, key: string, kind: KeySound) {
    this.stopPreview();
    if (this.activeCue?.stopOnKey) this.fadeCue();
    if (!this.enabled) return;
    try {
      this.playKey(code, key, kind, kind === "start" ? undefined : this.sendToRecording);
    } catch {
      // An unavailable audio device must never discard an accepted keystroke.
    }
  }

  private playKey(code: string, key: string, kind: KeySound, send: RecordingSend | undefined) {
    // A real keydown is also a user gesture. The context may have been lost
    // since the start button, e.g. when switching audio devices or tabs.
    this.checkOutput();
    if (!this.output) void this.prepare();
    if (!this.output) return;
    if (kind === "start" && !this.canPlayNow()) return;
    const { ctx, keys, miss } = this.output;
    if (ctx.state !== "running") void ctx.resume().catch(() => {});
    this.release(code);
    if (kind === "miss" && this.missSound !== "low") {
      if (this.missSound !== "silent") missTone(this.output, this.missSound, send);
      return;
    }
    const bank = this.banks.get(this.keyboard);
    if (!bank) {
      // Click immediately while the recording is unavailable. Don't queue
      // late taps, or start a new network request for every failed keystroke.
      const now = ctx.currentTime;
      const decay = kind === "miss" ? 0.24 : 0.032;
      const click = ctx.createOscillator();
      const gain = ctx.createGain();
      click.type = "triangle";
      click.frequency.setValueAtTime(keySounds[kind].fallbackHz, now);
      click.frequency.exponentialRampToValueAtTime(220, now + 0.018);
      gain.gain.setValueAtTime(kind === "miss" ? 0.5 : 0.3, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + decay);
      click.connect(gain).connect(kind === "miss" ? miss : keys);
      schedule(send?.(gain, kind === "miss" ? "miss" : "keys"), () => {
        click.start(now);
        click.stop(now + decay + 0.002);
        return click;
      });
      if (kind === "start") this.previewAndStart.push(click);
      if (now >= this.retryKeysAt) {
        this.retryKeysAt = now + 2;
        void this.loadKeys(ctx);
      }
      return;
    }
    const now = ctx.currentTime;
    const { press, release } = recordedKey(this.output, bank, key, kind, now, send);
    if (kind === "start") {
      // The same short stroke for a tap, a held Space or a retry. No keyup required.
      this.previewAndStart.push(press);
      this.previewAndStart.push(release(now + 0.052));
      return;
    }
    // Recover from lost keyup events, without doubling the click on a late release.
    this.held.set(code, {
      timer: window.setTimeout(() => this.release(code), 225),
      release,
    });
  }

  public release(code: string) {
    const held = this.held.get(code);
    if (!held) return;
    window.clearTimeout(held.timer);
    this.held.delete(code);
    try {
      held.release();
    } catch {
      // The device used for the press can disappear before keyup.
    }
  }

  public cancelPending() {
    this.bonusId++;
    this.stopPreview();
    this.fadeCue();
    for (const held of this.held.values()) window.clearTimeout(held.timer);
    this.held.clear();
  }

  public playFinish() {
    this.cancelPending();
    if (!this.enabled || !this.output) return;
    const { ctx, master } = this.output;
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    try {
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = now + idx * 0.07;
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.2, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.28);
        osc.connect(gain);
        gain.connect(master);
        osc.start(start);
        osc.stop(start + 0.3);
      });
    } catch {
      // The score still has to reach the result screen.
    }
  }
}

export const soundEngine = new SoundEngine();
