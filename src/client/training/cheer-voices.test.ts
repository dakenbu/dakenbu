import { afterEach, describe, expect, it, vi } from "vitest";
import { collectVoices } from "../../shared/cheer-voices";
import * as catalog from "./cheers";
import { createCheerPlayer, previewClip, voices } from "./cheer-voices";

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

describe("応援の話者と音声", () => {
  it.each(["男性A", "男性B", "女性A", "女性B", "女性C"])("同梱の%sは専用120本を含む全台詞を収録している", name => {
    const voice = voices.find(item => item.name === name);
    expect(voice).toBeDefined();
    expect(lines.filter(line => !voice!.clips.has(line.id)).map(line => line.id)).toEqual([]);
    expect(voice!.clips.size).toBe(431);
  });

  it.each([
    ["男性A", "good-0"], ["男性B", "good-0"],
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
    const labels = ["女性C", "あおい", "男性B", "女性A", "男性A", "女性B"];
    const voices = collectVoices(lines,
      Object.fromEntries(labels.map((name, i) => [`${i}/name.txt`, name])),
      Object.fromEntries(labels.map((_, i) => [`${i}/good-0.mp3`, `${i}.mp3`])),
    );
    expect(voices.map(v => v.name)).toEqual(["男性A", "男性B", "女性A", "女性B", "女性C", "あおい"]);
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
    player.stop();
    expect(clips[1].pause).toHaveBeenCalledOnce();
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
