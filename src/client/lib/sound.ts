const STORAGE_KEY = "dakenbu_sound_enabled";

interface KeyVoiceSpec {
  bodyFreq: number;
  clackFreq: number;
  snapFreq: number;
  reboundDelay: number;
  brightness: number;
}

// 8 subtly different physical key profiles (models PBT keycaps across different rows/positions)
const KEY_VOICE_SPECS: KeyVoiceSpec[] = [
  { bodyFreq: 350, clackFreq: 1320, snapFreq: 3300, reboundDelay: 0.0095, brightness: 0.95 },
  { bodyFreq: 390, clackFreq: 1480, snapFreq: 3650, reboundDelay: 0.0085, brightness: 1.05 },
  { bodyFreq: 425, clackFreq: 1620, snapFreq: 3900, reboundDelay: 0.0105, brightness: 1.0 },
  { bodyFreq: 365, clackFreq: 1240, snapFreq: 3150, reboundDelay: 0.009, brightness: 0.9 },
  { bodyFreq: 405, clackFreq: 1550, snapFreq: 3750, reboundDelay: 0.011, brightness: 1.08 },
  { bodyFreq: 335, clackFreq: 1390, snapFreq: 3400, reboundDelay: 0.0088, brightness: 0.96 },
  { bodyFreq: 445, clackFreq: 1710, snapFreq: 4050, reboundDelay: 0.0098, brightness: 1.04 },
  { bodyFreq: 380, clackFreq: 1420, snapFreq: 3500, reboundDelay: 0.0102, brightness: 0.98 },
];

// Deterministic fast PRNG for crisp reproducible keycap buffers
function createPrng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

/**
 * Physical-modeling synthesis of a real tactile mechanical keystroke:
 * - Short micro-transient switch snap (no lingering airy hiss)
 * - Inharmonic damped PBT keycap clack modes (dry plastic "カッ")
 * - Tight woody/plate bottom-out knock (340-440Hz, dry "コト")
 * - Subtle keycap rebound tick (~9-11ms later)
 */
function synthesizeKeycapBuffer(ctx: AudioContext, spec: KeyVoiceSpec, seed: number): AudioBuffer {
  const sr = ctx.sampleRate;
  const durationSec = 0.048;
  const length = Math.floor(sr * durationSec);
  const buffer = ctx.createBuffer(1, length, sr);
  const data = buffer.getChannelData(0);
  const rand = createPrng(seed);

  // Simple 1-pole state variables to shape short transient noise cleanly
  let lpPrev = 0;
  let hpPrev = 0;
  let hpOut = 0;

  let peak = 0;
  for (let i = 0; i < length; i++) {
    const t = i / sr;
    const rawNoise = rand();

    // Band-limited crisp impulse noise (passes ~1kHz - 5kHz, removes muddy sub & harsh hiss)
    lpPrev += 0.42 * (rawNoise - lpPrev);
    hpOut = 0.82 * (hpOut + lpPrev - hpPrev);
    hpPrev = lpPrev;

    // 1. Tactile switch leaf snap (0ms - 4ms, very sharp)
    const snapEnv = Math.exp(-t / 0.0014);
    const snapTone =
      Math.sin(2 * Math.PI * spec.snapFreq * t) * 0.45 +
      hpOut * 1.35 * spec.brightness;
    const snap = snapTone * snapEnv;

    // 2. Dry PBT keycap plastic clack (inharmonic modes 1.0 + 1.63 + 2.41)
    const clackEnv = Math.exp(-t / 0.0046);
    const clack =
      (Math.sin(2 * Math.PI * spec.clackFreq * t) * 0.65 +
        Math.sin(2 * Math.PI * spec.clackFreq * 1.63 * t) * 0.35 +
        Math.sin(2 * Math.PI * spec.clackFreq * 2.41 * t) * 0.18) *
      clackEnv;

    // 3. Tight plate/desk bottom-out knock (starts ~1.8ms after initial finger touch)
    const tb = t - 0.0018;
    let body = 0;
    if (tb > 0) {
      const bodyEnv = Math.exp(-tb / 0.0078);
      const pitchDrop = 1 - Math.min(tb / 0.04, 1) * 0.18;
      body =
        (Math.sin(2 * Math.PI * spec.bodyFreq * pitchDrop * tb) * 0.72 +
          Math.sin(2 * Math.PI * spec.bodyFreq * 2.19 * tb) * 0.32 +
          hpOut * 0.45 * Math.exp(-tb / 0.003)) *
        bodyEnv;
    }

    // 4. Subtle keycap rebound micro-clack (~9-11ms later)
    const tr = t - spec.reboundDelay;
    let rebound = 0;
    if (tr > 0) {
      const rEnv = Math.exp(-tr / 0.0028);
      rebound =
        (Math.sin(2 * Math.PI * spec.clackFreq * 1.18 * tr) * 0.25 + hpOut * 0.45) * rEnv;
    }

    const sample = snap * 0.55 + clack * 0.55 + body * 0.72 + rebound * 0.32;
    data[i] = sample;
    const abs = Math.abs(sample);
    if (abs > peak) peak = abs;
  }

  // Normalize peak cleanly
  if (peak > 0) {
    const scale = 0.92 / peak;
    for (let i = 0; i < length; i++) {
      data[i] *= scale;
    }
  }

  return buffer;
}

class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: AudioNode | null = null;
  private keyBuffers: AudioBuffer[] = [];
  private spaceBuffer: AudioBuffer | null = null;
  private lastVoiceIdx = -1;
  private enabled = true;

  constructor() {
    if (typeof window !== "undefined") {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === "false") this.enabled = false;
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(val: boolean): void {
    this.enabled = val;
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, String(val));
    }
  }

  private getAudio(): { ctx: AudioContext; out: AudioNode } | null {
    if (!this.enabled || typeof window === "undefined") return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      const ctx = new AudioCtx();

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-8, ctx.currentTime);
      comp.knee.setValueAtTime(10, ctx.currentTime);
      comp.ratio.setValueAtTime(3.5, ctx.currentTime);
      comp.attack.setValueAtTime(0.001, ctx.currentTime);
      comp.release.setValueAtTime(0.045, ctx.currentTime);
      comp.connect(ctx.destination);

      this.ctx = ctx;
      this.master = comp;

      // Pre-bake 8 organic keycap buffers + 1 deeper space/enter stabilizer buffer
      this.keyBuffers = KEY_VOICE_SPECS.map((spec, i) =>
        synthesizeKeycapBuffer(ctx, spec, 1009 + i * 7919),
      );
      this.spaceBuffer = synthesizeKeycapBuffer(
        ctx,
        { bodyFreq: 255, clackFreq: 1020, snapFreq: 2700, reboundDelay: 0.012, brightness: 0.88 },
        99991,
      );
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return this.master ? { ctx: this.ctx, out: this.master } : null;
  }

  public playKeyHit(_combo: number): void {
    const audio = this.getAudio();
    if (!audio || this.keyBuffers.length === 0) return;
    const { ctx, out } = audio;
    const now = ctx.currentTime;

    // Pick a different keycap profile from the previous strike for organic realism
    let idx = Math.floor(Math.random() * this.keyBuffers.length);
    if (idx === this.lastVoiceIdx) {
      idx = (idx + 1) % this.keyBuffers.length;
    }
    this.lastVoiceIdx = idx;

    const src = ctx.createBufferSource();
    src.buffer = this.keyBuffers[idx];
    src.playbackRate.setValueAtTime(0.96 + Math.random() * 0.08, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.72 + Math.random() * 0.1, now);

    src.connect(gain);
    gain.connect(out);
    src.start(now);
  }

  public playKeyMiss(): void {
    const audio = this.getAudio();
    if (!audio) return;
    const { ctx, out } = audio;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(155, now);
    osc.frequency.exponentialRampToValueAtTime(82, now + 0.085);

    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(480, now);

    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    osc.connect(lp);
    lp.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + 0.095);
  }

  public playWordClear(): void {
    const audio = this.getAudio();
    if (!audio) return;
    const { ctx, out } = audio;
    const now = ctx.currentTime;

    // Heavier Enter-key clack + subtle crisp completion chime
    if (this.spaceBuffer) {
      const enter = ctx.createBufferSource();
      enter.buffer = this.spaceBuffer;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.82, now);
      enter.connect(g);
      g.connect(out);
      enter.start(now);
    }

    const notes = [659.25, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = now + 0.015 + idx * 0.045;
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.11, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.11);
      osc.connect(gain);
      gain.connect(out);
      osc.start(start);
      osc.stop(start + 0.12);
    });
  }

  public playFinish(): void {
    const audio = this.getAudio();
    if (!audio) return;
    const { ctx, out } = audio;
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
      gain.connect(out);
      osc.start(start);
      osc.stop(start + 0.3);
    });
  }
}

export const soundEngine = new SoundEngine();
