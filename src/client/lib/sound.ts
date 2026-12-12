const STORAGE_KEY = "dakenbu_sound_enabled";

class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: AudioNode | null = null;
  private clickNoiseBuffer: AudioBuffer | null = null;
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
      // Gentle compressor keeps rapid typing punchy without clipping
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-10, ctx.currentTime);
      comp.knee.setValueAtTime(12, ctx.currentTime);
      comp.ratio.setValueAtTime(4, ctx.currentTime);
      comp.attack.setValueAtTime(0.002, ctx.currentTime);
      comp.release.setValueAtTime(0.06, ctx.currentTime);
      comp.connect(ctx.destination);
      this.ctx = ctx;
      this.master = comp;
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return this.master ? { ctx: this.ctx, out: this.master } : null;
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.clickNoiseBuffer && this.clickNoiseBuffer.sampleRate === ctx.sampleRate) {
      return this.clickNoiseBuffer;
    }
    const length = Math.floor(ctx.sampleRate * 0.03);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      const env = Math.exp(-i / (length * 0.22));
      data[i] = (Math.random() * 2 - 1) * env;
    }
    this.clickNoiseBuffer = buffer;
    return buffer;
  }

  /**
   * 3-layer tactile mechanical keystroke ("カッ・トン" with solid bottom-out thock).
   */
  public playKeyHit(combo: number): void {
    const audio = this.getAudio();
    if (!audio) return;
    const { ctx, out } = audio;
    const now = ctx.currentTime;
    // Slight organic per-key pitch jitter (±4%) so rapid typing feels physical
    const jitter = 0.96 + Math.random() * 0.08;

    // Layer 1: Tactile switch snap & keycap strike (0ms - 16ms)
    const snap = ctx.createBufferSource();
    snap.buffer = this.getNoiseBuffer(ctx);
    const snapFilter = ctx.createBiquadFilter();
    snapFilter.type = "bandpass";
    snapFilter.frequency.setValueAtTime((2600 + Math.min(combo, 25) * 14) * jitter, now);
    snapFilter.Q.setValueAtTime(1.1, now);

    const snapGain = ctx.createGain();
    snapGain.gain.setValueAtTime(0.42, now);
    snapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.018);

    snap.connect(snapFilter);
    snapFilter.connect(snapGain);
    snapGain.connect(out);
    snap.start(now);
    snap.stop(now + 0.02);

    // Layer 2: Solid low-mid bottom-out "THOCK" (0ms - 52ms)
    const thock = ctx.createOscillator();
    const thockGain = ctx.createGain();
    thock.type = "sine";
    thock.frequency.setValueAtTime(240 * jitter, now);
    thock.frequency.exponentialRampToValueAtTime(68 * jitter, now + 0.045);

    thockGain.gain.setValueAtTime(0.58, now);
    thockGain.gain.exponentialRampToValueAtTime(0.001, now + 0.052);

    thock.connect(thockGain);
    thockGain.connect(out);
    thock.start(now);
    thock.stop(now + 0.055);

    // Layer 3: Keycap plastic body resonance (4ms - 36ms)
    const body = ctx.createOscillator();
    const bodyGain = ctx.createGain();
    body.type = "triangle";
    body.frequency.setValueAtTime((620 + Math.min(combo, 30) * 4) * jitter, now + 0.003);
    body.frequency.exponentialRampToValueAtTime(210 * jitter, now + 0.032);

    bodyGain.gain.setValueAtTime(0.24, now + 0.003);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.036);

    body.connect(bodyGain);
    bodyGain.connect(out);
    body.start(now + 0.003);
    body.stop(now + 0.038);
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
    osc.frequency.exponentialRampToValueAtTime(78, now + 0.09);

    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(520, now);

    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);

    osc.connect(lp);
    lp.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  public playWordClear(): void {
    const audio = this.getAudio();
    if (!audio) return;
    const { ctx, out } = audio;
    const now = ctx.currentTime;
    const notes = [659.25, 880]; // E5 -> A5

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = now + idx * 0.045;
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.18, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.12);
      osc.connect(gain);
      gain.connect(out);
      osc.start(start);
      osc.stop(start + 0.13);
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
      gain.gain.setValueAtTime(0.22, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.3);
      osc.connect(gain);
      gain.connect(out);
      osc.start(start);
      osc.stop(start + 0.32);
    });
  }
}

export const soundEngine = new SoundEngine();
