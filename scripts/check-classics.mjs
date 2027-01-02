// npm run build && node scripts/check-classics.mjs
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { chromium, webkit } from "playwright-core";
import { kanaKeys } from "../src/shared/kana-layout.ts";
import { JapaneseTypingEngine } from "../src/shared/typing-engine.ts";
import { loadCommentary } from "./ogura-commentary.ts";
import { assertNoDrafts } from "./classics-drafts.mjs";
import { assets, localWorker, migrateTestDatabase } from "./local-worker.mjs";

const commentary = loadCommentary();
const pilot = JSON.parse(readFileSync("data/classics/pilot.json", "utf8"));
const additions = JSON.parse(readFileSync("data/classics/ogura.json", "utf8"));
const adoption = readFileSync("data/classics/OGURA.md", "utf8");
const progressKey = "dakenbu:ogura";
const voiceKey = "dakenbu:ogura:voice";
const useWebKit = process.env.CLASSICS_BROWSER === "webkit";
const tabToButton = useWebKit && process.platform === "darwin" ? "Alt+Tab" : "Tab";
const sources = readFileSync("data/classics/SOURCES.md", "utf8");
const keys = parts => new JapaneseTypingEngine(parts.map(p => p.reading).join("")).getDisplayState().remainingRomaji;
const button = (area, name) => area.getByRole("button", { name, exact: true });
const typingField = area => area.getByRole("textbox", { name: "ローマ字入力", exact: true });
const typed = area => area.locator(".prompt-done").textContent();
const path = "/practice/hyakunin-isshu";
const libraryPath = "/practice/long-text";
const builtFiles = readdirSync(assets + "/assets", { withFileTypes: true });
const recording = stem => builtFiles.find(file =>
  file.isFile() && file.name.startsWith(stem + "-") && file.name.endsWith(".mp3"))?.name;
const verseStems = ({ number, revision }, prefix) => [1, 2, 3, 4, 5].map(i =>
  `${prefix}${String(number).padStart(3, "0")}_${revision}_${i}`);
const voices = [
  { name: "男性A", prefix: "male-a_" }, { name: "女性C", prefix: "" }, { name: "女性D", prefix: "female-d_" },
].map(voice => ({
  ...voice, available: [...pilot, ...additions].some(item => verseStems(item, voice.prefix).some(recording)),
}));
const recordedBuild = voices.some(voice => voice.available);

function checkDrafts() {
  assertNoDrafts(assets, "data/practice-drafts");
}

async function attribution(area, item) {
  const footer = area.locator("footer");
  assert.equal(await footer.getAttribute("data-edition"), item.id + "-v" + item.revision);
  if (item.number <= 3) assert.ok(sources.includes(`### ${item.id} v${item.revision}\n`));
  const text = await footer.innerText();
  for (const word of ["Wikisource 投稿者", "履歴", "抜粋", "無保証", "同じ条件"]) assert.ok(text.includes(word));
  const links = await footer.locator("a").evaluateAll(list => list.map(a => a.getAttribute("href")));
  const page = area.page();
  const href = await footer.getByRole("link", { name: "出典と変更履歴（本文を含みます）" }).evaluate(a => a.href);
  assert.equal(new URL(href).origin, new URL(page.url()).origin);
  const response = await page.request.get(href, { maxRedirects: 0 });
  assert.equal(response.status(), 200);
  assert.equal(await response.text(), sources);
  await response.dispose();
  assert.match(text, /答えも表示されます/);
  const url = await footer.getByRole("link", { name: "全100首の採用記録" }).evaluate(a => a.href);
  assert.equal(new URL(url).origin, new URL(page.url()).origin);
  const file = await page.request.get(url, { maxRedirects: 0 });
  assert.equal(file.status(), 200);
  assert.equal(await file.text(), adoption);
  await file.dispose();
  assert.ok(links.includes("https://ja.wikisource.org/w/index.php?oldid=240235"));
  assert.ok(links.some(link => link.startsWith("https://ja.wikisource.org/wiki/") && sources.includes(link)));
  assert.equal(links.filter(link => link === "https://creativecommons.org/licenses/by-sa/4.0/deed.ja").length, 2);
  assert.ok(links.includes("https://creativecommons.org/licenses/by-sa/3.0/legalcode.en"));
}

async function hidden(area, item) {
  const parts = item.segments.slice(3);
  const html = await area.evaluate(el => el.outerHTML);
  const accessible = await area.ariaSnapshot();
  for (const value of [...parts.flatMap(p => [p.text, p.reading, keys([p])]), keys(parts)]) {
    assert.ok(!html.includes(value) && !accessible.includes(value), item.id + " leaked " + value);
  }
  assert.doesNotMatch(html, /data:|maxlength|残り|次のキー|正解|ローマ字例/i);
}

async function typeKeys(area, text) {
  assert.ok(await typingField(area).evaluate(el => document.activeElement === el), "入力にフォーカスがありません");
  await area.page().keyboard.type(text);
}

async function checkGuide(area, roman, kana, remaining) {
  assert.equal(await area.locator('.classic-lines [aria-current="step"]').count(), 0);
  assert.equal(await typed(area), roman);
  assert.equal(await area.locator(".ogura-reading > span").textContent(), kana);
  assert.equal(await typingField(area).inputValue(), "");
  assert.equal(await area.locator(".prompt-guide").textContent(), roman + (remaining ?? ""));
  assert.equal(await area.locator(".ogura-commentary").count(), 0);
  if (remaining === undefined) {
    assert.equal(await area.locator(".ogura-reading").textContent(), kana);
    assert.equal(await area.locator(".prompt-guide > span").count(), 1);
    assert.equal(await area.locator(".prompt-cursor, .next-prompt, [maxlength], [placeholder], progress").count(), 0);
  } else {
    assert.equal(await area.locator(".prompt-cursor").textContent(), remaining[0]);
  }
  await checkGuideLayout(area);
}

async function checkGuideLayout(area) {
  assert.ok(await area.locator(".ogura-typing").evaluate(el => {
    const frame = el.querySelector(".typing-line").getBoundingClientRect();
    const visible = node => node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const centered = box => Math.abs(box.left + box.right - frame.left - frame.right) < 3;
    if (el.scrollWidth > el.clientWidth) return false;
    for (const line of el.querySelectorAll(".prompt-guide, .ogura-reading")) {
      const style = getComputedStyle(line);
      if (style.writingMode !== "horizontal-tb" || style.textAlign !== "center" ||
          line.scrollWidth > line.clientWidth) return false;
      // WebKit counts the cursor underline beyond the line box. The range below must still fit the frame.
      if (style.overflowY !== "visible" && line.scrollHeight > line.clientHeight + 1) return false;
      if (!line.textContent) continue;
      const range = document.createRange();
      range.selectNodeContents(line);
      const text = range.getBoundingClientRect();
      if (!visible(line) || [...line.children].some(span => span.textContent && !visible(span)) ||
          !text.height || !centered(text) || text.top < frame.top || text.bottom > frame.bottom) return false;
    }
    if (el.previousElementSibling?.hasAttribute("data-compact")) return true;
    const notices = [...el.querySelectorAll(':scope > [role="status"], .kana-hint > span, [aria-live]')]
      .filter(node => node.textContent && visible(node)).map(node => node.getBoundingClientRect());
    if (el.querySelector('[data-miss="true"]') && !visible(el.querySelector(':scope > [role="status"], [aria-live]'))) return false;
    return notices.every(box => box.height && box.top >= frame.bottom) &&
      (notices.length !== 1 || centered(notices[0]));
  }), "打鍵欄の中央揃え・折り返し・案内の位置");
}

// Check the same one-line dimensions on the first poem and the long-text board.
async function checkSingleLine(page) {
  const viewport = page.viewportSize();
  if (viewport.width !== 1160) return;
  await page.setViewportSize({ width: 1195, height: 1674 });
  const size = await page.locator(".typing-line .prompt-guide").evaluate(guide => {
    const style = getComputedStyle(guide);
    const height = guide.closest(".typing-line").getBoundingClientRect().height;
    return [style.textAlign, style.fontSize, parseFloat(style.lineHeight), height];
  });
  assert.ok(size[0] === "center" && size[1] === "29px" && Math.abs(size[2] - 44.95) < .1 &&
    Math.abs(size[3] - 61) < .5, "1195px幅の一行の打鍵欄 " + size.join(" / "));
  await page.setViewportSize(viewport);
}

async function checkPhrase(area, item, index = 0, roman = "", remaining) {
  assert.equal(await area.locator(".ogura-commentary").count(), 0);
  if (remaining === undefined) {
    let phrase = keys([item.segments[index]]);
    // A joined ん may need only one n at the end of this phrase.
    if (phrase.endsWith("nn") && !keys(item.segments.slice(index)).startsWith(phrase)) phrase = phrase.slice(0, -1);
    remaining = phrase.slice(roman.length);
  }
  assert.ok(remaining);
  assert.equal(await typingField(area).inputValue(), "");
  assert.equal(await area.locator(".ogura-reading").count(), 0);
  assert.doesNotMatch(await area.innerText(), /全文をローマ字で打ちます|空白・句読点は不要です/);
  assert.equal(await area.locator(".prompt-guide").textContent(), roman + remaining);
  assert.deepEqual(await area.locator(".prompt-guide > span").allTextContents(), [roman, remaining[0], remaining.slice(1)]);
  assert.equal(await typed(area), roman);
  assert.equal(await area.locator(".prompt-cursor").textContent(), remaining[0]);
  await checkGuideLayout(area);
  const paper = area.locator(".classic-paper");
  assert.deepEqual(await paper.locator(".classic-lines > p > span").allTextContents(),
    item.segments.flatMap(part => [part.text, part.reading]));
  assert.equal(await paper.locator('[aria-current="step"]').count(), 1);
  assert.ok(await area.evaluate((el, index) => {
    const paper = el.querySelector(".classic-paper");
    const parts = [...paper.querySelectorAll(".classic-lines > p")];
    const active = parts[index];
    const input = el.querySelector(".ogura-typing input");
    const guide = el.querySelector(".prompt-guide");
    const descriptions = input.getAttribute("aria-describedby").split(/\s+/).map(id => document.getElementById(id));
    const style = getComputedStyle(active);
    const pine = getComputedStyle(guide.querySelector(".prompt-done")).color;
    const muted = getComputedStyle(el.querySelector(".prompt-roman")).color;
    const box = active.getBoundingClientRect();
    const frame = paper.getBoundingClientRect();
    const left = frame.left + paper.clientLeft;
    return active.getAttribute("aria-current") === "step" &&
      descriptions[0] === active && descriptions[1]?.contains(guide) && descriptions.length === 2 &&
      style.backgroundColor !== "rgba(0, 0, 0, 0)" && [...active.children].every(span => {
        const text = getComputedStyle(span);
        return text.color === pine && Number(text.fontWeight) >= 700 && text.textDecorationLine.includes("underline");
      }) && parts.slice(0, index).every(part => getComputedStyle(part).color === muted) &&
      box.left >= left - 1 && box.right <= left + paper.clientWidth + 1 &&
      box.top >= frame.top && box.bottom <= frame.bottom && frame.bottom <= guide.getBoundingClientRect().top;
  }, index), item.id + " 第" + (index + 1) + "句の強調・表示位置・入力欄の説明");
}

async function checkVerticalScroll(area, last) {
  const paper = area.locator(".classic-paper");
  const phrase = paper.locator(".classic-lines > p").last();
  assert.deepEqual(await phrase.locator("span").allTextContents(), [last.text, last.reading]);
  const result = await paper.evaluate(el => {
    const end = el.querySelector(".classic-lines > p:last-child");
    const left = el.getBoundingClientRect().left + el.clientLeft;
    const start = el.scrollLeft;
    el.scrollLeft = -el.scrollWidth;
    const rect = end.getBoundingClientRect();
    return {
      overflow: el.scrollWidth > el.clientWidth,
      scrolled: el.scrollLeft < start,
      visible: rect.left >= left && rect.right <= left + el.clientWidth,
    };
  });
  if (result.overflow) assert.ok(result.scrolled);
  assert.ok(result.visible);
}

async function checkCommentary(sheet, item, interact = false) {
  const body = commentary[item.id];
  const box = sheet.locator(".ogura-commentary");
  assert.equal(await box.count(), body === undefined ? 0 : 1);
  assert.equal(await sheet.locator(`a[href="${path}/17/story"]`).count(), item.number === 17 ? 1 : 0);
  if (body === undefined) return;
  assert.equal(await sheet.locator(".ogura-commentary + .classic-sources").count(), 1);
  if (!body) {
    assert.match(await box.innerText(), /解説を表示できません/);
    return;
  }
  assert.deepEqual(await box.locator("details:not([open]) > summary").allTextContents(),
    ["歌の解説", "言葉の解説", "歌の背景", "現代語訳と鑑賞の参考文献"]);
  const explanation = box.locator('details:has(> summary:text-is("歌の解説"))');
  assert.equal(await explanation.locator("h3").textContent(), body.title);
  assert.deepEqual(await explanation.locator("h4").allTextContents(), ["現代語訳", "鑑賞"]);
  assert.equal(await explanation.locator('h4:text-is("現代語訳") + p').textContent(), body.translation);
  if (!interact) return;
  const saved = () => sheet.page().evaluate(key => localStorage.getItem(key), progressKey);
  const before = await saved();
  const headings = box.locator("summary");
  await headings.first().press("Space");
  await headings.nth(1).press("Enter");
  assert.equal(await box.locator("[open]").count(), 2);
  await headings.first().click();
  assert.equal(await box.locator("[open] summary").innerText(), "言葉の解説");
  assert.equal(await saved(), before);
}

async function checkResult(area, item, mode, status, missed = false) {
  const sheet = area.locator(".classic-sheet");
  assert.equal(await area.getByRole("status").innerText(), status);
  assert.equal(await area.locator([
    ".ogura-typing", ".ogura-reading", ".prompt-roman", ".prompt-guide", ".prompt-done", ".prompt-cursor",
    "[data-kana-board]", "input", "[aria-current=step]",
  ].join(",")).count(), 0);
  const lines = sheet.locator(".classic-lines");
  const visible = await lines.innerText();
  const expected = item.segments.flatMap(p => [p.text, p.reading]);
  assert.deepEqual(await lines.locator("p > span").allTextContents(), expected);
  assert.ok(expected.every(text => visible.includes(text)));
  const title = await sheet.locator(":scope > div > h3").innerText();
  assert.ok(title.includes(`第${item.number}番　${item.author}`) && title.includes(mode));
  if (mode === "作者当て") {
    assert.ok(title.includes(item.authorReading));
    if (item.number === 17) assert.ok(title.includes("ありわらのなりひらあそん"));
  }
  await checkCommentary(sheet, item);
  assert.equal(await sheet.locator(".classic-sources").getAttribute("data-edition"), item.id + "-v" + item.revision);
  const buttons = ["横書き", "縦書き", ...(mode === "百首通し" ? ["次へ"] : ["もう一度", "次の番へ", "ランダムに一首"]), "練習を閉じる"];
  if (recordedBuild) buttons.push("一首を聴く");
  assert.deepEqual(await sheet.getByRole("button").allTextContents(), buttons);
  assert.equal((await sheet.innerText()).includes("最後の入力にミスがありました。"), missed);
}

async function checkResultDirections(area, item) {
  const page = area.page();
  const viewport = page.viewportSize();
  const desktop = viewport.width === 1160;
  if (desktop) await page.setViewportSize({ width: 1195, height: 1674 });
  const progress = () => page.evaluate(key => localStorage.getItem(key), progressKey);
  const before = await progress();
  for (const vertical of [false, true]) {
    if (vertical) await button(area, "縦書き").click();
    await settledScroll(page);
    const paper = area.locator(".ogura-result .classic-paper");
    assert.equal(await paper.getAttribute("data-vertical"), String(vertical));
    assert.ok(await paper.evaluate((el, { vertical, desktop }) => {
      const parts = [...el.querySelectorAll(".classic-lines > p")];
      const boxes = parts.map(p => p.getBoundingClientRect());
      const frame = el.getBoundingClientRect();
      if (document.documentElement.scrollWidth > innerWidth || parts.length !== 5) return false;
      if (!vertical && desktop) {
        const centered = (a, b) => a.top === b.top && Math.abs(a.left + b.right - frame.left - frame.right) < 2;
        if (!centered(boxes[0], boxes[2]) || !centered(boxes[3], boxes[4]) || boxes[2].bottom > boxes[3].top) return false;
      }
      return parts.every((part, i) => {
        const [text, reading] = part.children;
        if (parseFloat(getComputedStyle(text).fontSize) < (desktop ? 30 : 20) ||
            parseFloat(getComputedStyle(reading).fontSize) < (desktop ? 19 : 16)) return false;
        const body = text.getBoundingClientRect();
        const kana = reading.getBoundingClientRect();
        const box = boxes[i], prev = boxes[i - 1];
        if (!body.height || !kana.height || box.top < frame.top || box.bottom > frame.bottom) return false;
        if (vertical) return body.right <= kana.left && (prev ? box.right <= prev.left : box.right <= frame.right);
        return body.bottom <= kana.top && box.left >= frame.left && box.right <= frame.right &&
          (!prev || box.top >= prev.bottom || (box.top === prev.top && box.left >= prev.right));
      });
    }, { vertical, desktop }), item.id + " 結果の文字サイズ・句順・配置");
    if (vertical) await checkVerticalScroll(area, item.segments.at(-1));
  }
  await button(area, "横書き").click();
  assert.equal(await progress(), before);
  if (desktop) await page.setViewportSize(viewport);
}

async function exercise(page, item, lower) {
  const area = page.locator(".classics");
  await openMenu(area);
  await button(area, lower ? "下の句当て" : "一首通し").click();
  const row = area.locator(".ogura-menu li").filter({ hasText: item.author });
  await hidden(row, item);
  await row.getByRole("button").click();
  assert.equal(await page.locator('main a[href="/karuta"]').count(), 0);
  await attribution(area, item);
  const field = typingField(area);
  const status = area.getByRole("status");
  const parts = lower ? item.segments.slice(3) : item.segments;
  const example = keys(parts);
  const guide = new JapaneseTypingEngine(parts.map(p => p.reading).join(""));
  for (const key of example.slice(0, 4)) assert.ok(guide.inputKey(key).accepted);
  const { reading, kanaIndex, typedRomaji, remainingRomaji } = guide.getDisplayState();
  const prefix = reading.slice(0, kanaIndex);
  assert.equal(await area.locator("textarea").count(), 0);
  assert.equal(await button(area, "確定").count(), 0);
  async function initialGuide() {
    if (!lower) return checkPhrase(area, item);
    await hidden(area, item);
    await checkGuide(area, "", "");
  }
  await initialGuide();
  if (!lower && item.number === 1) await checkSingleLine(page);
  async function switchTo(vertical) {
    const original = await field.elementHandle();
    const before = await area.locator(".ogura-typing").textContent();
    await button(area, vertical ? "縦書き" : "横書き").click();
    assert.ok(await field.evaluate((el, node) => el === node && document.activeElement === el, original));
    await original.dispose();
    assert.equal(await area.locator(".ogura-typing").textContent(), before);
    assert.ok(await area.locator(".classic-lines, .classic-lines span").evaluateAll(
      (nodes, mode) => nodes.every(el => getComputedStyle(el).writingMode === mode), vertical ? "vertical-rl" : "horizontal-tb"));
    const concealed = lower && await button(area, "答えを見る").isVisible();
    if (lower) await checkGuide(area, typedRomaji, prefix, concealed ? undefined : remainingRomaji);
    else await checkPhrase(area, item, 0, typedRomaji);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (vertical && page.viewportSize().width === 320) {
      await checkVerticalScroll(area, concealed ? item.segments[2] : item.segments.at(-1));
    }
  }
  await field.press("Enter");
  await typeKeys(area, "!");
  assert.match(await status.innerText(), /ミス/);
  await initialGuide();
  await typeKeys(area, typedRomaji);
  await switchTo(true);
  if (lower) await hidden(area, item);
  assert.equal(await status.innerText(), "");
  await field.press("Enter");
  assert.equal(await status.innerText(), "");
  await typeKeys(area, "!");
  await switchTo(false);
  assert.match(await status.innerText(), /ミス/);
  if (lower) await hidden(area, item);
  if (lower) await typeKeys(area, remainingRomaji.slice(0, -1));
  else {
    const first = keys([parts[0]]);
    await typeKeys(area, first.slice(typedRomaji.length));
    for (let i = 1; i < parts.length; i++) {
      await checkPhrase(area, item, i);
      const phrase = keys([parts[i]]);
      await typeKeys(area, i === parts.length - 1 ? phrase.slice(0, -1) : phrase);
    }
  }
  await field.press("Enter");
  if (lower) assert.equal(await typed(area), example.slice(0, -1));
  else await checkPhrase(area, item, 4, keys(parts.slice(-1)).slice(0, -1));
  assert.equal(await status.innerText(), "");
  await typeKeys(area, example.slice(-1));
  await page.keyboard.press("a");
  assert.equal(await field.count(), 0);
  await checkResult(area, item, lower ? "下の句当て" : "一首通し", lower ? "自力で正解" : "手本使用");
  if (!lower && item.number === 1) await checkResultDirections(area, item);
  if (lower) {
    await button(area, "もう一度").click();
    await checkGuide(area, "", "");
    await hidden(area, item);
    await typeKeys(area, typedRomaji);
    await button(area, "答えを見る").click();
    await checkGuide(area, typedRomaji, prefix, remainingRomaji);
    await switchTo(true);
    await typeKeys(area, remainingRomaji);
    await checkResult(area, item, "下の句当て", "手本使用");
    await button(area, "もう一度").click();
    await hidden(area, item);
  } else {
    await button(area, "もう一度").click();
    await checkPhrase(area, item);
    await button(area, "縦書き").click();
    for (let i = 0; i < parts.length; i++) {
      await checkPhrase(area, item, i);
      await typeKeys(area, keys([parts[i]]));
    }
    await checkResult(area, item, "一首通し", "手本使用");
  }
  await button(area, "練習を閉じる").click();
  await page.locator('main a[href="/karuta"]').waitFor();
}

async function waitForClassics(area) {
  await button(area, "一人練習　開く").waitFor();
  assert.equal(await area.page().locator("h1").innerText(), "百人一首");
  assert.doesNotMatch(await area.innerText(), /英字・ローマ字入力のみ/);
  assert.match(await area.innerText(), /本文は縦書きにもできます/);
}

async function openMenu(area) {
  const toggle = area.getByRole("button", { name: /^一人練習\s+(開く|閉じる)$/ });
  await toggle.waitFor();
  await settledScroll(area.page());
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await settledScroll(area.page());
  assert.equal(await area.locator(".ogura-menu").count(), 1, "検査の前提: 一人練習のメニューが開いている");
}

async function openToday(area) {
  await button(area, "今日の一首").click();
  const heading = await area.locator("h3").innerText();
  const today = [...pilot, ...additions].find(item => heading.includes(`第${item.number}番`));
  assert.ok(today);
  assert.equal(new URL(area.page().url()).pathname, path + "/" + today.number);
  return today;
}

async function throughPhrases(area) {
  const today = await openToday(area);
  await checkPhrase(area, today);
  await typeKeys(area, keys(today.segments));
  await checkResult(area, today, "一首通し", "手本使用");
  await button(area, "練習を閉じる").click();

  await button(area, "一首通し").click();
  const item = additions.find(poem => poem.number === 56);
  await area.getByLabel("歌番号").fill("56");
  for (const spelling of ["n", "nn", "n'", "xn"]) {
    await area.locator(".ogura-menu li button").click();
    await typeKeys(area, "arazara");
    await checkPhrase(area, item, 0, "arazara", "n");
    await typeKeys(area, spelling);
    await checkPhrase(area, item, 1);
    await typeKeys(area, "!");
    assert.match(await area.getByRole("status").innerText(), /ミス/);
    await checkPhrase(area, item, 1);
    await typeKeys(area, "k");
    await checkPhrase(area, item, 1, "k");
    await button(area, "練習を閉じる").click();
  }
  await area.getByLabel("歌番号").fill("17");
  await area.locator(".ogura-menu li button").click();
  const seventeen = additions.find(poem => poem.number === 17);
  await typeKeys(area, "t");
  await checkPhrase(area, seventeen, 0, "t", "ihayaburu");
  await typeKeys(area, "ihayaburuk");
  await checkPhrase(area, seventeen, 1, "k");
  await button(area, "練習を閉じる").click();
}

async function lowerSeventeen(area) {
  const page = area.page();
  const item = additions.find(poem => poem.number === 17);
  await button(area, "下の句当て").click();
  await area.getByLabel("歌番号").fill("17");
  await area.locator(".ogura-menu li button").click();
  const field = typingField(area);
  const before = await page.evaluate(key => localStorage.getItem(key), progressKey);
  await page.keyboard.press(tabToButton);
  assert.ok(await button(area, "答えを見る").evaluate(el => document.activeElement === el));
  await page.keyboard.press("k");
  await page.keyboard.press("Escape");
  await checkGuide(area, "", "");
  await field.click();
  await field.evaluate(el => {
    for (const type of ["paste", "drop"]) {
      if (el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }))) throw Error(type);
    }
    el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    for (const data of ["k", "か"]) {
      el.value = data;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true, data }));
    }
    el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "か" }));
  });
  await checkGuide(area, "", "");
  assert.match(await area.getByRole("status").innerText(), /半角英字/);
  for (const [key, roman, kana] of [
    ["k", "k", ""], ["a", "ka", "か"], ["x", "ka", "か"], ["r", "kar", "か"], ["a", "kara", "から"],
  ]) {
    if (key === "a") await page.keyboard.insertText(key);
    else await typeKeys(area, key);
    await checkGuide(area, roman, kana);
    assert.equal((await area.getByRole("status").innerText()).includes("ミス"), key === "x");
    await hidden(area, item);
    assert.doesNotMatch(await area.ariaSnapshot(), /くれない|kure|次のキー|残り/);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), progressKey), before);
  }
  await button(area, "答えを見る").click();
  const rest = keys(item.segments.slice(3)).slice(4);
  await checkGuide(area, "kara", "から", rest);
  await typeKeys(area, rest);
  assert.equal(await area.getByRole("status").innerText(), "手本使用");
  await button(area, "もう一度").dblclick();
  await checkGuide(area, "", "");
  await hidden(area, item);
  await typeKeys(area, "k");
  await checkGuide(area, "k", "");
  await hidden(area, item);
  await button(area, "練習を閉じる").click();
}

async function emptyTextbox(field) {
  assert.ok(await field.evaluate(el => document.activeElement === el && el.type === "text" && !el.readOnly));
  assert.equal(await field.inputValue(), "");
  assert.equal(await field.ariaSnapshot(), '- textbox "ローマ字入力"');
}

async function checkKanaConversion(area, update, commit, author) {
  const prefix = author ? author.slice(0, -2) : "";
  const confirmed = author ? "ありはらのなりひらあそ" : "";
  if (prefix) await typeKeys(area, prefix);
  const sequences = author ? [["n", "nn", "ん"]] : [["k", "か"], ["k", "ky", "きょ"]];
  for (const sequence of sequences) {
    for (const value of sequence) {
      await update(value);
      await checkGuide(area, prefix, confirmed);
    }
    await commit(sequence.at(-1));
    await checkGuide(area, prefix, confirmed);
    assert.match(await area.getByRole("status").innerText(), /半角英字/);
  }
  if (author) {
    for (const value of ["n", "nx", "n"]) await update(value);
    await commit("n");
    await checkGuide(area, prefix + "n", confirmed);
    await typeKeys(area, "n");
    await checkResult(area, additions.find(item => item.number === 17), "作者当て", "自力で正解");
  }
}

async function checkLowerPrefix(area, update) {
  for (const [value, kana] of [["k", ""], ["ka", "か"], ["kar", "か"], ["kara", "から"]]) {
    await update(value);
    await checkGuide(area, value === "k" ? "" : value, kana);
  }
}

// Emptying the textbox can restart Chromium's native composition on every
// update and omit its end event. Exercise that path separately from dispatchEvent.
async function nativeComposition(area, author) {
  const page = area.page();
  const session = await page.context().newCDPSession(page);
  const update = text => session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  const commit = text => session.send("Input.insertText", { text });
  try {
    if (author) return await checkKanaConversion(area, update, commit, author);
    await update("x");
    await emptyTextbox(typingField(area));
    const { nodes } = await session.send("Accessibility.getFullAXTree");
    const box = nodes.find(n => !n.ignored && n.role?.value === "textbox" && n.name?.value === "ローマ字入力");
    assert.ok(box);
    assert.equal(box.value?.value ?? "", "");
    await update("");
    await checkGuide(area, "", "");
    assert.equal(await area.getByRole("status").innerText(), "");
    await update("x");
    await commit("x");
    assert.match(await area.getByRole("status").innerText(), /ミス/);
    await checkKanaConversion(area, update, commit);
    await checkLowerPrefix(area, update);
    await commit("kara");
    await checkGuide(area, "kara", "から");
    assert.equal(await area.getByRole("status").innerText(), "");
    await update("k");
    await update("ku");
    await update("");
    await page.keyboard.insertText("r");
    await update("x");
    await update("");
    await page.keyboard.press("e");
    await checkGuide(area, "karakure", "からくれ");
    assert.equal(await area.getByRole("status").innerText(), "");
  } finally {
    await session.detach();
  }
}

async function composingPractice(browser, origin, physical) {
  const context = await browser.newContext({ locale: "ja-JP", viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + path);
  const area = page.locator(".classics");
  await waitForClassics(area);
  await openMenu(area);
  const counter = await page.evaluateHandle(key => {
    const write = Storage.prototype.setItem;
    let count = 0;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) count++;
      return write.call(this, name, value);
    };
    return () => count;
  }, progressKey);
  const writes = () => counter.evaluate(read => read());
  const item = additions.find(poem => poem.number === 17);
  const lower = keys(item.segments.slice(3));
  const field = typingField(area);
  const status = area.getByRole("status");
  const update = data => field.evaluate((el, { data, physical }) => {
    if (physical && /^[a-z]+$/.test(data)) {
      const code = "Key" + data.slice(-1).toUpperCase();
      el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Process", code, keyCode: 229 }));
    }
    if (/^[a-z]$/.test(data)) el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    el.value = data;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertCompositionText", isComposing: true, data }));
  }, { data, physical });
  const end = (data, target = field) => target.evaluate((el, data) => {
    el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data }));
  }, data);
  for (const [mode, example] of [
    ["下の句当て", lower], ["決まり字", lower], ["作者当て", "ariharanonarihiraasonn"],
    ["一首通し", keys(item.segments)], ["百首通し", keys(pilot[0].segments)],
  ]) {
    const hundred = mode === "百首通し";
    const memory = !hundred && mode !== "一首通し";
    const poem = hundred ? pilot[0] : item;
    const begin = async () => {
      await button(area, mode).click();
      if (hundred) await button(area, "第1番から始める").click();
      else {
        await area.getByLabel("歌番号").fill("17");
        await area.locator(".ogura-menu li button").click();
      }
    };
    await begin();
    if (memory) {
      await update("x");
      await emptyTextbox(field);
      await end("");
      await checkGuide(area, "", "");
      assert.equal(await status.innerText(), "");
      await update("x");
      await end("x");
      await checkGuide(area, "", "");
      assert.match(await status.innerText(), /ミス/);
    }
    if (mode === "下の句当て" || mode === "作者当て") {
      await update("k");
      await update("ka");
      if (mode === "作者当て") {
        await checkGuide(area, "a", "あ");
        assert.match(await status.innerText(), /ミス/);
        await end("ka");
        assert.match(await status.innerText(), /ミス/);
        await page.keyboard.insertText("r");
        await checkGuide(area, "ar", "あ");
        assert.equal(await status.innerText(), "");
      } else {
        await checkGuide(area, "ka", "か");
        assert.equal(await status.innerText(), "");
        await update("kax");
        await checkGuide(area, "ka", "か");
        assert.match(await status.innerText(), /ミス/);
        await end("kax");
      }
      await button(area, "練習を閉じる").click();
      await begin();
    }
    if (!memory) {
      // The last vowel and the next phrase's initial k arrive together.
      const first = keys([poem.segments[0]]);
      await typeKeys(area, first.slice(0, -1));
      const pair = first.slice(-1) + "k";
      await update(pair[0]);
      await update(pair);
      await end(pair);
      await checkPhrase(area, poem, 1, "k");
      await button(area, "練習を閉じる").click();
      await begin();
      await checkPhrase(area, poem);
    }
    const before = await writes();
    const original = await field.elementHandle();
    if (mode === "下の句当て") await checkLowerPrefix(area, update);
    for (let i = mode === "下の句当て" ? 5 : 1; i < example.length; i++) await update(example.slice(0, i));
    if (memory) assert.equal(await typed(area), example.slice(0, -1));
    else {
      assert.equal(await typed(area), keys(poem.segments.slice(-1)).slice(0, -1));
      assert.equal(await area.locator(".prompt-cursor").textContent(), example.slice(-1));
      assert.equal(await area.locator(".classic-lines > p:last-child").getAttribute("aria-current"), "step");
    }
    assert.equal(await writes(), before);
    assert.equal(await area.locator(".ogura-commentary").count(), 0);
    if (memory) assert.equal(await area.locator(`a[href="${path}/17/story"]`).count(), 0);
    await update(example);
    assert.equal(await field.count(), 0);
    await checkResult(area, poem, mode, memory ? "自力で正解" : "手本使用");
    assert.equal(await writes(), before + 1);
    await end(example, original);
    await button(area, "縦書き").click();
    assert.equal(await writes(), before + 1);
    await button(area, hundred ? "次へ" : "もう一度").click();
    await original.evaluate((el, data) => {
      el.value = data;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data }));
    }, example);
    await original.dispose();
    assert.equal(await typed(area), "");
    if (!memory) await checkPhrase(area, hundred ? pilot[1] : item);
    assert.equal(await status.innerText(), "");
    if (mode === "下の句当て" || mode === "作者当て") {
      const author = mode === "作者当て" ? example : undefined;
      if (!useWebKit && !physical) await nativeComposition(area, author);
      else await checkKanaConversion(area, update, end, author);
    } else if (mode === "決まり字" && !physical) {
      await typeKeys(area, lower.slice(0, -1));
      await update("k");
      assert.equal(await typed(area), lower.slice(0, -1));
      await update("ka");
      await checkResult(area, item, mode, "自力で正解", true);
    }
    await button(area, "練習を閉じる").click();
  }
  assert.deepEqual(errors, []);
  await context.close();
}

async function memoryModes(area) {
  const item = additions.find(poem => poem.number === 17);
  const rows = area.locator(".ogura-menu li button");
  for (const author of [true, false]) {
    await button(area, author ? "作者当て" : "決まり字").click();
    assert.equal(await rows.count(), 10);
    assert.equal(await area.getByLabel("作者名・読み").count(), 0);
    assert.equal(await area.getByLabel("上の句・読み").count(), author ? 1 : 0);
    await area.getByLabel("歌番号").fill("17");
    assert.equal(await rows.count(), 1);
    const example = author ? "ariwaranonarihiraasonn" : keys(item.segments.slice(3));
    async function concealed() {
      const html = await area.evaluate(el => el.outerHTML);
      const accessible = await area.ariaSnapshot();
      const forbidden = [item.author, item.authorReading, "ありわらのなりひらあそん", example, "ariharanonarihiraasonn"];
      if (!author) forbidden.push(...item.segments.flatMap(p => [p.text, p.reading]));
      for (const value of forbidden) assert.ok(!html.includes(value) && !accessible.includes(value), value);
      assert.doesNotMatch(html, /maxlength|ローマ字例|data:/);
    }
    await concealed();
    await rows.click();
    if (!author) {
      assert.match(await area.innerText(), /競技用ではありません/);
      assert.doesNotMatch(await area.evaluate(el => el.outerHTML), /第17番|ogura-017/);
    }
    await concealed();
    const prefix = example.slice(0, 4);
    const kana = author ? "あり" : "から";
    await typeKeys(area, prefix + "!");
    await button(area, "縦書き").click();
    await checkGuide(area, prefix, kana);
    assert.match(await area.getByRole("status").innerText(), /ミス/);
    await concealed();
    await button(area, "答えを見る").click();
    await checkGuide(area, prefix, kana, example.slice(4));
    await attribution(area, item);
    if (author) {
      assert.ok((await area.innerText()).includes(item.authorReading));
      assert.equal(await area.locator(".ogura-reading").textContent(), "ありわらのなりひらあそん");
    }
    assert.ok(await area.page().evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await button(area, "横書き").click();
    await typeKeys(area, example.slice(4));
    await checkResult(area, item, author ? "作者当て" : "決まり字", "手本使用");
    await button(area, "もう一度").click();
    await checkGuide(area, "", "");
    await concealed();
    if (author) {
      const keyboard = area.page().keyboard;
      await typeKeys(area, example.slice(0, -2));
      await keyboard.down("n");
      await keyboard.down("n");
      await keyboard.up("n");
      await checkGuide(area, example.slice(0, -1), "ありわらのなりひらあそ");
      await typeKeys(area, "n");
    } else await typeKeys(area, example);
    await checkResult(area, item, author ? "作者当て" : "決まり字", "自力で正解");
    await button(area, "もう一度").dblclick();
    await checkGuide(area, "", "");
    assert.equal(await area.getByRole("status").innerText(), "");
    assert.ok(await button(area, "答えを見る").isVisible());
    await concealed();
    await typeKeys(area, example[0]);
    await checkGuide(area, example[0], author ? "あ" : "");
    await concealed();
    if (author) {
      await typeKeys(area, "riharanonarihiraason");
      await checkGuide(area, "ariharanonarihiraason", item.authorReading.slice(0, -1));
      await typeKeys(area, "n");
      await checkResult(area, item, "作者当て", "自力で正解");
    }
    await button(area, "練習を閉じる").click();
    assert.match(await area.innerText(), /ヒントなしで正解\s+1 \/ 100首/);
  }
  const longest = additions.find(poem => poem.number === 76);
  await button(area, "作者当て").click();
  await selectPoemByNumber(area, longest.number);
  await typeKeys(area, keys([{ reading: longest.authorReading }]));
  await checkResult(area, longest, "作者当て", "自力で正解");
  await checkResultDirections(area, longest);
  await button(area, "練習を閉じる").click();
}

async function inOtherTab(page, play) {
  const other = await page.context().newPage();
  other.setDefaultTimeout(8000);
  try {
    await other.goto(new URL(path, page.url()).href);
    const library = other.locator(".classics");
    await waitForClassics(library);
    await openMenu(library);
    return await play(library);
  } finally {
    await other.close();
    await page.bringToFront();
  }
}

async function finishFirst(library) {
  await button(library, "百首通し").click();
  await button(library, "第1番から始める").click();
  await typeKeys(library, keys(pilot[0].segments));
  await button(library, "次へ").waitFor();
  return library.page().evaluate(key => localStorage.getItem(key), progressKey);
}

async function settledScroll(page, frames = 2) {
  return page.evaluate(async frames => {
    await document.fonts.ready;
    for (let i = 0; i < frames; i++) await new Promise(resolve => requestAnimationFrame(resolve));
    return scrollY;
  }, frames);
}

async function selectPoemByNumber(area, number) {
  await area.getByLabel("歌番号").fill(String(number));
  await area.locator(".ogura-menu li button").click();
}

async function openFirstPoem(browser, origin, viewport) {
  const page = await browser.newPage({ locale: "ja-JP", viewport, reducedMotion: "reduce" });
  await page.goto(origin + path);
  const area = page.locator(".classics");
  await openMenu(area);
  await button(area, "一首通し").click();
  await selectPoemByNumber(area, 1);
  return area;
}

async function checkStartPosition(area, number, selectors) {
  const { width, height } = area.page().viewportSize();
  await settledScroll(area.page());
  const { top, bottom, boxes } = await area.evaluate((el, selectors) => {
    const top = Math.max(visualViewport.offsetTop, document.querySelector("header").getBoundingClientRect().bottom);
    const bottom = visualViewport.offsetTop + visualViewport.height;
    const boxes = selectors.map(selector => {
      const node = el.querySelector(selector);
      const rect = selector === ".prompt-done" ? [...node.getClientRects()].at(-1) : node.getBoundingClientRect();
      if (selector === ".prompt-cursor" && !parseFloat(getComputedStyle(node).borderBottomWidth))
        throw new Error("現在位置に下線がありません");
      return { selector, top: rect.top, bottom: rect.bottom, height: rect.height };
    });
    return { top, bottom, boxes };
  }, selectors);
  for (const box of boxes) {
    assert.ok(box.height && box.top >= top - 1 && box.bottom <= bottom + 1,
      `${width}×${height} 第${number}番 ${box.selector} ${box.top}–${box.bottom} outside ${top}–${bottom}`);
  }
}

async function checkFirstPhrasePosition(browser, origin) {
  const area = await openFirstPoem(browser, origin, { width: 320, height: 568 });
  const page = area.page();
  await checkStartPosition(area, 1, ['.classic-lines > p:first-child[aria-current="step"]', ".ogura-typing input"]);
  await button(area, "縦書き").dispatchEvent("click");
  await settledScroll(page);
  const paper = area.locator('.classic-paper[data-vertical="true"]');
  assert.ok(await paper.evaluate(el => el.scrollWidth <= el.clientWidth && getComputedStyle(el.querySelector("p")).fontSize === "16px"),
    "320×568 縦書きの五句が16pxで紙面に収まる");
  await page.close();
}

async function checkShortPhrasePosition(browser, origin) {
  const area = await openFirstPoem(browser, origin, { width: 320, height: 193 });
  const page = area.page();
  await checkPosition("横書き", 0);
  // Five wrapped rows must leave the first phrase and guide visible below the sticky header.
  await page.setViewportSize({ width: 224, height: 365 });
  await checkPosition("横書き", 0, false, "", pilot[0], "sticky");
  await page.setViewportSize({ width: 320, height: 193 });
  await settledScroll(page);
  await typeKeys(area, "!");
  await checkPosition("横書き", 0, true);
  await page.setViewportSize({ width: 640, height: 360 });
  await button(area, "縦書き").focus();
  await page.keyboard.press("Enter");
  assert.ok(await typingField(area).evaluate(el => document.activeElement === el));
  await page.setViewportSize({ width: 640, height: 193 });
  await settledScroll(page);
  await typeKeys(area, "akinotano");
  await checkPosition("縦書き", 1);
  await page.setViewportSize({ width: 640, height: 160 });
  await checkPosition("縦書き", 1);
  await page.setViewportSize({ width: 640, height: 193 });
  await settledScroll(page);
  await typeKeys(area, "!");
  await checkPosition("縦書き", 1, true);
  await button(area, "横書き").focus();
  await page.keyboard.press("Enter");
  await checkPosition("横書き", 1, true);
  await typeKeys(area, "k"); // Clear the notice without leaving the second phrase.
  await page.setViewportSize({ width: 320, height: 160 });
  await settledScroll(page);
  await typeKeys(area, "!");
  await checkPosition("横書き", 1, true, "k");

  // The eight-character fifth phrase must not push 長月の out of view.
  const item = additions.find(poem => poem.number === 21);
  await page.setViewportSize({ width: 320, height: 568 });
  await button(area, "練習を閉じる").click();
  await selectPoemByNumber(area, item.number);
  await button(area, "縦書き").focus();
  await page.keyboard.press("Enter");
  await page.setViewportSize({ width: 320, height: 160 });
  await settledScroll(page);
  await typeKeys(area, keys(item.segments.slice(0, 2)));
  await typeKeys(area, "!");
  await checkPosition("縦書き", 2, true, "", item);
  await page.setViewportSize({ width: 320, height: 120 });
  await checkPosition("縦書き", 2, true, "", item);

  await page.setViewportSize({ width: 320, height: 160 });
  await typeKeys(area, "n"); // Clear the notice before leaving the field.
  await checkPosition("縦書き", 2, false, "n", item);
  await page.keyboard.press(tabToButton);
  await page.setViewportSize({ width: 320, height: 120 });
  await settledScroll(page);
  assert.ok(await button(area, "練習を閉じる").evaluate(el => document.activeElement === el));
  await page.keyboard.press(`Shift+${tabToButton}`);
  await typeKeys(area, "a");
  await checkPosition("縦書き", 2, false, "na", item);

  // Spelling ん as xn wraps the guide before the first phrase ends.
  const izumi = additions.find(poem => poem.number === 56);
  await page.setViewportSize({ width: 320, height: 568 });
  await button(area, "練習を閉じる").click();
  await selectPoemByNumber(area, izumi.number);
  await page.setViewportSize({ width: 180, height: 160 });
  await settledScroll(page);
  const guideLines = () => area.locator(".prompt-guide").evaluate(el =>
    Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)));
  await typeKeys(area, "arazara");
  await checkPosition("横書き", 0, false, "arazara", izumi);
  assert.equal(await guideLines(), 1);
  await typeKeys(area, "x");
  await checkPosition("横書き", 0, false, "arazarax", izumi, "static", "n");
  assert.equal(await guideLines(), 2);
  await typeKeys(area, "n");
  await checkPhrase(area, izumi, 1);
  await page.close();

  async function checkPosition(direction, index, miss = false, roman = "", poem = pilot[0], headerPosition = "static", remaining) {
    await settledScroll(page);
    await checkPhrase(area, poem, index, roman, remaining);
    assert.equal(await area.locator(".classic-paper").getAttribute("data-vertical"), String(direction === "縦書き"));
    const { width, height } = page.viewportSize();
    assert.ok(await area.evaluate((el, { miss, headerPosition }) => {
      const rect = selector => el.querySelector(selector).getBoundingClientRect();
      const current = el.querySelector('.classic-paper [aria-current="step"]');
      const phrase = current.getBoundingClientRect();
      const guide = rect(".prompt-guide");
      const header = document.querySelector("header");
      if (getComputedStyle(header).position !== headerPosition) return false;
      const top = Math.max(0, visualViewport.offsetTop, header.getBoundingClientRect().bottom);
      const bottom = visualViewport.offsetTop + visualViewport.height;
      const visible = box => box.height > 0 && box.top >= top && box.bottom <= bottom &&
        box.width > 0 && box.left >= 0 && box.right <= innerWidth;
      if (!visible(phrase) || !visible(guide) || !visible(rect(".prompt-cursor")) || phrase.bottom > guide.top) return false;
      if (![...current.children].every(span => visible(span.getBoundingClientRect()))) return false;
      if (rect(".classic-paper").bottom > rect(".prompt-roman").top) return false;
      const status = el.querySelector('.ogura-typing [role="status"]');
      const notice = status.getBoundingClientRect();
      return !miss || (status.textContent.includes("ミス") && visible(notice) &&
        (notice.left >= guide.right || notice.top >= guide.bottom));
    }, { miss, headerPosition }), `${width}×${height} ${direction} 第${poem.number}番の第${index + 1}句とガイド${miss ? "・ミス表示" : ""}`);
  }
}

async function checkTypingPosition(area, label, miss = false) {
  await settledScroll(area.page());
  const bounds = await area.locator(".ogura-typing").evaluate((board, miss) => {
    const field = board.querySelector("input");
    const offset = Math.max(0, visualViewport.pageTop - scrollY);
    const top = Math.max(offset, document.querySelector("header").getBoundingClientRect().bottom);
    const bottom = offset + visualViewport.height;
    const boxes = {};
    for (const selector of [".ogura-reading > span", ".prompt-done"]) {
      const text = board.querySelector(selector).firstChild;
      const range = document.createRange();
      range.setStart(text, text.length - 1);
      range.setEnd(text, text.length);
      boxes[selector] = range.getBoundingClientRect().toJSON();
    }
    const input = field.getBoundingClientRect();
    if (miss) {
      const range = document.createRange();
      range.selectNodeContents(board.querySelector('[role="status"]'));
      boxes.notice = range.getBoundingClientRect().toJSON();
    }
    if ((boxes.notice ?? input).bottom - input.top <= bottom - top) boxes.input = input.toJSON();
    return { focused: document.activeElement === field, top, bottom, boxes };
  }, miss);
  assert.ok(bounds.focused, label);
  for (const [name, rect] of Object.entries(bounds.boxes)) {
    assert.ok(rect.height && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1,
      `${label} ${name} ${rect.top}–${rect.bottom} outside ${bounds.top}–${bounds.bottom}`);
  }
}

async function wrappedAnswers(browser, origin, width, height, short, font = "100%") {
  const context = await browser.newContext({ viewport: { width, height }, locale: "ja-JP", hasTouch: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + path);
  const area = page.locator(".classics");
  await waitForClassics(area);
  await page.evaluate(size => { document.documentElement.style.fontSize = size; }, font);
  await openMenu(area);
  for (const [number, mode] of [[76, "作者当て"], [21, "下の句当て"], [21, "決まり字"]]) {
    const label = `${width}×${short} ${font} 第${number}番 ${mode}`;
    const item = additions.find(poem => poem.number === number);
    const reading = mode === "作者当て" ? item.authorReading : item.segments.slice(3).map(p => p.reading).join("");
    const prefix = keys([{ reading }]).slice(0, -1);
    await button(area, mode).click();
    await settledScroll(page);
    assert.equal(await button(area, mode).getAttribute("aria-pressed"), "true", label + " 検査の前提: モード選択");
    await area.getByLabel("歌番号").fill(String(number));
    await area.locator(".ogura-menu li button").click();
    await typingField(area).tap();
    await page.setViewportSize({ width, height: short });
    const initial = await settledScroll(page);
    await page.keyboard.insertText(prefix[0]);
    assert.equal(await settledScroll(page), initial, label + " 初打で不要なスクロール");
    for (const key of prefix.slice(1)) await page.keyboard.insertText(key);
    await checkTypingPosition(area, label);
    await page.keyboard.insertText("1");
    await checkGuide(area, prefix, reading.slice(0, -1));
    assert.match(await area.getByRole("status").innerText(), /ミス/);
    await checkTypingPosition(area, label, true);
    if (number === 76) {
      // Reopen the keyboard with the answer already wrapped.
      await page.setViewportSize({ width, height });
      await settledScroll(page);
      await page.evaluate(() => scrollBy(0, -100));
      await page.setViewportSize({ width, height: short });
      await checkTypingPosition(area, label + " 再縮小", true);
      if (width === 390) {
        // Scrolling up to read the poem does not blur the field.
        await page.evaluate(() => scrollTo(0, 0));
        await inOtherTab(page, finishFirst);
        assert.equal(await settledScroll(page), 0, "進捗更新で入力欄へ戻った");
        assert.ok(await typingField(area).evaluate(el => el === document.activeElement));
        await page.keyboard.press(tabToButton);
        await page.evaluate(() => scrollTo(0, 0));
        await page.setViewportSize({ width, height: short - 20 });
        assert.equal(await settledScroll(page), 0, "ボタン操作中に入力欄へ戻った");
        assert.ok(await button(area, "答えを見る").evaluate(el => el === document.activeElement));
      }
    }
    await page.setViewportSize({ width, height });
    await button(area, "練習を閉じる").click();
    if (width === 390 && number === 76) {
      // The same wraps fit without the keyboard. Leave the page in place.
      await area.locator(".ogura-menu li button").click();
      const field = typingField(area);
      await field.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
      const before = await settledScroll(page);
      const lineHeight = await field.evaluate(el => el.clientHeight);
      await typeKeys(area, prefix + "1");
      await checkTypingPosition(area, "390×844 第76番", true);
      assert.ok(await field.evaluate(el => el.clientHeight) > lineHeight);
      assert.equal(await settledScroll(page), before, "画面内で折り返しただけでスクロールした");
      await button(area, "練習を閉じる").click();
    }
  }
  assert.deepEqual(errors, []);
  await context.close();
}

async function resume(page, area) {
  await button(area, "作者当て").click();
  await area.getByLabel("歌番号").fill("1");
  await area.getByLabel("状況").selectOption("fresh");
  assert.equal(await area.locator(".ogura-menu li").count(), 1);
  await inOtherTab(page, async library => {
    await button(library, "作者当て").click();
    await library.locator(".ogura-menu li button").first().click();
    await button(library, "答えを見る").click();
    await library.getByText(pilot.find(item => item.number === 1).author, { exact: true }).waitFor();
  });
  await area.getByText("条件に合う歌はありません。").waitFor();

  await button(area, "百首通し").click();
  await button(area, "第1番から始める").waitFor();
  await inOtherTab(page, finishFirst);
  await button(area, "第2番から始める").click();
  assert.match(await area.locator("h3").innerText(), /第2番/);
  const example = keys(pilot[1].segments);
  for (const interrupted of [false, true]) {
    await page.reload();
    assert.equal(new URL(page.url()).pathname, path + "/all");
    assert.match(await area.locator("h3").innerText(), /第2番/);
    await checkPhrase(area, pilot[1]);
    if (!interrupted) {
      await typeKeys(area, example.slice(0, 5));
      assert.equal(await typed(area), example.slice(0, 5));
      await typeKeys(area, example.slice(5, keys([pilot[1].segments[0]]).length));
      await checkPhrase(area, pilot[1], 1);
    }
  }
  await typeKeys(area, example);
  await button(area, "次へ").click();
  assert.match(await area.locator("h3").innerText(), /第3番/);
  await checkPhrase(area, pilot[2]);
}

// Run on the last visits in this context so the read fault stays local to these checks.
async function checkPracticeEntries(page, area, method) {
  const base = new URL(path, page.url()).href;
  const kana = method === "kana";
  const type = (text, where = area) => kana
    ? pressKana(where.locator("[data-kana-board]"), [...text].flatMap(ch => kanaKeys(ch)))
    : typeKeys(where, text);
  const answer = item => kana ? item.segments.map(p => p.reading).join("") : keys(item.segments);
  const first = answer(pilot[0]);
  const stored = () => page.evaluate(key => localStorage[key], progressKey);
  const heading = n => area.locator("h3").filter({ hasText: `第${n}番` }).waitFor();

  // Simulate a cache restore without popstate, independent of browser cache eligibility.
  const pageShow = persisted => page.evaluate(value =>
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: value })), persisted);
  await page.evaluate(key => localStorage.removeItem(key), progressKey);
  await page.goto(base + "/all");
  await heading(1);
  await type(first);
  await button(area, "次へ").waitFor();
  await pageShow(false);
  await settledScroll(page);
  assert.ok(await button(area, "次へ").isVisible());
  await pageShow(true);
  await heading(2);
  assert.equal(await typed(area), "");
  assert.equal(JSON.parse(await stored()).completed, 1);

  let afterFirst;
  for (const suffix of ["/1", "/17/author", "/all/", "/all"]) {
    const hundred = suffix.startsWith("/all");
    const author = suffix === "/17/author";
    await page.evaluate(key => localStorage.removeItem(key), progressKey);
    await page.goto(base + suffix);
    await button(area, "練習を閉じる").click();
    if (hundred) await button(area, "第1番から始める").click();
    else await selectPoemByNumber(area, author ? 17 : 1);
    if (author) {
      await button(area, "答えを見る").click();
      await type(kana ? "ありは" : "ari");
      assert.match(await area.innerText(), /在原業平/);
    } else {
      await type(first);
      await button(area, hundred ? "次へ" : "もう一度").waitFor();
    }
    const before = JSON.parse(await stored());
    if (hundred) afterFirst = await stored();
    const length = await page.evaluate(() => history.length);
    for (const step of [-2, 2]) {
      await page.evaluate(delta => history.go(delta), step);
      await page.waitForFunction(() => document.querySelector(".classics .prompt-done")?.textContent === "");
      assert.equal(page.url(), base + (step < 0 ? suffix : suffix.replace(/\/$/, "")));
      assert.equal(await page.evaluate(() => history.length), length);
      await heading(hundred ? 2 : author ? 17 : 1);
      if (author) assert.doesNotMatch(await area.innerHTML(), /在原業平|あり[はわ]ら/);
      const now = JSON.parse(await stored());
      assert.equal(now.completed, before.completed);
      assert.equal(now.lap, before.lap);
      assert.equal(Object.keys(now.entries).length, hundred ? 2 : 1);
      for (const [id, entry] of Object.entries(before.entries)) assert.deepEqual(now.entries[id], entry);
      if (step < 0) {
        const prefix = hundred ? answer(pilot[1])[0] : first[0];
        await type(prefix);
        assert.equal(await typed(area), prefix);
      }
    }
  }

  await page.addInitScript(key => {
    const read = Storage.prototype.getItem;
    let failures = Number(sessionStorage.failOguraReads);
    Storage.prototype.getItem = function (name) {
      if (name === key && failures-- > 0 && sessionStorage.failOguraReads) throw Error("read unavailable");
      return read.call(this, name);
    };
  }, progressKey);
  async function reload(value, failures) {
    await page.evaluate(([key, value, failures]) => {
      localStorage.setItem(key, value);
      sessionStorage.failOguraReads = failures;
    }, [progressKey, value, String(failures)]);
    await page.reload();
  }
  for (const count of [0, 2, 4]) {
    await reload(afterFirst, count);
    await heading(2);
    assert.equal(await area.getByRole("alert").count(), 0);
    await type(answer(pilot[1])[0]);
    assert.equal(await typed(area), answer(pilot[1])[0]);
  }
  await type(answer(pilot[1]).slice(1));
  await button(area, "次へ").waitFor();
  await reload(await stored(), Infinity);
  await area.getByRole("alert").waitFor();
  await type(first[0]);
  await page.evaluate(() => {
    delete sessionStorage.failOguraReads;
    window.dispatchEvent(new Event("focus"));
  });
  await area.getByRole("alert").waitFor({ state: "detached" });
  assert.equal(await typed(area), first[0]);
  await type(first.slice(1));
  await button(area, "次へ").click();
  await heading(3);
  await inOtherTab(page, async library => {
    await button(library, "百首通し").click();
    await button(library, "第3番から始める").click();
    await type(answer(pilot[2]), library);
    await button(library, "次へ").waitFor();
  });
  await area.getByText("3 / 100首 完了", { exact: true }).waitFor();
  await heading(3);
  for (const [value, failures] of [[afterFirst, Infinity], ["{", 0]]) {
    await reload(value, failures);
    await area.getByRole("alert").waitFor();
    await type(first);
    await button(area, "次へ").click();
    await heading(2);
    assert.equal(await stored(), value);
  }
  const poems = [...pilot, ...additions];
  const finished = JSON.stringify({
    version: 1, edition: poems.map(p => p.revision).join("."), completed: 100,
    entries: Object.fromEntries(poems.map(p => [`hundred:${p.id}:${p.revision}`,
      { day: "2026-12-30", status: "helped", usedModel: true }])),
  });
  await reload(finished, 4);
  await button(area, "新しい回を始める").waitFor();
  assert.equal(await area.locator(".ogura-typing").count(), 0);
  assert.equal(await stored(), finished);
}

async function completeAfterReadFailure(page, area, origin, recoverBefore) {
  const first = pilot.find(item => item.number === 1);
  const id = `hundred:${first.id}:${first.revision}`;
  const stored = () => page.evaluate(key => localStorage.getItem(key), progressKey);
  await page.evaluate(key => localStorage.removeItem(key), progressKey);
  await page.goto(origin + path);
  await waitForClassics(area);
  await page.clock.setFixedTime(new Date("2026-12-30T14:59:59Z"));
  await openMenu(area);
  await button(area, "作者当て").click();
  await area.locator(".ogura-menu li button").nth(1).click();
  await button(area, "練習を閉じる").click();
  await button(area, "百首通し").click();
  const initial = JSON.parse(await stored());
  assert.ok(initial.recordId && !initial.lap);

  // Only A loses read access. B can still save the first poem in this record.
  const restore = await page.evaluateHandle(key => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (name) {
      if (name === key) throw Error("read unavailable");
      return read.call(this, name);
    };
    window.dispatchEvent(new Event("focus"));
    return () => { Storage.prototype.getItem = read; };
  }, progressKey);
  const alert = area.getByRole("alert");
  await alert.waitFor();
  await button(area, "第1番から始める").click();
  assert.doesNotMatch(await alert.innerText(), /続けられます|再読み込み/);
  const other = await inOtherTab(page, finishFirst);
  const prior = JSON.parse(other);
  assert.equal(prior.recordId, initial.recordId);
  assert.equal(prior.completed, 1);
  assert.equal(prior.entries[id].day, "2026-12-30");
  await page.clock.setFixedTime(new Date("2026-12-30T15:00:00Z"));
  const example = keys(first.segments);
  await typeKeys(area, example.slice(0, -1));
  await checkPhrase(area, first, 4, keys(first.segments.slice(-1)).slice(0, -1));
  if (recoverBefore) await restore.evaluate(fn => fn());
  await typeKeys(area, example.slice(-1));
  if (recoverBefore) {
    await button(area, "次へ").click();
  } else {
    const reload = button(area, "進捗を再読み込み");
    await reload.waitFor();
    assert.ok(await reload.evaluate(el => el.getBoundingClientRect().height >= 44));
    assert.match(await alert.innerText(), /進捗を読み込めませんでした。そのため、今回の回答は記録していません。/);
    assert.doesNotMatch(await area.innerText(), /手本使用|次へ|練習を閉じる/);
    await hidden(area, first);
    assert.equal(await area.locator(".ogura-typing, .classic-paper, .ogura-menu").count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await reload.click();
    assert.match(await alert.innerText(), /まだ進捗を読み込めません/);
    await reload.focus();
    await page.keyboard.down("Enter");
    await restore.evaluate(fn => fn());
    await page.evaluate(([key, newValue]) => {
      window.dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: localStorage }));
      window.dispatchEvent(new Event("focus"));
    }, [progressKey, other]);
    await page.keyboard.down("Enter"); // Repeating the held key must not dismiss the error.
    await page.keyboard.up("Enter");
    await reload.click();
    await button(area, "第2番から始める").waitFor();
    assert.equal(await stored(), other);
    await button(area, "第2番から始める").click();
  }
  await restore.dispose();
  assert.match(await area.locator("h3").innerText(), /第2番/);
  const current = JSON.parse(await stored());
  assert.equal(current.completed, 1);
  assert.equal(current.lap, prior.lap);
  assert.equal(current.entries[id].day, recoverBefore ? "2026-12-31" : "2026-12-30");
}

// Hold both activation gestures on "resume" while another tab finishes the lap.
async function holdResume(context, url, keyboard) {
  const tab = await context.newPage();
  tab.setDefaultTimeout(8000);
  await tab.goto(new URL(path, url).href);
  const area = tab.locator(".classics");
  await waitForClassics(area);
  await openMenu(area);
  await button(area, "百首通し").click();
  const resume = button(area, "第100番から始める");
  if (keyboard) {
    await resume.focus();
    await tab.keyboard.down("Space");
  } else {
    await resume.hover();
    await tab.mouse.down();
  }
  return async () => {
    const restart = button(area, "新しい回を始める");
    await restart.waitFor();
    if (keyboard) await tab.keyboard.up("Space");
    else await tab.mouse.up();
    assert.equal(await tab.evaluate(k => JSON.parse(localStorage.getItem(k)).completed, progressKey), 100);
    assert.ok(await restart.isVisible());
    await tab.close();
  };
}

// resume() leaves the third poem open, after two completions in different tabs.
async function finishHundred(page, area) {
  for (const item of [pilot[2], ...additions]) {
    const number = item.number;
    if ([34, 99, 100].includes(number)) {
      await page.reload();
      assert.equal(new URL(page.url()).pathname, path + "/all");
    }
    assert.ok((await area.locator("h3").innerText()).includes(`第${number}番`));
    const example = keys(item.segments);
    await checkPhrase(area, item);
    const release = number === 100 ? [
      await holdResume(page.context(), page.url(), true),
      await holdResume(page.context(), page.url(), false),
    ] : [];
    if (release.length) await page.bringToFront();
    await typeKeys(area, example);
    for (const finish of release) await finish();
    if ([17, 18, 100].includes(number)) {
      const sheet = area.locator(".ogura-result");
      await sheet.waitFor();
      await checkCommentary(sheet, item, number !== 18);
    }
    if (number !== 100) await button(area, "次へ").click();
  }
  await area.getByText("百首通しを完走しました", { exact: true }).waitFor();
  await page.reload();
  assert.equal(new URL(page.url()).pathname, path + "/all");
  await area.getByText("百首通しを完走しました", { exact: true }).waitFor();
  assert.equal(await typingField(area).count(), 0);
  await area.getByText("再開できるのは新しい回だけです。歌ごとの記録と「苦手な歌」は残ります。", { exact: true }).waitFor();
  await button(area, "新しい回を始める").click();
  assert.match(await area.locator("h3").innerText(), /第1番/);
  await checkPhrase(area, pilot[0]);
  await area.getByText("0 / 100首 完了", { exact: true }).waitFor();
  await typeKeys(area, keys(pilot[0].segments));
  await button(area, "次へ").waitFor();
  await button(area, "練習を閉じる").click();
  await page.reload();
  await waitForClassics(area);
  await openMenu(area);
  await button(area, "百首通し").click();
  await button(area, "第2番から始める").click();
  assert.match(await area.locator("h3").innerText(), /第2番/);
}

// Recreating the same first attempt after a deletion can produce identical JSON.
async function restartAfterDeletion(page, area, clear) {
  await page.evaluate(key => localStorage.removeItem(key), progressKey);
  await page.goto(new URL(path, page.url()).href);
  await waitForClassics(area);
  await openMenu(area);
  await button(area, "百首通し").click();
  await button(area, "第1番から始める").click();
  await page.evaluate(key => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key) {
        Storage.prototype.setItem = write;
        throw Error("write unavailable");
      }
      return write.call(this, name, value);
    };
  }, progressKey);
  await typeKeys(area, keys(pilot[0].segments));
  await area.getByRole("alert").waitFor();
  await button(area, "練習を閉じる").click();
  await button(area, "一人練習　閉じる").click();

  const other = await page.context().newPage();
  try {
    await other.goto(new URL(path, page.url()).href);
    await other.evaluate(([key, all]) => all ? localStorage.clear() : localStorage.removeItem(key), [progressKey, clear]);
    const library = other.locator(".classics");
    await waitForClassics(library);
    await openMenu(library);
    await button(library, "百首通し").click();
    await button(library, "第1番から始める").click();
    await typingField(library).waitFor();
  } finally {
    await other.close();
  }
  await page.bringToFront();
  await openMenu(area);
  await button(area, "百首通し").click();
  assert.equal(await area.getByRole("button", { name: /第\d+番から始める/ }).innerText(), "第1番から始める");
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).completed, progressKey), 0);
}

async function visitLibrary(page, method) {
  await page.locator(`main a[href="${libraryPath}"]`).click();
  await page.getByRole("heading", { level: 1, name: "長文打ち", exact: true }).waitFor();
  assert.equal(await button(page, method).getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator(`.classics, .ogura-menu, main a[href="${path}"], main a[href="/karuta"]`).count(), 0);
  const files = readdirSync("data/practice").filter(file => file.endsWith(".json"));
  const links = page.locator(`main a[href^="${libraryPath}/"]`);
  assert.deepEqual((await links.evaluateAll(list => list.map(a => a.pathname))).sort(),
    files.map(file => libraryPath + "/" + file.slice(0, -5)).sort());
  if (!files.length) await page.getByText("ただいま原稿を準備しています。", { exact: true }).waitFor();
  return links;
}

// Include JIS-only codes such as IntlRo (ろ) on the focused practice board.
function pressKana(board, strokes) {
  return board.evaluate((target, strokes) => {
    for (const { code, shift } of strokes) {
      const event = new KeyboardEvent("keydown", { code, key: "?", shiftKey: shift, bubbles: true, cancelable: true });
      Object.defineProperty(event, "timeStamp", { value: performance.now() });
      target.dispatchEvent(event);
    }
  }, strokes);
}

async function checkKanaScroll(area, board) {
  const page = area.page();
  async function scrollToEdge(selector) {
    await settledScroll(page);
    const y = await board.evaluate((node, selector) => {
      if (document.activeElement !== node) throw new Error("かな盤にフォーカスがありません");
      const el = node.querySelector(selector);
      const edge = selector === ".kana-hint" ? innerHeight : document.querySelector("header").getBoundingClientRect().bottom;
      scrollBy({ top: el.getBoundingClientRect().bottom - edge + 2, behavior: "instant" });
      if (Math.abs(el.getBoundingClientRect().bottom - edge + 2) > 1) throw new Error(selector + " を端に配置できません");
      return scrollY;
    }, selector);
    assert.equal(await settledScroll(page), y, "手動スクロール中にかな盤へ戻った");
  }

  await page.setViewportSize({ width: 320, height: 568 });
  await openMenu(area);
  await button(area, "一首通し").click();
  await selectPoemByNumber(area, 1);
  await scrollToEdge(".prompt-cursor");
  await page.keyboard.press("3");
  await checkStartPosition(area, 1, [".prompt-cursor", ".kana-hint b"]);
  assert.equal(await board.locator(".prompt-cursor").textContent(), "き");
  assert.equal(await board.locator(".kana-hint b").innerText(), "き（G）");
  const before = await settledScroll(page);
  await page.keyboard.press("g");
  assert.equal(await settledScroll(page), before, "表示中のかな盤が動いた");
  await button(area, "練習を閉じる").click();

  await button(area, "作者当て").click();
  await selectPoemByNumber(area, 76);
  await pressKana(board, [...kanaKeys("ほ"), ...kanaKeys("っ")]);
  await scrollToEdge(".prompt-done");
  await page.keyboard.press("d");
  await checkStartPosition(area, 76, [".prompt-done"]);
  assert.equal(await board.locator(".prompt-guide").textContent(), "ほっし");
  assert.equal(await board.locator(".prompt-cursor, .kana-hint b").count(), 0);
  await button(area, "答えを見る").focus();
  await page.evaluate(() => scrollTo(0, 0));
  await page.keyboard.press("a");
  assert.equal(await settledScroll(page), 0, "ボタン操作中にかな盤へ戻った");
  await button(area, "練習を閉じる").click();

  await selectPoemByNumber(area, 76);
  await page.setViewportSize({ width: 320, height: 360 });
  await page.evaluate(() => { document.documentElement.style.fontSize = "125%"; });
  await button(area, "答えを見る").click();
  for (let i = 0; i < 2; i++) {
    await scrollToEdge(".kana-hint");
    await page.keyboard.press("a");
    await checkStartPosition(area, 76, [".prompt-cursor", ".kana-hint b", "[data-kana-board] [aria-live]"]);
    assert.equal(await board.locator("[aria-live]").innerText(), "ミス！ もう一度");
    assert.ok(await board.evaluate(el => el.querySelector("[aria-live]").getBoundingClientRect().top >=
      el.querySelector(".kana-hint").getBoundingClientRect().bottom), "ミス表示が折り返していない");
  }
}

async function checkKanaNotices(area, board) {
  const page = area.page();
  const author = additions.find(item => item.number === 76);
  const strokes = [...author.authorReading].flatMap(ch => kanaKeys(ch)).slice(0, 32);
  const prefix = strokes.map(key => key.label).join("");
  async function checkNotice(selector, message, accepted) {
    await checkStartPosition(area, 76, accepted ? [".prompt-done", selector] : [selector]);
    assert.equal(await area.locator(selector).textContent(), message);
    assert.equal(await board.locator(".prompt-guide").textContent(), accepted);
    assert.equal(await board.locator(".prompt-cursor, .kana-hint [id]").count(), 0);
    assert.equal(await board.getAttribute("aria-describedby"), null);
  }
  for (const [height, font] of [[212, "125%"], [320, "200%"]]) {
    await page.setViewportSize({ width: 320, height: 568 });
    await selectPoemByNumber(area, 76);
    await page.evaluate(size => { document.documentElement.style.fontSize = size; }, font);
    await page.setViewportSize({ width: 320, height });
    await settledScroll(page);
    await page.keyboard.press("a");
    await checkNotice("[data-kana-board] [aria-live]", "ミス！ もう一度", "");
    for (const stroke of strokes) await pressKana(board, [stroke]);
    await settledScroll(page);
    for (let i = 0; i < 2; i++) {
      if (i) await page.evaluate(() => scrollBy(0, -50));
      await page.keyboard.press("a");
      await checkNotice("[data-kana-board] [aria-live]", "ミス！ もう一度", prefix);
    }
    await board.dispatchEvent("compositionstart");
    await checkNotice(".kana-hint [role=status]", "IMEをオフにしてください。", prefix);
    await board.dispatchEvent("compositionend");
    await page.keyboard.press("Escape");
  }
}

async function checkWrappedKana(browser, origin) {
  const viewport = { width: 1160, height: 860 };
  const page = await browser.newPage({ locale: "ja-JP", viewport, reducedMotion: "reduce" });
  await page.goto(origin + path);
  const area = page.locator(".classics");
  await button(area, "かな入力（JIS）").click();
  const board = area.locator("[data-kana-board]");
  for (const [number, mode] of [[76, "作者当て"], [12, "下の句当て"]]) {
    const item = additions.find(poem => poem.number === number);
    const reading = mode === "作者当て" ? item.authorReading : item.segments.slice(3).map(p => p.reading).join("");
    await openMenu(area);
    await button(area, mode).click();
    await selectPoemByNumber(area, number);
    await page.setViewportSize({ width: 180, height: 160 });
    await settledScroll(page);
    await button(area, "答えを見る").evaluate(el => el.click());
    if (number === 76) {
      await page.keyboard.press("a");
      await checkStartPosition(area, number, [".prompt-cursor"]);
      assert.match(await board.innerText(), /ミス/);
    }
    for (const [i, stroke] of [...reading].flatMap(ch => kanaKeys(ch)).entries()) {
      await settledScroll(page);
      assert.ok(await board.locator(".prompt-cursor").evaluate((el, label) => {
        const rect = el.getBoundingClientRect(); // Includes the underline border.
        const top = Math.max(visualViewport.offsetTop, document.querySelector("header").getBoundingClientRect().bottom);
        return el.textContent === label && rect.height && parseFloat(getComputedStyle(el).borderBottomWidth) > 0 &&
          rect.top >= top && rect.bottom <= visualViewport.offsetTop + visualViewport.height;
      }, stroke.label), `第${number}番 ${mode} ${i + 1}打目の「${stroke.label}」と下線`);
      await pressKana(board, [stroke]);
    }
    await checkResult(area, item, mode, "手本使用");
    await page.setViewportSize(viewport);
    await button(area, "練習を閉じる").click();
  }
  await checkKanaScroll(area, board);
  await page.keyboard.press("Escape");
  await checkKanaNotices(area, board);
  await page.close();
}

async function kanaExercises(page, area) {
  const board = area.getByRole("group", { name: "かな入力の練習盤" });
  const hint = board.locator(".kana-hint b");
  const typeKana = reading => pressKana(board, [...reading].flatMap(ch => kanaKeys(ch)));
  const focused = async () => {
    assert.ok(await board.evaluate(el => document.activeElement === el && el.tabIndex === 0));
    assert.equal(await board.locator(".kana-return").isVisible(), false);
    assert.equal(await area.locator("input, .practice-method").count(), 0);
    await checkGuideLayout(area);
  };
  const concealed = async (accepted, forbidden) => {
    await focused();
    assert.equal(await board.getAttribute("aria-describedby"), null);
    assert.equal(await board.locator(".prompt-guide").textContent(), accepted);
    assert.equal(await area.locator(".prompt-cursor, .kana-hint b, [aria-current=step], progress, [role=progressbar], [aria-valuemax]").count(), 0);
    for (const text of [await area.innerHTML(), await area.ariaSnapshot()]) {
      assert.doesNotMatch(text, /次のキー|濁点|残り|Shift ＋|゛/);
      assert.doesNotMatch(text, forbidden);
    }
  };
  await openMenu(area);
  const today = await openToday(area);
  await focused();
  assert.ok(await hint.isVisible());
  await typeKana(today.segments.map(p => p.reading).join(""));
  await checkResult(area, today, "一首通し", "手本使用");
  await button(area, "もう一度").click();
  await page.keyboard.press("Escape");
  await button(area, "百首通し").click();
  await button(area, "第1番から始める").click();
  await focused();
  await checkSingleLine(page);
  await page.keyboard.type("3gkq"); // あきのた
  await button(area, "縦書き").click();
  await focused();
  const current = area.locator('.classic-lines [aria-current="step"] .classic-reading');
  assert.equal(await current.textContent(), "あきのたの");
  assert.equal(await typed(area), "あきのた");
  assert.equal(await hint.innerText(), "の（K）");
  await page.keyboard.press("k");
  assert.equal(await current.textContent(), "かりおのいおの");
  assert.equal(await board.locator(".prompt-guide").textContent(), "かりおのいおの");
  assert.equal(await typed(area), "");
  assert.equal(await hint.innerText(), "か（T）");
  await typeKana(pilot[0].segments.slice(1).map(p => p.reading).join(""));
  await checkResult(area, pilot[0], "百首通し", "手本使用");
  await button(area, "次へ").click();
  assert.equal(await current.textContent(), pilot[1].segments[0].reading);
  await page.keyboard.press("Escape");

  await button(area, "下の句当て").click();
  const viewport = page.viewportSize();
  if (viewport.width === 320) {
    await page.setViewportSize({ width: 320, height: 568 });
    await selectPoemByNumber(area, 23);
    await checkStartPosition(area, 23, [".classic-sheet h3", ".classic-paper", "[data-kana-board]"]);
    assert.match(await area.locator(".classic-paper").innerText(), /月見れば/);
    await page.keyboard.type("0tb"); // わ・か・濁点待ちで誤打
    assert.equal(await typed(area), "わか");
    assert.match(await board.innerText(), /ミス/);
    await button(area, "練習を閉じる").click();
    assert.equal(await area.locator(".ogura-menu").count(), 1);
    await page.setViewportSize(viewport);
  }
  await selectPoemByNumber(area, 1);
  await concealed("", /わが衣手|わがころ|つゆにぬれ/);
  await page.keyboard.press(tabToButton);
  assert.ok(await board.locator(".kana-return").isVisible());
  await page.keyboard.press("0");
  assert.equal(await typed(area), "");
  await board.click();
  await page.keyboard.type("0tb"); // わ・か・濁点の代わりに「こ」
  await button(area, "縦書き").click();
  await hidden(area, pilot[0]);
  await concealed("わか", /わが衣手|わがころ|つゆにぬれ/);
  assert.match(await board.innerText(), /ミス/);
  await button(area, "答えを見る").click();
  await focused();
  assert.match(await board.innerText(), /濁点/);
  await page.keyboard.press("[");
  assert.equal(await typed(area), "わか゛");
  const lower = pilot[0].segments.slice(3).map(p => p.reading).join("");
  await typeKana(lower.slice(2));
  await checkResult(area, pilot[0], "下の句当て", "手本使用");
  await button(area, "もう一度").click();
  await concealed("", /わが衣手|わがころ|つゆにぬれ/);
  await page.keyboard.press("Escape");

  await button(area, "決まり字").click();
  await selectPoemByNumber(area, 1);
  await concealed("", /天智天皇|秋の田の|わが衣手/);
  await typeKana(lower);
  await checkResult(area, pilot[0], "決まり字", "自力で正解");
  await button(area, "練習を閉じる").click();

  await button(area, "作者当て").click();
  await selectPoemByNumber(area, 17);
  const item = additions.find(poem => poem.number === 17);
  const author = /在原業平|ありはら|ありわら|なりひら|あそん/;
  await page.keyboard.type("3l0");
  await concealed("ありわ", author);
  await button(area, "答えを見る").click();
  await button(area, "縦書き").click();
  await focused();
  assert.equal(await board.locator(".prompt-guide").textContent(), "ありわらのなりひらあそん");
  await page.keyboard.type("okulvo3cy");
  assert.equal(await board.count(), 0);
  await checkResult(area, item, "作者当て", "手本使用");
  await button(area, "もう一度").click();
  await concealed("", author);
  await page.keyboard.type("3lfokulvo3cy");
  await checkResult(area, item, "作者当て", "自力で正解");
  await button(area, "練習を閉じる").click();
  assert.equal(await button(area, "かな入力（JIS）").getAttribute("aria-pressed"), "true");
}

async function checkReadingSettings(page, area, voice) {
  const opener = button(area, "練習設定");
  const dialog = area.getByRole("dialog", { name: "練習設定" });
  const group = dialog.getByRole("group", { name: "読み上げの声" });
  const sound = area.locator(".practice-tools button[aria-pressed]");
  const automatic = area.getByRole("switch", { name: "自動読み上げ" });
  const selected = () => group.getByRole("button", { pressed: true }).allTextContents();
  const open = async () => {
    await opener.focus();
    await page.keyboard.press("Enter");
    await group.waitFor();
    assert.deepEqual(await group.getByRole("button").allTextContents(), voices.map(v => v.name));
    assert.deepEqual(await group.getByRole("button", { disabled: true }).allTextContents(),
      voices.filter(v => !v.available).map(v => v.name));
    assert.ok(await group.getByRole("button").evaluateAll(buttons => buttons.every(el => {
      const box = el.getBoundingClientRect();
      return box.height >= 44 && box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth;
    })));
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth));
  };
  const close = async () => {
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await opener.evaluate(el => document.activeElement === el));
  };
  if (voice.name === "女性C") {
    for (const mode of ["下の句当て", "作者当て", "決まり字", "百首通し", "一首通し"]) {
      await button(area, mode).press("Enter");
      if (mode === "一首通し") {
        const longName = additions.find(poem => poem.number === 76);
        await area.getByLabel("歌番号").fill(String(longName.number));
        assert.ok((await area.locator(".ogura-menu li").innerText()).includes(longName.author));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
      await open();
      assert.deepEqual(await selected(), ["女性C"]);
      await close();
      assert.equal(await automatic.count(), ["一首通し", "百首通し"].includes(mode) ? 1 : 0);
    }
    assert.equal(await page.evaluate(key => localStorage.getItem(key), voiceKey), null);
    return;
  }

  if (!voice.available) {
    // Revisit a smaller build with a selection made when all voices were available.
    await page.evaluate(([key, value]) => localStorage.setItem(key, value), [voiceKey, voice.name]);
  } else {
    const failSave = voice.name === "女性D";
    if (failSave) {
      await page.evaluate(key => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (name === key) throw new Error("quota");
          return write.call(this, name, value);
        };
      }, voiceKey);
    } else {
      await sound.click();
    }
    const stored = () => page.evaluate(() => ({ ...localStorage }));
    const before = await stored();
    const enabled = await sound.getAttribute("aria-pressed");
    await open();
    assert.deepEqual(await selected(), ["女性C"]);
    const choice = button(group, voice.name);
    await choice.press("Space");
    assert.ok(await choice.evaluate(el => document.activeElement === el));
    assert.deepEqual(await selected(), [voice.name]);
    if (failSave) assert.equal(await dialog.getByRole("status").innerText(), "練習設定を保存できませんでした。");
    await button(dialog, "完了").click();
    assert.deepEqual(await stored(), failSave ? before : { ...before, [voiceKey]: voice.name });
    assert.equal(await sound.getAttribute("aria-pressed"), enabled);
    assert.equal(await automatic.getAttribute("aria-checked"), "false");
    assert.equal(await area.locator(".ogura-typing").count(), 0);
    if (failSave) return;
    await sound.click();
  }
  await page.reload();
  await openMenu(area);
  await open();
  assert.deepEqual(await selected(), [voice.name]);
  await close();
}

async function newReadingPage(browser, errors, viewport = { width: 320, height: 568 }) {
  const page = await browser.newPage({ locale: "ja-JP", viewport, reducedMotion: "reduce" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => errors.push(error.message));
  return page;
}

const loadingNotice = area => area.getByText("音声ファイルを読み込み中です。", { exact: true });

async function checkReadingPosition(area, number) {
  await checkStartPosition(area, number, ['.classic-lines [aria-current="step"]', ".ogura-typing input", ".ogura-loading"]);
  assert.ok(await typingField(area).evaluate(el => document.activeElement === el));
}

async function scrollToTopWhileLoading(loading) {
  // Read before the scroll event so a passing test requires a real displacement.
  assert.ok(await loading.evaluate(line => {
    window.scrollTo({ top: 0, behavior: "instant" });
    return scrollY === 0 && line.getBoundingClientRect().bottom > visualViewport.offsetTop + visualViewport.height;
  }));
}

async function checkManualScroll(area, action) {
  const page = area.page();
  const loading = loadingNotice(area);
  const start = await page.evaluate(() => scrollY);
  assert.ok(start > 0, action);
  const focus = action === "focus" ? button(area, "停止") : typingField(area);
  if (action === "focus") {
    await focus.evaluate(el => el.focus({ preventScroll: true }));
    await scrollToTopWhileLoading(loading);
  } else {
    await page.mouse.move(12, 280);
    await page.mouse.wheel(0, -Math.max(600, Math.ceil(start)));
    await page.waitForFunction(() => scrollY === 0);
  }
  assert.equal(await settledScroll(page), 0, action);
  assert.ok(await focus.evaluate(el => document.activeElement === el));
  assert.ok(await loading.evaluate(line => line.getBoundingClientRect().bottom > visualViewport.offsetTop + visualViewport.height));
}

// Each gesture takes over placement for the rest of the opening. End the
// page there so no later input depends on restoring an old scroll offset.
async function checkManualOpeningScroll(browser, origin, voice, cue, action) {
  const errors = [];
  const page = await newReadingPage(browser, errors);
  const gate = Promise.withResolvers();
  try {
    await page.route(cue, async route => {
      await gate.promise;
      await route.abort();
    });
    if (recordedBuild) {
      await page.addInitScript(([key, name]) => localStorage.setItem(key, name), [voiceKey, voice.name]);
    }
    await page.goto(origin + path);
    const area = page.locator(".classics");
    await openMenu(area);
    if (action === "focus") {
      const auto = area.getByRole("switch", { name: "自動読み上げ" });
      await auto.click();
      await settledScroll(page);
      assert.equal(await auto.getAttribute("aria-checked"), "true", "検査の前提: 自動読み上げがオン");
    }
    await Promise.all([page.waitForRequest(cue), selectPoemByNumber(area, 1)]);
    const loading = loadingNotice(area);
    await loading.waitFor();
    await checkReadingPosition(area, 1);
    await checkManualScroll(area, action);
    assert.deepEqual(errors, []);
  } finally {
    gate.resolve();
    await page.close();
  }
}

async function observeReadings(area) {
  const page = area.page();
  // Only the cue and voice connect directly to the output. Observe real
  // starts/stops without changing the keyboard mix or faking the audio clock.
  await page.evaluate(() => {
    window.readings = [];
    const direct = new WeakMap();
    const proto = AudioBufferSourceNode.prototype;
    const { connect, start, stop } = proto;
    proto.connect = function (...args) {
      if (args[0] === this.context.destination) direct.set(this, { stopped: false });
      return connect.apply(this, args);
    };
    proto.start = function (...args) {
      const entry = direct.get(this);
      const notice = entry && document.querySelector(".classics .ogura-loading")?.textContent;
      const result = start.apply(this, args);
      if (entry) {
        window.readingContext = this.context;
        window.readings.push(Object.assign(entry, { at: args[0], duration: this.buffer.duration, notice }));
      }
      return result;
    };
    proto.stop = function (...args) {
      const entry = direct.get(this);
      if (entry) {
        entry.stopped = true;
        entry.stoppedAt = this.context.currentTime;
      }
      return stop.apply(this, args);
    };
  });
  const loading = loadingNotice(area);
  return async count => {
    await page.waitForFunction(n => window.readings.length >= n, count);
    const reads = await page.evaluate(() => window.readings);
    assert.equal(reads.length, count);
    for (const [i, read] of reads.entries()) assert.equal(read.notice, "", `start #${i + 1} 時点の読み込み通知`);
    assert.equal(await loading.count(), 0);
    return reads;
  };
}

async function inView(locator) {
  const bounds = await locator.evaluate(el => {
    const { top, bottom, left, right } = el.getBoundingClientRect();
    const view = visualViewport;
    return { top, bottom, left, right, text: el.textContent,
      start: Math.max(view.offsetTop, document.querySelector("header").getBoundingClientRect().bottom),
      end: view.offsetTop + view.height, x: view.offsetLeft, width: view.width };
  });
  assert.ok(bounds.top >= bounds.start && bounds.bottom <= bounds.end &&
    bounds.left >= bounds.x && bounds.right <= bounds.x + bounds.width, JSON.stringify(bounds));
}

function recordingUrl(origin, stem) {
  const file = recording(stem);
  return file && origin + "/assets/" + file;
}

async function openReadingMenu(page, origin, voice, font, automatic) {
  if (voice) await page.addInitScript(([key, name]) => localStorage.setItem(key, name), [voiceKey, voice.name]);
  await page.goto(origin + path);
  const area = page.locator(".classics");
  await waitForClassics(area);
  if (font) await page.evaluate(size => { document.documentElement.style.fontSize = size; }, font);
  await openMenu(area);
  const auto = area.getByRole("switch", { name: "自動読み上げ" });
  if (automatic) await auto.click();
  await settledScroll(page);
  if (recordedBuild) assert.equal(await auto.getAttribute("aria-checked"), String(automatic), "検査の前提: 自動読み上げ");
  else assert.equal(await auto.count(), 0);
  return area;
}

async function checkReadingHistory(browser, origin) {
  const cue = recordingUrl(origin, "koto");
  if (!cue) return;
  const item = additions.find(poem => poem.number === 17);
  const voice = voices.find(v => recording(verseStems(item, v.prefix)[0]));
  const errors = [];
  const page = await newReadingPage(browser, errors);
  try {
    const area = await openReadingMenu(page, origin, voice, undefined, false);
    const started = await observeReadings(area);
    const requests = [];
    page.on("request", req => { if (req.url().endsWith(".mp3")) requests.push(req.url()); });
    const backToMenu = async () => {
      await page.goBack();
      await area.getByLabel("歌番号").waitFor();
      assert.equal(page.url(), origin + path);
      assert.equal(await loadingNotice(area).count(), 0);
    };

    // Hold delivery of the real cue response to the player. Check its signal
    // on the menu, before Forward could cancel the old request itself.
    await page.evaluate(cue => {
      const fetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await fetch(...args);
        if (response.url === cue) {
          window.fetch = fetch;
          window.cueSignal = args[1]?.signal;
          await new Promise(resolve => { window.releaseCue = resolve; });
        }
        return response;
      };
    }, cue);
    await selectPoemByNumber(area, item.number);
    await page.waitForFunction(() => !!window.releaseCue);
    await loadingNotice(area).waitFor();
    await typeKeys(area, "ti");
    assert.equal(await typed(area), "ti");
    assert.equal(await page.evaluate(() => window.cueSignal?.aborted), false);
    await backToMenu();
    const aborted = await page.evaluate(() => {
      window.releaseCue();
      return window.cueSignal.aborted;
    });
    await settledScroll(page);
    assert.equal(aborted, true, "一覧に戻った時点で琴の取得を取り消す");
    assert.equal(await page.evaluate(() => window.readings.length), 0, "保留を解除しても一覧で琴を鳴らさない");

    await page.goForward();
    await checkPhrase(area, item);
    assert.equal(await loadingNotice(area).count(), 0);
    assert.deepEqual(requests, [cue], "進む操作で琴を取り直さない");
    if (voice) {
      await button(area, "聴く").click();
      assert.equal((await started(1))[0].stopped, false);
      await backToMenu();
      // Natural completion also calls stop. Use the audio clock at stop,
      // independent of how long it takes to inspect the restored menu.
      const [read] = await started(1);
      assert.ok(read.stopped && read.stoppedAt < read.at + read.duration, "一覧に戻った時点で再生中の声を止める");
      assert.deepEqual(requests, [cue, recordingUrl(origin, verseStems(item, voice.prefix)[0])]);
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

async function checkReadingStarts(browser, origin) {
  const first = pilot[0];
  const cue = recordingUrl(origin, "koto");
  const voice = voices.find(v => verseStems(first, v.prefix).slice(0, 2).every(recording));
  const clips = voice && verseStems(first, voice.prefix).map(stem => recordingUrl(origin, stem));
  for (const [hundred, automatic] of [[true, false], [true, true], [false, true]]) {
    if (automatic && !voice) continue;
    const errors = [];
    const page = await newReadingPage(browser, errors);
    try {
      if (hundred) await page.addInitScript(key => {
        const get = Storage.prototype.getItem;
        Storage.prototype.getItem = function (name) {
          if (name === key) throw Error("read unavailable");
          return get.call(this, name);
        };
      }, progressKey);
      const area = await openReadingMenu(page, origin, voice, undefined, automatic);
      const started = await observeReadings(area);
      const requests = [];
      page.on("request", req => { if (req.url().endsWith(".mp3")) requests.push(req.url()); });
      if (hundred) {
        await button(area, "百首通し").click();
        await button(area, "第1番から始める").click();
        assert.match(await area.innerText(), /現在、進捗を保存できません/);
      } else await selectPoemByNumber(area, 1);
      const url = origin + path + (hundred ? "/all" : "/1");
      assert.equal(page.url(), url);
      const opening = [cue, automatic && clips[0]].filter(Boolean);
      await typeKeys(area, "ak");
      await checkPhrase(area, first, 0, "ak");
      assert.deepEqual(requests, opening);
      await started(opening.length);
      if (automatic) {
        await page.goBack();
        await area.getByRole("switch", { name: "自動読み上げ", checked: true }).waitFor();
        assert.equal(page.url(), origin + path);
        await page.goForward();
        await checkPhrase(area, first);
        assert.equal(page.url(), url);
        assert.deepEqual(requests, opening, "履歴復帰だけでは琴も声も取り直さない");
        await started(opening.length);
        await typeKeys(area, keys([first.segments[0]]));
        await checkPhrase(area, first, 1);
        await started(opening.length + 1);
        assert.deepEqual(requests, [...opening, clips[1]]);
      }
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
}

// The opening cue can still be pending before any source has started. Identify
// its actual bytes by URL so neither the keyboard nor a concurrent voice waits.
async function holdDecode(page, url) {
  await page.evaluate(url => {
    const read = Response.prototype.arrayBuffer;
    const decode = AudioContext.prototype.decodeAudioData;
    let target;
    Response.prototype.arrayBuffer = async function () {
      const bytes = await read.call(this);
      if (this.url === url) target = bytes;
      return bytes;
    };
    AudioContext.prototype.decodeAudioData = async function (bytes, ...args) {
      const buffer = await decode.call(this, bytes, ...args);
      if (bytes === target) await new Promise(resolve => { window.releaseDecode = resolve; });
      return buffer;
    };
  }, url);
}

async function checkLoadingPlacement(browser, origin) {
  const seventeen = additions.find(item => item.number === 17);
  const cue = recordingUrl(origin, "koto");
  const short = { width: 390, height: 369 };
  const tall = { width: 320, height: 568 };
  const resized = { width: 320, height: 390 };
  async function checkHeader(page, size) {
    const bottom = await page.locator("header").evaluate(el => el.getBoundingClientRect().bottom);
    // At 125% the two heights must straddle the paper's compact breakpoint.
    assert.ok(bottom > 0 && (resized.height - bottom < 280) === (size === "large"),
      `検査の前提: ヘッダ ${size} 下端 ${bottom}`);
  }
  async function checkStable(area) {
    const frames = await area.evaluate(async el => {
      const parts = [document.querySelector("header"),
        ...el.querySelectorAll('.classic-paper, .classic-lines [aria-current="step"], .ogura-typing input, .ogura-loading')];
      const positions = [];
      for (let i = 0; i < 5; i++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        positions.push([scrollY, ...parts.flatMap(part => {
          const { top, bottom } = part.getBoundingClientRect();
          return [top, bottom];
        })]);
      }
      return positions;
    });
    for (const frame of frames.slice(1)) assert.deepEqual(frame, frames[0], "読み込み中に表示位置が変動");
  }
  async function pending(area, item, index) {
    const loading = loadingNotice(area);
    await loading.waitFor();
    await settledScroll(area.page(), 22);
    await checkPhrase(area, item, index);
    await checkReadingPosition(area, item.number);
    await inView(loading);
    assert.equal(await area.page().evaluate(() => window.readings.length), 0);
  }

  // Finish the actual exercise before holding only the next first phrase.
  for (const item of [seventeen, additions.find(poem => poem.number === 5)]) {
    const voice = voices.find(v => recording(verseStems(item, v.prefix)[0]));
    if (!voice) continue;
    const clip = recordingUrl(origin, verseStems(item, voice.prefix)[0]);
    const retry = item === seventeen;
    // Keep the short-screen decode case and exercise both header sizes before the fetch.
    for (const [vertical, header] of [[false], [false, "small"], [true, "small"], [false, "large"], [true, "large"]]) {
      const holdFetch = !!header;
      const errors = [];
      const page = await newReadingPage(browser, errors, holdFetch ? tall : short);
      const gate = Promise.withResolvers();
      try {
        const area = await openReadingMenu(page, origin, voice, "125%", true);
        if (retry) await selectPoemByNumber(area, item.number);
        else {
          await button(area, "百首通し").click();
          await button(area, "第1番から始める").click();
          for (const poem of pilot) {
            await typeKeys(area, keys(poem.segments));
            await button(area, "次へ").click();
          }
        }
        const before = retry ? item : additions.find(poem => poem.number === 4);
        await checkPhrase(area, before);
        await typeKeys(area, keys(before.segments));
        const again = button(area, retry ? "もう一度" : "次へ");
        await again.waitFor();
        if (vertical) {
          const direction = button(area, "縦書き");
          // Clear the sticky header in WebKit without centering the retry or next button.
          await direction.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
          await settledScroll(page);
          await direction.click();
          assert.equal(await direction.getAttribute("aria-pressed"), "true");
        }
        if (holdFetch) {
          await page.evaluate(top => window.scrollTo({ top, behavior: "instant" }), header === "large" ? 0 : 160);
        }
        const resultScroll = await settledScroll(page);
        if (holdFetch) {
          assert.equal(resultScroll === 0, header === "large");
          await checkHeader(page, header);
        }
        const started = await observeReadings(area);
        const requests = [];
        page.on("request", req => { if (req.url().endsWith(".mp3")) requests.push(req.url()); });
        if (holdFetch) await page.route(clip, async route => { await gate.promise; await route.continue(); });
        else await holdDecode(page, clip);
        await Promise.all([page.waitForRequest(clip), again.click()]);
        if (holdFetch) await page.setViewportSize(resized);
        else await page.waitForFunction(() => !!window.releaseDecode);
        await pending(area, item, 0);
        assert.equal(await area.locator(".classic-paper").getAttribute("data-vertical"), String(vertical));
        if (holdFetch) {
          await checkHeader(page, "small");
          await checkStable(area);
        }
        if (header === "large") {
          await checkManualScroll(area, "wheel");
          await checkHeader(page, "large");
          const first = keys([item.segments[0]])[0];
          await typeKeys(area, first);
          assert.equal(await settledScroll(page, 22), 0, "ヘッダを手で広げた後の第一句の入力");
          await checkPhrase(area, item, 0, first);
          assert.ok(await loadingNotice(area).isVisible());
          assert.equal(await page.evaluate(() => window.readings.length), 0);
        }
        if (holdFetch) gate.resolve();
        else await page.evaluate(() => window.releaseDecode());
        await started(1);
        assert.deepEqual(requests, [clip]);
        assert.deepEqual(errors, []);
      } finally {
        gate.resolve();
        await page.close();
      }
    }
  }

  if (!cue) return;
  const voice = voices.find(v => verseStems(seventeen, v.prefix).every(recording));
  for (const automatic of [false, true]) {
    if (automatic && !voice) continue;
    const errors = [];
    const page = await newReadingPage(browser, errors, short);
    try {
      const area = await openReadingMenu(page, origin, voice, "125%", automatic);
      const started = await observeReadings(area);
      const requests = [];
      page.on("request", req => { if (req.url().endsWith(".mp3")) requests.push(req.url()); });
      await holdDecode(page, cue);
      await selectPoemByNumber(area, seventeen.number);
      await page.waitForFunction(() => !!window.releaseDecode);
      const expected = [cue];
      for (const [i, part] of seventeen.segments.entries()) {
        if (automatic) expected.push(recordingUrl(origin, verseStems(seventeen, voice.prefix)[i]));
        await pending(area, seventeen, i);
        await page.setViewportSize(tall);
        await settledScroll(page);
        await page.setViewportSize({ width: 320, height: 274 });
        await pending(area, seventeen, i);
        await page.setViewportSize(tall);
        await settledScroll(page);
        assert.deepEqual(requests, expected);
        if (i < 4) {
          if (!i) await page.setViewportSize(short);
          await settledScroll(page);
          await typeKeys(area, keys([part]));
        }
      }
      await checkManualScroll(area, "wheel");
      await typeKeys(area, "m");
      assert.equal(await typed(area), "m");
      assert.equal(await settledScroll(page, 22), 0, "手で上に戻った後の同じ句の入力");
      await page.evaluate(() => window.releaseDecode());
      const reads = await started(automatic ? 2 : 1);
      if (automatic) assert.ok(Math.abs(reads[1].at - reads[0].at - 1.15) < 0.1);
      assert.deepEqual(requests, expected);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
}

async function checkNextPhraseLoading(browser, origin) {
  const item = additions.find(poem => poem.number === 17);
  const voice = voices.find(v => verseStems(item, v.prefix).every(recording));
  if (!voice) return;
  const cue = recordingUrl(origin, "koto");
  const clips = verseStems(item, voice.prefix).map(stem => recordingUrl(origin, stem));
  const standard = useWebKit ? [360, 780, 398] : [390, 844, 395];
  const sizes = [standard, [320, 568, 274, "125%"],
    [390, 844, 369, "125%"], [320, 568, 390, "125%"], [390, 369, 369, "125%"]];
  for (const [width, height, short, font] of sizes) {
    const errors = [];
    const page = await newReadingPage(browser, errors, { width, height });
    try {
      const area = await openReadingMenu(page, origin, voice, font, true);
      const started = await observeReadings(area);
      const requests = [];
      page.on("request", req => { if (req.url().endsWith(".mp3")) requests.push(req.url()); });
      const paper = area.locator(".classic-paper");
      const paperPosition = () => paper.evaluate(el => [el.clientHeight, el.scrollTop]);
      const loading = loadingNotice(area);
      const checkPending = async index => {
        await loading.waitFor();
        const position = await settledScroll(page, 6);
        await checkPhrase(area, item, index);
        await checkReadingPosition(area, item.number);
        await inView(loading);
        return position;
      };
      // Hold the opening fetch before we have a reading context to instrument.
      const gate = Promise.withResolvers();
      await page.route(clips[0], async route => {
        await gate.promise;
        await route.continue();
      });
      let opening, initialPaper;
      try {
        await selectPoemByNumber(area, item.number);
        opening = await checkPending(0);
        initialPaper = await paperPosition();
      } finally {
        gate.resolve();
      }
      let count = cue ? 2 : 1;
      const first = await started(count);
      assert.equal(await settledScroll(page), opening, "第一句の準備完了");
      assert.deepEqual(await paperPosition(), initialPaper, "第一句の準備完了");
      if (cue) assert.ok(Math.abs(first[1].at - first[0].at - 1.15) < 0.1);
      assert.equal(await paper.getAttribute("data-vertical"), "false");
      // Hold just the reading context's next decodes, after the opening has finished preparing.
      await page.evaluate(() => {
        const ctx = window.readingContext;
        const decode = ctx.decodeAudioData.bind(ctx);
        ctx.decodeAudioData = async bytes => {
          const buffer = await decode(bytes);
          await new Promise((resolve, reject) => {
            window.releaseDecode = fail => {
              delete window.releaseDecode;
              if (fail) reject(new Error("decode failed"));
              else resolve();
            };
          });
          return buffer;
        };
      });
      if (height !== short) await page.setViewportSize({ width, height: short });
      await settledScroll(page, 6);
      for (let i = 1; i < clips.length; i++) {
        const label = `${width}×${height}→${short} 第17番 第${i + 1}句`;
        await typeKeys(area, keys([item.segments[i - 1]]));
        await page.waitForFunction(() => !!window.releaseDecode);
        let position = await checkPending(i);
        let frame = await paperPosition();
        assert.deepEqual(requests, [cue, ...clips.slice(0, i + 1)].filter(Boolean), label);
        assert.equal(await page.evaluate(() => window.readings.length), count, label);
        if (i === 1 && short !== 274) {
          await typeKeys(area, "1");
          assert.match(await area.getByRole("status").innerText(), /ミス/);
          assert.equal(await settledScroll(page), position, label + " ミス");
          assert.deepEqual(await paperPosition(), frame, label + " ミス");
          await inView(area.getByRole("status"));
          await inView(loading);
        }
        if (height === short && i === 1) {
          // Read ahead inside the paper without moving the page or losing the chosen offset.
          const end = await paper.evaluate(el => {
            el.scrollTop = el.scrollHeight;
            return el.scrollTop;
          });
          assert.ok(end > frame[1], label);
          frame = [frame[0], end];
          assert.equal(await settledScroll(page), position, label);
          assert.deepEqual(await paperPosition(), frame, label);
          assert.ok(await paper.evaluate(el => {
            const last = el.querySelector(".classic-lines > p:last-child").getBoundingClientRect();
            const box = el.getBoundingClientRect();
            return last.top >= box.top && last.bottom <= box.bottom;
          }), label);
        }
        const stop = !!font && i === 2;
        const fail = !!font && i === 3;
        if (i === 4) {
          await checkManualScroll(area, font ? "focus" : "wheel");
          position = 0;
        }
        if (stop) {
          // Avoid Playwright scrolling the button into view before the click.
          await button(area, "停止").dispatchEvent("click");
          assert.equal(await loading.count(), 0);
        }
        await page.evaluate(fail => window.releaseDecode(fail), fail);
        if (fail) await area.getByText("再生できませんでした。").waitFor();
        if (!stop && !fail) count++;
        await started(count);
        assert.equal(await settledScroll(page), position, label + " 待機終了");
        assert.deepEqual(await paperPosition(), frame, label + " 待機終了");
        const focus = i === 4 && font ? area.locator("[data-listening]") : typingField(area);
        assert.ok(await focus.evaluate(el => document.activeElement === el), label);
      }
      await typingField(area).focus();
      await typeKeys(area, keys([item.segments.at(-1)]));
      assert.ok(await area.locator(".ogura-result .classic-paper").evaluate(el =>
        getComputedStyle(el).maxHeight === "none" && el.scrollHeight <= el.clientHeight), "結果の紙面に高さ制限が残った");
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
}

// Recall and results have no current phrase. Shrink an already visible notice
// while the cue or the last permitted verse is still being prepared.
async function checkLoadingWithoutPhrase(browser, origin) {
  const item = additions.find(poem => poem.number === 17);
  const cue = recordingUrl(origin, "koto");
  const available = voices.filter(v => verseStems(item, v.prefix).every(recording));
  const cases = [
    { mode: "下の句当て", kana: true },
    { mode: "作者当て", vertical: true, edge: true },
    { mode: "下の句当て", vertical: true, model: true },
    { mode: "作者当て", kana: true, model: true, edge: true },
    { mode: "下の句当て", model: true, small: true },
    { mode: "下の句当て", opening: true },
    { mode: "下の句当て", opening: true, small: true },
    { mode: "決まり字", opening: true, kana: true },
    { mode: "下の句当て", result: true },
    { mode: "決まり字", result: true, vertical: true },
    { mode: "一首通し", result: true },
  ];
  for (const { mode, kana, vertical, model, small, edge, opening, result } of cases) {
    const voice = kana || vertical ? available.at(-1) : available[0];
    if (opening ? !cue : !voice) continue;
    const width = small ? 320 : 390;
    const tall = { width, height: small ? 568 : 844 };
    const errors = [];
    const page = await newReadingPage(browser, errors, tall);
    const gate = Promise.withResolvers();
    try {
      const area = await openReadingMenu(page, origin, voice, small ? "125%" : undefined, false);
      const click = name => button(area, name).click();
      if (kana) await click("かな入力（JIS）");
      await click(mode);
      const started = await observeReadings(area);
      const requests = [];
      page.on("request", request => { if (request.url().endsWith(".mp3")) requests.push(request.url()); });
      const select = () => selectPoemByNumber(area, item.number);
      const initial = cue && !opening ? 1 : 0;
      if (!opening) {
        await select();
        if (cue) await started(1);
        if (vertical) {
          await button(area, "縦書き").evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
          await settledScroll(page);
          await click("縦書き");
        }
        if (model) await click("答えを見る");
        if (result) await typeKeys(area, keys(item.segments.slice(mode === "一首通し" ? 0 : 3)));
      }
      const count = result || mode === "作者当て" ? 5 : 3;
      const clips = opening ? [] : verseStems(item, voice.prefix).slice(0, count).map(stem => recordingUrl(origin, stem));
      const last = opening ? cue : clips.at(-1);
      if (model) await holdDecode(page, last);
      else await page.route(last, async route => { await gate.promise; await route.continue(); }, { times: 1 });
      const listen = () => click(result ? "一首を聴く" : "聴く");
      await Promise.all([page.waitForRequest(last), opening ? select() : listen()]);
      if (model) await page.waitForFunction(() => !!window.releaseDecode);
      const loading = loadingNotice(area);
      const anchor = result ? button(area, "停止") : kana ? area.locator("[data-kana-board]") : typingField(area);
      const focus = await page.evaluateHandle(() => document.activeElement);
      const pending = async priority => {
        await loading.waitFor();
        await settledScroll(page, 22);
        assert.ok(await focus.evaluate(el => document.activeElement === el));
        if (!result) assert.ok(await anchor.evaluate(el => document.activeElement === el));
        await inView(priority ?? anchor);
        if (!priority) await inView(loading);
        assert.equal(await page.evaluate(() => window.readings.length), initial);
      };
      // Clicking may scroll the field's top edge under the header.
      const cursor = small && model ? area.locator(".prompt-cursor") : undefined;
      await pending(cursor);
      if (cursor) await inView(loading);
      assert.equal(await area.locator(".classic-paper").getAttribute("data-vertical"), String(!!vertical));
      if (opening && !kana && !small) {
        // Even a fractional overhang must be corrected (no 1px tolerance).
        const height = await loading.evaluate(el => Math.ceil(el.getBoundingClientRect().bottom) - 1);
        await page.setViewportSize({ width, height });
        await pending();
      }
      const height = edge ? await anchor.evaluate(el => Math.ceil(el.getBoundingClientRect().bottom) + 3)
        : small ? 274 : 390;
      await page.setViewportSize({ width, height });
      await pending(cursor);
      if (cursor || (result && mode === "決まり字")) {
        // Leave just the field height + 3px, or room below the header for Stop alone.
        const tight = await anchor.evaluate(el => Math.ceil(el.getBoundingClientRect().height +
          (el.matches("button") ? document.querySelector("header").getBoundingClientRect().bottom : 0)) + 3);
        await page.setViewportSize({ width, height: tight });
        await pending(cursor ?? anchor);
      }
      if (!result && !model) {
        if (mode === "作者当て") assert.doesNotMatch(await area.innerHTML(), /在原業平|ありはら|ありわら|なりひら/);
        else await hidden(area, item);
        assert.equal(await area.locator(".prompt-cursor, .kana-hint b").count(), 0);
      }
      assert.deepEqual(requests, [cue, ...clips].filter(Boolean));
      if (result) {
        await click("停止");
        assert.equal(await loading.count(), 0);
      }
      if (model) await page.evaluate(() => window.releaseDecode());
      else gate.resolve();
      await started(initial + (result ? 0 : opening ? 1 : count));
      if (result) {
        // No stale correction after stop. A retry must track a fresh resize,
        // then yield to the reader even while the fifth decode is pending.
        const checkReleased = async () => {
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
          await page.setViewportSize({ width, height: 274 });
          assert.equal(await settledScroll(page, 22), 0);
          assert.equal(await loading.count(), 0);
        };
        await checkReleased();
        await started(initial);
        if (mode !== "決まり字") {
          await page.setViewportSize(tall);
          if (mode === "下の句当て") {
            await page.route(last, route => route.abort(), { times: 1 });
            await listen();
            await area.getByText("再生できませんでした。").waitFor();
          }
          await holdDecode(page, last);
          await listen();
          await page.waitForFunction(() => !!window.releaseDecode);
          await page.setViewportSize({ width, height });
          await pending();
          if (mode === "下の句当て") {
            assert.ok(await page.evaluate(() => scrollY > 0));
            await page.mouse.move(12, 280);
            await page.mouse.wheel(0, -1500);
            await page.waitForFunction(() => scrollY === 0);
            await page.setViewportSize({ width, height: 320 });
            assert.equal(await settledScroll(page, 22), 0);
            assert.ok(await loading.evaluate(el => el.getBoundingClientRect().bottom > visualViewport.height));
            assert.ok(await focus.evaluate(el => document.activeElement === el));
          }
          await page.evaluate(() => window.releaseDecode());
          await started(initial + 5);
          await checkReleased();
        }
      }
      assert.deepEqual(errors, []);
    } finally {
      gate.resolve();
      await page.close();
    }
  }
}

// Exercise real fetch/decode/playback only in a build containing recordings.
// The ordinary input and traffic checks below also run in a public-only build.
async function checkReadings(browser, origin, voice) {
  const url = stem => recordingUrl(origin, stem);
  const cue = url("koto");
  if (!recordedBuild && !cue) return;
  if (cue) {
    await checkManualOpeningScroll(browser, origin, voice, cue, "wheel");
    if (recordedBuild) await checkManualOpeningScroll(browser, origin, voice, cue, "focus");
  }
  const errors = [];
  const page = await newReadingPage(browser, errors);
  const requests = [];
  let failNext = false;
  let held;
  await page.route("**/*.mp3*", async route => {
    const req = route.request();
    requests.push(req.url());
    if (req.method() !== "GET" || req.resourceType() !== "fetch" || req.postData() !== null) errors.push(req.url());
    if (req.url() === held?.url) await held.promise;
    if (!failNext) return route.continue();
    failNext = false;
    return route.abort();
  });
  await page.goto(origin + path);
  const area = page.locator(".classics");
  await openMenu(area);
  const automatic = area.getByRole("switch", { name: "自動読み上げ" });
  if (recordedBuild) {
    assert.equal(await automatic.getAttribute("aria-checked"), "false");
    await checkReadingSettings(page, area, voice);
  } else assert.equal(await automatic.count(), 0);
  assert.deepEqual(requests, []);
  const started = await observeReadings(area);
  const loading = loadingNotice(area);
  const whileLoading = async (url, count, action, check, status = "") => {
    const gate = Promise.withResolvers();
    held = { url, promise: gate.promise };
    try {
      await Promise.all([page.waitForRequest(url), action()]);
      await loading.waitFor();
      assert.equal(await loading.getAttribute("aria-live"), "polite");
      assert.equal(await loading.getAttribute("aria-atomic"), "true");
      assert.equal(await area.getByRole("status").innerText(), status);
      await settledScroll(page);
      await inView(loading);
      await check();
      assert.equal(await page.evaluate(() => window.readings.length), count);
      assert.ok(await loading.isVisible());
      await inView(loading);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    } finally {
      held = undefined;
      gate.resolve();
    }
  };
  const click = name => button(area, name).click();
  const first = () => selectPoemByNumber(area, 1);
  const verses = verseStems(pilot[0], voice.prefix).map(url);
  const checkOpeningScroll = async () => {
    await checkReadingPosition(area, 1);
    await scrollToTopWhileLoading(loading);
    await checkReadingPosition(area, 1);
    await inView(loading);
  };
  if (cue) {
    await whileLoading(cue, 0, first, async () => {
      await checkOpeningScroll();
      await typeKeys(area, "ak");
      await checkPhrase(area, pilot[0], 0, "ak");
    });
    await started(1);
  } else {
    await first();
    await typeKeys(area, "ak");
  }
  assert.deepEqual(requests, cue ? [cue] : []);
  assert.equal(await area.locator("dialog.practice-settings").count(), 0);
  // The sequence below needs the cue and all five clips of poem 1.
  // With an incomplete fixture, check the actual first-verse outcome instead.
  if (!cue || !verses.every(Boolean)) {
    if (recordedBuild) {
      await click("聴く");
      if (verses[0]) await started(cue ? 2 : 1);
      else await area.getByText("再生できませんでした。").waitFor();
    } else {
      assert.equal(await area.getByRole("button", { name: /聴く|停止/ }).count(), 0);
    }
    assert.deepEqual(requests, [cue, verses[0]].filter(Boolean));
    if (recordedBuild && !voice.available && voice.name !== "女性C") {
      assert.equal(await page.evaluate(key => localStorage.getItem(key), voiceKey), voice.name);
    }
    await checkPhrase(area, pilot[0], 0, "ak");
    assert.deepEqual(errors, []);
    await page.close();
    console.log("320px: hyakunin-isshu partial recordings OK", voice.name);
    return;
  }
  failNext = true;
  await click("聴く");
  await area.getByText("再生できませんでした。").waitFor();
  await click("聴く");
  await started(2);
  await click("停止");
  assert.ok((await started(2))[1].stopped);
  assert.deepEqual(requests, [url("koto"), verses[0], verses[0]]);
  await checkPhrase(area, pilot[0], 0, "ak");
  await typeKeys(area, "inotano");
  await checkPhrase(area, pilot[0], 1);
  await page.keyboard.press(tabToButton);
  await page.keyboard.press(tabToButton);
  assert.ok(await button(area, "聴く").evaluate(el => el === document.activeElement));
  await page.keyboard.press("Enter");
  await started(3);
  assert.equal(requests.at(-1), verses[1]);
  await click("練習を閉じる");
  await automatic.click();
  await whileLoading(verses[0], 3, first, async () => {
    assert.ok(await button(area, "停止").isEnabled());
    await checkOpeningScroll();
    await checkPhrase(area, pilot[0]);
  });
  const reads = await started(5);
  assert.ok(reads[2].stopped);
  assert.ok(Math.abs(reads[3].duration - 1.8) < 0.1);
  assert.ok(Math.abs(reads[4].at - reads[3].at - 1.15) < 0.1);
  assert.deepEqual(requests.slice(-2), [url("koto"), verses[0]]);
  // Keep the button clear of the fixed header.
  await button(area, "縦書き").evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await settledScroll(page);
  await click("縦書き");
  await typeKeys(area, "!akinotano");
  await checkPhrase(area, pilot[0], 1);
  assert.ok((await started(6))[4].stopped);
  assert.equal(requests.at(-1), verses[1]);
  await click("練習を閉じる");
  await click("かな入力（JIS）");
  await first();
  await started(8);
  await page.keyboard.type("3gkqk");
  await started(9);
  assert.equal(requests.at(-1), verses[1]);
  await click("停止");
  assert.ok(await area.locator("[data-kana-board]").evaluate(el => document.activeElement === el));
  await click("練習を閉じる");
  await click("英字・ローマ字");
  await click("下の句当て");
  await first();
  await started(10);
  await hidden(area, pilot[0]);
  await whileLoading(verses[2], 10, () => click("聴く"), () => hidden(area, pilot[0]));
  await started(13);
  assert.deepEqual(requests.slice(-4), [url("koto"), ...verses.slice(0, 3)]);
  await hidden(area, pilot[0]);
  await typeKeys(area, keys(pilot[0].segments.slice(3)));
  assert.ok((await started(13)).slice(-3).every(read => read.stopped));
  await whileLoading(verses[4], 13, () => click("一首を聴く"), async () => {
    assert.ok(await button(area, "停止").isEnabled());
  }, "自力で正解");
  const poem = (await started(18)).slice(-5);
  assert.deepEqual(requests.slice(-5), verses);
  for (let i = 1; i < 5; i++) {
    const pause = poem[i].at - poem[i - 1].at - poem[i - 1].duration;
    assert.ok(Math.abs(pause - (i === 3 ? 0.75 : 0.23)) < 0.05);
  }
  await click("もう一度");
  await hidden(area, pilot[0]);
  assert.ok((await started(18)).slice(-5).every(read => read.stopped));
  // Check the same long answer at 320px with and without the notice.
  const prefix = keys(pilot[0].segments.slice(3)).slice(0, -1);
  await typeKeys(area, prefix);
  await settledScroll(page);
  const positions = () => area.locator(".ogura-typing, [data-listening]").evaluateAll(nodes =>
    nodes.map(el => [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight]));
  const before = await positions();
  assert.equal(before.length, 2);
  await whileLoading(verses[1], 18, () => click("聴く"), async () => {
    assert.deepEqual(await positions(), before);
    assert.equal(await typed(area), prefix);
    assert.ok(await typingField(area).evaluate(el => document.activeElement === el));
  });
  await started(21);
  assert.deepEqual(await positions(), before);
  await click("停止");
  assert.deepEqual(await positions(), before);
  assert.equal(await typed(area), prefix);

  // The upper row can be underneath the sticky header after a manual scroll.
  await page.setViewportSize({ width: 320, height: 360 });
  await settledScroll(page);
  await button(area, "聴く").evaluate(el => {
    const top = document.querySelector("header").getBoundingClientRect().bottom;
    window.scrollBy({ top: el.getBoundingClientRect().top - top - 2, behavior: "instant" });
  });
  const scroll = await settledScroll(page);
  const upper = await positions();
  await whileLoading(verses[1], 21, () => click("聴く"), async () => {
    const stop = button(area, "停止");
    await inView(stop);
    const box = await stop.boundingBox();
    assert.ok((await loading.boundingBox()).y >= box.y + box.height);
    assert.equal(await settledScroll(page), scroll);
    assert.deepEqual(await positions(), upper);
    assert.equal(await typed(area), prefix);
    assert.ok(await typingField(area).evaluate(el => document.activeElement === el));
  });
  await started(24);
  assert.deepEqual(await positions(), upper);
  assert.equal(await settledScroll(page), scroll);
  await click("練習を閉じる");
  await page.setViewportSize({ width: 320, height: 568 });
  await click("決まり字");
  await whileLoading(cue, 24, first, async () => {
    assert.equal(await area.locator("[data-listening]").count(), 0);
    await hidden(area, pilot[0]);
  });
  await started(25);

  const item = additions.find(poem => poem.number === 17);
  const clips = verseStems(item, voice.prefix).map(url);
  if (clips.every(Boolean)) {
    const clickPracticeMode = async name => {
      await button(area, name).evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await settledScroll(page);
      await click(name);
    };
    await click("練習を閉じる");
    await clickPracticeMode("一首通し");
    await page.evaluate(() => { document.documentElement.style.fontSize = "125%"; });
    const select = () => selectPoemByNumber(area, 17);
    await whileLoading(cue, 25, select, async () => {
      assert.equal(new URL(page.url()).pathname, path + "/17");
      await inView(button(area, "停止"));
      await checkPhrase(area, item);
      await checkStartPosition(area, 17, ['.classic-lines [aria-current="step"]', ".ogura-typing input"]);
      // Check both placements at the same scroll offset, including the story link.
      const [above, below] = await loading.evaluate(line => {
        const group = line.parentElement;
        const positions = () => [...group.querySelectorAll("button, a")].map(el => [el.offsetLeft, el.offsetTop]);
        const original = line.hasAttribute("data-below");
        line.removeAttribute("data-below");
        const above = positions();
        line.setAttribute("data-below", "");
        const below = positions();
        line.toggleAttribute("data-below", original);
        return [above, below];
      });
      assert.equal(await area.locator(`.ogura-actions a[href="${path}/17/story"]`).count(), 1);
      assert.deepEqual(below, above, "通知の上下で第17番の操作と物語の位置を保つ");
    });
    await started(27);
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    for (const lower of [false, true]) {
      await click("練習を閉じる");
      await page.setViewportSize({ width: 390, height: lower ? 395 : 844 });
      await clickPracticeMode(lower ? "下の句当て" : "一首通し");
      await select();
      const answer = keys(item.segments.slice(lower ? 3 : 0));
      await typeKeys(area, answer[0]);
      if (!lower) await page.setViewportSize({ width: 320, height: 568 });
      await typeKeys(area, answer.slice(1));
      await button(area, "一首を聴く").waitFor();
      await settledScroll(page);
      const count = await page.evaluate(() => window.readings.length);
      const position = await positions();
      await whileLoading(clips[3], count, () => click("一首を聴く"), async () => {
        assert.deepEqual(await positions(), position);
      }, lower ? "自力で正解" : "手本使用");
      await started(count + 5);
      assert.deepEqual(await positions(), position);
    }
  }
  assert.deepEqual(errors, []);
  await page.close();
  console.log("320px: hyakunin-isshu recordings OK", voice.name);
}

async function check(page, origin, width, method) {
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + "/practice");
  const back = page.getByRole("navigation", { name: "現在の位置" }).getByRole("link", { name: "自主練" });
  const kana = "かな入力（JIS）";
  await button(page, kana).click();
  assert.equal(await page.locator('main a[href="/karuta"]').count(), 0);
  assert.deepEqual(await page.locator('main a[href^="/practice/"]').evaluateAll(list => list.map(a => a.pathname)),
    [libraryPath, path, "/practice/endurance", "/practice/overtime"]);
  const library = await visitLibrary(page, kana);
  if (method === "kana" && width === 1160 && await library.count()) {
    await library.first().click();
    await checkSingleLine(page);
  }
  await back.click();
  await page.locator(`main a[href="${path}"]`).click();
  const area = page.locator(".classics");
  await waitForClassics(area);
  assert.equal(await button(page, kana).getAttribute("aria-pressed"), "true");
  await page.locator('main a[href="/karuta"]').waitFor();
  assert.match(await area.innerText(), /日本語配列（JIS）のキーボードで、IMEをオフにして打ちます/);
  assert.equal(await page.locator(`main a[href^="${libraryPath}/"]`).count(), 0);
  await openMenu(area);
  assert.equal(await area.locator(".ogura-menu li button:enabled").count(), 10);
  assert.equal(await button(area, "練習設定").count(), recordedBuild ? 1 : 0);
  assert.ok(await button(area, "今日の一首").isEnabled());
  await button(area, "百首通し").click();
  assert.ok(await button(area, "第1番から始める").isEnabled());
  await button(area, "一人練習　閉じる").click();
  if (method === "roman") await button(page, "英字・ローマ字").click();
  await page.waitForLoadState("networkidle");
  const storage = () => page.evaluate(async () => [
    { ...localStorage }, { ...sessionStorage }, document.cookie, await indexedDB.databases(),
  ]);
  const before = await storage();
  assert.equal(before[0][progressKey], undefined);
  const soundUrls = [/^mechanical-keys-[\w-]+\.wav$/, /^desk-reflections-[\w-]+\.wav$/].map(pattern => {
    const matches = builtFiles.filter(file => file.isFile() && pattern.test(file.name));
    assert.equal(matches.length, 1, "Expected one built asset matching " + pattern);
    return origin + "/assets/" + matches[0].name;
  });
  // Automatic reading is initially off. Only the exact opening asset is
  // allowed in addition to the normal keyboard requests during these runs.
  const cue = builtFiles.find(file => file.isFile() && /^koto-[\w-]+\.mp3$/.test(file.name));
  if (cue) soundUrls.push(origin + "/assets/" + cue.name);
  const traffic = [];
  page.on("request", req => {
    if (req.method() === "GET" && req.resourceType() === "fetch" &&
      soundUrls.includes(req.url()) && req.postData() === null) return;
    if (req.method() !== "GET" || ["fetch", "xhr", "ping"].includes(req.resourceType())) traffic.push(req.url());
  });
  page.on("websocket", ws => traffic.push(ws.url()));
  if (method === "kana") {
    await kanaExercises(page, area);
  } else {
    for (const item of pilot) {
      await exercise(page, item, false);
      await exercise(page, item, true);
      assert.equal(page.url(), origin + path);
    }
    await throughPhrases(area);
    await lowerSeventeen(area);
    await memoryModes(area);
  }
  const after = await storage();
  assert.ok(after[0][progressKey]);
  assert.doesNotMatch(after[0][progressKey], /xyz|ariwara|arihara|discard|karaku|typedRomaji|reading|"input"|[ぁ-ゖ゛゜]|"typed"|Digit0|KeyT/);
  delete after[0][progressKey];
  assert.deepEqual(after, before);
  assert.deepEqual(traffic, []);
  if (method === "kana") {
    if (width === 1160) await checkPracticeEntries(page, area, method);
    assert.deepEqual(errors, []);
    console.log(width + "px: hyakunin-isshu JIS kana OK");
    return;
  }
  await resume(page, area);
  if (width === 1160) await finishHundred(page, area);
  for (const clear of [false, true]) await restartAfterDeletion(page, area, clear);
  await button(area, "第1番から始める").click();
  await typeKeys(area, keys(pilot[0].segments));
  // Do not refocus the input after the double-click.
  await button(area, "次へ").dblclick();
  const second = keys(pilot[1].segments);
  await checkPhrase(area, pilot[1]);
  await typeKeys(area, second[0]);
  await checkPhrase(area, pilot[1], 0, second[0]);
  await page.goto(origin + path + "/");
  await waitForClassics(area);
  assert.equal(await typingField(area).count(), 0);
  await back.click();
  const passages = await visitLibrary(page, "英字・ローマ字");
  if (await passages.count()) {
    await passages.first().click();
    await page.getByRole("region", { name: "全文" }).waitFor();
    await page.locator(".exercise-start").click();
    await page.locator(".exercise-start").waitFor({ state: "hidden" });
    await checkSingleLine(page);
  }
  // Set a fixed clock only after the regular exercises in this browser context.
  for (const before of [true, false]) await completeAfterReadFailure(page, area, origin, before);
  if (width === 1160) await checkPracticeEntries(page, area, method);
  assert.deepEqual(errors, []);
  console.log(width + "px: hyakunin-isshu and long-text OK");
}

checkDrafts();
const worker = localWorker();
let browser;
try {
  const { origin } = await worker.ready;
  await migrateTestDatabase(await worker.getD1Database("DB"));
  browser = useWebKit ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  await checkReadingHistory(browser, origin);
  await checkReadingStarts(browser, origin);
  await checkLoadingPlacement(browser, origin);
  await checkLoadingWithoutPhrase(browser, origin);
  if (recordedBuild) await checkNextPhraseLoading(browser, origin);
  for (const voice of voices) {
    if (recordedBuild || voice.name === "女性C") await checkReadings(browser, origin, voice);
  }
  for (const physical of [false, true]) await composingPractice(browser, origin, physical);
  for (const width of [1160, 390, 320]) {
    // Start monitoring each method before its first attempt, with no records or cached audio.
    for (const method of ["roman", "kana"]) {
      const context = await browser.newContext({ locale: "ja-JP", viewport: { width, height: 860 } });
      await check(await context.newPage(), origin, width, method);
      await context.close();
    }
  }
  await checkFirstPhrasePosition(browser, origin);
  await checkShortPhrasePosition(browser, origin);
  await checkWrappedKana(browser, origin);
  await wrappedAnswers(browser, origin, 390, 844, 395);
  await wrappedAnswers(browser, origin, 360, 780, 448);
  await wrappedAnswers(browser, origin, 375, 812, 410);
  await wrappedAnswers(browser, origin, 320, 568, 274, "125%");
} finally {
  await browser?.close();
  await worker.dispose();
}
