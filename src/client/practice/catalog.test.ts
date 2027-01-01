// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { matchPage, oguraPracticePath, oguraPracticePaths } from "../../shared/page-routes";
import { JapaneseTypingEngine, normalizeReading } from "../../shared/typing-engine";
import { createWordEngine } from "../../shared/word-typing";
import * as game from "../components/TypingGame";
import { visibleText } from "../lib/visible-text.test-helper";
import { levels, passageWords, published, type Passage } from "./catalog";
import { PassageBoard } from "./PassageBoard";
import { preview, readingPreview } from "./preview";
import { passageList, practiceRoute } from "./routes";
import { PassageResult, PassageRun } from "./LongTextPage";
import PracticePage from "./PracticePage";

const sample: Passage = {
  id: "sample",
  title: "入力例",
  level: "学部編",
  subject: "物理",
  segments: [
    { display: "一つ、", reading: "ひとつ、" },
    { display: "二つ。", reading: "ふたつ。" },
  ],
};

describe("自主練", () => {
  // Static rendering uses the server default before the browser restores its input method.
  beforeEach(() => {
    vi.stubGlobal("document", undefined);
    return () => { vi.unstubAllGlobals(); };
  });

  it("本番の自主練メニューから耐久練習と延長戦を開ける", async () => {
    vi.stubEnv("DEV", false);
    vi.resetModules();
    try {
      const { practiceRoute, practiceMenus } = await import("./routes");
      expect(practiceRoute("/practice/endurance")?.page).toBe("endurance");
      expect(practiceRoute("/practice/overtime")).toEqual({ page: "overtime", title: "延長戦" });
      expect(practiceMenus.map(item => item.path)).toContain("/practice/endurance");
      expect(practiceMenus.map(item => item.path)).toContain("/practice/overtime");
      expect(practiceMenus.map(({ title, path }) => [title, path])).toEqual([
        ["長文打ち", "/practice/long-text"], ["百人一首", "/practice/hyakunin-isshu"],
        ["耐久練習", "/practice/endurance"], ["延長戦", "/practice/overtime"],
      ]);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("includes only titles, categories, levels and exact character counts in the list", () => {
    expect(passageList).toEqual(published.map(({ id, title, subject, level, segments }) => ({
      id, title, subject, level, length: Array.from(segments.map(s => s.display).join("")).length,
    })));
  });

  it("百首の4方式と百首通しは一覧・直リンク・末尾スラッシュで同じ行き先になる", () => {
    const paths = new Set(["/practice/hyakunin-isshu/all"]);
    for (let number = 1; number <= 100; number++) {
      for (const [mode, suffix] of [["full", ""], ["lower", "/shimonoku"], ["author", "/author"], ["kimari", "/kimariji"]] as const) {
        const path = `/practice/hyakunin-isshu/${number}${suffix}`;
        expect(oguraPracticePath(number, mode)).toBe(path);
        paths.add(path);
        for (const url of [path, path + "/"]) {
          expect(matchPage(url)).toEqual({ page: "ogura-practice", path, target: { mode, number } });
          expect(practiceRoute(url)).toMatchObject({ page: "ogura", target: { mode, number } });
        }
      }
    }
    expect(new Set(oguraPracticePaths)).toEqual(paths);
    for (const suffix of ["", "/"]) {
      expect(practiceRoute("/practice/hyakunin-isshu/all" + suffix)).toMatchObject({ page: "ogura", target: { mode: "hundred" } });
    }
    for (const n of [0, 1.5, 101, NaN]) expect(() => oguraPracticePath(n)).toThrow(RangeError);
  });

  it("keeps menu, list and manuscript routes separate", () => {
    expect(practiceRoute("/practice/")?.page).toBe("menu");
    expect(practiceRoute("/practice/endurance/")?.page).toBe("endurance");
    expect(practiceRoute("/practice/endurance/unknown")).toBeNull();
    expect(practiceRoute("/practice/overtime/")?.page).toBe("overtime");
    expect(practiceRoute("/practice/overtime/unknown")).toBeNull();
    expect(practiceRoute("/practice/long-text")?.page).toBe("list");
    expect(practiceRoute("/practice/long-text/unknown/path")).toBeNull();
    for (const suffix of ["", "/"]) {
      const path = "/practice/hyakunin-isshu" + suffix;
      expect(matchPage(path)).toEqual({ page: "/practice/hyakunin-isshu", path: "/practice/hyakunin-isshu" });
      expect(practiceRoute(path)).toEqual({ page: "ogura", title: "百人一首" });
      const story = "/practice/hyakunin-isshu/17/story";
      expect(matchPage(story + suffix)).toEqual({ page: story, path: story });
      expect(practiceRoute(story + suffix)).toEqual({ page: "ogura-story", title: "二本の指" });
      expect(matchPage("/karuta" + suffix)).toEqual({ page: "/karuta", path: "/karuta" });
      expect(practiceRoute("/karuta" + suffix)).toEqual({ page: "karuta", title: "打鍵かるた" });
    }
    for (const path of ["/practice/classics", "/practice/hyakunin-isshu/unknown", "/karuta/unknown", "/practice/karuta",
      ...["0", "101/", "18/story", "017", "170", "17/extra", "17//", "17/ate", "17/full", "all/author", "17/story/author"].map(number => "/practice/hyakunin-isshu/" + number)]) {
      expect(matchPage(path)).toBeNull();
      expect(practiceRoute(path)).toBeNull();
    }
    expect(practiceRoute("/training")).toBeNull();
    const menu = renderToStaticMarkup(createElement(PracticePage, { route: practiceRoute("/practice")! }));
    expect(menu).toContain('href="/practice/long-text"');
    expect(menu).toContain("長文打ち");
    const links = new DOMParser().parseFromString(menu, "text/html").querySelectorAll('a[href^="/practice/"]');
    expect(Array.from(links, link => link.getAttribute("href"))).toEqual([
      "/practice/long-text", "/practice/hyakunin-isshu", "/practice/endurance", "/practice/overtime",
    ]);
    expect(links[0].textContent).toContain("好きな文章を選んで、自分のペースで最後まで打ちます。");
    expect(links[0].textContent).not.toContain("百人一首");
    expect(links[1].querySelector("h2")?.textContent).toBe("百人一首");
    expect(links[1].textContent).toContain("ローマ字");
    expect(links[1].textContent).toContain("JISかな入力");
    expect(menu).toContain('href="/practice/endurance"');
    expect(menu).toContain('href="/practice/overtime"');
    expect(menu).toContain("持ち時間は30秒。ミスを抑えて、何秒まで延ばせるか挑戦しよう。");
    expect(menu).toContain("耐久練習");
    expect(menu).toContain("3分・5分・10分");
    expect(menu).not.toMatch(/15分|30分/);
    expect(menu).not.toContain("時間制限なし");
    expect(menu).not.toContain("/karuta");
    expect(menu).not.toMatch(/二本の指|物語で学ぶ百人一首/);
    const list = renderToStaticMarkup(createElement(PracticePage, { route: practiceRoute("/practice/long-text")! }));
    expect(list).toContain("時間制限なし");
    expect(list).not.toMatch(/hyakunin-isshu|ogura-menu|一人練習　開く|karuta/);
    expect(list).not.toContain("参考文献");
    expect(list.includes("ただいま原稿を準備しています。")).toBe(published.length === 0);
    for (const item of published) {
      const path = "/practice/long-text/" + item.id;
      expect(list).toContain('href="' + path + '"');
      expect(practiceRoute(path)?.page).toBe("passage");
    }
  });

  it("かな入力のまま自主練・百人一首・長文打ちを移動しても、入力方式と長文一覧を保つ", async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubEnv("ANONYMOUS_USAGE", "1");
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    const key = "dakenbu_training_method_v1";
    const previous = sessionStorage.getItem(key);
    sessionStorage.setItem(key, "kana");
    const save = vi.spyOn(Storage.prototype, "setItem");
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const show = async (path: string) => {
      act(() => root.render(createElement(PracticePage, { route: practiceRoute(path)! })));
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(host.querySelector(".practice-method [aria-pressed=true]")?.textContent).toBe("かな入力（JIS）");
    };
    try {
      await show("/practice");
      await show("/practice/hyakunin-isshu/");
      expect(host.querySelector("h1")?.textContent).toBe("百人一首");
      const story = host.querySelector<HTMLAnchorElement>('a[href="/practice/hyakunin-isshu/17/story"]')!;
      expect(story.textContent).toContain("第17番　二本の指");
      await show(story.pathname);
      expect(host.querySelector("h1")?.textContent).toBe("二本の指");
      expect(host.querySelector(".story-intro")?.textContent).toContain("「英字・ローマ字」を選んでください。");
      expect(host.querySelector(".ogura-story .btn-keycap:disabled")?.textContent).toBe("始める");
      act(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
      expect(host.querySelector("h1")?.textContent).toBe("二本の指");
      await show(host.querySelector<HTMLAnchorElement>('a[href="/practice/hyakunin-isshu"]')!.pathname);
      act(() => host.querySelector<HTMLButtonElement>(".classics [aria-expanded]")!.click());
      expect(host.querySelectorAll(".ogura-menu li button:enabled")).toHaveLength(10);
      expect(host.querySelector('a[href^="/practice/long-text/"]')).toBeNull();
      const link = host.querySelector<HTMLAnchorElement>('a[href="/karuta"]')!;
      expect(link.textContent).toContain("打鍵かるた");
      await show(link.pathname);
      expect(host.querySelector("h1")?.textContent).toBe("打鍵かるた");
      expect(host.textContent).toContain("1枚60秒");
      expect(host.textContent).not.toContain("時間制限なし");
      expect(host.textContent).toContain("英字・ローマ字入力のみ。「英字・ローマ字」を選んでください。");
      expect(host.querySelector(".karuta input:disabled")).not.toBeNull();
      const controls = Array.from(host.querySelectorAll<HTMLButtonElement>(".karuta button:disabled"));
      expect(controls.map(button => button.textContent)).toEqual(["試合を作る", "参加する"]);
      act(() => { for (const button of controls) button.click(); });
      await show("/karuta/");
      await show(host.querySelector<HTMLAnchorElement>('a[href="/practice/hyakunin-isshu"]')!.pathname);
      await show("/practice");
      await show("/practice/long-text/");
      expect(host.querySelector(".classics, .ogura-menu, a[href='/practice/hyakunin-isshu']")).toBeNull();
      const passages = host.querySelectorAll('a[href^="/practice/long-text/"]');
      expect(Array.from(passages, a => a.getAttribute("href")).sort())
        .toEqual(published.map(item => "/practice/long-text/" + item.id).sort());
      expect(save).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      host.remove();
      save.mockRestore();
      if (previous === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, previous);
      vi.unstubAllEnvs();
    }
  });

  it("shows a preparation notice without manuscript links when the published list is empty", async ({ onTestFinished }) => {
    vi.stubEnv("DEV", false);
    vi.resetModules();
    vi.doMock("virtual:passage-summaries", () => ({ default: [] }));
    try {
      const { default: Page } = await import("./PracticePage");
      const { practiceRoute, passageList, practiceMenus } = await import("./routes");
      expect(passageList).toEqual([]);
      expect(practiceMenus[0]).toMatchObject({ path: "/practice/long-text", available: false });
      expect(practiceMenus[1]).toMatchObject({ path: "/practice/hyakunin-isshu", available: true });
      const page = new URL("/practice/long-text", location.href);
      const element = createElement(Page, { route: practiceRoute(page.pathname)! });
      const checkList = (container: HTMLElement) => {
        expect(visibleText(container)).toContain("ただいま原稿を準備しています。");
        expect(container.innerHTML).not.toMatch(/hyakunin-isshu|百人一首|ogura-menu/);
        for (const link of container.querySelectorAll("a[href], area[href]")) {
          for (const base of [page.href, page.href + "/"]) {
            const url = new URL(link.getAttribute("href")!, base);
            expect(url.pathname, url.href).not.toMatch(/^\/practice\/long-text\/[^/]+\/?$/);
          }
        }
      };
      checkList(new DOMParser().parseFromString(renderToStaticMarkup(element), "text/html").body);
      vi.unstubAllGlobals();
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      const key = "dakenbu_training_method_v1";
      const previous = sessionStorage.getItem(key);
      const host = document.createElement("div");
      onTestFinished(() => {
        host.remove();
        if (previous === null) sessionStorage.removeItem(key);
        else sessionStorage.setItem(key, previous);
      });
      const root = createRoot(host);
      try {
        document.body.appendChild(host);
        await act(async () => root.render(element));
        checkList(host);
      } finally {
        act(() => root.unmount());
      }
    } finally {
      vi.doUnmock("virtual:passage-summaries");
      vi.resetModules();
      vi.unstubAllEnvs();
    }
  });

  it("shows the entire text and the first guide without a countdown or ranking", () => {
    const html = renderToStaticMarkup(createElement(PassageRun, { passage: sample }));
    const text = html.replace(/<[^>]*>/g, "");
    expect(text).toContain("一つ、ひとつ、hitotsu,");
    expect(text).toContain("全文一つ、二つ。");
    expect(html).toContain('class="prompt-japanese"');
    expect(html.indexOf('aria-label="全文"')).toBeLessThan(html.indexOf('class="exercise"'));
    expect(html).toContain("スタート");
    expect(html).not.toContain("制限時間");
    expect(html).not.toContain("週間番付");
    expect(html).not.toContain("参考文献");
  });

  it("keeps references below the exercise and out of the typing prompts", () => {
    const passage = { ...sample, references: [
      { title: "実験の写真", citation: "写真の出典", url: "https://example.org/paper.pdf", page: 3, locator: "図2" },
      { title: "実験の経緯", citation: "資料の出典", url: "https://example.org/history" },
    ] };
    const html = renderToStaticMarkup(createElement(PassageRun, { passage }));
    expect(passageWords(passage)).toEqual(passageWords(sample));
    expect(html.indexOf("参考文献")).toBeGreaterThan(html.indexOf("スタート"));
    expect(html).toContain("実験の写真");
    expect(html).toContain("写真の出典");
    expect(html).toContain("PDF 3頁 · 図2");
    expect(html).toContain('href="https://example.org/paper.pdf#page=3"');
    expect(html).toContain('href="https://example.org/history"');
    expect(html.match(/target="_blank" rel="noopener noreferrer"/g)).toHaveLength(2);
    expect(html.match(/\bpage-link-icon\b/g)).toHaveLength(2);
    expect(renderToStaticMarkup(createElement(PassageRun, {
      passage: { ...sample, references: [] },
    }))).not.toContain("参考文献");
  });

  it("validates published references and their PDF page numbers", () => {
    for (const { references = [] } of published) {
      const links = new Set<string>();
      for (const ref of references) {
        expect(ref.title.trim()).toBeTruthy();
        expect(ref.citation.trim()).toBeTruthy();
        const url = new URL(ref.url);
        expect(url.protocol).toBe("https:");
        if (ref.page !== undefined) {
          expect(url.hash).toBe("");
          expect(Number.isInteger(ref.page) && ref.page > 0).toBe(true);
          url.hash = "page=" + ref.page;
        }
        expect(links.has(url.href), url.href).toBe(false);
        links.add(url.href);
      }
    }
  });

  it("uses the shared exercise controls and shows the next segment only when supplied", () => {
    const words = passageWords(sample);
    function render(completed: number) {
      return renderToStaticMarkup(createElement(PassageBoard, {
        phase: "playing", words, completed, reading: words[completed].reading, word: words[completed], nextWord: words[completed + 1] ?? null,
        score: 1234, accuracy: "97.8", shortcutRef: null,
        typed: "h", remaining: "itotsu,", missFlash: true, imeWarning: false, soundOn: false,
        onToggleSound: vi.fn(), onStart: vi.fn(), onAbort: vi.fn(), onType: vi.fn(), onIme: vi.fn(),
      }));
    }
    const first = render(0);
    expect(first).toContain('class="prompt-cursor">i');
    expect(first).toContain('data-miss="true"');
    expect(first).toContain("中断");
    expect(first).toContain('<span>次</span>二つ。');
    expect(first).toContain("exercise-stats");
    const stats = first.replace(/<[^>]*>/g, "");
    expect(stats).toContain("スコア1,234 pt");
    expect(stats).not.toMatch(/打鍵速度|打\/秒|WPM/);
    expect(stats).toContain("正確率97.8 %");
    expect(first).not.toContain("lucide-timer");
    const last = render(1);
    expect(last).toContain('aria-valuenow="1"');
    expect(last).not.toContain("next-prompt");
  });

  it("長文打ちの結果は速度を表示せず、スコアと正確率、打鍵数、所要時間を残す", () => {
    const html = renderToStaticMarkup(createElement(PassageResult, {
      passage: sample,
      result: { correctKeys: 240, missKeys: 10, durationMs: 74_000 },
      onRetry: vi.fn(),
    }));
    const text = html.replace(/<[^>]*>/g, "");
    expect(text).not.toMatch(/打鍵速度|打\/秒|WPM/);
    expect(text).toContain("スコア2,212 pt");
    expect(text).toContain("正確率96%");
    expect(text).toContain("正打 ／ ミス240/10");
    expect(text).toContain("所要時間1分14秒");
  });

  it("長文打ちの完走後だけ、結果と同じ文章の公開URLをXの投稿案に入れる", () => {
    vi.stubEnv("APP_URL", "https://typing.example.org");
    vi.stubGlobal("location", new URL("https://local.example.org/practice/long-text/sample?invite=private#memo"));
    try {
      const passage = { ...sample, title: "A & B の違い" };
      expect(renderToStaticMarkup(createElement(PassageRun, { passage }))).not.toContain("Xで共有");
      const html = renderToStaticMarkup(createElement(PassageResult, {
        passage, result: { correctKeys: 240, missKeys: 10, durationMs: 74_000 }, onRetry: vi.fn(),
      }));
      expect(html).toContain("Xで共有");
      expect(html).toContain("結果をコピー");
      const intent = new URL(html.match(/href="(https:\/\/x\.com[^"]+)"/)![1]);
      expect(intent.origin + intent.pathname).toBe("https://x.com/intent/tweet");
      expect([...intent.searchParams]).toEqual([["text", [
        "打鍵部の長文打ちで「A & B の違い」（学部編）を最後まで打ちました！",
        "1分14秒｜2,212 pt｜正確率 96%",
        "#打鍵部",
        "https://typing.example.org/practice/long-text/sample",
      ].join("\n")]]);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("requires unique IDs, valid levels and fully typeable readings for all published manuscripts", () => {
    expect(new Set(published.map(item => item.id)).size).toBe(published.length);
    for (const item of [sample, preview, readingPreview, ...published]) {
      expect(item.id).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(item.title.trim()).toBeTruthy();
      expect(item.subject.trim()).toBeTruthy();
      expect(levels).toContain(item.level);
      const words = passageWords(item);
      expect(words.length).toBeGreaterThan(0);
      expect(new Set(words.map(word => word.id)).size).toBe(words.length);
      for (const word of words) {
        const { display, reading, alternatives = [] } = word;
        expect(display.trim()).toBeTruthy();
        expect(Array.isArray(alternatives), display).toBe(true);
        const readings = [reading, ...alternatives];
        expect(new Set(readings.map(normalizeReading)).size, display).toBe(readings.length);
        for (const candidate of readings) {
          expect(candidate.trim(), display).toBe(candidate);
          const engine = createWordEngine(word, { digits: true });
          const guide = new JapaneseTypingEngine(candidate).getDisplayState().remainingRomaji;
          expect(guide, display).toMatch(/^[ -~]+$/);
          for (const key of guide) expect(engine.inputKey(key).accepted, display).toBe(true);
          expect(engine.getDisplayState(), display).toMatchObject({
            isCompleted: true, reading: normalizeReading(candidate),
          });
        }
      }
    }
  });
});

it("finishes a two-segment passage once without wrapping to the first prompt", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const title = document.title;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  // React can batch multiple completions into one result screen.
  const { TypingGame } = game;
  const completed = vi.fn<(summary: game.TypingRunSummary) => void>();
  const board = vi.spyOn(game, "TypingGame").mockImplementation(props => createElement(TypingGame, {
    ...props, onComplete: summary => {
      completed(summary);
      props.onComplete(summary);
    },
  }));
  const results = () => host.querySelectorAll('section[role="status"] h2');
  function type(keys: string) {
    for (const key of keys) act(() => {
      const input = host.querySelector<HTMLInputElement>('input[type="text"]')!;
      input.value = key;
      input.dispatchEvent(new InputEvent("input", { bubbles: true, data: key, inputType: "insertText" }));
    });
  }
  try {
    vi.useFakeTimers();
    act(() => root.render(createElement(PassageRun, { passage: sample })));
    act(() => host.querySelector<HTMLButtonElement>(".exercise-start")!.click());
    expect(host.querySelector(".prompt-japanese")?.textContent).toBe("一つ、");
    expect(host.querySelector(".next-prompt")?.textContent).toBe("次二つ。");
    type("hitotsu,");
    expect(host.querySelector(".prompt-japanese")?.textContent).toBe("二つ。");
    expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("1");
    expect(host.querySelector(".next-prompt")).toBeNull();
    type("futatsu");
    expect(completed).not.toHaveBeenCalled();
    expect(results()).toHaveLength(0);
    type(".");
    expect(results()).toHaveLength(1);
    const heading = results()[0];
    await act(() => vi.runAllTimersAsync());
    expect(heading.textContent).toBe("最後まで打ちました");
    expect(host.textContent).toContain("正打 ／ ミス16/0");
    expect(host.querySelector(".prompt-japanese")).toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "h" }));
      await vi.runAllTimersAsync();
    });
    expect(completed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      completedWords: 2, correctKeys: 16, missKeys: 0,
    }));
    expect(results()).toHaveLength(1);
    expect(results()[0]).toBe(heading);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    board.mockRestore();
    host.remove();
    document.title = title;
    sessionStorage.clear();
    if (scroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    vi.unstubAllGlobals();
  }
});
