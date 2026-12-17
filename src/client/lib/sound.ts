const STORAGE_KEY = "dakenbu_sound_enabled";
const KEY_BANK = new URL("../audio/mechanical-keys.wav", import.meta.url);
const REFLECTIONS = new URL("../audio/desk-reflections.wav", import.meta.url);

// Each key has two adjacent 80 ms samples, down then up. Keep repeated letters consistent.
const SAMPLE_SECONDS = 0.08;
const KEY_GROUPS = ["dtj", "wgv", "np", "ey", "oz", "kh", "am", "rq", "bc", "il", "ux", "fs"];
// Short C5–G5 pickup. The second note ends 160 ms after the game begins.
const START_NOTES = [
  { hz: 523.25, offset: 0, level: 0.10, duration: 0.08 },
  { hz: 783.99, offset: 0.055, level: 0.12, duration: 0.105 },
];
type KeySound = "hit" | "miss" | "clear";
type HeldKey = { timer: number; release: () => void };

// Share one fetch across preview mounts. Let the next load retry a failed asset.
function audioFile(url: URL) {
  let request: Promise<ArrayBuffer | null> | undefined;
  let started = false;

  function preload() {
    request ??= fetch(url)
      .then(response => response.ok ? response.arrayBuffer() : null)
      .catch(() => null);
    return request;
  }

  async function load(install: (bytes: ArrayBuffer) => Promise<void>) {
    if (started) return;
    started = true;
    try {
      const bytes = await preload();
      if (bytes) {
        await install(bytes);
        return;
      }
    } catch {
      // A decoding error must not interrupt the game or the other sound path.
    }
    started = false;
    request = undefined;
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
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -8;
  limiter.knee.value = 10;
  limiter.ratio.value = 3.5;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.045;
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

class SoundEngine {
  private output: ReturnType<typeof createOutput> | null = null;
  private bank: AudioBuffer | null = null;
  private startCue: GainNode | null = null;
  private readonly samples = audioFile(KEY_BANK);
  private reflections = audioFile(REFLECTIONS);
  private retryKeysAt = 0;
  private readonly held = new Map<string, HeldKey>();
  private enabled = true;

  constructor() {
    try {
      if (typeof window !== "undefined") this.enabled = window.localStorage.getItem(STORAGE_KEY) !== "false";
    } catch {
      // Browsers can disable storage even when audio is available.
    }
  }

  public isEnabled() {
    return this.enabled;
  }

  public setEnabled(value: boolean) {
    this.enabled = value;
    try {
      window.localStorage.setItem(STORAGE_KEY, String(value));
    } catch {
      // Keep the in-memory setting for this page.
    }
    if (!value) this.cancelPending();
    if (this.output) this.output.master.gain.value = value ? 1 : 0;
    if (value) void this.prepare();
  }

  private loadKeys(ctx?: AudioContext) {
    return this.samples.load(async bytes => {
      // Decode at the native rate on the ready screen without opening a speaker.
      const decoder = ctx ?? new window.OfflineAudioContext(1, 1, 32000);
      this.bank = await decoder.decodeAudioData(bytes);
    });
  }

  public preload() {
    if (!this.enabled || this.output || typeof window === "undefined") return;
    if (!window.AudioContext && !("webkitAudioContext" in window)) return;
    if (window.OfflineAudioContext) void this.loadKeys();
    else void this.samples.preload();
    // ConvolverNode requires the playback sample rate, which we don't know yet.
    void this.reflections.preload();
  }

  public async prepare() {
    if (!this.enabled || typeof window === "undefined") return;
    try {
      if (this.output?.ctx.state === "closed") {
        this.cancelPending();
        this.output = null;
        this.retryKeysAt = 0; // The replacement context starts its clock at zero.
        // Reconnect the convolver at the new output device's sample rate.
        this.reflections = audioFile(REFLECTIONS);
      }
      if (!this.output) {
        const AudioCtx = window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        this.output = createOutput(new AudioCtx({ latencyHint: "interactive" }));
      }
      const output = this.output;
      const { ctx } = output;
      if (ctx.state !== "running") void ctx.resume().catch(() => {});
      await Promise.all([
        this.loadKeys(ctx),
        this.reflections.load(async bytes => addReflections(output, await ctx.decodeAudioData(bytes))),
      ]);
    } catch {
      // Audio is optional. Starting a game must work without an output device.
    }
  }

  public playStart() {
    if (!this.enabled || !this.output) return;
    const { ctx, master } = this.output;
    this.fadeStart();
    try {
      // Synthesize the cue even when the keyboard samples are still loading.
      const cue = ctx.createGain();
      cue.connect(master);
      this.startCue = cue;
      const now = ctx.currentTime;
      for (const { hz, offset, level, duration } of START_NOTES) {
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
      // The first question must remain playable even if audio is unavailable.
      this.fadeStart();
    }
  }

  private fadeStart() {
    if (!this.startCue || !this.output) return;
    // Fade both notes together, including a second note that hasn't started yet.
    this.startCue.gain.setTargetAtTime(0, this.output.ctx.currentTime, 0.002);
    this.startCue = null;
  }

  public press(code: string, key: string, kind: KeySound) {
    this.fadeStart();
    if (!this.enabled) return;
    // A real keydown is also a user gesture. The context may have been lost
    // since the start button, e.g. when switching audio devices or tabs.
    if (!this.output || this.output.ctx.state === "closed") void this.prepare();
    if (!this.output) return;
    const { ctx, keys, miss } = this.output;
    if (ctx.state !== "running") void ctx.resume().catch(() => {});
    this.release(code);
    const bank = this.bank;
    if (!bank) {
      // Click immediately while the recording is unavailable. Don't queue
      // late taps, or start a new network request for every failed keystroke.
      const now = ctx.currentTime;
      const click = ctx.createOscillator();
      const gain = ctx.createGain();
      click.type = "triangle";
      click.frequency.setValueAtTime(kind === "miss" ? 680 : kind === "clear" ? 1200 : 1560, now);
      click.frequency.exponentialRampToValueAtTime(220, now + 0.018);
      gain.gain.setValueAtTime(0.3, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);
      click.connect(gain).connect(kind === "miss" ? miss : keys);
      click.start(now);
      click.stop(now + 0.034);
      if (now >= this.retryKeysAt) {
        this.retryKeysAt = now + 2;
        void this.loadKeys(ctx);
      }
      return;
    }
    const letter = key.toLowerCase();
    const charCode = letter.charCodeAt(0);
    const group = KEY_GROUPS.findIndex(letters => letters.includes(letter));
    const index = group < 0 ? charCode % KEY_GROUPS.length : group;
    const normalRate = 1 + ((charCode % 9) - 4) * 0.008;
    const rate = kind === "clear" ? 0.89 : kind === "miss" ? 0.735 : normalRate;
    const level = kind === "clear" ? 1.085 : kind === "miss" ? 0.81 : 1;
    const start = ctx.currentTime;
    const tap = (part: 0 | 1, when: number, volume: number, speed: number) => {
      const src = ctx.createBufferSource();
      src.buffer = bank;
      src.playbackRate.value = speed;
      const gain = ctx.createGain();
      gain.gain.value = volume;
      src.connect(gain).connect(kind === "miss" ? miss : keys);
      src.start(when, (index * 2 + part) * SAMPLE_SECONDS, SAMPLE_SECONDS);
    };
    tap(0, start, level, rate);
    // Recover from lost keyup events, without doubling the click on a late release.
    this.held.set(code, {
      timer: window.setTimeout(() => this.release(code), 225),
      release: () => {
        const when = Math.max(ctx.currentTime, start + 0.023);
        tap(1, when, level * (kind === "miss" ? 0.46 : 0.88), rate * 0.986);
      },
    });
  }

  public release(code: string) {
    const held = this.held.get(code);
    if (!held) return;
    window.clearTimeout(held.timer);
    this.held.delete(code);
    held.release();
  }

  public cancelPending() {
    this.fadeStart();
    for (const held of this.held.values()) window.clearTimeout(held.timer);
    this.held.clear();
  }

  public playFinish() {
    this.cancelPending();
    if (!this.enabled || !this.output) return;
    const { ctx, master } = this.output;
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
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
  }
}

export const soundEngine = new SoundEngine();
