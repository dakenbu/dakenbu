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

// Let the Worker finish the write. Drop only the acknowledgement.
async function loseResponse(page, path, status) {
  let count = 0;
  await page.route(path, async route => {
    if (route.request().method() === "GET") return route.fallback();
    const response = await localResponse(route);
    if (++count !== 1) return route.fulfill({ response });
    assert.equal(response.status(), status);
    await route.abort("failed");
  });
  return () => count;
}

test("別タブで更新後の削除を拒否し、成績と進行中の練習を残す", async t => {
  const { page, db, origin } = await fixture(t);
  const now = Date.now();
  await db.batch([
    db.prepare("INSERT INTO word_packs(id,room_id,title,created_at) VALUES ('words','room','旧演習',0)"),
    db.prepare(`INSERT INTO words(id,pack_id,display,reading,sort_order) VALUES
      ('w1','words','論文','ろんぶん',0),('w2','words','理論','りろん',1),('w3','words','実験','じっけん',2)`),
    db.prepare(`INSERT INTO room_members(id,room_id,anonymous_token,nickname,created_at)
      VALUES ('m','room','local-fixture','確認用',0)`),
    db.prepare(`INSERT INTO play_sessions(id,room_id,member_id,pack_id,started_at,expires_at,consumed)
      VALUES ('s','room','m','words',?,?,0)`).bind(now, now + 150000),
    db.prepare(`INSERT INTO scores(id,room_id,member_id,pack_id,score,keys_per_sec,accuracy,
      correct_keys,miss_keys,completed_words,week_key,created_at)
      VALUES('sc','room','m','words',1000,1.67,100,100,0,3,'2026-W52',?)`).bind(now - 250000),
  ]);
  const tab = await page.context().newPage();
  for (const p of [page, tab]) {
    await p.goto(origin + adminPage);
    await p.getByText("旧演習", { exact: true }).waitFor();
  }
  await button(tab, "編集").click();
  await tab.getByPlaceholder(/例：機械学習研究室/).fill("今学期の演習");
  await button(tab, "問題集を保存").click();
  await tab.getByText("今学期の演習", { exact: true }).waitFor();
  for (const name of ["旧演習", "今学期の演習"]) {
    let question;
    page.once("dialog", async dialog => { question = dialog.message(); await dialog.accept(); });
    const response = page.waitForResponse(r => r.request().method() === "DELETE" && r.url() === origin + detail + "/packs/words");
    await button(page, "削除").click();
    assert.equal((await response).status(), 409);
    assert.ok(question.includes(name) && question.includes("履歴1件"));
    await page.getByText("今学期の演習", { exact: true }).waitFor();
    await page.getByRole("alert").first().waitFor();
    const state = await db.prepare(`SELECT (SELECT COUNT(*) FROM scores) AS scores,
      (SELECT COUNT(*) FROM play_sessions WHERE consumed=0) AS active,
      (SELECT COUNT(*) FROM words) AS words, (SELECT title FROM word_packs WHERE id='words') AS title`).first();
    assert.deepEqual(state, { scores: 1, active: 1, words: 3, title: "今学期の演習" });
  }
});

for (const mode of ["確定後に応答を失う", "保存が失敗する", "別のタブで更新する"]) {
  test("通知設定を1回で保存して実際の状態を再取得する　" + mode, async t => {
    const { page, origin, db } = await fixture(t);
    await db.prepare("UPDATE rooms SET notify_config_json=? WHERE id='room'").bind(JSON.stringify({ onEveryPlay: true })).run();
    await db.prepare(`INSERT INTO room_webhooks(id,room_id,provider,encrypted_url,url_hint,enabled,created_at,updated_at)
      VALUES ('test','room','slack','invalid','placeholder',0,0,0)`).run();
    await page.goto(origin + "/dashboard/rooms/room?tab=webhook");
    const each = page.getByRole("switch", { name: "全プレイ結果を毎回通知" });
    const enabled = page.getByRole("switch", { name: "Webhook 通知を有効にする" });
    assert.equal(await each.getAttribute("aria-checked"), "true");
    assert.equal(await enabled.getAttribute("aria-checked"), "false");
    await enabled.click();
    await each.click();
    const writes = [];
    page.on("request", r => {
      if (r.url().startsWith(origin + detail) && r.method() !== "GET") writes.push([r.method(), new URL(r.url()).pathname]);
    });
    const path = origin + detail + "/notifications";
    if (mode === "確定後に応答を失う") await loseResponse(page, path, 200);
    if (mode === "保存が失敗する") {
      await db.prepare(`CREATE TRIGGER injected_failure BEFORE UPDATE ON room_webhooks
        BEGIN SELECT RAISE(ABORT, 'injected failure'); END;`).run();
    }
    if (mode === "別のタブで更新する") await db.prepare("UPDATE room_webhooks SET encrypted_url='changed'").run();
    const refresh = page.waitForResponse(origin + detail);
    await button(page, "通知設定を保存").click();
    await refresh;
    await page.getByRole("alert").filter({ hasText: /確認できません|保存しません/ }).waitFor();
    const stored = await db.prepare(`SELECT enabled, json_extract(notify_config_json,'$.onEveryPlay') AS each
      FROM rooms JOIN room_webhooks ON room_webhooks.room_id=rooms.id WHERE rooms.id='room'`).first();
    const success = mode === "確定後に応答を失う";
    assert.deepEqual(writes, [["PUT", detail + "/notifications"]]);
    assert.deepEqual(stored, { enabled: Number(success), each: Number(!success) });
    assert.equal(await enabled.getAttribute("aria-checked"), String(success));
    assert.equal(await each.getAttribute("aria-checked"), String(!success));
  });
}

test("ルーム作成の応答が失われても同じ1室に戻れる", async t => {
  const { db, page, origin } = await fixture(t, { room: false });
  await page.goto(origin + "/dashboard");
  const form = page.locator("form input");
  await form.first().fill("確認用の部屋");
  await form.nth(1).fill("確認用");
  const create = button(page, "作成してメンバーを招待");
  const writes = await loseResponse(page, origin + "/api/rooms", 201);
  await create.click();
  await page.getByRole("alert").filter({ hasText: /作成結果を確認/ }).waitFor();
  const id = await db.prepare("SELECT id FROM rooms").first("id");
  assert.equal(writes(), 1);
  await form.first().clear();
  await form.nth(1).clear();
  await form.first().fill("別の部屋");
  page.once("dialog", dialog => void dialog.dismiss());
  await create.click();
  assert.equal(writes(), 1);
  await form.first().fill("確認用の部屋");
  await form.nth(1).fill("確認用");
  const me = page.waitForResponse(origin + "/api/auth/me");
  await page.evaluate(() => window.dispatchEvent(new Event("dakenbu-session-changed")));
  await me;
  await create.click();
  await page.waitForURL(origin + "/dashboard/rooms/" + id + "?setup=invite");
  assert.equal(writes(), 2);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM rooms").first("n"), 1);
});

for (const destination of ["入室する", "基礎練習をする"]) {
  test("初回入室の再試行で部員を増やさない　" + destination, async t => {
    const { db, page, origin } = await fixture(t, { admin: false });
    await page.goto(origin + "/r/lab");
    await page.locator("[name=nickname]").fill("確認用");
    const writes = await loseResponse(page, origin + "/api/r/lab/join", 201);
    await button(page, "入室する").click();
    await page.getByRole("alert").filter({ hasText: /結果を確認/ }).waitFor();
    const saved = await db.prepare("SELECT id FROM room_members").first("id");
    assert.ok(saved);
    assert.equal(writes(), 1);
    await button(page, destination).click();
    if (destination === "入室する") await page.getByText("名前変更").waitFor();
    else await page.waitForURL(origin + "/r/lab/training");
    assert.equal(writes(), 2);
    assert.deepEqual((await db.prepare("SELECT id FROM room_members").all()).results, [{ id: saved }]);
  });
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
