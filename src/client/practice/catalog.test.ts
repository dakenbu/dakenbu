import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { JapaneseTypingEngine, normalizeReading } from "../../shared/typing-engine";
import { createWordEngine } from "../../shared/word-typing";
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
  it("本番の自主練メニューから耐久練習と延長戦を開ける", async () => {
    vi.stubEnv("DEV", false);
    vi.resetModules();
    try {
      const { practiceRoute, practiceMenus } = await import("./routes");
      expect(practiceRoute("/practice/endurance")?.page).toBe("endurance");
      expect(practiceRoute("/practice/overtime")).toEqual({ page: "overtime", title: "延長戦" });
      expect(practiceMenus.map(item => item.path)).toContain("/practice/endurance");
      expect(practiceMenus.map(item => item.path)).toContain("/practice/overtime");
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

  it("keeps menu, list and manuscript routes separate", () => {
    expect(practiceRoute("/practice/")?.page).toBe("menu");
    expect(practiceRoute("/practice/endurance/")?.page).toBe("endurance");
    expect(practiceRoute("/practice/endurance/unknown")).toBeNull();
    expect(practiceRoute("/practice/overtime/")?.page).toBe("overtime");
    expect(practiceRoute("/practice/overtime/unknown")).toBeNull();
    expect(practiceRoute("/practice/long-text")?.page).toBe("list");
    expect(practiceRoute("/practice/long-text/unknown/path")).toBeNull();
    expect(practiceRoute("/training")).toBeNull();
    const menu = renderToStaticMarkup(createElement(PracticePage, { route: practiceRoute("/practice")! }));
    expect(menu).toContain('href="/practice/long-text"');
    expect(menu).toContain("長文打ち");
    expect(menu).toContain('href="/practice/endurance"');
    expect(menu).toContain('href="/practice/overtime"');
    expect(menu).toContain("持ち時間は30秒。ミスを抑えて、何秒まで延ばせるか挑戦しよう。");
    expect(menu).toContain("耐久練習");
    expect(menu).toContain("3分・5分・10分");
    expect(menu).not.toMatch(/15分|30分/);
    expect(menu).not.toContain("時間制限なし");
    const list = renderToStaticMarkup(createElement(PracticePage, { route: practiceRoute("/practice/long-text")! }));
    expect(list).toContain("時間制限なし");
    expect(list).not.toContain("参考文献");
    if (!published.length) expect(list).toContain("原稿を準備");
    for (const item of published) {
      const path = "/practice/long-text/" + item.id;
      expect(list).toContain('href="' + path + '"');
      expect(practiceRoute(path)?.page).toBe("passage");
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

  it("uses the shared exercise controls, shows the next segment and never wraps at the end", () => {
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
