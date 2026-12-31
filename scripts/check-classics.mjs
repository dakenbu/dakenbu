// npm run build && node scripts/check-classics.mjs
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { chromium, webkit } from "playwright-core";
import { JapaneseTypingEngine } from "../src/shared/typing-engine.ts";
import { assertNoDrafts } from "./classics-drafts.mjs";
import { assets, localWorker, migrateTestDatabase } from "./local-worker.mjs";

const pilot = JSON.parse(readFileSync("data/classics/pilot.json", "utf8"));
const additions = JSON.parse(readFileSync("data/classics/ogura.json", "utf8"));
const adoption = readFileSync("data/classics/OGURA.md", "utf8");
const progressKey = "dakenbu:ogura";
const useWebKit = process.env.CLASSICS_BROWSER === "webkit";
const tabToButton = useWebKit && process.platform === "darwin" ? "Alt+Tab" : "Tab";
const sources = readFileSync("data/classics/SOURCES.md", "utf8");
const keys = parts => new JapaneseTypingEngine(parts.map(p => p.reading).join("")).getDisplayState().remainingRomaji;
const button = (area, name) => area.getByRole("button", { name, exact: true });
const typingField = area => area.getByRole("textbox", { name: "ローマ字入力", exact: true });
const typed = area => area.locator(".prompt-done").textContent();
const path = "/practice/hyakunin-isshu";
const libraryPath = "/practice/long-text";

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
  assert.equal(await typed(area), roman);
  assert.equal(await area.locator(".ogura-reading > span").textContent(), kana);
  assert.equal(await typingField(area).inputValue(), "");
  assert.equal(await area.locator(".prompt-guide").textContent(), roman + (remaining ?? ""));
  if (remaining === undefined) {
    assert.equal(await area.locator(".ogura-reading").textContent(), kana);
    assert.equal(await area.locator(".prompt-guide > span").count(), 1);
    assert.equal(await area.locator(".prompt-cursor, .next-prompt, [maxlength], [placeholder], progress").count(), 0);
  } else {
    assert.equal(await area.locator(".prompt-cursor").textContent(), remaining[0]);
  }
  assert.ok(await area.locator(".ogura-typing").evaluate(el =>
    el.scrollWidth <= el.clientWidth && [...el.querySelectorAll(".prompt-guide, .ogura-reading")].every(line =>
      getComputedStyle(line).writingMode === "horizontal-tb" && line.scrollWidth <= line.clientWidth)));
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
  if (lower) await hidden(area, item);
  await checkGuide(area, "", "", lower ? undefined : example);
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
    await checkGuide(area, typedRomaji, prefix, concealed ? undefined : remainingRomaji);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (vertical && page.viewportSize().width === 320) {
      await checkVerticalScroll(area, concealed ? item.segments[2] : item.segments.at(-1));
    }
  }
  await field.press("Enter");
  await typeKeys(area, "!");
  assert.match(await status.innerText(), /ミス/);
  await checkGuide(area, "", "", lower ? undefined : example);
  if (lower) await hidden(area, item);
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
  await typeKeys(area, remainingRomaji.slice(0, -1));
  await field.press("Enter");
  assert.equal(await typed(area), example.slice(0, -1));
  assert.equal(await status.innerText(), "");
  await typeKeys(area, example.slice(-1));
  await page.keyboard.press("a");
  assert.equal(await field.count(), 0);
  assert.equal(await typed(area), example);
  assert.equal(await status.innerText(), lower ? "自力で正解" : "手本使用");
  for (const part of item.segments) {
    const text = await area.locator(".classic-lines").innerText();
    assert.ok(text.includes(part.text) && text.includes(part.reading));
  }
  if (lower) {
    await button(area, "もう一度").click();
    await checkGuide(area, "", "");
    await hidden(area, item);
    await typeKeys(area, typedRomaji);
    await button(area, "答えを見る").click();
    await checkGuide(area, typedRomaji, prefix, remainingRomaji);
    await switchTo(true);
    await typeKeys(area, remainingRomaji);
    assert.equal(await status.innerText(), "手本使用");
    await button(area, "もう一度").click();
    await hidden(area, item);
  }
  await button(area, "練習を閉じる").click();
  await page.locator('main a[href="/karuta"]').waitFor();
}

async function waitForClassics(area) {
  await button(area, "一人練習　開く").waitFor();
  assert.equal(await area.page().locator("h1").innerText(), "百人一首");
  assert.match(await area.innerText(), /英字・ローマ字入力のみ/);
}

async function openMenu(area) {
  const toggle = area.getByRole("button", { name: /^一人練習\s+(開く|閉じる)$/ });
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  assert.equal(await area.locator(".ogura-menu").count(), 1);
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
    assert.equal(await typed(area), author);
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
    const before = await writes();
    const original = await field.elementHandle();
    if (mode === "下の句当て") await checkLowerPrefix(area, update);
    for (let i = mode === "下の句当て" ? 5 : 1; i < example.length; i++) await update(example.slice(0, i));
    assert.equal(await typed(area), example.slice(0, -1));
    assert.equal(await writes(), before);
    await update(example);
    assert.equal(await field.count(), 0);
    assert.equal(await typed(area), example);
    assert.equal(await status.innerText(), memory ? "自力で正解" : "手本使用");
    assert.equal(await writes(), before + 1);
    await end(example, original);
    assert.equal(await writes(), before + 1);
    await button(area, hundred ? "次へ" : "もう一度").click();
    await original.evaluate((el, data) => {
      el.value = data;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data }));
    }, example);
    await original.dispose();
    assert.equal(await typed(area), "");
    assert.equal(await status.innerText(), "");
    if (mode === "下の句当て" || mode === "作者当て") {
      const author = mode === "作者当て" ? example : undefined;
      if (!useWebKit && !physical) await nativeComposition(area, author);
      else await checkKanaConversion(area, update, end, author);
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
    assert.equal(await area.getByRole("status").innerText(), "手本使用");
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
    assert.equal(await area.getByRole("status").innerText(), "自力で正解");
    await button(area, "もう一度").dblclick();
    await checkGuide(area, "", "");
    assert.equal(await area.getByRole("status").innerText(), "");
    assert.ok(await button(area, "答えを見る").isVisible());
    await concealed();
    await typeKeys(area, example[0]);
    await checkGuide(area, example[0], author ? "あ" : "");
    await concealed();
    if (author) {
      await typeKeys(area, "riharanonarihiraasonn");
      assert.equal(await area.getByRole("status").innerText(), "自力で正解");
      assert.equal(await area.locator(".ogura-reading").textContent(), item.authorReading);
    }
    await button(area, "練習を閉じる").click();
    assert.match(await area.innerText(), /ヒントなしで正解\s+1 \/ 100首/);
  }
}

async function inOtherTab(page, play) {
  const other = await page.context().newPage();
  other.setDefaultTimeout(8000);
  try {
    await other.goto(page.url());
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

async function settledScroll(page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return scrollY;
  });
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
    await waitForClassics(area);
    await openMenu(area);
    await button(area, "百首通し").click();
    await button(area, "第2番から始める").click();
    await checkGuide(area, "", "", example);
    if (!interrupted) {
      await typeKeys(area, example.slice(0, 5));
      assert.equal(await typed(area), example.slice(0, 5));
    }
  }
  await typeKeys(area, example);
  await button(area, "次へ").click();
  assert.match(await area.locator("h3").innerText(), /第3番/);
  await checkGuide(area, "", "", keys(pilot[2].segments));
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
  assert.equal(await typed(area), example.slice(0, -1));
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
  await tab.goto(url);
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
      await waitForClassics(area);
      await openMenu(area);
      await button(area, "百首通し").click();
      await button(area, `第${number}番から始める`).click();
    }
    assert.ok((await area.locator("h3").innerText()).includes(`第${number}番`));
    const example = keys(item.segments);
    await checkGuide(area, "", "", example);
    const release = number === 100 ? [
      await holdResume(page.context(), page.url(), true),
      await holdResume(page.context(), page.url(), false),
    ] : [];
    if (release.length) await page.bringToFront();
    await typeKeys(area, example);
    for (const finish of release) await finish();
    if (number !== 100) await button(area, "次へ").click();
  }
  await area.getByText("百首通しを完走しました", { exact: true }).waitFor();
  await page.reload();
  await waitForClassics(area);
  await openMenu(area);
  await button(area, "百首通し").click();
  await area.getByText("百首通しを完走しました", { exact: true }).waitFor();
  await area.getByText("再開できるのは新しい回だけです。歌ごとの記録と「苦手な歌」は残ります。", { exact: true }).waitFor();
  await button(area, "新しい回を始める").click();
  assert.match(await area.locator("h3").innerText(), /第1番/);
  await checkGuide(area, "", "", keys(pilot[0].segments));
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
  await page.reload();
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
    await other.goto(page.url());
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

async function check(page, origin, width) {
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
  await visitLibrary(page, kana);
  await back.click();
  await page.locator(`main a[href="${path}"]`).click();
  const area = page.locator(".classics");
  await waitForClassics(area);
  assert.equal(await button(page, kana).getAttribute("aria-pressed"), "true");
  await page.locator('main a[href="/karuta"]').waitFor();
  assert.match(await area.innerText(), /上の入力方式で「英字・ローマ字」を選んでください/);
  assert.equal(await page.locator(`main a[href^="${libraryPath}/"]`).count(), 0);
  await openMenu(area);
  assert.equal(await area.locator(".ogura-menu li button:disabled").count(), 10);
  assert.ok(await button(area, "今日の一首").isDisabled());
  await button(area, "百首通し").click();
  assert.ok(await button(area, "第1番から始める").isDisabled());
  await button(area, "一人練習　閉じる").click();
  await button(page, "英字・ローマ字").click();
  await page.waitForLoadState("networkidle");
  const storage = () => page.evaluate(async () => [
    { ...localStorage }, { ...sessionStorage }, document.cookie, await indexedDB.databases(),
  ]);
  const before = await storage();
  const traffic = [];
  page.on("request", req => {
    if (req.method() !== "GET" || ["fetch", "xhr", "ping"].includes(req.resourceType())) traffic.push(req.url());
  });
  page.on("websocket", ws => traffic.push(ws.url()));
  for (const item of pilot) {
    await exercise(page, item, false);
    await exercise(page, item, true);
    assert.equal(page.url(), origin + path);
  }
  await lowerSeventeen(area);
  await memoryModes(area);
  const after = await storage();
  assert.ok(after[0][progressKey]);
  assert.doesNotMatch(after[0][progressKey], /xyz|ariwara|arihara|discard|karaku|typedRomaji|reading|"input"/);
  delete after[0][progressKey];
  assert.deepEqual(after, before);
  assert.deepEqual(traffic, []);
  await resume(page, area);
  if (width === 1160) await finishHundred(page, area);
  for (const clear of [false, true]) await restartAfterDeletion(page, area, clear);
  await button(area, "第1番から始める").click();
  await typeKeys(area, keys(pilot[0].segments));
  // Do not refocus the input after the double-click.
  await button(area, "次へ").dblclick();
  const second = keys(pilot[1].segments);
  await checkGuide(area, "", "", second);
  await typeKeys(area, second[0]);
  await checkGuide(area, second[0], "", second.slice(1));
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
  }
  // Set a fixed clock only after the regular exercises in this browser context.
  for (const before of [true, false]) await completeAfterReadFailure(page, area, origin, before);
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
  for (const physical of [false, true]) await composingPractice(browser, origin, physical);
  for (const width of [1160, 390, 320]) {
    const context = await browser.newContext({ locale: "ja-JP", viewport: { width, height: 860 } });
    await check(await context.newPage(), origin, width);
    await context.close();
  }
  await wrappedAnswers(browser, origin, 390, 844, 395);
  await wrappedAnswers(browser, origin, 360, 780, 448);
  await wrappedAnswers(browser, origin, 375, 812, 410);
  await wrappedAnswers(browser, origin, 320, 568, 274, "125%");
} finally {
  await browser?.close();
  await worker.dispose();
}
