// Run after npm run build with node --test scripts/check-endurance.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { chromium } from "playwright-core";
import { assets, localWorker } from "./local-worker.mjs";
import { checkStage, stageGeometry } from "./typing-stage.mjs";

const worker = localWorker();
after(() => worker.dispose());
const index = readFileSync(join(assets, "index.html"));

// Like the SPA fallback, ASSETS returns the entry page even for unknown paths.
function publicPage(path) {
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
    if (pathname.startsWith("/assets/")) return route.fulfill({ path: join(assets, pathname) });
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
    if (pathname === "/practice/endurance") return route.fulfill({ body: index, contentType: "text/html" });
    if (pathname.startsWith("/assets/")) return route.fulfill({ path: join(assets, pathname) });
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
  return { page, button, toggle, setElapsed };
}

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
