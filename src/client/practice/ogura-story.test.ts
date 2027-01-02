// @vitest-environment jsdom
// 教材部分は data/classics/ogura-story-17/choices.json の表示に従い CC BY-SA 4.0。
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import choices from "../../../data/classics/ogura-story-17/choices.json";
import manuscript from "../../../data/classics/ogura-story-17/manuscript.json";
import scenes from "../../../data/classics/ogura-story-17/scenes.json";
import { ogura } from "../../shared/ogura";
import { JapaneseTypingEngine } from "../../shared/typing-engine";
import { usePersonalMethod } from "../components/PracticeMethod";
import { amounts, createStoryReader, firstVerse, segments } from "./ogura-story";
import OguraStory from "./OguraStory";

const verses = [38, 39, 40, 41, 42];
const short = [2, 3, 14, 16, 19, 21, 29, 31, 33, ...verses];
const normal = [2, 3, 6, 7, 8, 9, 12, 13, 14, 16, 19, 21, 23, 25, 27, 29, 31, 33, 35, ...verses];
const all = Array.from({ length: 42 }, (_, i) => i + 1);
const breaks = [5, 22, 30, 34, 37];
const guides = manuscript.segments.map(s => new JapaneseTypingEngine(s.reading).getDisplayState().remainingRomaji);

it("全42区間のうち末尾は教材版1の第17番の五句。指定した17区間は本文と読みを一字も変えずに区切る", () => {
  expect(segments).toHaveLength(42);
  expect(firstVerse).toBe(37);
  const poem = ogura.find(item => item.number === 17)!;
  expect(poem).toMatchObject({ id: "ogura-017", revision: 1, author: choices.author });
  expect(segments.slice(firstVerse).map(({ display, reading }) => ({ text: display, reading }))).toEqual(poem.segments);
  expect(manuscript.references).toHaveLength(6);
  expect(choices.notes).toHaveLength(6);
  expect(choices.credit).toMatch(/Wikisource 投稿者.*第17番.*教材版1.*CC BY-SA 4.0.*無保証.*MIT/);
  expect(choices.phrases.map(p => p.number)).toEqual([1, 4, 5, 11, 15, 17, 18, 20, 22, 23, 24, 26, 28, 30, 34, 36, 37]);
  for (const { number, displayPhrases, readingPhrases } of choices.phrases) {
    const line = segments[number - 1];
    expect(displayPhrases.join("")).toBe(line.display);
    expect(readingPhrases.join("")).toBe(line.reading);
    expect([...displayPhrases, ...readingPhrases].every(part => part.length > 0)).toBe(true);
  }
  expect(segments[31]).toMatchObject({ display: "十枚。百枚。", phrases: undefined });
});

it("採用された6場面は初めの一コマと、確定するかな・句読点の数が一致する", () => {
  expect(scenes.map(s => [s.from, s.to, s.src, s.frames])).toEqual([
    [16, 18, "oke.webp", 12], [19, 20, "hitotsu.webp", 8], [21, 22, "futatsu.webp", 11],
    [29, 30, "fold-1.webp", 10], [31, 32, "fold-2.webp", 8], [33, 35, "fold-3.webp", 8],
  ]);
  for (const scene of scenes) {
    expect(scene.frames).toBe(segments[scene.from - 1].reading.length + 1);
    for (const { roles } of amounts) expect(roles[scene.from - 1]).toBe("t");
  }
});

it("動きの軽減を途中で切り替えたときも、新しいかなの確定まで絵を保つ", () => {
  const reader = createStoryReader();
  for (let i = 0; i < 16; i++) {
    const { guide } = reader.page;
    if (guide) for (const key of guide.remainingRomaji) reader.input(key, false);
    else reader.advance(amounts[0]);
    expect(reader.page.index).toBe(i);
  }
  for (const [key, reduced, frame] of [
    ["y", false, 0], ["a", false, 1], ["m", true, 1], ["a", true, 1],
    ["w", false, 1], ["x", false, 1], ["o", false, 3],
  ] as const) expect(reader.input(key, reduced).frame).toBe(frame);
  for (const key of "hutatu,dobun") expect(reader.input(key, false).frame).toBeLessThan(11);
  expect(reader.page.guide?.remainingRomaji).toBe(".");
  expect(reader.input(".", true)).toMatchObject({ index: 16, frame: 11 });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function StoryWithPersonalMethod() {
  const choice = usePersonalMethod();
  return choice && createElement(OguraStory, { choice });
}

function mount(reduced = false, method: "roman" | "kana" | "personal" = "roman") {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  const save = vi.spyOn(Storage.prototype, "setItem");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const story = method === "personal" ? createElement(StoryWithPersonalMethod)
    : createElement(OguraStory, { choice: { method, select: vi.fn() } });
  act(() => root.render(createElement(StrictMode, null, story)));
  const find = (selector: string) => host.querySelector<HTMLElement>(selector);
  const texts = (selector: string) => Array.from(host.querySelectorAll(selector), el => el.textContent);
  const click = (selector: string) => act(() => find(selector)!.click());
  function press(key: string, options: KeyboardEventInit = {}) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
    act(() => { document.activeElement!.dispatchEvent(event); });
    return event.defaultPrevented;
  }
  function type(keys: string) {
    act(() => {
      for (const key of keys) document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  }
  function cleanup() {
    act(() => root.unmount());
    host.remove();
  }
  return { host, find, texts, click, press, type, save, send, cleanup };
}

it("表紙で6枚だけ先に読み込み、物語を開き直すと横書きのふつうに戻る", ({ onTestFinished }) => {
  const sources = vi.spyOn(HTMLImageElement.prototype, "src", "set");
  const first = mount();
  try {
    expect(first.find("img")).toBeNull();
    expect(sources.mock.calls.map(([src]) => src.split("/").at(-1)?.split("?")[0]))
      .toEqual(scenes.map(scene => scene.src));
    first.click('input[value="全文"]');
    first.click("header button");
    first.click(".btn-keycap");
    first.type("yubi");
    expect(first.find(".story-romaji span")?.textContent).toBe("yubi");
    expect(first.find("article")?.dataset.vertical).toBe("true");
  } finally {
    first.cleanup();
  }
  const next = mount();
  onTestFinished(next.cleanup);
  expect(next.find("article")?.dataset.vertical).toBe("false");
  expect(next.find("h1")?.textContent).toBe("二本の指");
  expect(next.find("input:checked")?.getAttribute("value")).toBe("ふつう");
  expect(next.find(".story-guide")).toBeNull();
});

function registerCommentary(state: string) {
  const entry = {
    id: "ogura-017", number: 17, poemRevision: 1, revision: 4,
    title: "架空の鑑賞", translation: "架空の訳", commentary: ["鑑賞例"], background: ["背景例"],
    words: [{ term: "語", meaning: "語釈例" }], references: [{ title: "架空の文献", locator: "一頁" }],
    poemSource: { title: "架空の底本", locator: "二頁" },
  };
  if (state !== "未登録") vi.stubGlobal("__OGURA_COMMENTARY__", { "ogura-017": state === "読取不可" ? null : entry });
}

function restoreFromCache(repeat = false) {
  act(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    if (repeat) window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
}

it.for(["全項目を開く", "開かない", "未登録", "読取不可"])("読了後の履歴キャッシュ復帰は有効な解説があるときだけ表紙へ（%s）", (scenario, { onTestFinished }) => {
  const valid = scenario === "全項目を開く" || scenario === "開かない";
  registerCommentary(valid ? "登録済み" : scenario);
  // 入力方式を先に設定し、親が最初の pageshow 内で同期更新する経路を通す。
  sessionStorage.setItem("dakenbu_training_method_v1", "roman");
  onTestFinished(() => sessionStorage.removeItem("dakenbu_training_method_v1"));
  const { host, find, click, type, save, send, cleanup } = mount(false, "personal");
  onTestFinished(cleanup);
  click('input[value="短め"]');
  click("header button");
  function read() {
    click(".btn-keycap");
    for (const [i, keys] of guides.entries()) {
      if (short.includes(i + 1)) type(keys);
      else click(".btn-keycap");
      if (i + 1 === 41) click(".btn-keycap");
    }
    expect(find(".btn-keycap")?.textContent).toBe("表紙に戻る");
  }
  read();
  if (scenario !== "開かない") {
    act(() => host.querySelectorAll("summary").forEach(summary => summary.click()));
  }
  act(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false })); });
  expect(host.querySelectorAll("details[open]")).toHaveLength(scenario === "開かない" ? 0 : valid ? 6 : 2);
  expect(find(".btn-keycap")?.textContent).toBe("表紙に戻る");
  restoreFromCache();
  if (valid) {
    expect(find(".ogura-commentary")).toBeNull();
    expect(find("details, .story-author")).toBeNull();
    expect(find(".btn-keycap")?.textContent).toBe("始める");
    expect(find("article")?.dataset.vertical).toBe("true");
    expect(find("input:checked")?.getAttribute("value")).toBe("短め");
    read();
    expect(host.querySelectorAll(".ogura-commentary details")).toHaveLength(4);
    expect(find("details[open]")).toBeNull();
    restoreFromCache(true);
    expect(find(".btn-keycap")?.textContent).toBe("始める");
  } else {
    expect(find(".btn-keycap")?.textContent).toBe("表紙に戻る");
    expect(host.querySelectorAll("details[open]")).toHaveLength(2);
    if (scenario === "読取不可") expect(host.textContent).toContain("第17番の解説を表示できません");
    else expect(find(".ogura-commentary")).toBeNull();
  }
  expect(save).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it.for([
  { name: "短め", rows: short, count: 99, keys: 181, reduced: false, state: "未登録" },
  { name: "短め", rows: short, count: 99, keys: 181, reduced: false, state: "登録済み" },
  { name: "ふつう", rows: normal, count: 171, keys: 308, reduced: true, state: "読取不可" },
  { name: "ふつう", rows: normal, count: 171, keys: 308, reduced: true, state: "登録済み" },
  { name: "全文", rows: all, count: 549, keys: 962, reduced: false, state: "登録済み" },
])("$name（解説$state）でも順序・改行・挿絵・第四句後の間を保ち、歌と出典を見て表紙に戻れる", ({ name, rows, count, keys, reduced, state }, { onTestFinished }) => {
  registerCommentary(state);
  const { host, find, texts, click, press, type, send, save, cleanup } = mount(reduced);
  onTestFinished(cleanup);
  expect(find("h1")?.textContent).toBe("二本の指");
  expect(host.textContent).toContain("物語で学ぶ百人一首　第17番");
  expect(host.textContent).not.toContain(segments[0].display);
  expect(texts("label")).toEqual(["短め 99字", "ふつう 171字", "全文 549字"]);
  expect(find("input:checked")?.getAttribute("value")).toBe("ふつう");
  const selected = amounts.find(a => a.name === name)!;
  const advanceKey = name === "短め" ? " " : "Enter";
  expect(selected.roles).toMatch(/^[rt]{37}v{5}$/);
  expect(selected.count).toBe(count);
  expect(rows.reduce((sum, n) => sum + guides[n - 1].length, 0)).toBe(keys);
  click('input[value="' + name + '"]');
  click(".btn-keycap");
  for (const [i, segment] of manuscript.segments.entries()) {
    const number = i + 1;
    const typing = rows.includes(number);
    const phrases = choices.phrases.find(p => p.number === number);
    expect(find("fieldset, details, .story-author, .ogura-commentary")).toBeNull();
    expect(find("article p:last-child")?.textContent, String(number)).toBe(segment.display);
    if (i < firstVerse) {
      expect(texts("article p")).toEqual(manuscript.segments.slice(Math.max(0, i - 1), i + 1).map(s => s.display));
      expect(texts("article p:last-child span")).toEqual(phrases?.displayPhrases ?? []);
      expect(host.querySelectorAll("article p:last-child br")).toHaveLength(breaks.includes(number) ? 1 : 0);
      expect(find(".story-previous br, .story-reading br")).toBeNull();
    } else {
      expect(texts("article p")).toEqual(segments.slice(firstVerse, i + 1).map(s => s.display));
      expect(find(".story-current")?.textContent).toBe(segment.display);
    }
    const scene = scenes.find(cue => cue.from <= number && number <= cue.to);
    const image = find("img");
    if (scene) {
      expect(image?.getAttribute("src")).toContain(scene.src);
      expect(image?.style.objectPosition).toBe(number === scene.from ? "0% 50%" : "100% 50%");
    } else expect(image).toBeNull();
    if (typing) {
      expect(find(".btn-keycap")).toBeNull();
      expect(find(".story-reading")?.textContent).toBe(segment.reading);
      expect(texts(".story-reading span")).toEqual(phrases?.readingPhrases ?? []);
      expect(find(".story-romaji")?.textContent).toBe(guides[i]);
      const input = number === 29 ? "hitoori,hiracu." : guides[i];
      type(input.slice(0, -1));
      if (number === 38) restoreFromCache();
      expect(find("mark")?.textContent).toBe(input.at(-1));
      if (scene?.from === number) {
        expect(image?.style.objectPosition === "0% 50%").toBe(reduced);
        expect(image?.style.objectPosition).not.toBe("100% 50%");
      } else if (image) expect(image.style.objectPosition).toBe("100% 50%");
      press(input.at(-1)!);
      if (scene?.from === number) {
        expect(find("img")).toBe(image);
        expect(image?.style.objectPosition).toBe("100% 50%");
      }
    } else {
      expect(find(".story-guide")).toBeNull();
      expect(find(".btn-keycap")?.textContent).toBe("次へ");
      expect(press(advanceKey)).toBe(true);
    }
    if (number === 41) {
      restoreFromCache();
      type("mizukukurutoha");
      expect(find(".btn-keycap")?.textContent).toBe("最後の句へ");
      expect(texts("article p")).toHaveLength(4);
      expect(find(".story-current, .story-guide, details")).toBeNull();
      expect(host.innerHTML).not.toMatch(/水くくるとは|みずくくるとは|mizukukurutoha|在原業平/);
      press("Enter", { repeat: true });
      press(" ", { repeat: true });
      expect(texts("article p")).toHaveLength(4);
      if (reduced) click(".btn-keycap");
      else expect(press(advanceKey)).toBe(true);
    }
  }
  expect(texts("article p")).toEqual([...segments.slice(-5).map(s => s.display), "作者　" + choices.author]);
  expect(find(".story-guide, .story-current")).toBeNull();
  expect(texts("footer > details > summary")).toEqual(["歌のあとで", "出典・利用条件"]);
  if (state === "登録済み") {
    expect(texts(".ogura-commentary summary")).toEqual(["歌の解説", "言葉の解説", "歌の背景", "現代語訳と鑑賞の参考文献"]);
    expect(find("footer > details + .ogura-commentary + details")).not.toBeNull();
    expect(find(".ogura-commentary")?.textContent).toContain("架空の鑑賞現代語訳架空の訳鑑賞鑑賞例");
    click(".ogura-commentary summary");
    expect(find("footer > details[open]")).toBeNull();
    expect(find(".ogura-commentary details[open]")).not.toBeNull();
    click(".ogura-commentary summary");
  } else if (state === "読取不可") expect(host.textContent).toContain("第17番の解説を表示できません");
  else expect(find(".ogura-commentary")).toBeNull();
  expect(find("details[open]")).toBeNull();
  expect(press(" ")).toBe(false);
  expect(press(" ", { repeat: true })).toBe(false);
  expect(press("Enter")).toBe(false);
  find("summary")!.focus();
  expect(press("Enter")).toBe(false);
  expect(press(" ")).toBe(false);
  click("summary");
  expect(host.querySelectorAll("details[open]")).toHaveLength(1);
  expect(texts("footer > details:first-of-type p")).toEqual(choices.notes);
  expect(find("footer > details:last-of-type p")?.textContent).toBe(choices.credit);
  expect(Array.from(host.querySelectorAll("details p a"), a => a.getAttribute("href"))).toEqual([
    "https://ja.wikisource.org/w/index.php?oldid=240235",
    "https://ja.wikisource.org/w/index.php?title=小倉百人一首&action=history",
    "https://creativecommons.org/licenses/by-sa/4.0/deed.ja",
  ]);
  for (const [i, ref] of manuscript.references.entries()) {
    const li = host.querySelectorAll("footer > details li")[i];
    expect(li.querySelector("a")?.getAttribute("href")).toBe(ref.url);
    for (const part of [ref.title, ref.citation, ref.locator]) expect(li.textContent).toContain(part);
  }
  press("Enter");
  expect(find(".btn-keycap")?.textContent).toBe("表紙に戻る");
  click(".btn-keycap");
  expect(find("h1")?.textContent).toBe("二本の指");
  expect(find("input:checked")?.getAttribute("value")).toBe(name);
  expect(find("article p, img, .story-guide, details")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("かな入力のままではスペースでも Enter でも始めない", ({ onTestFinished }) => {
  const { find, press, cleanup } = mount(false, "kana");
  onTestFinished(cleanup);
  expect(find(".btn-keycap:disabled")).not.toBeNull();
  expect(press(" ")).toBe(false);
  expect(press("Enter")).toBe(false);
  expect(find("h1")).not.toBeNull();
});

it("開始ボタンが画面外ならスクロールを保ち、スペースで一つずつ進み、打つところでは誤打にしない", ({ onTestFinished }) => {
  const { find, press, cleanup } = mount();
  onTestFinished(cleanup);
  const bounds = vi.spyOn(find(".btn-keycap")!, "getBoundingClientRect");
  for (const top of [-50, window.innerHeight, window.innerHeight - 10]) {
    bounds.mockReturnValue(new DOMRect(0, top, 144, 44));
    expect(press(" ")).toBe(false);
    expect(press("Enter")).toBe(false);
    expect(find("h1")).not.toBeNull();
  }
  bounds.mockReturnValue(new DOMRect(0, 50, 144, 44));
  expect(press(" ")).toBe(true);
  expect(press(" ", { repeat: true })).toBe(true);
  expect(find("article")?.textContent).toBe(segments[0].display);
  expect(press(" ")).toBe(true);
  expect(press(" ", { repeat: true })).toBe(true);
  expect(press(" ")).toBe(true);
  expect(find(".story-reading")?.textContent).toBe(segments[1].reading);
  expect(find(".story-romaji span")?.textContent).toBe("");
  expect(find('[role="status"]')?.textContent).toBe("");
});

it("修飾付き・長押しの Enter とスペースは縦横切替では取り消さず、進行ボタンでだけ抑える", () => {
  const { find, press, cleanup } = mount();
  try {
    for (const [selector, prevented] of [["header button", false], [".btn-keycap", true]] as const) {
      find(selector)!.focus();
      for (const options of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { repeat: true }]) {
        expect(press("Enter", options)).toBe(prevented);
        expect(press(" ", options)).toBe(prevented);
      }
      expect(find("h1")).not.toBeNull();
    }
  } finally {
    cleanup();
  }
});

it("操作部品と別の入力欄のキーを奪わず、誤打・長押し・修飾・IME・縦横切替で先に進まない", () => {
  const { find, click, press, type, cleanup } = mount();
  const outside = document.body.appendChild(document.createElement("input"));
  const ignored = [{ repeat: true }, { isComposing: true }, { keyCode: 229 }, { altKey: true },
    { ctrlKey: true }, { metaKey: true }, { shiftKey: true }];
  try {
    for (const selector of ["input", "header a", "header button", ".btn-keycap"]) {
      find(selector)!.focus();
      expect(press("Enter")).toBe(false);
      expect(press(" ")).toBe(false);
      expect(find("h1")).not.toBeNull();
    }
    expect(press("Enter", { repeat: true })).toBe(true);
    find(".ogura-story")!.focus();
    for (const options of ignored) {
      press("Enter", options);
      press(" ", options);
    }
    expect(find("h1")).not.toBeNull();
    press("Enter");
    press("Enter", { repeat: true });
    expect(find("article")?.textContent).toBe(segments[0].display);
    press("Enter");
    expect(press("Enter")).toBe(false);
    for (const options of ignored) press("o", options);
    for (const control of [outside, find("header a")!, find("header button")!]) {
      control.focus();
      expect(press("o")).toBe(false);
    }
    click("header button");
    expect(find("article")?.dataset.vertical).toBe("true");
    expect(find(".story-romaji span")?.textContent).toBe("");
    type("oyx");
    expect(find('[role="status"]')?.textContent).toBe("もう一度");
    click("header button");
    expect(find("article")?.dataset.vertical).toBe("false");
    expect(find(".story-romaji span")?.textContent).toBe("oy");
    expect(find("mark")?.textContent).toBe("a");
    expect(find('[role="status"]')?.textContent).toBe("もう一度");
    type("ayubito,hitosasiyubi.");
    expect(find("article p:last-child")?.textContent).toBe(segments[3].display);
    expect(find(".btn-keycap")?.textContent).toBe("次へ");
  } finally {
    outside.remove();
    cleanup();
  }
  expect(press("Enter")).toBe(false);
  expect(press(" ")).toBe(false);
});

it("挿絵は確定かなで進み、切替や誤打では静止する。読み込みに失敗しても次の場面を打てる", ({ onTestFinished }) => {
  const { find, click, type, press, cleanup } = mount();
  onTestFinished(cleanup);
  click('input[value="短め"]');
  click(".btn-keycap");
  for (let n = 1; n < 16; n++) {
    if (short.includes(n)) type(guides[n - 1]);
    else press("Enter");
  }
  const image = find("img")!;
  const position = () => parseFloat(image.style.objectPosition);
  expect(position()).toBe(0);
  type("yamawoh");
  expect(position()).toBeCloseTo(300 / 11);
  press("u", { repeat: true });
  press("x");
  click("header button");
  expect(find("img")).toBe(image);
  expect(position()).toBeCloseTo(300 / 11);
  type("utatu,");
  expect(position()).toBeCloseTo(700 / 11);
  type("dobun");
  expect(position()).toBeCloseTo(900 / 11);
  press(".");
  expect(position()).toBe(100);
  press("Enter");
  expect(find("img")).toBe(image);
  press("Enter");
  act(() => { find("img")!.dispatchEvent(new Event("error")); });
  expect(find("img")).toBeNull();
  type(guides[18]);
  press("Enter");
  expect(find("img")?.getAttribute("src")).toContain("futatsu.webp");
  expect(find(".story-reading")?.textContent).toBe(segments[20].reading);
});
