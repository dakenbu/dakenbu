// Run against a local build. No production bindings or real recipients.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { signSessionToken } from "../src/worker/lib/crypto.ts";
import { localWorker, migrateTestDatabase, sessionSecret } from "./local-worker.mjs";

let browser;
before(async () => { browser = await chromium.launch({ channel: "chrome" }); });
after(async () => { await browser?.close(); });

async function fixture(t, { admin = true, room = true, narrow = false } = {}) {
  const worker = localWorker();
  const context = await browser.newContext({
    serviceWorkers: "block", locale: "ja-JP", viewport: narrow ? { width: 320, height: 640 } : undefined,
  });
  t.after(async () => { try { await context.close(); } finally { await worker.dispose(); } });
  const { origin } = await worker.ready;
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  const db = await worker.getD1Database("DB");
  await migrateTestDatabase(db);
  await db.prepare("INSERT INTO users(id,email,name,created_at) VALUES('host','host@example.org','先生',0)").run();
  if (room) await db.prepare(`INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at)
    VALUES ('room','host','lab','確認用ルーム','{}',0)`).run();
  context.setDefaultTimeout(9000);
  await context.route("**/*", route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  if (admin) {
    const value = await signSessionToken({ uid: "host", exp: Date.now() + 300_000 }, sessionSecret);
    await context.addCookies([{ name: "dakenbu_session", value, url: origin, httpOnly: true }]);
  }
  return { db, origin, page: await context.newPage() };
}

const button = (page, name) => page.getByRole("button", { name, exact: true });
const retry = page => button(page, "もう一度試す");

for (const [path, chunk] of [
  ["/open/quantum", "ChallengePage"], ["/live", "TemporaryRoom"], ["/r/lab/live", "RoomLivePage"],
  ["/live/" + "x".repeat(22), "RoomLivePage"],
  ["/training", "TrainingPage"],
]) {
  test(chunk + " の取得失敗から復帰できる " + (path.startsWith("/live/") ? "一時招待" : path), async t => {
    const { page, origin } = await fixture(t, { narrow: true });
    const pattern = "**/" + chunk + "-*.js";
    await page.route(pattern, r => r.fulfill({ status: 404, body: "missing" }));
    await page.goto(origin + path);
    await page.getByRole("alert").filter({ hasText: /読み込めません/ }).waitFor();
    assert.ok(!(await page.locator("#root").innerText()).includes("x".repeat(22)));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await retry(page).focus();
    await page.keyboard.press("Enter");
    const reload = button(page, "ページを再読み込み");
    await reload.waitFor();
    await page.unroute(pattern);
    const loaded = page.waitForResponse(r => r.ok() && r.url().includes("/" + chunk + "-"));
    await reload.click();
    await loaded;
    await page.waitForFunction(() => !document.querySelector(".page-loading") &&
      !!document.querySelector("#root")?.textContent.trim());
    assert.equal(await reload.count(), 0);
  });
}

test("トップのデモは15秒で待機を終え、再試行して練習に戻れる", async t => {
  const { page, origin } = await fixture(t, { admin: false, narrow: true });
  await page.clock.install();
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const url = origin + "/api/demo/packs";
  await page.route(url, async route => {
    await hold;
    await route.abort("failed").catch(() => {});
  }, { times: 1 });
  try {
    const request = page.waitForRequest(url);
    await page.goto(origin + "/");
    await request;
    await page.clock.fastForward(15001);
    await button(page.locator(".home-demo"), "再読み込み").click();
    await button(page, "日常のことばで試す").waitFor();
  } finally { release(); }
});
