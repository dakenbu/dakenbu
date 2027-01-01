import { afterEach, describe, expect, it, vi } from "vitest";
import mechanicalKeys from "../audio/mechanical-keys.wav?inline";

async function setup(enabled = true, keyboard?: string, storageBlocked = false, miss?: string, blockedRead?: string) {
  vi.resetModules();
  vi.useFakeTimers();
  const taps: { rate: number; level: number; when: number; offset: number; duration: number; path?: string }[] = [];
  const stopPreview = vi.fn();
  const tone = vi.fn();
  const stopTone = vi.fn();
  const pitch = vi.fn();
  const fade = vi.fn();
  const attack = vi.fn();
  const decay = vi.fn();
  const stored = new Map([["dakenbu_sound_enabled", String(enabled)]]);
  if (keyboard) stored.set("dakenbu_sound_keyboard", keyboard);
  if (miss) stored.set("dakenbu_sound_miss", miss);
  const fetchFile = vi.fn(async (url: URL) => new Response(url.pathname));
  const param = () => ({
    value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(),
    linearRampToValueAtTime: attack, setTargetAtTime: fade,
  });
  const node = () => ({ connect: (target: unknown) => target });

  const contexts: TestContext[] = [];
  const initContext = vi.fn<(ctx: TestContext) => void>();
  class TestContext {
    constructor() { contexts.push(this); initContext(this); }
    currentTime = 1;
    sampleRate = 48000;
    state = "running";
    close = vi.fn(async () => { this.state = "closed"; });
    resume = vi.fn(async () => { this.state = "running"; });
    destination = node();
    createGain = () => ({ ...node(), gain: { ...param(), exponentialRampToValueAtTime: decay } });
    createBiquadFilter = () => ({ ...node(), frequency: param(), Q: param(), gain: param() });
    limiter = { ...node(), curve: new Float32Array(), oversample: "" };
    createWaveShaper = () => this.limiter;
    createConvolver = node;
    decodeAudioData = async (bytes: ArrayBuffer) => ({ path: new TextDecoder().decode(bytes) });
    createOscillator() {
      return { ...node(), frequency: { ...param(), setValueAtTime: pitch }, start: tone, stop: stopTone };
    }
    createBufferSource() {
      const playbackRate = param();
      let level = 1;
      return {
        playbackRate, stop: stopPreview, buffer: null as { path?: string } | null,
        connect(target: { gain?: { value: number } }) {
          level = target.gain?.value ?? 1;
          return target;
        },
        start(when: number, offset: number, duration: number) {
          taps.push({ rate: playbackRate.value, level, when, offset, duration, path: this.buffer?.path });
        },
      };
    }
  }

  vi.stubGlobal("window", {
    AudioContext: TestContext,
    get localStorage() {
      if (storageBlocked) throw new Error("Storage disabled");
      return {
        getItem(key: string) {
          if (key === blockedRead) throw new Error("Unavailable");
          return stored.get(key);
        },
        setItem: stored.set.bind(stored),
      };
    },
    setTimeout, clearTimeout,
  });
  vi.stubGlobal("fetch", fetchFile);
  const { soundEngine: sound } = await import("./sound");
  return { sound, stored, taps, stopPreview, tone, stopTone, pitch, fade, attack, decay, fetchFile, contexts, initContext };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("打鍵音の種類と試聴", () => {
  it.each(["enabled", "keyboard", "miss"] as const)("読み込めない %s だけ初期設定にし、同じ設定の保存で解消する", async key => {
    const { sound, stored } = await setup(false, "pantograph", false, "pop", "dakenbu_sound_" + key);
    expect(sound.getSettings()).toEqual({
      enabled: key === "enabled",
      keyboard: key === "keyboard" ? "mechanical" : "pantograph",
      miss: key === "miss" ? "buzz" : "pop",
    });
    expect([...stored.values()]).toEqual(["false", "pantograph", "pop"]);
    expect(sound.storageIssue(key)).toBe("read");
    if (key === "enabled") await sound.selectMissSound("silent");
    else sound.setEnabled(false);
    expect(sound.storageIssue(key)).toBe("read");
    if (key === "keyboard") await sound.selectKeyboard("pantograph");
    else if (key === "miss") await sound.selectMissSound("pop");
    else sound.setEnabled(false);
    expect(sound.hasStorageError()).toBe(false);
  });

  it("読み取り失敗と二つの保存失敗を個別に解消する", async () => {
    const { sound, stored } = await setup(true, undefined, false, undefined, "dakenbu_sound_enabled");
    const write = vi.spyOn(stored, "set").mockImplementation(() => { throw new Error("full"); });
    await sound.selectMissSound("silent");
    await sound.selectKeyboard("pantograph");
    expect(sound.storageIssue("enabled")).toBe("read");
    expect(sound.storageIssue("keyboard")).toBe("write");
    expect(sound.storageIssue("miss")).toBe("write");
    write.mockRestore();
    sound.setEnabled(false);
    expect(sound.storageIssue("enabled")).toBeUndefined();
    await sound.selectKeyboard("pantograph");
    expect(sound.storageIssue("keyboard")).toBeUndefined();
    expect(sound.storageIssue("miss")).toBe("write");
    await sound.selectMissSound("silent");
    expect(sound.hasStorageError()).toBe(false);
  });

  it("同時に開いている練習と使い方に同じ設定を通知し、閉じた方への通知を止める", async () => {
    const { sound } = await setup();
    const board = vi.fn(() => sound.getSettings());
    const guide = vi.fn(() => sound.getSettings());
    const stopBoard = sound.subscribe(board);
    const stopGuide = sound.subscribe(guide);
    const initial = sound.getSettings();
    expect(sound.getSettings()).toBe(initial);
    sound.setEnabled(false);
    await sound.selectMissSound("silent");
    expect(board).toHaveBeenCalledTimes(2);
    expect(board.mock.results[1].value).toBe(guide.mock.results[1].value);
    expect(board.mock.results[1].value).toEqual({ enabled: false, keyboard: "mechanical", miss: "silent" });
    expect(initial).toEqual({ enabled: true, keyboard: "mechanical", miss: "buzz" });
    stopGuide();
    await sound.selectKeyboard("pantograph");
    expect(guide).toHaveBeenCalledTimes(2);
    expect(board).toHaveLastReturnedWith({ enabled: false, keyboard: "pantograph", miss: "silent" });
    stopBoard();
  });

  it("先読みなしで通常の音量を保ち、重なった音のピークを対称に抑える", async () => {
    const { sound, contexts } = await setup();
    await sound.prepare();
    const { curve, oversample } = contexts[0].limiter;
    expect(oversample).toBe("none");
    const mid = (curve.length - 1) / 2;
    expect(curve[mid]).toBe(0);
    expect(curve[mid * 1.5]).toBe(0.5);
    expect(curve[mid * 2]).toBeLessThan(1);
    expect(curve[0]).toBe(-curve[mid * 2]);
    expect(curve.every((v, i) => i === 0 || v > curve[i - 1])).toBe(true);
  });

  it.each(["mechanical", "pantograph", "capacitive"])("保存した %s の音だけを準備し、押下と解放の両方に使う", async keyboard => {
    const { sound, fetchFile, taps } = await setup(true, keyboard);
    expect(sound.getKeyboard()).toBe(keyboard);
    sound.preload();
    await sound.prepare();
    expect(fetchFile).toHaveBeenCalledTimes(2);
    expect(taps).toHaveLength(0);
    sound.press("KeyA", "a", "hit");
    sound.release("KeyA");
    expect(taps).toHaveLength(2);
    for (const tap of taps) expect(tap.path).toContain(keyboard + "-keys.wav");
  });

  it("ミュート中は種類だけを保存し、オンに戻すまで読み込みも試聴もしない", async () => {
    const { sound, stored, fetchFile, taps } = await setup(false, "__proto__");
    expect(sound.getKeyboard()).toBe("mechanical");
    await sound.selectKeyboard("capacitive");
    expect(stored.get("dakenbu_sound_keyboard")).toBe("capacitive");
    expect(stored.get("dakenbu_sound_enabled")).toBe("false");
    expect(fetchFile).not.toHaveBeenCalled();
    sound.setEnabled(true);
    await sound.prepare();
    expect(taps).toHaveLength(0);
    sound.press("KeyF", "f", "clear");
    expect(taps[0].path).toContain("capacitive-keys");
  });

  it("保存できなくても音を選べて、試聴は最初の打鍵で止める", async () => {
    const { sound, taps, stopPreview } = await setup(true, undefined, true);
    expect(sound.getKeyboard()).toBe("mechanical");
    expect(sound.getMissSound()).toBe("buzz");
    expect(sound.hasStorageError()).toBe(true);
    await sound.selectKeyboard("pantograph");
    expect(sound.getKeyboard()).toBe("pantograph");
    expect(taps).toHaveLength(4);
    expect(taps.map(tap => tap.offset)).toEqual([0, 0.08, 0.16, 0.24]);
    expect(taps[0].path).toContain("pantograph-keys");
    sound.press("KeyD", "d", "hit");
    expect(stopPreview).toHaveBeenCalledTimes(4);
    expect(taps[4].duration).toBe(0.08);
    expect(taps[4].path).toBe(taps[0].path);
    await sound.selectKeyboard("mechanical");
    sound.release("KeyD");
    vi.advanceTimersByTime(300);
    expect(taps).toHaveLength(9);
    expect(taps[5].path).toContain("mechanical-keys");
  });

  it("遅れて届いた音で現在の試聴や打鍵を上書きせず、再選択にはキャッシュを使う", async () => {
    const { sound, taps, fetchFile } = await setup();
    let finish!: (response: Response) => void;
    fetchFile.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
    const first = sound.selectKeyboard("pantograph");
    await sound.selectKeyboard("capacitive");
    finish(new Response("pantograph-keys.wav"));
    await first;
    sound.press("KeyF", "f", "hit");
    expect(taps).toHaveLength(5);
    expect(taps.every(tap => tap.path?.includes("capacitive-keys"))).toBe(true);
    await sound.selectKeyboard("pantograph");
    expect(taps[5].path).toContain("pantograph-keys");
    expect(fetchFile).toHaveBeenCalledTimes(3);
  });

  it("試聴の一音が停止済みでも残りを止めて次の打鍵を受け付ける", async () => {
    const { sound, taps, stopPreview } = await setup();
    await sound.selectKeyboard("mechanical");
    stopPreview.mockImplementationOnce(() => { throw new DOMException("ended", "InvalidStateError"); });
    const before = taps.length;
    sound.press("KeyA", "a", "hit");
    expect(stopPreview).toHaveBeenCalledTimes(4);
    expect(taps).toHaveLength(before + 1);
    sound.stopPreview();
    expect(stopPreview).toHaveBeenCalledTimes(4);
  });

  it("試聴の準備中にオフにしてオンに戻しても、試聴は再開しない", async () => {
    const { sound, taps } = await setup();
    const loading = sound.selectKeyboard("pantograph");
    sound.setEnabled(false);
    sound.setEnabled(true);
    await loading;
    expect(taps).toHaveLength(0);
    sound.press("KeyF", "f", "hit");
    expect(taps[0].path).toContain("pantograph-keys");
  });

  it("読み込み済みの音でも、試聴は音声出力の再開を待つ", async () => {
    const { sound, contexts, taps } = await setup();
    await sound.prepare();
    const ctx = contexts[0];
    ctx.state = "suspended";
    let resume!: () => void;
    ctx.resume.mockImplementationOnce(() => new Promise<void>(resolve => {
      resume = () => {
        ctx.state = "running";
        resolve();
      };
    }));
    const preview = sound.selectKeyboard("mechanical");
    await vi.advanceTimersByTimeAsync(100);
    expect(taps).toHaveLength(0);
    resume();
    await preview;
    expect(taps).toHaveLength(4);
  });

  it("1秒以上待たされた試聴は鳴らさず、次の打鍵には選んだ音を使う", async () => {
    const { sound, taps, fetchFile } = await setup();
    let finish!: (response: Response) => void;
    fetchFile.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
    const preview = sound.selectKeyboard("capacitive");
    vi.advanceTimersByTime(1100);
    finish(new Response("capacitive-keys.wav"));
    await preview;
    expect(taps).toHaveLength(0);
    sound.press("KeyA", "a", "hit");
    expect(taps[0].path).toContain("capacitive-keys");
  });
});

describe("ミスしたときの音", () => {
  it.each([undefined, "invalid"])("保存値が %s なら初回の誤打から「ブッ」が鳴り、設定は書き込まない", async saved => {
    const { sound, pitch, taps, stored } = await setup(true, undefined, false, saved);
    expect(sound.getMissSound()).toBe("buzz");
    sound.press("KeyF", "f", "miss");
    sound.release("KeyF");
    await sound.prepare();
    sound.press("KeyJ", "j", "miss");
    sound.release("KeyJ");
    expect(pitch.mock.calls).toEqual([[165, 1], [165, 1]]);
    expect(taps).toHaveLength(0);
    expect(stored.get("dakenbu_sound_miss")).toBe(saved);
  });

  it.each(["pop", "buzz"] as const)("保存した %s を再選択せずに使える", async saved => {
    const { sound, pitch } = await setup(true, "mechanical", false, saved);
    expect(sound.getMissSound()).toBe(saved);
    sound.press("KeyF", "f", "miss");
    expect(pitch).toHaveBeenCalledWith(saved === "pop" ? 690 : 165, 1);
  });

  it.each([
    ["mechanical", 1.25], ["pantograph", 2.1], ["capacitive", 1.2],
  ] as const)("%s では低い打鍵音だけを増幅し、試聴と誤打に同じ音量を使う", async (keyboard, level) => {
    const { sound, taps } = await setup(true, keyboard);
    await sound.selectMissSound("low");
    for (const kind of ["miss", "hit", "clear"] as const) {
      sound.press("KeyD", "d", kind);
      sound.release("KeyD");
    }
    expect(taps.map(tap => tap.level)).toEqual([
      level, level * 0.72, level, level * 0.72, 1, 0.88, 1.085, 1.085 * 0.88,
    ]);
  });

  it("パンタグラフで低音が弱い録音を補正し、正打の音量は変えない", async () => {
    const { sound, taps } = await setup(true, "pantograph", false, "low");
    await sound.prepare();
    for (const key of ["f", "S", "d"]) {
      for (const kind of ["miss", "hit"] as const) {
        sound.press(key, key, kind);
        sound.release(key);
      }
    }
    expect(taps.filter((_, i) => i % 2 === 0).map(tap => tap.level)).toEqual([3.2, 1, 3.2, 1, 2.1, 1]);
  });

  it("保存した低い打鍵音を試聴・再生する", async () => {
    const { sound, taps, tone, contexts } = await setup(true, "capacitive", false, "low");
    expect(sound.getMissSound()).toBe("low");
    await sound.selectMissSound("low");
    sound.press("KeyD", "d", "miss");
    contexts[0].currentTime += 0.07;
    sound.release("KeyD");
    expect(tone).not.toHaveBeenCalled();
    expect(taps).toHaveLength(4);
    expect(taps.slice(0, 2)).toEqual(taps.slice(2));
    expect(taps[0].rate).toBeLessThan(1);
    expect(taps.every(tap => tap.path?.includes("capacitive-keys"))).toBe(true);
  });

  it.each([["pop", 690, 0.225], ["buzz", 165, 0.2]] as const)("%s は試聴と誤打で同じ音を1回鳴らし、キーを離しても鳴らない", async (miss, hz, level) => {
    const { sound, taps, pitch, stored, attack, decay, stopTone } = await setup(true, "pantograph");
    await sound.selectMissSound(miss);
    expect(sound.getMissSound()).toBe(miss);
    expect(stored.get("dakenbu_sound_miss")).toBe(miss);
    expect(stored.get("dakenbu_sound_keyboard")).toBe("pantograph");
    sound.press("KeyK", "k", "miss");
    sound.release("KeyK");
    vi.advanceTimersByTime(300);
    expect(pitch.mock.calls).toEqual([[hz, 1], [hz, 1]]);
    expect(attack.mock.calls).toEqual([[level, 1.003], [level, 1.003]]);
    // Both cues should still be audible 100 ms after a miss.
    expect(decay.mock.calls).toHaveLength(4);
    expect(decay.mock.calls.slice(0, 2)).toEqual(decay.mock.calls.slice(2));
    const [[tailLevel, tailTime], [endLevel, endTime]] = decay.mock.calls;
    expect(tailLevel).toBeGreaterThan(level * 0.1);
    expect(tailTime).toBeGreaterThan(1.1);
    expect(endLevel).toBeLessThan(0.001);
    expect(endTime).toBeGreaterThan(tailTime);
    // The real keydown also cancels the preview with an immediate stop().
    expect(stopTone.mock.calls).toEqual([[endTime], [], [endTime]]);
    expect(taps).toHaveLength(0);
    await sound.prepare();
    sound.press("KeyF", "f", "hit");
    sound.release("KeyF");
    expect(taps).toHaveLength(2);
    expect(taps[0].path).toContain("pantograph-keys");
  });

  it("録音を読み込む前の代替音でも誤打だけに余韻をつける", async () => {
    const { sound, decay, stopTone } = await setup(true, undefined, false, "low");
    for (const kind of ["hit", "miss", "clear"] as const) sound.press("KeyD", "d", kind);
    const [hit, miss, clear] = decay.mock.calls;
    expect(hit).toEqual([0.0001, 1.032]);
    expect(clear).toEqual(hit);
    expect(miss[1]).toBeGreaterThan(1.1);
    expect(stopTone.mock.calls[1][0]).toBeGreaterThanOrEqual(miss[1]);
  });

  it("ミス音なしでは読み込み前後とも誤打だけが無音になる", async () => {
    const { sound, taps, tone, stored } = await setup(true, "mechanical", false, "silent");
    expect(sound.getMissSound()).toBe("silent");
    sound.press("KeyK", "k", "miss");
    sound.release("KeyK");
    await sound.prepare();
    await sound.selectMissSound("silent");
    expect(stored.get("dakenbu_sound_miss")).toBe("silent");
    sound.press("KeyK", "k", "miss");
    vi.advanceTimersByTime(300);
    expect(taps).toHaveLength(0);
    expect(tone).not.toHaveBeenCalled();
    sound.press("KeyF", "f", "clear");
    sound.release("KeyF");
    expect(taps).toHaveLength(2);
  });

  it("試聴中に出力が失敗しても次の打鍵音を再生できる", async () => {
    const { sound, contexts, taps } = await setup();
    await sound.prepare();
    vi.spyOn(contexts[0], "createOscillator").mockImplementationOnce(() => { throw new Error("device lost"); });
    await expect(sound.selectMissSound("pop")).resolves.toBeUndefined();
    sound.press("KeyD", "d", "hit");
    sound.release("KeyD");
    expect(taps).toHaveLength(2);
  });

  it("出力の障害で打鍵や結果表示を止めず、復帰後は次のキーを再生する", async () => {
    const { sound, contexts, taps } = await setup();
    await sound.prepare();
    const fail = () => { throw new DOMException("device lost", "InvalidStateError"); };
    const sample = vi.spyOn(contexts[0], "createBufferSource");
    sample.mockImplementationOnce(fail);
    sound.press("KeyF", "f", "hit");
    sound.press("KeyD", "d", "hit");
    sample.mockImplementationOnce(fail);
    sound.release("KeyD");
    vi.spyOn(contexts[0], "createOscillator").mockImplementationOnce(fail);
    sound.playFinish();
    sound.press("KeyD", "d", "clear");
    sound.release("KeyD");
    expect(taps).toHaveLength(3);
  });

  it("打鍵音オフの間はミス音を保存しても再生しない", async () => {
    const { sound, fetchFile, pitch, taps, stored } = await setup(false);
    await sound.selectMissSound("buzz");
    sound.press("KeyK", "k", "miss");
    expect(fetchFile).not.toHaveBeenCalled();
    expect(taps).toHaveLength(0);
    expect(pitch).not.toHaveBeenCalled();
    expect(stored.get("dakenbu_sound_miss")).toBe("buzz");
    sound.setEnabled(true);
    sound.press("KeyK", "k", "miss");
    expect(pitch).toHaveBeenCalledWith(165, 1);
  });

  it("録音の読み込みを待たずにミス音を試せて、設定を閉じた後は試聴が始まらない", async () => {
    const { sound, taps, fetchFile, tone } = await setup();
    let finish!: (response: Response) => void;
    fetchFile.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
    await sound.selectMissSound("pop");
    expect(tone).toHaveBeenCalledOnce();
    const low = sound.selectMissSound("low");
    sound.stopPreview();
    finish(new Response("mechanical-keys.wav"));
    await low;
    expect(taps).toHaveLength(0);
  });
});

describe("延長戦の開始操作", () => {
  it.each(["mechanical", "pantograph", "capacitive"])("選択した %s の打鍵音を一度だけ鳴らす", async keyboard => {
    const { sound, taps, tone } = await setup(true, keyboard);
    await sound.prepare();
    sound.playStartKey();
    expect(taps).toHaveLength(2);
    expect(taps[0].when).toBe(1);
    expect(taps[0].path).toContain(keyboard + "-keys.wav");
    expect(taps[0].rate).toBeCloseTo(0.84);
    expect(taps[1].when - taps[0].when).toBeCloseTo(0.052);
    expect(taps[1].level).toBeCloseTo(taps[0].level * 0.5);
    sound.release("Space");
    vi.advanceTimersByTime(3000);
    expect(taps).toHaveLength(2);
    expect(tone).not.toHaveBeenCalled();
    sound.playStart();
    expect(tone).toHaveBeenCalledTimes(2);
  });
  it("消音時には準備も発音もしない", async () => {
    const { sound, taps, tone, fetchFile } = await setup(false);
    sound.playStartKey();
    expect(fetchFile).not.toHaveBeenCalled();
    expect(taps).toHaveLength(0);
    expect(tone).not.toHaveBeenCalled();
  });
  it("音源が届いていない場合も、代替音の後に録音を重ねない", async () => {
    const { sound, taps, tone, pitch } = await setup();
    sound.playStartKey();
    expect(tone).toHaveBeenCalledTimes(1);
    expect(pitch).toHaveBeenCalledWith(970, 1);
    await sound.prepare();
    vi.advanceTimersByTime(3000);
    expect(taps).toHaveLength(0);
    expect(tone).toHaveBeenCalledTimes(1);
  });
  it.each(["すぐ復帰", "遅れて復帰", "中断", "消音"])("停止中の出力を待っても古い開始打鍵を鳴らさない（%s）", async mode => {
    const { sound, contexts, taps } = await setup();
    await sound.prepare();
    const ctx = contexts[0];
    ctx.state = "suspended";
    let resume!: () => void;
    ctx.resume.mockImplementationOnce(() => new Promise<void>(resolve => {
      resume = () => { ctx.state = "running"; resolve(); };
    }));
    sound.playStartKey();
    expect(taps).toHaveLength(0);
    if (mode === "中断") sound.cancelPending();
    if (mode === "消音") sound.setEnabled(false);
    await vi.advanceTimersByTimeAsync(mode === "遅れて復帰" ? 500 : 10);
    resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(taps).toHaveLength(mode === "すぐ復帰" ? 2 : 0);
    if (mode === "中断") {
      sound.playStartKey();
      expect(taps).toHaveLength(2);
    }
  });
  it.each([[false, 80], [false, 81], [true, 80], [true, 81]] as const)(
    "初回と音声出力の作り直しで、開始打鍵は80ミリ秒まで待つ（作り直し=%s、%dミリ秒）", async (frozen, delay) => {
      const { sound, contexts, taps, tone, initContext } = await setup();
      if (frozen) {
        await sound.prepare();
        vi.advanceTimersByTime(500); // running, but currentTime has stopped
      }
      initContext.mockImplementationOnce(ctx => {
        ctx.state = "suspended";
        ctx.resume.mockImplementation(() => new Promise<void>(resolve => {
          setTimeout(() => { ctx.state = "running"; resolve(); }, delay);
        }));
      });
      sound.playStartKey();
      expect(contexts).toHaveLength(frozen ? 2 : 1);
      expect(taps).toHaveLength(0);
      expect(tone).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(delay);
      expect(taps).toHaveLength(delay === 80 ? 2 : 0);
      expect(tone).not.toHaveBeenCalled();
    },
  );
  it("再開に成功した直後は、音声時計が進む前でも出力を作り直さない", async () => {
    const { sound, contexts, taps } = await setup();
    await sound.prepare();
    const ctx = contexts[0];
    ctx.state = "suspended";
    let resume!: () => void;
    const wait = new Promise<void>(resolve => { resume = resolve; });
    ctx.resume.mockImplementation(() => wait);
    const preparing = sound.prepare();
    vi.advanceTimersByTime(450);
    sound.playStartKey();
    vi.advanceTimersByTime(60);
    ctx.state = "running";
    resume();
    await preparing;
    await vi.advanceTimersByTimeAsync(0);
    expect(contexts).toHaveLength(1);
    expect(ctx.close).not.toHaveBeenCalled();
    expect(taps).toHaveLength(2);
  });
  it("出題時に出力が停止していれば開始音を予約せず、次の回は通常どおり鳴らす", async () => {
    const { sound, contexts, tone, stopPreview } = await setup();
    await sound.prepare();
    sound.playStartKey();
    contexts[0].state = "suspended";
    sound.playStart({ skipIfSuspended: true });
    expect(stopPreview).toHaveBeenCalledTimes(2);
    contexts[0].state = "running";
    await vi.advanceTimersByTimeAsync(500);
    contexts[0].currentTime += 0.5;
    expect(tone).not.toHaveBeenCalled();
    sound.playStart({ skipIfSuspended: true });
    expect(tone).toHaveBeenCalledTimes(2);
  });
  it.each([true, false])("出力がrunningでも音声時計が止まったままなら出題時の開始音を予約しない（停止=%s）", async frozen => {
    const { sound, contexts, tone } = await setup();
    await sound.prepare();
    sound.playStartKey();
    vi.advanceTimersByTime(3000);
    if (!frozen) contexts[0].currentTime += 3;
    sound.playStart({ skipIfSuspended: true });
    expect(tone).toHaveBeenCalledTimes(frozen ? 0 : 2);
  });
  it("発音予約後に中断すれば押下と解放の両方を1回ずつ停止する", async () => {
    const { sound, stopPreview, taps } = await setup();
    await sound.prepare();
    sound.playStartKey();
    expect(taps).toHaveLength(2);
    sound.cancelPending();
    sound.cancelPending();
    expect(stopPreview).toHaveBeenCalledTimes(2);
  });
  it("代替音を予約した直後の中断では予定時刻を待たずに止める", async () => {
    const { sound, stopTone } = await setup();
    sound.playStartKey();
    expect(stopTone.mock.calls[0][0]).toBeCloseTo(1.034);
    sound.cancelPending();
    expect(stopTone).toHaveBeenLastCalledWith();
  });
});

describe("keyboard playback", () => {
  it("prepares the first press before start, without opening the audio device", async () => {
    const { sound, taps, contexts } = await setup();
    const decode = vi.fn(async () => ({}));
    window.OfflineAudioContext = class {
      decodeAudioData = decode;
    } as unknown as typeof OfflineAudioContext;
    sound.preload();
    sound.preload();
    await vi.runAllTimersAsync();
    expect(decode).toHaveBeenCalledTimes(1);
    expect(contexts).toHaveLength(0);
    const starting = sound.prepare();
    expect(contexts).toHaveLength(1);
    sound.press("KeyH", "h", "hit");
    expect(taps).toHaveLength(1);
    await starting;
    expect(contexts).toHaveLength(1);
  });

  it("preloads the keyboard recording without an offline decoder and opens the device only on prepare", async () => {
    const recording = new URL("../audio/mechanical-keys.wav", import.meta.url);
    expect(mechanicalKeys.startsWith("data:")).toBe(true);
    const sample = await (await fetch(mechanicalKeys)).arrayBuffer();
    const { sound, fetchFile, contexts, taps } = await setup();
    fetchFile.mockImplementation(async url => new Response(url.href === recording.href ? sample : url.pathname));
    expect(window.OfflineAudioContext).toBeUndefined();
    sound.preload();
    await vi.runAllTimersAsync();
    expect(fetchFile.mock.calls.map(([url]) => url.href)).toContain(recording.href);
    expect(contexts).toHaveLength(0);
    await sound.prepare();
    expect(contexts).toHaveLength(1);
    sound.press("KeyH", "h", "hit");
    expect(taps).toHaveLength(1);
    sound.release("KeyH");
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

  it("plays one short bonus cue, respects mute and never schedules a key release for it", async () => {
    const { sound, taps, tone, stopTone, pitch } = await setup();
    await sound.prepare();
    sound.playBonus();
    sound.release("KeyS");
    sound.setEnabled(false);
    sound.playBonus();
    vi.advanceTimersByTime(300);
    expect(tone).toHaveBeenCalledOnce();
    expect(stopTone.mock.calls[0][0]).toBeCloseTo(1.11);
    expect(pitch.mock.calls).toEqual([[1046.5, 1]]);
    expect(taps).toEqual([]);
  });

  it("lets a bonus ring through the next key but fades it immediately on cancel", async () => {
    const { sound, contexts, tone, taps, fade } = await setup();
    await sound.prepare();
    sound.playBonus();
    contexts[0].currentTime += 0.032;
    sound.press("KeyD", "d", "hit");
    expect(tone).toHaveBeenCalledOnce();
    expect(taps).toHaveLength(1);
    expect(fade).not.toHaveBeenCalled();
    sound.cancelPending();
    expect(fade).toHaveBeenCalledWith(0, 1.032, 0.002);
  });

  it.each(["prompt", "slow", "cancel", "mute"])("handles a suspended device on a bonus (%s)", async mode => {
    const { sound, contexts, tone } = await setup();
    await sound.prepare();
    const ctx = contexts[0];
    ctx.state = "suspended";
    let resume!: () => void;
    ctx.resume.mockImplementationOnce(() => new Promise<void>(resolve => {
      resume = () => { ctx.state = "running"; resolve(); };
    }));
    sound.playBonus();
    expect(ctx.resume).toHaveBeenCalledOnce();
    expect(tone).not.toHaveBeenCalled();
    if (mode === "cancel") sound.cancelPending();
    if (mode === "mute") sound.setEnabled(false);
    await vi.advanceTimersByTimeAsync(mode === "slow" ? 500 : 10);
    resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(tone).toHaveBeenCalledTimes(mode === "prompt" ? 1 : 0);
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
    const { sound, taps, tone } = await setup(true, undefined, false, "low");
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
    sound.press("KeyF", "f", "hit");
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
    expect(() => sound.press("KeyF", "f", "hit")).not.toThrow();
    expect(() => sound.playStart()).not.toThrow();
    expect(fetchFile).not.toHaveBeenCalled();
    expect(tone).not.toHaveBeenCalled();
  });

  it("clicks on the very first press while loading and never replays the tap late", async () => {
    const { sound, taps, tone, stopTone } = await setup();
    sound.press("KeyF", "f", "hit");
    sound.release("KeyF");
    expect(tone).toHaveBeenCalledTimes(1);
    expect(stopTone).toHaveBeenCalledWith(1.034);
    await vi.advanceTimersByTimeAsync(300);
    expect(taps).toHaveLength(0);
    sound.press("KeyJ", "j", "hit");
    expect(taps).toHaveLength(1);
    expect(tone).toHaveBeenCalledTimes(1);
  });

  it("running のまま時計が止まったら次の打鍵を新しい出力で鳴らす", async () => {
    const { sound, contexts, taps } = await setup();
    await sound.prepare();
    sound.press("KeyF", "f", "hit");
    vi.advanceTimersByTime(60_000);
    const play = vi.spyOn(contexts[0], "createBufferSource");
    sound.press("KeyJ", "j", "hit");
    sound.release("KeyJ");
    expect(contexts[0].close).toHaveBeenCalledOnce();
    expect(contexts).toHaveLength(2);
    expect(play).not.toHaveBeenCalled();
    expect(taps).toHaveLength(4);
    expect(taps[2].path).toContain("mechanical-keys");
  });

  it("長い休止後も時計が進んでいれば出力を維持する", async () => {
    const { sound, contexts } = await setup();
    await sound.prepare();
    vi.advanceTimersByTime(60_000);
    contexts[0].currentTime += 1;
    sound.press("KeyF", "f", "hit");
    vi.advanceTimersByTime(100);
    sound.press("KeyJ", "j", "hit");
    expect(contexts).toHaveLength(1);
    expect(contexts[0].close).not.toHaveBeenCalled();
  });

  it("再開できない出力を連打のたびに作り直さない", async () => {
    const { sound, contexts } = await setup();
    await sound.prepare();
    vi.advanceTimersByTime(60_000);
    contexts[0].state = "interrupted";
    contexts[0].resume.mockImplementation(() => new Promise<void>(() => {}));
    sound.press("KeyF", "f", "hit");
    expect(contexts[0].resume).toHaveBeenCalledOnce();
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(100);
      sound.press("KeyJ", "j", "hit");
    }
    expect(contexts).toHaveLength(2);
  });

  it("resumes an interrupted device and rebuilds a closed output on the next press", async () => {
    const { sound, contexts, taps } = await setup();
    await sound.prepare();
    for (const state of ["suspended", "interrupted"]) {
      contexts[0].state = state;
      sound.press("KeyF", "f", "hit");
      sound.release("KeyF");
      expect(contexts[0].state).toBe("running");
    }
    expect(contexts[0].resume).toHaveBeenCalledTimes(2);
    sound.press("KeyF", "f", "hit");
    contexts[0].state = "closed";
    sound.press("KeyJ", "j", "hit");
    sound.release("KeyJ");
    vi.advanceTimersByTime(300);
    expect(contexts).toHaveLength(2);
    expect(taps).toHaveLength(7);
  });

  it("recovers the recording during the same exercise after a network failure", async () => {
    const { sound, fetchFile, taps, tone } = await setup();
    fetchFile.mockRejectedValueOnce(new Error("offline"));
    await sound.prepare();
    sound.press("KeyF", "f", "hit");
    expect(tone).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchFile).toHaveBeenCalledTimes(3);
    expect(fetchFile.mock.calls[2][0].pathname).toMatch(/mechanical-keys/);
    sound.press("KeyJ", "j", "hit");
    expect(taps).toHaveLength(1);
    expect(tone).toHaveBeenCalledTimes(1);
  });

  it("retries on the new device clock if the output changes while offline", async () => {
    const { sound, fetchFile, taps, contexts } = await setup();
    fetchFile.mockRejectedValue(new Error("offline"));
    await sound.prepare();
    contexts[0].currentTime = 120;
    sound.press("KeyF", "f", "hit");
    await vi.advanceTimersByTimeAsync(1);
    contexts[0].state = "closed";
    sound.press("KeyJ", "j", "hit");
    await vi.advanceTimersByTimeAsync(1);
    fetchFile.mockResolvedValueOnce(new Response(new Uint8Array(8)));
    contexts[1].currentTime += 2;
    sound.press("KeyF", "f", "hit");
    await vi.advanceTimersByTimeAsync(1);
    sound.press("KeyJ", "j", "hit");
    expect(taps).toHaveLength(1);
  });

  it("keeps clicks and the start cue audible while limiting failed retries", async () => {
    const { sound, fetchFile, taps, tone, contexts } = await setup(true, undefined, false, "low");
    fetchFile.mockResolvedValue(new Response(null, { status: 404 }));
    await sound.prepare();
    sound.press("KeyD", "d", "hit");
    expect(taps).toHaveLength(0);
    expect(tone).toHaveBeenCalledTimes(1);
    sound.playStart();
    expect(tone).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    contexts[0].currentTime += 1;
    sound.press("KeyJ", "j", "miss");
    expect(fetchFile).toHaveBeenCalledTimes(3);
    contexts[0].currentTime += 1;
    sound.press("KeyF", "f", "clear");
    expect(fetchFile).toHaveBeenCalledTimes(4);
    expect(tone).toHaveBeenCalledTimes(5);
  });
});
