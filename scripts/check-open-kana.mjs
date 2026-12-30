// Run after npm run build. A disposable Worker and D1 exercise the real API.
// Fast-forward the page clock and age only this test's local session by 63s.
import assert from "node:assert/strict";
import { OPEN_WEEKLY_ENABLED } from "../src/shared/challenges.ts";
import { after, before, test } from "node:test";
import { chromium, firefox, webkit } from "playwright-core";
import places from "../data/world-places.json" with { type: "json" };
import { kanaKeys } from "../src/shared/kana-layout.ts";
import { localWorker, migrateTestDatabase } from "./local-worker.mjs";

const worker = localWorker();
const engine = process.env.KANA_TEST_BROWSER ?? "chrome";
let origin, db, browser;
before(async () => {
  ({ origin } = await worker.ready);
  db = await worker.getD1Database("DB");
  await migrateTestDatabase(db);
  assert.ok(["chrome", "webkit", "firefox"].includes(engine));
  browser = engine === "chrome" ? await chromium.launch({ channel: "chrome" })
    : await (engine === "webkit" ? webkit : firefox).launch();
});
after(async () => {
  await browser?.close();
  await worker.dispose();
});

const names = { kana: "かな入力（JIS）", roman: "英字・ローマ字" };
const button = (page, name) => page.getByRole("button", { name, exact: true });
const board = page => page.locator("[data-kana-board]");
const start = page => page.locator(".exercise-start");
const methodKey = "dakenbu_training_method_v1";
const screenshot = async (page, name) => {
  if (process.env.OPEN_KANA_SNAPSHOTS) {
    await page.screenshot({ path: process.env.OPEN_KANA_SNAPSHOTS + "/" + name + ".png", fullPage: true });
  }
};

async function visit(t, course, { blocked = false, width = 1160, height = 880, completed = [], hasTouch = false } = {}) {
  const page = await browser.newPage({ locale: "ja-JP", viewport: { width, height }, hasTouch, serviceWorkers: "block" });
  page.setDefaultTimeout(6500);
  const errors = [], posts = [], visits = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
    for (const visit of visits) assert.equal("method" in visit, false);
  });
  await page.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() === "POST") {
      if (url.pathname.startsWith("/api/open/")) posts.push([url.pathname, req.postDataJSON()]);
      else if (url.pathname.startsWith("/api/visits")) visits.push(req.postDataJSON());
      else errors.push(url.pathname);
    }
    await route.continue();
  });
  await page.clock.install();
  await page.addInitScript(({ blocked, methodKey, completed }) => {
    for (const name of completed) localStorage.setItem("dakenbu_world_v1:" + name, "1");
    window.testTime = 100.25;
    performance.now = () => window.testTime;
    localStorage.setItem("dakenbu_sound_enabled", "false");
    if (blocked) {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key === methodKey) throw new DOMException("blocked", "SecurityError");
        original.call(this, key, value);
      };
    }
  }, { blocked, methodKey, completed });
  await page.goto(origin + "/open/" + course);
  await start(page).waitFor();
  return { page, posts };
}

async function advance(page, ms) {
  await page.evaluate(ms => { window.testTime += ms; }, ms);
  await page.clock.fastForward(ms);
}

async function send(page, keys, at) {
  await board(page).evaluate((target, { keys, at }) => {
    for (const stroke of keys) {
      const event = new KeyboardEvent("keydown", { code: stroke.code, key: "?", shiftKey: stroke.shift, bubbles: true, cancelable: true });
      Object.defineProperty(event, "timeStamp", { value: at ?? performance.now() });
      target.dispatchEvent(event);
    }
  }, { keys, at });
}

async function countdown(page, kana) {
  await page.locator(".start-countdown").waitFor();
  assert.equal(await page.locator(".world-records").count(), 0);
  for (const seconds of [3, 2, 1]) {
    assert.match(await page.locator(".start-countdown").innerText(), new RegExp(String(seconds)));
    assert.equal(await page.locator(".prompt-japanese, .prompt-guide, .prompt-reading, .next-prompt").count(), 0);
    if (kana) await send(page, [{ code: "KeyF" }]);
    await advance(page, 1000);
  }
  await page.locator(".prompt-cursor").waitFor();
  assert.equal(await page.locator(".prompt-done").innerText(), "");
}

async function register(page, topic, method) {
  const form = page.locator(".open-register-box");
  await form.waitFor();
  assert.match(await form.innerText(), /ニックネーム、記録、入力方式/);
  await form.locator("input[type=text]").fill("検証用");
  if (await form.locator("input[type=checkbox]").count()) await form.locator("input[type=checkbox]").check();
  const latest = await db.prepare("SELECT id, method FROM open_play_sessions WHERE topic = ? ORDER BY rowid DESC LIMIT 1").bind(topic).first();
  assert.equal(latest.method, method);
  await db.prepare("UPDATE open_play_sessions SET started_at = started_at - 63000, expires_at = expires_at - 63000 WHERE id = ?")
    .bind(latest.id).run();
  await button(page, "番付に登録").click();
  await page.locator(".open-register-done").waitFor();
  await page.locator(".open-ranking tbody").waitFor();
}

for (const [course, topic] of [["quantum", "quantum"], ["often", "physics"]]) {
  test(course + " でかな入力を復元して登録し、ローマ字で打ち直して同じ番付に載せる", async t => {
    const { page, posts } = await visit(t, course);
    assert.equal(await button(page, names.roman).getAttribute("aria-pressed"), "true");
    await button(page, names.kana).press("Space");
    await page.reload();
    await start(page).waitFor();
    assert.equal(await button(page, names.kana).getAttribute("aria-pressed"), "true");
    assert.match(await page.locator(".exercise").innerText(), /IMEをオフ/);
    await button(page, "音の設定").press("Enter");
    await page.locator("dialog[open]").waitFor();
    await page.keyboard.press("Escape");
    if (OPEN_WEEKLY_ENABLED) {
      await page.getByRole("tab", { name: "歴代ベスト" }).press("Space");
      await page.getByRole("tab", { name: "今週" }).press("Enter");
    } else {
      await page.locator(".open-ranking-meta").waitFor();
      assert.match(await page.locator(".open-ranking-meta").innerText(), /歴代ベスト/);
      assert.equal(await page.locator(".open-ranking [role=tab]").count(), 0);
    }
    const refresh = button(page, "番付を更新");
    for (const key of ["Space", "Enter"]) {
      await page.locator(".open-ranking-meta").waitFor();
      const read = page.waitForResponse(r => r.url().endsWith("/ranking"));
      await refresh.press(key);
      assert.equal((await read).status(), 200);
      await page.locator(".open-ranking-meta").waitFor();
      assert.ok(await refresh.evaluate(b => b === document.activeElement));
    }
    assert.equal(posts.length, 0);
    await screenshot(page, course + "-ready");

    let release;
    const hold = new Promise(resolve => { release = resolve; });
    await page.route("**/v2/sessions", async route => { await hold; await route.fallback(); }, { times: 1 });
    await start(page).click();
    assert.equal(await start(page).isDisabled(), true);
    assert.equal(await page.locator(".practice-method").count(), 0);
    await page.keyboard.press("Space");
    release();
    await countdown(page, true);
    const strokes = [...await page.locator(".prompt-reading").innerText()].flatMap(letter => kanaKeys(letter));
    const word = await page.locator(".prompt-japanese").innerText();
    const next = await page.locator(".next-prompt").innerText();
    assert.match(next, /^次の問題/);
    assert.ok(await board(page).evaluate(el => el === document.activeElement));
    await board(page).dispatchEvent("compositionstart");
    await send(page, strokes);
    assert.match(await board(page).innerText(), /IMEをオフ/);
    await board(page).dispatchEvent("compositionend");
    await page.locator(".exercise-abort").focus();
    await send(page, strokes);
    await board(page).focus();
    await send(page, [strokes[0]], 3099);
    assert.equal(await page.locator(".prompt-done").innerText(), "");
    await send(page, strokes.slice(0, 2), 3100.25);
    if (course === "quantum") assert.match(await board(page).innerText(), /濁点/);
    await screenshot(page, course + "-kana");
    await page.evaluate(() => { window.testTime += 15.75; });
    await send(page, strokes.slice(2));
    assert.ok(next.endsWith(await page.locator(".prompt-japanese").innerText()));
    await page.evaluate(() => { window.testTime = 63100.25; });
    await send(page, [{ code: "KeyF" }]);
    await page.clock.fastForward(60000);
    await page.locator(".challenge-result").waitFor();
    assert.match(await page.locator(".challenge-result").innerText(), /今回の記録（かな）/);
    assert.ok((await page.locator(".challenge-result").innerText()).includes(word));
    await register(page, topic, "kana");
    assert.equal(posts.length, 2);
    assert.deepEqual(posts.map(p => p[0]), ["sessions", "scores"].map(p => "/api/open/" + topic + "/v2/" + p));
    assert.equal(posts[1][1].shareOnX, false);
    assert.equal(posts[1][1].correctKeys, strokes.length);
    assert.equal(posts[1][1].missKeys, 0);
    assert.equal(posts[1][1].wordLogs.length, 1);
    assert.equal(posts[1][1].wordLogs[0].completedAtMs, 16);
    assert.equal(posts[1][1].method, "kana");
    assert.equal("missKeyCounts" in posts[1][1], false);
    assert.match(await page.locator(".open-ranking tbody").innerText(), /かな/);
    await screenshot(page, course + "-registered");

    await button(page, "もう一度打つ").click();
    await button(page, names.roman).press("Enter");
    await start(page).click();
    await countdown(page, false);
    assert.equal(await page.locator(".prompt input").isEnabled(), true);
    assert.match(await page.locator(".next-prompt").textContent(), /^次の問題.+/);
    const guide = await page.locator(".prompt-guide").textContent();
    await page.keyboard.press(guide[0]);
    await advance(page, 60000);
    await register(page, topic, "roman");
    assert.notEqual(posts[0][1].firstWordId, posts[2][1].firstWordId);
    assert.equal(posts[3][1].method, "roman");
    assert.equal(posts[3][1].correctKeys, 1);
    assert.equal(await page.locator(".open-ranking tbody tr").count(), 1);
    assert.match(await page.locator(".open-register-done").innerText(), /かな/);
    const text = new URL(await page.locator('a[href*="intent/tweet"]').getAttribute("href")).searchParams.get("text");
    assert.match(text, /ローマ字/);
    assert.doesNotMatch(text, /位|かな/);
    await screenshot(page, course + "-lower");
  });
}

test("保存できない場合も選択を保ち、開始失敗時もその方式で打ち、中断できる", async t => {
  const { page, posts } = await visit(t, "quantum", { blocked: true, width: 320 });
  await button(page, names.kana).click();
  assert.match(await page.locator(".practice-method").innerText(), /保存でき|選び直/);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  assert.ok(await fits());
  await screenshot(page, "narrow-ready");
  await page.route("**/v2/sessions", route => route.fulfill({ status: 404, json: {} }));
  await start(page).click();
  await countdown(page, true);
  assert.match(await page.locator("main").innerText(), /番付に登録できません/);
  assert.ok(await fits());
  await page.locator(".exercise-abort").click();
  await start(page).waitFor();
  assert.equal(await button(page, names.kana).getAttribute("aria-pressed"), "true");
  await start(page).click();
  await countdown(page, true);
  await send(page, kanaKeys((await page.locator(".prompt-reading").innerText())[0]));
  await advance(page, 60000);
  await page.locator(".challenge-result").waitFor();
  assert.equal(await page.locator(".open-register-input").count(), 0);
  assert.equal(posts.length, 0);
  await screenshot(page, "narrow-result");
  assert.ok(await fits());
});

test("盤外・IME・Shift単独を採点せず、濁点待ちのまま60秒を迎えたら途中の2打を登録する", async t => {
  const { page, posts } = await visit(t, "quantum");
  await button(page, names.kana).click();
  await start(page).click();
  await countdown(page, true);
  await button(page, "音の設定").focus();
  await page.keyboard.press("f");
  await board(page).focus();
  await board(page).dispatchEvent("compositionstart");
  assert.match(await board(page).innerText(), /IMEをオフ/);
  await send(page, [{ code: "KeyF" }]);
  await board(page).dispatchEvent("compositionend");
  await page.keyboard.press("Shift");
  assert.equal(await page.locator(".prompt-done").innerText(), "");
  await send(page, [{ code: "KeyF" }, { code: "KeyS" }]);
  assert.match(await board(page).innerText(), /濁点/);
  await advance(page, 60000);
  await register(page, "quantum", "kana");
  const score = posts[1][1];
  assert.equal(score.correctKeys, 2);
  assert.equal(score.missKeys, 0);
  assert.equal(score.completedWords, 0);
  assert.deepEqual(score.wordLogs, [{
    wordId: posts[0][1].firstWordId, completedAtMs: 60000, correctKeys: 2, missKeys: 0, completed: false,
  }]);
});

for (const [width, done, nearby] of [[320, "ガーンジー島", "ジャージー島"], [1160, "香港", "マカオ"]]) {
  test(`世界編 ${width}pxで地名の記録を開閉・スクロールしてから開始する`, async t => {
    const longestName = "セントビンセント及びグレナディーン諸島";
    const hasTouch = width === 320;
    const { page, posts } = await visit(t, "world", { width, hasTouch, completed: [done, longestName] });
    const summary = page.locator(".world-records summary");
    const list = page.locator(".world-records ul");
    assert.equal(await list.isVisible(), false);
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), hasTouch);
    if (hasTouch) assert.ok((await summary.boundingBox()).height >= 44, "閉じた地名別記録の高さ");
    await summary.press("Enter");
    await list.waitFor();
    await summary.press("Space");
    await list.waitFor({ state: "hidden" });
    if (hasTouch) await summary.tap();
    else await summary.click();
    await list.waitFor();
    if (hasTouch) assert.ok((await summary.boundingBox()).height >= 44, "開いた地名別記録の高さ");
    assert.equal(await list.locator("li").count(), 218);
    const status = name => list.getByText(name, { exact: true }).locator("..").locator("[data-done]");
    assert.equal(await status(done).innerText(), "打ち終えた");
    assert.equal(await status(nearby).innerText(), "未達");
    const color = item => item.evaluate(el => getComputedStyle(el).color);
    assert.notEqual(await color(status(done)), await color(status(nearby)));
    assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(await status(longestName).innerText(), "打ち終えた");
    const longest = list.getByText(longestName, { exact: true });
    await longest.scrollIntoViewIfNeeded();
    assert.ok(await longest.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth));
    const rows = await list.locator("li").evaluateAll(items => items.map(item => {
      const [name, state] = item.children;
      const range = document.createRange();
      range.selectNodeContents(state);
      const rects = [...range.getClientRects()];
      const box = state.getBoundingClientRect();
      return {
        name: name.textContent, left: box.left,
        singleLine: rects.length > 0 && rects.every(r => r.top < rects[0].bottom && r.bottom > rects[0].top),
        fits: name.getBoundingClientRect().right <= box.left &&
          [name, state, item].every(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
      };
    }));
    for (const row of rows) {
      assert.ok(row.singleLine, row.name + "の状態語が1行");
      assert.equal(row.left, rows[0].left, row.name + "の状態列の左端");
      assert.ok(row.fits, row.name + "と状態語が各列に収まる");
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await screenshot(page, "world-records-" + width);
    await start(page).evaluate(el => el.scrollIntoView({ block: "center" }));
    await list.press("Enter");
    await list.press("Space");
    await list.press("End");
    await page.waitForFunction(() => {
      const el = document.querySelector(".world-records ul");
      return el && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
    });
    assert.equal(posts.length, 0);
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    await page.route("**/v2/sessions", async route => { await hold; await route.fallback(); }, { times: 1 });
    try {
      if (width === 320) {
        await start(page).click();
      } else {
        await list.blur();
        await start(page).evaluate(el => el.scrollIntoView({ block: "center" }));
        await page.keyboard.press("Space");
      }
      await page.locator(".exercise-start:disabled").waitFor();
      assert.equal(await page.locator(".world-records").count(), 0);
    } finally {
      release();
    }
    await countdown(page, false);
    await assertNoWorldPreview(page);
  });
}

async function assertNoWorldPreview(page) {
  assert.equal(await page.locator(".world-records").count(), 0);
  assert.equal(await page.locator(".next-prompt").count(), 0);
  assert.doesNotMatch(await page.locator(".exercise").textContent(), /次の問題/);
  const footer = await page.locator(".exercise-bottom").textContent();
  assert.ok(!Object.keys(places).some(name => footer.includes(name)));
}

test("世界の国と地域はJISかなで最後の地名を打った後もローマ字で再挑戦しても予告しない", async t => {
  const completed = Object.keys(places).filter(name => name !== "グアム");
  const { page } = await visit(t, "world", { completed });
  await button(page, names.kana).click();
  await start(page).click();
  await countdown(page, true);
  assert.equal(await page.locator(".prompt-japanese").textContent(), "グアム");
  await assertNoWorldPreview(page);
  const strokes = [...await page.locator(".prompt-reading").innerText()].flatMap(letter => kanaKeys(letter));
  await send(page, strokes);
  assert.match(await page.locator(".world-map figcaption").innerText(), /世界一周達成/);
  await assertNoWorldPreview(page);
  await advance(page, 60000);
  await button(page, "もう一度打つ").click();
  await button(page, names.roman).click();
  await start(page).click();
  await countdown(page, false);
  assert.equal(await page.locator(".prompt input").isEnabled(), true);
  await assertNoWorldPreview(page);
});

for (const height of [568, 880]) {
  test(`世界の国と地域 320×${height}開始、568px高で最長名・地図・入力欄が見える`, async t => {
    const name = "セントビンセント及びグレナディーン諸島";
    const completed = Object.keys(places).filter(place => place !== name);
    assert.equal(completed.length, 217);
    const { page } = await visit(t, "world", { width: 320, height, completed });
    await start(page).click();
    await countdown(page, false);
    await assertNoWorldPreview(page);
    if (height !== 568) await page.setViewportSize({ width: 320, height: 568 });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.clock.runFor(100);
    assert.match(await page.locator(".world-map figcaption").innerText(), /217 \/ 218/);
    const prompt = page.locator(".prompt-japanese");
    assert.equal(await prompt.textContent(), name);
    const lines = await prompt.evaluate(el => {
      const rows = new Map();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (walker.nextNode()) {
        const node = walker.currentNode;
        for (let i = 0; i < node.length; i++) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const y = Math.round(range.getBoundingClientRect().top);
          rows.set(y, (rows.get(y) ?? "") + node.data[i]);
        }
      }
      return [...rows.values()];
    });
    assert.deepEqual(lines, ["セントビンセント及び", "グレナディーン諸島"]);
    for (const selector of [".world-map svg", ".prompt-japanese", ".prompt-reading", ".prompt-guide", ".prompt-roman input"]) {
      const box = await page.locator(selector).boundingBox();
      assert.ok(box && box.width > 0 && box.height > 0 && box.x >= 0 && box.y >= 0 &&
        box.x + box.width <= 320 && box.y + box.height <= 568, selector + " " + JSON.stringify(box));
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  });
}

test("世界編は実際の容量超過で最後の1問をタブに残し、空き容量が戻ると再読み込みで達成する", async t => {
  const completed = Object.keys(places).filter(name => name !== "グアム");
  const { page } = await visit(t, "world", { width: 320, hasTouch: true });
  // Seed once so reloads cannot silently replace lost records.
  await page.evaluate(names => {
    for (const name of names) localStorage.setItem("dakenbu_world_v1:" + name, "1");
  }, completed);
  await page.reload();
  await button(page, names.kana).click();
  await start(page).click();
  await countdown(page, true);
  assert.equal(await page.locator(".prompt-japanese").textContent(), "グアム");
  const key = "dakenbu_world_v1:グアム";
  const error = await page.evaluate(key => {
    // Fill this isolated browser context to within one character of its quota.
    let size = 0;
    for (let step = 2 ** 23; step >= 1; step /= 2) {
      try {
        localStorage.setItem("quota-test", "x".repeat(size + step));
        size += step;
      } catch (error) {
        if (error.name !== "QuotaExceededError") throw error;
      }
    }
    try {
      localStorage.setItem(key, "1");
    } catch (error) {
      return error.name;
    }
  }, key);
  assert.equal(error, "QuotaExceededError");
  const strokes = [...await page.locator(".prompt-reading").innerText()].flatMap(letter => kanaKeys(letter));
  await send(page, strokes);
  const caption = page.locator(".world-map figcaption");
  const stored = () => page.evaluate(key => [localStorage.getItem(key), sessionStorage.getItem(key)], key);
  for (const reload of [false, true]) {
    if (reload) {
      await page.reload();
      await start(page).waitFor();
      assert.ok((await page.locator(".world-records summary").boundingBox()).height >= 44);
    }
    const text = await caption.innerText();
    assert.doesNotMatch(text, /世界一周達成|件/);
    assert.ok(text.includes("打ち終えた地名 218 / 218問"));
    assert.match(text, /1問はこのタブだけに仮保存/);
    assert.deepEqual(await stored(), [null, "1"]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.evaluate(() => localStorage.removeItem("quota-test"));
  await page.reload();
  await caption.filter({ hasText: "世界一周達成" }).waitFor();
  assert.deepEqual(await stored(), ["1", null]);
  await page.reload();
  assert.match(await caption.innerText(), /世界一周達成/);
});
