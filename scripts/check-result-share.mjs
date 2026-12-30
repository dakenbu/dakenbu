// Run after npm run build. Only local public courses, in disposable browser
// contexts. Never use the system clipboard, share sheet or an actual X window.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { buffer } from "node:stream/consumers";
import { after, before, test } from "node:test";
import { chromium, webkit } from "playwright-core";
import places from "../data/world-places.json" with { type: "json" };
import { CHALLENGES, RESULT_IMAGE } from "../src/shared/challenges.ts";
import { kanaKeys } from "../src/shared/kana-layout.ts";
import { localWorker, migrateTestDatabase } from "./local-worker.mjs";

const worker = localWorker();
const snapshots = process.env.RESULT_SHARE_SNAPSHOTS;
const button = (page, name) => page.getByRole("button", { name, exact: true });
const prefix = "dakenbu_world_v1:";
let origin, browser;
let tabKey = "Tab";
before(async () => {
  ({ origin } = await worker.ready);
  await migrateTestDatabase(await worker.getD1Database("DB"));
  browser = process.env.RESULT_SHARE_BROWSER === "webkit" ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  if (process.platform === "darwin" && browser.browserType().name() === "webkit") tabKey = await detectTabKey();
  if (snapshots) await mkdir(snapshots, { recursive: true });
});
after(async () => {
  await browser?.close();
  await worker.dispose();
});

// macOS の WebKit は設定によって Tab でリンクやボタンを飛ばす。
async function detectTabKey() {
  const page = await browser.newPage();
  try {
    await page.setContent('<button>開始</button><a href="#">リンク</a><textarea></textarea>');
    for (const key of ["Tab", "Alt+Tab"]) {
      await page.locator("button").focus();
      await page.keyboard.press(key);
      if (await page.locator("a").evaluate(el => el === document.activeElement)) return key;
    }
    assert.fail("Tab と Alt+Tab のどちらでもボタンからリンクへ移動できません");
  } finally {
    await page.close();
  }
}

async function visit(t, topic, kana) {
  const context = await browser.newContext({ locale: "ja-JP", serviceWorkers: "block", hasTouch: kana,
    viewport: kana ? { width: 320, height: 440 } : { width: topic === "physics" ? 600 : 1120, height: 800 } });
  const errors = [];
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
  });
  await context.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (request.method() !== "GET" && !url.pathname.startsWith("/api/visits") &&
        url.pathname !== `/api/open/${topic}/v2/sessions`) {
      errors.push("unexpected write");
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => errors.push(error.message));
  await page.clock.install();
  await page.addInitScript(({ completed, prefix }) => {
    for (const name of completed) localStorage.setItem(prefix + name, "1");
    localStorage.setItem("dakenbu_sound_enabled", "false");
    window.testTime = 100.25;
    performance.now = () => window.testTime;
    const state = window.handoff = { opened: [], denied: true, cancelled: true };
    const dataURL = blob => new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(blob);
    });
    window.open = (...args) => { state.opened.push(args); return null; };
    document.execCommand = () => false;
    window.ClipboardItem = class { constructor(data) { this.data = data; } };
    let denyText = true;
    Object.defineProperties(navigator, {
      clipboard: { value: {
        async writeText(text) {
          if (denyText) {
            denyText = false;
            throw new DOMException("denied", "NotAllowedError");
          }
          state.copiedText = text;
        },
        async write([item]) {
          if (state.denied) throw new DOMException("denied", "NotAllowedError");
          state.copied = await dataURL(item.data["image/png"]);
        },
      } },
      canShare: { value: data => data.files?.[0]?.type === "image/png" },
      share: { value: async ({ files, text }) => {
        state.file = await dataURL(files[0]);
        state.text = text;
        if (state.cancelled) throw new DOMException("cancel", "AbortError");
      } },
    });
    state.stubbed = true;
  }, { prefix, completed: topic === "world" ? Object.keys(places).slice(0, 85) : [] });
  await page.goto(origin + CHALLENGES[topic].path + "?omit=yes#omit");
  assert.ok(await page.evaluate(() => window.handoff.stubbed));
  await button(page, kana ? "かな入力（JIS）" : "英字・ローマ字").click();
  return page;
}

async function checkActions(page, copyLabel) {
  const card = page.locator(".challenge-result");
  const retry = button(card, "もう一度打つ");
  const actions = retry.or(card.getByRole("link", { name: "Xで共有", exact: true }))
    .or(button(card, "画像で共有")).or(button(card, "結果をコピー")).or(button(card, "コピーしました"));
  const boxes = await actions.evaluateAll(elements => elements.map(el => {
    const { top, bottom, left, right, width, height } = el.getBoundingClientRect();
    const { borderRadius, border, borderWidth, padding, color, fontSize, fontWeight,
      backgroundColor, backgroundImage, boxShadow } = getComputedStyle(el);
    const face = el.querySelector(":scope > span");
    const line = face && getComputedStyle(face);
    return { name: el.textContent.trim(), top, bottom, left, right, centerY: (top + bottom) / 2,
      iconWidth: el.querySelector("svg")?.getBoundingClientRect().width ?? 0,
      underlined: line?.borderBottomStyle === "solid" && line.borderBottomWidth === "1px" &&
        line.borderBottomColor !== "rgba(0, 0, 0, 0)" && Math.abs(face.getBoundingClientRect().width + 8 - width) < 1,
      appearance: { height, borderRadius, border, borderWidth, padding, color, fontSize, fontWeight,
        backgroundColor, backgroundImage, boxShadow } };
  }));
  assert.deepEqual(boxes.map(box => box.name), ["もう一度打つ", "Xで共有", "画像で共有", copyLabel]);
  assert.notEqual(boxes[0].appearance.color, boxes[1].appearance.color, "再挑戦を主操作として区別する");
  assert.notEqual(boxes[0].appearance.boxShadow, "none", "再挑戦の立体キーを保つ");
  assert.ok(await retry.evaluate(el => el.closest(".challenge-result").querySelector("dl")
    .getBoundingClientRect().bottom <= el.getBoundingClientRect().top), "記録の下に操作を置く");
  const width = page.viewportSize().width;
  const bounds = await retry.evaluate(el => el.parentElement.getBoundingClientRect().toJSON());
  const style = boxes[1].appearance;
  assert.ok(style.height >= 44);
  assert.equal(style.color, "rgb(21, 90, 64)");
  assert.equal(style.fontSize, width <= 390 ? "13px" : "14px");
  assert.equal(style.fontWeight, "700");
  assert.equal(style.borderWidth, "0px");
  assert.equal(style.backgroundColor, "rgba(0, 0, 0, 0)");
  assert.equal(style.backgroundImage, "none");
  assert.equal(style.boxShadow, "none");
  const rowBreaks = [];
  for (const [i, box] of boxes.entries()) {
    assert.ok(box.left >= Math.max(0, bounds.left) && box.right <= Math.min(width, bounds.right), box.name);
    if (!i) continue;
    assert.ok(box.underlined, box.name);
    if (i > 1) {
      assert.deepEqual(box.appearance, style, box.name);
      assert.equal(box.iconWidth, width === 320 ? 0 : 16, box.name);
    }
    const previous = boxes[i - 1];
    const sameRow = Math.abs(box.centerY - previous.centerY) < 1;
    if (!sameRow) rowBreaks.push(i);
    assert.ok(sameRow ? box.left >= previous.right : box.top >= previous.bottom, box.name);
    if (sameRow && width >= 510) assert.equal(box.left - previous.right, i === 1 ? 24 : 18, box.name);
  }
  assert.deepEqual(rowBreaks, width >= 600 ? [] : [1], `${width}pxで共有3つを一組にする`);
  await retry.focus();
  for (let i = 1; i < boxes.length; ++i) {
    await page.keyboard.press(tabKey);
    assert.ok(await actions.nth(i).evaluate(el =>
      el === document.activeElement && parseFloat(getComputedStyle(el).outlineWidth) > 0), boxes[i].name);
  }
  return rowBreaks;
}

async function checkNarrowWidths(page, copyLabel) {
  const viewport = page.viewportSize();
  if (viewport.width !== 600) return;
  for (const width of [510, 390]) {
    await page.setViewportSize({ ...viewport, width });
    await checkActions(page, copyLabel);
  }
  await page.setViewportSize(viewport);
}

async function checkPress(page) {
  const action = button(page, "画像で共有");
  const face = action.locator(":scope > span");
  const line = () => face.evaluate(el => getComputedStyle(el).borderBottomColor);
  await page.mouse.move(0, 0);
  const normal = await line();
  for (const [reducedMotion, travel] of [["no-preference", 1], ["reduce", 0]]) {
    await page.emulateMedia({ reducedMotion });
    await action.hover();
    assert.notEqual(await line(), normal, "ホバーで下線を強調する");
    const hitArea = await action.boundingBox();
    const resting = await face.boundingBox();
    await page.mouse.down();
    try {
      assert.notEqual(await line(), normal, "押下で下線を強調する");
      assert.equal((await face.boundingBox()).y - resting.y, travel);
      assert.deepEqual(await action.boundingBox(), hitArea);
    } finally {
      await page.mouse.move(0, 0);
      await page.mouse.up();
    }
  }
  await page.emulateMedia({ reducedMotion: null });
}

async function play(page, kana, target) {
  await page.locator(".exercise-start").click();
  await page.locator(".start-countdown").waitFor();
  const advance = async ms => {
    await page.evaluate(ms => { window.testTime += ms; }, ms);
    await page.clock.fastForward(ms);
  };
  for (let i = 0; i < 3; ++i) await advance(1000);
  await page.locator(".prompt-cursor").waitFor();
  let keys = 0, words = 0;
  while (keys < target || (target >= 1000 && words < 100)) {
    assert.ok(words < 300);
    const strokes = kana
      ? [...await page.locator(".prompt-reading").textContent()].flatMap(letter => kanaKeys(letter))
      : [...await page.locator(".prompt-guide").textContent()].map(key => ({ key }));
    await page.evaluate(({ strokes, kana }) => {
      const target = kana ? document.querySelector("[data-kana-board]") : window;
      for (const { code, shift, key } of strokes) {
        const event = new KeyboardEvent("keydown", { code, key: key ?? "?", shiftKey: shift, bubbles: true, cancelable: true });
        Object.defineProperty(event, "timeStamp", { value: performance.now() });
        target.dispatchEvent(event);
      }
    }, { strokes, kana });
    keys += strokes.length;
    ++words;
  }
  await advance(60000);
  await page.locator(".challenge-result").waitFor();
  const rowBreaks = await checkActions(page, "結果をコピー");
  return { words, score: keys * 10, rowBreaks };
}

async function readPreview(page, name, { score, words }, worldCount) {
  await button(page, "画像で共有").click();
  const img = page.locator("dialog[open] img");
  await img.waitFor();
  const alt = await img.getAttribute("alt");
  assert.ok(alt.includes(`${score.toLocaleString("ja-JP")} pt、${words}問完走`), alt);
  if (score >= 10000) assert.ok(alt.includes("評価 S+"));
  const src = await img.getAttribute("src");
  assert.match(src.slice(0, 30), /^data:image\/png;base64,/);
  const bytes = Buffer.from(src.split(",")[1], "base64");
  assert.equal(bytes.readUInt32BE(16), RESULT_IMAGE.width);
  assert.equal(bytes.readUInt32BE(20), RESULT_IMAGE.height);
  // Read actual rendered pixels, including the course-specific illustration.
  const pixels = await img.evaluate(async image => {
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const world = !!document.querySelector(".challenge-result .world-map");
    function countPixels(x, y, width, height, matches) {
      const { data } = ctx.getImageData(x, y, width, height);
      let count = 0;
      for (let i = 0; i < data.length; i += 4) if (matches(data[i], data[i + 1], data[i + 2])) ++count;
      return count;
    }
    const green = (r, g) => r < 80 && g > r + 40;
    const vermilion = (r, g, b) => Math.abs(r - 184) < 5 && Math.abs(g - 59) < 5 && Math.abs(b - 42) < 5;
    return {
      green: world ? countPixels(220, 179, 840, 366, green) : countPixels(28, 610, 646, 323, green),
      total: world ? countPixels(480, 550, 320, 55, green) : 0,
      tag: countPixels(20, 520, 450, 103, vermilion),
      paper: [...ctx.getImageData(1, 1, 1, 1).data],
    };
  });
  assert.deepEqual(pixels.paper, [247, 246, 240, 255]);
  assert.ok(pixels.green > 100);
  if (worldCount !== undefined) {
    assert.ok(alt.includes(`世界地図　累計 ${worldCount} / 218問`), alt);
    assert.ok(pixels.total > 100, "地図下の緑の累計");
  }
  const achieved = worldCount === CHALLENGES.world.wordCount;
  assert.equal(alt.match(/世界一周達成！/g)?.length ?? 0, achieved ? 1 : 0);
  if (achieved) assert.ok(pixels.tag > 1000, "地図左下の朱色の達成札");
  else assert.equal(pixels.tag, 0);
  assert.ok(await page.locator("dialog[open]").evaluate(el => el.scrollWidth <= el.clientWidth && el.clientHeight <= innerHeight));
  assert.ok((await page.locator("a[download]").getAttribute("href")) === src);
  if (snapshots) await writeFile(`${snapshots}/${name}.png`, bytes);
  return { src, bytes, alt };
}

for (const topic of ["world", "physics", "quantum"]) for (const kana of [false, true]) {
  const name = topic + (kana ? "-kana" : "-roman");
  test(name + " の記録票でプレビュー・保存・共有・再挑戦", async t => {
    const page = await visit(t, topic, kana);
    const first = await play(page, kana, 1);
    await checkNarrowWidths(page, "結果をコピー");
    if (topic === "physics" && !kana) await checkPress(page);
    const nickname = page.locator(".open-register-input");
    await nickname.fill("入力を保持");
    let worldCount = topic === "world" ? 86 : undefined;
    const shot = await readPreview(page, name, first, worldCount);
    assert.deepEqual(await page.evaluate(() => window.handoff), { opened: [], denied: true, cancelled: true, stubbed: true });
    if (topic === "world") {
      const tab = await page.context().newPage();
      await tab.goto(origin + "/world-atlas-license.txt");
      await tab.evaluate(({ prefix, names }) => {
        for (const name of names) localStorage.setItem(prefix + name, "1");
      }, { prefix, names: Object.keys(places) });
      await tab.close();
      await page.locator(".world-map figcaption").filter({ hasText: "世界一周達成" }).waitFor();
      worldCount = 218;
      assert.ok(await page.locator("dialog[open] img").getAttribute("src") === shot.src);
    }
    const copy = button(page, "画像をコピーしてXを開く");
    await copy.click();
    await page.locator("dialog [role=alert]").filter({ hasText: "画像を保存" }).waitFor();
    assert.equal(await page.evaluate(() => window.handoff.opened.length), 0);
    await page.evaluate(() => { window.handoff.denied = false; });
    await copy.click();
    const manual = page.getByRole("link", { name: "Xを開く", exact: true });
    await manual.waitFor();
    const href = await manual.getAttribute("href");
    assert.deepEqual(await page.evaluate(() => window.handoff.opened), [[href, "_blank", "noopener,noreferrer"]]);
    const chooser = button(page, "共有先を選ぶ");
    await chooser.click();
    await page.waitForFunction(() => !!window.handoff.file && !document.querySelector("dialog button:disabled"));
    assert.equal(await page.locator("dialog [role=alert]").count(), 0);
    await page.evaluate(() => { window.handoff.cancelled = false; window.handoff.file = null; });
    await chooser.click();
    await page.waitForFunction(() => !!window.handoff.file);
    const state = await page.evaluate(() => window.handoff);
    assert.ok(state.copied === shot.src && state.file === shot.src);
    assert.equal(new URL(href).searchParams.get("text"), state.text);
    assert.ok(state.text.includes(CHALLENGES[topic].title) && state.text.includes(kana ? "かな" : "ローマ字"));
    assert.ok(state.text.endsWith(CHALLENGES[topic].path));
    assert.doesNotMatch(state.text, /入力を保持|位|omit/);
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "画像を保存" }).click();
    assert.ok((await buffer(await (await download).createReadStream())).equals(shot.bytes));
    await page.keyboard.press("Escape");
    await page.locator("dialog[open]").waitFor({ state: "hidden" });
    assert.ok(await button(page, "画像で共有").evaluate(el => el === document.activeElement));
    assert.equal(await nickname.inputValue(), "入力を保持");
    await page.keyboard.press(tabKey);
    assert.ok(await button(page, "結果をコピー").evaluate(el => el === document.activeElement));
    await page.keyboard.press("Enter");
    const field = page.getByLabel("下の文章を選んでコピーしてください");
    await field.waitFor();
    assert.equal(await field.inputValue(), state.text);
    assert.deepEqual(await checkActions(page, "結果をコピー"), first.rowBreaks, "コピー拒否でボタンの行が変わらない");
    assert.ok(await button(page, "もう一度打つ").evaluate(retry => {
      const bar = retry.parentElement;
      const label = bar.querySelector(":scope > label:has(textarea)");
      if (!label) return false;
      const row = label.getBoundingClientRect();
      return row.width === bar.getBoundingClientRect().width &&
        [...bar.children].every(el => el === label || el.getBoundingClientRect().bottom <= row.top);
    }), "手動コピー欄は4ボタンの下に全幅で表示する");
    await page.keyboard.press("Enter");
    await button(page, "コピーしました").waitFor();
    assert.equal(await field.count(), 0);
    assert.equal(await nickname.inputValue(), "入力を保持");
    assert.equal(await page.evaluate(() => window.handoff.copiedText), state.text);
    assert.equal(await page.getByRole("link", { name: "Xで共有", exact: true }).getAttribute("href"), href);
    await checkActions(page, "コピーしました");
    await checkNarrowWidths(page, "コピーしました");
    if (topic === "world") {
      const latest = await readPreview(page, name + "-complete", first, worldCount);
      assert.ok(latest.src !== shot.src);
      await button(page, "閉じる").click();
    }
    for (const target of [0, 1000]) {
      await button(page, "もう一度打つ").click();
      const next = await readPreview(page, name + "-" + target, await play(page, kana, target), worldCount);
      assert.ok(next.src !== shot.src);
      await button(page, "閉じる").click();
      assert.ok(await button(page, "画像で共有").evaluate(el => el === document.activeElement));
    }
  });
}
