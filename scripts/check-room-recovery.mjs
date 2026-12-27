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
const adminPage = "/dashboard/rooms/room?tab=packs";
const detail = "/api/rooms/room";
const unavailable = route => route.fulfill({ status: 503, body: "unavailable" });

async function localResponse(route) {
  // Playwright's raw failure message can include the session cookie.
  try { return await route.fetch({ maxRedirects: 0 }); }
  catch { throw new Error("ローカルで応答を取得できませんでした"); }
}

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

for (const [path, url, message] of [
  ["/api/auth/me", adminPage, "ログイン状態"], ["/api/rooms", "/dashboard", "ルーム一覧"],
  [detail, adminPage, "ルーム設定"],
]) {
  test(message + " の取得失敗は未ログイン・0件と区別して同じURLで再試行する", async t => {
    const { page, origin } = await fixture(t, { narrow: true });
    await page.clock.install();
    await page.route(origin + path, unavailable, { times: 1 });
    await page.goto(origin + url);
    await page.getByRole("alert").filter({ hasText: message }).waitFor();
    await page.clock.fastForward(60000);
    assert.equal(page.url(), origin + url);
    assert.doesNotMatch(await page.locator("main").innerText(), /まだルームがありません|新しいルームを作る|読み込み中/);
    await retry(page).click();
    await page.getByText("確認用ルーム", { exact: true }).first().waitFor();
    if (url === adminPage) await button(page, "＋ カスタム問題集を作る").waitFor();
    assert.equal(page.url(), origin + url);
  });
}

for (const target of ["作成", "保存"]) {
  test("ログイン期限後の" + target + "は操作を止めてログインに戻せる", async t => {
    const { page, origin, db } = await fixture(t);
    if (target === "作成") {
      await page.goto(origin + "/dashboard");
      await button(page, "＋ 新しいルームを作る").click();
      await page.locator("form input[required]").first().fill("追加");
    } else {
      await page.goto(origin + "/dashboard/rooms/room?tab=settings");
      await button(page, "有効にしてキーを発行").click();
      await page.getByLabel("番付APIキー", { exact: true }).waitFor();
      await page.locator("form input[required]").first().fill("更新");
    }
    await page.context().clearCookies();
    await button(page, target === "作成" ? "作成してメンバーを招待" : "基本設定を保存").click();
    const login = page.getByRole("link", { name: "ログインし直す" });
    await login.waitFor();
    assert.equal(await page.locator("main form").count(), 0);
    assert.equal(await page.getByLabel("番付APIキー", { exact: true }).count(), 0);
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM rooms").first("n"), 1);
    assert.equal(await db.prepare("SELECT name FROM rooms").first("name"), "確認用ルーム");
    await login.click();
    await page.getByRole("main").locator("form").first().waitFor();
    assert.equal(page.url(), origin + "/login");
  });
}

test("削除済みルームの404は一覧へ戻れる", async t => {
  const { page, origin } = await fixture(t, { room: false });
  await page.goto(origin + adminPage);
  await page.getByRole("link", { name: "ルーム一覧に戻る" }).click();
  await page.getByText("まだルームがありません").waitFor();
  assert.equal(page.url(), origin + "/dashboard");
});

test("ログアウト後に届いた本人確認の応答で前の管理画面を取り戻さない", async t => {
  const { page, origin } = await fixture(t);
  await page.goto(origin + adminPage);
  await page.getByText("確認用ルーム", { exact: true }).first().waitFor();
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const me = origin + "/api/auth/me";
  await page.route(me, async route => {
    const before = await localResponse(route);
    await hold;
    await route.fulfill({ response: before }).catch(() => {});
  }, { times: 1 });
  try {
    const check = page.waitForRequest(me);
    await page.evaluate(() => window.dispatchEvent(new Event("dakenbu-session-changed")));
    await check;
    await page.getByText("認証確認中…").waitFor();
    assert.equal(await page.getByText("確認用ルーム", { exact: true }).first().isVisible(), false);
    const other = await page.context().newPage();
    await other.goto(origin + "/about");
    await other.evaluate(() => localStorage.setItem("dakenbu_logout", String(Date.now())));
    await page.waitForURL(origin + "/login");
  } finally { release(); }
  await page.getByRole("main").locator("form").first().waitFor();
  assert.equal(page.url(), origin + "/login");
});

test("保存後の再取得に失敗したら古い画面を止め、書き込みを繰り返さない", async t => {
  const { page, origin } = await fixture(t);
  await page.goto(origin + "/dashboard/rooms/room?tab=settings");
  await button(page, "有効にしてキーを発行").click();
  const key = page.getByLabel("番付APIキー", { exact: true });
  await key.waitFor();
  await key.evaluate(input => { input.dataset.before = "original"; });
  await page.locator("form input[required]").first().fill("新しいルーム名");
  let writes = 0;
  page.on("request", request => {
    if (request.url() === origin + detail && request.method() === "PATCH") writes++;
  });
  const denied = route => route.request().method() === "GET" ? unavailable(route) : route.continue();
  await page.route(origin + detail, denied);
  await button(page, "基本設定を保存").click();
  await page.getByRole("alert").filter({ hasText: "最新の設定を取得できません" }).waitFor();
  assert.ok(await key.evaluate(input => !!input.closest("[inert]")));
  await page.unroute(origin + detail, denied);
  await retry(page).click();
  await page.getByText("新しいルーム名", { exact: true }).first().waitFor();
  assert.ok(await key.evaluate(input => input.dataset.before === "original" && !!input.value && !input.closest("[inert]")));
  assert.equal(writes, 1);
});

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
