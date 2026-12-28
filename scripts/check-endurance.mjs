// Run with node --test scripts/check-endurance.mjs. No prebuilt assets are needed.
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Miniflare } from "miniflare";
import { chromium } from "playwright-core";
import { build } from "vite";
import { challengeWords } from "./challenge-words.ts";
import { buildCheerFixtures } from "./cheer-fixtures.mjs";
import { checkStage, stageGeometry } from "./typing-stage.mjs";
import { config } from "./worker-config.ts";

let fixtures, worker;
before(async () => {
  fixtures = await buildCheerFixtures(undefined, { fullSpeaker: "女性A" });
});
after(async () => {
  try { await worker?.dispose(); } finally { fixtures?.dispose(); }
});

// Bundle the public Worker in memory, with the same routes and only the fixture assets.
async function buildWorker() {
  const { output } = await build({
    configFile: false, envDir: false, publicDir: false, logLevel: "warn",
    plugins: [challengeWords()], ssr: { noExternal: true, target: "webworker" },
    build: { ssr: config.main, write: false, rolldownOptions: { external: ["cloudflare:workers"] } },
  });
  return new Miniflare({
    host: "127.0.0.1", port: 0, cf: false, enableDevRegistry: false, telemetry: { enabled: false },
    workers: [{ config: {
      name: "dakenbu-local", compatibilityDate: config.compatibility_date,
      manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents: output[0].code } } },
      env: { ASSETS: { type: "assets" } },
      assets: {
        directory: fixtures.assets, hasUserWorker: true,
        runWorkerFirst: config.assets.run_worker_first, notFoundHandling: config.assets.not_found_handling,
      },
    } }],
  });
}

// Like the SPA fallback, ASSETS returns the entry page even for unknown paths.
async function publicPage(path) {
  worker ??= await buildWorker();
  return worker.dispatchFetch("http://localhost" + path, { headers: { Accept: "text/html" } });
}

test("本番用 Worker は耐久練習を配信する", async () => {
  for (const suffix of ["", "/"]) {
    const page = await publicPage("/practice/endurance" + suffix);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<title>耐久練習｜打鍵部<\/title>/);
  }
});

test("耐久練習でキーボードを開いても設定と終了を押せる", t =>
  checkKeyboard(t, { height: 568, available: 310, anchor: true }));
test("スクロール位置の自動補正がなくてもヘッダー縮小後に操作ボタンが見切れない", t =>
  checkKeyboard(t, { height: 844, available: 260, anchor: false }));
test("長いお題の途中でキーボードを閉じても操作ボタンが隠れない", t =>
  checkKeyboard(t, { height: 568, available: 310, anchor: false, dismiss: true }));
test("応援を有効にした小画面でカウント後に長いお題と残り時間が収まる", t =>
  checkKeyboard(t, { height: 568, available: 260, anchor: false, dismiss: true, cheers: true }));
test("キーボードの上が220pxでも操作・ガイド・残り時間が収まる", t =>
  checkKeyboard(t, { height: 568, available: 220, anchor: false, dismiss: true, cheers: true }));

async function checkKeyboard(t, { height, available, anchor, dismiss = false, cheers = false }) {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 320, height }, isMobile: true, hasTouch: true, locale: "ja-JP", serviceWorkers: "block",
  });
  await page.route("**/*", async route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== "http://localhost") return route.abort();
    if (pathname === "/api/auth/me") return route.fulfill({ json: { user: null } });
    if (pathname === "/practice" || pathname === "/practice/endurance") {
      const response = await publicPage(pathname);
      return route.fulfill({ status: response.status, body: await response.text(), contentType: "text/html" });
    }
    if (pathname.startsWith("/assets/")) return route.fulfill({ path: join(fixtures.assets, pathname) });
    return route.abort();
  });
  await page.addInitScript(({ longPrompt, cheers, available }) => {
    localStorage.setItem("dakenbu_sound_enabled", "false");
    if (cheers) localStorage.setItem("dakenbu_endurance_cheers_v1", JSON.stringify({ cheer: true, time: true }));
    // Pick a wrapped prompt for dismissal, otherwise leave the pack in order.
    // At 220px, exercise a two-line reading and a guide with a long vowel.
    Math.random = () => available === 220 ? 1 / 1019.5 : longPrompt ? 0.428 : 0.99999;
  }, { longPrompt: dismiss, cheers, available });
  await page.goto("http://localhost/practice");
  const link = page.locator('a[href="/practice/endurance"]');
  await link.waitFor();
  await link.tap();
  if (!anchor) await page.addStyleTag({ content: "html { overflow-anchor: none }" });
  const navbarHeight = () => page.getByRole("banner").evaluate(h => h.firstElementChild.offsetHeight);
  const expanded = await navbarHeight();
  const input = await page.getByLabel("ローマ字入力").elementHandle();
  const hidden = ".prompt-japanese, .prompt-reading, .prompt-guide, .next-prompt";
  assert.equal(await page.locator(hidden).count(), 0);
  await page.locator(".exercise-start").tap();
  await page.locator(".exercise[data-playing=true] input:focus").waitFor();
  if (!anchor && !dismiss) assert.equal(await page.evaluate(() => scrollY), 0);
  await page.setViewportSize({ width: 320, height: available });
  await page.locator(".exercise[data-compact=true]").waitFor();
  await checkControls(page, available);
  assert.equal(await page.locator(hidden).count(), 0);
  assert.ok(await input.evaluate(el => el === document.activeElement && !el.hasAttribute("aria-describedby")));
  const compact = await stageGeometry(page.locator(".exercise"));
  const signal = await page.locator(".start-countdown").boundingBox();
  assert.ok(signal.height >= 56 && Math.abs(signal.x + signal.width / 2 - 160) < 1, "カウントダウンを中央に大きく表示します");
  if (!anchor && !dismiss) assert.ok(await navbarHeight() < expanded, "ヘッダーが縮小していません");
  await page.locator(".prompt-cursor").waitFor();
  await checkControls(page, available);
  await checkStage(page.locator(".exercise"), compact);
  assert.ok(await input.evaluate(el => el === document.activeElement && !!document.getElementById(el.getAttribute("aria-describedby"))));
  assert.equal(await page.locator(".start-countdown").count(), 0);
  assert.ok(await page.locator(".prompt-japanese").textContent());
  if (available === 220) {
    assert.ok(await page.locator(".prompt-reading").evaluate(el =>
      el.getBoundingClientRect().height > 1.5 * parseFloat(getComputedStyle(el).lineHeight)));
    assert.match(await page.locator(".prompt-guide").innerText(), /-/);
  }
  if (dismiss) {
    const wrapped = await page.locator(".prompt-guide").evaluate(el =>
      el.getBoundingClientRect().height > 1.5 * parseFloat(getComputedStyle(el).lineHeight));
    assert.ok(wrapped, "入力ガイドが折り返すお題が必要です");
    await page.setViewportSize({ width: 320, height });
    await page.locator(".exercise[data-compact=false]").waitFor();
    await checkControls(page, height);
  }
  await page.getByRole("button", { name: "終了", exact: true }).tap();
  await page.locator(".endurance-result").waitFor();
  assert.equal(await page.getByRole("banner").evaluate(el => getComputedStyle(el).position), "sticky");
  await page.getByRole("button", { name: "もう一度" }).tap();
  await page.locator(".exercise-start:focus").waitFor();
  assert.equal(await page.locator(hidden).count(), 0);
  await page.getByRole("button", { name: "条件を変える" }).tap();
  await page.locator(".endurance-times [aria-pressed=true]:focus").waitFor();
}

async function checkControls(page, available) {
  // Allow the scroll handler to run, then wait for navbar transitions to finish.
  await page.getByRole("banner").evaluate(async header => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(header.getAnimations({ subtree: true }).map(a => a.finished));
  });

  // A tap can scroll its target into view. Check what would actually receive
  // a touch before Playwright has a chance to reposition the page.
  for (const name of ["練習設定", "終了"]) {
    const button = page.getByRole("button", { name, exact: true });
    const reachable = await button.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight &&
        [box.y + 1, box.y + box.height / 2].every(y => el.contains(document.elementFromPoint(box.x + box.width / 2, y)));
    });
    assert.ok(reachable, name + "が隠れています");
  }
  const content = await page.locator(".start-countdown, .prompt-guide").boundingBox();
  assert.ok(content.y >= 0 && content.y + content.height <= available, "数字またはローマ字が隠れています");
  const timer = await page.locator(".exercise-stats").boundingBox();
  assert.ok(timer.y >= 0 && timer.y + timer.height <= available, "残り時間が隠れています");
}

async function openWithClock(t) {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "ja-JP", serviceWorkers: "block" });
  page.setDefaultTimeout(5000);
  await page.route("**/*", route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== "http://localhost") return route.abort();
    if (pathname === "/api/auth/me") return route.fulfill({ json: { user: null } });
    if (pathname === "/" || pathname === "/practice/endurance") return route.fulfill({ path: join(fixtures.assets, "index.html") });
    if (pathname.startsWith("/assets/")) return route.fulfill({ path: join(fixtures.assets, pathname) });
    return route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem("dakenbu_sound_enabled", "false");
    const now = performance.now.bind(performance);
    // Freeze only the game's elapsed time. Leave browser timers and audio running.
    performance.now = () => window.gameMs ?? now();
    window.played = [];
    window.requested = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      window.lastVoice = this;
      window.requested.push(this.src);
      this.addEventListener("playing", () => window.played.push(this.src), { once: true });
      return play.call(this);
    };
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const toggle = name => page.getByRole("switch", { name, exact: true });
  const setElapsed = seconds => page.evaluate(seconds => {
    window.gameMs = window.gameStart + seconds * 1000;
  }, seconds);
  await page.goto("http://localhost/practice/endurance");
  await button("3分").click();
  // Some cases immediately replace the document. The selection shares
  // a Web Lock with completed runs and may still be waiting to write.
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("dakenbu_endurance_v1"))?.conditions?.minutes === 3);
  return { page, button, toggle, setElapsed };
}

async function startWithCountdownClock(page) {
  // Anchor elapsed time to the countdown. Waiting for the cursor can take another keystroke's worth of time.
  await page.evaluate(() => {
    window.gameMs = Math.floor(performance.now());
    window.gameStart = window.gameMs + 3000;
  });
  await page.locator(".exercise-start").click();
  await page.evaluate(() => { delete window.gameMs; });
  const cursor = page.locator(".prompt-cursor");
  await cursor.waitFor();
  return cursor;
}

test("使い方で保存済みの設定を読めなくなっても、応援ペースと他の選択を保つ", async t => {
  const { page, button, toggle } = await openWithClock(t);
  await page.goto("http://localhost/");
  await button("応援機能をオンにする").click();
  await button("耐久練習").click();
  await toggle("応援").click();
  await button("ヤジあり").click();
  await button("女性A").click();
  await page.evaluate(() => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (name) {
      if (name !== "dakenbu_endurance_cheers_v1") return get.call(this, name);
      Storage.prototype.getItem = get;
      throw new DOMException("Blocked", "SecurityError");
    };
  });
  await button("まれ").click();
  assert.equal(await toggle("応援").getAttribute("aria-checked"), "true");
  const warning = page.getByRole("dialog").getByRole("alert");
  await warning.waitFor();
  for (const name of ["まれ", "ヤジあり", "女性A"]) {
    assert.equal(await button(name).getAttribute("aria-pressed"), "true");
  }
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("dakenbu_endurance_cheers_v1")));
  assert.equal(saved.cheerGapSec, 7, "読めないときは書き込まない");
  await page.evaluate(() => localStorage.setItem("dakenbu_endurance_cheers_v1", "{"));
  await button("頻繁").click();
  assert.equal(await toggle("応援").getAttribute("aria-checked"), "true");
  assert.equal(await warning.count(), 1);
  for (const name of ["頻繁", "ヤジあり", "女性A"]) {
    assert.equal(await button(name).getAttribute("aria-pressed"), "true");
  }
  assert.equal(await page.evaluate(() => localStorage.getItem("dakenbu_endurance_cheers_v1")), "{");
  await page.evaluate(saved => localStorage.setItem("dakenbu_endurance_cheers_v1", JSON.stringify(saved)), saved);
  await button("ふつう").click();
  await warning.waitFor({ state: "hidden" });
  await page.goto("http://localhost/practice/endurance");
  await button("練習設定").click();
  for (const name of ["頻繁", "ふつう", "女性A"]) {
    assert.equal(await button(name).getAttribute("aria-pressed"), "true");
  }
});

test("使い方で応援ペースの保存に失敗しても、次の変更で一緒に保存する", async t => {
  const { page, button, toggle } = await openWithClock(t);
  await page.goto("http://localhost/");
  await page.evaluate(() => {
    const key = "dakenbu_endurance_cheers_v1";
    localStorage.setItem(key, JSON.stringify({ cheer: true, cheerGapSec: 7, time: false }));
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name !== key) return save.call(this, name, value);
      Storage.prototype.setItem = save;
      throw new DOMException("Full", "QuotaExceededError");
    };
  });
  await button("応援機能をオンにする").click();
  await button("耐久練習").click();
  await button("まれ").click();
  const warning = page.getByRole("dialog").getByRole("alert");
  await warning.waitFor();
  assert.equal(await button("まれ").getAttribute("aria-pressed"), "true");
  // Another tab changes only the time announcement while the pace is still unsaved.
  await page.evaluate(() => {
    const key = "dakenbu_endurance_cheers_v1";
    const saved = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...saved, time: true }));
  });
  await button("ヤジあり").click();
  await warning.waitFor({ state: "hidden" });
  assert.equal(await button("まれ").getAttribute("aria-pressed"), "true");
  await page.goto("http://localhost/practice/endurance");
  await button("練習設定").click();
  assert.equal(await button("まれ").getAttribute("aria-pressed"), "true");
  assert.equal(await button("ヤジあり").getAttribute("aria-pressed"), "true");
  assert.equal(await toggle("残り時間のお知らせ").getAttribute("aria-checked"), "true");
});

test("使い方で耐久の応援ペースを選び、練習中に連続正解を保ったまま変更できる", async t => {
  const { page, button, toggle, setElapsed } = await openWithClock(t);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("http://localhost/");
  await button("応援機能をオンにする").click();
  const pace = page.getByRole("group", { name: "応援ペース" });
  await toggle("応援").click();
  assert.equal(await pace.count(), 0, "基礎練習には表示しない");
  await button("耐久練習").click();
  assert.equal(await pace.count(), 0, "応援オフでは表示しない");
  await toggle("応援").click();
  assert.deepEqual(await pace.getByRole("button").allTextContents(), ["頻繁", "普通", "まれ"]);
  assert.doesNotMatch(await pace.textContent(), /秒/);
  assert.equal(await button("普通").getAttribute("aria-pressed"), "true");
  await button("頻繁").press("Space");
  assert.ok(await pace.evaluate(el => el.scrollWidth <= el.clientWidth));
  await button("目次に戻る").click();

  await page.goto("http://localhost/practice/endurance");
  await button("練習設定").click();
  assert.deepEqual(await pace.getByRole("button").allTextContents(), ["頻繁", "普通", "まれ"]);
  assert.equal(await button("頻繁").getAttribute("aria-pressed"), "true");
  assert.equal(await button("3分").getAttribute("aria-pressed"), "true");
  assert.match(await pace.textContent(), /正解が5打以上/);
  assert.doesNotMatch(await pace.textContent(), /秒/);
  await button("完了").click();
  const cursor = await startWithCountdownClock(page);
  const cue = page.locator(".exercise-status [role=status]");
  async function hit(count) {
    for (let i = 0; i < count; i++) await page.keyboard.press(await cursor.textContent());
  }
  await setElapsed(4.2);
  await hit(4);
  assert.equal(await cue.textContent(), "");
  await hit(1);
  assert.ok(await cue.textContent());
  const guide = page.locator(".prompt-guide");
  const beforeChange = await guide.innerHTML();
  await button("練習設定").click();
  await button("まれ").press("Enter");
  await button("完了").click();
  assert.equal(await guide.innerHTML(), beforeChange);
  await setElapsed(14.199);
  await hit(1);
  assert.equal(await cue.textContent(), "");
  await setElapsed(14.2);
  await hit(1); // The seventh correct key is enough. No need to wait for the tenth.
  assert.ok(await cue.textContent());
  assert.equal(await page.evaluate(() => window.requested.length), 0, "文字のみ");

  // The announcement plays on the real clock while game time is frozen.
  await button("練習設定").click();
  assert.equal(await button("まれ").getAttribute("aria-pressed"), "true");
  await button("頻繁").press("Space");
  await toggle("残り時間のお知らせ").click();
  await button("女性A").click();
  await button("完了").click();
  await setElapsed(146.3);
  await hit(1);
  await page.waitForFunction(() => window.lastVoice?.ended);
  assert.equal(await page.evaluate(() => window.requested.length), 1);
  await setElapsed(150);
  await page.getByText("あと30秒です！", { exact: true }).waitFor();
  await page.waitForFunction(() => window.lastVoice?.src.includes("time-30-") && window.lastVoice.ended);
  await setElapsed(152.999);
  await hit(2);
  assert.equal(await cue.textContent(), "あと30秒です！");
  assert.equal(await page.evaluate(() => window.requested.length), 2);
  await setElapsed(153);
  await hit(1);
  await page.waitForFunction(() => window.played.length === 3);
  assert.match(await page.evaluate(() => window.played[2]), /\/(good|great)-/);
  assert.equal(await page.evaluate(() => window.requested.length), 3);
});

test("時間案内の音声が一時停止していても、3秒後から応援の声を再生する", async t => {
  const { page, button, toggle, setElapsed } = await openWithClock(t);
  await button("練習設定").click();
  await toggle("応援").click();
  await button("頻繁").click();
  await toggle("残り時間のお知らせ").click();
  await button("女性A").click();
  await button("完了").click();
  const cursor = await startWithCountdownClock(page);
  await setElapsed(150);
  await page.waitForFunction(() => window.played[0]?.includes("time-30-"));
  await page.evaluate(() => {
    if (window.lastVoice.ended) throw new Error("案内が再生中に一時停止できませんでした");
    window.lastVoice.pause();
  });
  await setElapsed(152);
  for (let i = 0; i < 4; i++) await page.keyboard.press(await cursor.textContent());
  await setElapsed(153);
  await page.keyboard.press(await cursor.textContent());
  assert.equal(await page.evaluate(() => window.requested.length), 2);
  await page.waitForFunction(() => window.played.length === 2);
  await setElapsed(157);
  await page.keyboard.press(await cursor.textContent());
  await page.waitForFunction(() => window.played.length === 3);
});

test("設定を閉じた瞬間までに過ぎた時報だけを飛ばす", async t => {
  const { page, button, toggle, setElapsed } = await openWithClock(t);
  await button("練習設定").click();
  await toggle("残り時間のお知らせ").click();
  await button("女性A").click();
  await button("完了").click();
  await page.locator(".exercise-start").click();
  await page.locator(".prompt-cursor").waitFor();
  await page.evaluate(() => { window.gameStart = window.gameMs = performance.now(); });
  await button("練習設定").click();
  await setElapsed(59.5);
  await page.getByText("02:01", { exact: true }).waitFor();
  // Cross a boundary and close before the next clock update.
  await page.evaluate(() => {
    window.gameMs = window.gameStart + 60_100;
    document.querySelector("dialog[open] footer button").click();
  });
  await page.getByText("02:00", { exact: true }).waitFor();
  await button("練習設定").click();
  await setElapsed(89.5);
  await page.getByText("01:31", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.locator("dialog[open]").waitFor({ state: "detached" });
  await setElapsed(90);
  await page.getByText("折り返しです！", { exact: true }).waitFor();
  await page.waitForFunction(() => window.played.some(url => url.includes("time-0-")));
  assert.equal(await page.evaluate(() => window.requested.length), 1);
});

test("応援の説明から声を選び、練習設定を閉じるとWeb Audioの試聴が止まる", async t => {
  const { page, button, toggle } = await openWithClock(t);
  await page.evaluate(() => {
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.previewContext = this.context;
      return start.apply(this, args);
    };
  });
  await button("練習設定").click();
  assert.equal(await toggle("応援").getAttribute("aria-checked"), "false");
  assert.ok(await page.getByText("文字や声で応援。「ヤジあり」も選べます。").isVisible());
  await toggle("応援").click();
  await button("女性A").click();
  await button("女性Aを試聴").click();
  await page.waitForFunction(() => window.previewContext?.state === "running");
  await button("完了").click();
  await page.waitForFunction(() => window.previewContext.state === "closed");
});

test("設定を閉じたときに音声要素の試聴が止まり、直後の3ミス目のヤジは止まらない", async t => {
  const { page, button, toggle } = await openWithClock(t);
  // On devices without Web Audio both the preview and the heckle use a media element.
  await page.evaluate(() => { window.AudioContext = undefined; });
  await button("練習設定").click();
  await toggle("応援").click();
  await button("ヤジあり").click();
  await button("女性A").click();
  await button("女性Aを試聴").click();
  await page.keyboard.press("Escape");
  await page.locator("dialog[open]").waitFor({ state: "detached" });
  await page.waitForFunction(() => !window.lastVoice.hasAttribute("src"));
  await page.locator(".exercise-start").click();
  await page.locator(".prompt-cursor").waitFor();
  await page.keyboard.type(";;");
  await button("練習設定").click();
  // Switching away resets the streak even without a key between changes.
  await button("ふつう").click();
  await button("ヤジあり").click();
  await button("完了").click();
  await page.keyboard.type(";;");
  assert.equal(await page.locator(".exercise-status [role=status]").textContent(), "");
  assert.equal(await page.evaluate(() => window.requested.length), 1);
  await button("練習設定").click();
  await button("ヤジあり").click();
  // A queued close event can arrive after the next keydown.
  await page.evaluate(async () => {
    const dialog = document.querySelector("dialog[open]");
    const closed = new Promise(resolve => dialog.addEventListener("close", resolve, { once: true }));
    dialog.querySelector("footer button").click();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: ";", code: "Semicolon", bubbles: true, cancelable: true }));
    await closed;
  });
  assert.equal(await page.evaluate(() => window.requested.length), 2);
  assert.match(await page.evaluate(() => window.lastVoice.src), /heckle-/);
  await page.waitForFunction(() => window.played.includes(window.lastVoice.src));
  assert.equal(await page.locator(".endurance-options").isVisible(), false);
  assert.equal(await button("5分").count(), 0);
});

test("タブの非表示中に時報や完走の時刻を過ぎたら、復帰時に声を出さない", async t => {
  const { page, button, toggle, setElapsed } = await openWithClock(t);
  await button("練習設定").click();
  await toggle("応援").click();
  await button("ヤジあり").click();
  await toggle("残り時間のお知らせ").click();
  await button("女性A").click();
  await button("完了").click();
  await page.locator(".exercise-start").click();
  await page.locator(".prompt-cursor").waitFor();
  await page.evaluate(() => { window.gameStart = window.gameMs = performance.now(); });
  await page.keyboard.press(await page.locator(".prompt-cursor").textContent());
  // Leave no intervening interval ticks between hiding the tab and returning.
  const cross = seconds => page.evaluate(seconds => {
    window.gameMs = window.gameStart + seconds * 1000 - 500;
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    window.gameMs += 600;
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  }, seconds);
  await cross(60);
  await page.getByText("02:00", { exact: true }).waitFor();
  assert.equal(await page.locator(".exercise-status [role=status]").textContent(), "");
  await setElapsed(90);
  await page.getByText("折り返しです！", { exact: true }).waitFor();
  await page.waitForFunction(() => window.played.some(url => url.includes("time-0-")));
  await cross(180);
  await page.locator(".endurance-result").waitFor();
  assert.ok(await page.locator(".endurance-result [role=status]").textContent());
  assert.equal(await page.evaluate(() => window.requested.length), 1);
});

test("耐久練習は応援と時間案内を別々に保存し、練習を続けながら声を切り替えられる", async t => {
  const { page, button, toggle, setElapsed } = await openWithClock(t);
  await button("練習設定").click();
  assert.equal(await toggle("応援").getAttribute("aria-checked"), "false");
  assert.equal(await toggle("残り時間のお知らせ").getAttribute("aria-checked"), "false");
  await toggle("残り時間のお知らせ").click();
  assert.equal(await button("文字のみ").getAttribute("aria-pressed"), "true");
  await button("女性A").click();
  await button("完了").click();
  await page.reload();
  await button("練習設定").click();
  assert.equal(await toggle("応援").getAttribute("aria-checked"), "false");
  assert.equal(await button("女性A").getAttribute("aria-pressed"), "true");
  await button("完了").click();
  assert.equal(await page.locator(".prompt-japanese").count(), 0);
  await page.locator(".exercise-start").click();
  await page.locator(".start-countdown").filter({ hasText: "開始まで3秒" }).waitFor();
  assert.equal(await page.locator(".prompt-guide").count(), 0);
  await page.locator(".prompt-cursor").waitFor();
  await page.evaluate(() => { window.gameStart = window.gameMs = performance.now(); });
  assert.ok(await page.locator(".prompt-japanese").textContent());
  await page.keyboard.press(await page.locator(".prompt-cursor").textContent());
  await setElapsed(60);
  await page.getByText("あと2分です！", { exact: true }).waitFor();
  await page.waitForFunction(() => window.played.some(url => url.includes("time-120-")));
  await button("練習設定").click();
  await toggle("応援").click();
  await button("文字のみ").click();
  await button("完了").click();
  await setElapsed(90);
  await page.getByText("折り返しです！", { exact: true }).waitFor();
  await setElapsed(150);
  await page.getByText("あと30秒です！", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.played.length), 1);
  await button("練習設定").click();
  await button("女性A").click();
  // Leave the settings open at the deadline.
  await setElapsed(180);
  await page.locator(".endurance-result").waitFor();
  assert.match(await page.locator(".endurance-result").textContent(), /3分完走/);
  const result = page.locator(".endurance-result [role=status]");
  const message = await result.textContent();
  assert.ok(message);
  await page.waitForFunction(() => window.played.some(url => url.includes("perfect-")));
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  assert.equal(await result.textContent(), message);
  assert.equal(await page.evaluate(() => window.played.length), 2);
  await button("もう一度").click();
  await page.evaluate(() => { delete window.gameMs; });
  await page.locator(".exercise-start").click();
  await page.locator(".prompt-cursor").waitFor();
  await button("終了").click();
  assert.match(await page.locator(".endurance-result").textContent(), /途中終了/);
  assert.equal(await page.locator(".endurance-result [role=status]").count(), 0);
  await button("条件を変える").click();
  await page.locator(".endurance-records summary").click();
  const confirmation = page.waitForEvent("dialog");
  const erase = button("練習条件・完走記録・応援と残り時間のお知らせの設定を消す").click();
  const dialog = await confirmation;
  const question = dialog.message();
  await dialog.accept();
  await erase;
  assert.match(question, /応援と残り時間のお知らせの設定/);
  await button("練習設定").click();
  assert.equal(await toggle("応援").getAttribute("aria-checked"), "false");
  assert.equal(await toggle("残り時間のお知らせ").getAttribute("aria-checked"), "false");
});
