const STORAGE_KEY = "dakenbu_sound_enabled";
const KEYBOARD_KEY = "dakenbu_sound_keyboard";
const MISS_KEY = "dakenbu_sound_miss";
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

function createOutput(ctx: AudioContext) {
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
  master.connect(limiter).connect(ctx.destination);

  const keys = ctx.createGain();
  keys.gain.value = 0.62;
  const direct = ctx.createGain();
  direct.gain.value = 0.95;
  keys.connect(filter(ctx, "highshelf", 2900, -1.4))
    .connect(filter(ctx, "lowpass", 12500)).connect(direct).connect(master);
  const miss = filter(ctx, "lowpass", 1750);
  miss.connect(keys);
  return { ctx, master, keys, miss };
}

function addReflections(output: ReturnType<typeof createOutput>, impulse: AudioBuffer) {
  const { ctx, keys, master } = output;
  const room = ctx.createConvolver();
  room.normalize = false;
  room.buffer = impulse;
  const wet = ctx.createGain();
  // The stereo impulse is stored at 8x gain at 48 kHz. Compensate for resampling.
  wet.gain.value = 48000 / ctx.sampleRate / 8;
  keys.connect(filter(ctx, "lowpass", 7500))
    .connect(filter(ctx, "highshelf", 2300, -0.8)).connect(room).connect(wet).connect(master);
}

// Let the cue carry past the next key click without a loud initial spike.
// The square wave needs a shorter tail than the sine.
function missTone(output: ReturnType<typeof createOutput>, sound: "pop" | "buzz") {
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
  osc.start(now);
  osc.stop(end);
  return osc;
}

function recordedKey(output: ReturnType<typeof createOutput>, bank: KeyBank, key: string, kind: KeySound, start: number) {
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
    src.start(when, (index * 2 + part) * SAMPLE_SECONDS, SAMPLE_SECONDS);
    return src;
  };
  return {
    press: tap(0, start, level, rate),
    release: (when = ctx.currentTime) =>
      tap(1, Math.max(when, start + 0.023), level * keySounds[kind].release, rate * 0.986),
  };
}

class SoundEngine {
  private output: ReturnType<typeof createOutput> | null = null;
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
  private storageError = false;
  private settings?: SoundSettings;
  private readonly listeners = new Set<() => void>();

  constructor() {
    try {
      if (typeof window === "undefined") return;
      this.enabled = window.localStorage.getItem(STORAGE_KEY) !== "false";
      const saved = window.localStorage.getItem(KEYBOARD_KEY);
      if (saved && Object.hasOwn(samples, saved)) this.keyboard = saved as KeyboardSound;
      const miss = window.localStorage.getItem(MISS_KEY);
      this.missSound = missSounds.find(sound => sound === miss) ?? this.missSound;
    } catch {
      // Browsers can disable storage even when audio is available.
      this.storageError = true;
    }
  }

  public hasStorageError() {
    return this.storageError;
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
    this.save(KEYBOARD_KEY, keyboard);
    return this.playPreview("hit");
  }

  public selectMissSound(sound: MissSound) {
    this.cancelPending();
    this.missSound = sound;
    this.save(MISS_KEY, sound);
    if (sound !== "silent") return this.playPreview(sound);
  }

  private save(key: string, value: string) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Keep the in-memory setting for this page.
      this.storageError = true;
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
    this.save(STORAGE_KEY, String(value));
    if (!value) this.cancelPending();
    if (this.output) this.output.master.gain.value = value ? 1 : 0;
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
      const resumed = ctx.state === "running" ? undefined : ctx.resume().catch(() => {});
      const keys = this.loadKeys(ctx);
      const reflections = this.reflections.load(async bytes => addReflections(output, await ctx.decodeAudioData(bytes)));
      return { output, resumed, keys, reflections };
    } catch {
      // Audio is optional. Starting a game must work without an output device.
    }
  }

  public async prepare() {
    const audio = this.prepareOutput();
    if (audio) await Promise.all([audio.resumed, audio.keys, audio.reflections]);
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
    if (skipIfSuspended && !this.canPlayNow()) return this.stopPreview();
    this.playCue(START_NOTES, true);
  }

  public playBonus() {
    if (!this.enabled) return;
    this.checkOutput();
    // A bonus may be the first key after a device change or a suspended tab.
    // Resume now, but never replay a stale award after a slow recovery.
    const resume = this.output?.ctx.state === "running" ? undefined : this.prepareOutput()?.resumed;
    const id = ++this.bonusId;
    if (!resume) {
      if (this.output?.ctx.state === "running") this.playCue(BONUS_NOTES, false);
      return;
    }
    const deadline = performance.now() + 80;
    void resume.then(() => {
      if (id === this.bonusId && performance.now() <= deadline && this.output?.ctx.state === "running") {
        this.playCue(BONUS_NOTES, false);
      }
    });
  }

  private playCue(notes: typeof START_NOTES, stopOnKey: boolean) {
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
      }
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
      this.playKey(code, key, kind);
    } catch {
      // An unavailable audio device must never discard an accepted keystroke.
    }
  }

  private playKey(code: string, key: string, kind: KeySound) {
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
      if (this.missSound !== "silent") missTone(this.output, this.missSound);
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
      click.start(now);
      click.stop(now + decay + 0.002);
      if (kind === "start") this.previewAndStart.push(click);
      if (now >= this.retryKeysAt) {
        this.retryKeysAt = now + 2;
        void this.loadKeys(ctx);
      }
      return;
    }
    const now = ctx.currentTime;
    const { press, release } = recordedKey(this.output, bank, key, kind, now);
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
