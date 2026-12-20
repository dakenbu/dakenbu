// Run after npm run build with node --test scripts/check-endurance.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import worker from "../.cloudflare/output/v1/workers/default/bundle/index.js";

const assets = ".cloudflare/output/v1/workers/default/assets";
const index = readFileSync(join(assets, "index.html"));

// Like the SPA fallback, ASSETS returns the entry page even for unknown paths.
function publicPage(path) {
  return worker.fetch(new Request("http://localhost" + path), {
    ASSETS: { fetch: () => new Response(index, { headers: { "Content-Type": "text/html" } }) },
  });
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

async function checkKeyboard(t, { height, available, anchor, dismiss = false }) {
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
  await page.addInitScript(longPrompt => {
    localStorage.setItem("dakenbu_sound_enabled", "false");
    // Pick a wrapped prompt for dismissal, otherwise leave the pack in order.
    Math.random = () => longPrompt ? 0.428 : 0.99999;
  }, dismiss);
  await page.goto("http://localhost/practice");
  const link = page.locator('a[href="/practice/endurance"]');
  await link.waitFor();
  await link.tap();
  if (!anchor) await page.addStyleTag({ content: "html { overflow-anchor: none }" });
  const navbarHeight = () => page.getByRole("banner").evaluate(h => h.firstElementChild.offsetHeight);
  const expanded = await navbarHeight();
  await page.locator(".exercise-start").tap();
  await page.locator(".exercise[data-playing=true] input:focus").waitFor();
  if (!anchor && !dismiss) assert.equal(await page.evaluate(() => scrollY), 0);
  await page.setViewportSize({ width: 320, height: available });
  await page.locator(".exercise[data-compact=true]").waitFor();
  await checkControls(page, available);
  if (!anchor && !dismiss) assert.ok(await navbarHeight() < expanded, "ヘッダーが縮小していません");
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
  const guide = await page.locator(".prompt-guide").boundingBox();
  assert.ok(guide.y >= 0 && guide.y + guide.height <= available);
}
