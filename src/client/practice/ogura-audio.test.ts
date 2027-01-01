// @vitest-environment jsdom
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";
import { ogura } from "../../shared/ogura";
import { matchPage, oguraAllPath, oguraPath } from "../../shared/page-routes";
import { useLocationPath } from "../lib/router";
import { soundEngine } from "../lib/sound";
import Classics from "./Classics.tsx";
import { modes, start, type Mode } from "./classics";
import * as audio from "./ogura-audio";
import { entry, loadProgress, progressKey, saveCurrent, todayPoem } from "./ogura-progress";
import { createOguraTyping } from "./ogura-typing";

const folder = "/src/client/audio/cheers/_ogura/";
const koto = "koto.mp3";
const voiceKey = "dakenbu:ogura:voice";
const voices = [
  { name: "男性A", prefix: "male-a_" }, { name: "女性C", prefix: "" }, { name: "女性D", prefix: "female-d_" },
] as const;
const tracks = (number: number, prefix = "") => Array.from({ length: 5 }, (_, i) =>
  prefix + String(number).padStart(3, "0") + "_" + ogura[number - 1].revision + "_" + (i + 1) + ".mp3");
const all = [koto, ...voices.flatMap(({ prefix }) => ogura.flatMap(item => tracks(item.number, prefix)))];
const urls = Object.fromEntries(all.map(file => [folder + file, file]));

test.each(voices)("$name の100首を現行版と句番号で引き、別の版や声で欠品を補わない", ({ name, prefix }) => {
  const catalog = audio.oguraRecordings(urls)!;
  expect(catalog.koto).toBe(koto);
  expect(ogura.flatMap(item => item.segments.map((_, i) => catalog.verse(item, i, name))))
    .toEqual(ogura.flatMap(item => tracks(item.number, prefix)));
  const missing = { ...urls };
  delete missing[folder + prefix + "100_1_5.mp3"];
  missing[folder + prefix + "100_2_5.mp3"] = "other edition";
  missing["/src/client/audio/cheers/other/" + prefix + "100_1_5.mp3"] = "other speaker";
  const partial = audio.oguraRecordings(missing)!;
  expect(partial.koto).toBe(koto);
  expect(partial.verse(ogura[99], 4, name)).toBeUndefined();
  expect(partial.verse(ogura[99], 3, name)).toBe(prefix + "100_1_4.mp3");
  expect(partial.verse({ ...ogura[99], revision: 2 }, 4, name)).toBe("other edition");
  expect(audio.oguraRecordings({ [folder + prefix + "100_2_5.mp3"]: "other edition" })).toBeUndefined();
  expect(audio.oguraRecordings({ [folder + prefix + "100_1_5.mp3"]: "last" })?.voices).toEqual([name]);
  expect(audio.oguraRecordings({})).toBeUndefined();
});

// Use the real router, menu, player, guides and persistence. Substitute only the
// recording URLs and the network/audio device at the edges of the player.
function PracticeRouter() {
  const route = matchPage(useLocationPath());
  if (route?.page !== oguraPath && route?.page !== "ogura-practice") return null;
  return createElement(Classics, {
    choice: { method: "roman", select() {} },
    target: route.page === "ogura-practice" ? route.target : undefined,
  });
}

class Source {
  buffer!: { url: string; duration: number };
  onended: (() => void) | null = null;
  connect = vi.fn();
  disconnect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}

function mount({ now = (): number => 10, files = urls, path = oguraPath } = {}) {
  const sources: Source[] = [];
  const destination = {};
  const resume = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  const decode = vi.fn(async (url: string) => ({ url, duration: url === koto ? 1.8 : 2 }));
  class Output {
    destination = destination;
    get currentTime() { return now(); }
    state = "suspended";
    async resume() { await resume(); this.state = "running"; }
    close = close;
    decodeAudioData = decode;
    createBufferSource() {
      const source = new Source();
      sources.push(source);
      return source;
    }
  }
  const fetch = vi.fn(async (url: string, _options: { signal: AbortSignal }) => ({
    ok: true, arrayBuffer: async () => url,
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("AudioContext", Output);
  vi.spyOn(soundEngine, "prepare").mockResolvedValue(undefined);
  vi.spyOn(soundEngine, "press").mockImplementation(() => {});
  vi.spyOn(audio, "oguraRecordings").mockReturnValue(audio.oguraRecordings(files));
  const enabled = soundEngine.isEnabled();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (url: string) => {
    history.replaceState({}, "", url);
    act(() => root.render(createElement(StrictMode, null, createElement(PracticeRouter))));
  };
  render(path);
  onTestFinished(() => {
    act(() => root.unmount());
    host.remove();
    if (soundEngine.isEnabled() !== enabled) soundEngine.setEnabled(enabled);
    localStorage.removeItem(progressKey);
    localStorage.removeItem(voiceKey);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const button = (name: string) => [...host.querySelectorAll("button")].find(b => b.textContent === name);
  const click = (name: string) => act(() => button(name)!.click());
  const settings = () => {
    const dialog = host.querySelector("dialog.practice-settings") as HTMLDialogElement;
    // jsdom has no native dialog methods. The browser test exercises the modal and focus.
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    click("練習設定");
    expect(dialog.open).toBe(true);
    return dialog;
  };
  const choose = (name: string) => {
    const dialog = settings();
    click(name);
    expect(button(name)?.getAttribute("aria-pressed")).toBe("true");
    click("完了");
    expect(dialog.open).toBe(false);
  };
  const pointer = (name: string | Element, detail: number) => {
    const node = typeof name === "string" ? button(name)! : name;
    const target = node.querySelector("span") ?? node;
    const mouse = (type: string) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail }));
    act(() => {
      const prevented = !mouse("mousedown");
      if (name === "聴く" || name === "停止") expect(prevented).toBe(true);
      mouse("click");
    });
  };
  const first = () => act(() => host.querySelector<HTMLButtonElement>(".ogura-menu li button")!.click());
  const seventeen = () => {
    click("次の10首");
    pointer(host.querySelectorAll(".ogura-menu li button")[6], 1);
  };
  const field = () => host.querySelector<HTMLInputElement>(".ogura-typing input")!;
  const type = (text: string) => act(() => {
    for (const key of text) field().dispatchEvent(new KeyboardEvent("keydown", {
      key, code: "Key" + key.toUpperCase(), bubbles: true, cancelable: true,
    }));
  });
  const complete = (mode: Mode) => type(createOguraTyping(start(ogura[0], mode)).engine.getDisplayState().remainingRomaji);
  const played = () => sources.map(source => source.buffer.url);
  const requested = () => fetch.mock.calls.map(([url]) => url);
  const end = () => act(() => sources.at(-1)!.onended!());
  if (path === oguraPath) click("一人練習　開く");
  const leave = () => act(() => root.render(null));
  const revisit = () => { leave(); render(oguraPath); click("一人練習　開く"); };
  return { host, button, click, settings, choose, revisit, pointer, first, seventeen, type, field, complete, end, leave,
    sources, played, requested, fetch, decode, resume, close, destination };
}

function mountWithClock() {
  vi.useFakeTimers();
  return mount({ now: () => 10 + performance.now() / 1000 });
}

const settle = () => act(async () => {});
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const loadingMessage = "音声ファイルを読み込み中です。";

function slowOpening(ms = 200) {
  const view = mountWithClock();
  view.fetch.mockImplementationOnce(async url => {
    await delay(ms);
    return { ok: true, arrayBuffer: async () => url };
  });
  return view;
}

function expectLoading(host: HTMLElement) {
  const notice = host.querySelector('[aria-live="polite"][aria-atomic="true"]');
  expect(notice?.textContent).toBe(loadingMessage);
  expect(host.textContent?.split(loadingMessage)).toHaveLength(2);
  expect(notice?.closest('.ogura-typing, [role="status"], [role="alert"]')).toBeNull();
  expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
}

test.each([
  ["", 1], ["/shimonoku", 3], ["/author", 5], ["/kimariji", 0],
] as const)("第17番%sの直リンクは琴なしで、選択済みの声で許された部分だけ聴ける", async (suffix, count) => {
  localStorage.setItem(voiceKey, "男性A");
  const { host, field, click, button, requested, played } = mount({ path: oguraPath + "/17" + suffix + "/" });
  expect(document.activeElement).toBe(field());
  expect(requested()).toEqual([]);
  expect(host.textContent).not.toContain(loadingMessage);
  if (suffix) expect(host.innerHTML).not.toMatch(/\.mp3|次のキー|残り|二本の指/);
  if (suffix === "/author") expect(host.innerHTML).not.toMatch(/在原業平|あり[はわ]ら/);
  if (suffix === "/shimonoku") expect(host.innerHTML).not.toMatch(/からくれな[ゐい]|karakurenai/);
  if (count) click("聴く");
  else {
    expect(host.innerHTML).not.toMatch(/第17番|ogura-017|在原業平|ちはやぶる/);
    expect(button("聴く")).toBeUndefined();
  }
  await settle();
  expect(requested()).toEqual(tracks(17, "male-a_").slice(0, count));
  expect(played()).toEqual(requested());
});

test("琴のデコード中に戻れば待機を取り消し、進むだけでは無音で、聴くと選んだ声で第一句を読む", async () => {
  const { host, click, choose, first, type, fetch, decode, requested, played, sources } = mount();
  const move = (delta: number) => act(async () => {
    await new Promise<void>(resolve => {
      window.addEventListener("popstate", () => resolve(), { once: true });
      history.go(delta);
    });
  });
  let release!: () => void;
  decode.mockImplementationOnce(url => new Promise(resolve => { release = () => resolve({ url, duration: 1.8 }); }));
  choose("女性D");
  click("自動読み上げ");
  first();
  type("ak");
  expect(location.pathname).toBe(oguraPath + "/1");
  expect(history.state).toEqual({});
  expectLoading(host);
  await settle();
  await move(-1);
  expect(location.pathname).toBe(oguraPath);
  expect(host.textContent).not.toContain(loadingMessage);
  expect(fetch.mock.calls.every(([, options]) => options.signal.aborted)).toBe(true);
  release();
  await settle();
  expect(played()).toEqual([]);
  await move(1);
  expect(host.querySelector(".prompt-done")?.textContent).toBe("");
  const verse = tracks(1, "female-d_")[0];
  expect(requested()).toEqual([koto, verse]);
  expect(played()).toEqual([]);
  expect(host.textContent).not.toContain(loadingMessage);
  click("聴く");
  await settle();
  expect(requested()).toEqual([koto, verse, verse]);
  expect(played()).toEqual([verse]);
  expect(sources[0].start).toHaveBeenCalledExactlyOnceWith(10, 0, 2);
  await move(-1);
  expect(sources[0].stop).toHaveBeenCalledOnce();
});

test.each(["準備中", "自動オフで準備中", "再生中", "読了後", "停止後"])("進捗未読で百首通しを始め、%sに第2番へ補正しても琴は一度だけ鳴る", async timing => {
  saveCurrent(loadProgress(), { ...start(ogura[0], "hundred"), status: "done" });
  const get = Storage.prototype.getItem;
  const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
    if (key === progressKey) throw Error("unavailable");
    return get.call(this, key);
  });
  const { host, click, field, fetch, played, requested, sources, end } = slowOpening();
  const auto = timing !== "自動オフで準備中";
  const pending = timing.endsWith("準備中");
  click("百首通し");
  if (auto) click("自動読み上げ");
  click("第1番から始める");
  expect(document.activeElement).toBe(field());
  expect(host.querySelector("h3")?.textContent).toContain("第1番");
  const opening = auto ? [koto, tracks(1)[0]] : [koto];
  expect(requested()).toEqual(opening);
  await advance(pending ? 100 : 200);
  expect(played()).toEqual(pending ? [] : opening);
  if (timing === "読了後") end();
  if (timing === "停止後") click("停止");
  read.mockRestore();
  act(() => { window.dispatchEvent(new Event("focus")); });
  expect(host.querySelector("h3")?.textContent).toContain("第2番");
  expect(document.activeElement).toBe(field());
  if (pending) {
    expectLoading(host);
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(false);
  } else {
    for (const source of sources) expect(source.stop).toHaveBeenCalledOnce();
  }
  if (auto) expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
  await advance(200);
  const corrected = auto && timing !== "停止後" ? [tracks(2)[0]] : [];
  expect(requested()).toEqual([...opening, ...corrected]);
  expect(played()).toEqual([...(pending ? [koto] : opening), ...corrected]);
  expect(host.textContent).not.toContain(loadingMessage);
});

test("全5モードの練習設定で声だけを選び、音も練習も始めずに保存する", async () => {
  const { host, button, click, settings, revisit, first, complete, requested, played, resume } = mount();
  const selected = () => [...host.querySelectorAll(".ogura-voices [aria-pressed=true]")].map(b => b.textContent);
  const write = vi.spyOn(Storage.prototype, "setItem");
  const sound = soundEngine.getSettings();
  for (const mode of Object.values(modes)) {
    click(mode);
    const dialog = settings();
    expect(dialog.querySelector("h2")?.textContent).toBe("練習設定");
    expect(dialog.querySelector(".ogura-voices legend")?.textContent).toBe("読み上げの声");
    expect([...dialog.querySelectorAll(".ogura-voices button:enabled")].map(b => b.textContent))
      .toEqual(["男性A", "女性C", "女性D"]);
    expect(selected()).toEqual(["女性C"]);
    click("完了");
    expect(!!button("自動読み上げ")).toBe(mode === "一首通し" || mode === "百首通し");
  }
  expect(write).not.toHaveBeenCalled();
  click("一首通し");
  settings();
  click("男性A");
  expect(selected()).toEqual(["男性A"]);
  expect(write.mock.calls).toEqual([[voiceKey, "男性A"]]);
  click("完了");
  expect(button("自動読み上げ")?.getAttribute("aria-checked")).toBe("false");
  click("自動読み上げ");
  settings();
  click("女性D");
  click("完了");
  expect(button("自動読み上げ")?.getAttribute("aria-checked")).toBe("true");
  expect(soundEngine.getSettings()).toEqual(sound);
  expect(write.mock.calls).toEqual([[voiceKey, "男性A"], [voiceKey, "女性D"]]);
  expect(sessionStorage.getItem(voiceKey)).toBeNull();
  expect(localStorage.getItem(progressKey)).toBeNull();
  revisit();
  expect(selected()).toEqual(["女性D"]);
  expect(button("自動読み上げ")?.getAttribute("aria-checked")).toBe("false");
  expect(soundEngine.prepare).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
  expect(requested()).toEqual([]);
  expect(played()).toEqual([]);
  first();
  expect(host.querySelector("dialog")).toBeNull();
  await settle();
  expect(played()).toEqual([koto]);
  click("聴く");
  await settle();
  expect(played()).toEqual([koto, "female-d_001_1_1.mp3"]);
  complete("full");
  expect(host.querySelector("dialog")).toBeNull();
  click("練習を閉じる");
  const progress = localStorage.getItem(progressKey);
  expect(progress).toBeTruthy();
  settings();
  click("女性C");
  click("完了");
  expect(localStorage.getItem(progressKey)).toBe(progress);
  expect(localStorage.getItem(voiceKey)).toBe("女性C");
});

test.each(["不正値", "読込不可"])("声の%sでは女性Cを使い、勝手に保存し直さない", async reason => {
  const saved = reason === "不正値" ? "constructor" : "男性A";
  localStorage.setItem(voiceKey, saved);
  const get = Storage.prototype.getItem;
  if (reason === "読込不可") vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
    if (key === voiceKey) throw new Error("unavailable");
    return get.call(this, key);
  });
  const { button, click, first, played } = mount();
  expect(button("女性C")?.getAttribute("aria-pressed")).toBe("true");
  click("自動読み上げ");
  first();
  await settle();
  expect(played()).toEqual([koto, "001_1_1.mp3"]);
  expect(get.call(localStorage, voiceKey)).toBe(saved);
});

test("声を保存できないと伝え、一覧復帰・ページ再訪でもその声を使う。進捗は保存し、声の再選択で再試行する", async () => {
  localStorage.setItem(voiceKey, "男性A");
  const { button, click, settings, first, complete, revisit, played } = mount();
  const put = Storage.prototype.setItem;
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === voiceKey) throw new Error("quota");
    put.call(this, key, value);
  });
  const dialog = settings();
  click("女性D");
  expect(dialog.querySelector('[role="status"]')?.textContent).toBe("練習設定を保存できませんでした。");
  click("完了");
  click("自動読み上げ");
  first();
  await settle();
  complete("full");
  expect(entry(loadProgress().progress, ogura[0], "full")?.status).toBe("helped");
  click("練習を閉じる");
  expect(button("女性D")?.getAttribute("aria-pressed")).toBe("true");
  first();
  await settle();
  expect(played()).toEqual([koto, "female-d_001_1_1.mp3", koto, "female-d_001_1_1.mp3"]);
  expect(localStorage.getItem(voiceKey)).toBe("男性A");
  revisit();
  const again = settings();
  expect(button("女性D")?.getAttribute("aria-pressed")).toBe("true");
  expect(again.querySelector('[role="status"]')).not.toBeNull();
  write.mockRestore();
  click("女性D");
  expect(again.querySelector('[role="status"]')).toBeNull();
  expect(localStorage.getItem(voiceKey)).toBe("女性D");
});

test("女性Cのみの版でも保存済みの男性Aを置換せず、本人が女性Cを選べば聴ける", async () => {
  localStorage.setItem(voiceKey, "男性A");
  const files = Object.fromEntries(Object.entries(urls).filter(([, file]) => !file.includes("-")));
  const { host, button, click, first, complete, choose, requested, played } = mount({ files });
  expect(button("男性A")?.getAttribute("aria-pressed")).toBe("true");
  expect(button("男性A")?.disabled).toBe(true);
  expect(button("女性D")?.disabled).toBe(true);
  click("自動読み上げ");
  first();
  await settle();
  expect(host.textContent).toContain("再生できませんでした。");
  click("聴く");
  complete("full");
  click("一首を聴く");
  await settle();
  expect(requested()).toEqual([koto]);
  expect(localStorage.getItem(voiceKey)).toBe("男性A");
  click("練習を閉じる");
  choose("女性C");
  first();
  await settle();
  expect(played()).toEqual([koto, koto, "001_1_1.mp3"]);
});

test.each(voices)("$name の第二句だけ欠品しても別の声を混ぜず、第三句から続ける", async ({ name, prefix }) => {
  const files = { ...urls };
  const verses = tracks(1, prefix);
  delete files[folder + verses[1]];
  const { host, click, choose, first, type, requested, played } = mount({ files });
  choose(name);
  click("自動読み上げ");
  first();
  await settle();
  type("akinotano");
  expect(host.textContent).toContain("再生できませんでした。");
  click("聴く");
  expect(requested()).toEqual([koto, verses[0]]);
  type("karionoiono");
  expectLoading(host);
  await settle();
  expect(host.textContent).not.toContain("再生できませんでした。");
  expect(requested()).toEqual([koto, verses[0], verses[2]]);
  expect(played()).toEqual(requested());
  expect(localStorage.getItem(voiceKey)).toBe(name);
});

test("一覧で声を変更後に以前の声のデコードが終わっても、新しい声だけを鳴らす", async () => {
  const { host, click, first, choose, decode, requested, played } = mount();
  let finish!: () => void;
  decode.mockResolvedValueOnce({ url: koto, duration: 1.8 }).mockImplementationOnce(url =>
    new Promise(resolve => { finish = () => resolve({ url, duration: 2 }); }));
  choose("男性A");
  click("自動読み上げ");
  first();
  await settle();
  expectLoading(host);
  click("練習を閉じる");
  choose("女性D");
  first();
  await settle();
  finish();
  await settle();
  expect(requested()).toEqual([koto, "male-a_001_1_1.mp3", koto, "female-d_001_1_1.mp3"]);
  expect(played()).toEqual([koto, "female-d_001_1_1.mp3"]);
  expect(host.textContent).not.toContain(loadingMessage);
});

test("読み込み通知は操作群の上が隠れたときだけ下に移り、停止後も同じ通知欄を使う", async () => {
  const { host, first, pointer, field } = mount();
  first();
  await settle();
  const line = host.querySelector('[aria-live="polite"][aria-atomic="true"]')!;
  const bounds = vi.spyOn(line.parentElement!, "getBoundingClientRect");
  bounds.mockReturnValue(new DOMRect(0, -8, 256, 76));
  pointer("聴く", 1);
  expectLoading(host);
  expect(line.hasAttribute("data-below")).toBe(true);
  bounds.mockReturnValue(new DOMRect(0, 480, 256, 76));
  window.dispatchEvent(new Event("scroll"));
  expect(line.hasAttribute("data-below")).toBe(false);
  expect(document.activeElement).toBe(field());
  pointer("停止", 1);
  expect(line.textContent).toBe("");
  expect(host.querySelector('[aria-live="polite"][aria-atomic="true"]')).toBe(line);
});

test.each(["wheel", "touchstart", "pointerdown", "PageUp", "フォーカス移動", "読み込み完了"])(
  "開始時に見切れた読み込み通知を戻し、%sの後は戻さない", async action => {
    const { host, first, field, button, click } = mount();
    vi.stubGlobal("innerHeight", 568);
    const scroll = vi.fn();
    vi.stubGlobal("scrollBy", scroll);
    first();
    expectLoading(host);
    const line = host.querySelector(".ogura-loading")!;
    const phrase = host.querySelector('[aria-current="step"]')!;
    vi.spyOn(line, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 692.44, 240, 16));
    const start = vi.spyOn(phrase, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 400, 100, 40));
    window.dispatchEvent(new Event("scroll"));
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 141, behavior: "instant" });
    start.mockReturnValueOnce(new DOMRect(0, 100, 100, 40));
    window.dispatchEvent(new Event("scroll")); // No room for the phrase and the notice together.
    expect(scroll).toHaveBeenCalledOnce();
    if (action === "フォーカス移動") {
      act(() => button("聴く")!.focus());
      act(() => field().focus());
    } else if (action === "読み込み完了") {
      await settle();
      click("聴く");
      expectLoading(host);
    } else if (action === "PageUp") {
      field().dispatchEvent(new KeyboardEvent("keydown", { key: action, bubbles: true }));
    } else window.dispatchEvent(new Event(action));
    window.dispatchEvent(new Event("scroll"));
    expect(scroll).toHaveBeenCalledOnce();
    await settle();
  });

test("読み込み通知がDOMから消えた後に琴と声の再生時刻を決める", async () => {
  const notices: (string | null | undefined)[] = [];
  const { host, click, seventeen, played } = mount({ now: () => {
    notices.push(host.querySelector(".ogura-loading")?.textContent);
    return 10;
  } });
  click("自動読み上げ");
  seventeen();
  expectLoading(host);
  await settle();
  expect(played()).toEqual([koto, tracks(17)[0]]);
  expect(notices).toEqual([""]);
});

test.each(["停止", "消音", "離脱"])("通知の消去直後に%sしたら準備済みの琴も声も予約しない", async action => {
  const { host, first, click, button, played, fetch } = mount();
  click("自動読み上げ");
  first();
  expectLoading(host);
  const line = host.querySelector(".ogura-loading")!;
  const observer = new MutationObserver(() => {
    if (line.textContent) return;
    observer.disconnect();
    if (action === "停止") button("停止")!.click();
    if (action === "消音") soundEngine.setEnabled(false);
    if (action === "離脱") window.dispatchEvent(new Event("pagehide"));
  });
  observer.observe(line, { childList: true, characterData: true, subtree: true });
  await settle();
  observer.disconnect();
  expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
  expect(played()).toEqual([]);
  expect(line.textContent).toBe("");
});

test("初期オフ。琴は一度だけ。聴く・停止のポインタ操作で入力やフォーカスを動かさない", async () => {
  const { host, button, click, pointer, first, type, field, requested, played, sources, resume } = mountWithClock();
  expect(button("自動読み上げ")!.getAttribute("aria-checked")).toBe("false");
  expect(requested()).toEqual([]);
  first();
  expectLoading(host);
  expect(button("聴く")).toBeDefined();
  expect(resume).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(field());
  type("ak");
  await settle();
  expect(host.textContent).not.toContain(loadingMessage);
  await act(async () => { await vi.advanceTimersByTimeAsync(1300); });
  expect(played()).toEqual([koto]);
  expect(sources[0].start).toHaveBeenCalledExactlyOnceWith(10, 0, 1.8);
  expect(sources[0].stop).not.toHaveBeenCalled();
  pointer("聴く", 1);
  expectLoading(host);
  expect(document.activeElement).toBe(field());
  expect(host.querySelector(".prompt-done")?.textContent).toBe("ak");
  await settle();
  expect(sources[0].stop).toHaveBeenCalledOnce();
  expect(played()).toEqual([koto, ...tracks(1).slice(0, 1)]);
  pointer("停止", 2);
  expect(document.activeElement).toBe(field());
  expect(host.querySelector(".prompt-done")?.textContent).toBe("ak");
  expect(sources[1].stop).toHaveBeenCalledOnce();
  type("inotano");
  expect(requested()).toEqual(played());
  act(() => button("聴く")!.focus());
  click("聴く");
  await settle();
  expect(document.activeElement).toBe(button("停止"));
  expect(played().at(-1)).toBe(tracks(1)[1]);
});

for (const auto of [false, true]) {
  const toggle = auto ? "停止" : "聴く";
  test.each(["一覧", "今日の一首", "第1番から始める"])(`%sの連打が「${toggle}」に重なっても開始時の音を変えない`, async start => {
    const { host, button, click, pointer, requested, fetch, played, sources, field } = slowOpening();
    if (auto) click("自動読み上げ");
    if (start === "第1番から始める") click("百首通し");
    pointer(start === "一覧" ? host.querySelector(".ogura-menu li button")! : start, 1);
    const voice = tracks(start === "今日の一首" ? todayPoem().number : 1)[0];
    const expected = auto ? [koto, voice] : [koto];
    for (const detail of [2, 3]) {
      await advance(40);
      pointer(toggle, detail);
      expect(requested()).toEqual(expected);
      expect(fetch.mock.calls.every(([, options]) => !options.signal.aborted)).toBe(true);
      expectLoading(host);
      expect(button(toggle)).toBeDefined();
      expect(document.activeElement).toBe(field());
    }
    expect(played()).toEqual([]);
    await advance(120);
    expect(played()).toEqual(expected);
    expect(sources[0].start).toHaveBeenCalledExactlyOnceWith(10.2, 0, 1.8);
    if (auto) expect(sources[1].start).toHaveBeenCalledExactlyOnceWith(10.2 + 1.15, 0, 2);
    expect(host.textContent).not.toContain(loadingMessage);
  });
}

test("自動で読み始めた句を同じボタンで停止し、2クリック目で聴き直せる", async () => {
  const { host, click, pointer, first, type, field, sources, played, button } = mountWithClock();
  click("自動読み上げ");
  first();
  type("ak");
  await advance(1300);
  const toggle = button("停止");
  pointer("停止", 1);
  expect(button("聴く")).toBe(toggle);
  pointer("聴く", 2);
  await settle();
  expect(played()).toEqual([koto, tracks(1)[0], tracks(1)[0]]);
  expect(sources[1].stop).toHaveBeenCalledOnce();
  expect(sources[2].start).toHaveBeenCalledExactlyOnceWith(11.3, 0, 2);
  expect(document.activeElement).toBe(field());
  expect(host.querySelector(".prompt-done")?.textContent).toBe("ak");
});

function pressReading(toggle: HTMLButtonElement, pointerType: "mouse" | "touch", detail = 1) {
  const target = toggle.querySelector("span")!;
  const options = { bubbles: true, cancelable: true };
  const mouse = (type: string) => target.dispatchEvent(new MouseEvent(type, { ...options, detail }));
  const point = (type: string, at: Element = target) =>
    at.dispatchEvent(new PointerEvent(type, { ...options, pointerType, pointerId: 1, isPrimary: true }));
  act(() => {
    point("pointerdown");
    if (pointerType === "mouse") expect(mouse("mousedown")).toBe(false);
  });
  return {
    cancel: () => act(() => { point("pointercancel"); }),
    outside: () => act(() => { point("pointerup", document.body); }),
    release: () => act(() => {
      point("pointerup");
      // Touch generates compatibility mouse events only after pointerup.
      if (pointerType === "touch") expect(mouse("mousedown")).toBe(false);
      mouse("mouseup");
      mouse("click");
    }),
  };
}

test.each(["mouse", "touch"] as const)("%s で停止を押したまま自然終了しても再生せず、次のクリックで聴き直せる", async device => {
  const { host, click, seventeen, type, field, button, end, played, requested } = mount();
  click("自動読み上げ");
  seventeen();
  type("ch");
  await settle();
  const toggle = button("停止")!;
  const press = pressReading(toggle, device);
  end();
  expect(button("聴く")).toBe(toggle);
  press.release();
  await settle();
  expect(requested()).toEqual([koto, tracks(17)[0]]);
  expect(played()).toEqual(requested());
  expect(document.activeElement).toBe(field());
  expect(host.querySelector(".prompt-done")?.textContent).toBe("ch");
  pressReading(toggle, device, 2).release();
  await settle();
  expect(played()).toEqual([koto, tracks(17)[0], tracks(17)[0]]);
});

test("停止を押したまま取得に失敗しても、次のタッチまで再試行しない", async () => {
  const { host, click, first, button, fetch, requested, played } = slowOpening();
  fetch.mockRejectedValueOnce(new Error());
  click("自動読み上げ");
  first();
  const toggle = button("停止")!;
  const press = pressReading(toggle, "touch");
  await settle();
  expectLoading(host);
  expect(button("聴く")).toBeDefined();
  press.release();
  expect(requested()).toEqual([koto, tracks(1)[0]]);
  expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中/);
  expect(button("聴く")).toBe(toggle);
  pressReading(toggle, "touch", 2).release();
  await advance(200);
  expect(requested()).toEqual([koto, tracks(1)[0], tracks(1)[0]]);
  expect(played()).toEqual([tracks(1)[0]]);
});

test("停止の押下中に声が404になり琴が鳴り始めても、離すと琴を止める", async () => {
  const { host, click, seventeen, button, fetch, sources, requested, played } = slowOpening(80);
  fetch.mockResolvedValueOnce({ ok: false, arrayBuffer: async () => "" });
  click("自動読み上げ");
  seventeen();
  const press = pressReading(button("停止")!, "mouse");
  await advance(80);
  expect(played()).toEqual([koto]);
  expect(sources[0].stop).not.toHaveBeenCalled();
  press.release();
  await settle();
  expect(sources[0].stop).toHaveBeenCalledOnce();
  expect(requested()).toEqual([koto, tracks(17)[0]]);
  expect(played()).toEqual([koto]);
  expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中/);
});

test.each(["聴く", "停止"])("出力保留中の「%s」を押したまま許可が下りても、押し始めの操作を保つ", async action => {
  const { host, click, seventeen, button, resume, field, requested, played } = slowOpening(6000);
  resume.mockImplementationOnce(() => delay(5300));
  click("自動読み上げ");
  seventeen();
  const stop = button("停止");
  await advance(5240);
  const target = button(action)!;
  const press = pressReading(target, "mouse");
  await advance(60);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expectLoading(host);
  expect(button("停止")).toBe(stop);
  expect.soft(button(action)).toBe(target);
  press.release();
  expect(button(action === "停止" ? "聴く" : "停止")).toBe(stop);
  expect(host.querySelectorAll("[data-listening]")).toHaveLength(1);
  expect(host.textContent?.includes(loadingMessage)).toBe(action === "聴く");
  expect(document.activeElement).toBe(field());
  await advance(700);
  expect(requested()).toEqual([koto, tracks(17)[0]]);
  expect(played()).toEqual(action === "聴く" ? requested() : []);
});

function readingKey(toggle: HTMLButtonElement, type: "keydown" | "keyup", key: string, repeat = false) {
  const event = new KeyboardEvent(type, {
    key, code: key === " " ? "Space" : key, repeat, bubbles: true, cancelable: true,
  });
  act(() => { toggle.dispatchEvent(event); });
  return !event.defaultPrevented;
}

async function retryWhileLoading() {
  const view = slowOpening();
  view.fetch.mockResolvedValueOnce({ ok: false, arrayBuffer: async () => "" });
  view.click("自動読み上げ");
  view.seventeen();
  await settle();
  return view;
}

test.each(["mouse", "touch", "Space"] as const)("再試行の「聴く」を%sで押したまま琴が届いても、声を一度だけ聴ける", async device => {
  const { host, button, field, requested, played } = await retryWhileLoading();
  const retry = button("聴く")!;
  const press = device === "Space" ? undefined : pressReading(retry, device);
  if (!press) {
    act(() => retry.focus());
    expect(readingKey(retry, "keydown", " ")).toBe(true);
  }
  await advance(200);
  expect(played()).toEqual([koto]);
  expect(button("聴く")).toBe(retry);
  if (press) press.release();
  else if (readingKey(retry, "keyup", " ")) act(() => retry.click());
  await settle();
  expect(requested()).toEqual([koto, tracks(17)[0], tracks(17)[0]]);
  expect(played()).toEqual([koto, tracks(17)[0]]);
  expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中/);
  expect(button("聴く")).toBeUndefined();
  if (press) expect(document.activeElement).toBe(field());
  else {
    const stop = button("停止")!;
    expect(document.activeElement).toBe(stop);
    expect(readingKey(stop, "keydown", "Tab")).toBe(true);
  }
});

test("停止でSpaceを押したまま自然終了しても再生せず、次のSpaceとEnterは使える", async () => {
  const { click, first, button, end, played } = mount();
  click("自動読み上げ");
  first();
  await settle();
  const toggle = button("停止")!;
  act(() => toggle.focus());
  // jsdom does not dispatch the native button click on Space release.
  const down = readingKey(toggle, "keydown", " ");
  end();
  readingKey(toggle, "keydown", " ", true);
  if (readingKey(toggle, "keyup", " ") && down) click("聴く");
  await settle();
  expect(played()).toEqual([koto, tracks(1)[0]]);
  expect(document.activeElement).toBe(toggle);
  if (readingKey(toggle, "keydown", " ") && readingKey(toggle, "keyup", " ")) click("聴く");
  await settle();
  expect(played()).toEqual([koto, tracks(1)[0], tracks(1)[0]]);
  if (readingKey(toggle, "keydown", "Enter")) click("停止");
  expect(button("聴く")).toBe(toggle);
});

const cancellations = ["pointercancel", "ボタン外で離す", "Tab", "開始の連打"];
function cancelReading(toggle: HTMLButtonElement, cancel: string, field: () => HTMLInputElement) {
  if (cancel === "Tab") {
    act(() => toggle.focus());
    readingKey(toggle, "keydown", " ");
    expect(readingKey(toggle, "keydown", "Tab")).toBe(true);
    act(() => field().focus());
  } else if (cancel === "pointercancel") pressReading(toggle, "touch").cancel();
  else if (cancel === "開始の連打") pressReading(toggle, "mouse", 2).release();
  else pressReading(toggle, "mouse").outside();
}

test.each(cancellations)("再試行の押下を%sで取り消すと、琴だけ鳴り、余分なボタンを残さない", async cancel => {
  const { host, button, field, requested, played, sources } = await retryWhileLoading();
  const primary = button("停止");
  cancelReading(button("聴く")!, cancel, field);
  await advance(200);
  expect(requested()).toEqual([koto, tracks(17)[0]]);
  expect(played()).toEqual([koto]);
  expect(sources[0].stop).not.toHaveBeenCalled();
  expect(button("聴く")).toBe(primary);
  expect(host.querySelectorAll("[data-listening]")).toHaveLength(1);
  expect(document.activeElement).toBe(field());
});

test.each(cancellations)("停止の押下を%sで取り消した後は通常のクリックで聴ける", async cancel => {
  const { click, seventeen, button, end, played, field } = mount();
  click("自動読み上げ");
  seventeen();
  await settle();
  const toggle = button("停止")!;
  cancelReading(toggle, cancel, field);
  expect(button("停止")).toBe(toggle);
  end();
  click("聴く");
  await settle();
  expect(played()).toEqual([koto, tracks(17)[0], tracks(17)[0]]);
  expect(document.activeElement).toBe(field());
});

test.each(["もう一度", "次へ"])("%s の2クリック目が停止に重なっても新しい句を止めない", async action => {
  const { click, pointer, first, complete, played, sources, field } = mount();
  click("自動読み上げ");
  if (action === "次へ") {
    click("百首通し");
    click("第1番から始める");
  } else first();
  await settle();
  complete(action === "次へ" ? "hundred" : "full");
  pointer(action, 1);
  pointer("停止", 2);
  await settle();
  expect(played()).toEqual([koto, tracks(1)[0], tracks(action === "次へ" ? 2 : 1)[0]]);
  expect(sources[2].stop).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(field());
});

test.each(voices)("$name は琴の1.15秒後に第一句。打鍵で次へ、完了と再挑戦で前の音を消す", async ({ name, prefix }) => {
  const { click, choose, first, type, field, sources, played, requested, end, destination } = mount();
  const verses = tracks(1, prefix);
  choose(name);
  click("自動読み上げ");
  first();
  await settle();
  expect(requested()).toEqual([koto, verses[0]]);
  expect(sources[0].start).toHaveBeenCalledExactlyOnceWith(10, 0, 1.8);
  expect(sources[1].start).toHaveBeenCalledWith(11.15, 0, 2);
  end();
  click("縦書き");
  type("!akinotan");
  expect(played()).toEqual([koto, verses[0]]);
  type("o");
  await settle();
  expect(played()).toEqual([koto, verses[0], verses[1]]);
  expect(sources[2].start).toHaveBeenCalledWith(10, 0, 2);
  const keys = createOguraTyping(start(ogura[0], "full")).engine.getDisplayState().remainingRomaji;
  type(keys.slice("akinotano".length));
  expect(field()).toBeNull();
  expect(sources[2].stop).toHaveBeenCalledOnce();
  expect(entry(loadProgress().progress, ogura[0], "full")?.status).toBe("helped");
  click("一首を聴く");
  await settle();
  expect(played().slice(3)).toEqual(verses);
  for (const source of sources) expect(source.connect).toHaveBeenCalledExactlyOnceWith(destination);
  const times = sources.slice(3).map(source => source.start.mock.calls[0][0]);
  for (const [i, delay] of [0.23, 0.23, 0.75, 0.23].entries()) expect(times[i + 1] - times[i] - 2).toBeCloseTo(delay);
  click("もう一度");
  await settle();
  for (const source of sources.slice(3, 8)) expect(source.stop).toHaveBeenCalledOnce();
  expect(played().slice(8)).toEqual([verses[0]]);
  click("停止");
  click("聴く");
  await settle();
  expect(requested()).toEqual([koto, verses[0], verses[1], ...verses, verses[0], verses[0]]);
  expect(played()).toEqual(requested());
});

for (const ms of [1000, 1300]) {
  test.each(["停止", "早打ち"])(`琴の開始から${ms}msで%sすると、琴と第一句の予約・再生が残らない`, async action => {
    const { click, first, type, played, sources } = mountWithClock();
    click("自動読み上げ");
    first();
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    type("!akinotan");
    await settle();
    const [firstVerse, secondVerse] = tracks(1);
    expect(played()).toEqual([koto, firstVerse]);
    for (const source of sources) expect(source.stop).not.toHaveBeenCalled();
    if (action === "停止") click("停止");
    else type("o");
    for (const source of sources) expect(source.stop).toHaveBeenCalledExactlyOnceWith();
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(played()).toEqual(action === "停止" ? [koto, firstVerse] : [koto, firstVerse, secondVerse]);
    if (action === "早打ち") expect(sources[2].start).toHaveBeenCalledExactlyOnceWith(10 + ms / 1000, 0, 2);
  });
}

test.each(voices)("$name を今日の一首と百首通しに適用し、次へで琴を繰り返さない", async ({ name, prefix }) => {
  const { click, choose, complete, played, requested } = mount();
  choose(name);
  click("自動読み上げ");
  click("今日の一首");
  expect(location.pathname).toBe(oguraPath + "/" + todayPoem().number);
  await settle();
  expect(played()).toEqual([koto, tracks(todayPoem().number, prefix)[0]]);
  click("練習を閉じる");
  click("百首通し");
  click("第1番から始める");
  expect(location.pathname).toBe(oguraAllPath);
  await settle();
  complete("hundred");
  click("次へ");
  await settle();
  expect(played().slice(2)).toEqual([koto, tracks(1, prefix)[0], tracks(2, prefix)[0]]);
  expect(requested()).toEqual(played());
});

const clues = voices.flatMap(voice => (["lower", "author", "kimari"] as const).map(mode => ({ ...voice, mode })));
test.each(clues)("$name $mode の手がかりは開示後も固定、完了後だけ一首、再挑戦で再び伏せる", async ({ name, prefix, mode }) => {
  const { host, button, click, choose, first, complete, played, requested, end } = mount();
  click("自動読み上げ");
  click(modes[mode]);
  choose(name);
  first();
  expectLoading(host);
  expect(host.innerHTML).not.toMatch(/\.mp3|次のキー|残り/);
  if (mode === "kimari") {
    expect(host.innerHTML).not.toMatch(/第1番|ogura-001|秋の田の|天智天皇|聴く|停止/);
  }
  await settle();
  expect(host.textContent).not.toContain(loadingMessage);
  expect(requested()).toEqual([koto]);
  expect(host.innerHTML).not.toMatch(/\.mp3|次のキー|残り/);
  if (mode !== "author") expect(host.innerHTML).not.toMatch(/わが衣手は|わがころもでは|wagakoromo/);
  if (mode !== "lower") expect(host.innerHTML).not.toMatch(/天智天皇|てんじてんのう|tenji/);
  if (mode === "kimari") expect(host.innerHTML).not.toMatch(/第1番|ogura-001|秋の田の/);
  const clue = tracks(1, prefix).slice(0, mode === "lower" ? 3 : mode === "author" ? 5 : 0);
  for (const reveal of [false, true]) {
    if (reveal) click("答えを見る");
    if (mode === "kimari") {
      expect(button("聴く")).toBeUndefined();
      expect(button("停止")).toBeUndefined();
    } else {
      click("聴く");
      await settle();
      expect(played().slice(-clue.length)).toEqual(clue);
      end();
    }
  }
  expect(requested()).toEqual([koto, ...clue, ...clue]);
  complete(mode);
  click("一首を聴く");
  await settle();
  expect(played().slice(-5)).toEqual(tracks(1, prefix));
  expect(requested()).toEqual(played());
  const before = requested();
  click("もう一度");
  await settle();
  expect(requested()).toEqual(before);
  expect(button("答えを見る")).toBeDefined();
  expect(!!button("聴く")).toBe(mode !== "kimari");
});

test("第100番の第五句だけ欠けていても第17番では琴と第一句が鳴る", async () => {
  const files = { ...urls };
  delete files[folder + "100_1_5.mp3"];
  const { host, click, requested, played } = mount({ files });
  click("自動読み上げ");
  click("次の10首");
  act(() => host.querySelectorAll<HTMLButtonElement>(".ogura-menu li button")[6].click());
  await settle();
  expect(requested()).toEqual([koto, "017_1_1.mp3"]);
  expect(played()).toEqual(requested());
});

test("琴しかなければ開始音だけを鳴らし、一覧・入力・結果に朗読操作を出さない", async () => {
  const { host, first, requested, played, complete } = mount({ files: {
    [folder + koto]: koto, [folder + "001_2_1.mp3"]: "other edition",
  } });
  expect(host.textContent).not.toMatch(/練習設定|自動読み上げ|読み上げの声/);
  first();
  expectLoading(host);
  await settle();
  expect(host.textContent).not.toContain(loadingMessage);
  expect(played()).toEqual([koto]);
  expect(host.textContent).not.toMatch(/聴く|停止/);
  complete("full");
  expect(host.textContent).not.toMatch(/聴く|停止/);
  expect(requested()).toEqual([koto]);
});

test("第二句だけの収録なら第一句の聴き直しも欠品を示し、次の句は自動で読める", async () => {
  const verse = tracks(1)[1];
  const { host, click, first, requested, played, type } = mount({ files: {
    [folder + verse]: verse, [folder + "001_2_1.mp3"]: "other edition",
  } });
  click("自動読み上げ");
  first();
  await settle();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("再生できませんでした。");
  click("聴く");
  await settle();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("再生できませんでした。");
  expect(requested()).toEqual([]);
  type("akinotano");
  await settle();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(requested()).toEqual([verse]);
  expect(played()).toEqual([verse]);
});

test("第五句が欠けても上三句は聴ける。結果の一首再生では欠品を知らせる", async () => {
  const files = { ...urls };
  delete files[folder + tracks(1)[4]];
  const { host, click, first, complete, requested, played, end } = mount({ files });
  click("下の句当て");
  first();
  await settle();
  click("聴く");
  await settle();
  expect(played()).toEqual([koto, ...tracks(1).slice(0, 3)]);
  end();
  complete("lower");
  click("一首を聴く");
  await settle();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("再生できませんでした。");
  expect(requested()).toEqual([koto, ...tracks(1).slice(0, 3)]);
});

test.each(["欠品", "取得失敗", "破損"])("第一句の%sでも琴を鳴らし、消音で止める", async reason => {
  const files = { ...urls };
  if (reason === "欠品") delete files[folder + tracks(1)[0]];
  const { host, click, first, fetch, decode, requested, played, sources, button } = mount({ files });
  if (reason === "取得失敗") {
    fetch.mockResolvedValueOnce({ ok: true, arrayBuffer: async () => koto }).mockRejectedValueOnce(new Error());
  }
  if (reason === "破損") decode.mockResolvedValueOnce({ url: koto, duration: 1.8 }).mockRejectedValueOnce(new Error());
  click("自動読み上げ");
  first();
  await settle();
  expect(requested()).toEqual(reason === "欠品" ? [koto] : [koto, tracks(1)[0]]);
  expect(played()).toEqual([koto]);
  expect(sources[0].start).toHaveBeenCalledExactlyOnceWith(10, 0, 1.8);
  expect(sources[0].stop).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain(loadingMessage);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("再生できませんでした。");
  expect(button("聴く")).toBeDefined();
  act(() => soundEngine.setEnabled(false));
  expect(sources[0].stop).toHaveBeenCalledOnce();
});

test.each(["取得失敗", "破損", "端末の拒否", "出力の保留"])("%s を表示し、手動で同じ句を再試行、記録は通常どおり", async reason => {
  const { first, button, click, host, type, field, fetch, decode, resume, played } = mount();
  vi.useFakeTimers();
  click("自動読み上げ");
  // Fail the opening independently, then test the voice's failure.
  fetch.mockRejectedValueOnce(new Error());
  if (reason === "取得失敗") fetch.mockResolvedValueOnce({ ok: false, arrayBuffer: async () => "" });
  if (reason === "破損") decode.mockRejectedValueOnce(new Error());
  if (reason === "端末の拒否") resume.mockRejectedValueOnce(new Error());
  if (reason === "出力の保留") resume.mockImplementationOnce(() => delay(5250));
  first();
  await settle();
  if (reason === "出力の保留") await advance(5000);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("再生できませんでした");
  expect(played()).toEqual([]);
  type("ak");
  click("聴く");
  await settle();
  if (reason === "出力の保留") await advance(250);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(played()).toEqual([tracks(1)[0]]);
  expect(button("停止")).toBeDefined();
  expect(document.activeElement).toBe(field());
  const keys = createOguraTyping(start(ogura[0], "full")).engine.getDisplayState().remainingRomaji;
  type(keys.slice(2));
  expect(entry(loadProgress().progress, ogura[0], "full")?.status).toBe("helped");
});

test.each(["取得失敗", "破損"])("琴の%sだけなら声をすぐ再生する", async reason => {
  const { click, first, fetch, decode, played, sources } = mountWithClock();
  if (reason === "取得失敗") fetch.mockRejectedValueOnce(new Error());
  else decode.mockRejectedValueOnce(new Error());
  click("自動読み上げ");
  first();
  await settle();
  expect(played()).toEqual([tracks(1)[0]]);
  expect(sources[0].start).toHaveBeenCalledWith(10, 0, 2);
});

test.each([false, true])("琴のGETに1.71秒かかっても同じ句なら一度鳴る（自動 %s）", async auto => {
  const { host, click, first, fetch, requested, played, sources, field } = mountWithClock();
  fetch.mockImplementationOnce(async url => {
    await delay(1710);
    return { ok: true, arrayBuffer: async () => url };
  });
  if (auto) click("自動読み上げ");
  first();
  expectLoading(host);
  expect(document.activeElement).toBe(field());
  await advance(1709);
  expect(played()).toEqual([]);
  expectLoading(host);
  expect(requested()).toEqual(auto ? [koto, tracks(1)[0]] : [koto]);
  await advance(1);
  expect(host.textContent).not.toContain(loadingMessage);
  expect(played()).toEqual(auto ? [koto, tracks(1)[0]] : [koto]);
  expect(sources[0].start).toHaveBeenCalledExactlyOnceWith(10 + 1.71, 0, 1.8);
  if (auto) expect(sources[1].start).toHaveBeenCalledExactlyOnceWith(10 + 1.71 + 1.15, 0, 2);
});

test.each(["声の取得", "声のデコード", "出力の再開"])("%sが5.25秒後に成功したら一度だけ読む", async reason => {
  const { host, button, click, first, fetch, decode, resume, played, sources } = mountWithClock();
  if (reason === "声の取得") fetch.mockImplementation(async url => {
    if (url !== koto) await delay(5250);
    return { ok: true, arrayBuffer: async () => url };
  });
  if (reason === "声のデコード") decode.mockImplementation(async url => {
    if (url !== koto) await delay(5250);
    return { url, duration: url === koto ? 1.8 : 2 };
  });
  const resuming = reason === "出力の再開";
  if (resuming) resume.mockImplementationOnce(() => delay(5250));
  click("自動読み上げ");
  first();
  expectLoading(host);
  await advance(4999);
  if (resuming) expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中です/);
  else expectLoading(host);
  expect(button("停止")).toBeDefined();
  await advance(1);
  expect(played()).toEqual([]);
  expect(host.textContent).toContain(resuming ? "再生できませんでした。" : loadingMessage);
  expect(button(resuming ? "聴く" : "停止")).toBeDefined();
  await advance(250);
  expect(played()).toEqual([koto, tracks(1)[0]]);
  expect(sources[0].start).toHaveBeenCalledExactlyOnceWith(15.25, 0, 1.8);
  expect(sources[1].start).toHaveBeenCalledExactlyOnceWith(15.25 + 1.15, 0, 2);
  expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中です/);
  expect(button("停止")).toBeDefined();
});

test.each(["琴", "第一句", "自動オフ"])("%sの準備中に打ち終えたら、まだ鳴っていない琴を一度だけ引き継ぐ", async slow => {
  const { host, click, first, type, field, decode, fetch, requested, played, sources } = mountWithClock();
  const [one, two] = tracks(1);
  const auto = slow !== "自動オフ";
  decode.mockImplementation(async url => {
    if (url === (slow === "第一句" ? one : koto)) await delay(6000);
    return { url, duration: url === koto ? 1.8 : 2 };
  });
  if (auto) click("自動読み上げ");
  first();
  await advance(1000);
  expect(played()).toEqual([]);
  type("akinotanok");
  expectLoading(host);
  expect(document.activeElement).toBe(field());
  expect(host.querySelector(".prompt-done")?.textContent).toBe("k");
  expect(requested()).toEqual(auto ? [koto, one, two] : [koto]);
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(false);
  if (auto) expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
  await advance(4999);
  const start = slow === "第一句" ? 11 : 16;
  if (slow === "第一句") expect(played()).toEqual([koto, two]);
  else {
    expectLoading(host);
    expect(played()).toEqual([]);
  }
  await advance(1);
  expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中/);
  expect(played()).toEqual(auto ? [koto, two] : [koto]);
  expect(sources[0].start).toHaveBeenCalledExactlyOnceWith(start, 0, 1.8);
  if (auto) expect(sources[1].start).toHaveBeenCalledExactlyOnceWith(start + 1.15, 0, 2);
});

test("前の句の失敗で今の読み込みを消さず、続けて打っても琴と今の句だけを鳴らす", async () => {
  const { host, click, first, type, decode, requested, played } = mountWithClock();
  const [one, two, three] = tracks(1);
  decode.mockImplementation(async url => {
    if (url === one) { await delay(100); throw new Error(); }
    if (url === two) await delay(200);
    return { url, duration: url === koto ? 1.8 : 2 };
  });
  click("自動読み上げ");
  first();
  await settle();
  type("akinotano");
  await advance(100);
  expectLoading(host);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(played()).toEqual([]);
  type("karionoiono");
  await advance(100);
  expect(requested()).toEqual([koto, one, two, three]);
  expect(played()).toEqual([koto, three]);
  expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中/);
});

test.each(["もう一度", "次へ"])("読み込み中に一首を打ち終えて%sに進むと、琴も声も持ち越さない", async action => {
  const { host, click, first, complete, decode, fetch, requested, played } = mountWithClock();
  decode.mockImplementationOnce(async url => {
    await delay(6000);
    return { url, duration: 1.8 };
  });
  click("自動読み上げ");
  if (action === "次へ") {
    click("百首通し");
    click("第1番から始める");
  } else first();
  await settle();
  expectLoading(host);
  complete(action === "次へ" ? "hundred" : "full");
  expect(host.textContent).not.toContain(loadingMessage);
  expect(fetch.mock.calls.every(([, options]) => options.signal.aborted)).toBe(true);
  click(action);
  expectLoading(host);
  await advance(6000);
  const next = tracks(action === "次へ" ? 2 : 1)[0];
  expect(requested()).toEqual([koto, tracks(1)[0], next]);
  expect(played()).toEqual([next]);
  expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中/);
});

test("自動オフで琴の取得中に第17番の「聴く」を押すと、琴から今の句へ一度ずつ再生する", async () => {
  const { host, seventeen, fetch, pointer, type, field, requested, played, sources } = slowOpening();
  seventeen();
  type("ch");
  expectLoading(host);
  pointer("聴く", 1);
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(false);
  await advance(199);
  expectLoading(host);
  expect(played()).toEqual([]);
  await advance(1);
  expect(requested()).toEqual([koto, tracks(17)[0]]);
  expect(played()).toEqual(requested());
  expect(sources[0].start).toHaveBeenCalledExactlyOnceWith(10.2, 0, 1.8);
  expect(sources[1].start).toHaveBeenCalledExactlyOnceWith(10.2 + 1.15, 0, 2);
  expect(host.textContent).not.toContain(loadingMessage);
  expect(document.activeElement).toBe(field());
  expect(host.querySelector(".prompt-done")?.textContent).toBe("ch");
});

test("一覧から開始後もキーボードで聴ける。明示的な停止と直後の聴き直しで元の琴と声は戻らない", async () => {
  const { host, seventeen, click, pointer, button, fetch, played, requested } = slowOpening();
  seventeen();
  act(() => button("聴く")!.focus());
  click("聴く");
  expect(document.activeElement).toBe(button("停止"));
  expectLoading(host);
  expect(fetch.mock.calls.map(([, { signal }]) => signal.aborted)).toEqual([false, false]);
  pointer("停止", 1);
  expect(fetch.mock.calls.map(([, { signal }]) => signal.aborted)).toEqual([true, true]);
  expect(host.textContent).not.toContain(loadingMessage);
  pointer("聴く", 2);
  await settle();
  expect(played()).toEqual([tracks(17)[0]]);
  await advance(200);
  expect(requested()).toEqual([koto, tracks(17)[0], tracks(17)[0]]);
  expect(played()).toEqual([tracks(17)[0]]);
  expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中/);
});

test.each(["琴", "声"])("自動オフで聴くを押し、%sの準備中に句を進めると前の声だけを取り消す", async slow => {
  const { host, seventeen, type, click, button, fetch, decode, requested, played } = slowOpening();
  const [one, two] = tracks(17);
  if (slow === "声") decode.mockImplementation(async url => {
    if (url === one) await delay(400);
    return { url, duration: url === koto ? 1.8 : 2 };
  });
  seventeen();
  click("聴く");
  await advance(slow === "琴" ? 100 : 300);
  expectLoading(host);
  expect(played()).toEqual([]);
  type("chihayaburu");
  expect(fetch.mock.calls.map(([, { signal }]) => signal.aborted)).toEqual([false, true]);
  expect(button("聴く")).toBeDefined();
  if (slow === "琴") expectLoading(host);
  await advance(300);
  expect(played()).toEqual([koto]);
  expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中/);
  click("聴く");
  await settle();
  expect(requested()).toEqual([koto, one, two]);
  expect(played()).toEqual([koto, two]);
});

test.each(["lower", "author"] as const)("%s の琴を待つ間に「聴く」を押したら手がかりだけを琴に続ける", async mode => {
  const { host, first, click, decode, requested, played, sources } = slowOpening();
  const clue = tracks(1).slice(0, mode === "lower" ? 3 : 5);
  decode.mockImplementation(async url => {
    if (url === clue[1]) await delay(300);
    return { url, duration: url === koto ? 1.8 : 2 };
  });
  click("自動読み上げ");
  click(modes[mode]);
  first();
  expect(requested()).toEqual([koto]);
  click("聴く");
  await advance(299);
  expectLoading(host);
  expect(played()).toEqual([]);
  expect(requested()).toEqual([koto, ...clue]);
  await advance(1);
  expect(played()).toEqual([koto, ...clue]);
  expect(sources[1].start).toHaveBeenCalledExactlyOnceWith(10.3 + 1.15, 0, 2);
  expect(host.textContent).not.toContain(loadingMessage);
});

test.each(["lower", "author", "result"] as const)("%s は全句のデコードを待ってから句順に予約する", async mode => {
  const { host, first, click, type, field, complete, decode, requested, played, sources } = mountWithClock();
  const verses = tracks(1).slice(0, mode === "lower" ? 3 : 5);
  if (mode !== "result") click(modes[mode]);
  first();
  await settle();
  if (mode === "result") complete("full");
  decode.mockImplementation(async url => {
    if (url === verses[1]) await delay(6000);
    return { url, duration: 2 };
  });
  click(mode === "result" ? "一首を聴く" : "聴く");
  await advance(5999);
  expectLoading(host);
  expect(played()).toEqual([koto]);
  expect(requested()).toEqual([koto, ...verses]);
  if (mode === "result") expect(host.querySelector('[role="status"]')?.textContent).toBe("手本使用");
  else {
    type(mode === "lower" ? "wa" : "te");
    expect(document.activeElement).toBe(field());
    expect(host.querySelector(".prompt-done")?.textContent).toBe(mode === "lower" ? "wa" : "te");
    expect(host.innerHTML).not.toMatch(/\.mp3|次のキー|残り/);
    expect(host.innerHTML).not.toMatch(mode === "lower" ? /わが衣手は|わがころもでは/ : /天智天皇|てんじてんのう/);
  }
  await advance(1);
  expect(host.textContent).not.toContain(loadingMessage);
  expect(played()).toEqual([koto, ...verses]);
  let at = 16;
  for (const [i, source] of sources.slice(1).entries()) {
    expect(source.start).toHaveBeenCalledExactlyOnceWith(at, 0, 2);
    at += 2;
    at += i === 2 ? 0.75 : 0.23;
  }
});

test("手がかりの一部が壊れていれば他の取得を中止し、再試行まで一部だけでも読まない", async () => {
  const { host, first, click, fetch, decode, played } = mountWithClock();
  click("下の句当て");
  first();
  await settle();
  decode.mockImplementationOnce(async url => { await delay(100); return { url, duration: 2 }; })
    .mockRejectedValueOnce(new Error());
  click("聴く");
  await settle();
  expect(host.textContent).not.toContain(loadingMessage);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("再生できませんでした。");
  expect(fetch.mock.calls.slice(1).every(([, options]) => options.signal.aborted)).toBe(true);
  expect(played()).toEqual([koto]);
  click("聴く");
  await advance(100);
  expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中/);
  expect(played()).toEqual([koto, ...tracks(1).slice(0, 3)]);
});

test.each(["出力の拒否", "再開後も出力停止", "第一句の取得失敗", "第一句の404"])("琴を待つ間に%sが分かったら、すぐに再試行できる", async reason => {
  const { host, seventeen, click, button, fetch, resume, played } = slowOpening();
  if (reason === "出力の拒否") resume.mockRejectedValueOnce(new Error());
  else if (reason === "再開後も出力停止") vi.spyOn(AudioContext.prototype, "resume").mockResolvedValueOnce(undefined);
  else if (reason === "第一句の取得失敗") fetch.mockRejectedValueOnce(new Error());
  else fetch.mockResolvedValueOnce({ ok: false, arrayBuffer: async () => "" });
  click("自動読み上げ");
  seventeen();
  await settle();
  const keepCue = reason === "第一句の404" || reason === "第一句の取得失敗";
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(!keepCue);
  if (keepCue) expectLoading(host);
  else expect(host.textContent).not.toContain(loadingMessage);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("再生できませんでした。");
  expect(button("聴く")).toBeDefined();
  expect(played()).toEqual([]);
  await advance(200);
  const cue = keepCue ? [koto] : [];
  expect(played()).toEqual(cue);
  expect(host.textContent).not.toContain(loadingMessage);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("再生できませんでした。");
  click("聴く");
  await settle();
  expect(played()).toEqual([...cue, tracks(17)[0]]);
  expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中/);
});

test("出力保留が5秒を超えても琴の取得中は通知を消さず、許可後も全音を待つ", async () => {
  const { host, seventeen, click, button, resume, played } = slowOpening(6000);
  resume.mockImplementationOnce(() => delay(5500));
  click("自動読み上げ");
  seventeen();
  await advance(4999);
  expectLoading(host);
  const line = host.querySelector(".ogura-loading")!;
  vi.spyOn(line.parentElement!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -8, 256, 76));
  window.dispatchEvent(new Event("scroll"));
  expect(line.hasAttribute("data-below")).toBe(true);
  await advance(1);
  expectLoading(host);
  expect(line.hasAttribute("data-below")).toBe(true);
  expect(button("聴く")).toBeDefined();
  expect(button("停止")).toBeDefined();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("再生できませんでした。");
  await advance(240);
  expectLoading(host);
  await advance(260);
  expectLoading(host);
  expect(host.querySelector(".ogura-loading")).toBe(line);
  expect(line.hasAttribute("data-below")).toBe(true);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(button("停止")).toBeDefined();
  expect(played()).toEqual([]);
  await advance(500);
  expect(played()).toEqual([koto, tracks(17)[0]]);
  expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中/);
});

test.each(["再試行", "停止", "離脱", "拒否"])("出力保留と読み込みが続く間の%sで古い声や通知を残さない", async action => {
  const { host, first, click, pointer, fetch, resume, played, requested } = slowOpening(6000);
  resume.mockImplementationOnce(async () => {
    await delay(5500);
    if (action === "拒否") throw new Error();
  });
  click("自動読み上げ");
  first();
  await advance(5240);
  expectLoading(host);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("再生できませんでした。");
  if (action === "再試行") pointer("聴く", 1);
  if (action === "停止") pointer("停止", 1);
  if (action === "離脱") click("練習を閉じる");
  await advance(260);
  expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
  const retry = action === "再試行";
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(!retry);
  if (retry) expectLoading(host);
  else expect(host.textContent).not.toContain(loadingMessage);
  expect(played()).toEqual([]);
  await advance(500);
  expect(requested()).toEqual([koto, tracks(1)[0], ...(retry ? [tracks(1)[0]] : [])]);
  expect(played()).toEqual(retry ? [koto, tracks(1)[0]] : []);
  expect(host.textContent).not.toContain(loadingMessage);
  expect(host.textContent?.includes("再生できませんでした。")).toBe(action === "拒否");
});

test("待機中に手がかりの一部が壊れたら声の取得をすべて止め、再試行しても琴は一度だけ", async () => {
  const { host, first, click, fetch, requested, played } = slowOpening();
  fetch.mockRejectedValueOnce(new Error()).mockImplementationOnce(() => new Promise(() => {}));
  click("下の句当て");
  first();
  click("聴く");
  await settle();
  expectLoading(host);
  expect(fetch.mock.calls.map(([, { signal }]) => signal.aborted)).toEqual([false, true, true, true]);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("再生できませんでした。");
  click("聴く");
  await advance(199);
  expectLoading(host);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(played()).toEqual([]);
  await advance(1);
  const clue = tracks(1).slice(0, 3);
  expect(requested()).toEqual([koto, ...clue, ...clue]);
  expect(played()).toEqual([koto, ...clue]);
  expect(host.textContent).not.toContain(loadingMessage);
});

test.each(["成功", "失敗"])("停止して同じ句を聴き直した後に元のデコードが%sしても声と表示を変えない", async outcome => {
  const { host, click, pointer, first, decode, sources, played, button } = mountWithClock();
  decode.mockResolvedValueOnce({ url: koto, duration: 1.8 }).mockImplementationOnce(async url => {
    await delay(5250);
    if (outcome === "失敗") throw new Error();
    return { url, duration: 2 };
  });
  click("自動読み上げ");
  first();
  await advance(5000);
  expectLoading(host);
  expect(played()).toEqual([]);
  pointer("停止", 1);
  expect(host.textContent).not.toContain(loadingMessage);
  pointer("聴く", 2);
  expectLoading(host);
  await settle();
  expect(sources[0].start).toHaveBeenCalledExactlyOnceWith(15, 0, 2);
  await advance(250);
  expect(played()).toEqual([tracks(1)[0]]);
  expect(sources[0].stop).not.toHaveBeenCalled();
  expect(button("停止")).toBeDefined();
  expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中です/);
});

test.each(["聴き直し", "消音", "非表示", "離脱", "停止"])("琴の読み込み中の%sで以前の琴と声は鳴らない", async action => {
  const { host, button, click, pointer, first, fetch, requested, played, type } = mountWithClock();
  fetch.mockImplementationOnce(async url => {
    await delay(6000);
    return { ok: true, arrayBuffer: async () => url };
  });
  click("自動読み上げ");
  first();
  await advance(5000);
  expectLoading(host);
  expect(button("停止")).toBeDefined();
  type("ak");
  if (action === "聴き直し" || action === "停止") pointer("停止", 1);
  if (action === "聴き直し") pointer("聴く", 2);
  if (action === "消音") act(() => { soundEngine.setEnabled(false); soundEngine.setEnabled(true); });
  if (action === "非表示") act(() => {
    const hidden = vi.spyOn(document, "hidden", "get");
    for (const value of [true, false]) {
      hidden.mockReturnValue(value);
      document.dispatchEvent(new Event("visibilitychange"));
    }
  });
  if (action === "離脱") click("練習を閉じる");
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
  if (action !== "聴き直し") expect(host.textContent).not.toContain(loadingMessage);
  await advance(6000);
  const expected = action === "聴き直し" ? [tracks(1)[0]] : [];
  expect(requested()).toEqual([koto, tracks(1)[0], ...expected]);
  expect(played()).toEqual(expected);
  expect(host.textContent).not.toMatch(/再生できませんでした|読み込み中です/);
  if (action !== "離脱") expect(button(expected.length ? "停止" : "聴く")).toBeDefined();
});

test("開き直した同じ歌で、古い琴の失敗と前の句のデコード完了を無視する", async () => {
  const { click, first, type, button, fetch, decode, played, sources } = mount();
  let rejectOld!: () => void;
  fetch.mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = () => reject(new Error()); }));
  first();
  click("練習を閉じる");
  click("自動読み上げ");
  first();
  await settle();
  rejectOld();
  await settle();
  expect(played()).toEqual([koto, tracks(1)[0]]);
  expect(sources[1].stop).not.toHaveBeenCalled();
  let finish!: () => void;
  decode.mockImplementationOnce(url => new Promise(resolve => { finish = () => resolve({ url, duration: 2 }); }));
  type("akinotano");
  await settle();
  expect(sources[1].stop).toHaveBeenCalledOnce();
  type("karionoiono");
  await settle();
  finish();
  await settle();
  expect(played()).toEqual([koto, tracks(1)[0], tracks(1)[2]]);
  expect(button("停止")).toBeDefined();
});

test.each(["消音", "非表示", "離脱", "手動停止"])("%s で予約と取得を破棄し、戻っても再開しない", async reason => {
  const { first, click, type, played, sources, button, fetch, decode } = mount();
  const hidden = vi.spyOn(document, "hidden", "get");
  function interrupt() {
    act(() => {
      if (reason === "消音") soundEngine.setEnabled(false);
      if (reason === "非表示") {
        hidden.mockReturnValue(true);
        document.dispatchEvent(new Event("visibilitychange"));
      }
      if (reason === "離脱") window.dispatchEvent(new Event("pagehide"));
    });
    if (reason === "手動停止") click("停止");
    if (reason === "消音") expect(button("聴く")?.disabled).toBe(true);
    act(() => {
      if (reason === "消音") soundEngine.setEnabled(true);
      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pageshow"));
    });
  }
  click("自動読み上げ");
  first();
  await settle();
  const lateEnd = sources[1].onended!;
  interrupt();
  for (const source of sources) expect(source.stop).toHaveBeenCalledOnce();
  let finish!: () => void;
  fetch.mockImplementationOnce(url => new Promise(resolve => {
    finish = () => resolve({ ok: true, arrayBuffer: async () => url });
  }));
  type("akinotano");
  expect(button("停止")).toBeDefined();
  act(() => lateEnd());
  expect(button("停止")).toBeDefined();
  interrupt();
  expect(fetch.mock.calls.at(-1)![1].signal.aborted).toBe(true);
  finish();
  await settle();
  expect(played()).toEqual([koto, tracks(1)[0]]);
  expect(button("聴く")).toBeDefined();
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(decode).toHaveBeenCalledTimes(2);
});

test.each(voices)("共通音オフで $name を選んでも琴も声も取得しない。解除後は次の句から", async ({ name, prefix }) => {
  const { first, click, choose, type, requested, played, resume } = mount();
  act(() => soundEngine.setEnabled(false));
  click("自動読み上げ");
  choose(name);
  expect(soundEngine.isEnabled()).toBe(false);
  first();
  type("akinotano");
  act(() => soundEngine.setEnabled(true));
  await settle();
  expect(resume).not.toHaveBeenCalled();
  expect(requested()).toEqual([]);
  type("karionoiono");
  await settle();
  expect(played()).toEqual([tracks(1, prefix)[2]]);
});

test("ページを離れてから出力が有効になっても声を出さず、予約も残らない", async () => {
  const { first, click, leave, resume, close, played, fetch } = mount();
  vi.useFakeTimers();
  let ready!: () => void;
  resume.mockImplementationOnce(() => new Promise(resolve => { ready = resolve; }));
  click("自動読み上げ");
  first();
  await settle();
  leave();
  expect(close).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
  ready();
  await vi.advanceTimersByTimeAsync(6000);
  expect(played()).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("音声出力が失われても最後の正打と進捗保存を妨げない", async () => {
  const { first, click, sources, complete, host } = mount();
  click("自動読み上げ");
  first();
  await settle();
  sources[1].stop.mockImplementation(() => { throw new Error(); });
  complete("full");
  expect(sources[1].disconnect).toHaveBeenCalledOnce();
  expect(host.querySelector('[role="status"]')?.textContent).toBe("手本使用");
  expect(entry(loadProgress().progress, ogura[0], "full")?.status).toBe("helped");
});
