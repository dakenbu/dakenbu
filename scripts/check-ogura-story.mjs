// npm run build && npm run test:ogura-story
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { JapaneseTypingEngine } from "../src/shared/typing-engine.ts";
import { loadCommentary } from "./ogura-commentary.ts";
import { localWorker, migrateTestDatabase } from "./local-worker.mjs";

const read = name => JSON.parse(readFileSync("data/classics/ogura-story-17/" + name + ".json", "utf8"));
const { title, segments, references } = read("manuscript");
const { author, roles, shortRoles, notes, credit } = read("choices");
const scenes = read("scenes");
const commentary = loadCommentary()["ogura-017"];
const hub = "/practice/hyakunin-isshu";
const path = hub + "/17/story";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const keys = segment => new JapaneseTypingEngine(segment.reading).getDisplayState().remainingRomaji;
const mode = { 短め: shortRoles, ふつう: roles, 全文: roles.replaceAll("r", "t") };
const flip = page => page.locator(".ogura-story header button").click();
const storage = page => page.evaluate(async () => [
  { ...localStorage }, { ...sessionStorage }, document.cookie, await indexedDB.databases(),
]);

async function layout(page, label, zoom = false) {
  const problems = await page.locator(".ogura-story").evaluate((book, zoom) => {
    const errors = [];
    const article = book.querySelector("article");
    const vertical = article.dataset.vertical === "true";
    if (getComputedStyle(article).writingMode !== (vertical ? "vertical-rl" : "horizontal-tb")) errors.push("direction");
    const line = article.querySelector("p:last-child");
    const br = line?.querySelector("br");
    if (br) {
      const before = br.previousElementSibling.getBoundingClientRect();
      const after = br.nextElementSibling.getBoundingClientRect();
      if (vertical ? after.right > before.left + 1 : after.top < before.bottom - 1) errors.push("missing sentence break");
    }
    if (line?.textContent === "十枚。百枚。") {
      const rect = line.getBoundingClientRect();
      if ((vertical ? rect.width : rect.height) > parseFloat(getComputedStyle(line).lineHeight) + 1) errors.push("split count");
    }
    if (document.documentElement.scrollWidth > innerWidth + 1) errors.push("page width");
    const boxes = [];
    for (const el of book.querySelectorAll("header, article, .story-illustration, footer")) {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      const name = el.className || el.tagName;
      if (left < -1 || right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1) errors.push(name + " width");
      if (!zoom && !book.querySelector("details[open]") && (top < -1 || bottom > innerHeight + 1)) {
        errors.push(name + " outside screen " + top + "…" + bottom);
      }
      if (boxes.some(b => left < b.right - 1 && top < b.bottom - 1 && right > b.left + 1 && bottom > b.top + 1)) {
        errors.push(name + " overlaps");
      }
      boxes.push({ left, right, top, bottom });
    }
    for (const el of book.querySelectorAll(".story-reading, .story-romaji")) {
      if (getComputedStyle(el).writingMode !== "horizontal-tb") errors.push("vertical guide");
    }
    return errors;
  }, zoom);
  assert.deepEqual(problems, [], label + " " + problems.join(", "));
}

async function checkFrame(page, scene, expected) {
  const image = page.locator(".story-illustration");
  const frame = await image.evaluate((img, frames) => {
    const style = getComputedStyle(img);
    const rect = img.getBoundingClientRect();
    return {
      path: new URL(img.src).pathname, fit: style.objectFit,
      position: parseFloat(style.objectPosition) * (frames - 1) / 100,
      widthError: Math.abs(rect.width - rect.height * img.naturalWidth / img.naturalHeight / frames),
    };
  }, scene.frames);
  assert.ok(frame.path.includes("/" + scene.src.slice(0, -5) + "-") && frame.path.endsWith(".webp"), scene.src);
  assert.equal(frame.fit, "cover");
  assert.ok(frame.widthError < 1, "May show a neighboring frame in " + scene.src);
  assert.ok(Math.abs(frame.position - expected) < .001, scene.src + " frame " + frame.position + " expected " + expected);
}

const fold = ["mo", "u", "hi", "to", "o", "ri", "."];
const strokes = {
  16: ["ya", "ma", "wo", "hu", "ta", "tu", ",", "do", "bu", "n."],
  19: ["i", "to", "wo", "ho", "do", "cu", "."],
  21: ["mo", "u", "hi", "to", "tsu", ",", "ho", "do", "ku", "."],
  29: ["hi", "to", "o", "ri", ",", "hi", "ra", "cu", "."],
  31: fold, 33: fold,
};

async function illustrate(page, scene, reduced) {
  const parts = strokes[scene.from];
  for (const [i, part] of parts.entries()) {
    if (part.length > 1) {
      await page.keyboard.type(part.slice(0, -1));
      await checkFrame(page, scene, reduced ? 0 : i);
    }
    if (!i) {
      await page.keyboard.press("x");
      const before = await page.locator(".story-guide").textContent();
      assert.match(before, /もう一度/);
      await flip(page);
      assert.equal(await page.locator(".story-guide").textContent(), before);
      await layout(page, scene.src + " switched");
      await checkFrame(page, scene, 0);
    }
    if (scene.from === 29 && i === 1) {
      // The next kana also begins with o. A repeat must not type it.
      await page.keyboard.down("o");
      await page.keyboard.down("o");
      await page.keyboard.up("o");
      assert.equal(await page.locator(".story-romaji span").textContent(), "hito");
    } else await page.keyboard.type(part.at(-1));
    await checkFrame(page, scene, i === parts.length - 1 ? scene.frames - 1 : reduced ? 0 : i + 1);
  }
}

async function play(page, name, reduced) {
  const book = page.locator(".ogura-story");
  const input = book.locator('input[value="' + name + '"]');
  await input.check();
  await input.press("Enter");
  await input.press("Space");
  assert.ok(await input.evaluate(el => el.checked && el === document.activeElement));
  assert.equal(await book.locator("h1").textContent(), title);
  if (name === "全文") {
    await book.focus();
    await page.keyboard.press("Space");
  } else await button(page, "始める").click();
  let typed = 0;
  for (const [i, segment] of segments.entries()) {
    const n = i + 1;
    const scene = scenes.find(s => s.from <= n && n <= s.to);
    const lines = await book.locator("article p").allTextContents();
    assert.deepEqual(lines, segments.slice(n >= 38 ? 37 : Math.max(0, i - 1), n).map(s => s.display), "区間" + n);
    assert.equal(await book.locator("article br").count(), [5, 22, 30, 34, 37].includes(n) ? 1 : 0);
    assert.equal(await book.locator("details, .story-author, fieldset, .ogura-commentary").count(), 0);
    if (scene) {
      await book.locator("img").evaluate(img => img.decode());
      await checkFrame(page, scene, n === scene.from ? 0 : scene.frames - 1);
    } else assert.equal(await book.locator("img").count(), 0);
    await layout(page, "区間" + n);
    if ([17, 22, 30, 32, 34, 37, 42].includes(n)) {
      await flip(page);
      await layout(page, "区間" + n + " switched");
      if (scene) await checkFrame(page, scene, scene.frames - 1);
    }
    if (page.viewportSize().width <= 390 && [22, 34, 42].includes(n)) {
      await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
      await layout(page, "区間" + n + " 200%", true);
      await page.evaluate(() => { document.documentElement.style.fontSize = ""; scrollTo(0, 0); });
    }
    if (mode[name][i] === "r") {
      assert.equal(await book.locator(".story-guide").count(), 0);
      if (n === 1) await page.keyboard.press("Space");
      else if (n % 2) await button(page, "次へ").click();
      else await page.keyboard.press("Enter");
    } else {
      typed++;
      assert.equal(await book.locator(".story-reading").textContent(), segment.reading);
      assert.equal(await book.locator(".story-romaji").textContent(), keys(segment));
      assert.equal(await book.locator(".story-guide [role=status]").textContent(), "");
      if (scene?.from === n) await illustrate(page, scene, reduced);
      else await page.keyboard.type(keys(segment));
    }
    if (n === 41) {
      await button(page, "最後の句へ").waitFor();
      await page.keyboard.type(keys(segments[41]));
      await layout(page, "第四句の後");
      assert.equal(await book.locator("article p").count(), 4);
      assert.doesNotMatch(await book.innerHTML(), /水くくるとは|みずくくるとは|mizukukurutoha|在原業平|歌のあとで/);
      if (reduced) await button(page, "最後の句へ").click();
      else await page.keyboard.press(name === "全文" ? "Space" : "Enter");
    }
  }
  assert.equal(typed, { 短め: 14, ふつう: 24, 全文: 42 }[name]);
  assert.deepEqual(await book.locator("article p").allTextContents(), [...segments.slice(-5).map(s => s.display), "作者　" + author]);
  assert.equal(await book.locator("details[open]").count(), 0);
  const box = book.locator(".ogura-commentary");
  assert.equal(await box.count(), commentary === undefined ? 0 : 1);
  // With additional sections, the completed page can scroll even when closed.
  await layout(page, "読了", commentary !== undefined);
  if (commentary) {
    const summaries = box.locator("summary");
    assert.deepEqual(await summaries.allTextContents(), ["歌の解説", "言葉の解説", "歌の背景", "現代語訳と鑑賞の参考文献"]);
    await summaries.first().press("Space");
    assert.ok(await box.locator("p").first().textContent() === commentary.translation);
    await summaries.last().press("Enter");
    assert.equal(await box.locator("details[open]").count(), 2);
    assert.equal(await book.locator("footer > details[open]").count(), 0);
    await layout(page, "解説");
    await summaries.first().press("Space");
    await summaries.last().press("Enter");
  } else if (commentary === null) assert.match(await box.innerText(), /解説を表示できません/);
  await book.locator("summary").first().press("Enter");
  assert.deepEqual(await book.locator("details[open] p").allTextContents(), notes);
  await book.locator("summary").last().press("Space");
  assert.equal(await book.locator("details[open]").count(), 2);
  assert.equal(await book.locator("details p").last().textContent(), credit);
  assert.deepEqual(await book.locator("footer > details li a").evaluateAll(links => links.map(a => a.getAttribute("href"))), references.map(r => r.url));
  await layout(page, "出典");
  await book.focus();
  await page.evaluate(() => scrollTo(0, 0));
  await page.keyboard.press("Space");
  await page.waitForFunction(() => scrollY > 0);
  assert.equal(await book.locator("details[open]").count(), 2);
  const direction = await book.locator("article").getAttribute("data-vertical");
  await button(page, "表紙に戻る").click();
  assert.equal(await book.locator("article").getAttribute("data-vertical"), direction);
  assert.ok(await input.isChecked());
  assert.equal(await book.locator("details, img, article p").count(), 0);
}

async function check(browser, origin, width, height, name, reduced, fromHub) {
  const page = await browser.newPage({
    viewport: { width, height }, locale: "ja-JP", reducedMotion: reduced ? "reduce" : "no-preference",
  });
  page.setDefaultTimeout(8000);
  const errors = [];
  const scripts = new Set();
  const strips = new Set();
  const traffic = [];
  let reading = false;
  page.on("pageerror", error => errors.push(error.message));
  page.on("websocket", () => traffic.push("websocket"));
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (reading && !(request.method() === "GET" && strips.has(url.href))) traffic.push(request.resourceType());
    if (request.resourceType() === "script") scripts.add(url.pathname);
    if (scenes.some(s => url.pathname.includes("/" + s.src.slice(0, -5) + "-") && url.pathname.endsWith(".webp"))) {
      strips.add(url.href);
    }
    return route.continue();
  });
  const book = page.locator(".ogura-story");
  if (fromHub) {
    await page.goto(origin + hub);
    await button(page, "かな入力（JIS）").click();
    const link = page.locator('main a[href="' + path + '"]');
    await link.focus();
    await page.waitForLoadState("networkidle");
    assert.equal(strips.size, 0);
    assert.ok(![...scripts].some(file => file.includes("/OguraStory-")));
    const before = scripts.size;
    await link.press("Enter");
    await book.locator("h1").waitFor();
    assert.ok(scripts.size > before, "Story code must load on entry");
    assert.ok(await button(page, "始める").isDisabled());
    assert.equal(await button(page, "かな入力（JIS）").getAttribute("aria-pressed"), "true");
    await book.focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("Enter");
    assert.equal(await book.locator("h1").textContent(), title);
    await button(page, "英字・ローマ字").click();
  } else {
    await page.goto(origin + path + "/");
    await book.locator("h1").waitFor();
  }
  await page.waitForLoadState("networkidle");
  assert.match(await page.title(), /二本の指/);
  assert.match(await book.locator(".story-intro p").first().textContent(), /スペース/);
  assert.equal(strips.size, 6, "All strips should load with the cover");
  assert.deepEqual(await book.locator("label").allTextContents(), ["短め 99字", "ふつう 171字", "全文 549字"]);
  assert.ok(await book.locator('input[value="ふつう"]').isChecked());
  assert.equal(await book.locator("img, details, article p").count(), 0);
  await layout(page, "表紙");
  if (width === 320 && height === 568) {
    for (const vertical of [false, true]) {
      const label = vertical ? "表紙・縦書き" : "表紙・横書き";
      assert.equal(await book.locator(".story-cover").getAttribute("data-vertical"), String(vertical), label);
      const { top, bottom, scroll } = await button(page, "始める").evaluate(el => {
        const { top, bottom } = el.getBoundingClientRect();
        return { top, bottom, scroll: window.scrollY };
      });
      assert.equal(scroll, 0, label);
      // The keycap shadow extends 6px below the button with a 0.5px spread.
      assert.ok(top >= 0 && bottom + 6.5 <= height, label + " 始める " + top + "…" + bottom);
      await book.locator("header button").press("Space");
    }
    await page.setViewportSize({ width, height: 200 });
    await page.evaluate(() => scrollTo(0, 0));
    assert.ok(await button(page, "始める").evaluate(el => el.getBoundingClientRect().top >= innerHeight));
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await page.waitForFunction(() => scrollY > 0);
    assert.equal(await book.locator("h1").textContent(), title);
    await page.setViewportSize({ width, height });
  }
  if (width === 1024 || width === 390) await flip(page);
  const before = await storage(page);
  reading = true;
  await play(page, name, reduced);
  assert.deepEqual(await storage(page), before);
  assert.deepEqual(traffic, []);
  // Restart and reload mid-line. The next visit starts on the original cover.
  if (await book.locator("article").getAttribute("data-vertical") === "false") await flip(page);
  await book.locator('input[value="短め"]').check();
  await book.focus();
  await page.keyboard.press("Shift+Space");
  await book.dispatchEvent("keydown", { key: " ", code: "Space", isComposing: true });
  assert.equal(await book.locator("h1").textContent(), title);
  await page.keyboard.press("Enter");
  assert.equal(await book.locator("article").textContent(), segments[0].display);
  await page.keyboard.down("Space");
  await page.keyboard.down("Space"); // Auto-repeat as the first typing guide appears.
  await page.keyboard.up("Space");
  await page.keyboard.press("Space");
  assert.equal(await book.locator(".story-guide [role=status]").textContent(), "");
  assert.equal(await page.evaluate(() => scrollY), 0);
  await page.keyboard.type("oya");
  assert.equal(await book.locator(".story-romaji span").textContent(), "oya");
  await page.keyboard.press("Tab");
  assert.ok(await book.locator("header a").evaluate(link => link === document.activeElement));
  assert.equal(await book.locator("header a").getAttribute("href"), hub);
  reading = false;
  await page.reload();
  await book.locator("h1").waitFor();
  assert.ok(await book.locator('input[value="ふつう"]').isChecked());
  assert.equal(await book.locator("article").getAttribute("data-vertical"), "false");
  assert.equal(await book.locator(".story-guide, article p").count(), 0);
  await book.locator("header a").press("Enter");
  await page.locator(".classics").waitFor();
  assert.equal(page.url(), origin + hub);
  assert.equal(await button(page, "英字・ローマ字").getAttribute("aria-pressed"), "true");
  assert.deepEqual(errors, []);
  await page.close();
  console.log(width + "×" + height, name, reduced ? "動きを軽減" : "全コマ", "OK");
}

const worker = localWorker();
let browser;
try {
  const { origin } = await worker.ready;
  await migrateTestDatabase(await worker.getD1Database("DB"));
  browser = await chromium.launch({ channel: "chrome" });
  await check(browser, origin, 1280, 720, "ふつう", false, true);
  await check(browser, origin, 1280, 720, "全文", false, false);
  await check(browser, origin, 1024, 768, "短め", true, false);
  await check(browser, origin, 390, 844, "全文", false, false);
  await check(browser, origin, 320, 568, "全文", true, true);
} finally {
  await browser?.close();
  await worker.dispose();
}
