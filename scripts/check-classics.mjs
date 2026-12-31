// npm run build && node scripts/check-classics.mjs
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { JapaneseTypingEngine } from "../src/shared/typing-engine.ts";
import { assertNoDrafts } from "./classics-drafts.mjs";
import { assets, localWorker, migrateTestDatabase } from "./local-worker.mjs";

const pilot = JSON.parse(readFileSync("data/classics/pilot.json", "utf8"));
const additions = JSON.parse(readFileSync("data/classics/ogura.json", "utf8"));
const adoption = readFileSync("data/classics/OGURA.md", "utf8");
const progressKey = "dakenbu:ogura";
const sources = readFileSync("data/classics/SOURCES.md", "utf8");
const keys = parts => new JapaneseTypingEngine(parts.map(p => p.reading).join("")).getDisplayState().remainingRomaji;
const button = (area, name) => area.getByRole("button", { name, exact: true });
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
  const field = area.locator("textarea");
  const status = area.getByRole("status");
  const example = keys(lower ? item.segments.slice(3) : item.segments);
  if (lower) await hidden(area, item);
  else assert.equal(await area.locator(".font-mono:not(textarea)").innerText(), example);
  async function switchTo(vertical) {
    const original = await field.elementHandle();
    const selection = el => [el.value, el.selectionStart, el.selectionEnd, el.selectionDirection];
    await field.evaluate(el => el.setSelectionRange(1, 3, "backward"));
    const before = await field.evaluate(selection);
    await button(area, vertical ? "縦書き" : "横書き").click();
    assert.ok(await field.evaluate((el, node) => el === node, original));
    await original.dispose();
    assert.deepEqual(await field.evaluate(selection), before);
    assert.ok(await area.locator(".classic-lines, .classic-lines span").evaluateAll(
      (nodes, mode) => nodes.every(el => getComputedStyle(el).writingMode === mode), vertical ? "vertical-rl" : "horizontal-tb"));
    assert.ok(await area.locator(".font-mono").evaluateAll(nodes => nodes.every(el => getComputedStyle(el).writingMode === "horizontal-tb")));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (vertical && page.viewportSize().width === 320) {
      const concealed = lower && await button(area, "答えを見る").isVisible();
      await checkVerticalScroll(area, concealed ? item.segments[2] : item.segments.at(-1));
    }
  }
  await field.fill(example.slice(0, 4));
  await switchTo(true);
  if (lower) await hidden(area, item);
  assert.equal(await status.innerText(), "");
  await field.press("Enter");
  await switchTo(false);
  assert.equal(await status.innerText(), "もう一度");
  for (const value of ["", "!" + example, example.slice(0, -1), example + "a"]) {
    await field.fill(value);
    assert.equal(await status.innerText(), "");
    await button(area, "確定").click();
    assert.equal(await status.innerText(), "もう一度");
    assert.equal(await field.inputValue(), value);
    // The user's own input may contain the answer.
    if (!value && lower) await hidden(area, item);
  }
  await field.fill(example);
  await field.press("Enter");
  assert.equal(await status.innerText(), lower ? "自力で正解" : "手本使用");
  for (const part of item.segments) {
    const text = await area.locator(".classic-lines").innerText();
    assert.ok(text.includes(part.text) && text.includes(part.reading));
  }
  if (lower) {
    await button(area, "もう一度").click();
    assert.equal(await field.inputValue(), "");
    await hidden(area, item);
    await field.fill(example.slice(0, 4));
    await button(area, "答えを見る").click();
    assert.equal(await field.inputValue(), example.slice(0, 4));
    await switchTo(true);
    assert.equal(await area.locator(".font-mono:not(textarea)").innerText(), example);
    await field.fill(example);
    await button(area, "確定").click();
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
    const field = area.locator("textarea");
    await field.fill("xyz");
    await button(area, "確定").click();
    await button(area, "縦書き").click();
    await concealed();
    await button(area, "答えを見る").click();
    assert.equal(await field.inputValue(), "xyz");
    await attribution(area, item);
    if (author) assert.ok((await area.innerText()).includes(item.authorReading));
    assert.ok(await area.page().evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await button(area, "横書き").click();
    await field.fill(example);
    await field.press("Enter");
    assert.equal(await area.getByRole("status").innerText(), "手本使用");
    await button(area, "もう一度").click();
    assert.equal(await field.inputValue(), "");
    await concealed();
    await field.fill(example);
    await button(area, "確定").dblclick();
    assert.equal(await area.getByRole("status").innerText(), "自力で正解");
    await button(area, "もう一度").dblclick();
    assert.equal(await field.inputValue(), "");
    assert.equal(await area.getByRole("status").innerText(), "");
    assert.ok(await button(area, "答えを見る").isVisible());
    await concealed();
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
  const field = library.locator("textarea");
  await field.fill(keys(pilot.find(item => item.number === 1).segments));
  await field.press("Enter");
  await button(library, "次へ").waitFor();
  return library.page().evaluate(key => localStorage.getItem(key), progressKey);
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
  const field = area.locator("textarea");
  for (const interrupted of [false, true]) {
    await page.reload();
    await waitForClassics(area);
    await openMenu(area);
    await button(area, "百首通し").click();
    await button(area, "第2番から始める").click();
    assert.equal(await field.inputValue(), "");
    if (!interrupted) await field.fill("discard");
  }
  await field.fill(keys(pilot.find(item => item.number === 2).segments));
  await field.press("Enter");
  await button(area, "次へ").click();
  assert.match(await area.locator("h3").innerText(), /第3番/);
  assert.equal(await field.inputValue(), "");
}

async function confirmAfterReadFailure(page, area, origin, recoverBefore) {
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
  const field = area.locator("textarea");
  await field.fill(keys(first.segments));
  if (recoverBefore) await restore.evaluate(fn => fn());
  await field.press("Enter");
  if (recoverBefore) {
    await button(area, "次へ").click();
  } else {
    const reload = button(area, "進捗を再読み込み");
    await reload.waitFor();
    assert.ok(await reload.evaluate(el => el.getBoundingClientRect().height >= 44));
    assert.match(await alert.innerText(), /進捗を読み込めませんでした。そのため、今回の回答は記録していません。/);
    assert.doesNotMatch(await area.innerText(), /手本使用|次へ|練習を閉じる/);
    await hidden(area, first);
    assert.equal(await area.locator("textarea, .classic-paper, .ogura-menu").count(), 0);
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
  const field = area.locator("textarea");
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
    assert.equal(await field.inputValue(), "");
    const release = number === 100 ? [
      await holdResume(page.context(), page.url(), true),
      await holdResume(page.context(), page.url(), false),
    ] : [];
    await field.fill(keys(item.segments));
    await field.press("Enter");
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
  assert.equal(await field.inputValue(), "");
  await area.getByText("0 / 100首 完了", { exact: true }).waitFor();
  await field.fill(keys(pilot.find(item => item.number === 1).segments));
  await field.press("Enter");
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
  await area.locator("textarea").fill(keys(pilot.find(item => item.number === 1).segments));
  await button(area, "確定").click();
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
    await library.locator("textarea").waitFor();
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
  await memoryModes(area);
  const after = await storage();
  assert.ok(after[0][progressKey]);
  assert.doesNotMatch(after[0][progressKey], /xyz|ariwara|discard|"input"/);
  delete after[0][progressKey];
  assert.deepEqual(after, before);
  assert.deepEqual(traffic, []);
  await resume(page, area);
  if (width === 1160) await finishHundred(page, area);
  for (const clear of [false, true]) await restartAfterDeletion(page, area, clear);
  await page.goto(origin + path + "/");
  await waitForClassics(area);
  assert.equal(await area.locator("textarea").count(), 0);
  await back.click();
  const passages = await visitLibrary(page, "英字・ローマ字");
  if (await passages.count()) {
    await passages.first().click();
    await page.getByRole("region", { name: "全文" }).waitFor();
    await page.locator(".exercise-start").click();
    await page.locator(".exercise-start").waitFor({ state: "hidden" });
  }
  // Set a fixed clock only after the regular exercises in this browser context.
  for (const before of [true, false]) await confirmAfterReadFailure(page, area, origin, before);
  assert.deepEqual(errors, []);
  console.log(width + "px: hyakunin-isshu and long-text OK");
}

checkDrafts();
const worker = localWorker();
let browser;
try {
  const { origin } = await worker.ready;
  await migrateTestDatabase(await worker.getD1Database("DB"));
  browser = await chromium.launch({ channel: "chrome" });
  for (const width of [1160, 320]) {
    const context = await browser.newContext({ locale: "ja-JP", viewport: { width, height: 860 } });
    await check(await context.newPage(), origin, width);
    await context.close();
  }
} finally {
  await browser?.close();
  await worker.dispose();
}
