import { afterEach, describe, expect, it, vi } from "vitest";

async function setup(enabled = true) {
  vi.resetModules();
  vi.useFakeTimers();
  const taps: { rate: number; when: number; offset: number; duration: number }[] = [];
  const tone = vi.fn();
  const stopTone = vi.fn();
  const pitch = vi.fn();
  const fade = vi.fn();
  const attack = vi.fn();
  const stored = new Map([["dakenbu_sound_enabled", String(enabled)]]);
  const fetchFile = vi.fn(async (_url: URL) => new Response(new Uint8Array(8)));
  const param = () => ({
    value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(),
    linearRampToValueAtTime: attack, setTargetAtTime: fade,
  });
  const node = () => ({ connect: (target: unknown) => target });

  class TestContext {
    currentTime = 1;
    sampleRate = 48000;
    state = "running";
    destination = node();
    createGain = () => ({ ...node(), gain: param() });
    createBiquadFilter = () => ({ ...node(), frequency: param(), Q: param(), gain: param() });
    createDynamicsCompressor = () => ({
      ...node(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param(),
    });
    createConvolver = node;
    decodeAudioData = async () => ({});
    createOscillator() {
      return { ...node(), frequency: { ...param(), setValueAtTime: pitch }, start: tone, stop: stopTone };
    }
    createBufferSource() {
      const playbackRate = param();
      return {
        ...node(), playbackRate,
        start: (when: number, offset: number, duration: number) => {
          taps.push({ rate: playbackRate.value, when, offset, duration });
        },
      };
    }
  }

  vi.stubGlobal("window", {
    AudioContext: TestContext,
    localStorage: { getItem: stored.get.bind(stored), setItem: stored.set.bind(stored) },
    setTimeout, clearTimeout,
  });
  vi.stubGlobal("fetch", fetchFile);
  const { soundEngine: sound } = await import("./sound");
  return { sound, stored, taps, tone, stopTone, pitch, fade, attack, fetchFile };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("close mechanical key sounds", () => {
  it("prepares the first press before start, without opening the audio device", async () => {
    const { sound, taps } = await setup();
    const decode = vi.fn(async () => ({}));
    window.OfflineAudioContext = class {
      decodeAudioData = decode;
    } as unknown as typeof OfflineAudioContext;
    sound.preload();
    sound.preload();
    await vi.advanceTimersByTimeAsync(1);
    expect(decode).toHaveBeenCalledTimes(1);
    const starting = sound.prepare();
    sound.press("KeyH", "h", "hit");
    expect(taps).toHaveLength(1);
    await starting;
  });

  it("loads each asset once and pairs overlapping keys with their own releases", async () => {
    const { sound, fetchFile, taps } = await setup();
    sound.preload();
    sound.preload();
    await sound.prepare();
    await sound.prepare();
    expect(fetchFile).toHaveBeenCalledTimes(2);
    sound.press("KeyD", "d", "hit");
    sound.press("KeyA", "a", "hit");
    sound.release("KeyA");
    sound.release("KeyD");
    vi.advanceTimersByTime(300);
    expect(taps).toHaveLength(4);
    expect(taps[0].offset).not.toBe(taps[1].offset);
    expect(taps[2].offset).toBeCloseTo(taps[1].offset + 0.08);
    expect(taps[3].offset).toBeCloseTo(taps[0].offset + 0.08);
    expect(taps[3].when).toBeCloseTo(1.023);
  });

  it("plays a short rising start cue without waiting for keyboard samples", async () => {
    const { sound, taps, tone, stopTone, pitch, attack } = await setup();
    const preparing = sound.prepare();
    expect(tone).not.toHaveBeenCalled();
    sound.playStart();
    expect(tone.mock.calls).toEqual([[1], [1.055]]);
    expect(pitch.mock.calls).toEqual([[523.25, 1], [783.99, 1.055]]);
    expect(attack).toHaveBeenCalledTimes(2);
    expect(stopTone).toHaveBeenCalledTimes(2);
    expect(stopTone.mock.calls[1][0]).toBeCloseTo(1.16);
    await preparing;
    expect(taps).toHaveLength(0);
    expect(tone).toHaveBeenCalledTimes(2);
  });

  it("fades the cue on the first keystroke and on abort, without dropping the first tap", async () => {
    const { sound, taps, tone, fade } = await setup();
    await sound.prepare();
    sound.playStart();
    sound.press("KeyD", "d", "hit");
    expect(fade).toHaveBeenCalledWith(0, 1, 0.002);
    expect(taps[0].when).toBe(1);
    sound.press("KeyA", "a", "hit");
    expect(fade).toHaveBeenCalledTimes(1);
    sound.cancelPending();
    sound.playStart();
    sound.cancelPending();
    expect(tone).toHaveBeenCalledTimes(4);
    expect(fade).toHaveBeenCalledTimes(2);
  });

  it("keeps the same key recording, changes tone for clears and misses, and plays four finish notes", async () => {
    const { sound, taps, tone } = await setup();
    await sound.prepare();
    for (const kind of ["hit", "hit", "clear", "miss"] as const) {
      sound.press("KeyD", "D", kind);
      sound.release("KeyD");
    }
    expect(taps[0]).toEqual(taps[2]);
    expect(taps[4].rate).toBeLessThan(taps[0].rate);
    expect(taps[6].rate).toBeLessThan(taps[4].rate);
    expect(tone).not.toHaveBeenCalled();
    sound.playFinish();
    expect(tone).toHaveBeenCalledTimes(4);
  });

  it("releases a stuck key only once and cancels pending sounds on blur or abort", async () => {
    const { sound, taps } = await setup();
    await sound.prepare();
    sound.press("KeyX", "x", "hit");
    vi.advanceTimersByTime(225);
    expect(taps).toHaveLength(2);
    sound.release("KeyX");
    sound.press("KeyD", "d", "hit");
    sound.cancelPending();
    vi.advanceTimersByTime(300);
    sound.release("KeyD");
    expect(taps).toHaveLength(3);
  });

  it("honors a stored mute without downloading sounds and silences pending releases", async () => {
    const { sound, stored, taps, tone, fetchFile } = await setup(false);
    sound.preload();
    await sound.prepare();
    sound.playStart();
    expect(fetchFile).not.toHaveBeenCalled();
    sound.setEnabled(true);
    await vi.advanceTimersByTimeAsync(1);
    sound.press("KeyD", "d", "hit");
    sound.setEnabled(false);
    sound.playStart();
    sound.release("KeyD");
    sound.press("KeyX", "x", "miss");
    sound.playFinish();
    vi.advanceTimersByTime(300);
    expect(taps).toHaveLength(1);
    expect(tone).not.toHaveBeenCalled();
    expect(stored.get("dakenbu_sound_enabled")).toBe("false");
  });

  it("keeps the direct sound when reflections fail and retries the missing file on restart", async () => {
    const { sound, fetchFile, taps } = await setup();
    fetchFile.mockResolvedValueOnce(new Response(new Uint8Array(8))).mockRejectedValueOnce(new Error());
    await sound.prepare();
    sound.press("KeyA", "a", "hit");
    expect(taps).toHaveLength(1);
    await sound.prepare();
    expect(fetchFile).toHaveBeenCalledTimes(3);
    expect(fetchFile.mock.calls[2][0].pathname).toMatch(/desk-reflections/);
  });

  it("can start without an audio device", async () => {
    const { sound, fetchFile, tone } = await setup();
    Reflect.deleteProperty(window, "AudioContext");
    await sound.prepare();
    expect(() => sound.playStart()).not.toThrow();
    expect(fetchFile).not.toHaveBeenCalled();
    expect(tone).not.toHaveBeenCalled();
  });

  it("plays the synthesized start cue even if the recordings cannot load", async () => {
    const { sound, fetchFile, taps, tone } = await setup();
    fetchFile.mockResolvedValue(new Response(null, { status: 404 }));
    await sound.prepare();
    sound.press("KeyD", "d", "hit");
    expect(taps).toHaveLength(0);
    sound.playStart();
    expect(tone).toHaveBeenCalledTimes(2);
  });
});
