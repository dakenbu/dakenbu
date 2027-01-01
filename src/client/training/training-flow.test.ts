// @vitest-environment jsdom
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import * as cheerAudio from "./cheer-voices";
import { lines } from "./cheers";
import { handFrame } from "./hand-frames";
import * as canvas from "./hand-canvas";
import { Hands } from "./Hands";
import { KeyboardDiagram } from "./KeyboardDiagram";
import { begin, stages } from "./lessons";
import { completedEdition, createProgressWriter, fresh, readProgress, saveProgress, type Progress } from "./progress";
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

it("Strict Mode でも表示時に一度だけ入力方式を読み、失敗したら書き戻さない", async () => {
  const key = "dakenbu_training_method_v1";
  localStorage.setItem(key, "kana");
  const read = Storage.prototype.getItem;
  const accesses: Storage[] = [];
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name: string) {
    if (name === key) {
      accesses.push(this);
      if (this === localStorage && accesses.length === 2) throw new Error("初回の読み出しだけ失敗");
    }
    return read.call(this, name);
  });
  const show = () => act(async () => { root.render(createElement(StrictMode, null, createElement(TrainingPage))); });
  await show();
  await show();
  expect(accesses).toEqual([sessionStorage, localStorage]);
  expect(host.querySelector("#training-method-notice")?.textContent).toContain("選び直す");
  expect(read.call(sessionStorage, key)).toBeNull();
  expect(read.call(localStorage, key)).toBe("kana");
  const selected = host.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')!;
  expect(selected.textContent).toBe("英字・ローマ字");
  await act(async () => selected.click());
  expect(read.call(sessionStorage, key)).toBe("roman");
  expect(read.call(localStorage, key)).toBe("roman");
  expect(host.querySelector("#training-method-notice")?.textContent).toBe("");
});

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

it.each(["英字・ローマ字", "かな入力（JIS）"])("英字の開始を確定したら古い一覧の「%s」はもう押せない", async label => {
  await mount();
  let respond!: () => void;
  const pending = new Promise<Response>(resolve => { respond = () => resolve(Response.error()); });
  vi.stubGlobal("fetch", () => pending);
  const mode = Array.from(host.querySelectorAll<HTMLButtonElement>('[aria-label="入力方式"] button'))
    .find(button => button.textContent === label)!;
  const start = host.querySelector<HTMLButtonElement>('button[aria-describedby="drill-personal-info"]')!;
  await act(async () => { start.click(); });
  expect(mode.isConnected).toBe(true);
  let atStart: boolean[] | undefined;
  // The scroll marks the first observable effect after accepting the
  // response. A deferred React commit would leave the old list clickable.
  vi.mocked(window.scrollTo).mockImplementationOnce(() => {
    atStart = [mode.isConnected, !!host.querySelector(".drill-spelling input")];
    if (mode.isConnected) mode.click();
  });
  await act(async () => { respond(); });
  expect(atStart).toEqual([false, true]);
  expect(host.querySelector(".drill-spelling input")).not.toBeNull();
  expect(localStorage.getItem("dakenbu_training_method_v1")).toBeNull();
});

it("やり直すための版確認中に続きを打つと、遅れて返った応答で入力が消えない", async () => {
  saveProgress({ ...fresh(), exams: { test1: ["solo"] } });
  await mount();
  await click("「っ」「ん」「きょ」を含む文");
  const field = host.querySelector<HTMLInputElement>(".drill-spelling input")!;
  await typeKeys(field, "k");
  let respond!: () => void;
  const pending = new Promise<Response>(resolve => { respond = () => resolve(Response.error()); });
  const request = vi.fn(() => pending);
  vi.stubGlobal("fetch", request);
  await click("やり直す");
  expect(request).toHaveBeenCalledWith("/api/training/version", expect.anything());
  await typeKeys(field, "i");
  await act(async () => { respond(); });
  expect(host.querySelector("progress")?.value).toBe(2 / 5);
  expect(document.activeElement).toBe(field);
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
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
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
    if (when === "v1 単独で遅延") {
      // This is the first time the page can detect the previous clear.
      expect(host.textContent).toContain("練習履歴が消去されました");
      expect(host.querySelector(".drill-practice")).toBeNull();
      expect(save).not.toHaveBeenCalled();
      await click("初段の力だめし");
    }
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
  expect([...host.querySelectorAll(".drill-keys .lit")].map(k => k.textContent)).toEqual(["[", "]"]);
  expect(host.querySelector(".drill-sheet")?.textContent).toContain("[ ↔ 0　／　[ ↔ -");
});

it.each(["jis", "us"] as const)("%s の再開画面では例題の文字を含めず、往復する2組と使う Shift を示す", async layout => {
  saveProgress({ ...fresh(), layout, exams: { dan4: ["solo"] }, resume: "mixedNotes" });
  await mount();
  const preview = host.querySelector(".drill-sheet")!;
  expect(preview.textContent).toContain("a ↔ 1　／　P ↔ C");
  expect(preview.querySelectorAll(".shift.held")).toHaveLength(2);
  expect([...preview.querySelectorAll("kbd.lit")].map(el => el.textContent).sort()).toEqual(["1", "A", "C", "P"]);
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

const revisedIds = stages.filter(s => [4, 3, 2].includes(s.grade ?? 0)).flatMap(s => s.lessons.map(l => l.id));
function oldCourse(resume: string | null = "kana"): Progress {
  return { ...fresh(), completed: ["intro", "home", ...revisedIds], resume,
    exams: { test2: ["solo", "guided"], test3: ["guided"], test4: ["solo"], test5: ["solo"] } };
}
const notice = () => host.querySelector('[aria-label="練習の更新"]');
const updatedRows = () => [...host.querySelectorAll("button.drill-item")].filter(item => item.textContent?.includes("お題更新"));
async function press(text: string, selector = "button") {
  const matches = [...host.querySelectorAll<HTMLButtonElement>(selector)].filter(b => b.textContent?.includes(text));
  expect(matches, text).toHaveLength(1);
  expect(matches[0].disabled, text).toBe(false);
  await act(async () => matches[0].click());
}
const pressRow = (title: string) => press(title, "button.drill-item");
const pressNotice = () => press("新しいお題を試す", '[aria-label="練習の更新"] button');
async function revisit(r?: TrainingRoom) {
  act(() => root.unmount());
  root = createRoot(host);
  await mount(r);
}

it("初回と力だめしのみの合格では更新を勧めない。ルームの復元で練習済みを増やさない", async () => {
  await mount();
  expect(notice()).toBeNull();
  saveProgress({ ...oldCourse(), completed: ["intro"] });
  await revisit();
  expect(notice()).toBeNull();
  expect(updatedRows()).toHaveLength(0);
  expect(host.querySelectorAll('[aria-label="練習済み"]')).toHaveLength(1);
  expect(host.querySelector('[aria-label="練習済み"]')?.closest("button")?.textContent).toContain("F と J から始める");
  await revisit(room("test2"));
  expect(host.textContent).toContain("腕前　2級");
  expect(notice()).toBeNull();
  expect(updatedRows()).toHaveLength(0);
  expect(host.querySelectorAll('[aria-label="練習済み"]')).toHaveLength(0);
  await click("1級の力だめし");
  expect(host.querySelector(".drill-practice")).not.toBeNull();
});

it("中断と再読込では14件。ルームの案内から全件を復習しても腕前・再開先・ガイドを保ち、合格を送らない", async () => {
  const r = room("test2");
  const save = vi.spyOn(api, "saveTrainingPass");
  const p = { ...oldCourse(), guide: false, cheer: true, notifyTarget: "target" };
  saveProgress(p, r.member.id);
  await mount(r);
  expect(document.activeElement?.textContent).toContain("続きから練習する");
  expect(notice()?.textContent).toContain("4級〜2級の14課題");
  expect(updatedRows()).toHaveLength(14);
  const marks = host.querySelectorAll('[aria-label="練習済み"]').length;
  await pressNotice();
  const field = host.querySelector<HTMLInputElement>(".drill-spelling input")!;
  await typeKeys(field, "fgfgfgas");
  await click("中断して一覧へ");
  expect(updatedRows()).toHaveLength(14);
  await revisit(r);
  expect(updatedRows()).toHaveLength(14);
  await pressNotice();
  for (const [i, id] of revisedIds.entries()) {
    expect(host.querySelector(".drill-spelling > div")?.textContent).toBe(begin(id, false).groups[0]);
    await finish();
    expect(host.textContent).toContain("「前回の続き」は「ひらがなとローマ字」のままです。");
    const now = readProgress(r.member);
    expect(now).toMatchObject({ resume: "kana", guide: false, cheer: true, completed: p.completed, notifyTarget: "target" });
    expect(now.exams).toEqual({ ...fresh().exams, ...p.exams });
    expect(completedEdition(now, id)).toBe(2);
    expect(host.querySelector(".drill-sheet")?.textContent).not.toContain("力だめし");
    if (i < revisedIds.length - 1) await press("次のお題を復習する");
  }
  expect(document.activeElement?.textContent).toContain("練習一覧へ");
  await press("練習一覧へ");
  expect(notice()).toBeNull();
  expect(updatedRows()).toHaveLength(0);
  expect(host.querySelectorAll('[aria-label="練習済み"]')).toHaveLength(marks);
  expect(save).not.toHaveBeenCalled();
  await press("続きから練習する");
  expect(host.querySelector(".drill-spelling > div")?.textContent).toBe("neko");
}, 15_000);

it.each(["主ボタン", "一覧"])("再開先と同じ ru でも入口で次の課題を選ぶ（%s）", async entry => {
  saveProgress(oldCourse("ru"));
  await mount();
  if (entry === "一覧") await pressRow("人差し指で R と U");
  else await press("続きから練習する");
  expect(host.querySelector(".drill-spelling > div")?.textContent).toBe("frfrf");
  await finish();
  expect(readProgress().resume).toBe(entry === "一覧" ? "ru" : "o");
  await press("練習一覧へ");
  expect(updatedRows()).toHaveLength(13);
  expect(notice()?.textContent).toContain("13課題");
});

it.each(["kana", "home", "ru"])("案内を閉じた後も一覧から更新を復習できる。更新のない練習済みの行からは単発で復習する（続き %s）", async resume => {
  saveProgress(oldCourse(resume));
  await mount();
  await click("閉じる");
  await revisit();
  expect(notice()).toBeNull();
  expect(updatedRows()).toHaveLength(14);
  await pressRow("人差し指で R と U");
  await finish();
  expect(document.activeElement?.textContent).toContain("次のお題を復習する");
  await press("練習一覧へ");
  for (const title of ["人差し指で R と U", "ホームポジションの復習"]) {
    await pressRow(title);
    await click("中断して一覧へ");
    await pressRow(title);
    await finish();
    expect(host.textContent).not.toContain("次のお題を復習する");
    await click("もう一度");
    await finish();
    expect(readProgress().resume).toBe(resume);
    await press("練習一覧へ");
  }
});

it("案内を見た後に別タブが先頭を終えていたら、別の課題を自動で始めない", async () => {
  saveProgress(oldCourse());
  await mount();
  await createProgressWriter().update(undefined, { lesson: "reach", pass: null, review: true, misses: 0 });
  await pressNotice();
  expect(host.textContent).toContain("一覧から選び直してください");
  expect(host.querySelector(".drill-practice")).toBeNull();
  expect(notice()?.textContent).toContain("13課題");
  expect(readProgress().resume).toBe("kana");
});

it("復習中に別タブで進めた再開先を保ち、古い変更通知を受けても戻さない", async () => {
  saveProgress(oldCourse());
  await mount();
  await pressRow("人差し指で R と U");
  const store = createProgressWriter();
  await store.update(undefined, { resume: "c", guide: false });
  await notify("dakenbu_training_v2", null, JSON.stringify(oldCourse()));
  expect(host.querySelector(".drill-keys")).not.toBeNull();
  await finish();
  expect(readProgress().resume).toBe("c");
  expect(host.textContent).toContain("「前回の続き」は「左手の中指で C」のままです。");
  await press("練習一覧へ");
  expect(updatedRows()).toHaveLength(13);
  await store.update(undefined, { lesson: "reach", pass: null, review: true, misses: 0 });
  await notify("dakenbu_training_v2", null, localStorage.getItem("dakenbu_training_v2"));
  expect(updatedRows()).toHaveLength(12);
});

it("復習中に消去された場合は結果を残さず、復習も案内も閉じる", async () => {
  saveProgress(oldCourse());
  await mount();
  await pressNotice();
  const previous = localStorage.getItem("dakenbu_training_v2");
  saveProgress(null);
  await notify("dakenbu_training_v2", previous, cleared);
  expect(host.querySelector(".drill-practice")).toBeNull();
  expect(notice()).toBeNull();
  expect(readProgress().completed).toEqual([]);
});

it("第2版の初回は第1版と比べず、2回目は第2版内の改善を伝える", async () => {
  saveProgress({ ...oldCourse(), cheer: true, lastMisses: { ru: 5 } });
  await mount();
  await pressRow("人差し指で R と U");
  for (const [round, [misses, kind]] of ([[2, "done"], [1, "improved"], [0, "perfect"], [1, "done"]] as const).entries()) {
    if (round > 0) await press("もう一度");
    if (misses) await typeKeys(host.querySelector<HTMLInputElement>(".drill-spelling input")!, "!".repeat(misses));
    await finish();
    const message = host.querySelector("#training-result + p")?.textContent;
    expect(lines.find(line => line.text === message)?.kind).toBe(kind);
    expect(readProgress().revisions?.ru).toEqual({ revision: 2 });
    expect(readProgress().lastMisses.ru).toBe(misses);
  }
});

it("第2版の全14件が対象のときは反復方法と引き継ぐ記録を明記する", async () => {
  saveProgress(oldCourse());
  await mount();
  expect(notice()?.querySelector("h2")?.textContent).toBe("4級〜2級の14課題を更新しました。");
  expect(notice()?.querySelector("p")?.textContent).toBe("2往復したら、続けて単語を打ちます。合格と「前回の続き」はそのままです。");
});

it("級と段の旧課題だけをまとめて案内し、新しい22課題は未練習のままにする", async () => {
  const dan = stages.filter(s => s.dan).flatMap(s => s.lessons);
  const old = dan.filter(l => !l.resumeFallback).map(l => l.id);
  const completed = [...oldCourse().completed, ...old];
  saveProgress({ ...oldCourse(), completed, exams: { dan5: ["solo"] } });
  await mount();
  expect(notice()?.textContent).toContain("4級〜2級・初段〜五段の36課題を更新しました");
  expect(notice()?.textContent).toContain("2往復したら、続くお題で同じ動きを試します");
  expect(updatedRows()).toHaveLength(36);
  expect(host.querySelector("#stage-shortPhrases")?.querySelectorAll('[aria-label="練習済み"]')).toHaveLength(4);
  const subset = ["shortSounds", "shortLab"];
  saveProgress({ ...oldCourse(), completed: subset, exams: { dan5: ["solo"] } });
  await revisit();
  expect(notice()?.textContent).toContain("初段の2課題");
  await pressRow("「っ」「ん」「きょ」を含む文");
  await finish();
  expect(readProgress()).toMatchObject({ resume: "kana", completed: subset, exams: { dan5: ["solo"] } });
  await press("次のお題を復習する");
  expect(host.querySelector(".drill-title")?.textContent).toContain("実験の手順を打つ");
});

it.each([false, true])("追加した全22課題で旧画面用の再開先と実際の再開先を残す（ルーム %s）", inRoom => {
  const member = inRoom ? room().member : undefined;
  const key = "dakenbu_training_v2" + (member ? ":" + member.id : "");
  const additions = stages.filter(s => s.dan).flatMap(s => s.lessons).filter(l => l.resumeFallback);
  expect(additions).toHaveLength(22);
  for (const { id, resumeFallback } of additions) {
    const p = { ...fresh(), resume: id, completed: ["intro", resumeFallback!] };
    p.exams.dan4 = ["solo"];
    expect(saveProgress(p, member?.id)).toBe(true);
    const stored = JSON.parse(localStorage.getItem(key)!);
    expect(stored).toMatchObject({ resume: resumeFallback, resumeLesson: id });
    expect(readProgress(member).resume).toBe(id);
    delete stored.resumeLesson;
    expect(readProgress(member, JSON.stringify(stored))).toMatchObject({
      resume: resumeFallback, completed: p.completed, exams: { dan4: ["solo"] },
    });
  }
});

it.each([false, true])("追加課題の前後も旧画面に既知の再開先を残し、新画面では追加課題から再開する（ルーム %s）", async inRoom => {
  const r = inRoom ? room() : undefined;
  const key = "dakenbu_training_v2" + (r ? ":" + r.member.id : "");
  saveProgress({ ...fresh(), completed: ["intro"], exams: { test1: ["guided"] }, resume: "shortPhrases" }, r?.member.id);
  await mount(r);
  await click("助詞をつないで打つ");
  await finish();
  const check = () => {
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
      resume: "shortPhrases", resumeLesson: "shortPlaces", exams: { test1: ["guided"] },
    });
    expect(readProgress(r?.member).resume).toBe("shortPlaces");
  };
  check();
  await press("「に」と「で」で場所を示す");
  check();
  await click("中断して一覧へ");
  await revisit(r);
  expect(host.querySelector(".drill-sheet h2:not(dialog h2)")?.textContent).toBe("「に」と「で」で場所を示す");
  await press("続きから練習する");
  check();
  await finish();
  expect(JSON.parse(localStorage.getItem(key)!)).not.toHaveProperty("resumeLesson");
  expect(readProgress(r?.member)).toMatchObject({
    resume: "shortSounds", completed: ["intro", "shortPhrases", "shortPlaces"], exams: { test1: ["guided"] },
  });
});

it.each(["閉じた", "完了した"])("第2版を%s後は第3版を案内し、最後まで打った版とミス数だけを残す", async action => {
  const ru = stages.flatMap(s => s.lessons).find(l => l.id === "ru")!;
  const key = "dakenbu_training_v2";
  const previous = { ...oldCourse(), completed: ["intro", "ru"], lastMisses: { ru: 3 } };
  saveProgress(previous);
  await mount();
  if (action === "閉じた") {
    await click("閉じる");
    expect(readProgress().revisions?.ru).toEqual({ revision: 1, dismissed: 2 });
  } else {
    await pressNotice();
    await typeKeys(host.querySelector<HTMLInputElement>(".drill-spelling input")!, "!");
    await finish();
    expect(readProgress().revisions?.ru).toEqual({ revision: 2 });
    expect(readProgress().lastMisses.ru).toBe(1);
  }
  const original = ru.revision;
  try {
    ru.revision = 3;
    await revisit();
    expect(notice()?.textContent).toContain("3級の1課題");
    await pressNotice();
    await finish();
    await revisit();
    expect(notice()).toBeNull();
    expect(updatedRows()).toHaveLength(0);
    const saved = JSON.parse(localStorage.getItem(key)!);
    expect(saved.revisions).toEqual({ ru: { revision: 3 } });
    expect(saved.lastMisses).toEqual({ ru: 0 });
    expect(saved.resume).toBe("kana");
    expect(Object.keys(localStorage).filter(k => k.startsWith("dakenbu_training_")).sort())
      .toEqual(["dakenbu_training_v1", key]);
  } finally { ru.revision = original; }
});

it.each(["start", "legacy"])("ルームの英字で進捗を確認できないときは以前の通知先を使わない %s", async mode => {
  const r = room("test2");
  const save = vi.spyOn(api, "saveTrainingPass").mockResolvedValue({ status: "saved" });
  expect(saveProgress({ ...fresh(), notifyTarget: "target" }, r.member.id)).toBe(true);
  const key = "dakenbu_training_v2:" + r.member.id;
  const old = "dakenbu_training_v1:" + r.member.id;
  if (mode === "legacy") localStorage.setItem(old, JSON.stringify({
    ...JSON.parse(localStorage.getItem(old)!), completed: [null],
  }));
  const get = Storage.prototype.getItem;
  let blocked = false;
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name: string) {
    if (blocked && name === key) throw new Error("offline");
    return get.call(this, name);
  });
  await mount(r);
  expect(optIn("各級").checked).toBe(mode === "start");
  blocked = mode === "start";
  await click("1級の力だめし");
  if (blocked) {
    expect(host.querySelector(".drill-practice")).toBeNull();
    expect(host.textContent).toContain("進捗を読み直す");
    expect(save).not.toHaveBeenCalled();
    return;
  }
  expect(optIn("各級").checked).toBe(false);
  await finish();
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][1].notifyTarget).toBeUndefined();
  expect(JSON.parse(get.call(localStorage, key)!).exams.test1).toBeNull();
});

it("ルームで初回の読み取りに失敗しても、再確認後に参加者が変われば新しい本人の表示を守る", async () => {
  const first = room("test2");
  const other = room("test1");
  other.member = { ...other.member, id: "next", nickname: "別の部員" };
  const key = "dakenbu_training_v2:" + first.member.id;
  expect(saveProgress({ ...fresh(), completed: ["intro"] }, first.member.id)).toBe(true);
  const get = Storage.prototype.getItem;
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name: string) {
    if (name === key) throw new Error("blocked");
    return get.call(this, name);
  });
  await mount(first);
  await click("進捗を読み直す");
  await mount(other);
  expect(host.textContent).toContain("別の部員");
  expect(host.textContent).not.toContain("進捗を読み直す");
  expect(host.querySelector("#stage-intro [aria-label=練習済み]")).toBeNull();
  expect(get.call(localStorage, "dakenbu_training_v2:next")).toBeNull();
});

it.each(["旧形式", "現行"])("%sの成績が壊れた場合は段の通知の連携を書き戻さない", async version => {
  const r = room();
  const key = "dakenbu_training_v1:" + r.member.id;
  expect(saveProgress({ ...fresh(), danNotifyTarget: "target" }, r.member.id)).toBe(true);
  const current = "dakenbu_training_v2:" + r.member.id;
  if (version === "現行") localStorage.setItem(current, JSON.stringify({
    ...JSON.parse(localStorage.getItem(current)!), completed: [null],
  }));
  await mount(r);
  const old = localStorage.getItem(key);
  expect(JSON.parse(old!).v2Linked).toBe(true);
  const next = JSON.stringify({ ...fresh(), completed: version === "現行" ? [] : [null] });
  localStorage.setItem(key, next);
  const write = vi.spyOn(Storage.prototype, "setItem");
  await notify(key, old, next);
  expect(write.mock.calls.some(([name]) => name === key)).toBe(false);
  expect(localStorage.getItem(key)).toBe(next);
  if (version === "現行") expect(host.textContent).toContain("進捗を読み直す");
  else expect(optIn("各段").checked).toBe(false);
});

it.each(["照合時の読み取り失敗", "消去通知と記録の矛盾", "消去待ちの矛盾", "消去印と前の記録の矛盾"])("進捗を確かめる間に再送用の打数を捨てない %s", async reason => {
  const r = room();
  const key = "dakenbu_training_v2:member";
  const oldKey = "dakenbu_training_v1:member";
  const retry = "dakenbu_training_retry:member:dan1";
  const p = fresh();
  p.exams.dan1 = ["solo"];
  expect(saveProgress(p, r.member.id)).toBe(true);
  keepRetry(r.member.id, { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0 });
  const attempt = sessionStorage.getItem(retry);
  expect(JSON.parse(attempt!).historyId).toBeTruthy();
  const get = Storage.prototype.getItem;
  let checking = false;
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name: string) {
    if (reason === "照合時の読み取り失敗") {
      if (name === retry) checking = true;
      if (checking && name === key) throw Error("unavailable");
    }
    return get.call(this, name);
  });
  const save = vi.spyOn(api, "saveTrainingPass");
  await mount(r);
  if (reason !== "照合時の読み取り失敗") {
    let release: (() => void) | undefined;
    if (reason === "消去待ちの矛盾") {
      vi.spyOn(window, "confirm").mockReturnValue(true);
      vi.stubGlobal("navigator", { locks: { request: (_: string, write: () => boolean) =>
        new Promise<boolean>(resolve => { release = () => resolve(write()); }) } });
      await click("このブラウザの練習履歴を消す");
      expect(release).toBeDefined();
    }
    const old = localStorage.getItem(oldKey);
    localStorage.removeItem(oldKey);
    localStorage.setItem(oldKey, old!);
    await notify(oldKey, old, null);
    if (reason === "消去印と前の記録の矛盾") {
      const before = localStorage.getItem(key);
      const write = vi.spyOn(Storage.prototype, "setItem");
      await notify(key, before, cleared);
      expect(sessionStorage.getItem(retry)).toBe(attempt);
      expect(localStorage.getItem(key)).toBe(before);
      expect(write).not.toHaveBeenCalled();
    }
    await act(async () => { release?.(); });
    expect(host.textContent).toContain("進捗を読み直す");
    expect(host.textContent).not.toContain("もう一度保存する");
  }
  expect(get.call(sessionStorage, retry)).toBe(attempt);
  expect(save).not.toHaveBeenCalled();
});

it.each(["削除", "履歴ID欠落", "世代欠落", "履歴ID欠落と消去印", "世代欠落と消去印"])("新旧の履歴が矛盾している間は通知の連携を書き戻さない %s", async reason => {
  const r = room();
  const oldKey = "dakenbu_training_v1:member";
  const retry = "dakenbu_training_retry:member:dan1";
  const p = fresh();
  p.exams.dan1 = ["solo"];
  p.danNotifyTarget = "target";
  if (reason.startsWith("世代欠落")) expect(saveProgress(null, r.member.id)).toBe(true);
  expect(saveProgress(p, r.member.id)).toBe(true);
  keepRetry(r.member.id, { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0 });
  const attempt = sessionStorage.getItem(retry);
  const old = localStorage.getItem(oldKey)!;
  expect(JSON.parse(old).v2Linked).toBe(true);
  await mount(r);
  if (reason === "削除") {
    localStorage.removeItem(oldKey);
    localStorage.setItem(oldKey, old);
    await notify(oldKey, old, null);
    expect(host.textContent).toContain("進捗を読み直す");
  } else {
    const key = "dakenbu_training_v2:member";
    const previous = localStorage.getItem(key)!;
    const record = JSON.parse(previous);
    delete record[reason.startsWith("履歴ID欠落") ? "historyId" : "generation"];
    localStorage.setItem(key, JSON.stringify(record));
    if (reason.endsWith("と消去印")) {
      const generation = reason.startsWith("世代欠落") ? "000000000002" : "000000000001";
      await notify(key, previous, JSON.stringify({ state: "cleared", generation }));
      expect(host.textContent).toContain("練習履歴が消去されました");
      expect(sessionStorage.getItem(retry)).toBe(attempt);
    } else await notify(key, previous, JSON.stringify(record));
    expect(host.textContent).toContain("進捗を読み直す");
  }
  // A v1 settings edit writes only fields the old page knows.
  const next = JSON.stringify({ guide: false, completed: [], resume: null, exams: {} });
  localStorage.setItem(oldKey, next);
  const write = vi.spyOn(Storage.prototype, "setItem");
  await notify(oldKey, old, next);
  expect(localStorage.getItem(oldKey)).toBe(next);
  expect(write.mock.calls.some(([key]) => key === oldKey)).toBe(false);
  expect(sessionStorage.getItem(retry)).toBe(attempt);
});

it.each(["進捗", "打数", "本人"])("再送を押したときに%sを確認できなければ保存せず、消去前の打数を使わない", async reason => {
  const r = room();
  const p = fresh();
  p.exams.dan1 = ["solo"];
  const id = r.member.id;
  const key = "dakenbu_training_retry:" + id + ":dan1";
  expect(saveProgress(p, id)).toBe(true);
  keepRetry(id, { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0 });
  const save = vi.spyOn(api, "saveTrainingPass").mockRejectedValue(new Error("offline"));
  const admission = new AbortController();
  r.admissionSignal = admission.signal;
  await mount(r);
  if (reason === "本人") admission.abort();
  if (reason === "進捗") expect(saveProgress(null, id)).toBe(true);
  const blocked = reason === "進捗" ? "dakenbu_training_v2:" + id : key;
  const get = Storage.prototype.getItem;
  const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, k) {
    if (k === blocked && reason !== "本人") throw Error("blocked");
    return get.call(this, k);
  });
  await click("もう一度保存する");
  expect(save).not.toHaveBeenCalled();
  spy.mockRestore();
  expect(sessionStorage.getItem(key)).not.toBeNull();
  if (reason === "本人") return;
  expect(host.textContent).not.toContain("打数が残っていません");
  if (reason === "打数") sessionStorage.removeItem(key);
  await click("打数を確認する");
  expect(save).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("もう一度保存する");
  if (reason === "打数") expect(host.textContent).toContain("初段の力だめしをガイドなしで受け直す");
  expect(sessionStorage.getItem(key)).toBeNull();
});

it("復元した合格の送信中に新しい打数が入っても、それを削除しない", async () => {
  const r = room();
  const p = fresh();
  p.exams.dan1 = ["solo"];
  const pass = { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0 };
  expect(saveProgress(p, r.member.id)).toBe(true);
  keepRetry(r.member.id, pass);
  let saved!: () => void;
  const save = vi.spyOn(api, "saveTrainingPass").mockImplementation(() =>
    new Promise(resolve => { saved = () => resolve({ status: "saved" }); }));
  await mount(r);
  await click("もう一度保存する");
  expect(save).toHaveBeenCalledTimes(1);
  keepRetry(r.member.id, { ...pass, missKeys: 1 });
  await act(async () => saved());
  expect(JSON.parse(sessionStorage.getItem("dakenbu_training_retry:member:dan1")!)).toMatchObject({ missKeys: 1 });
});

it("初めて進捗を読み直せたとき、再送用の打数は読み取るだけで送らない", async () => {
  const r = room();
  const p = fresh();
  p.exams.dan1 = ["solo"];
  expect(saveProgress(p, r.member.id)).toBe(true);
  keepRetry(r.member.id, { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0 });
  const save = vi.spyOn(api, "saveTrainingPass").mockResolvedValue({ status: "saved" });
  const get = Storage.prototype.getItem;
  const blocked = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, k) {
    if (k === "dakenbu_training_v2:member") throw Error("unavailable");
    return get.call(this, k);
  });
  await mount(r);
  expect(host.textContent).toContain("進捗を読み直す");
  expect(sessionStorage.getItem("dakenbu_training_retry:member:dan1")).not.toBeNull();
  blocked.mockRestore();
  await click("進捗を読み直す");
  expect(save).not.toHaveBeenCalled();
  await click("もう一度保存する");
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][1]).toMatchObject({ examId: "dan1", correctKeys: 114, missKeys: 0, guided: false });
});

it("再送ボタンの表示後に選択が外れた通知を、復元済みの打数に付けない", async () => {
  const r = room();
  const p = fresh();
  p.exams.dan1 = ["solo"];
  p.danNotifyTarget = "target";
  expect(saveProgress(p, r.member.id)).toBe(true);
  keepRetry(r.member.id, { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0, notifyTarget: "target" });
  const save = vi.spyOn(api, "saveTrainingPass").mockResolvedValue({ status: "saved" });
  await mount(r);
  expect(host.textContent).toContain("保存時に初合格を連携先に知らせます");
  expect(saveProgress({ ...p, danNotifyTarget: undefined }, r.member.id)).toBe(true);
  await click("もう一度保存する");
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][1].notifyTarget).toBeUndefined();
});

it.each(["各級", "各段"])("%sの通知をオフにできなかったとき、別の選択を保存しても勝手に送らず、同じ選択を保存し直せる", async label => {
  const r = room("test2");
  const key = label === "各級" ? "notifyTarget" : "danNotifyTarget";
  const other = label === "各級" ? "各段" : "各級";
  expect(saveProgress({ ...fresh(), [key]: "target" }, r.member.id)).toBe(true);
  await mount(r);
  expect(optIn(label).checked).toBe(true);
  const set = Storage.prototype.setItem;
  const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
    if (this === localStorage && k.startsWith("dakenbu_training_v")) throw Error("quota");
    set.call(this, k, v);
  });
  await act(async () => optIn(label).click());
  blocked.mockRestore();
  expect(optIn(label).checked).toBe(false);
  expect(host.textContent).toContain("この画面ではオフ");
  expect(readProgress(r.member)[key]).toBe("target");
  await act(async () => optIn(other).click());
  expect(optIn(other).checked).toBe(true);
  expect(optIn(label).checked).toBe(false);
  expect(host.textContent).toContain("以前の設定に戻る");
  expect(host.textContent).not.toContain("進捗を保存できません");
  await click(label + "の通知をオフで保存し直す");
  expect(host.textContent).not.toContain("以前の設定に戻る");
  expect(readProgress(r.member)[key]).toBeUndefined();
  expect(optIn(label).checked).toBe(false);
  expect(optIn(other).checked).toBe(true);
});

it.each([true, false])("通知の選択を送るのは保存を確認したときだけ。確認後のやり直し %s", async retry => {
  const r = room();
  const save = vi.spyOn(api, "saveTrainingPass").mockResolvedValue({ status: "saved" });
  await mount(r);
  await click("初段の力だめし");
  const failed = failStorageWrite("dakenbu_training_v2:member");
  await act(async () => optIn("各段").click());
  expect(host.textContent).toContain("この画面ではオフ");
  expect(optIn("各段").checked).toBe(false);
  failed.mockRestore();
  if (retry) await click("各段の通知をオンで保存し直す");
  await finish();
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][1].notifyTarget).toBe(retry ? "target" : undefined);
  expect(host.textContent?.includes("以前の設定に戻る")).toBe(!retry);
});

it.each(["未確認", "保存失敗"])("履歴消去の%sを無関係な保存で消さず、本人が再確認して消去できる", async reason => {
  const r = room();
  expect(saveProgress({ ...fresh(), completed: ["intro"] }, r.member.id)).toBe(true);
  await mount(r);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const get = Storage.prototype.getItem;
  const key = "dakenbu_training_v2:member";
  let uncertain = false;
  const blocked = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, k) {
    if (uncertain && k === key) throw Error("unavailable");
    return get.call(this, k);
  });
  const failure = reason === "保存失敗" ? failStorageWrite(key) :
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      uncertain = true;
      throw Error("unavailable");
    });
  await click("このブラウザの練習履歴を消す");
  failure.mockRestore();
  blocked.mockRestore();
  const warning = reason === "保存失敗" ? "保存済みの記録を消去できません" : "履歴の消去を確認できません";
  expect(host.textContent).toContain(warning);
  if (uncertain) await click("進捗を読み直す");
  await act(async () => optIn("各級").click());
  expect(host.textContent).toContain(warning);
  expect(readProgress(r.member).completed).toContain("intro");
  expect(host.textContent).toContain("新しい記録も消えます");
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  await click("このブラウザの練習履歴を消す");
  expect(vi.mocked(window.confirm).mock.calls.at(-1)?.[0]).toContain("新しい記録も消えます");
  expect(readProgress(r.member).completed).toContain("intro");
  await click("このブラウザの練習履歴を消す");
  expect(host.textContent).not.toContain(warning);
  expect(readProgress(r.member).completed).not.toContain("intro");
  expect(readProgress(r.member).exams.test1).toEqual(["guided"]);
});

it("合格の再送中に一覧を開き直して同じ合格を保存しても、送信結果を一度だけ受け取る", async () => {
  const r = room();
  const p = fresh();
  p.exams.dan1 = ["solo"];
  expect(saveProgress(p, r.member.id)).toBe(true);
  keepRetry(r.member.id, { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0 });
  let finish!: () => void;
  const save = vi.spyOn(api, "saveTrainingPass").mockImplementation(() =>
    new Promise(resolve => { finish = () => resolve({ status: "saved" }); }));
  await mount(r);
  await click("もう一度保存する");
  await act(async () => { root.render(null); });
  await mount(r);
  expect(save).toHaveBeenCalledTimes(1);
  await click("もう一度保存する");
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(host.textContent).toContain("合格をルームに記録しました");
  expect(sessionStorage.getItem("dakenbu_training_retry:member:dan1")).toBeNull();
});

it("ルームが合格を確認できないときは同じタブでの再入室を案内して打数を残す", async () => {
  const r = room();
  r.member.training = { passes: [], bestGrade: null, unavailable: true, notification: null };
  const p = fresh();
  p.exams.test5 = ["solo"];
  expect(saveProgress(p, r.member.id)).toBe(true);
  keepRetry(r.member.id, { examId: "test5", guided: false, correctKeys: 40, missKeys: 0 });
  const save = vi.spyOn(api, "saveTrainingPass");
  await mount(r);
  expect(host.textContent).toContain("同じタブでルームに入り直す");
  expect(host.textContent).not.toContain("もう一度保存する");
  expect(sessionStorage.getItem("dakenbu_training_retry:member:test5")).not.toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it.each([false, true])("今回の合格の再試行は端末を読めなくても可能で、参加者の交代後は送らない。交代 %s", async changed => {
  const r = room("test2");
  const admission = new AbortController();
  r.admissionSignal = admission.signal;
  const save = vi.spyOn(api, "saveTrainingPass").mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ status: "saved" });
  await mount(r);
  await click("1級の力だめし");
  await finish();
  expect(save).toHaveBeenCalledTimes(1);
  if (changed) admission.abort();
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("blocked"); });
  await click("もう一度保存する");
  expect(save).toHaveBeenCalledTimes(changed ? 1 : 2);
  if (!changed) expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
});

it("合格を送信中に一覧を開き直し、応答後にルームへ反映された合格は再送させない", async () => {
  const r = room();
  const p = fresh();
  p.exams.dan1 = ["solo"];
  expect(saveProgress(p, r.member.id)).toBe(true);
  keepRetry(r.member.id, { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0 });
  let finish!: () => void;
  const save = vi.spyOn(api, "saveTrainingPass").mockImplementation(() =>
    new Promise(resolve => { finish = () => resolve({ status: "saved" }); }));
  r.onPassSaved = (_, pass) => {
    r.member = { ...r.member, training: { ...r.member.training, passes: [...r.member.training.passes, pass] } };
    root.render(createElement(TrainingPage, { room: { ...r } }));
  };
  await mount(r);
  await click("もう一度保存する");
  await act(async () => { root.render(null); });
  await mount(r);
  await act(async () => finish());
  expect(save).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain("もう一度保存する");
});

it.each([false, true])("各段の初合格通知を保存中に合格しても、保存を待たずに合格だけを送り、後から通知しない。最初の選択 %s", async initial => {
  const r = room();
  if (initial) expect(saveProgress({ ...fresh(), danNotifyTarget: "target" }, r.member.id)).toBe(true);
  const save = vi.spyOn(api, "saveTrainingPass").mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ status: "saved" });
  await mount(r);
  await click("初段の力だめし");
  const release: (() => void)[] = [];
  vi.stubGlobal("navigator", { locks: { request: (_: string, write: () => boolean) =>
    new Promise<boolean>(resolve => release.push(() => resolve(write()))) } });
  await act(async () => optIn("各段").click());
  expect(host.textContent).toContain("保存が済むまで通知はオフ");
  await finish();
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][1].notifyTarget).toBeUndefined();
  while (release.length) await act(async () => release.shift()!());
  expect(host.textContent).not.toContain("保存が済むまで通知はオフ");
  await click("もう一度保存する");
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1][1].notifyTarget).toBeUndefined();
});

it("初合格通知のオフが未確認なら以前の合格だけを再送し、履歴消去でやり直しも消す", async () => {
  const r = room();
  const p = fresh();
  p.exams.dan1 = ["solo"];
  p.danNotifyTarget = "target";
  expect(saveProgress(p, r.member.id)).toBe(true);
  keepRetry(r.member.id, { examId: "dan1", guided: false, correctKeys: 114, missKeys: 0, notifyTarget: "target" });
  const save = vi.spyOn(api, "saveTrainingPass").mockResolvedValue({ status: "saved" });
  await mount(r);
  const failed = failStorageWrite("dakenbu_training_v2:member");
  await act(async () => optIn("各段").click());
  failed.mockRestore();
  expect(host.textContent).toContain("各段の通知をオフで保存し直す");
  await click("もう一度保存する");
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0][1].notifyTarget).toBeUndefined();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  await click("このブラウザの練習履歴を消す");
  expect(host.textContent).not.toContain("以前の設定に戻る");
  expect(optIn("各段").checked).toBe(false);
});

it("初合格通知の保存中に試験を始めても、合格前に確定した本人の選択を反映する", async () => {
  const r = room("test2");
  const save = vi.spyOn(api, "saveTrainingPass").mockResolvedValue({ status: "saved" });
  await mount(r);
  const release: (() => void)[] = [];
  vi.stubGlobal("navigator", { locks: { request: (_: string, write: () => boolean) =>
    new Promise<boolean>(resolve => release.push(() => resolve(write()))) } });
  await act(async () => optIn("各級").click());
  await click("1級の力だめし");
  expect(host.textContent).toContain("保存が済むまで通知はオフ");
  while (release.length) await act(async () => release.shift()!());
  expect(readProgress(r.member).notifyTarget).toBe("target");
  expect(optIn("各級").checked).toBe(true);
  await finish();
  expect(save.mock.calls[0][1].notifyTarget).toBe("target");
  while (release.length) await act(async () => release.shift()!());
});

it("消去の確認中に別タブの消去と新しい練習を検知したら、消去を中止して新しい記録を残す", async () => {
  const p = { ...fresh(), completed: ["intro"] };
  expect(saveProgress(p)).toBe(true);
  await mount();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  let release!: () => void;
  vi.stubGlobal("navigator", { locks: { request: (_: string, write: () => boolean) =>
    new Promise<boolean>(resolve => { release = () => resolve(write()); }) } });
  await click("基礎練習の記録を消す");
  expect(saveProgress(null)).toBe(true);
  expect(saveProgress({ ...p, completed: ["intro", "home"] })).toBe(true);
  await act(async () => release());
  expect(readProgress().completed).toEqual(["intro", "home"]);
  expect(host.textContent).toContain("消去を中止しました");
  expect(host.textContent).not.toContain("もう一度消去");
  expect(host.textContent).not.toContain("新しい記録も消えます");
});

it.each(["ガイド", "応援", "配列"])("%sの保存失敗を進捗と分けて表示し、選択済みの設定だけを保存し直す", async name => {
  const r = room();
  expect(saveProgress({ ...fresh(), notifyTarget: "target" }, r.member.id)).toBe(true);
  await mount(r);
  const write = failStorageWrite("dakenbu_training_v2:member");
  if (name === "配列") {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "@", code: "Digit2", shiftKey: true }));
    });
    expect(host.textContent).toContain("共通の配列は保存しました");
  } else {
    await click(name === "ガイド" ? "キーと指のガイド" : "応援");
    expect(host.textContent).toContain(name + "を保存できません");
  }
  await click("練習設定を保存し直す");
  expect(host.textContent).toContain("練習設定を保存し直す");
  write.mockRestore();
  await act(async () => optIn("各級").click());
  expect(host.textContent).toContain("練習設定を保存し直す");
  expect(host.textContent).not.toContain("進捗を保存できません");
  await click("練習設定を保存し直す");
  expect(host.textContent).not.toContain("練習設定を保存し直す");
  const saved = readProgress(r.member);
  expect(saved.notifyTarget).toBeUndefined();
  expect(saved.guide).toBe(name !== "ガイド");
  expect(saved.cheer).toBe(name === "応援");
  expect(saved.layout).toBe(name === "配列" ? "us" : "jis");
});

it("保存できなかった項目だけを残し、選び直しと消去で解除する", async () => {
  expect(saveProgress(fresh())).toBe(true);
  await mount();
  const blocked = failStorageWrite("dakenbu_training_v2");
  await click("キーと指のガイド");
  await click("応援");
  blocked.mockRestore();
  await click("キーと指のガイド");
  expect(host.textContent).not.toContain("ガイドを保存できません");
  expect(host.textContent).toContain("応援を保存できません");
  expect(readProgress().guide).toBe(true);
  expect(readProgress().cheer).toBe(false);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  await click("基礎練習の記録を消す");
  expect(host.textContent).not.toContain("練習設定を保存し直す");
  expect(readProgress().cheer).toBe(false);
});

it("交代後の参加者には、前の人が保存できなかった設定を引き継がない", async () => {
  const r = room();
  await mount(r);
  const blocked = failStorageWrite("dakenbu_training_v2:member");
  await click("応援");
  blocked.mockRestore();
  expect(host.textContent).toContain("練習設定を保存し直す");
  await mount({ ...r, member: { ...r.member, id: "other" } });
  expect(host.textContent).not.toContain("練習設定を保存し直す");
  expect(localStorage.getItem("dakenbu_training_v2:other")).toBeNull();
});

it("履歴の配列だけを保存し直すときは、後から変わった共通配列を上書きしない", async () => {
  expect(saveProgress(fresh())).toBe(true);
  await mount();
  const blocked = failStorageWrite("dakenbu_training_v2");
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "@", code: "Digit2", shiftKey: true }));
  });
  blocked.mockRestore();
  expect(host.textContent).toContain("共通の配列は保存しました");
  localStorage.setItem("dakenbu_training_layout", "jis");
  await click("練習設定を保存し直す");
  expect(localStorage.getItem("dakenbu_training_layout")).toBe("jis");
  expect(JSON.parse(localStorage.getItem("dakenbu_training_v2")!).layout).toBe("us");
  expect(host.textContent).not.toContain("練習設定を保存し直す");
});

it("共通配列とガイドを保存し直してガイドだけ失敗したら、配列の案内を消す", async () => {
  expect(saveProgress(fresh())).toBe(true);
  await mount();
  const set = Storage.prototype.setItem;
  let key = "dakenbu_training_layout";
  const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
    if (this === localStorage && k === key) throw Error("unavailable");
    set.call(this, k, v);
  });
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "@", code: "Digit2", shiftKey: true }));
  });
  expect(host.textContent).toContain("練習履歴にだけ保存");
  key = "dakenbu_training_v2";
  await click("キーと指のガイド");
  await click("練習設定を保存し直す");
  expect(localStorage.getItem("dakenbu_training_layout")).toBe("us");
  expect(JSON.parse(localStorage.getItem(key)!).layout).toBe("us");
  expect(host.textContent).toContain("ガイドを保存できません");
  expect(host.textContent).not.toContain("共通の配列は保存しました");
  expect(host.textContent).not.toContain("練習履歴にだけ保存");
  blocked.mockRestore();
  await click("練習設定を保存し直す");
  expect(readProgress().guide).toBe(false);
  expect(host.textContent).not.toContain("練習設定を保存し直す");
});

it.each(["保存拒否", "旧履歴の破損", "ロック拒否"])("保存できない間にガイドを保存済みの値に戻したら、保存し直す案内を消す %s", async cause => {
  expect(saveProgress(fresh())).toBe(true);
  if (cause === "旧履歴の破損") localStorage.setItem("dakenbu_training_v1", "{");
  await mount();
  if (cause === "保存拒否") failStorageWrite("dakenbu_training_v2");
  if (cause === "ロック拒否") vi.stubGlobal("navigator", { locks: { request: () => Promise.reject(Error("blocked")) } });
  await click("キーと指のガイド");
  expect(host.textContent).toContain("ガイドを保存できません");
  await click("キーと指のガイド");
  expect(readProgress().guide).toBe(true);
  if (cause === "旧履歴の破損") expect(localStorage.getItem("dakenbu_training_v1")).toBe("{");
  expect(host.textContent).not.toContain("練習設定を保存し直す");
});

it("ガイドの再保存で、保存先にある別の通知先を消さず、この画面でも同意扱いにしない", async () => {
  const r = room();
  expect(saveProgress(fresh(), r.member.id)).toBe(true);
  await mount(r);
  const blocked = failStorageWrite("dakenbu_training_v2:member");
  await click("キーと指のガイド");
  blocked.mockRestore();
  const choices = { notifyTarget: "changed", danNotifyTarget: "changed" };
  expect(saveProgress({ ...fresh(), ...choices }, r.member.id)).toBe(true);
  await click("練習設定を保存し直す");
  expect(host.textContent).not.toContain("練習設定を保存し直す");
  expect(JSON.parse(localStorage.getItem("dakenbu_training_v2:member")!)).toMatchObject({ ...choices, guide: false });
  expect(optIn("各級").checked).toBe(false);
  expect(optIn("各段").checked).toBe(false);
});

it("履歴がないときも既定のJISを履歴に保存してから保存済みと示す", async () => {
  localStorage.setItem("dakenbu_training_layout", "us");
  await mount();
  const set = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
    if (k === "dakenbu_training_layout") throw Error("unavailable");
    set.call(this, k, v);
  });
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: '"', code: "Digit2", shiftKey: true }));
  });
  expect(host.textContent).toContain("練習履歴にだけ保存");
  expect(JSON.parse(localStorage.getItem("dakenbu_training_v2")!)?.layout).toBe("jis");
});

it.each(["jis", "us"])("ほかの保存で配列が履歴に残ったら、そのときだけ案内を解除する %s", async layout => {
  const jis = layout === "jis";
  localStorage.setItem("dakenbu_training_layout", jis ? "us" : "jis");
  await mount();
  const blocked = failStorageWrite("dakenbu_training_v2");
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: jis ? '"' : "@", code: "Digit2", shiftKey: true }));
  });
  expect(host.textContent).toContain("共通の配列は保存しました");
  blocked.mockRestore();
  await click("Space仮入部を始める");
  expect(JSON.parse(localStorage.getItem("dakenbu_training_v2")!).layout).toBe("jis");
  expect(host.textContent?.includes("練習設定を保存し直す")).toBe(!jis);
});

it("旧履歴で書き込みが止まっても、共通と現行履歴に残る配列を確認する", async () => {
  expect(saveProgress(fresh())).toBe(true);
  localStorage.setItem("dakenbu_training_layout", "jis");
  localStorage.setItem("dakenbu_training_v1", "{");
  await mount();
  const select = (key: string) => act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, code: "Digit2", shiftKey: true }));
  });
  const writes = vi.spyOn(Storage.prototype, "setItem");
  await select("@");
  expect(host.textContent).toContain("配列を保存できません");
  await select('"');
  expect(writes).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("練習設定を保存し直す");
});

it("共通配列を読めないままルームを開き直すと、履歴だけに保存した配列が残る", async () => {
  const r = room();
  const read = Storage.prototype.getItem;
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name: string) {
    if (name === "dakenbu_training_layout") throw new Error("共通配列を読み取れない");
    return read.call(this, name);
  });
  await mount(r);
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "@", code: "Digit2", shiftKey: true }));
  });
  const message = host.textContent;
  expect(JSON.parse(localStorage.getItem("dakenbu_training_v2:member")!).layout).toBe("us");
  await act(async () => { root.render(null); });
  await mount(r);
  expect(host.querySelector('[aria-label="キーボード配列"]')?.getAttribute("aria-valuetext")).toBe("英語 US");
  expect(message).toContain("練習履歴にだけ保存");
  expect(message).toContain("共通の配列が読み取れれば、そちらを使います");
  expect(message).toContain("読み取りに失敗したらこのルームの履歴を使います");
});

it.each([undefined, "jis", "us"] as const)("共通配列が未設定ならルームを開き直すと個人練習の配列を使う %s", async layout => {
  if (layout) expect(saveProgress({ ...fresh(), layout })).toBe(true);
  const r = room();
  await mount(r);
  const set = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
    if (key === "dakenbu_training_layout") throw new DOMException("quota", "QuotaExceededError");
    set.call(this, key, value);
  });
  const us = layout === "us";
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: us ? '"' : "@", code: "Digit2", shiftKey: true }));
  });
  const message = host.textContent;
  expect(localStorage.getItem("dakenbu_training_layout")).toBeNull();
  expect(JSON.parse(localStorage.getItem("dakenbu_training_v2:member")!).layout).toBe(us ? "jis" : "us");
  await act(async () => { root.render(null); });
  await mount(r);
  expect(host.querySelector('[aria-label="キーボード配列"]')?.getAttribute("aria-valuetext")).toBe(us ? "英語 US" : "日本語 JIS");
  expect(message).toContain("練習履歴にだけ保存");
  expect(message).toContain("共通の設定がなければ個人練習の配列（初期値はJIS）");
});
