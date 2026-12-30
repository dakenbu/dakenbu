import { afterEach, describe, expect, it, vi } from "vitest";
import { collectVoices } from "../../shared/cheer-voices";
import * as catalog from "./cheers";
import { createCheerPlayer, previewClip } from "./cheer-voices";

const { lines } = catalog;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function audioDevice() {
  vi.useFakeTimers();
  const clips: Clip[] = [];
  class Clip {
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onwaiting: (() => void) | null = null;
    onplaying: (() => void) | null = null;
    resolve!: () => void;
    reject!: (reason: Error) => void;
    play = vi.fn(() => new Promise<void>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    }));
    pause = vi.fn();
    removeAttribute = vi.fn();
    load = vi.fn();
    constructor(public src: string) { clips.push(this); }
  }
  vi.stubGlobal("Audio", Clip);
  return { player: createCheerPlayer(), clips };
}

function previewDevice(resume?: Promise<void>) {
  const device = audioDevice();
  const fetchClip = vi.fn(async (_url: string, _options: RequestInit) => new Response("sample"));
  const buffer = { duration: 0.86 };
  const decode = vi.fn(async () => buffer);
  const start = vi.fn();
  const stop = vi.fn();
  const close = vi.fn(async () => {});
  const outputs: Output[] = [];
  class Output {
    constructor() { outputs.push(this); }
    state = resume ? "suspended" : "running";
    created = performance.now();
    frozenAt?: number = resume ? 0 : undefined;
    get currentTime() { return this.frozenAt ?? (performance.now() - this.created) / 1000; }
    destination = {};
    close = close;
    suspend() { this.frozenAt = this.currentTime; this.state = "suspended"; }
    resume = vi.fn(async () => {
      await resume;
      this.created = performance.now() - this.currentTime * 1000;
      this.frozenAt = undefined;
      this.state = "running";
    });
    decodeAudioData = decode;
    createBufferSource = () => ({ connect: vi.fn(), start, stop, buffer: null });
  }
  vi.stubGlobal("AudioContext", Output);
  vi.stubGlobal("fetch", fetchClip);
  const options = { kind: "preview", onError: vi.fn(), onLoading: vi.fn() } as const;
  return { ...device, options, outputs, fetchClip, decode, start, stop, close };
}

describe("応援の試聴", () => {
  it.each([false, true])("クリックで出力を再開し、先にデコード済みでも再開まで鳴らさない（途中で閉じる %s）", async cancel => {
    let resume!: () => void;
    const suspended = new Promise<void>(resolve => { resume = resolve; });
    const { player, options, outputs, decode, start } = previewDevice(suspended);
    player.play("sample.mp3", options);
    expect(outputs[0].resume).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(100);
    expect(decode).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    if (cancel) player.stop();
    resume();
    await vi.advanceTimersByTimeAsync(6000);
    expect(start).toHaveBeenCalledTimes(cancel ? 0 : 1);
    if (!cancel) expect(start).toHaveBeenCalledWith(0.25, 0);
    expect(options.onLoading).toHaveBeenLastCalledWith(false);
    expect(options.onError).not.toHaveBeenCalled();
  });

  it("初回は出力の立ち上がりを待ち、再試聴は同じ音源の先頭からすぐ始める", async () => {
    const { player, clips, options, fetchClip, outputs, decode, start, stop, close } = previewDevice();
    expect(outputs).toHaveLength(0);
    player.play("a.mp3", options);
    expect(options.onLoading).toHaveBeenCalledWith(true);
    expect(start).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(clips).toHaveLength(0);
    expect(start).toHaveBeenCalledWith(0.25, 0);
    expect(start.mock.contexts[0]).toMatchObject({ buffer: { duration: 0.86 } });
    expect(options.onLoading).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(1800);
    expect(options.onLoading).toHaveBeenLastCalledWith(false);
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchClip).toHaveBeenCalledOnce();
    expect(decode).toHaveBeenCalledOnce();
    expect(start).toHaveBeenLastCalledWith(1.8, 0);
    expect(stop).toHaveBeenCalledOnce();
    player.onStrike(true);
    expect(stop).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledOnce();
  });

  it("読み込み中の連打で取り直さず、1.5秒を過ぎてもデコード完了後に一度だけ先頭から流す", async () => {
    const { player, options, fetchClip, decode, start } = previewDevice();
    let finish!: () => void;
    decode.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ duration: 2 }); }));
    player.play("slow.mp3", options);
    await vi.advanceTimersByTimeAsync(1800);
    player.play("slow.mp3", options);
    expect(fetchClip).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    finish();
    await vi.advanceTimersByTimeAsync(6000);
    expect(start).toHaveBeenCalledExactlyOnceWith(1.8, 0);
    expect(options.onError).not.toHaveBeenCalled();
  });

  it("話者変更時は古い取得を中止し、遅れて届く失敗で新しい声を止めない", async () => {
    const { player, options, fetchClip, start, close } = previewDevice();
    let reject!: () => void;
    fetchClip.mockImplementationOnce(() => new Promise((_, fail) => { reject = () => fail(new Error("cancelled")); }));
    player.play("a.mp3", options);
    player.play("b.mp3", options);
    expect(fetchClip.mock.calls[0][1].signal?.aborted).toBe(true);
    reject();
    await vi.advanceTimersByTimeAsync(6000);
    expect(start).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(options.onError).not.toHaveBeenCalled();
  });

  it("通信の時間切れで古い処理を破棄し、次のクリックで再取得できる", async () => {
    const { player, options, fetchClip, start, close } = previewDevice();
    fetchClip.mockImplementationOnce(() => new Promise(() => {}));
    player.play("slow.mp3", options);
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchClip.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(options.onError).toHaveBeenCalledOnce();
    expect(options.onLoading).toHaveBeenLastCalledWith(false);
    expect(close).toHaveBeenCalledOnce();
    player.play("slow.mp3", options);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchClip).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledOnce();
  });

  it.each(["進む", "止まる", "閉じる"])("読込期限の10ms前に予約し、出力時計が30ms刻みで動く場合（%s）", async mode => {
    const { player, options, fetchClip, outputs, start, stop } = previewDevice();
    fetchClip.mockImplementationOnce(() => new Promise(resolve => {
      setTimeout(() => resolve(new Response("sample")), 4990);
    }));
    player.play("a.mp3", options);
    vi.spyOn(outputs[0], "currentTime", "get").mockImplementation(() =>
      Math.floor(Math.min(performance.now(), mode === "進む" ? Infinity : 4990) / 30) * 0.03);
    await vi.advanceTimersByTimeAsync(5000);
    expect(start).toHaveBeenCalledOnce();
    expect(options.onError).not.toHaveBeenCalled();
    if (mode === "閉じる") player.stop();
    await vi.advanceTimersByTimeAsync(150);
    expect(options.onError).toHaveBeenCalledTimes(mode === "止まる" ? 1 : 0);
    expect(stop).toHaveBeenCalledTimes(mode === "進む" ? 0 : 1);
    expect(options.onLoading).toHaveBeenLastCalledWith(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("出力再開が期限直前でも、予約した冒頭の0.25秒を待つ", async () => {
    let resume!: () => void;
    const { player, options, start } = previewDevice(new Promise<void>(resolve => { resume = resolve; }));
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(4990);
    resume();
    await vi.advanceTimersByTimeAsync(500);
    expect(start).toHaveBeenCalledExactlyOnceWith(0.25, 0);
    expect(options.onLoading).toHaveBeenLastCalledWith(false);
    expect(options.onError).not.toHaveBeenCalled();
  });

  it.each(["fetch", "HTTP", "body"])("出力の再開待ちに %s が失敗しても、再試行は Web Audio で取得する", async failure => {
    const { player, clips, options, fetchClip, outputs } = previewDevice(new Promise<void>(() => {}));
    const error = new Error("offline");
    if (failure === "fetch") fetchClip.mockRejectedValueOnce(error);
    else {
      const response = new Response(null, { status: failure === "HTTP" ? 503 : 200 });
      if (failure === "body") vi.spyOn(response, "arrayBuffer").mockRejectedValueOnce(error);
      fetchClip.mockResolvedValueOnce(response);
    }
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(0);
    expect(options.onError).toHaveBeenCalledOnce();
    player.play("a.mp3", options);
    expect(fetchClip).toHaveBeenCalledTimes(2);
    expect(outputs).toHaveLength(2);
    expect(clips).toHaveLength(0);
    player.stop();
  });

  it("再試聴時の読み込み表示は出力が止まったときだけ出し、時間切れで解除する", async () => {
    const { player, options, outputs } = previewDevice();
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(1200);
    options.onLoading.mockClear();
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(1200);
    expect(options.onLoading).not.toHaveBeenCalled();
    outputs[0].frozenAt = 2.4;
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(80);
    expect(options.onLoading).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(70);
    expect(options.onLoading).toHaveBeenCalledExactlyOnceWith(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(options.onLoading).toHaveBeenLastCalledWith(false);
    expect(options.onError).toHaveBeenCalledOnce();
  });

  it("running でも時計が再生時刻まで進まなければ予約を止めて、再試行に音声要素を使う", async () => {
    const { player, clips, options, outputs, start, stop, close } = previewDevice();
    player.play("a.mp3", options);
    outputs[0].frozenAt = 0;
    await vi.advanceTimersByTimeAsync(4999);
    expect(start).toHaveBeenCalledExactlyOnceWith(0.25, 0);
    expect(options.onLoading).toHaveBeenCalledExactlyOnceWith(true);
    expect(options.onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(options.onError).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    player.play("a.mp3", options);
    expect(clips[0].play).toHaveBeenCalledOnce();
  });

  it("出力が中断された後は保存した音源を再開から0.25秒待って流す", async () => {
    const { player, options, outputs, fetchClip, start } = previewDevice();
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(2000);
    outputs[0].suspend();
    await vi.advanceTimersByTimeAsync(1000);
    player.play("a.mp3", options);
    expect(outputs[0].resume).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(100);
    expect(start).toHaveBeenLastCalledWith(2.25, 0);
    expect(options.onLoading).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(250);
    expect(options.onLoading).toHaveBeenLastCalledWith(false);
    expect(fetchClip).toHaveBeenCalledOnce();
  });

  it("出力再開の通知を受けても停止状態なら、次の操作まで流さない", async () => {
    const { player, clips, options, outputs, start } = previewDevice();
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(1200);
    outputs[0].suspend();
    outputs[0].resume.mockResolvedValueOnce(undefined);
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(0);
    expect(start).toHaveBeenCalledOnce();
    expect(options.onError).toHaveBeenCalledOnce();
    expect(clips).toHaveLength(0);
    player.play("a.mp3", options);
    expect(clips[0].play).toHaveBeenCalledOnce();
    player.stop();
  });

  it("時間切れのデコードが再試行後に成功しても、古い声は鳴らさない", async () => {
    const { player, clips, options, decode, start } = previewDevice();
    let finish!: () => void;
    decode.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ duration: 1 }); }));
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(5000);
    player.play("a.mp3", options);
    clips[0].resolve();
    finish();
    await vi.advanceTimersByTimeAsync(5000);
    expect(start).not.toHaveBeenCalled();
    expect(options.onError).toHaveBeenCalledOnce();
    expect(clips[0].pause).not.toHaveBeenCalled();
  });

  it.each([
    ["iPhone", 5, true], ["iPad", 5, true], ["Macintosh", 5, true],
    ["Macintosh", 0, false], ["Windows NT 10.0; Win64; x64", 10, false],
  ] as const)("%s（タッチ点数 %i）で試聴に音声要素を使うかを選ぶ", async (userAgent, maxTouchPoints, media) => {
    vi.stubGlobal("navigator", { userAgent, maxTouchPoints });
    const { player, clips, options, outputs, fetchClip } = previewDevice();
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(0);
    expect(clips).toHaveLength(media ? 1 : 0);
    expect(outputs).toHaveLength(media ? 0 : 1);
    expect(fetchClip).toHaveBeenCalledTimes(media ? 0 : 1);
    player.stop();
  });

  it.each(["resume", "decode", "stalled"] as const)("%s 失敗時は自動再生せず、同じ声の再試行から音声要素を使う", async failure => {
    const resume = failure === "resume" ? Promise.reject(new Error("blocked"))
      : failure === "stalled" ? new Promise<void>(() => {}) : undefined;
    const { player, clips, options, outputs, decode, close } = previewDevice(resume);
    if (failure === "decode") decode.mockRejectedValueOnce(new Error("decode failed"));
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(5500);
    expect(options.onError).toHaveBeenCalledOnce();
    expect(options.onLoading).toHaveBeenLastCalledWith(false);
    expect(close).toHaveBeenCalledOnce();
    expect(clips).toHaveLength(0);
    player.play("a.mp3", options);
    expect(clips[0].play).toHaveBeenCalledOnce();
    clips[0].onended!();
    player.play("a.mp3", options);
    expect(clips[1].play).toHaveBeenCalledOnce();
    player.stop();
    expect(clips[1].pause).toHaveBeenCalledOnce();
    player.play("a.mp3", options);
    expect(clips[2].play).toHaveBeenCalledOnce();
    player.reset();
    player.play("a.mp3", options);
    expect(outputs).toHaveLength(2);
    player.stop();
  });

  it.each(["error", "timeout", "construct", "play"])("音声要素の %s 失敗後も、閉じるまでは同じ声を音声要素で再試行する", async failure => {
    const { player, clips, options, outputs, decode } = previewDevice();
    decode.mockRejectedValueOnce(new Error("unsupported"));
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(0);
    const Audio = globalThis.Audio;
    if (failure === "construct") vi.stubGlobal("Audio", class { constructor() { throw new Error("unavailable"); } });
    if (failure === "play") vi.stubGlobal("Audio", class extends Audio {
      override play = () => { throw new Error("blocked"); };
    });
    player.play("a.mp3", options);
    if (failure === "error") clips[0].onerror!();
    if (failure === "timeout") await vi.advanceTimersByTimeAsync(5000);
    if (failure === "construct" || failure === "play") vi.stubGlobal("Audio", Audio);
    expect(options.onError).toHaveBeenCalledTimes(2);
    expect(options.onLoading).toHaveBeenLastCalledWith(false);
    expect(vi.getTimerCount()).toBe(0);
    const count = clips.length;
    player.play("a.mp3", options);
    expect(outputs).toHaveLength(1);
    expect(clips[count].play).toHaveBeenCalledOnce();
    player.reset();
    player.play("a.mp3", options);
    expect(outputs).toHaveLength(2);
    player.stop();
  });

  it("HTTPエラーは次の試聴で再取得し、再生の予約中に練習に戻れば声は重ならない", async () => {
    const { player, clips, options, fetchClip, start, stop, close } = previewDevice();
    fetchClip.mockResolvedValueOnce(new Response(null, { status: 503 }));
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(0);
    expect(options.onError).toHaveBeenCalledOnce();
    player.play("a.mp3", options);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchClip).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledExactlyOnceWith(0.25, 0);
    player.play("time.mp3", { kind: "time" });
    expect(stop).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledTimes(2);
    expect(clips[0].src).toBe("time.mp3");
    expect(clips[0].play).toHaveBeenCalledOnce();
  });

  it("Web Audio を開けないときは音声要素で試聴し、読み込み表示を再生開始と中止で消す", async () => {
    const { player, clips } = audioDevice();
    vi.stubGlobal("AudioContext", class { constructor() { throw new Error("unavailable"); } });
    const onLoading = vi.fn();
    const onError = vi.fn();
    player.play("a.mp3", { kind: "preview", onLoading, onError });
    player.play("a.mp3", { kind: "preview", onLoading, onError });
    await vi.advanceTimersByTimeAsync(2000);
    expect(clips).toHaveLength(1);
    expect(clips[0].play).toHaveBeenCalledOnce();
    expect(onLoading).toHaveBeenCalledExactlyOnceWith(true);
    clips[0].onplaying!();
    expect(onLoading).toHaveBeenLastCalledWith(false);
    clips[0].onwaiting!();
    expect(onLoading).toHaveBeenLastCalledWith(true);
    player.stop();
    expect(onLoading).toHaveBeenLastCalledWith(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(onError).not.toHaveBeenCalled();
  });

  it("Web Audio 未対応では音声要素の読み込みを5秒で打ち切り、再試行後の古いエラーを無視する", async () => {
    const { player, clips } = audioDevice();
    vi.stubGlobal("AudioContext", undefined);
    const options = { kind: "preview", onError: vi.fn(), onLoading: vi.fn() } as const;
    player.play("a.wav", options);
    await vi.advanceTimersByTimeAsync(4999);
    expect(options.onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(options.onError).toHaveBeenCalledOnce();
    expect(options.onLoading).toHaveBeenLastCalledWith(false);
    player.play("a.wav", options);
    clips[0].reject(new Error("cancelled"));
    clips[1].resolve();
    await vi.advanceTimersByTimeAsync(5000);
    expect(options.onError).toHaveBeenCalledOnce();
    expect(clips[1].pause).not.toHaveBeenCalled();
  });
});

describe("応援の話者と音声", () => {
  it("同じ表示名でも声の特徴は話者ごとに読み込み、説明がなくても選べる", () => {
    const speakers = collectVoices(lines, {
      "a/name.txt": "あおい", "a/description.txt": "明るい声\n",
      "b/name.txt": "あおい", "c/description.txt": "名前のない声",
    }, { "a/good-0.mp3": "a", "b/good-0.mp3": "b", "c/good-0.mp3": "c" });
    expect(speakers.map(s => [s.id, s.name, s.description])).toEqual([
      ["a", "あおい", "明るい声"], ["b", "あおい", undefined],
    ]);
  });

  const names = ["男性A", "男性B", "男性C", "女性A", "女性B", "女性C"];
  const labels: Record<string, string> = {};
  const files: Record<string, string> = {};
  names.forEach((name, i) => {
    const folder = `/src/client/audio/cheers/test-${i}/`;
    labels[folder + "name.txt"] = name;
    if (name === "男性C") labels[folder + "description.txt"] = "高めで爽やか";
    for (const line of lines) {
      const path = folder + line.id + ".mp3";
      files[path] = path;
    }
  });
  const voices = collectVoices(lines, labels, files);

  it.each(names)("%sの全台詞を用意すれば専用120本を含む431本を読み込む", name => {
    const voice = voices.find(item => item.name === name);
    expect(voice).toBeDefined();
    expect(lines.filter(line => !voice!.clips.has(line.id)).map(line => line.id)).toEqual([]);
    expect(voice!.clips.size).toBe(431);
  });

  it("男性Cの全台詞と通常・ヤジの試聴には指定の話者の音源を使う", () => {
    const id = "test-2";
    const voice = voices.find(item => item.name === "男性C")!;
    expect(voice).toMatchObject({ id, description: "高めで爽やか" });
    const folder = `/src/client/audio/cheers/${id}/`;
    expect(voice.clips).toEqual(new Map(lines.map(line => [line.id, folder + line.id + ".mp3"])));
    expect(previewClip(voice)).toBe(folder + "good-0.mp3");
    expect(previewClip(voice, "heckle")).toBe(folder + "heckle-0.mp3");
  });

  it.each([
    ["男性A", "good-0"], ["男性B", "good-0"], ["男性C", "good-0"],
    ["女性A", "done-5"], ["女性B", "done-5"], ["女性C", "done-5"],
  ])("%s の試聴には %s を使う", (name, id) => {
    const clips = new Map([["good-0", "short.mp3"], ["done-5", "long.wav"]]);
    expect(previewClip({ id: "speaker", name, clips })).toBe(clips.get(id));
  });

  it("試聴用の台詞が未収録なら、同じ話者の音声から選ぶ", () => {
    const voices = collectVoices(lines, {
      "a/name.txt": "男性A", "b/name.txt": "女性B", "c/name.txt": "女性C",
    }, {
      "a/good-1.mp3": "first.mp3", "a/done-5.mp3": "long.mp3",
      "b/good-0.mp3": "short.mp3", "c/good-1.wav": "other.wav",
    });
    expect(voices.map(voice => previewClip(voice))).toEqual(["first.mp3", "short.mp3", "other.wav"]);
    expect(previewClip(voices[0], "heckle")).toBe("first.mp3");
  });

  it("先頭にヤジが並ぶ台本でも、指定の試聴がなければ同じ話者の通常の声を優先する", () => {
    const reordered = ["heckle-1", "good-1"].map(id => lines.find(line => line.id === id)!);
    vi.spyOn(catalog, "lines", "get").mockReturnValue(reordered);
    const voice = { id: "a", name: "男性A", clips: new Map([["heckle-1", "hey.mp3"], ["good-1", "good.mp3"]]) };
    expect(previewClip(voice, "heckle")).toBe("good.mp3");
    voice.clips.delete("good-1");
    expect(previewClip(voice, "heckle")).toBe("hey.mp3");
    expect(previewClip(voice)).toBeUndefined();
  });

  it("ヤジありを選んだときだけ「ヘイヘイヘイヘーイ！」を試聴できる", () => {
    const voice = { id: "a", name: "男性A", clips: new Map([["heckle-0", "hey.mp3"], ["good-0", "good.mp3"]]) };
    expect(previewClip(voice, "heckle")).toBe("hey.mp3");
    expect(previewClip(voice)).toBe("good.mp3");
    voice.clips.delete("good-0");
    expect(previewClip(voice)).toBeUndefined();
    expect(previewClip(voice, "heckle")).toBe("hey.mp3");
  });

  it("フォルダ名によらず男性、女性、その他の順に表示名で並べ、音声との対応を保つ", () => {
    const labels = ["女性C", "あおい", "男性B", "女性A", "男性A", "女性B", "男性C"];
    const voices = collectVoices(lines,
      Object.fromEntries(labels.map((name, i) => [`${i}/name.txt`, name])),
      Object.fromEntries(labels.map((_, i) => [`${i}/good-0.mp3`, `${i}.mp3`])),
    );
    expect(voices.map(v => v.name)).toEqual(["男性A", "男性B", "男性C", "女性A", "女性B", "女性C", "あおい"]);
    expect(voices.find(v => v.id === "2")?.clips.get("good-0")).toBe("2.mp3");
  });

  it("台詞のIDを話者ごとに引き、別の話者の収録で穴埋めしない", () => {
    const voices = collectVoices(lines, {
      "voices/b/name.txt": "みどり\n",
      "voices/a/name.txt": "あおい",
      "voices/empty/name.txt": "未収録",
      "voices/blank/name.txt": "  ",
    }, {
      "voices/b/good-0.wav": "b1",
      "voices/a/good-0.mp3": "a1",
      "voices/a/perfect-0.mp3": "a2",
      "voices/empty/unknown-0.mp3": "unknown",
      "voices/blank/good-0.mp3": "blank",
      "voices/other/good-0.wav": "other",
    });
    expect(voices.map(v => [v.id, v.name])).toEqual([["a", "あおい"], ["b", "みどり"]]);
    expect(voices[0].clips).toEqual(new Map([["good-0", "a1"], ["perfect-0", "a2"]]));
    expect(voices[1].clips.get("good-0")).toBe("b1");
    expect(voices[1].clips.get("perfect-0")).toBeUndefined();
    expect(collectVoices(lines, {}, {})).toEqual([]);
  });

  it("選択時だけ読み込み、話者の切り替えや未収録の台詞で直前の再生を止める", async () => {
    const { player, clips } = audioDevice();
    player.play(undefined);
    expect(clips).toHaveLength(0);
    const failed = vi.fn();
    player.play("a.mp3", { onError: failed });
    player.play("b.wav");
    expect(clips.map(c => c.src)).toEqual(["a.mp3", "b.wav"]);
    expect(clips[0].pause).toHaveBeenCalledOnce();
    expect(clips[0].removeAttribute).toHaveBeenCalledWith("src");
    expect(clips[0].load).toHaveBeenCalledOnce();
    clips[0].reject(new Error("replaced"));
    clips[1].resolve();
    await vi.advanceTimersByTimeAsync(3000);
    expect(failed).not.toHaveBeenCalled();
    expect(clips[1].pause).not.toHaveBeenCalled();
    player.play(undefined);
    expect(clips).toHaveLength(2);
    expect(clips[1].pause).toHaveBeenCalledOnce();
    expect(clips[1].removeAttribute).toHaveBeenCalledExactlyOnceWith("src");
    expect(clips[1].load).toHaveBeenCalledOnce();
    player.stop();
    expect(clips[1].pause).toHaveBeenCalledOnce();
    expect(clips[1].removeAttribute).toHaveBeenCalledOnce();
    expect(clips[1].load).toHaveBeenCalledOnce();
  });

  it("文字が消えた後でもミスなら称賛を止め、正解やミスへの励ましでは止めない", async () => {
    const { player, clips } = audioDevice();
    player.play("good.mp3");
    clips[0].resolve();
    await vi.advanceTimersByTimeAsync(1600);
    player.onStrike(true);
    expect(clips[0].pause).not.toHaveBeenCalled();
    player.onStrike(false);
    expect(clips[0].pause).toHaveBeenCalledOnce();
    player.play("easy.mp3", { kind: "miss" });
    player.onStrike(false);
    expect(clips[1].pause).not.toHaveBeenCalled();
  });

  it("正解に戻ったら読み込み中のヤジだけを取り消し、古い通知も無視する", async () => {
    const { player, clips } = audioDevice();
    const failed = vi.fn();
    player.play("heckle.mp3", { kind: "heckle", onError: failed });
    const late = clips[0].onplaying!;
    player.onStrike(false);
    expect(clips[0].pause).not.toHaveBeenCalled();
    player.onStrike(true);
    expect(clips[0].pause).toHaveBeenCalledOnce();
    player.play("comeback.mp3");
    late();
    clips[0].reject(new Error("cancelled"));
    clips[1].resolve();
    await vi.advanceTimersByTimeAsync(3000);
    expect(failed).not.toHaveBeenCalled();
    expect(clips[1].pause).not.toHaveBeenCalled();
  });

  it("正解に戻っても、既に聞こえているヤジは最後まで流す", () => {
    const { player, clips } = audioDevice();
    player.play("taunt.mp3", { kind: "heckle" });
    clips[0].onplaying!();
    player.onStrike(true);
    expect(clips[0].pause).not.toHaveBeenCalled();
    player.play("after.mp3", { kind: "time" });
    expect(clips[0].pause).toHaveBeenCalledOnce();
    expect(clips[1].play).toHaveBeenCalledOnce();
  });

  it.each(["praise", "miss", "heckle"] as const)("再生中の応援（%s）が終わってから、同じ再生要素で結果を一度だけ読む", async kind => {
    const { player, clips } = audioDevice();
    player.play("during.mp3", { kind });
    const clip = clips[0];
    clip.resolve();
    await Promise.resolve();
    const ended = clip.onended!;
    player.play("result.mp3", { kind: "result" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(clips).toHaveLength(1);
    expect(clip.src).toBe("during.mp3");
    expect(clip.pause).not.toHaveBeenCalled();
    expect(clip.play).toHaveBeenCalledOnce();
    ended();
    expect(clip.src).toBe("result.mp3");
    expect(clip.play).toHaveBeenCalledTimes(2);
    ended();
    clip.resolve();
    await vi.advanceTimersByTimeAsync(2000);
    expect(clip.pause).not.toHaveBeenCalled();
    clip.onended!();
    player.stop();
    expect(clip.pause).not.toHaveBeenCalled();
    expect(clip.play).toHaveBeenCalledTimes(2);
  });

  it("結果の声が未収録でも、すでに聞こえている声は最後まで流す", async () => {
    const { player, clips } = audioDevice();
    player.play("during.mp3");
    clips[0].resolve();
    await Promise.resolve();
    player.play(undefined, { kind: "result" });
    expect(clips[0].pause).not.toHaveBeenCalled();
    clips[0].onended!();
    expect(clips[0].play).toHaveBeenCalledOnce();
    expect(clips).toHaveLength(1);
  });

  it("完走時にまだ読み込み中の応援は結果より後に流さない", async () => {
    const { player, clips } = audioDevice();
    player.play("loading.mp3");
    const ended = clips[0].onended!;
    player.play("result.mp3", { kind: "result" });
    expect(clips[0].pause).toHaveBeenCalledOnce();
    expect(clips[1].src).toBe("result.mp3");
    ended();
    clips[0].resolve();
    clips[1].resolve();
    await vi.advanceTimersByTimeAsync(2000);
    expect(clips[1].pause).not.toHaveBeenCalled();
  });

  it("停止したら待機中の結果も破棄し、以前の終了通知で次の課題を妨げない", async () => {
    const { player, clips } = audioDevice();
    player.play("during.mp3");
    clips[0].resolve();
    await Promise.resolve();
    player.play("result.mp3", { kind: "result" });
    const ended = clips[0].onended!;
    const failed = clips[0].onerror!;
    player.stop();
    player.play("next.mp3");
    ended();
    failed();
    expect(clips.map(clip => clip.src)).toEqual(["during.mp3", "next.mp3"]);
    expect(clips[0].play).toHaveBeenCalledOnce();
    expect(clips[1].pause).not.toHaveBeenCalled();
  });

  it("再生途中でエラーになれば結果へ進み、結果の読み込みにも独立した期限を設ける", async () => {
    const { player, clips } = audioDevice();
    player.play("during.mp3");
    const clip = clips[0];
    clip.resolve();
    await vi.advanceTimersByTimeAsync(1000);
    const onError = vi.fn();
    player.play("result.mp3", { kind: "result", onError });
    const failed = clip.onerror!;
    failed();
    expect(clip.src).toBe("result.mp3");
    expect(clip.play).toHaveBeenCalledTimes(2);
    clip.pause.mockClear();
    failed();
    await vi.advanceTimersByTimeAsync(1499);
    expect(clip.pause).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(clip.pause).toHaveBeenCalledOnce();
    expect(clip.play).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledOnce();
  });

  it("一時的な読み込み待ちからは復帰し、1.5秒止まったままなら結果へ進む", async () => {
    const { player, clips } = audioDevice();
    player.play("during.mp3");
    const clip = clips[0];
    clip.onplaying!();
    player.play("result.mp3", { kind: "result" });
    clip.onwaiting!();
    await vi.advanceTimersByTimeAsync(1400);
    clip.onplaying!();
    await vi.advanceTimersByTimeAsync(2000);
    expect(clip.pause).not.toHaveBeenCalled();
    clip.onwaiting!();
    await vi.advanceTimersByTimeAsync(1000);
    // A late resolution of play() must not clear a newer buffering deadline.
    clip.resolve();
    await Promise.resolve();
    clip.onwaiting!();
    await vi.advanceTimersByTimeAsync(500);
    expect(clip.src).toBe("result.mp3");
    expect(clip.play).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])("試聴中の最初の打鍵で読み込みも止める（正解 %s）", async hit => {
    const { player, clips } = audioDevice();
    const onError = vi.fn();
    player.play("preview.mp3", { kind: "preview", onError });
    player.onStrike(hit);
    clips[0].reject(new Error("cancelled"));
    await vi.advanceTimersByTimeAsync(2000);
    expect(clips[0].pause).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it("終了済みの音声を解放し、古い終了イベントで新しい音声を解放しない", () => {
    const { player, clips } = audioDevice();
    player.play("first.mp3");
    const ended = clips[0].onended!;
    ended();
    player.play("second.mp3");
    expect(clips[0].pause).not.toHaveBeenCalled();
    ended();
    player.onStrike(false);
    expect(clips[1].pause).toHaveBeenCalledOnce();
  });

  it("古い読み込みの完了が新しい再生待ちの期限を解除しない", async () => {
    const { player, clips } = audioDevice();
    const failed = vi.fn();
    player.play("old.wav");
    player.play("late.mp3", { onError: failed });
    clips[0].resolve();
    await vi.advanceTimersByTimeAsync(1499);
    expect(clips[1].pause).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(clips[1].pause).toHaveBeenCalledOnce();
    clips[1].reject(new Error("aborted"));
    await vi.advanceTimersByTimeAsync(0);
    expect(failed).toHaveBeenCalledOnce();
  });

  it("再生拒否や音声機能が使えない環境でも練習を止めない", async () => {
    const { player, clips } = audioDevice();
    const failed = vi.fn();
    player.play("blocked.mp3", { onError: failed });
    clips[0].reject(new Error("blocked"));
    await vi.advanceTimersByTimeAsync(2000);
    expect(failed).toHaveBeenCalledOnce();
    vi.stubGlobal("Audio", undefined);
    player.play("absent.wav", { onError: failed });
    expect(failed).toHaveBeenCalledTimes(2);
  });
});
