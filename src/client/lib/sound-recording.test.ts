import { afterEach, describe, expect, it, vi } from "vitest";

const param = () => ({
  value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {},
});

class Node {
  gain = param();
  frequency = param();
  Q = param();
  playbackRate = param();
  buffer?: unknown;
  outputs = new Set<Node>();
  rejectInput = false;
  disconnect = vi.fn((target?: Node) => {
    if (target) this.outputs.delete(target);
    else this.outputs.clear();
  });
  connect(target: Node) {
    if (target.rejectInput) throw new Error();
    this.outputs.add(target);
    return target;
  }
  reaches(target: Node): boolean {
    return this === target || [...this.outputs].some(node => node.reaches(target));
  }
}

class Destination extends Node {
  track = { kind: "audio", readyState: "live", muted: false, enabled: true, stop: vi.fn() };
  stream = { getTracks: () => [this.track], getAudioTracks: () => [this.track] };
}

class Context extends EventTarget {
  state = "running";
  currentTime = 1;
  sampleRate = 48000;
  destination = new Node();
  recordings: Destination[] = [];
  sources: Node[] = [];
  gains: Node[] = [];
  limiters: Node[] = [];
  rooms: Node[] = [];
  resume = vi.fn(async () => { this.state = "running"; });
  close = vi.fn(async () => { this.state = "closed"; });
  decodeAudioData = async (bytes: ArrayBuffer) => bytes;
  createBiquadFilter = () => new Node();
  createGain = () => this.add(this.gains, new Node());
  createConvolver = () => this.add(this.rooms, new Node());
  createWaveShaper = () => this.add(this.limiters, new Node());
  createMediaStreamDestination = () => this.add(this.recordings, new Destination());
  createBufferSource = () => {
    const node = new Node();
    return Object.assign(node, { start: () => this.sources.push(node), stop() {} });
  };
  createOscillator = this.createBufferSource;

  private add<T extends Node>(nodes: T[], node: T) {
    nodes.push(node);
    return node;
  }

  master(destination: Node) {
    const limiter = this.limiters.find(node => node.outputs.has(destination))!;
    return this.gains.find(node => node.outputs.has(limiter))!;
  }

  // Inspect actual paths from each started source, including the wet path.
  expectSounds(count: number, recording?: Destination) {
    const sounds = this.sources.splice(0);
    expect(sounds).toHaveLength(count);
    for (const sound of sounds) {
      expect(sound.reaches(this.destination)).toBe(true);
      for (const output of this.recordings) expect(sound.reaches(output)).toBe(output === recording);
    }
    return sounds;
  }
}

async function setup() {
  vi.resetModules();
  vi.useFakeTimers();
  const contexts: Context[] = [];
  const setItem = vi.fn();
  vi.stubGlobal("window", {
    AudioContext: class extends Context {
      constructor() { super(); contexts.push(this); }
    },
    setTimeout, clearTimeout, localStorage: { getItem: () => null, setItem },
  });
  const fetchFile = vi.fn(async () => new Response("sound"));
  vi.stubGlobal("fetch", fetchFile);
  const { soundEngine: sound } = await import("./sound");
  const interrupted = vi.fn();
  const audio = sound.createRecordingSound(interrupted);
  const controller = new AbortController();
  return { sound, contexts, audio, interrupted, controller, setItem, fetchFile };
}

async function activeRecording() {
  const { sound, contexts, audio, controller, interrupted } = await setup();
  await audio.resume();
  await sound.prepare();
  const result = await audio.prepare(controller.signal);
  audio.activate();
  const [ctx] = contexts;
  return { sound, ctx, dest: ctx.recordings[0], result, interrupted };
}

function delayResume(ctx: Context) {
  ctx.state = "suspended";
  let resume!: () => void;
  ctx.resume.mockReturnValueOnce(new Promise(resolve => {
    resume = () => { ctx.state = "running"; resolve(); };
  }));
  return resume;
}

// Find the split itself. Closing the limiter alone also hides the path to the track.
function recordingInput(ctx: Context, sound: Node, dest: Destination) {
  const gain = ctx.gains.find(node => sound.reaches(node) && node.outputs.size === 2 &&
    node.reaches(ctx.destination) && node.reaches(dest))!;
  const target = [...gain.outputs].find(node => node.reaches(dest))!;
  return { gain, target };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("練習音の録画用出力", () => {
  it("録画を準備するまで出力を増やさず、同意操作で既存の出力を同期的に再開する", async () => {
    const { sound, contexts, audio, controller, fetchFile, setItem } = await setup();
    expect(contexts).toHaveLength(0);
    await sound.prepare();
    const [ctx] = contexts;
    sound.press("KeyD", "d", "hit");
    sound.release("KeyD");
    ctx.expectSounds(2);
    ctx.state = "suspended";
    const resume = audio.resume();
    expect(ctx.resume).toHaveBeenCalledOnce();
    await resume;
    expect(ctx.recordings).toHaveLength(0);
    expect(ctx.limiters).toHaveLength(1);
    expect(ctx.rooms).toHaveLength(1);
    const result = await audio.prepare(controller.signal);
    expect(contexts).toHaveLength(1);
    expect(fetchFile).toHaveBeenCalledTimes(2);
    expect(ctx.recordings).toHaveLength(1);
    expect(result.track).toBe(ctx.recordings[0].track);
    expect(ctx.sources).toHaveLength(0);
    expect(setItem).not.toHaveBeenCalled();
  });

  it("有効化後の正打・確定・各ミス音と開始・延長を一つの音源から両方に送り、反響は分ける", async () => {
    const { sound, contexts, audio, controller } = await setup();
    await audio.resume();
    await sound.prepare();
    const [ctx] = contexts;
    await audio.prepare(controller.signal);
    const [dest] = ctx.recordings;
    sound.playStart();
    sound.press("KeyD", "d", "hit");
    const before = ctx.expectSounds(3);
    audio.activate();
    sound.release("KeyD");
    ctx.expectSounds(1);
    sound.playStart();
    sound.playBonus();
    ctx.expectSounds(3, dest);
    for (const kind of ["hit", "clear"] as const) {
      sound.press("KeyF", "f", kind);
      vi.advanceTimersByTime(225);
      const [down] = ctx.expectSounds(2, dest);
      expect(down.reaches(ctx.rooms[1])).toBe(true);
    }
    expect(ctx.rooms).toHaveLength(2);
    expect(ctx.rooms[0].buffer).toBe(ctx.rooms[1].buffer);
    expect(ctx.rooms[0].reaches(dest)).toBe(false);
    expect(ctx.rooms[1].reaches(ctx.destination)).toBe(false);
    expect(before.some(source => source.reaches(dest))).toBe(false);
    for (const kind of ["pop", "buzz", "low", "silent"] as const) {
      const count = kind === "silent" ? 0 : kind === "low" ? 2 : 1;
      await sound.selectMissSound(kind);
      ctx.expectSounds(count);
      sound.press("KeyA", "a", "miss");
      sound.release("KeyA");
      ctx.expectSounds(count, dest);
    }
    await sound.selectKeyboard("pantograph");
    sound.playStartKey();
    sound.playFinish();
    ctx.expectSounds(4 + 2 + 4);
  });

  it("サンプル未取得の代替音も分け、消音と解除は同じトラックに反映する", async () => {
    const { sound, contexts, audio, controller, setItem, fetchFile } = await setup();
    fetchFile.mockRejectedValueOnce(new Error());
    await audio.resume();
    await audio.prepare(controller.signal);
    audio.activate();
    const [ctx] = contexts;
    const [dest] = ctx.recordings;
    sound.press("KeyD", "d", "hit");
    ctx.expectSounds(1, dest);
    sound.setEnabled(false);
    expect(ctx.master(dest).gain.value).toBe(0);
    expect(ctx.master(ctx.destination).gain.value).toBe(0);
    sound.playStart();
    sound.playBonus();
    sound.press("KeyF", "f", "miss");
    ctx.expectSounds(0);
    sound.setEnabled(true);
    expect(ctx.master(dest).gain.value).toBe(1);
    sound.playBonus();
    ctx.expectSounds(1, dest);
    expect(ctx.recordings).toHaveLength(1);
    expect(dest.track.stop).not.toHaveBeenCalled();
    expect(setItem.mock.calls).toEqual([["dakenbu_sound_enabled", "false"], ["dakenbu_sound_enabled", "true"]]);
  });

  it("有効化前に要求した延長音を、出力の再開が遅れても録らない", async () => {
    const { sound, contexts, audio, controller } = await setup();
    await audio.resume();
    await audio.prepare(controller.signal);
    const [ctx] = contexts;
    ctx.state = "suspended";
    sound.playBonus();
    audio.activate();
    await vi.advanceTimersByTimeAsync(0);
    ctx.expectSounds(1);
    sound.playBonus();
    ctx.expectSounds(1, ctx.recordings[0]);
  });

  it("録画の準備前に要求した延長音は有効化後に再開してもスピーカーだけで鳴らす", async () => {
    const { sound, contexts, audio, controller } = await setup();
    await sound.prepare();
    const [ctx] = contexts;
    const resume = delayResume(ctx);
    sound.playBonus();
    await audio.resume();
    await audio.prepare(controller.signal);
    audio.activate();
    resume();
    await vi.advanceTimersByTimeAsync(1);
    ctx.expectSounds(1);
  });

  it("出力の再開待ちに録画だけを解除したときは延長音をスピーカーで鳴らす", async () => {
    const { sound, ctx, dest, result } = await activeRecording();
    const master = ctx.master(dest);
    const resume = delayResume(ctx);
    sound.playBonus();
    ctx.expectSounds(0);
    result.disconnect();
    resume();
    await vi.advanceTimersByTimeAsync(1);
    const [bonus] = ctx.expectSounds(1);
    expect(bonus.reaches(master)).toBe(false);
  });

  it("次の録画を準備した時点で、前の回の再開待ちの延長音を鳴らさない", async () => {
    const { sound, ctx, result } = await activeRecording();
    const resume = delayResume(ctx);
    sound.playBonus();
    result.disconnect();
    result.track.stop();
    const next = sound.createRecordingSound(vi.fn());
    await next.resume();
    await next.prepare(new AbortController().signal);
    resume();
    await vi.advanceTimersByTimeAsync(1);
    ctx.expectSounds(0);
    next.activate();
    sound.playStart();
    ctx.expectSounds(2, ctx.recordings[1]);
  });

  it("鳴っている延長音から録画用の master だけを一度切り離す", async () => {
    const { sound, ctx, dest, result } = await activeRecording();
    const master = ctx.master(dest);
    sound.playBonus();
    const [bonus] = ctx.expectSounds(1, dest);
    const { gain } = recordingInput(ctx, bonus, dest);
    expect(gain.outputs.has(master)).toBe(true);
    result.disconnect();
    result.disconnect();
    expect(gain.outputs.has(master)).toBe(false);
    expect(gain.disconnect).toHaveBeenCalledExactlyOnceWith(master);
    expect(bonus.reaches(ctx.destination)).toBe(true);
    expect(bonus.reaches(dest)).toBe(false);
  });

  it("開始音は2音目まで保ち、合図・打鍵音・戻り音・ミス音は鳴り終えるたびに録画用の接続を外す", async () => {
    const { sound, ctx, dest, result } = await activeRecording();
    sound.playStart();
    sound.playBonus();
    sound.press("KeyD", "d", "hit");
    sound.release("KeyD");
    sound.press("KeyF", "f", "miss");
    const [first, ...sounds] = ctx.expectSounds(6, dest);
    const finish = (source: Node & { onended?: () => void }) => source.onended?.();
    finish(first);
    expect(sounds[0].reaches(dest)).toBe(true);
    const inputs = sounds.map(source => recordingInput(ctx, source, dest));
    for (const [i, source] of sounds.entries()) {
      const { gain, target } = inputs[i];
      finish(source);
      expect(gain.outputs.has(target)).toBe(false);
      expect(source.reaches(ctx.destination)).toBe(true);
    }
    result.disconnect();
    for (const { gain, target } of inputs) expect(gain.disconnect).toHaveBeenCalledExactlyOnceWith(target);
  });

  it("代替音に既存の onended があっても上書きせず、終了時に録画用の接続を外す", async () => {
    const { sound, contexts, audio, controller, fetchFile } = await setup();
    fetchFile.mockRejectedValueOnce(new Error());
    await audio.resume();
    await audio.prepare(controller.signal);
    audio.activate();
    const [ctx] = contexts;
    const [dest] = ctx.recordings;
    const events = new EventTarget();
    const onended = vi.fn();
    const click = Object.assign(ctx.createOscillator(), {
      onended, addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
    });
    vi.spyOn(ctx, "createOscillator").mockReturnValueOnce(click);
    sound.press("KeyD", "d", "hit");
    const [source] = ctx.expectSounds(1, dest);
    const { gain, target } = recordingInput(ctx, source, dest);
    expect(click.onended).toBe(onended);
    events.dispatchEvent(new Event("ended"));
    expect(click.onended).toBe(onended);
    expect(gain.disconnect).toHaveBeenCalledExactlyOnceWith(target);
    expect(source.reaches(ctx.destination)).toBe(true);
  });

  it("発音の開始に失敗しても終了通知を待たずに録画用の接続を外す", async () => {
    const { sound, ctx, dest, result } = await activeRecording();
    const failed = ctx.createBufferSource();
    failed.start = () => { throw new Error(); };
    vi.spyOn(ctx, "createBufferSource").mockReturnValueOnce(failed);
    sound.press("KeyD", "d", "hit");
    ctx.expectSounds(0);
    const [gain] = failed.outputs;
    expect(gain.disconnect).toHaveBeenCalledOnce();
    expect(failed.reaches(dest)).toBe(false);
    expect(failed.reaches(ctx.destination)).toBe(true);
    sound.press("KeyF", "f", "hit");
    ctx.expectSounds(1, dest);
    result.disconnect();
    expect(gain.disconnect).toHaveBeenCalledOnce();
  });

  it("遅れて届いた反響データは現在の出力だけに使い、前の回の音を混ぜない", async () => {
    const { sound, contexts, audio, controller, fetchFile } = await setup();
    let finish!: (response: Response) => void;
    fetchFile.mockResolvedValueOnce(new Response("keys"))
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await audio.resume();
    const first = await audio.prepare(controller.signal);
    const [ctx] = contexts;
    audio.activate();
    sound.press("KeyA", "a", "hit");
    const [old] = ctx.expectSounds(1, ctx.recordings[0]);
    first.disconnect();
    first.track.stop();
    const next = sound.createRecordingSound(vi.fn());
    await next.resume();
    await next.prepare(new AbortController().signal);
    next.activate();
    expect(ctx.rooms).toHaveLength(0);
    finish(new Response("impulse"));
    await sound.prepare();
    expect(ctx.rooms).toHaveLength(2);
    expect(ctx.rooms[1].reaches(ctx.recordings[1])).toBe(true);
    expect(old.reaches(ctx.rooms[1])).toBe(false);
    sound.press("KeyD", "d", "hit");
    const [down] = ctx.expectSounds(1, ctx.recordings[1]);
    expect(down.reaches(ctx.rooms[1])).toBe(true);
  });

  it("前の回の戻り音・遅れた延長音・再解除・再有効化が次の回に及ばない", async () => {
    const { sound, contexts, audio, controller } = await setup();
    await audio.resume();
    await sound.prepare();
    const first = await audio.prepare(controller.signal);
    const [ctx] = contexts;
    audio.activate();
    sound.press("KeyF", "f", "hit");
    const [down] = ctx.expectSounds(1, ctx.recordings[0]);
    const oldInput = recordingInput(ctx, down, ctx.recordings[0]);
    const resume = delayResume(ctx);
    sound.playBonus();
    controller.abort();
    expect(oldInput.gain.outputs.has(oldInput.target)).toBe(false);
    expect(down.reaches(ctx.recordings[0])).toBe(false);
    expect(down.reaches(ctx.destination)).toBe(true);
    expect(first.track.stop).not.toHaveBeenCalled();
    first.track.stop();
    const next = sound.createRecordingSound(vi.fn());
    await next.resume();
    const second = await next.prepare(new AbortController().signal);
    next.activate();
    sound.playStart();
    const start = ctx.expectSounds(2, ctx.recordings[1]);
    const { gain, target } = recordingInput(ctx, start[0], ctx.recordings[1]);
    const fade = vi.spyOn(gain.gain, "setTargetAtTime");
    first.disconnect();
    audio.activate();
    resume();
    await vi.advanceTimersByTimeAsync(1);
    expect(fade).not.toHaveBeenCalled();
    ctx.expectSounds(0);
    // Only the old keyup is still due. The old bonus must not replace the new start cue.
    await vi.advanceTimersByTimeAsync(224);
    const [up] = ctx.expectSounds(1);
    expect(up.buffer).toBe(down.buffer);
    expect(up.reaches(oldInput.target)).toBe(false);
    expect(fade).not.toHaveBeenCalled();
    for (const note of start) expect(note.reaches(ctx.recordings[1])).toBe(true);
    sound.press("KeyJ", "j", "clear");
    ctx.expectSounds(1, ctx.recordings[1]);
    expect(fade).toHaveBeenCalledOnce();
    second.disconnect();
    second.disconnect();
    expect(gain.disconnect).toHaveBeenCalledExactlyOnceWith(target);
    expect(first.track.stop).toHaveBeenCalledOnce();
    expect(second.track.stop).not.toHaveBeenCalled();
  });

  it("準備中の取消で出力を残さず、古い完了が次の準備を妨げない", async () => {
    const { sound, contexts, audio, controller } = await setup();
    await audio.resume();
    const pending = audio.prepare(controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(contexts[0].recordings).toHaveLength(0);
    const next = sound.createRecordingSound(vi.fn());
    await next.resume();
    await next.prepare(new AbortController().signal);
    expect(contexts[0].recordings).toHaveLength(1);
  });

  it.each(["接続失敗", "中止", "終了済み", "列挙失敗", "無効"])("受け渡し前の%sでは作成したトラックを止める", async failure => {
    const { sound, contexts, audio, controller } = await setup();
    await audio.resume();
    await sound.prepare();
    const [ctx] = contexts;
    const create = ctx.createMediaStreamDestination;
    ctx.createMediaStreamDestination = () => {
      const dest = create();
      if (failure === "接続失敗") dest.rejectInput = true;
      if (failure === "中止") controller.abort();
      if (failure === "終了済み") dest.track.readyState = "ended";
      if (failure === "列挙失敗") dest.stream.getTracks = () => { throw new Error(); };
      if (failure === "無効") dest.track.enabled = false;
      return dest;
    };
    await expect(audio.prepare(controller.signal)).rejects.toThrow();
    expect(ctx.recordings[0].track.stop).toHaveBeenCalledOnce();
    sound.press("KeyF", "f", "hit");
    ctx.expectSounds(1);
  });

  it("非対応や再開失敗を録画側に返し、通常再生を保つ", async () => {
    const { sound, contexts, audio, controller, setItem } = await setup();
    await sound.prepare();
    const [ctx] = contexts;
    ctx.state = "suspended";
    ctx.resume.mockRejectedValueOnce(new Error());
    await expect(audio.resume()).rejects.toThrow();
    const next = sound.createRecordingSound(vi.fn());
    Reflect.deleteProperty(ctx, "createMediaStreamDestination");
    await next.resume();
    await expect(next.prepare(controller.signal)).rejects.toThrow();
    sound.playStart();
    ctx.expectSounds(2);
    expect(setItem).not.toHaveBeenCalled();
  });

  it("同意から準備までに音声時計が止まれば失敗を返し、消音中は出力を開き直さない", async () => {
    const { sound, contexts, audio, controller } = await setup();
    await audio.resume();
    vi.advanceTimersByTime(500);
    await expect(audio.prepare(controller.signal)).rejects.toThrow();
    expect(contexts[0].recordings).toHaveLength(0);
    sound.setEnabled(false);
    await expect(sound.createRecordingSound(vi.fn()).resume()).rejects.toThrow();
    expect(contexts).toHaveLength(1);
  });

  it("開始音の録画用接続だけが一度失敗しても、スピーカーで2音とも鳴らし途絶を一度通知する", async () => {
    const { sound, ctx, dest, result, interrupted } = await activeRecording();
    Object.defineProperty(ctx.master(dest), "rejectInput", { get: vi.fn(() => false).mockReturnValueOnce(true) });
    sound.playStart();
    ctx.expectSounds(2);
    expect(interrupted).toHaveBeenCalledOnce();
    expect(result.track.stop).not.toHaveBeenCalled();
    sound.playBonus();
    ctx.expectSounds(1, dest);
    result.disconnect();
    expect(interrupted).toHaveBeenCalledOnce();
  });

  it("一つの個別切断が失敗しても残りの打鍵音・戻り音・ミス音とトラックを解放できる", async () => {
    const { sound, ctx, dest, result } = await activeRecording();
    sound.playBonus();
    sound.press("KeyD", "d", "hit");
    sound.release("KeyD");
    sound.press("KeyF", "f", "miss");
    const sources = ctx.expectSounds(4, dest);
    const [first, ...rest] = sources.map(source => recordingInput(ctx, source, dest));
    first.gain.disconnect.mockImplementationOnce(() => { throw new Error(); });
    result.disconnect();
    expect(result.track.stop).not.toHaveBeenCalled();
    result.track.stop();
    expect(result.track.stop).toHaveBeenCalledOnce();
    expect(first.gain.disconnect).toHaveBeenCalledExactlyOnceWith(first.target);
    for (const { gain, target } of rest) {
      expect(gain.disconnect).toHaveBeenCalledExactlyOnceWith(target);
      expect(gain.outputs.has(target)).toBe(false);
    }
    for (const source of sources) {
      expect(source.reaches(dest)).toBe(false);
      expect(source.reaches(ctx.destination)).toBe(true);
    }
    sound.press("KeyJ", "j", "clear");
    ctx.expectSounds(1);
  });

  it("録画だけの接続・通知・解除が例外でも、打鍵音を鳴らして録画経路を閉じる", async () => {
    const { sound, contexts, audio, controller, interrupted } = await setup();
    await audio.resume();
    await sound.prepare();
    const result = await audio.prepare(controller.signal);
    audio.activate();
    const [ctx] = contexts;
    const [dest] = ctx.recordings;
    const fail = () => { throw new Error(); };
    interrupted.mockImplementation(fail);
    const master = ctx.master(dest);
    master.rejectInput = true;
    sound.playStart();
    ctx.expectSounds(2);
    expect(interrupted).toHaveBeenCalledOnce();
    sound.press("KeyA", "a", "hit");
    const [down] = ctx.expectSounds(1, dest);
    master.disconnect.mockImplementation(fail);
    result.disconnect();
    expect(down.reaches(dest)).toBe(false);
    sound.release("KeyA");
    ctx.expectSounds(1);
  });

  it.each(["中断", "時計停止", "開始音の見送り"])("%sを一度通知し、解除後は古い出力から通知しない", async failure => {
    const { sound, contexts, audio, controller, interrupted } = await setup();
    await audio.resume();
    await sound.prepare();
    const result = await audio.prepare(controller.signal);
    audio.activate();
    const [ctx] = contexts;
    if (failure === "中断") {
      ctx.state = "interrupted";
      ctx.dispatchEvent(new Event("statechange"));
    } else if (failure === "開始音の見送り") {
      vi.advanceTimersByTime(500);
      sound.playStart({ skipIfSuspended: true });
      ctx.expectSounds(0);
    } else {
      vi.advanceTimersByTime(500);
      sound.press("KeyD", "d", "hit");
      expect(contexts).toHaveLength(2);
      contexts[1].expectSounds(1);
    }
    expect(interrupted).toHaveBeenCalledOnce();
    result.disconnect();
    ctx.dispatchEvent(new Event("statechange"));
    expect(interrupted).toHaveBeenCalledOnce();
    expect(result.track.stop).not.toHaveBeenCalled();
  });
});
