// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import * as cheerAudio from "./cheer-voices";
import { lines } from "./cheers";
import { handFrame } from "./hand-frames";
import * as canvas from "./hand-canvas";
import { Hands } from "./Hands";
import { KeyboardDiagram } from "./KeyboardDiagram";
import { begin } from "./lessons";
import { fresh, readProgress, saveProgress } from "./progress";
import { keepRetry } from "./room-pass-retry";
import type { TrainingRoom } from "./RoomTraining";
import TrainingPage from "./TrainingPage";

let root: Root;
let host: HTMLDivElement;
const rightHand = vi.fn(async (_frame: number) => {});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(canvas, "createSheetLoader").mockReturnValue(async () => null);
  vi.spyOn(canvas, "handPainter").mockImplementation((_, right) => ({
    show: right ? rightHand : async () => {}, cancel() {},
  }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  sessionStorage.clear();
  rightHand.mockClear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function room(previous = "test1"): TrainingRoom {
  return {
    slug: "lab", name: "研究室", anonymousToken: "test", returnTo: "/r/lab",
    member: { id: "member", nickname: "部員", linkedUserId: null, training: {
      passes: [{ examId: previous, guided: true }], bestGrade: previous === "test1" ? 1 : 2,
      notification: { provider: "slack", target: "target" },
    } },
  };
}

const mount = (room?: TrainingRoom) => act(async () => { root.render(createElement(TrainingPage, { room })); });
const click = (text: string) => act(async () => {
  const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent === text);
  expect(button?.disabled, text).toBe(false);
  button!.click();
});
const optIn = (label: string) => Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
  .find(input => input.closest("label")?.textContent?.includes(label))!;

const legacyMarker = JSON.stringify({ generation: "000000000000", state: "legacy" });
const cleared = JSON.stringify({ generation: "000000000001", state: "cleared" });
const notify = (key: string, oldValue: string | null, newValue: string | null) => act(async () => {
  window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue, storageArea: localStorage }));
});

function failStorageWrite(key?: string) {
  const set = Storage.prototype.setItem;
  return vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
    if (this === localStorage && k === key && !JSON.parse(v).state) throw new DOMException("quota", "QuotaExceededError");
    set.call(this, k, v);
  });
}

// Use the on-screen prompt so the test follows the actual shuffle.
async function finish(miss?: string) {
  const input = host.querySelector<HTMLInputElement>('[aria-label="練習用入力欄"]')!;
  act(() => input.focus());
  for (let count = 0; count < 15 && input.isConnected; count++) {
    const word = host.querySelector(".drill-spelling > div")!.textContent!.replaceAll("␣", " ");
    const keys = miss && word.includes(miss) ? word.replace(miss, miss.toLowerCase().repeat(5) + miss) : word;
    for (const key of keys) {
      act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
    }
  }
  await act(async () => {});
  expect(host.querySelector("#training-result")).not.toBeNull();
}

async function typeKeys(field: HTMLInputElement, keys: string) {
  for (const key of keys) {
    await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
  }
}

it("音声がない環境では文字だけの応援を案内し、オフのままスタイルを紹介する", async () => {
  vi.spyOn(cheerAudio, "voices", "get").mockReturnValue([]);
  await mount();
  const cheer = Array.from(host.querySelectorAll('[role="switch"]')).find(sw => sw.textContent === "応援")!;
  expect(cheer.getAttribute("aria-checked")).toBe("false");
  expect(document.getElementById(cheer.getAttribute("aria-describedby")!)?.textContent)
    .toBe("文字で応援します。「ヤジあり」も選べます。");
  expect(host.querySelector(".cheer-style, .drill-voices")).toBeNull();
  await click("応援");
  expect(cheer.hasAttribute("aria-describedby")).toBe(false);
  expect(host.querySelector(".cheer-style")).not.toBeNull();
  expect(host.querySelector(".drill-voices")).toBeNull();
});

it("ヤジありの選択を保存し、未収録の声でも3ミスで表示して練習中にふつうに戻せる", async () => {
  const clips = new Map([["good-0", "good.mp3"]]);
  vi.spyOn(cheerAudio, "voices", "get").mockReturnValue([{ id: "test", name: "テスト", clips }]);
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  await mount();
  await click("応援");
  await click("ヤジあり");
  await click("テスト");
  expect(readProgress()).toMatchObject({ cheer: true, cheerStyle: "heckle", cheerVoice: "test" });
  await click("F と J から始める");
  const field = host.querySelector<HTMLInputElement>('[aria-label="練習用入力欄"]')!;
  const miss = (repeat = false) => act(() => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "z", repeat, bubbles: true }));
  });
  const bubble = () => host.querySelector(".drill-cheer")?.textContent;
  miss();
  miss(true);
  miss();
  expect(bubble()).toBe("");
  // Re-selecting the active style must preserve the two misses.
  await click("ヤジあり");
  miss();
  expect(lines.find(line => line.text === bubble())?.kind).toBe("heckle");
  expect(play).not.toHaveBeenCalled();
  await click("ふつう");
  expect(bubble()).toBe("");
  expect(readProgress()).toMatchObject({ cheer: true, cheerStyle: "normal", cheerVoice: "test" });
  expect(host.querySelector('[aria-label="練習用入力欄"]')).toBe(field);
  await click("ヤジあり");
  await click("応援");
  expect(host.textContent).toContain("文字や声で応援。「ヤジあり」も選べます。");
  expect(host.querySelector(".cheer-style")).toBeNull();
  expect(host.querySelector(".drill-cheer")).toBeNull();
  expect(readProgress()).toMatchObject({ cheer: false, cheerStyle: "heckle", cheerVoice: "test" });
});

it("基礎で応援を切って入れ直すと、連続ミスと立て直し待ちを消してスタイルを保つ", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  saveProgress({ ...fresh(), cheer: true, cheerStyle: "heckle" });
  await mount();
  await click("F と J から始める");
  const field = host.querySelector<HTMLInputElement>('[aria-label="練習用入力欄"]')!;
  const cue = () => host.querySelector(".drill-cheer")?.textContent;
  await typeKeys(field, "zz");
  await click("応援");
  await click("応援");
  expect(readProgress()).toMatchObject({ cheer: true, cheerStyle: "heckle" });
  await typeKeys(field, "z");
  expect(cue()).toBe("");
  await typeKeys(field, "zz");
  expect(lines.find(line => line.text === cue())?.kind).toBe("heckle");
  await click("応援");
  await click("応援");
  clock.mockReturnValue(4000);
  await typeKeys(field, begin("intro", true).target.slice(0, 3));
  expect(cue()).toBe("");
});

it.each([0, 1])("途中でヤジありにしても、切り替え前のミスが%d回ならその回全体で降参を判定する", async misses => {
  await mount();
  await click("F と J から始める");
  const field = host.querySelector<HTMLInputElement>('[aria-label="練習用入力欄"]')!;
  await typeKeys(field, "z".repeat(misses));
  await click("応援");
  await click("ヤジあり");
  await finish();
  const result = lines.find(l => l.text === host.querySelector("#training-result + p")?.textContent);
  expect(result).toBeDefined();
  expect(result?.kind === "bow").toBe(misses === 0);
});

it("やり直すと再生中のヤジ、連続ミス、立て直し待ちが消える", async () => {
  const clips = new Map(lines.map(line => [line.id, line.id + ".mp3"]));
  vi.spyOn(cheerAudio, "voices", "get").mockReturnValue([{ id: "test", name: "テスト", clips }]);
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  saveProgress({ ...fresh(), cheer: true, cheerStyle: "heckle", cheerVoice: "test", exams: { dan1: ["solo"] } });
  await mount();
  await click("研究で使う英単語");
  const field = host.querySelector<HTMLInputElement>('[aria-label="練習用入力欄"]')!;
  await typeKeys(field, "!!!");
  expect(play).toHaveBeenCalledOnce();
  await click("やり直す");
  expect(pause).toHaveBeenCalledOnce();
  expect(host.querySelector(".drill-cheer")?.textContent).toBe("");
  clock.mockReturnValue(4000);
  const word = host.querySelector(".drill-spelling > div")!.textContent!;
  await typeKeys(field, word.slice(0, 3));
  expect(play).toHaveBeenCalledOnce();
  await typeKeys(field, "!!");
  await click("やり直す");
  await typeKeys(field, "!!");
  expect(play).toHaveBeenCalledOnce();
  await typeKeys(field, "!");
  expect(play).toHaveBeenCalledTimes(2);
});

it("基礎の話者を途中で切り替えても連続ミスと立て直し待ちを保ち、試聴失敗後も続けられる", async () => {
  vi.spyOn(cheerAudio, "voices", "get").mockReturnValue(["声A", "声B"].map(id => ({
    id, name: id, clips: new Map(lines.map(line => [line.id, id + "/" + line.id + ".mp3"])),
  })));
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValueOnce(new Error("blocked")).mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  saveProgress({ ...fresh(), cheer: true, cheerStyle: "heckle", cheerVoice: "声A" });
  await mount();
  await click("F と J から始める");
  const field = host.querySelector<HTMLInputElement>('[aria-label="練習用入力欄"]')!;
  await typeKeys(field, "zz");
  await click("声B");
  await click("声Bを試聴");
  expect(host.textContent).toContain("試聴できませんでした。");
  expect(play).toHaveBeenCalledOnce();
  await typeKeys(field, "z");
  expect((play.mock.contexts[1] as HTMLMediaElement).getAttribute("src")).toMatch(/^声B\/heckle-/);
  await click("声A");
  expect(host.textContent).not.toContain("試聴できませんでした。");
  clock.mockReturnValue(4000);
  await typeKeys(field, begin("intro", true).target.slice(0, 3));
  expect((play.mock.contexts[2] as HTMLMediaElement).getAttribute("src")).toMatch(/^声A\/comeback-/);
  expect(host.querySelector('[aria-label="練習用入力欄"]')).toBe(field);
});

it("ヤジありでノーミス完走すると結果画面の台詞を選んだ話者で読む", async () => {
  const clips = new Map(lines.filter(line => line.kind === "bow").map(line => [line.id, line.id + ".mp3"]));
  vi.spyOn(cheerAudio, "voices", "get").mockReturnValue([{ id: "test", name: "テスト", clips }]);
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  saveProgress({ ...fresh(), cheer: true, cheerStyle: "heckle", cheerVoice: "test" });
  await mount();
  await click("F と J から始める");
  await finish();
  const line = lines.find(l => l.text === host.querySelector("#training-result + p")?.textContent);
  expect(line?.kind).toBe("bow");
  expect(play).toHaveBeenCalledOnce();
  expect(play.mock.contexts[0]).toMatchObject({ src: expect.stringContaining(clips.get(line!.id)!) });
});

it.each([1, 3])("残り%d打でヤジが出たら、最終打の応援を重ねず結果で立て直しを一度ほめる", async remaining => {
  const clips = new Map(lines.map(line => [line.id, line.id + ".mp3"]));
  vi.spyOn(cheerAudio, "voices", "get").mockReturnValue([{ id: "test", name: "テスト", clips }]);
  const played: string[] = [];
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (this: HTMLMediaElement) {
    played.push(this.getAttribute("src")!);
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  saveProgress({ ...fresh(), cheer: true, cheerStyle: "heckle", cheerVoice: "test" });
  await mount();
  await click("F と J から始める");
  const field = host.querySelector<HTMLInputElement>('[aria-label="練習用入力欄"]')!;
  const target = begin("intro", true).target;
  await typeKeys(field, target.slice(0, -remaining));
  clock.mockReturnValue(4000);
  await typeKeys(field, "zzz");
  const last = play.mock.contexts.at(-1) as HTMLMediaElement;
  expect(played.at(-1)).toMatch(/^heckle-/);
  const count = played.length;
  clock.mockReturnValue(7000);
  await typeKeys(field, target.slice(-remaining));
  const text = host.querySelector("#training-result + p")?.textContent;
  expect(lines.find(line => line.text === text)?.kind).toBe("comeback");
  expect(played).toHaveLength(count);
  last.dispatchEvent(new Event("ended"));
  expect(played).toHaveLength(count + 1);
  expect(played.at(-1)).toMatch(/^comeback-/);
});

it.each(["最後まで聞く", "もう一度", "タブを隠す"])("応援中でも結果をすぐ表示する（%s）", async action => {
  const clips = new Map(lines.map(line => [line.id, line.id + ".mp3"]));
  vi.spyOn(cheerAudio, "voices", "get").mockReturnValue([{ id: "test", name: "テスト", clips }]);
  saveProgress({ ...fresh(), cheer: true, cheerVoice: "test" });
  const played: { clip: HTMLMediaElement; src: string }[] = [];
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (this: HTMLMediaElement) {
    played.push({ clip: this, src: this.getAttribute("src")! });
  });
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  await mount();
  await click("F と J から始める");
  const field = host.querySelector<HTMLInputElement>('[aria-label="練習用入力欄"]')!;
  for (const key of begin("intro", true).target) {
    await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
  }
  const line = lines.find(l => l.text === host.querySelector("#training-result + p")?.textContent);
  expect(line?.kind).toBe("perfect");
  expect(played).toHaveLength(1);
  expect(played[0].src).toMatch(/^good-/);
  expect(pause).not.toHaveBeenCalled();
  if (action === "もう一度") await click("もう一度");
  if (action === "タブを隠す") {
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
  }
  played[0].clip.dispatchEvent(new Event("ended"));
  if (action === "最後まで聞く") {
    expect(played).toHaveLength(2);
    expect(played[1].src).toBe(clips.get(line!.id));
    expect(pause).not.toHaveBeenCalled();
  } else {
    expect(pause).toHaveBeenCalledOnce();
    expect(played).toHaveLength(1);
  }
});

it("任意の日本語練習は4課題を初めて終えたときだけ結果に実績を表示する", async () => {
  saveProgress({ ...fresh(), completed: ["kana", "long", "sounds"], exams: { test2: ["guided"] } });
  await mount();
  await click("講義で使う言葉");
  await finish();
  expect(host.querySelector(".drill-sheet")?.textContent).toContain("実績解除　日本語練習");
  await click("もう一度");
  await finish();
  expect(host.querySelector(".drill-sheet")?.textContent).not.toContain("実績解除");
  await click("練習一覧へ");
  expect(host.querySelector("#stage-kana")?.textContent).toContain("実績解除");
});

it("一覧に級と段の2行を表示し、五段合格時は最高段位と自主練へのリンクを示す", async () => {
  saveProgress({ ...fresh(), exams: { dan4: ["solo"] } });
  await mount();
  expect(host.textContent).toContain("段位に挑戦");
  const rows = host.querySelectorAll('nav[aria-label="練習を選ぶ"] > div');
  expect(rows).toHaveLength(2);
  expect(rows[1].textContent).toBe("初段二段三段四段五段");
  expect(host.querySelector("#stage-mixedNotes")?.textContent).toContain("7問・ガイドなし・正確率 98%");
  await click("五段の力だめし");
  expect(host.querySelector(".drill-keys")).toBeNull();
  await finish();
  const result = host.querySelector(".drill-sheet")!;
  expect(result.textContent).toContain("基礎練習の最高段位です");
  expect(result.textContent).not.toContain("実績解除");
  expect(result.querySelector('a[href="/practice"]')?.textContent).toContain("自主練へ");
  expect(result.querySelector('a[href="/practice"] .page-link-icon')).toBeTruthy();
  expect(host.querySelector(".drill > header")?.textContent).toContain("腕前　五段（ガイドなし）");
  expect(readProgress().exams.dan5).toEqual(["solo"]);
});

it("keeps one lesson view, start and finish through both retry controls", async () => {
  vi.stubEnv("ANONYMOUS_USAGE", "1");
  const posts: Record<string, unknown>[] = [];
  const id = crypto.randomUUID();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/usage") posts.push(JSON.parse(String(init.body)));
    return Response.json({ id }, { status: 201 });
  });
  saveProgress({ ...fresh(), exams: { dan1: ["solo"] } });
  await mount();
  await click("研究で使う英単語");
  const field = host.querySelector<HTMLInputElement>('[aria-label="練習用入力欄"]')!;
  await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "!", bubbles: true })); });
  await click("やり直す");
  expect(posts.map(p => p.event)).toEqual(["view", "start"]);
  await finish();
  await click("もう一度");
  await finish();
  expect(posts).toEqual([
    { event: "view", page: "lesson" },
    { event: "start", page: "lesson", item: "englishWords", id },
    { event: "finish", page: "lesson", item: "englishWords", id },
  ]);
});

it.each([false, true])("counts a first miss and completion regardless of a failed exam, room=%s", async inRoom => {
  vi.stubEnv("ANONYMOUS_USAGE", "1");
  const posts: Record<string, unknown>[] = [];
  const id = crypto.randomUUID();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url === "/api/usage") posts.push(JSON.parse(String(init.body)));
    return Response.json({ id }, { status: 201 });
  });
  const current = inRoom ? room() : undefined;
  saveProgress({ ...fresh(), exams: { dan1: ["solo"] } }, current?.member.id);
  await mount(current);
  expect(posts).toHaveLength(0);
  await click("二段の力だめし");
  const page = inRoom ? "roomExam" : "exam";
  expect(posts).toEqual([{ event: "view", page }]);
  const field = host.querySelector<HTMLInputElement>('[aria-label="練習用入力欄"]')!;
  for (const input of [{ key: "Process", isComposing: true }, { key: "Shift" }, { key: "a", ctrlKey: true }]) {
    await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { ...input, bubbles: true })); });
  }
  expect(posts).toHaveLength(1);
  await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "!", bubbles: true })); });
  expect(posts[1]).toEqual({ event: "start", page, item: "dan2", id });
  await finish("S");
  expect(host.querySelector("#training-result")?.textContent).toContain("力だめしの記録");
  expect(posts[2]).toEqual({ event: "finish", page, item: "dan2", id });
  await click("このキーを復習する");
  expect(posts.slice(3)).toEqual([{ event: "view", page: inRoom ? "roomLesson" : "lesson" }]);
});

it("不合格時に大文字の打ち方を示し、同じ段の該当する練習を開く", async () => {
  saveProgress({ ...fresh(), exams: { dan1: ["solo"] } });
  await mount();
  await click("二段の力だめし");
  await finish("S");
  expect(host.querySelector(".drill-sheet")?.textContent).toContain("右の小指で Shift");
  await click("このキーを復習する");
  expect(host.querySelector(".drill-practice h2")?.textContent).toContain("大文字で始めてピリオドで結ぶ");
  expect(host.querySelector(".drill-keys")).not.toBeNull();
});

it.each([
  ["test1", "初段", "chi", "T", "t"],
  ["dan4", "五段", "shi", "I", "i"],
  ["dan4", "五段", "Fig.", "f", "F"],
])(
  "%s 合格後の%sで %s を打つとき、別の綴りと英字の大小を区別して案内する", async (previous, rank, syllable, key, correction) => {
    saveProgress({ ...fresh(), exams: { [previous]: ["solo"] } });
    await mount();
    await click(rank + "の力だめし");
    const field = host.querySelector<HTMLInputElement>('[aria-label="練習用入力欄"]')!;
    const press = (key: string, shiftKey = false, caps = false) => act(() => {
      const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true });
      if (caps) Object.defineProperty(event, "getModifierState", { value: (name: string) => name === "CapsLock" });
      field.dispatchEvent(event);
    });
    const prompt = () => host.querySelector(".drill-spelling > div")!.textContent!.replaceAll("␣", " ");
    for (let i = 0; i < 7 && field.isConnected && !prompt().includes(syllable); i++) {
      for (const k of prompt()) press(k);
    }
    expect(prompt()).toContain(syllable);
    for (const k of prompt().slice(0, prompt().indexOf(syllable) + (key === "I" ? 1 : 0))) press(k);
    const status = () => host.querySelector('.drill-practice [role="status"]')?.textContent;
    const needsShift = correction === "F";
    press(key, !needsShift);
    expect(status()).toContain(needsShift ? "Shift を押しながら、大文字" : "Shift を離して、小文字");
    press(key, false, true);
    expect(status()).toContain("Caps Lock");
    press("Q", true);
    expect(status()).toBe("同じ文字をもう一度。");
    press(correction, needsShift);
    expect(status()).not.toContain("もう一度");
    expect(host.querySelector(".drill-keys")).toBeNull();
  },
);

it.each(["v1", "v2", "v2 同時受信"])("別タブでの消去失敗なら再送用の記録を保ち、%s の消去が確定したら破棄する", async version => {
  const r = room("test2");
  const oldKey = "dakenbu_training_v1:" + r.member.id;
  const key = "dakenbu_training_v2:" + r.member.id;
  const retry = "dakenbu_training_retry:" + r.member.id + ":test1";
  const pass = { examId: "test1", guided: false, correctKeys: 40, missKeys: 0 };
  localStorage.setItem(oldKey, JSON.stringify({ guide: true, completed: ["intro"], resume: "semicolon",
    exams: { test1: ["solo"] } }));
  keepRetry(r.member.id, pass);
  keepRetry("other", pass);
  await mount(r);
  expect(host.textContent).toContain("もう一度保存する");
  // Fail the actual removal, first before migration and then after
  // starting an exercise. Neither path needs to roll back a v2 write.
  const failRemoval = () => {
    const remove = vi.spyOn(Storage.prototype, "removeItem").mockImplementationOnce(() => {
      throw new Error("blocked");
    });
    expect(saveProgress(null, r.member.id)).toBe(false);
    expect(remove).toHaveBeenCalledWith(oldKey);
    remove.mockRestore();
  };
  failRemoval();
  expect(localStorage.getItem(key)).toBe(legacyMarker);
  await notify(key, null, legacyMarker);
  expect(host.textContent).toContain("もう一度保存する");
  expect(sessionStorage.getItem(retry)).not.toBeNull();

  await click("F と J から始める");
  const practice = host.querySelector(".drill-practice");
  expect(practice).not.toBeNull();
  const saved = localStorage.getItem(key);
  expect(saved).not.toBeNull();
  failRemoval();
  expect(localStorage.getItem(key)).toBe(saved);
  await notify(key, legacyMarker, saved);
  expect(host.querySelector(".drill-practice")).toBe(practice);
  expect(sessionStorage.getItem(retry)).not.toBeNull();
  const old = localStorage.getItem(oldKey);
  if (version === "v1") localStorage.removeItem(oldKey);
  else expect(saveProgress(null, r.member.id)).toBe(true);
  if (version === "v2 同時受信") await notify(key, saved, cleared);
  await notify(oldKey, old, null);
  if (version === "v2") await notify(key, saved, cleared);
  expect(host.querySelector(".drill-practice")).toBeNull();
  expect(host.textContent).not.toContain("もう一度保存する");
  expect(host.querySelector(".drill > header")?.textContent).toContain("腕前　2級");
  expect(sessionStorage.getItem(retry)).toBeNull();
  expect(sessionStorage.getItem("dakenbu_training_retry:other:test1")).not.toBeNull();
});

const saveModes = ["ロック待ち", "v1 保存失敗", "v2 保存失敗", "保存成功"];
it.each(["新版", "旧版"].flatMap(source => saveModes.map(mode => ({ source, mode }))))(
  "1回の消去に伴う2通の通知の間に始めた練習を中断しない（$source / $mode）", async ({ source, mode }) => {
    const key = "dakenbu_training_v2";
    const oldKey = "dakenbu_training_v1";
    expect(saveProgress({ ...fresh(), completed: ["intro"] })).toBe(true);
    await mount();
    const previous = localStorage.getItem(key);
    const legacy = localStorage.getItem(oldKey);
    if (source === "旧版") {
      localStorage.removeItem(oldKey);
      await notify(oldKey, legacy, null);
      // Another new tab confirmed this legacy deletion under the shared lock.
      expect(localStorage.getItem(key)).toBe(cleared);
    } else {
      expect(saveProgress(null)).toBe(true);
      await notify(key, previous, cleared);
    }

    let release: (() => void) | undefined;
    if (mode === "ロック待ち") {
      vi.stubGlobal("navigator", { locks: { request: (_: string, write: () => boolean) =>
        new Promise<boolean>(resolve => { release = () => resolve(write()); }) } });
    }
    const quota = failStorageWrite(mode === "v1 保存失敗" ? oldKey : mode === "v2 保存失敗" ? key : undefined);
    await click("F と J から始める");
    const practice = host.querySelector(".drill-practice");
    expect(practice).not.toBeNull();
    if (mode === "ロック待ち") expect(release).toBeDefined();
    if (mode.includes("失敗")) expect(host.textContent).toContain("進捗を保存できません");
    if (source === "旧版") await notify(key, previous, cleared);
    else await notify(oldKey, legacy, null);
    quota.mockRestore();
    await act(async () => { release?.(); });
    expect(host.querySelector(".drill-practice")).toBe(practice);

    if (mode === "v2 保存失敗") {
      const recreated = localStorage.getItem(oldKey);
      expect(recreated).not.toBeNull();
      localStorage.removeItem(oldKey);
      await notify(oldKey, recreated, null);
      expect(host.querySelector(".drill-practice")).toBeNull();
    }
  },
);

it.each(["移行前に旧版から消去", "旧版から消去", "新版から消去"])(
  "旧版の保存先も作れないときは、%sした後に得た合格を次の明示的な消去まで保つ", async source => {
    const r = room();
    const key = "dakenbu_training_v2:" + r.member.id;
    const oldKey = "dakenbu_training_v1:" + r.member.id;
    const retry = "dakenbu_training_retry:" + r.member.id + ":dan1";
    const save = vi.spyOn(api, "saveTrainingPass").mockRejectedValue(new Error("offline"));
    if (source.startsWith("移行前")) localStorage.setItem(oldKey, JSON.stringify(fresh()));
    else expect(saveProgress(fresh(), r.member.id)).toBe(true);
    await mount(r);
    const previous = localStorage.getItem(key);
    const legacy = localStorage.getItem(oldKey);
    if (source.endsWith("旧版から消去")) {
      localStorage.removeItem(oldKey);
      await notify(oldKey, legacy, null);
      expect(localStorage.getItem(key)).toBe(cleared);
    } else {
      expect(saveProgress(null, r.member.id)).toBe(true);
      await notify(key, previous, cleared);
    }
    const quota = failStorageWrite(oldKey);
    await click("初段の力だめし");
    await finish();
    quota.mockRestore();
    const attempt = sessionStorage.getItem(retry);
    expect(attempt).not.toBeNull();
    expect(localStorage.getItem(oldKey)).toBeNull();
    if (source === "旧版から消去") await notify(key, previous, cleared);
    if (source === "新版から消去") await notify(oldKey, legacy, null);
    expect(sessionStorage.getItem(retry)).toBe(attempt);
    expect(host.textContent).toContain("もう一度保存する");

    // Even though the previous clear left no v1 record, a second explicit
    // clear from a new tab must produce an observable storage change.
    const before = localStorage.getItem(key);
    expect(saveProgress(null, r.member.id)).toBe(true);
    const after = localStorage.getItem(key);
    expect(after).not.toBe(before);
    await notify(key, before, after);
    expect(sessionStorage.getItem(retry)).toBeNull();
    expect(host.textContent).not.toContain("もう一度保存する");
    expect(save).toHaveBeenCalledTimes(1);
  },
);

it.each(["開く前", "開いた後", "v2 と v1 のうち v1 が遅延", "v1 単独で遅延"])(
  "容量不足でも新しい未送信の合格を次の消去まで保持する（前回の消去は%s）", async when => {
    const r = room();
    const key = "dakenbu_training_v2:" + r.member.id;
    const oldKey = "dakenbu_training_v1:" + r.member.id;
    const retry = "dakenbu_training_retry:" + r.member.id + ":dan1";
    const save = vi.spyOn(api, "saveTrainingPass").mockRejectedValue(new Error("offline"));
    if (when === "開く前") expect(saveProgress(null, r.member.id)).toBe(true);
    if (when.includes("遅延")) expect(saveProgress(fresh(), r.member.id)).toBe(true);
    if (when === "v1 単独で遅延") {
      // A previous partial save tracked v1 without enough room for the whole history.
      localStorage.setItem(key, JSON.stringify({ generation: "000000000001", state: "linked" }));
    }
    const previous = localStorage.getItem(key);
    const legacy = localStorage.getItem(oldKey);
    await mount(r);
    if (when === "v1 単独で遅延") localStorage.removeItem(oldKey);
    else if (when !== "開く前") {
      expect(saveProgress(null, r.member.id)).toBe(true);
      await notify(key, previous, cleared);
    }
    const quota = failStorageWrite(key);
    await click("初段の力だめし");
    await finish();
    quota.mockRestore();
    expect(host.textContent).toContain("もう一度保存する");
    expect(sessionStorage.getItem(retry)).not.toBeNull();
    const oldValue = localStorage.getItem(oldKey);
    expect(oldValue).not.toBeNull();
    const linked = JSON.parse(localStorage.getItem(key)!);
    expect(linked).toEqual({ state: "linked", historyId: expect.any(String),
      generation: when === "v1 単独で遅延" ? "000000000002" : "000000000001" });
    if (when.includes("遅延")) {
      // The companion was re-created with identical contents before delivery.
      expect(legacy).toBe(oldValue);
      const attempt = sessionStorage.getItem(retry);
      await notify(oldKey, legacy, null);
      expect(sessionStorage.getItem(retry)).toBe(attempt);
      expect(host.textContent).toContain("もう一度保存する");
    }
    // A real v1 tab removes only its own record.
    localStorage.removeItem(oldKey);
    await notify(oldKey, oldValue, null);
    expect(sessionStorage.getItem(retry)).toBeNull();
    expect(host.textContent).not.toContain("もう一度保存する");
    expect(save).toHaveBeenCalledTimes(1);
  },
);

it("練習画面を離れている間に端末の保存領域を空にしたら、以前の打数を復元しない", async () => {
  const r = room();
  const p = fresh();
  p.exams.dan1 = ["solo"];
  expect(saveProgress(p, r.member.id)).toBe(true);
  keepRetry(r.member.id, { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0 });
  await mount(r);
  expect(host.textContent).toContain("もう一度保存する");
  act(() => root.unmount());
  localStorage.clear();
  expect(saveProgress(p, r.member.id)).toBe(true);
  root = createRoot(host);
  await mount(r);
  expect(host.textContent).not.toContain("もう一度保存する");
  expect(sessionStorage.getItem("dakenbu_training_retry:member:dan1")).toBeNull();
  expect(readProgress(r.member).exams.dan1).toEqual(["solo"]);
});

it.each([false, true])("消去が確定した後の保存失敗と、消去自体の失敗を区別する（確定済み %s）", async committed => {
  const r = room();
  const p = fresh();
  p.exams.dan1 = ["solo"];
  expect(saveProgress(p, r.member.id)).toBe(true);
  keepRetry(r.member.id, { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0 });
  await mount(r);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const set = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, value) {
    if (k === "dakenbu_training_v2:member" && (!committed || JSON.parse(value).state === "cleared")) {
      throw new Error("blocked");
    }
    set.call(this, k, value);
  });
  await click("このブラウザの練習履歴を消す");
  expect(host.textContent?.includes("もう一度保存する")).toBe(!committed);
  expect(host.textContent?.includes("保存済みの記録を消去できませんでした。")).toBe(!committed);
  expect(host.textContent?.includes("履歴をリセットしましたが、端末からの削除は完了していません。")).toBe(committed);
});

it.each(["再送", "再読み込み"])(
  "別タブから消去の通知が届く前に%sしても、同じ段に合格し直す前の打数を使わない", async action => {
    const r = room();
    const p = fresh();
    p.exams.dan1 = ["solo"];
    expect(saveProgress(p, r.member.id)).toBe(true);
    keepRetry(r.member.id, { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0 });
    const save = vi.spyOn(api, "saveTrainingPass").mockRejectedValue(new Error("offline"));
    await mount(r);
    expect(host.textContent).toContain("もう一度保存する");
    expect(saveProgress(null, r.member.id)).toBe(true);
    expect(saveProgress(p, r.member.id)).toBe(true);
    if (action === "再送") await click("もう一度保存する");
    else {
      act(() => root.unmount());
      root = createRoot(host);
      await mount(r);
    }
    expect(save).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("もう一度保存する");
    expect(sessionStorage.getItem("dakenbu_training_retry:member:dan1")).toBeNull();
  },
);

it.each(["移行前", "移行後"])("旧版から履歴を消した直後は、通知が届く前でも再送しない（%s）", async when => {
  const r = room("test2");
  const p = fresh();
  p.exams.test1 = ["solo"];
  const oldKey = "dakenbu_training_v1:" + r.member.id;
  localStorage.setItem(oldKey, JSON.stringify(p));
  if (when === "移行後") expect(saveProgress(p, r.member.id)).toBe(true);
  keepRetry(r.member.id, { examId: "test1", guided: false, correctKeys: 40, missKeys: 0 });
  const save = vi.spyOn(api, "saveTrainingPass").mockRejectedValue(new Error("offline"));
  await mount(r);
  localStorage.removeItem(oldKey);
  await click("もう一度保存する");
  expect(save).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("もう一度保存する");
  expect(sessionStorage.getItem("dakenbu_training_retry:member:test1")).toBeNull();
});

it.each(["新版で保存", "新版で容量不足", "旧版で設定変更"])(
  "別タブが消去後に%sしてから全通知を受けても、以前の再送記録だけを捨てる", async action => {
    const r = room();
    const key = "dakenbu_training_v2:" + r.member.id;
    const oldKey = "dakenbu_training_v1:" + r.member.id;
    const retry = "dakenbu_training_retry:" + r.member.id + ":dan1";
    const save = vi.spyOn(api, "saveTrainingPass").mockRejectedValue(new Error("offline"));
    expect(saveProgress({ ...fresh(), completed: ["intro"] }, r.member.id)).toBe(true);
    await mount(r);
    const localQuota = failStorageWrite(key);
    await click("初段の力だめし");
    await finish();
    localQuota.mockRestore();
    expect(sessionStorage.getItem(retry)).not.toBeNull();

    const previous = localStorage.getItem(key);
    const legacy = localStorage.getItem(oldKey);
    expect(saveProgress(null, r.member.id)).toBe(true);
    const removed = localStorage.getItem(key);
    expect(removed).toBe(cleared);
    if (action === "旧版で設定変更") localStorage.setItem(oldKey, JSON.stringify({ ...fresh(), layout: "us" }));
    else {
      const quota = failStorageWrite(action === "新版で容量不足" ? key : undefined);
      expect(saveProgress({ ...fresh(), completed: ["middle"] }, r.member.id)).toBe(action === "新版で保存");
      quota.mockRestore();
    }
    const current = localStorage.getItem(key);
    const companion = localStorage.getItem(oldKey);
    expect(companion).not.toBeNull();
    expect(JSON.parse(current!).generation).toBe(JSON.parse(removed!).generation);
    // Only now does the suspended tab receive the queued storage events.
    await notify(oldKey, legacy, null);
    await notify(key, previous, removed);
    await notify(oldKey, null, companion);
    if (current !== removed) await notify(key, removed, current);
    expect(sessionStorage.getItem(retry)).toBeNull();
    expect(host.textContent).not.toContain("もう一度保存する");
    expect(host.querySelector("#training-result")).toBeNull();
    expect(host.querySelector(".drill > header")?.textContent).toContain("腕前　1級");
    await click("F と J から始める");
    const saved = readProgress(r.member);
    expect(saved.completed).toEqual(action === "新版で保存" ? ["middle"] : []);
    expect(saved.exams.dan1).toBeNull();
    expect(save).toHaveBeenCalledTimes(1);
  },
);

it.each(["jis", "us"] as const)("四段の中断後の一覧で %s の角括弧の列を確保する", async layout => {
  saveProgress({ ...fresh(), layout, exams: { dan3: ["solo"] } });
  await mount();
  await click("角括弧で要素を取り出す");
  await click("中断して一覧へ");
  expect(host.querySelector(".drill-sheet h2:not(dialog h2)")?.textContent).toBe("角括弧で要素を取り出す");
  expect(host.querySelector(".drill-keys[data-extended] .row-1")?.children).toHaveLength(12);
});

it.each([["jis", "_A", true], ["jis", "A", false], ["us", "_A", false]] as const)(
  "%s の %s で図の右 Shift と運指の位置を一致させる", (layout, keys, wide) => {
    const props = { active: "A", layout, keys };
    act(() => root.render(createElement(KeyboardDiagram, props,
      createElement(Hands, { ...props, paused: false, correct: 0 }))));
    expect(!!host.querySelector("[data-wide] .shift.right.held")).toBe(wide);
    expect(rightHand).toHaveBeenCalledWith(handFrame(wide ? "ShiftRightJis" : "ShiftRight") + 2);
  },
);

it.each([["test1", "test2", "1級"], ["dan1", "test1", "初段"]])(
  "打数を失った %s の受け直しでは普段のガイドをオフにしない", async (id, previous, label) => {
    const r = room(previous);
    saveProgress({ ...fresh(), exams: { [id]: ["solo"] } }, r.member.id);
    await mount(r);
    await click(label + "の力だめしをガイドなしで受け直す");
    expect(host.querySelector(".drill-keys")).toBeNull();
    expect(readProgress(r.member).guide).toBe(true);
    await click("中断して一覧へ");
    await click("F と J から始める");
    expect(host.querySelector(".drill-keys")).not.toBeNull();
  },
);

it("ガイドなしの受け直しで不合格になっても「もう一度」で同じ条件を保ち、合格を保存する", async () => {
  const r = room("test2");
  const save = vi.spyOn(api, "saveTrainingPass").mockResolvedValue({ status: "saved" });
  saveProgress({ ...fresh(), exams: { test1: ["solo"] } }, r.member.id);
  await mount(r);
  await click("1級の力だめしをガイドなしで受け直す");
  await finish("A");
  expect(host.querySelector("#training-result")?.textContent).toBe("力だめしの記録");
  expect(save).not.toHaveBeenCalled();
  await click("もう一度");
  expect(host.querySelector(".drill-keys")).toBeNull();
  await finish();
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][1]).toMatchObject({ examId: "test1", guided: false });
  expect(readProgress(r.member).guide).toBe(true);
});

it.each([[true, false, false], [false, true, true], [true, true, false], [false, false, true]])(
  "昇級の同意 %s とは別に、昇段の合格時 %s と再送時 %s の両方で同意が必要", async (grade, first, retry) => {
    const r = room();
    const save = vi.spyOn(api, "saveTrainingPass").mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ status: "saved" });
    await mount(r);
    if (grade) await act(async () => optIn("各級").click());
    await click("初段の力だめし");
    expect(optIn("各段").checked).toBe(false);
    if (first) await act(async () => optIn("各段").click());
    await finish();
    expect(save.mock.calls[0][1]).toMatchObject({ examId: "dan1", guided: false, notifyTarget: first ? "target" : undefined });
    await click("練習一覧へ");
    expect(optIn("各級").checked).toBe(grade);
    expect(optIn("各段").checked).toBe(first);
    if (first !== retry) await act(async () => optIn("各段").click());
    expect(host.textContent?.includes("保存時に初合格を連携先に知らせます")).toBe(first && retry);
    await click("もう一度保存する");
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][1]).toEqual({ ...save.mock.calls[0][1], notifyTarget: first && retry ? "target" : undefined });
  },
);

it("昇段のみの同意では昇級の通知を付けず、結果画面からそのまま再送できる", async () => {
  const r = room("test2");
  const save = vi.spyOn(api, "saveTrainingPass").mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ status: "saved" });
  await mount(r);
  await act(async () => optIn("各段").click());
  await click("1級の力だめし");
  expect(optIn("各級").checked).toBe(false);
  await finish();
  expect(save.mock.calls[0][1]).toMatchObject({ examId: "test1", guided: true, notifyTarget: undefined });
  expect(host.textContent).not.toContain("保存時に初合格を連携先に知らせます");
  await click("もう一度保存する");
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
  expect(host.querySelector(".drill-sheet")?.textContent).toContain("合格をルームに記録しました");
});
