// Run after npm run build. Use the built Worker, a disposable local DB and
// a fresh browser profile. Advance the countdown and round on the same clock.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, webkit } from "playwright-core";
import { localWorker, migrateTestDatabase } from "./local-worker.mjs";
import { checkStage, practiceToolsPosition, waitingGeometry } from "./typing-stage.mjs";

const worker = localWorker();
const useWebKit = process.env.OVERTIME_BROWSER === "webkit";
let browser, origin;
before(async () => {
  ({ origin } = await worker.ready);
  await migrateTestDatabase(await worker.getD1Database("DB"));
  browser = useWebKit ? await webkit.launch() : await chromium.launch({
    channel: "chrome", ignoreDefaultArgs: ["--disable-back-forward-cache"],
  });
});
after(async () => {
  await browser?.close();
  await worker.dispose();
});

async function open(t, width, height, {
  random = 0.99999, zoom = 1, pack, defer = false, shortcut, tallOptions, font = 16, readyOnly = false,
} = {}) {
  const mobile = width <= 450;
  const context = await browser.newContext({
    viewport: { width, height }, isMobile: mobile, hasTouch: mobile, locale: "ja-JP",
    reducedMotion: "reduce", serviceWorkers: "block",
  });
  const page = await context.newPage();
  const errors = [], writes = [];
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
  });
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await context.route("**/*", route => {
    const request = route.request();
    if (request.method() !== "GET") writes.push(request.url());
    return new URL(request.url()).origin === origin ? route.continue() : route.abort();
  });
  // Drive timers and the game's performance clock independently. Set the
  // event timestamp explicitly when checking delayed visibility changes.
  await page.clock.install();
  await page.addInitScript(random => {
    localStorage.setItem("dakenbu_sound_enabled", "false");
    Math.random = () => random;
    const now = performance.now.bind(performance);
    performance.now = () => window.gameMs ?? now();
  }, random);
  await page.goto(origin + "/practice");
  if (tallOptions) {
    await page.evaluate(mode => {
      const key = "dakenbu_overtime_v1";
      if (mode === "最長記録") {
        localStorage.setItem(key, JSON.stringify({
          pack: "preset-ja-academic", best: { "preset-ja-daily": 75, "preset-ja-academic": 86, "preset-ja-it-ai": 92 },
        }));
      } else {
        const read = Storage.prototype.getItem;
        Storage.prototype.getItem = function (name) {
          if (name === key) throw new Error("Storage blocked");
          return read.call(this, name);
        };
      }
    }, tallOptions);
  }
  const activate = target => mobile ? target.tap() : target.click();
  await activate(page.locator('a[href="/practice/overtime"]'));
  const start = page.locator(".exercise-start");
  await start.waitFor();
  const button = name => page.getByRole("button", { name, exact: true });
  if (pack) await activate(button(pack));
  if (tallOptions) {
    // Enlarge small text on both sides of the transition. Keep the title,
    // countdown and other larger type at their original sizes.
    await page.addStyleTag({ content: `.overtime-board :is(.overtime-options, .overtime-options *,
      .exercise-number, .overtime-clock, .overtime-feedback, .overtime-notice, .overtime-missed,
      .overtime-interval, .overtime-interval b, .overtime-interval strong, .practice-tools button,
      .exercise-buttons button, .prompt-reading) { font-size: ${font}px !important }` });
    if (font > 16) await page.addStyleTag({ content: `header:has(+ main .overtime-board) nav > *,
      .overtime-board .overtime-clock b, .overtime-board .prompt-guide { font-size: ${font}px !important }` });
    if (tallOptions === "最長記録") assert.equal(await page.locator(".overtime-options small").count(), 3);
    else assert.match(await page.locator(".overtime-record").innerText(), /読み込めません/);
  }
  if (zoom !== 1) await page.evaluate(scale => { document.documentElement.style.zoom = String(scale); }, zoom);
  assert.equal(await page.title(), "延長戦 | 打鍵部");
  const shot = async label => {
    if (process.env.OVERTIME_SCREENSHOTS) {
      await page.screenshot({ path: `${process.env.OVERTIME_SCREENSHOTS}/${width}-${height}-${label}.png` });
    }
  };
  await shot("ready");
  const field = await page.getByLabel("ローマ字入力").elementHandle();
  assert.ok(await page.locator(".stage-title").innerText());
  assert.equal(await page.locator(prompts).count(), 0);
  const board = page.locator(".exercise");
  await page.evaluate(() => { window.gameMs = 97_000; });
  const controls = { page, button, activate, field, shot };
  if (readyOnly) return controls;
  // Respect the button's scroll margins on both engines. Playwright's
  // WebKit scrollIntoViewIfNeeded centres it even above a clipped header.
  if (defer && !shortcut) await start.evaluate(el => el.scrollIntoView({ block: "nearest", behavior: "instant" }));
  const title = defer && await waitingGeometry(board);
  if (shortcut) await page.keyboard.press(shortcut);
  else await activate(start);
  await page.locator(".exercise[data-playing=true] input:focus").waitFor();
  assert.ok(await field.evaluate(el => document.activeElement === el));
  if (title) await checkStage(board, { centerX: title.centerX, centerY: title.centerY });
  await shot("countdown");
  if (!defer) await finishCountdown(page);
  return controls;
}

const prompts = ".prompt-japanese, .prompt-reading, .prompt-guide, .next-prompt";

async function finishCountdown(page) {
  const field = await page.getByLabel("ローマ字入力").elementHandle();
  for (const seconds of [3, 2, 1]) {
    await page.locator(".start-countdown").filter({ hasText: `開始まで${seconds}秒` }).waitFor();
    assert.equal(await page.locator(prompts).count(), 0);
    assert.ok(await field.evaluate(el => document.activeElement === el && !el.hasAttribute("aria-describedby")));
    assert.equal(await page.locator(".overtime-clock b").first().innerText(), "30.0");
    await page.evaluate(() => { window.gameMs += 1000; });
    await page.clock.fastForward(1000);
  }
  await page.locator(".prompt-cursor").waitFor();
  assert.ok(await field.evaluate(el => document.activeElement === el && !!document.getElementById(el.getAttribute("aria-describedby"))));
  assert.equal(await page.locator(".overtime-clock b").first().innerText(), "30.0");
  assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと15打で＋2秒");
}

async function settleHeader(page) {
  await page.getByRole("banner").evaluate(async header => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(header.getAnimations({ subtree: true }).map(a => a.finished));
  });
}

async function checkFit(page) {
  await settleHeader(page);
  const bounds = await page.evaluate(() => {
    const checks = {};
    for (const css of ["button.exercise-abort", ".practice-tools button:last-child", ".prompt-guide, .start-countdown", ".overtime-clock", ".overtime-interval"]) {
      const element = document.querySelector(css);
      const { x, y, width, bottom, height } = element.getBoundingClientRect();
      checks[css] = { y, bottom, reachable: !css.includes("button") || element.contains(document.elementFromPoint(x + width / 2, y + height / 2)) };
    }
    return { checks, innerHeight, overflow: document.documentElement.scrollWidth - innerWidth };
  });
  assert.ok(bounds.overflow <= 0, "横方向のはみ出し " + bounds.overflow);
  for (const [name, box] of Object.entries(bounds.checks)) {
    assert.ok(box.y >= 0 && box.bottom <= bounds.innerHeight && box.reachable, name + "が隠れています " + JSON.stringify(bounds));
  }
}

async function checkAccessible(page, locator) {
  await settleHeader(page);
  const box = await locator.evaluate(el => {
    const { x, y, width, height, bottom } = el.getBoundingClientRect();
    const header = document.querySelector("header").getBoundingClientRect().bottom;
    return { y, bottom, header, innerHeight, reachable: el.contains(document.elementFromPoint(x + width / 2, y + height / 2)) };
  });
  assert.ok(box.y >= box.header && box.bottom <= box.innerHeight && box.reachable, JSON.stringify(box));
}

async function typeCorrect(page, left) {
  const guide = page.locator(".prompt-guide");
  while (left) {
    const keys = await guide.evaluate(el => el.textContent.slice(el.querySelector(".prompt-done").textContent.length));
    const chunk = keys.slice(0, left).replaceAll("␣", " ");
    assert.ok(chunk.length);
    await page.keyboard.type(chunk);
    left -= chunk.length;
  }
}

async function checkTouchTargets(page, selector, count) {
  const targets = page.locator(selector);
  assert.equal(await targets.count(), count);
  for (const target of await targets.all()) {
    const { width, height } = await target.boundingBox();
    assert.ok(width >= 44 && height >= 44, `${await target.innerText()} (${width}×${height})`);
  }
}

for (const [width, height, tallOptions, font = 16] of [
  [320, 900, "最長記録"], [390, 844, "最長記録"], [1024, 900, "最長記録"], [320, 900, "記録エラー"],
  [320, 1400, "最長記録", 24], [390, 1200, "最長記録", 24],
  [391, 1200, "最長記録", 24], [412, 1200, "最長記録", 24], [450, 1200, "最長記録", 24],
]) {
  test(`選択欄が伸びても問題集名、数字、第1問の中心がそろう（${width}px・${font}px・${tallOptions}）`, async t => {
    const { page } = await open(t, width, height, { defer: true, tallOptions, font });
    const board = page.locator(".exercise");
    const { centerX, centerY } = await waitingGeometry(board);
    await checkFit(page);
    await finishCountdown(page);
    await checkStage(board, { centerX, centerY });
    await checkFit(page);
    if (font > 16) {
      const nav = await page.locator("header nav").boundingBox();
      const logo = await page.locator("header > div > a").boundingBox();
      assert.ok(nav.x >= logo.x + logo.width + 6 || nav.y >= logo.y + logo.height, "打鍵部のロゴとナビが重なっています");
      assert.ok(await page.locator("header nav a").evaluateAll(links => links.every(link => {
        const range = document.createRange();
        range.selectNodeContents(link);
        return range.getClientRects().length === 1;
      })), "ナビのリンクが途中で折り返されています");
      for (const selector of ["header nav a", ":is(.exercise-buttons, .practice-tools) > button"]) {
        assert.ok(await page.locator(selector).evaluateAll(buttons => buttons.length > 0 && buttons.every(el => {
          const { left, right, top, bottom } = el.getBoundingClientRect();
          const box = el.closest("header, .exercise").getBoundingClientRect();
          return left >= box.left && right <= box.right && top >= box.top && bottom <= box.bottom;
        })), selector + "が枠からはみ出しています");
      }
    }
    if (width > 390 || font > 16) return;
    await page.setViewportSize({ width, height: 230 });
    await page.locator("[data-compact=true]").waitFor();
    await checkFit(page);
  });
}

test("カウント中に画面の幅を広げたら、狭い選択欄に合わせた余白を残さない", async t => {
  const { page, field } = await open(t, 390, 900, { defer: true, tallOptions: "最長記録" });
  const padding = () => page.locator(".stage-head").evaluate(el =>
    el.querySelector(".exercise-controls").getBoundingClientRect().top - el.getBoundingClientRect().top);
  assert.ok(await padding() > 0);
  await page.setViewportSize({ width: 1024, height: 900 });
  await checkFit(page);
  assert.equal(await padding(), 0);
  const board = page.locator(".exercise");
  const countdown = await waitingGeometry(board);
  await finishCountdown(page);
  await checkStage(board, countdown);
  assert.ok(await field.evaluate(el => document.activeElement === el));
  await checkFit(page);
});

for (const [width, height, font = 16] of [
  [640, 360], [640, 450], [640, 600], [320, 480],
  [320, 441, 24], [320, 480, 24], [320, 700, 24], [361, 450, 24], [390, 480, 24],
]) {
  test(`上部の操作が隠れるまでスクロールしても、開始時に時計と操作を表示する（${width}×${height}、${font}px）`, async t => {
    const { page, activate } = await open(t, width, height, {
      readyOnly: true, tallOptions: height > 540 || width <= 390 ? "最長記録" : undefined, font,
    });
    const title = page.locator(".stage-title");
    await title.evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
    const board = page.locator(".exercise");
    const before = await waitingGeometry(board);
    assert.ok(before.centerY < height / 2);
    await activate(page.locator(".exercise-start"));
    await page.locator(".start-countdown").waitFor();
    const checkControls = async () => {
      await checkFit(page);
      const header = await page.getByRole("banner").boundingBox();
      const controls = await page.locator(".exercise-controls").boundingBox();
      assert.ok(controls.y >= Math.max(0, header.y + header.height) - 1, JSON.stringify({ header, controls }));
    };
    await checkControls();
    const countdown = await waitingGeometry(board);
    assert.ok(countdown.centerY > before.centerY);
    await finishCountdown(page);
    await checkStage(board, countdown);
    await checkControls();
  });
}

for (const at of [2999, 3000, 3001]) {
  test(`非表示の通知が開始処理より先に届いても、タブを離れた時刻で判定する（${at}ms）`, async t => {
    const { page } = await open(t, 1280, 800, { defer: true });
    await page.evaluate(at => {
      // Deliver the visibility event late, before the countdown timer runs.
      const event = new Event("visibilitychange");
      Object.defineProperty(event, "timeStamp", { value: window.gameMs + at });
      window.gameMs += 3500;
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(event);
    }, at);
    await page.locator(at < 3000 ? ".exercise-start" : ".prompt-japanese").waitFor();
    await page.evaluate(() => {
      window.gameMs += 6500;
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    if (at < 3000) {
      assert.equal(await page.locator(prompts).count(), 0);
      assert.equal(await page.locator(".exercise-start:focus").count(), 1);
    } else {
      await page.locator(".overtime-clock b").first().filter({ hasText: "23.0" }).waitFor();
      assert.equal(await page.locator(".prompt-japanese").count(), 1);
    }
  });
}

for (const key of ["Space", "Enter"]) {
  test(`設定を開いてタブを離れたら、復帰後すぐ${key}で開始できる`, async t => {
    const { page, button } = await open(t, 1280, 800, { defer: true });
    await button("練習設定").click();
    await page.locator("dialog[open]").waitFor();
    assert.equal(await page.locator(".settings-timing").count(), 0);
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.locator(".exercise-start").waitFor();
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    assert.equal(await page.locator("dialog[open]").count(), 0);
    assert.equal(await page.locator(".exercise-start:focus").count(), 1);
    await page.keyboard.press(key);
    await finishCountdown(page);
  });
}

for (const [width, height, available, shortcut] of [
  [1280, 840], [1280, 720, undefined, "Space"], [640, 450], [640, 360],
  [390, 844, 350], [320, 568, 310], [320, 568, 230],
]) {
  test(`延長戦の入力・時計・再挑戦 (${width}×${height}、表示高${available ?? height})`, async t => {
    const { page, button, activate, field, shot } = await open(t, width, height, { defer: true, shortcut });
    if (available) {
      await page.setViewportSize({ width, height: available });
      await page.locator("[data-compact=true]").waitFor();
    }
    const board = page.locator(".exercise");
    const before = await waitingGeometry(board);
    await page.keyboard.press("Space");
    await page.keyboard.press("Enter");
    await page.keyboard.press("x");
    await finishCountdown(page);
    await checkStage(board, before);
    await checkFit(page);
    if (available) await shot("keyboard-" + available);
    const guide = await page.locator(".prompt-guide").innerText();
    assert.equal(guide.length, 15);
    await page.keyboard.type(guide.slice(0, 11));
    assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと4打で＋2秒");
    const next = await page.locator(".next-prompt").innerText();
    const lineY = async () => (await page.locator(".prompt-guide").boundingBox()).y;
    const y = await lineY();
    await page.keyboard.type("x");
    await shot("one-miss-" + (available ?? height));
    assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと4打で＋1秒");
    assert.equal(await lineY(), y);
    await page.evaluate(() => { window.gameMs += 29_999; });
    await page.keyboard.type(guide.slice(11));
    assert.ok(await field.evaluate(el => document.activeElement === el));
    assert.ok(next.endsWith(await page.locator(".prompt-japanese").innerText()));
    assert.equal(await page.locator(".overtime-notice").innerText(), "獲得 ＋1秒");
    await page.evaluate(() => { window.gameMs += 1; });
    await page.getByText("1.0", { exact: true }).waitFor();
    await shot("added-" + (available ?? height));
    await checkFit(page);
    await activate(button("練習設定"));
    await page.getByText("設定中も時間の計測は続きます。").waitFor();
    await page.evaluate(() => { window.gameMs += 1000; });
    const heading = page.locator(".overtime-result h2:focus");
    await heading.waitFor();
    assert.equal(await heading.innerText(), "31秒");
    assert.equal(await page.locator("dialog[open]").count(), 0);
    await page.getByText("このブラウザの最長 31秒").waitFor();
    if (available) await page.setViewportSize({ width, height });
    await checkAccessible(page, heading);
    if (available) await checkTouchTargets(page, ".overtime-result :is(button, a)", 5);
    assert.doesNotMatch(await page.locator(".overtime-breakdown").innerText(), /× 0回/);
    await shot("result");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await activate(button("もう一度"));
    await finishCountdown(page);
    assert.equal(await page.locator(".overtime-clock b").first().innerText(), "30.0");
    await page.keyboard.insertText("x");
    await page.keyboard.insertText("x");
    await page.locator(".overtime-missed").waitFor();
    assert.equal(await page.locator(".overtime-missed").innerText(), "この区間は延長なし");
    assert.equal(await page.locator(".overtime-live").textContent(), "この区間は延長なし");
    await shot("retry");
    await activate(button("終了"));
    await page.getByText("途中終了", { exact: true }).waitFor();
    await activate(button("問題集を変える"));
    await checkAccessible(page, page.locator(".overtime-options [aria-pressed=true]:focus"));
    if (available) await checkTouchTargets(page, ".overtime-options button, .overtime-storage summary", 4);
  });
}

for (const touch of [false, true]) {
  test(`${touch ? "タップ" : "キーボード"}で設定を閉じ、カウントダウンとお題中の空白を正しく扱う`, async t => {
    const { page, field, button, activate, shot } = await open(t, touch ? 390 : 1280, touch ? 844 : 840, { pack: "情報科学・AI", defer: true });
    const settings = button("練習設定");
    const dismiss = async () => {
      if (touch) await activate(settings);
      else {
        await settings.focus();
        await page.keyboard.press("Enter");
      }
      await page.locator("dialog[open]").waitFor();
      if (touch) await activate(button("完了"));
      else await page.keyboard.press("Escape");
      await page.locator("dialog[open]").waitFor({ state: "hidden" });
      assert.ok(await field.evaluate(el => document.activeElement === el));
    };
    await dismiss();
    await page.keyboard.press("Space");
    await finishCountdown(page);
    const guide = page.locator(".prompt-guide");
    for (let i = 0; i < 3; i++) await page.keyboard.type((await guide.innerText()).replaceAll("␣", " "));
    const text = await guide.innerText();
    assert.match(text, /o\(n␣log␣n\)/);
    await page.keyboard.type(text.split("␣")[0]);
    const cursor = page.locator(".prompt-cursor");
    assert.equal(await cursor.innerText(), "␣");
    await shot("space");
    await dismiss();
    if (touch) {
      const reopen = button("キーボードを開く");
      await checkTouchTargets(page, ".exercise-buttons > button, .practice-tools > button", 4);
      await activate(reopen);
      assert.ok(await field.evaluate(el => document.activeElement === el));
      assert.equal(await cursor.innerText(), "␣");
    }
    await page.keyboard.press("Space");
    assert.equal(await page.locator("dialog[open]").count(), 0);
    assert.equal(await cursor.innerText(), "l");
  });
}

test("幅320pxで終了と隣のボタンの間隔を保ち、練習設定を右端に置く", async t => {
  const { page, field, button, activate, shot } = await open(t, 320, 568, { readyOnly: true });
  const board = page.locator(".exercise");
  const tools = await practiceToolsPosition(board);
  await activate(board.locator(".exercise-start"));
  await finishCountdown(page);
  assert.deepEqual(await practiceToolsPosition(board), tools);
  const settings = button("練習設定");
  const stop = await button("終了").boundingBox();
  const keyboard = await button("キーボードを開く").boundingBox();
  const sound = await page.locator(".practice-tools [aria-pressed]").boundingBox();
  assert.ok(keyboard.x - stop.x - stop.width >= 12);
  assert.ok(sound.x > keyboard.x + keyboard.width);
  assert.ok((await settings.boundingBox()).x > sound.x + sound.width);
  await activate(settings);
  const dialog = page.locator("dialog[open]");
  await dialog.waitFor();
  await checkTouchTargets(page, "dialog[open] button", 10);
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await shot("settings");
  await activate(button("完了"));
  assert.ok(await field.evaluate(el => document.activeElement === el));
  assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと15打で＋2秒");
});

for (const width of [320, 390]) {
  test(`幅${width}pxで終了の右の隙間をタップしても、設定を開かず練習が続く`, async t => {
    const { page, button, field, activate } = await open(t, width, 568);
    await page.keyboard.type("oh");
    await settleHeader(page);
    const keyboard = await button("キーボードを開く").boundingBox();
    const stop = await button("終了").boundingBox();
    const y = stop.y + stop.height / 2;
    // Browsers can adjust a touch to the nearest button even if a
    // pointer hit test at the same coordinates returns the empty gap.
    for (const x of [stop.x + stop.width + 7, (stop.x + stop.width + keyboard.x) / 2]) {
      await page.touchscreen.tap(x, y);
      assert.equal(await page.locator("dialog[open], .overtime-result").count(), 0);
      assert.ok(await field.evaluate(el => el.isConnected && document.activeElement === el));
      assert.equal(await page.locator(".prompt-done").innerText(), "oh");
      assert.ok(await page.evaluate(([x, y]) => !document.elementFromPoint(x, y)?.closest("button"), [x, y]));
    }
    await activate(button("練習設定"));
    await activate(button("完了"));
    await page.keyboard.type("a");
    await activate(button("終了"));
    await page.getByText("途中終了", { exact: true }).waitFor();
    assert.equal(await page.locator(".overtime-result dd").first().innerText(), "3打");
  });
}

test("変換の通知がない先行入力が欄に残っていても、出題後に直接追加した英字だけを数える", async t => {
  const { page } = await open(t, 390, 844, { defer: true });
  const field = page.getByLabel("ローマ字入力");
  await field.evaluate(el => {
    el.value = "x";
    el.dispatchEvent(new InputEvent("input", {
      bubbles: true, data: "x", isComposing: true, inputType: "insertCompositionText",
    }));
  });
  await finishCountdown(page);
  assert.equal(await field.inputValue(), "x");
  await page.keyboard.insertText("o");
  assert.equal(await page.locator(".prompt-done").innerText(), "o");
  assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと14打で＋2秒");
  assert.equal(await field.inputValue(), "");
  await page.keyboard.insertText("h");
  assert.equal(await page.locator(".prompt-done").innerText(), "oh");
});

test("英字と日本語の変換通知を再現し、仮の子音や同じ確定通知を重ねて数えない", async t => {
  const { page, field } = await open(t, 320, 568);
  // Synthetic mobile event sequences. Chrome's native composition path
  // and physical or on-screen keyboards need separate checks.
  const compose = (prefix, result, started = true) => field.evaluate((el, [prefix, result, started]) => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Process", code: "", bubbles: true }));
    if (started) el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    const input = (text, composing) => {
      el.value = text;
      el.dispatchEvent(new InputEvent("input", {
        bubbles: true, isComposing: composing, data: text,
        inputType: composing ? "insertCompositionText" : "insertText",
      }));
    };
    for (const text of prefix) input(text, true);
    el.dispatchEvent(new CompositionEvent("compositionend", { data: result, bubbles: true }));
    input(result, false);
  }, [prefix, result, started]);
  await compose(["k", "か"], "か");
  await compose(["k", "ky", "きょ"], "きょ");
  assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと15打で＋2秒");
  await compose(["ｏ"], "o", false);
  assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと14打で＋2秒");
  await compose(["h", "ha"], "ha");
  assert.equal(await page.locator(".prompt-done").innerText(), "oha");
  assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと12打で＋2秒");
});

test("物理キーが分かる変換通知でも、英字と空白の同時確定で計算量のお題を進める", async t => {
  const { page, field } = await open(t, 1200, 800, { pack: "情報科学・AI" });
  const guide = page.locator(".prompt-guide");
  for (let i = 0; i < 3; i++) await page.keyboard.type((await guide.innerText()).replaceAll("␣", " "));
  const before = (await guide.innerText()).split("␣")[0];
  assert.ok(before.endsWith("o(n"));
  await page.keyboard.type(before.slice(0, -1));
  const cursor = page.locator(".prompt-cursor");
  for (const [word, next] of [["n", "l"], ["log", "n"]]) {
    await field.evaluate((el, word) => {
      const key = code => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Process", code, bubbles: true }));
      const edit = (text, composing) => {
        el.value = text;
        el.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: composing, data: text,
          inputType: composing ? "insertCompositionText" : "insertText" }));
      };
      for (let i = 0; i < word.length; i++) {
        key("Key" + word[i].toUpperCase());
        if (!i) el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        edit(word.slice(0, i + 1), true);
      }
      key("Space");
      el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: word + " " }));
      edit(word + " ", false);
    }, word);
    assert.equal(await cursor.innerText(), next);
    assert.match(await page.locator(".overtime-interval strong").innerText(), /で＋2秒/);
  }
  assert.equal(await page.locator(".prompt-done").textContent(), before + " log ");
});

if (!useWebKit) {
  test("Chromeの音声出力が復帰しても取り消した打鍵音は鳴らず、次の開始操作と出題では鳴る", async t => {
    const { page, button } = await open(t, 1280, 800, { defer: true });
    await page.keyboard.press("Escape");
    const start = page.locator(".exercise-start");
    await start.waitFor();
    // Observe the real output of this page immediately before the speakers.
    // Only delay resume(), leaving the audio render clock independent of the game.
    await page.evaluate(() => {
      const connect = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function (to, ...args) {
        if (to === this.context.destination) {
          const meter = this.context.createAnalyser();
          meter.fftSize = 8192;
          connect.call(this, meter);
          const samples = new Float32Array(meter.fftSize);
          window.output = this.context;
          window.peak = 0;
          const measure = () => {
            meter.getFloatTimeDomainData(samples);
            for (const x of samples) window.peak = Math.max(window.peak, Math.abs(x));
            requestAnimationFrame(measure);
          };
          measure();
        }
        return connect.call(this, to, ...args);
      };
    });
    const toggle = page.locator(".practice-tools [aria-pressed]");
    await toggle.click();
    await page.waitForFunction(() => window.output?.currentTime > 0);
    const suspend = () => page.evaluate(async () => {
      const ctx = window.output;
      await ctx.suspend();
      const resume = ctx.resume.bind(ctx);
      const wait = new Promise(resolve => {
        window.restoreOutput = () => { ctx.resume = resume; resolve(); return resume(); };
      });
      ctx.resume = () => wait.then(resume);
      window.peak = 0;
    });
    await suspend();
    await start.click();
    await page.locator(".start-countdown").waitFor();
    await page.keyboard.press("Escape");
    await start.waitFor();
    await page.evaluate(() => window.restoreOutput());
    const listen = async () => {
      // Allow the reflection tail and the analyser's 8192 samples to
      // drain before resetting the peak for a separate sound.
      const until = await page.evaluate(() => window.output.currentTime + 0.65);
      await page.waitForFunction(end => window.output.currentTime >= end, until);
      return page.evaluate(() => window.peak);
    };
    assert.equal(await listen(), 0);
    await start.click();
    assert.ok(await listen() > 0.001);
    await page.keyboard.press("Escape");
    await toggle.click();
    await page.evaluate(() => { window.peak = 0; });
    await start.click();
    assert.equal(await listen(), 0);
    await page.keyboard.press("Escape");
    await toggle.click();
    await start.click();
    assert.ok(await listen() > 0.001);
    await page.evaluate(() => { window.peak = 0; });
    await finishCountdown(page);
    assert.ok(await listen() > 0.001);
    await page.keyboard.press("Escape");
    await button("もう一度").waitFor();
    await suspend();
    await button("もう一度").click();
    await finishCountdown(page);
    await page.evaluate(() => window.restoreOutput());
    assert.equal(await listen(), 0);
  });

  test("Chromeの英字変換が出題をまたいでも、後から追加した3文字だけ進む", async t => {
    const { page } = await open(t, 390, 844, { defer: true });
    const session = await page.context().newCDPSession(page);
    const compose = text => session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    await page.evaluate(() => { window.gameMs += 2999; });
    await compose("x");
    assert.equal(await page.locator(prompts).count(), 0);
    await page.evaluate(() => { window.gameMs += 1; });
    await page.clock.fastForward(3000);
    await page.locator(".prompt-japanese").waitFor();
    for (const text of ["xo", "xoh", "xoha"]) await compose(text);
    assert.equal(await page.locator(".prompt-done").innerText(), "oha");
    await session.send("Input.insertText", { text: "xoha" });
    assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと12打で＋2秒");
  });

  test("ボタンを押したまま外で離しても、入力欄と変換中の英字を保つ", async t => {
    const { page, field, button } = await open(t, 390, 800);
    const session = await page.context().newCDPSession(page);
    const sound = page.locator(".practice-tools [aria-pressed]");
    const controls = [sound, button("練習設定"), button("キーボードを開く"), button("終了")];
    for (const [i, control] of controls.entries()) {
      const text = "ohay"[i];
      await session.send("Input.imeSetComposition", { text, selectionStart: 1, selectionEnd: 1 });
      const box = await control.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(5, 5, { steps: 3 });
      await page.mouse.up();
      assert.ok(await field.evaluate(el => document.activeElement === el));
      await session.send("Input.insertText", { text });
      assert.equal(await page.locator(".prompt-done").innerText(), "ohay".slice(0, i + 1));
    }
    assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと11打で＋2秒");
  });

  test("Chromeの変換中にTabやShift+Tabで離れても、自動確定で打数は増えない", async t => {
    const { page, field } = await open(t, 1200, 800);
    const session = await page.context().newCDPSession(page);
    for (const key of ["Tab", "Shift+Tab"]) {
      await field.focus();
      await session.send("Input.imeSetComposition", { text: "o", selectionStart: 1, selectionEnd: 1 });
      await page.keyboard.press(key);
      assert.ok(await field.evaluate(el => document.activeElement !== el));
      assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと15打で＋2秒");
      assert.equal(await page.locator(".prompt-done").textContent(), "");
    }
    await field.focus();
    await page.keyboard.type("o");
    assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと14打で＋2秒");
  });

  test("Chromeの変換中の子音と取り消しを採点せず、確定した半角1文字だけを数える", async t => {
    const { page } = await open(t, 1200, 800);
    const session = await page.context().newCDPSession(page);
    const compose = text => session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    const commit = text => session.send("Input.insertText", { text });
    await compose("k");
    await compose("か");
    await commit("か");
    for (const [letters, kana] of [["xk", "ヵ"], ["lk", "ヶ"], ["wy", "ゐ"]]) {
      await compose(letters[0]);
      await compose(letters);
      await compose(kana);
      await commit(kana);
    }
    await page.getByText("半角英字に切り替えてください").waitFor();
    await compose("o");
    await compose("");
    assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと15打で＋2秒");
    await compose("o");
    await commit("o");
    assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと14打で＋2秒");
    await page.keyboard.press("Escape");
    assert.match(await page.locator(".overtime-result").textContent(), /正打1打ミス0回/);
  });

  for (const touch of [false, true]) {
    test(`Chromeで打鍵音を${touch ? "タップ" : "クリック"}しても、入力中の英字を続けて打てる`, async t => {
      const { page, field, activate, shot } = await open(t, touch ? 390 : 1200, 800);
      const session = await page.context().newCDPSession(page);
      const compose = text => session.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
      const sound = page.locator(".practice-tools [aria-pressed]");
      await compose("o");
      assert.equal(await page.locator(".prompt-done").textContent(), "");
      assert.equal(await page.locator(".overtime-live").textContent(), "");
      await shot("pending");
      await activate(sound);
      assert.ok(await field.evaluate(el => document.activeElement === el));
      assert.equal(await page.locator(".overtime-clock b").first().innerText(), "30.0");
      assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと15打で＋2秒");
      await session.send("Input.insertText", { text: "o" });
      assert.equal(await page.locator(".prompt-done").innerText(), "o");
      await compose("h");
      await activate(sound);
      await compose("ha");
      await session.send("Input.insertText", { text: "ha" });
      assert.equal(await page.locator(".prompt-done").innerText(), "oha");
      assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと12打で＋2秒");
      // Simulate a cancelled gesture that sends pointerup but no click.
      await compose("y");
      const pointerType = touch ? "touch" : "mouse";
      await sound.dispatchEvent("pointerdown", { pointerType });
      await page.locator("body").dispatchEvent("pointerup", { pointerType });
      await session.send("Input.insertText", { text: "y" });
      assert.equal(await page.locator(".prompt-done").innerText(), "ohay");
    });

    test(`Chromeで仮の子音を残したまま${touch ? "タップ" : "クリック"}しても採点しない`, async t => {
      const { page, button, activate } = await open(t, touch ? 390 : 1200, 800);
      const session = await page.context().newCDPSession(page);
      const provisional = () => session.send("Input.imeSetComposition", { text: "k", selectionStart: 1, selectionEnd: 1 });
      if (touch) {
        await provisional();
        await activate(button("キーボードを開く"));
        assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと15打で＋2秒");
      }
      await provisional();
      await activate(button("終了"));
      await page.locator(".overtime-result h2:focus").waitFor();
      assert.match(await page.locator(".overtime-result").textContent(), /正打0打ミス0回/);
    });
  }
}

for (const elapsed of [1000, 35_000]) {
  test(`他ページへ移動し${elapsed / 1000}秒後に履歴から戻っても練習を破棄する`, async t => {
    const { page } = await open(t, 1200, 800);
    await page.keyboard.type(await page.locator(".prompt-guide").innerText());
    assert.equal(await page.locator(".overtime-clock b").first().innerText(), "32.0");
    await page.evaluate(elapsed => {
      window.addEventListener("pagehide", () => { window.gameMs += elapsed; });
      window.addEventListener("pageshow", e => { window.restored = e.persisted; });
    }, elapsed);
    await page.goto(origin + "/practice");
    await page.locator('a[href="/practice/overtime"]').waitFor();
    await page.evaluate(() => window.history.back());
    await page.waitForURL(origin + "/practice/overtime", { waitUntil: "commit" });
    // Chrome must actually exercise the cache. Playwright WebKit may reload instead.
    if (!useWebKit) await page.waitForFunction(() => window.restored === true);
    await page.locator(".exercise-start").waitFor();
    t.diagnostic(await page.evaluate(() => window.restored ? "履歴キャッシュから復元" : "履歴から再読み込み"));
    assert.equal(await page.locator(".overtime-result").count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("dakenbu_overtime_v1")), null);
  });
}

for (const [width, height] of [[780, 510], [1280, 530], [640, 360]]) {
  test(`固定ヘッダーが広がっても結果と再挑戦ボタンが隠れない（${width}×${height}）`, async t => {
    const { page, button, shot } = await open(t, width, height);
    await typeCorrect(page, 15);
    await settleHeader(page);
    await page.evaluate(() => { window.gameMs += 32_000; });
    await page.locator(".overtime-result h2:focus").waitFor();
    await checkAccessible(page, page.locator(".overtime-result h2"));
    await checkAccessible(page, button("もう一度"));
    await checkAccessible(page, button("問題集を変える"));
    await shot("actions");
  });
}

for (const [width, height, zoom] of [[320, 568, 1], [1280, 720, 2]]) {
  test(`最下部から戻っても選択欄が見え、消去結果はボタンのそばに出る（${width}px・${zoom}倍）`, async t => {
    const { page, activate, button, shot } = await open(t, width, height, { zoom });
    await page.keyboard.type(await page.locator(".prompt-guide").innerText());
    await page.evaluate(() => { window.gameMs += 32_000; });
    await page.getByText("このブラウザの最長 32秒").waitFor();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await activate(button("問題集を変える"));
    await checkAccessible(page, page.locator(".overtime-options [aria-pressed=true]:focus"));
    await shot("selection");
    await activate(page.locator(".overtime-storage summary"));
    if (width === 320) await checkTouchTargets(page, ".overtime-clear button", 1);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    page.once("dialog", dialog => dialog.accept());
    await activate(button("延長戦の記録を消す"));
    const message = page.locator(".overtime-storage [role=status]").filter({ hasText: "延長戦の記録を消しました。" });
    await message.waitFor();
    assert.equal(await message.innerText(), "延長戦の記録を消しました。");
    await checkAccessible(page, message);
    await shot("cleared");
    await activate(page.locator(".overtime-storage summary"));
    await page.waitForFunction(() => !document.querySelector(".overtime-storage [role=status]").textContent);
    assert.equal(await page.locator(".overtime-options [role=status]").textContent(), "");
    await activate(page.locator(".overtime-storage summary"));
    assert.equal(await page.locator(".overtime-storage [role=status]").textContent(), "");
  });
}

test("折り返す長いお題で延長とIMEの警告が出ても入力行を動かさない", async t => {
  // Choose a long first prompt from the standard daily pack.
  const { page, field, shot } = await open(t, 320, 568, { random: 104 / 10001 });
  await page.setViewportSize({ width: 320, height: 220 });
  await page.locator("[data-compact=true]").waitFor();
  const guide = page.locator(".prompt-guide");
  assert.ok(await guide.evaluate(el => el.offsetHeight > parseFloat(getComputedStyle(el).lineHeight) * 1.5));
  await checkFit(page);
  await shot("long");
  const before = await guide.boundingBox();
  const live = await page.locator(".overtime-live").elementHandle();
  await page.keyboard.insertText("漢");
  await page.getByText("半角英字に切り替えてください").waitFor();
  assert.equal((await guide.boundingBox()).y, before.y);
  await page.keyboard.type((await guide.innerText()).slice(0, 15));
  assert.equal(await page.locator(".overtime-notice").innerText(), "獲得 ＋2秒");
  assert.equal((await guide.boundingBox()).y, before.y);
  await checkFit(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.locator("[data-compact=false]").waitFor();
  assert.ok(await live.evaluate(el => el.isConnected && el.textContent === "獲得 ＋2秒"));
  await checkFit(page);
  assert.ok(await field.evaluate(el => document.activeElement === el));
});

// Each shuffle puts a long prompt across the first award or a goal change.
for (const [keys, target, random] of [
  [15, 15, 104 / 10001], [75, 20, 316 / 10001], [175, 25, 737 / 10001], [300, 30, 1369 / 10001],
]) {
  test(`320×220で読みとローマ字が2行でも、獲得と2ミスと次の目標${target}打が見える`, async t => {
    const { page, shot } = await open(t, 320, 568, { random });
    // Reproduce 16px text without changing the browser profile.
    await page.addStyleTag({ content: `.exercise :is(.prompt-reading, .overtime-clock, .overtime-feedback,
      .overtime-notice, .overtime-missed, .overtime-interval, .overtime-interval strong) { font-size: 16px !important }` });
    await page.setViewportSize({ width: 320, height: 220 });
    await page.locator("[data-compact=true]").waitFor();
    await typeCorrect(page, keys - 1);
    for (const selector of [".prompt-reading", ".prompt-guide"]) {
      assert.ok(await page.locator(selector).evaluate(el => el.offsetHeight > parseFloat(getComputedStyle(el).lineHeight) * 1.5));
    }
    await checkFit(page);
    const y = (await page.locator(".prompt-guide").boundingBox()).y;
    await page.keyboard.insertText("漢");
    await checkFit(page);
    await typeCorrect(page, 1);
    await page.evaluate(() => { window.gameMs += 350; });
    await page.keyboard.type("77");
    await checkFit(page);
    assert.equal((await page.locator(".prompt-guide").boundingBox()).y, y);
    const next = target === 15 ? "" : `　次は${target}打`;
    assert.equal(await page.locator(".overtime-notice").innerText(), "獲得 ＋2秒" + next);
    assert.equal(await page.locator(".overtime-missed").innerText(), "この区間は延長なし");
    assert.equal(await page.locator(".overtime-interval strong").innerText(), `あと${target}打で仕切り直し`);
    await shot(target === 15 ? "two-lines" : `two-lines-${target}`);
  });
}

test("幅320pxで目標が変わった直後の2ミスでも、獲得秒数と今の条件を同時に読める", async t => {
  const { page, shot } = await open(t, 320, 568);
  await page.setViewportSize({ width: 320, height: 230 });
  await page.locator("[data-compact=true]").waitFor();
  await typeCorrect(page, 75);
  const row = page.locator(".prompt-guide");
  const y = (await row.boundingBox()).y;
  await page.evaluate(() => { window.gameMs += 350; });
  await page.keyboard.type("77");
  const notice = page.locator(".overtime-notice");
  assert.equal(await notice.innerText(), "獲得 ＋2秒　次は20打");
  assert.equal(await page.locator(".overtime-missed").innerText(), "この区間は延長なし");
  assert.equal(await page.locator(".overtime-interval strong").innerText(), "あと20打で仕切り直し");
  assert.equal(await page.locator(".overtime-live").textContent(), "この区間は延長なし");
  assert.equal((await row.boundingBox()).y, y);
  await checkFit(page);
  await shot("milestone-misses");
  await page.evaluate(() => { window.gameMs += 450; });
  await notice.waitFor({ state: "hidden" });
  assert.equal((await row.boundingBox()).y, y);
  assert.equal(await page.locator(".overtime-clock b").last().innerText(), "＋10");
});

test("幅320pxで通知の文字を大きくしても、延長から2ミス、通知が消えるまで入力行を動かさない", async t => {
  const { page, shot } = await open(t, 320, 568);
  await page.addStyleTag({ content: ".overtime-feedback, .overtime-notice, .overtime-missed { font-size: 16px !important }" });
  await page.setViewportSize({ width: 320, height: 310 });
  await page.locator("[data-compact=true]").waitFor();
  await typeCorrect(page, 74);
  const guide = page.locator(".prompt-guide");
  const y = (await guide.boundingBox()).y;
  await typeCorrect(page, 1);
  assert.equal((await guide.boundingBox()).y, y);
  await page.keyboard.type("77");
  await checkFit(page);
  assert.equal((await guide.boundingBox()).y, y);
  await shot("larger-text");
  await page.evaluate(() => { window.gameMs += 800; });
  await page.locator(".overtime-notice").waitFor({ state: "hidden" });
  assert.equal((await guide.boundingBox()).y, y);
});

test("200%拡大時も時計・目標・終了が見え、ミスごとの変更を読み上げ用に伝える", async t => {
  const { page } = await open(t, 1440, 900, { zoom: 2 });
  const status = page.locator(".overtime-board");
  await page.keyboard.type("ohayoux");
  await checkFit(page);
  const first = await status.ariaSnapshot();
  assert.match(first, /timer: 残り/);
  assert.match(first, /progressbar "区間の正打数"/);
  assert.match(first, /status: あと9打で＋1秒/);
  await page.keyboard.press("x");
  assert.match(await status.ariaSnapshot(), /status: この区間は延長なし/);
  await checkFit(page);
});

test("同じブラウザの別タブで選んだ問題集を保ち、両タブに最長記録を反映する", async t => {
  const { page, button, activate } = await open(t, 1200, 800);
  const other = await page.context().newPage();
  other.setDefaultTimeout(5000);
  await other.goto(origin + "/practice/overtime/");
  await other.locator(".exercise-start").waitFor();
  assert.equal(await other.title(), "延長戦 | 打鍵部");
  const daily = other.getByRole("button", { name: "日常", exact: true });
  const academic = other.getByRole("button", { name: "論文・レポート", exact: true });
  const checkSelection = async best => {
    await daily.getByText(`このブラウザの最長 ${best}秒`).waitFor();
    assert.equal(await academic.getAttribute("aria-pressed"), "true");
    assert.equal(await daily.getAttribute("aria-pressed"), "false");
    assert.deepEqual(await other.evaluate(() => JSON.parse(localStorage.getItem("dakenbu_overtime_v1"))), {
      pack: "preset-ja-academic", best: { "preset-ja-daily": best },
    });
  };
  await typeCorrect(page, 15);
  await page.evaluate(() => { window.gameMs += 32_000; });
  await daily.getByText("このブラウザの最長 32秒").waitFor();
  await academic.click();
  await other.waitForFunction(() => JSON.parse(localStorage.getItem("dakenbu_overtime_v1")).pack === "preset-ja-academic");
  await checkSelection(32);
  for (const { keys, miss, seconds, best, gain } of [
    { keys: 15, miss: true, seconds: 31, best: 32, gain: 0 },
    { keys: 30, miss: false, seconds: 34, best: 34, gain: 2 },
  ]) {
    await activate(button("もう一度"));
    await finishCountdown(page);
    if (miss) await page.keyboard.type("x");
    await typeCorrect(page, keys);
    await page.evaluate(seconds => { window.gameMs += seconds * 1000; }, seconds);
    const result = page.locator(".overtime-result");
    const saved = result.locator(".overtime-best").filter({ hasText: /\S/ });
    await saved.waitFor();
    const update = gain ? ` 最長更新 ＋${gain}秒` : "";
    assert.equal((await saved.innerText()).replace(/\s+/g, " "), `このブラウザの最長 ${best}秒${update}`);
    assert.equal(await result.locator("h2").innerText(), `${seconds}秒`);
    assert.equal(await result.getByText("日常", { exact: true }).count(), 1);
    await checkSelection(best);
    await other.reload();
    await checkSelection(best);
  }
  await daily.click();
  assert.equal(await daily.getAttribute("aria-pressed"), "true");
  await daily.getByText("このブラウザの最長 34秒").waitFor();
});

test("実際の標準問題を450打続け、15回目から20回目まで30打を保つ", async t => {
  const { page, shot } = await open(t, 1200, 820);
  const bar = page.getByRole("progressbar", { name: "区間の正打数" });
  for (let award = 1; award <= 20; award++) {
    const left = award <= 5 ? 15 : award <= 10 ? 20 : award <= 15 ? 25 : 30;
    assert.equal(await bar.getAttribute("aria-valuemax"), String(left));
    await typeCorrect(page, left);
    const milestone = [5, 10, 15].includes(award);
    assert.equal(await bar.getAttribute("aria-valuenow"), "0");
    assert.equal(await page.locator(".overtime-notice").innerText(),
      milestone ? `獲得 ＋2秒　次は${15 + award}打` : "獲得 ＋2秒");
    if (award === 15 || award === 20) await shot("award-" + award);
    await page.evaluate(() => { window.gameMs += 2000; });
  }
  assert.equal(await bar.getAttribute("aria-valuemax"), "30");
  await page.evaluate(() => { window.gameMs = 170_000; });
  await page.locator(".overtime-result h2:focus").waitFor();
  assert.equal(await page.locator(".overtime-result h2").innerText(), "1分10秒");
  assert.equal(await page.locator(".overtime-result dd").first().innerText(), "450打");
  const link = await page.getByRole("link", { name: "Xで共有" }).getAttribute("href");
  assert.match(new URL(link).searchParams.get("text"), /1分10秒（延長40秒）｜正打450打/);
  await shot("result-long");
});
