// Run after npm run build. All pages use a disposable local Worker and D1.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { signSessionToken } from "../src/worker/lib/crypto.ts";
import { localWorker, migrateTestDatabase, sessionSecret } from "./local-worker.mjs";
import { checkStage, waitingGeometry } from "./typing-stage.mjs";

const worker = localWorker();
let browser, origin;
before(async () => {
  ({ origin } = await worker.ready);
  const db = await worker.getD1Database("DB");
  await migrateTestDatabase(db);
  await db.batch([
    db.prepare("INSERT INTO users(id, email, name, created_at) VALUES ('host', 'host@example.org', '先生', 0)"),
    db.prepare("INSERT INTO rooms(id, owner_id, slug, name, notify_config_json, created_at) VALUES ('room', 'host', 'lab', ?, '{}', 0)")
      .bind("THELABROOM".repeat(5)),
    db.prepare("INSERT INTO word_packs(id, room_id, title, created_at) VALUES ('words', 'room', ?, 0)")
      .bind("今週の問題集".padEnd(50, "A")),
    db.prepare("INSERT INTO words(id,pack_id,display,reading,sort_order) VALUES ('word','words','論文の末尾に著者のプロフィールを載せる','ろんぶんのまつびにちょしゃのぷろふぃーるをのせる',0)"),
  ]);
  browser = await chromium.launch({ channel: "chrome" });
});
after(async () => {
  await browser?.close();
  await worker.dispose();
});

test("公開の基礎練習を直接開くときだけ、アプリの起動前から練習用のJSを読み込む", async t => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  t.after(() => page.close());
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  for (const path of ["/", "/practice", "/r/lab/training", "/training", "/training/"]) {
    await page.goto(origin + path);
    const links = await page.locator('head link[rel="modulepreload"]').evaluateAll(els => els.map(el => el.href));
    const training = path === "/training" || path === "/training/";
    assert.equal(links.some(url => url.includes("/TrainingPage-")), training, path);
    assert.equal(links.some(url => url.includes("/CheerSettings-")), training, path);
    assert.ok(!links.some(url => /LongTextPage|OvertimePractice|EndurancePractice/.test(url)), path);
  }
});

async function signInHost(page) {
  const session = await signSessionToken({ uid: "host", exp: Date.now() + 600_000 }, sessionSecret);
  await page.context().addCookies([{ name: "dakenbu_session", value: session, url: origin, httpOnly: true }]);
}

test("全体練習でガイドと共有するアイコン用のJSを追加取得しない", async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await signInHost(page);
  const scripts = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith(".js")) scripts.push(path);
  });
  await page.goto(origin + "/r/lab/live");
  await page.getByRole("heading", { name: "参加者を募集する" }).waitFor();
  assert.ok(scripts.length > 0 && scripts.length <= 5, scripts.join(" "));
});

test("ルーム設定はログイン後にリンクから先読みし、古い配信ファイルからはタブを保ったまま復帰する", async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const url = origin + "/dashboard/rooms/room?tab=packs";
  const chunk = /\/RoomAdminPage-.*\.js$/;
  const scripts = [];
  page.on("request", request => { if (chunk.test(request.url())) scripts.push(request.url()); });
  await page.goto(url);
  await page.waitForURL(origin + "/login");
  assert.equal(scripts.length, 0);

  await signInHost(page);
  await page.goto(origin + "/dashboard");
  const settings = page.locator('a[href="/dashboard/rooms/room"]');
  await settings.waitFor();
  assert.equal(scripts.length, 0);
  const fetched = page.waitForResponse(chunk);
  await settings.focus();
  assert.ok((await fetched).ok());
  await settings.press("Enter");
  await page.getByRole("tablist").waitFor();
  assert.equal(scripts.length, 1);

  await page.route(chunk, route => route.fulfill({ status: 404 }), { times: 1 });
  await page.goto(url);
  await page.getByRole("alert").filter({ hasText: "ルーム設定を読み込めませんでした" }).waitFor();
  await page.getByRole("button", { name: "ページを再読み込み" }).click();
  await page.getByRole("tab", { name: /問題集/, selected: true }).waitFor();
  assert.equal(page.url(), url);
});

for (const action of ["ルーム移動", "ログアウト"]) {
  test("設定JSの読み込み中に" + action + "しても元のルームの情報を取得しない", async t => {
    const page = await browser.newPage();
    t.after(() => page.close());
    page.setDefaultTimeout(5000);
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await signInHost(page);
    const details = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (/^\/api\/rooms\/[^/]+$/.test(path)) details.push(path);
    });

    const send = Promise.withResolvers();
    const chunk = /\/RoomAdminPage-.*\.js$/;
    await page.route(chunk, async route => { await send.promise; await route.fallback(); });
    const fetched = page.waitForResponse(chunk);
    try {
      await page.goto(origin + "/dashboard/rooms/previous", { waitUntil: "domcontentloaded" });
      await page.locator('main [aria-busy="true"]').waitFor();
      if (action === "ログアウト") {
        await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", { key: "dakenbu_logout", newValue: "1" })));
        await page.waitForURL(origin + "/login");
      } else {
        await page.evaluate(() => {
          history.pushState({}, "", "/dashboard/rooms/room?tab=packs");
          window.dispatchEvent(new PopStateEvent("popstate"));
        });
      }
    } finally {
      send.resolve();
    }
    await (await fetched).finished();
    if (action === "ルーム移動") await page.getByRole("tab", { name: /問題集/, selected: true }).waitFor();
    else await page.locator("main form input").first().waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(details, action === "ルーム移動" ? ["/api/rooms/room"] : []);
  });
}

async function openBoard(page, path, random = 0.99999) {
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(random => {
    localStorage.setItem("dakenbu_sound_enabled", "false");
    Math.random = () => random;
  }, random);
  await page.goto(origin + path);
  const room = path === "/r/lab";
  if (room) {
    await page.getByLabel("ニックネーム").fill("田中");
    await page.getByRole("button", { name: "入室する" }).click();
    await page.getByRole("button", { name: /今週の問題集/ }).click();
  }
  const board = page.locator(".typing-stage");
  const start = room ? board.getByRole("button", { name: /で開始/ }) : board.locator(".exercise-start");
  await start.waitFor();
  return { board, start, room };
}

async function checkAbortVisible(board, path) {
  const abort = path.startsWith("/open/") ? "中断" : "終了";
  assert.ok(await board.getByRole("button", { name: new RegExp(abort + "$") }).evaluate(button => {
    const r = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(r.x + r.width / 2, r.top + 1));
  }), abort + "ボタンが隠れています");
}

for (const [width, height] of [[1200, 840], [1366, 768], [390, 844], [320, 568], [800, 420], [640, 360], [1200, 960]]) {
  test(`待機・カウント・第1問で枠と視線の位置を保つ (${width}×${height})`, async t => {
    const mobile = width <= 390;
    const paths = ["/practice/endurance", "/open/quantum", "/open/often", "/r/lab"];
    await Promise.all(paths.map(async path => {
      const page = await browser.newPage({
        viewport: { width, height }, locale: "ja-JP", isMobile: mobile, hasTouch: mobile, serviceWorkers: "block",
      });
      t.after(() => page.close());
      page.setDefaultTimeout(8000);
      const { board, start, room } = await openBoard(page, path);
      if (height === 960 && path === "/practice/endurance") {
        await page.evaluate(() => { Storage.prototype.setItem = () => { throw new Error("storage disabled"); }; });
        await page.getByRole("button", { name: "10分", exact: true }).click();
        await page.getByText(/条件を保存できません/).waitFor();
      }
      if (path === "/practice/endurance") {
        assert.ok(await page.locator('nav a[href="/practice"]').isVisible());
        const positions = await page.locator(".endurance-board button:visible").evaluateAll(buttons =>
          buttons.map(button => button.getBoundingClientRect().top));
        assert.ok(positions.every((y, i) => !i || y >= positions[i - 1] - 1), "Tab順と表示順が一致しません");
      }
      if (mobile && path === "/practice/endurance") {
        await page.getByRole("button", { name: "練習設定" }).tap();
        const legend = await page.getByText("ミスしたときの音", { exact: true }).boundingBox();
        assert.ok(legend.width > 60 && legend.height > 10, "設定の凡例が隠れています");
        await page.getByRole("button", { name: "設定を閉じる" }).tap();
      }
      const hidden = board.locator(".prompt-japanese, .prompt-reading, .prompt-guide, .next-prompt, .tracking-wider");
      assert.equal(await hidden.count(), 0);
      assert.equal(await board.locator(".start-countdown").count(), 0);
      assert.ok(await board.locator(".stage-title").innerText());
      if (height === 840 && path.startsWith("/open/")) {
        await page.evaluate(() => scrollTo(0, 60));
        assert.equal(await page.evaluate(() => scrollY), 60);
      }
      await start.scrollIntoViewIfNeeded();
      const before = await waitingGeometry(board);
      const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
      assert.ok(clientWidth <= width);
      if (mobile) await start.tap();
      else if (!room && height === 768) await page.keyboard.press("Space");
      else await start.click();
      for (const seconds of [3, 2, 1]) {
        await board.locator(".start-countdown").filter({ hasText: `開始まで${seconds}秒` }).waitFor();
        assert.equal(await hidden.count(), 0);
        await checkStage(board, before);
      }
      await board.locator(".prompt-cursor, .room-word").waitFor();
      await checkStage(board, before);
      assert.equal(await page.evaluate(() => document.documentElement.clientWidth), clientWidth);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), clientWidth);
      await page.keyboard.press("Escape");
    }));
  });
}

for (const [width, height, key, scroll, path = "/practice/endurance", hasTouch = false] of [
  [1280, 450, "Space", false], [1280, 410, "Enter", false], [1280, 410, "Space", true],
  [640, 400, "Space", true], [640, 360, "Space", true],
  [1280, 720, "Space", true], [720, 480, "Space", true, "/r/lab"],
  [760, 450, "Space", true, "/practice/endurance", true],
  [640, 400, "Space", true, "/open/quantum"], [800, 360, "Space", true, "/open/often"],
]) {
  test(`${path} ${width}×${height}で${scroll ? "スクロール後に" : ""}${key}から開始してもカウントと第1問のガイドが見える`, async t => {
    const page = await browser.newPage({ viewport: { width, height }, locale: "ja-JP", hasTouch, isMobile: hasTouch, serviceWorkers: "block" });
    t.after(() => page.close());
    const { board, room } = await openBoard(page, path);
    if (scroll) {
      if (height === 720) await page.locator(".endurance-records summary").click();
      await board.locator(".stage-title").click();
      await board.evaluate(el => scrollBy(0, el.getBoundingClientRect().top + 80));
      assert.ok((await waitingGeometry(board)).y <= -79);
    }
    await page.keyboard.press(key);
    for (const selector of [".start-countdown", room ? ".tracking-wider" : ".prompt-guide"]) {
      const target = board.locator(selector);
      await target.waitFor({ timeout: 6000 });
      const visible = await target.evaluate(el => {
        const box = el.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight;
      });
      assert.ok(visible, selector + "が画面外です");
    }
    await checkAbortVisible(board, path);
  });
}

test("幅320pxのページ先頭からSpaceで開始しても折り返したガイドが収まる", async t => {
  // Choose a long opening in endurance and a long second prompt in the
  // public course and room, where the first word is fixed.
  await Promise.all([
    [400, "/practice/endurance", 1 / 1019.5],
    [300, "/practice/endurance", 1 / 1019.5],
    [400, "/open/often", 1 / 113.5],
    [300, "/open/often", 1 / 113.5],
    [400, "/r/lab"],
    [300, "/r/lab"],
  ].map(async ([height, path, random]) => {
    const page = await browser.newPage({ viewport: { width: 320, height }, locale: "ja-JP", serviceWorkers: "block" });
    t.after(() => page.close());
    const { board, room } = await openBoard(page, path, random);
    if (room) {
      // Selecting the pack leaves keyboard focus on a button.
      await board.locator(".stage-title").click();
      await page.evaluate(() => scrollTo(0, 0));
      await waitingGeometry(board);
    }
    assert.equal(await page.evaluate(() => scrollY), 0);
    await page.keyboard.press("Space");
    await board.locator(".start-countdown").waitFor();
    const before = await waitingGeometry(board);
    const guide = board.locator(room ? ".tracking-wider" : ".prompt-guide");
    await guide.waitFor();
    if (room) {
      await page.keyboard.type(await guide.textContent());
      await board.locator(".room-word").filter({ hasText: "論文" }).waitFor({ timeout: 3000 });
    } else if (path === "/open/often") {
      await page.keyboard.type(await guide.textContent());
      await board.getByText("Q.02", { exact: true }).waitFor({ timeout: 3000 });
    }
    await checkStage(board, before);
    assert.ok(await guide.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.height > parseFloat(getComputedStyle(el).lineHeight) * 1.5 && box.bottom <= innerHeight;
    }), path + "で高さ" + height + "pxのときに2行目が画面内にありません");
    if (room) {
      await page.keyboard.type((await guide.textContent()).slice(0, -1));
      assert.ok(await guide.evaluate(el => {
        const cursor = el.querySelector(".animate-caret").getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return cursor.top > box.top + 1 && cursor.bottom <= box.bottom && box.bottom <= innerHeight;
      }), "最終行の入力位置の下線が欠けています");
    }
    await checkAbortVisible(board, path);
  }));
});
