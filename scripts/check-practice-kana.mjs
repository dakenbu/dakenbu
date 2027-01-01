// Run after npm run build. Use real pages, a disposable Worker and local D1.
// Browser keyboard events cover ordinary positions. Inject JIS-only codes
// and boundary timestamps explicitly, independent of the host keyboard.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { after, before, test } from "node:test";
import { chromium, firefox, webkit } from "playwright-core";
import { prepareKanaPack } from "../src/shared/kana-input-engine.ts";
import { assets, localWorker, migrateTestDatabase } from "./local-worker.mjs";

const worker = localWorker();
const assetPaths = new Set([
  "/favicon.svg", "/favicon.png", "/apple-touch-icon.png",
  ...readdirSync(assets + "/assets").map(name => "/assets/" + name),
]);
const fontSheet = readFileSync("index.html", "utf8").match(/href="(https:\/\/fonts\.googleapis\.com\/[^"]+)"/)[1];
const readOnly = new Set(["/api/auth/me", "/api/training/version", "/api/demo/packs", "/api/open/quantum/ranking"]);
const engine = process.env.KANA_TEST_BROWSER ?? "chrome";
const methodKey = "dakenbu_training_method_v1";
const kana = "かな入力（JIS）";
const roman = "英字・ローマ字";
const daily = "preset-ja-daily";
const manuscript = readdirSync("data/practice").filter(name => name.endsWith(".json")).sort()[0];
const passage = "/practice/long-text/" + manuscript.slice(0, -5);
const button = (page, name) => page.getByRole("button", { name, exact: true });
const board = page => page.locator("[data-kana-board]");
const start = page => page.locator(".exercise-start").click();
const preview = page => page.locator(".prompt-guide");
const prompts = ".prompt-japanese, .prompt-reading, .prompt-guide, .next-prompt";
let browser, origin;

before(async () => {
  ({ origin } = await worker.ready);
  await migrateTestDatabase(await worker.getD1Database("DB"));
  assert.ok(["chrome", "webkit", "firefox"].includes(engine));
  browser = engine === "chrome" ? await chromium.launch({ channel: "chrome" })
    : await (engine === "webkit" ? webkit : firefox).launch();
});
after(async () => {
  await browser?.close();
  await worker.dispose();
});

// Fail on unexpected requests, including GETs carrying key history in a
// query string. Fonts are blocked, even when the normal stylesheet is requested.
function allowed(request, path, allowEnduranceView) {
  const url = new URL(request.url());
  const get = request.method() === "GET" && request.postData() === null;
  if (url.origin !== origin) return get && url.href === fontSheet;
  if (url.search || url.hash) return false;
  if (get) {
    if (request.isNavigationRequest()) return [path, "/training", "/demo", "/open/quantum", "/practice"].includes(url.pathname);
    return assetPaths.has(url.pathname) || readOnly.has(url.pathname);
  }
  if (request.method() !== "POST") return false;
  let body;
  try { body = request.postDataJSON(); } catch { return false; }
  const page = new URL(request.frame().url()).pathname.replace(/\/$/, "") || "/";
  if (url.pathname === "/api/usage") {
    return page === "/practice/endurance" && body?.page === "endurance" &&
      body.event === "view" && Object.keys(body).length === 2 && allowEnduranceView?.();
  }
  if (url.pathname !== "/api/visits") return false;
  if (page === "/open/quantum" ? body?.page !== "quantum"
    : !["/", "/demo"].includes(page) || body?.page !== undefined) return false;
  return body?.event === "view" &&
    ["desktop", "mobile"].includes(body.device) && ["direct", "internal"].includes(body.source) &&
    Object.keys(body).every(key => ["event", "device", "source", "page"].includes(key));
}

async function visit(t, path, { fixed = false, width = 1200, height = 880, touch = false, method = "kana", words, block = false, context, allowEnduranceView, expectedViews = path === "/demo" ? ["/demo"] : undefined } = {}) {
  const page = context ? await context.newPage()
    : await browser.newPage({ locale: "ja-JP", viewport: { width, height }, hasTouch: touch, serviceWorkers: "block" });
  const errors = [], unexpected = [], views = [];
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpected, []);
    if (expectedViews) assert.deepEqual(views, expectedViews);
  });
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (!allowed(request, path, allowEnduranceView)) {
      unexpected.push([request.method(), url.origin, url.pathname, !!url.search, !!request.postData()]);
      return route.abort();
    }
    if (url.origin !== origin) return route.abort();
    if (request.method() === "POST") {
      views.push(new URL(request.frame().url()).pathname.replace(/\/$/, "") || "/");
      // Reply with a visit ID so an unintended start/finish would be visible.
      return route.fulfill({ status: 201, json: { id: "00000000-1111-4222-8333-000000000000" } });
    }
    if (words && url.pathname === "/api/demo/packs") {
      return route.fulfill({ json: { packs: [{ id: daily, title: "日常", words }] } });
    }
    return route.continue();
  });
  if (fixed) await page.clock.install();
  const seed = await page.addInitScript(({ methodKey, method }) => {
    if (method && !sessionStorage.getItem(methodKey)) sessionStorage.setItem(methodKey, method);
  }, { methodKey, method });
  await page.addInitScript(({ methodKey, fixed, block }) => {
    Math.random = () => 0.9999999;
    localStorage.setItem("dakenbu_sound_enabled", "false");
    if (block) {
      for (const action of ["getItem", "setItem", "removeItem"]) {
        const original = Storage.prototype[action];
        Storage.prototype[action] = function (key, ...args) {
          if (key === methodKey) throw new DOMException("Storage blocked", "SecurityError");
          return original.call(this, key, ...args);
        };
      }
    }
    if (fixed) {
      window.testTime = 100;
      performance.now = () => window.testTime;
    }
  }, { methodKey, fixed, block });
  await page.goto(origin + path);
  await seed.dispose();
  return page;
}

async function advance(page, ms) {
  await page.evaluate(delta => { window.testTime += delta; }, ms);
  await page.clock.fastForward(ms);
}

async function send(page, keys, receiver = board(page)) {
  return receiver.evaluate((target, keys) => keys.map(key => {
    const init = typeof key === "string" ? { code: key.replace(/^\+/, ""), shiftKey: key.startsWith("+") } : key;
    const event = new KeyboardEvent("keydown", { key: "?", bubbles: true, cancelable: true, ...init });
    Object.defineProperty(event, "timeStamp", { value: init.at ?? performance.now() });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }), keys);
}

async function selected(page, name = kana) {
  await button(page, name).and(page.locator('[role="group"][aria-label="入力方式"] button[aria-pressed=true]')).waitFor();
  assert.equal(await button(page, name).getAttribute("aria-pressed"), "true");
}

// Install after preparing the tab, so only the application's accesses count.
function recordMethodAccess(key) {
  window.methodAccesses = [];
  for (const action of ["getItem", "setItem", "removeItem"]) {
    const original = Storage.prototype[action];
    Storage.prototype[action] = function (name, ...args) {
      if (name === key) window.methodAccesses.push((this === sessionStorage ? "tab." : "shared.") + action);
      return original.call(this, name, ...args);
    };
  }
}
const methodAccesses = page => page.evaluate(() => window.methodAccesses);

async function focused(page) {
  assert.ok(await board(page).evaluate(element => document.activeElement === element));
  assert.equal(await page.locator(".practice-method, .keyboard-toggle, .reopen-keyboard").count(), 0);
}

async function countdown(page) {
  const input = await page.locator(".prompt input").elementHandle();
  await start(page);
  const target = await board(page).elementHandle();
  for (const seconds of [3, 2, 1]) {
    await page.locator(".start-countdown").filter({ hasText: "開始まで" + seconds + "秒" }).waitFor();
    await focused(page);
    assert.equal(await page.locator(prompts).count(), 0);
    assert.ok(!/おはよう|お疲れ|お（6）/.test(await page.locator("main").innerHTML()));
    assert.deepEqual(await send(page, ["Slash", "+Digit7", "Space"]), [true, true, true]);
    await advance(page, 1000);
  }
  await page.locator(".prompt-cursor").waitFor();
  assert.ok(await target.evaluate(el => el.isConnected && el === document.activeElement));
  assert.ok(await input.evaluate(el => el.isConnected && el.disabled));
  assert.equal(await page.locator(".prompt-done").innerText(), "");
  assert.equal(await preview(page).textContent(), "おはようこ゛さ゛います");
  await send(page, [{ code: "Digit6", at: 3099 }, { code: "Digit6", repeat: true }]);
  assert.equal(await page.locator(".prompt-done").innerText(), "");
}

const greeting = ["Digit6", "KeyF", "Digit9", "Digit4", "KeyB", "BracketLeft", "KeyX", "BracketLeft", "KeyE", "KeyJ", "KeyR"];
const shareText = async page => new URL(await page.locator('a[href*="x.com/intent/tweet"]').getAttribute("href")).searchParams.get("text");

test("トップの選択を再読み込み、デモ、個人の基礎練習、公開コースで復元する", async t => {
  const page = await visit(t, "/", { method: null });
  await selected(page, roman);
  await button(page, kana).focus();
  await page.keyboard.press("Space");
  await selected(page);
  assert.equal(await board(page).count(), 0);
  await page.reload();
  await selected(page);
  await page.goto(origin + "/training");
  await selected(page);
  await page.addInitScript(recordMethodAccess, methodKey);
  await page.goto(origin + "/open/quantum");
  await page.locator(".exercise-start").waitFor();
  await selected(page);
  assert.equal(await page.locator(".prompt input").isEnabled(), false);
  assert.deepEqual(await methodAccesses(page), ["tab.getItem"]);
  await page.goto(origin + "/demo");
  await selected(page);
  await button(page, "お題を選ぶ").click();
  const guide = await page.locator("#demo-options .font-mono").innerText();
  assert.equal(guide, "おはようこ゛さ゛います");
  await page.locator(".home-try").click();
  await focused(page);
  assert.equal(await board(page).locator(".tracking-wider").innerText(), guide);
  await page.keyboard.press("Space");
  await page.keyboard.press("Shift+Space");
  await page.locator(".demo-hint").waitFor();
  // The browser may request a favicon well after the initial navigation.
  assert.ok(await page.evaluate(async () => (await fetch("/favicon.png", { cache: "no-store" })).ok));
  await page.keyboard.press("6");
  await page.locator(".demo-hint").waitFor({ state: "detached" });
  assert.equal(await page.locator(".demo-prompt .tracking-wider span").first().innerText(), "お");
  await button(page, "練習設定").click();
  await page.keyboard.press("f");
  await button(page, "完了").click();
  await focused(page);
  assert.equal(await page.locator(".demo-prompt .tracking-wider span").first().innerText(), "お");
  await page.keyboard.press("f");
  assert.equal(await page.locator(".demo-prompt .tracking-wider span").first().innerText(), "おは");
  const esc = page.locator(".demo-head kbd").filter({ hasText: "Esc" });
  await page.locator(".demo-head .practice-tools button[aria-pressed]").focus();
  await page.keyboard.press("Escape");
  assert.ok(await esc.isHidden());
  assert.match(await board(page).innerText(), /練習盤をクリック/);
  await board(page).focus();
  assert.ok(await esc.isVisible());
  await page.keyboard.press("Escape");
  await selected(page);
  await button(page, roman).click();
  await page.goto(origin + "/practice");
  await selected(page, roman);
});

test("デモの初打、IME、Shift、JIS固有の位置、周回予告、終了と再挑戦", async t => {
  const words = [{ id: "1", display: "学校", reading: "がっこう" },
    { id: "2", display: "ろーむ、。", reading: "ろーむ、。" }];
  const page = await visit(t, "/demo", { fixed: true, words });
  await page.locator(".home-try").click();
  await focused(page);
  const next = page.locator(".demo-stage > div:last-child span");
  const done = page.locator(".tracking-wider span").first();
  await board(page).dispatchEvent("compositionstart");
  await board(page).getByRole("status").filter({ hasText: "IMEをオフにしてください" }).waitFor();
  assert.doesNotMatch(await page.locator(".demo-head").innerText(), /半角英数/);
  await send(page, ["KeyT", { code: "Escape", key: "Escape" }]);
  await board(page).dispatchEvent("compositionend");
  await send(page, ["Space", "+Space", { code: "KeyT", repeat: true }, { code: "KeyT", ctrlKey: true }]);
  await advance(page, 61000);
  assert.ok(await page.locator(".demo-hint").isVisible());
  await send(page, ["+KeyT", "KeyT", "BracketRight"]);
  assert.equal(await done.innerText(), "か");
  assert.match(await board(page).innerText(), /濁点/);
  await send(page, ["Numpad1"]);
  assert.match(await board(page).innerText(), /このキーは使えません/);
  assert.match(await board(page).innerText(), /濁点/);
  await send(page, ["BracketLeft"]);
  assert.doesNotMatch(await board(page).innerText(), /このキーは使えません/);
  assert.match(await board(page).innerText(), /Shift ＋ つ（Z）/);
  assert.equal(await next.innerText(), "ろーむ、。");
  await send(page, ["+KeyZ", "KeyB", "Digit4"]);
  assert.equal(await board(page).locator("div").first().innerText(), "ろーむ、。");
  assert.equal(await next.innerText(), "学校");
  await send(page, ["IntlRo", "IntlYen", "Backslash", "+Comma", "+Period", "KeyT"]);
  assert.equal(await done.innerText(), "か");
  await advance(page, 60000);
  const result = page.getByRole("region", { name: "腕試しの記録票" });
  await result.waitFor();
  assert.match(await result.innerText(), /かな入力（JIS）/);
  assert.match(await result.innerText(), /60秒で2問/);
  assert.match(await result.innerText(), /11\s*\/\s*2/);
  await page.getByRole("button", { name: /もう一度打つ/ }).click();
  await focused(page);
  assert.equal(await done.textContent(), "");
  assert.match(await board(page).innerText(), /次のキー　か（T）/);
  await restoreMethod(page, "roman");
  await send(page, ["KeyT"]);
  assert.equal(await done.textContent(), "か");
  await page.keyboard.press("Escape");
  await selected(page, roman);
});

test("長文は開始時と次の予告を守り、最後まで打てば方式付きの記録票に切り替わる", async t => {
  const { segments } = JSON.parse(readFileSync("data/practice/" + manuscript, "utf8"));
  const pack = prepareKanaPack(segments);
  assert.ok(pack.ok);
  const page = await visit(t, passage, { fixed: true });
  await selected(page);
  const first = await preview(page).textContent();
  await start(page);
  await focused(page);
  assert.equal(await preview(page).textContent(), first);
  await send(page, pack.prompts[0].createEngine().getDisplayState().remaining.map(key => ({ code: key.code, shiftKey: key.shift })));
  await send(page, [{ code: "Escape", key: "Escape" }]);
  await button(page, "続ける").click();
  await focused(page);
  await button(page, "中断").click();
  await button(page, "中断する").click();
  await selected(page);
  await start(page);
  const keys = pack.prompts.map(prompt => prompt.createEngine().getDisplayState().remaining
    .map(key => (key.shift ? "+" : "") + key.code));
  for (const [i, section] of segments.entries()) {
    assert.equal(await page.locator(".prompt-japanese").innerText(), section.display);
    if (i + 1 < segments.length) assert.equal(await page.locator(".next-prompt").textContent(), "次" + segments[i + 1].display);
    await page.evaluate(() => { window.testTime += 1000; });
    await send(page, keys[i]);
  }
  await page.getByRole("heading", { name: "最後まで打ちました" }).waitFor();
  const result = page.locator("section[role=status]");
  assert.match(await result.innerText(), /かな入力（JIS）/);
  assert.match(await result.innerText(), /100%/);
  assert.equal(await result.locator("dd").nth(1).textContent(), keys.flat().length + "/0");
  assert.ok((await shareText(page)).includes(kana));
  await button(page, "もう一度打つ").click();
  await selected(page);
  assert.equal(await preview(page).textContent(), first);
});

test("3分完走後に方式別の前回記録、打ち直し、再挑戦を確認する", async t => {
  let returningToRoman = false;
  const page = await visit(t, "/practice/endurance", { fixed: true, width: 390, allowEnduranceView: () => returningToRoman });
  await selected(page);
  await page.evaluate(() => {
    localStorage.setItem("dakenbu_endurance_v1", JSON.stringify({
      records: { "3:all": Array(3).fill({ correct: 123, misses: 0 }) },
    }));
  });
  await button(page, "3分").click();
  await countdown(page);
  const next = await page.locator(".next-prompt").textContent();
  await send(page, [...greeting.slice(0, 5), "BracketRight", ...greeting.slice(5, 7), "BracketRight", ...greeting.slice(7)]);
  assert.equal("次" + await page.locator(".prompt-japanese").innerText(), next);
  await holdRecordLock(page);
  await advance(page, 180000);
  const result = page.locator(".endurance-result");
  await result.getByText("記録を保存しています。").waitFor();
  assert.match(await result.innerText(), /3分完走/);
  assert.ok((await result.innerText()).includes(kana));
  assert.ok(!(await result.innerText()).includes("前回比"));
  assert.ok((await shareText(page)).includes(kana));
  await page.evaluate(() => window.releaseLock());
  await result.getByText("記録を保存しています。").waitFor({ state: "hidden" });
  assert.doesNotMatch(await result.innerText(), /前回比/);
  const { records, kanaRecords, history } = await page.evaluate(() => ({
    records: JSON.parse(localStorage.getItem("dakenbu_endurance_v1")).records,
    kanaRecords: JSON.parse(localStorage.getItem("dakenbu_endurance_jis_kana_v1")).records,
    history: JSON.parse(localStorage.getItem("dakenbu_weakness_jis_kana_v1")).runs,
  }));
  assert.deepEqual(kanaRecords["3:all"][0], { correct: 11, misses: 2 });
  assert.equal(records["3:all"][0].correct, 123);
  assert.deepEqual(history[0]["KeyB/BracketLeft"].firstMiss, { BracketRight: 1 });
  await button(page, "もう一度").click();
  await selected(page);
  await start(page);
  await advance(page, 3000);
  await send(page, ["Digit6"]);
  await advance(page, 180000);
  await result.getByText(/前回比 −10打/).first().waitFor();
  await restoreMethod(page, "roman", { trace: true });
  assert.deepEqual(await methodAccesses(page), []);
  assert.ok((await shareText(page)).includes(kana));
  returningToRoman = true;
  await button(page, "もう一度").click();
  await selected(page, roman);
  assert.deepEqual(await methodAccesses(page), ["tab.getItem"]);
  assert.ok(await page.locator(".exercise-start").isVisible());
  assert.equal(await page.locator(".start-countdown").count(), 0);
});

test("延長戦で15正打後に元の締切を越えて入力し、選択と再挑戦で最長記録を取り違えない", async t => {
  const page = await visit(t, "/practice/overtime", { fixed: true, width: 320 });
  await selected(page);
  await page.evaluate(daily => {
    localStorage.setItem("dakenbu_overtime_v1", JSON.stringify({ pack: daily, best: { [daily]: 82 } }));
  }, daily);
  await page.reload();
  await selected(page);
  assert.equal(await page.locator(".overtime-options small").count(), 0);
  await countdown(page);
  await send(page, [...greeting, "Digit6", "KeyZ", "KeyT", "Semicolon"]);
  assert.match(await page.locator(".overtime-notice").innerText(), /＋2秒/);
  await advance(page, 30000);
  await send(page, ["KeyX"]);
  assert.equal(await page.locator(".prompt-done").innerText(), "おつかれさ");
  await advance(page, 2000);
  await page.locator(".overtime-best").filter({ hasText: "最長 32秒" }).waitFor();
  assert.ok((await shareText(page)).includes(kana));
  const best = await page.evaluate(() => ["dakenbu_overtime_v1", "dakenbu_overtime_jis_kana_v1"]
    .map(key => JSON.parse(localStorage.getItem(key)).best));
  assert.deepEqual(best, [{ [daily]: 82 }, { [daily]: 32 }]);
  await button(page, "もう一度").click();
  await page.locator(".start-countdown").waitFor();
  await focused(page);
  await send(page, [{ code: "Escape", key: "Escape" }]);
  await selected(page);
  assert.match(await page.locator(".overtime-options small").innerText(), /32秒/);
  await button(page, roman).click();
  assert.match(await page.locator(".overtime-options small").innerText(), /1分22秒/);
  assert.ok(await page.locator(".prompt input").isEnabled());
});

test("入力方式を保存できないブラウザでもメニューから長文に選択を引き継ぐ", async t => {
  const page = await visit(t, "/practice", { block: true, method: null });
  await button(page, kana).click();
  const warning = page.locator(".practice-method [role=status]");
  assert.match(await warning.innerText(), /選び直す/);
  assert.equal(await warning.getAttribute("id"), await button(page, kana).getAttribute("aria-describedby"));
  await page.locator('a[href="/practice/long-text"]').click();
  await selected(page);
  const reopen = await toMenu(page, "long-text");
  await selected(page);
  await reopen();
  await page.locator('a[href^="/practice/long-text/"]').first().waitFor();
  assert.match(await warning.innerText(), /選び直す/);
  await page.locator('a[href^="/practice/long-text/"]').first().click();
  await selected(page);
  await start(page);
  await focused(page);
});

test("入力方式を保存できなくても百人一首と打鍵かるたを開くだけではかな入力を変更しない", async t => {
  const page = await visit(t, "/practice", { block: true, method: null });
  await button(page, kana).click();
  await page.locator('main a[href="/practice/hyakunin-isshu"]').click();
  await button(page, "一人練習　開く").click();
  await selected(page);
  assert.equal(await page.locator(".ogura-menu li button").count(), 10);
  assert.equal(await page.locator(".ogura-menu li button:disabled").count(), 0);
  assert.match(await page.locator(".practice-method [role=status]").innerText(), /選び直す/);
  await page.locator('main a[href="/karuta"]').click();
  await selected(page);
  assert.ok(await button(page, "試合を作る").isDisabled());
  assert.ok(await button(page, "参加する").isDisabled());
  assert.ok(await page.getByLabel("一時コード").isDisabled());
  await page.locator('main a[href="/practice/hyakunin-isshu"]').click();
  await selected(page);
  const openLibrary = await toMenu(page, "long-text");
  await selected(page);
  await openLibrary();
  await page.locator('main a[href^="/practice/long-text/"]').first().waitFor();
  assert.equal(await page.locator(".classics, .ogura-menu").count(), 0);
});

test("幅320px・文字サイズ2倍でも入力方式を選べ、Escと次のキーを読める", async t => {
  const page = await visit(t, "/demo", { width: 320, touch: true });
  await selected(page);
  const sizes = () => board(page).evaluate(el =>
    [el.firstElementChild, el.children[1], el.querySelector(".tracking-wider"), el.querySelector(".kana-hint")]
      .map(node => parseFloat(getComputedStyle(node).fontSize)));
  await page.locator(".home-try").click();
  await focused(page);
  const normal = await sizes();
  await page.keyboard.press("Escape");
  await selected(page);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  assert.ok(await fits());
  const coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
  if (engine === "chrome") assert.ok(coarse);
  for (const name of [roman, kana]) assert.ok((await button(page, name).boundingBox()).height >= (coarse ? 44 : 40));
  await page.locator(".home-try").click();
  await focused(page);
  assert.deepEqual(await sizes(), normal.map(px => px * 2));
  assert.ok(await fits());
  assert.equal(await page.locator(".demo-head kbd").filter({ hasText: "Esc" }).evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length;
  }), 1);
  const hint = await board(page).locator(".kana-hint").boundingBox();
  assert.ok(hint.y >= 0 && hint.y + hint.height <= page.viewportSize().height);
});

for (const [path, width, height, touch] of [
  [passage, 640, 360, true],
  ["/practice/endurance", 640, 360, true],
  ["/practice/endurance", 1280, 410, false],
  ["/practice/overtime", 760, 450, true],
]) {
  test(`${path} ${width}×${height}で第1問、入力行、次のキー、終了操作が画面に収まる`, async t => {
    const page = await visit(t, path, { fixed: true, width, height, touch });
    await selected(page);
    await page.locator(".exercise-start").evaluate(button => button.focus({ preventScroll: true }));
    await page.keyboard.press("Space");
    await focused(page);
    if (path !== passage) {
      const cue = await page.locator(".start-countdown").boundingBox();
      for (let i = 0; i < 3; i++) await advance(page, 1000);
      const word = await page.locator(".prompt-japanese").boundingBox();
      assert.ok(Math.abs((cue.y + cue.height / 2) - (word.y + word.height / 2)) < 3);
    }
    for (const selector of [".exercise-abort", ".prompt-japanese", ".prompt-guide", ".kana-hint"]) {
      assert.ok(await page.locator(selector).evaluate(el => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight && (el.tagName !== "BUTTON" ||
          el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + 1)));
      }), selector);
    }
  });
}

for (const name of ["endurance", "overtime"]) {
  test(`${name} 幅の変更で入力方式のフォーカスを失わず、Spaceで誤開始しない`, async t => {
    // A build with anonymous counts enabled may count the first Roman view.
    let mayCount = false;
    const page = await visit(t, "/practice/" + name, { allowEnduranceView() {
      const allowed = mayCount;
      mayCount = false;
      return allowed;
    } });
    await selected(page);
    for (const [width, method] of [[530, roman], [1200, kana]]) {
      const target = button(page, method);
      await target.focus();
      const original = await target.elementHandle();
      await page.keyboard.down("Space");
      await page.keyboard.down("Space"); // Repeats on the original button still activate it once.
      await page.setViewportSize({ width, height: 1050 });
      await page.waitForFunction(narrow => {
        const choice = document.querySelector(".practice-method").getBoundingClientRect();
        const tools = document.querySelector(".practice-tools").getBoundingClientRect();
        return narrow ? choice.top >= tools.bottom - 1 : choice.right <= tools.left;
      }, width === 530);
      assert.ok(await original.evaluate(button => button === document.activeElement));
      mayCount = name === "endurance" && method === roman;
      await page.keyboard.up("Space");
      await selected(page, method);
      assert.equal(await board(page).count(), 0);
    }
    const tool = await button(page, "練習設定").elementHandle();
    await tool.focus();
    for (const width of [530, 1200]) {
      await page.setViewportSize({ width, height: 1050 });
      assert.ok(await tool.evaluate(button => button === document.activeElement));
    }
  });
}

test("第2問がかな非対応ならデモの両ボタンと開始キーを止め、方式の選び直しはできる", async t => {
  const words = [{ id: "1", display: "朝", reading: "あさ" }, { id: "2", display: "記号", reading: "①" }];
  const page = await visit(t, "/demo", { words });
  await selected(page);
  await page.getByRole("alert").filter({ hasText: "かな入力で打てません" }).waitFor();
  await button(page, "お題を選ぶ").click();
  for (const selector of [".home-try", "#demo-options .btn-keycap-light"]) {
    assert.ok(await page.locator(selector).isDisabled());
  }
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press("Space");
  await page.keyboard.press("Enter");
  await selected(page);
  assert.equal(await board(page).count(), 0);
  await button(page, roman).click();
  assert.ok(await page.locator(".home-try").isEnabled());
});

const showFromHistory = () => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));

async function restoreMethod(page, method, { trace = false } = {}) {
  await page.evaluate(({ methodKey, method }) => sessionStorage.setItem(methodKey, method), { methodKey, method });
  if (trace) await page.evaluate(recordMethodAccess, methodKey);
  await page.evaluate(showFromHistory);
}

test("履歴から復元したタブでは待機時にだけ選択を読み直す", async t => {
  const page = await visit(t, "/demo");
  await selected(page);
  await restoreMethod(page, "roman");
  await selected(page, roman);
  await button(page, kana).click();
  await page.locator(".home-try").click();
  await focused(page);
  await restoreMethod(page, "roman", { trace: true });
  await focused(page);
  await page.keyboard.press("6");
  assert.equal(await page.locator(".demo-prompt .tracking-wider span").first().innerText(), "お");
  assert.deepEqual(await methodAccesses(page), []);
  await page.keyboard.press("Escape");
  await selected(page, roman);
  assert.deepEqual(await methodAccesses(page), ["tab.getItem"]);
});

// Keep the real lock and delay a write, a deletion or a second tab's save.
async function holdRecordLock(page, { lock = "dakenbu_endurance_v1", blockedKey, operation = "setItem" } = {}) {
  await page.evaluate(({ lock, blockedKey, operation }) => new Promise(resolve => {
    if (blockedKey) {
      const original = Storage.prototype[operation];
      window.allowRecord = () => { Storage.prototype[operation] = original; };
      Storage.prototype[operation] = function (key, ...args) {
        if (key === blockedKey) throw new DOMException("blocked", "SecurityError");
        return original.call(this, key, ...args);
      };
    }
    void navigator.locks.request(lock, () => new Promise(unlock => {
      window.releaseLock = unlock;
      resolve();
    }));
  }), { lock, blockedKey, operation });
}

test("2タブの耐久完走が重なっても両方式の記録が残り、保存待ちの再挑戦を妨げない", async t => {
  const context = await browser.newContext({ locale: "ja-JP", serviceWorkers: "block" });
  await context.addInitScript(() => Object.defineProperty(navigator, "doNotTrack", { value: "1" }));
  const path = "/practice/endurance";
  const kanaPage = await visit(t, path, { fixed: true, context });
  const romanPage = await visit(t, path, { fixed: true, context, method: "roman" });
  t.after(() => context.close());
  await selected(kanaPage);
  await selected(romanPage, roman);
  for (const page of [kanaPage, romanPage]) {
    await page.bringToFront();
    await button(page, "3分").click();
    await start(page);
    await advance(page, 3000);
    await page.locator(".prompt-cursor").waitFor();
  }
  await romanPage.evaluate(() => document.activeElement.blur());
  await send(romanPage, [{ key: "o", code: "KeyO" }], romanPage.locator("body"));
  await kanaPage.bringToFront();
  await board(kanaPage).focus();
  await send(kanaPage, ["Digit6", "KeyF"]);
  await holdRecordLock(kanaPage);
  for (const page of [romanPage, kanaPage]) {
    await advance(page, 180000);
    await page.getByText("記録を保存しています。").waitFor();
  }
  await button(kanaPage, "もう一度").click();
  await selected(kanaPage);
  await start(kanaPage);
  await kanaPage.evaluate(() => window.releaseLock());
  await kanaPage.waitForFunction(() => localStorage.getItem("dakenbu_weakness_jis_kana_v1"));
  const counts = await kanaPage.evaluate(() => ["dakenbu_endurance_v1", "dakenbu_endurance_jis_kana_v1"]
    .map(key => JSON.parse(localStorage.getItem(key)).records["3:all"][0]));
  assert.deepEqual(counts, [{ correct: 1, misses: 0 }, { correct: 2, misses: 0 }]);
  await advance(kanaPage, 3000);
  await focused(kanaPage);
  assert.equal(await kanaPage.locator(".endurance-result").count(), 0);
});

test("再挑戦の待機中に保存に失敗したら知らせ、設定とIMEを挟んだ間隔は残さない", t => lateSave(t, false));
test("次の回の進行中に前回の保存が失敗しても練習を続けられ、待機画面で失敗を知らせる", t => lateSave(t, true));

async function toMenu(page, name) {
  await page.getByRole("navigation", { name: "現在の位置" }).getByText("自主練").click();
  const link = page.locator('a[href="/practice/' + name + '"]');
  await link.waitFor();
  return async () => { await link.click(); await selected(page); };
}

for (const when of ["メニューを表示中", "練習画面へ戻った後"]) {
  test(when + "に完走記録の保存に失敗したら次の待機画面で一度知らせる", t => lateSave(t, false, when));
}

async function lateSave(t, started, when) {
  const page = await visit(t, "/practice/endurance", { fixed: true });
  await selected(page);
  await button(page, "3分").click();
  await countdown(page);
  await send(page, ["Digit6"]);
  await button(page, "練習設定").click();
  await button(page, "完了").click();
  await focused(page);
  await advance(page, 150);
  await send(page, ["KeyF"]);
  await board(page).dispatchEvent("compositionstart");
  await board(page).dispatchEvent("compositionend");
  await advance(page, 150);
  await send(page, ["Digit9"]);
  await advance(page, 150);
  await send(page, ["Digit4", "KeyB"]);
  await advance(page, 100);
  await send(page, ["Numpad1"]);
  await advance(page, 100);
  await send(page, ["BracketLeft"]);
  await advance(page, 100);
  await send(page, ["KeyX"]);
  await holdRecordLock(page, { blockedKey: "dakenbu_endurance_jis_kana_v1" });
  await advance(page, 180000);
  await page.getByText("記録を保存しています。").waitFor();
  await button(page, "もう一度").click();
  const back = when && await toMenu(page, "endurance");
  if (when === "練習画面へ戻った後") await back();
  if (started) {
    await start(page);
    await advance(page, 3000);
    await focused(page);
  }
  await page.evaluate(() => window.releaseLock());
  await page.waitForFunction(() => localStorage.getItem("dakenbu_weakness_jis_kana_v1"));
  const run = await page.evaluate(() => JSON.parse(localStorage.getItem("dakenbu_weakness_jis_kana_v1")).runs[0]);
  assert.equal(run["Digit6/KeyF"].timing, undefined);
  assert.equal(run["KeyF/Digit9"].timing, undefined);
  assert.ok(run["Digit9/Digit4"].timing);
  assert.deepEqual(run["KeyB/BracketLeft"], { count: 1, firstMiss: {} });
  assert.deepEqual(run["BracketLeft/KeyX"].timing.plain, { 100: 1 });
  if (started) {
    await focused(page);
    await page.keyboard.press("Escape");
    await button(page, "もう一度").click();
  }
  if (when === "メニューを表示中") await back();
  const warning = page.getByText("前の練習の記録をすべて保存できませんでした。");
  await warning.waitFor();
  assert.equal(await page.locator(".endurance-result").count(), 0);
  await selected(page);
  if (when) {
    await (await toMenu(page, "endurance"))();
    assert.equal(await warning.count(), 0);
  }
}

test("長文の中断確認を閉じた直後に移したフォーカスを奪わない", async t => {
  const page = await visit(t, passage);
  await selected(page);
  await start(page);
  const { segments } = JSON.parse(readFileSync("data/practice/" + manuscript, "utf8"));
  const pack = prepareKanaPack(segments);
  assert.ok(pack.ok);
  await send(page, pack.prompts[0].createEngine().getDisplayState().remaining.map(k => ({ code: k.code, shiftKey: k.shift })));
  await button(page, "中断").click();
  const sound = page.locator(".practice-tools button[aria-pressed]");
  const before = await sound.getAttribute("aria-pressed");
  await button(page, "続ける").evaluate(button => new Promise(resolve => {
    button.closest("dialog").addEventListener("close", () => resolve(), { once: true });
    button.click();
    document.querySelector(".practice-tools button[aria-pressed]").focus();
  }));
  assert.ok(await sound.evaluate(el => el === document.activeElement));
  await page.keyboard.press("Space");
  assert.notEqual(await sound.getAttribute("aria-pressed"), before);
  await board(page).focus();
  await page.keyboard.down("Escape");
  await button(page, "続ける").waitFor();
  await page.keyboard.down("Escape");
  await page.keyboard.up("Escape");
  assert.ok(await button(page, "続ける").isVisible());
  await page.keyboard.press("Escape");
  await focused(page);
});

test("履歴復帰時にタブの記録がなければ、別のタブの既定を取り込まず画面の方式で始める", async t => {
  const page = await visit(t, "/demo");
  await selected(page);
  await page.evaluate(key => {
    localStorage.setItem(key, "roman");
    sessionStorage.removeItem(key);
  }, methodKey);
  await page.evaluate(recordMethodAccess, methodKey);
  await page.evaluate(key => {
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: "roman", storageArea: localStorage }));
    window.dispatchEvent(new Event("focus"));
  }, methodKey);
  await selected(page);
  assert.deepEqual(await methodAccesses(page), []);
  await page.evaluate(showFromHistory);
  assert.deepEqual(await methodAccesses(page), ["tab.getItem"]);
  await selected(page);
  assert.equal(await page.locator(".practice-method [role=status]").innerText(), "");
  await page.locator(".home-try").click();
  await focused(page);
});

for (const key of ["Enter", "Space"]) {
  test(key + " の長押しを別の方式ボタンに引き継がず、押し直したときだけ既定を変える", async t => {
    const page = await visit(t, "/demo");
    const saved = () => page.evaluate(key => [sessionStorage.getItem(key), localStorage.getItem(key)], methodKey);
    await selected(page);
    await button(page, kana).click();
    await button(page, kana).focus();
    await page.keyboard.down(key);
    assert.deepEqual(await saved(), ["kana", "kana"]);
    // Move focus directly because WebKit's Tab policy can skip buttons.
    await button(page, roman).focus();
    await page.keyboard.down(key);
    await page.keyboard.up(key);
    assert.equal(await button(page, kana).getAttribute("aria-pressed"), "true");
    assert.deepEqual(await saved(), ["kana", "kana"]);
    await page.keyboard.press(key);
    await selected(page, roman);
    assert.deepEqual(await saved(), ["roman", "roman"]);
  });

  for (const [name, option] of [["endurance", "3分"], ["overtime", "論文・レポート"]]) {
    test(name + " 方式ボタンの" + key + "の長押しで記録の説明を開かない", async t => {
      const page = await visit(t, "/practice/" + name);
      await selected(page);
      const target = page.locator("summary").filter({ hasText: "このブラウザに保存する記録" });
      const open = () => target.evaluate(el => el.parentElement.open);
      await button(page, kana).focus();
      await page.keyboard.down(key);
      await target.focus();
      await page.keyboard.down(key);
      await page.keyboard.up(key);
      assert.equal(await open(), false);
      await page.keyboard.press(key);
      assert.equal(await open(), true);
    });

    test(name + " 方式ボタンの" + key + "の長押しで練習条件を変更しない", async t => {
      const page = await visit(t, "/practice/" + name);
      await selected(page);
      const target = button(page, option);
      await button(page, kana).focus();
      await page.keyboard.down(key);
      await target.focus();
      await page.keyboard.down(key);
      await page.keyboard.up(key);
      assert.equal(await target.getAttribute("aria-pressed"), "false");
      await page.keyboard.press(key);
      assert.equal(await target.getAttribute("aria-pressed"), "true");
    });
  }

  for (const [path, selector] of [["/demo", ".home-try"], ["/practice/endurance", ".exercise-start"]]) {
    test(path + " 方式ボタンの" + key + "の長押しを開始ボタンへ持ち越さない", async t => {
      const page = await visit(t, path);
      await selected(page);
      await button(page, kana).focus();
      await page.keyboard.down(key);
      await page.locator(selector).focus();
      await page.keyboard.down(key);
      await page.keyboard.up(key);
      assert.equal(await board(page).count(), 0);
      await page.keyboard.press(key);
      await focused(page);
    });
  }
}

test("かなの最長だけ読めない場合も通知し、ローマ字の記録は表示する", async t => {
  const page = await visit(t, "/practice/overtime");
  await selected(page);
  await page.evaluate(daily => {
    localStorage.setItem("dakenbu_overtime_v1", JSON.stringify({ pack: daily, best: { [daily]: 82 } }));
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === "dakenbu_overtime_jis_kana_v1") throw new DOMException("blocked", "SecurityError");
      return read.call(this, key);
    };
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  }, daily);
  const warning = page.locator("#overtime-record").filter({ hasText: /記録を読み込めません/ });
  await warning.waitFor();
  await button(page, roman).click();
  await selected(page, roman);
  await page.locator("fieldset").first().filter({ hasText: /最長 1分22秒/ }).waitFor();
  assert.equal(await warning.count(), 0);
});

test("条件変更の直後に開始しても、遅れて失敗した条件の保存を待機時に知らせる", async t => {
  const page = await visit(t, "/practice/endurance", { fixed: true });
  await selected(page);
  await holdRecordLock(page, { blockedKey: "dakenbu_endurance_v1" });
  await button(page, "3分").click();
  await start(page);
  await page.evaluate(() => window.releaseLock());
  await focused(page);
  await page.keyboard.press("Escape");
  await page.getByText(/条件を保存できません/).waitFor();
  assert.equal(await button(page, "3分").getAttribute("aria-pressed"), "true");
});

for (const remove of [false, true]) {
  test("デモで両方に保存できず古い値の削除に" + (remove ? "成功" : "失敗") + "しても、選んだ方式で打てる", async t => {
    const page = await visit(t, "/demo", { method: "roman" });
    await selected(page, roman);
    await button(page, roman).click();
    await page.evaluate(({ key, remove }) => {
      for (const op of remove ? ["setItem"] : ["setItem", "removeItem"]) {
        const original = Storage.prototype[op];
        Storage.prototype[op] = function (name, ...args) {
          if (key === name && !window.recovered) throw new DOMException("blocked", "SecurityError");
          return original.call(this, name, ...args);
        };
      }
    }, { key: methodKey, remove });
    await button(page, kana).click();
    await selected(page);
    const notice = page.locator(".practice-method [role=status]");
    assert.match(await notice.innerText(), /選び直す/);
    await page.locator(".home-try").click();
    await focused(page);
    await page.keyboard.press("6");
    assert.equal(await page.locator(".demo-prompt .tracking-wider span").first().innerText(), "お");
    await page.keyboard.press("Escape");
    await selected(page);
    await page.evaluate(() => {
      window.recovered = true;
      window.dispatchEvent(new Event("focus"));
    });
    await selected(page);
    assert.match(await notice.innerText(), /選び直す/);
    const saved = () => page.evaluate(k => [sessionStorage.getItem(k), localStorage.getItem(k)], methodKey);
    assert.deepEqual(await saved(), [remove ? null : "roman", "roman"]);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await selected(page, remove ? kana : roman);
    await button(page, kana).click();
    assert.equal(await notice.innerText(), "");
    assert.deepEqual(await saved(), ["kana", "kana"]);
  });
}

test("表示後に両方の保存先で全キーの読み書きと削除が禁止されても、選び直して打鍵・中断できる", async t => {
  const page = await visit(t, "/demo", { method: "roman" });
  await selected(page, roman);
  await page.evaluate(() => {
    for (const action of ["getItem", "setItem", "removeItem"]) {
      Storage.prototype[action] = () => { throw new DOMException("blocked", "SecurityError"); };
    }
  });
  await button(page, kana).click();
  await selected(page);
  const notice = page.locator(".practice-method [role=status]");
  assert.match(await notice.innerText(), /選び直す/);
  await page.locator(".home-try").click();
  await focused(page);
  await page.keyboard.press("6");
  assert.equal(await page.locator(".demo-prompt .tracking-wider span").first().innerText(), "お");
  await page.keyboard.press("Escape");
  await selected(page);
  assert.match(await notice.innerText(), /選び直す/);
});

test("入力方式を読み書きできなくても、腕試しを完走して同じ方式で再挑戦できる", async t => {
  const page = await visit(t, "/demo", { block: true, method: null, fixed: true });
  await selected(page, roman);
  await button(page, kana).click();
  await page.locator(".home-try").click();
  await focused(page);
  await send(page, ["Digit6"]);
  await advance(page, 60000);
  const result = page.getByRole("region", { name: "腕試しの記録票" });
  await result.getByText(/選び直す必要がある/).waitFor();
  await selected(page);
  await result.getByRole("button", { name: /もう一度打つ/ }).click();
  await focused(page);
  await send(page, ["Digit6"]);
  assert.equal(await page.locator(".demo-prompt .tracking-wider span").first().innerText(), "お");
});

test("デモの記録票から再挑戦するときは履歴から戻ったタブの方式を使う", async t => {
  const page = await visit(t, "/demo", { fixed: true });
  await selected(page);
  await page.locator(".home-try").click();
  await focused(page);
  await send(page, ["Digit6"]);
  await advance(page, 60000);
  const result = page.getByRole("region", { name: "腕試しの記録票" });
  await result.waitFor();
  await restoreMethod(page, "roman");
  await result.getByText("次は英字・ローマ字で打ちます。").waitFor();
  assert.ok((await result.innerText()).includes(kana));
  await page.getByRole("button", { name: /もう一度打つ/ }).click();
  await page.locator(".demo-prompt").waitFor();
  assert.equal(await board(page).count(), 0);
  assert.match(await page.locator(".demo-prompt .tracking-wider").innerText(), /^ohay/);
});

test("延長戦で共通の問題集だけ読めなければ、その旨を伝えてかなの最長を表示する", async t => {
  const page = await visit(t, "/practice/overtime");
  await selected(page);
  await page.addInitScript(daily => {
    localStorage.setItem("dakenbu_overtime_v1", JSON.stringify({ pack: "preset-ja-academic" }));
    localStorage.setItem("dakenbu_overtime_jis_kana_v1", JSON.stringify({ best: { [daily]: 82 } }));
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === "dakenbu_overtime_v1") throw new DOMException("blocked", "SecurityError");
      return read.call(this, key);
    };
  }, daily);
  await page.reload();
  await selected(page);
  assert.match(await page.locator("fieldset").first().innerText(), /最長 1分22秒/);
  assert.match(await page.locator("#overtime-record").innerText(), /問題集の選択を読み込めません/);
});

test("耐久の集計の消去が記録票を表示してから失敗しても再挑戦時に知らせる", async t => {
  const page = await visit(t, "/practice/endurance", { fixed: true });
  await selected(page);
  await holdRecordLock(page, { blockedKey: "dakenbu_weakness_jis_kana_v1", operation: "removeItem" });
  await page.locator(".endurance-records summary").click();
  page.once("dialog", dialog => dialog.accept());
  await button(page, "キー別の集計を消す").click();
  await page.getByText("記録を消しています。").waitFor();
  await start(page);
  await advance(page, 3000);
  await focused(page);
  assert.equal(await page.locator(".endurance-records").isVisible(), false);
  await page.keyboard.press("Escape");
  await page.locator(".endurance-result").waitFor();
  await page.evaluate(() => window.releaseLock());
  await button(page, "もう一度").click();
  await selected(page);
  await page.getByText("英字・ローマ字のキー別の集計を消しました。かな入力のキー別の集計は消せませんでした。").waitFor();
});

for (const path of ["/demo", passage, "/practice/endurance", "/practice/overtime"]) {
  test(path + " 文字サイズ2倍で方式と次のキーも拡大し、横にはみ出さない", async t => {
    const page = await visit(t, path, { fixed: true, width: path === "/demo" ? 1200 : 320 });
    await selected(page);
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    const fits = el => {
      const r = el.getBoundingClientRect();
      return [parseFloat(getComputedStyle(el).fontSize), r.left >= 0 && r.right <= innerWidth];
    };
    for (const name of [roman, kana]) assert.deepEqual(await button(page, name).evaluate(fits), [26, true]);
    await page.locator(path === "/demo" ? ".home-try" : ".exercise-start").click();
    if (path !== "/demo" && path !== passage) await advance(page, 3000);
    await focused(page);
    const hint = board(page).locator(".kana-hint");
    assert.ok(await hint.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      return bounds.top >= 0 && bounds.bottom <= innerHeight;
    }), "開始直後のキー案内");
    assert.deepEqual(await hint.evaluate(fits), [28, true]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  });
}

test("カウント中に履歴から戻っても延長戦の判定・記録票・共有文を保ち、次の方式だけ変える", async t => {
  const page = await visit(t, "/practice/overtime", { fixed: true });
  await selected(page);
  await start(page);
  await page.locator(".start-countdown").waitFor();
  await restoreMethod(page, "roman", { trace: true });
  await focused(page);
  assert.deepEqual(await methodAccesses(page), []);
  await advance(page, 3000);
  await send(page, [...greeting, "Digit6", "KeyZ", "KeyT", "Semicolon"]);
  assert.match(await page.locator(".overtime-notice").innerText(), /＋2秒/);
  assert.deepEqual(await methodAccesses(page), []);
  await advance(page, 32000);
  const result = page.locator(".overtime-result");
  await result.waitFor();
  await result.getByText("次は英字・ローマ字で打ちます。").waitFor();
  assert.deepEqual(await methodAccesses(page), ["tab.getItem"]);
  assert.ok((await result.innerText()).includes(kana));
  assert.ok((await shareText(page)).includes(kana));
  await result.locator(".overtime-best").filter({ hasText: "最長 32秒" }).waitFor();
  const best = await page.evaluate(() => JSON.parse(localStorage.getItem("dakenbu_overtime_jis_kana_v1"))?.best);
  assert.deepEqual(best, { [daily]: 32 });
  await restoreMethod(page, "kana");
  assert.equal(await result.getByText(/次は英字/).count(), 0);
  await restoreMethod(page, "roman");
  await result.getByText("次は英字・ローマ字で打ちます。").waitFor();
  await button(page, "もう一度").click();
  await page.locator(".start-countdown").waitFor();
  assert.equal(await board(page).count(), 0);
  await page.keyboard.press("Escape");
  await selected(page, roman);
});

for (const [name, label, done] of [
  ["endurance", "キー別の集計を消す", "キー別の集計を消しました。"],
  ["overtime", "延長戦の記録を消す", "延長戦の記録を消しました。"],
]) {
  test(name + " 消去が終わるまで二重操作を防ぎ、消去後のSpaceで練習を始めない", async t => {
    const page = await visit(t, "/practice/" + name, { height: 1250 });
    await selected(page);
    await holdRecordLock(page, { lock: "dakenbu_" + name + "_v1" });
    await page.locator("details summary").filter({ hasText: "このブラウザに保存する記録" }).click();
    let dialogs = 0;
    page.on("dialog", dialog => ++dialogs === 1 ? dialog.accept() : dialog.dismiss());
    const target = button(page, label);
    await target.focus();
    await page.keyboard.press("Enter");
    await page.locator('button[aria-disabled="true"]').filter({ hasText: label }).waitFor();
    assert.ok(await target.evaluate(el => el === document.activeElement));
    await page.keyboard.press("Space");
    assert.equal(dialogs, 1);
    await page.evaluate(() => window.releaseLock());
    await page.getByText(done).waitFor();
    assert.ok(await target.evaluate(el => el === document.activeElement));
    await page.keyboard.press("Space");
    assert.equal(dialogs, 2);
    assert.equal(await board(page).count(), 0);
  });
}

test("デモの開始から押し続けたEnterでは、終了ボタンに移っても中止しない", async t => {
  const page = await visit(t, "/demo");
  await selected(page);
  await page.locator(".home-try").focus();
  await page.keyboard.down("Enter");
  await focused(page);
  await page.locator(".demo-head button:has(kbd)").focus();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  assert.equal(await board(page).count(), 1);
  await page.keyboard.press("Enter");
  await selected(page);
});

async function eraseEndurance(page) {
  await page.locator(".endurance-records summary").click();
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: /練習条件・完走記録.*を消す/ }).click();
}

async function timeNotice(page, change = false) {
  await button(page, "練習設定").click();
  const toggle = page.getByRole("switch", { name: "残り時間のお知らせ" });
  if (change) await toggle.click();
  const checked = await toggle.getAttribute("aria-checked");
  await button(page, "完了").click();
  return checked;
}

for (const when of ["取り消す前", "取り消した後"]) {
  test("耐久のカウントを" + when + "に消去が終わっても待機に戻った時点で条件を反映する", async t => {
    const page = await visit(t, "/practice/endurance", { fixed: true });
    await selected(page);
    await button(page, "3分").click();
    assert.equal(await timeNotice(page, true), "true");
    await holdRecordLock(page);
    await eraseEndurance(page);
    await start(page);
    const release = async () => {
      await page.evaluate(() => window.releaseLock());
      await page.getByText(/練習条件・完走記録.*消しました/).waitFor({ state: "attached" });
    };
    if (when === "取り消す前") {
      await release();
      await focused(page);
      assert.equal(await page.locator(".exercise-track").getAttribute("aria-valuemax"), "180");
    }
    await page.keyboard.press("Escape");
    await selected(page);
    if (when === "取り消した後") await release();
    assert.equal(await button(page, "5分").getAttribute("aria-pressed"), "true");
    assert.equal(await timeNotice(page), "false");
  });
}

test("耐久の消去待ち中に選び直した条件とお知らせは再読み込みしても残る", async t => {
  const page = await visit(t, "/practice/endurance");
  await selected(page);
  await holdRecordLock(page);
  await eraseEndurance(page);
  await button(page, "3分").click();
  const pending = page.getByText("練習条件を保存しています。");
  await pending.waitFor();
  await button(page, "10分").click();
  assert.ok(await pending.isVisible());
  assert.equal(await timeNotice(page, true), "true");
  await page.evaluate(() => window.releaseLock());
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("dakenbu_endurance_cheers_v1"))?.time);
  await pending.waitFor({ state: "hidden" });
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await selected(page);
    assert.equal(await button(page, "10分").getAttribute("aria-pressed"), "true");
    assert.equal(await timeNotice(page), "true");
  }
});

for (const name of ["endurance", "overtime"]) {
  for (const failed of ["shared", "kana"]) {
    test(name + " の消去で " + failed + " だけ失敗したら、保存内容と表示を一致させる", async t => {
      const page = await visit(t, "/practice/" + name);
      await selected(page);
      await button(page, kana).click();
      const shared = "dakenbu_" + name + "_v1";
      const jis = "dakenbu_" + name + "_jis_kana_v1";
      const pack = "preset-ja-academic";
      const endurance = name === "endurance";
      const records = { ["3:" + pack]: Array(3).fill({ correct: 12, misses: 0 }) };
      const data = endurance ? { conditions: { minutes: 3, pack }, records } : { pack, best: { [pack]: 42 } };
      await page.evaluate(({ shared, jis, data }) => {
        for (const key of [shared, jis]) localStorage.setItem(key, JSON.stringify(data));
      }, { shared, jis, data });
      await page.reload();
      await selected(page);
      const option = button(page, endurance ? "3分" : "論文・レポート");
      assert.equal(await option.getAttribute("aria-pressed"), "true");
      await holdRecordLock(page, { lock: shared, blockedKey: failed === "shared" ? shared : jis, operation: "removeItem" });
      if (endurance) await eraseEndurance(page);
      else {
        await page.locator(".overtime-storage summary").click();
        page.once("dialog", dialog => dialog.accept());
        await button(page, "延長戦の記録を消す").click();
      }
      await page.evaluate(() => window.releaseLock());
      const kind = endurance ? "完走記録" : "最長記録";
      const remaining = (failed === "shared" ? "英字・ローマ字" : "かな入力") + "の" + kind;
      const message = page.getByRole("status").filter({ hasText: remaining + "は消せませんでした。" });
      assert.match(await message.innerText(), /を消しました。/);
      assert.equal(await option.getAttribute("aria-pressed"), String(failed === "shared"));
      assert.deepEqual(await page.evaluate(keys => keys.map(key => !!localStorage.getItem(key)), [shared, jis]),
        [failed === "shared", failed === "kana"]);
      if (!endurance) assert.equal(await page.locator(".overtime-options small").count(), Number(failed === "kana"));
      const saved = () => page.evaluate(k => [sessionStorage.getItem(k), localStorage.getItem(k)], methodKey);
      assert.deepEqual(await saved(), ["kana", "kana"]);
      await page.reload();
      await selected(page);
      assert.deepEqual(await saved(), ["kana", "kana"]);
    });
  }
}

test("延長戦の記録票でタブを読めないときは英字を保ち、かなを選び直して再挑戦できる", async t => {
  const page = await visit(t, "/practice/overtime", { fixed: true, method: "roman" });
  await selected(page, roman);
  await start(page);
  await advance(page, 3000);
  await advance(page, 30000);
  const result = page.locator(".overtime-result");
  await result.waitFor();
  await page.evaluate(key => {
    localStorage.setItem(key, "kana");
    sessionStorage.removeItem(key);
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (name) {
      if (this === sessionStorage && key === name) {
        Storage.prototype.getItem = get;
        throw new DOMException("blocked", "SecurityError");
      }
      return get.call(this, name);
    };
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  }, methodKey);
  await result.getByText(/選び直す必要があるかもしれません/).waitFor();
  await selected(page, roman);
  assert.equal(await page.evaluate(k => sessionStorage.getItem(k), methodKey), null);
  await button(page, kana).press("Space");
  await selected(page);
  await result.getByText("次はかな入力（JIS）で打ちます。").waitFor();
  assert.equal(await result.locator(".practice-method [role=status]").innerText(), "");
  await button(page, "もう一度").click();
  await page.locator(".start-countdown").waitFor();
  await focused(page);
});

test("デモで英字と空白を打ち、4問を違う順に並べ直しても予告した次問が出る", async t => {
  const words = ["a b", "cc", "dd", "ee"].map(reading => ({ id: reading, display: reading, reading }));
  const page = await visit(t, "/demo", { fixed: true, words });
  await selected(page);
  await page.evaluate(() => {
    let index = 0;
    const values = [0, 0.65, 0.83, 0.2, 0.5, 0.9, 0.72];
    Math.random = () => values[index++ % values.length];
  });
  await page.locator(".home-try").click();
  await focused(page);
  const question = board(page).locator("div").first();
  const guide = board(page).locator(".tracking-wider");
  const seen = [];
  for (let i = 0; i < 12; i++) {
    const text = await question.textContent();
    seen.push(text);
    const keys = [...text].map(c => c === " " ? "Space" : "Key" + c.toUpperCase());
    assert.equal(await guide.innerText(), text.replace(" ", "␣"));
    await send(page, keys.slice(0, 1));
    if (text === "a b") {
      assert.equal(await guide.locator("span").nth(1).innerText(), "␣");
      await send(page, [keys[1]]);
      assert.equal(await guide.locator("span").first().innerText(), "a␣");
    }
    const next = await page.locator(".demo-stage > div:last-child span").innerText();
    await send(page, keys.slice(-1));
    assert.equal(await question.textContent(), next);
  }
  for (let i = 0; i < 12; i += 4) assert.equal(new Set(seen.slice(i, i + 4)).size, 4);
  assert.notDeepEqual(seen.slice(4, 8), seen.slice(8, 12));
});

for (const name of ["endurance", "overtime"]) {
  for (const scenario of ["消去", "一部失敗", "再選択", "移動前に再選択", "不在中に失敗"]) {
    test(name + " で消去待ちにメニューを往復した後の" + scenario, async t => {
      const path = "/practice/" + name;
      const page = await visit(t, path);
      await selected(page);
      const endurance = name === "endurance";
      const lock = "dakenbu_" + name + "_v1";
      const failed = scenario.endsWith("失敗");
      const old = button(page, endurance ? "3分" : "論文・レポート");
      const next = button(page, endurance ? "10分" : "情報科学・AI");
      await old.click();
      if (endurance) assert.equal(await timeNotice(page, true), "true");
      await holdRecordLock(page, { lock, blockedKey: failed ? lock : undefined, operation: "removeItem" });
      const details = page.locator(endurance ? ".endurance-records details" : ".overtime-storage");
      await details.locator("summary").click();
      let dialogs = 0;
      page.on("dialog", dialog => ++dialogs === 1 ? dialog.accept() : dialog.dismiss());
      const erase = details.locator("button").first();
      await erase.click();
      if (scenario === "移動前に再選択") await next.click();
      await page.getByRole("navigation", { name: "現在の位置" }).getByText("自主練").click();
      const link = page.locator('a[href="' + path + '"]');
      await link.waitFor();
      const away = scenario === "不在中に失敗";
      const release = () => page.evaluate(async lock => {
        window.releaseLock();
        await navigator.locks.request(lock, () => {});
      }, lock);
      if (away) await release();
      await link.click();
      await selected(page);
      if (!away) {
        await page.getByText(endurance ? "記録を消しています。" : "消去しています…").waitFor();
        await details.locator("summary").click();
        assert.equal(await erase.getAttribute("aria-disabled"), "true");
        await erase.evaluate(el => el.click());
        assert.equal(dialogs, 1);
        if (scenario === "再選択") await next.click();
        await release();
      }
      const status = page.getByRole("status").filter({ hasText: failed ? "は消せませんでした。" : "を消しました。" });
      await status.waitFor();
      assert.equal(await old.getAttribute("aria-pressed"), String(failed));
      if (scenario.endsWith("再選択")) assert.equal(await next.getAttribute("aria-pressed"), "true");
      if (endurance) assert.equal(await timeNotice(page), "false");
    });
  }
}

test("デモ完走後に履歴からかな非対応のお題に戻っても、記録票から英字に切り替えられる", async t => {
  const context = await browser.newContext({ locale: "ja-JP", serviceWorkers: "block" });
  await context.addInitScript(() => Object.defineProperty(navigator, "doNotTrack", { value: "1" }));
  const words = [{ id: "1", display: "朝", reading: "あさ" }, { id: "2", display: "記号", reading: "①" }];
  const page = await visit(t, "/", { words, fixed: true, method: "roman", context });
  t.after(() => context.close());
  await selected(page, roman);
  await page.locator(".home-try").click();
  await page.keyboard.press("a");
  await advance(page, 60000);
  const result = page.getByRole("region", { name: "腕試しの記録票" });
  await result.waitFor();
  await page.evaluate(key => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (k) {
      if (this !== sessionStorage || k !== key) return get.call(this, k);
      Storage.prototype.getItem = get;
      throw new Error("blocked");
    };
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  }, methodKey);
  await button(page, kana).press("Enter");
  await result.getByRole("alert").waitFor();
  assert.ok(await button(page, kana).evaluate(el => el === document.activeElement));
  await button(page, roman).press("Enter");
  await restoreMethod(page, "kana");
  await result.getByRole("alert").waitFor();
  await selected(page);
  await result.getByRole("button", { name: roman }).press("Enter");
  const retry = result.getByRole("button", { name: /もう一度打つ/ });
  assert.ok(await retry.evaluate(el => el === document.activeElement));
  await page.keyboard.press("Enter");
  await page.locator(".demo-prompt").waitFor();
  assert.equal(await board(page).count(), 0);
});

for (const name of ["endurance", "overtime"]) {
  test(name + " の条件を保存する間にメニューを往復しても最後の選択が反映される", async t => {
    const path = "/practice/" + name;
    const page = await visit(t, path);
    await selected(page);
    await holdRecordLock(page, { lock: "dakenbu_" + name + "_v1" });
    const choice = button(page, name === "endurance" ? "3分" : "論文・レポート");
    await choice.click();
    await (await toMenu(page, name))();
    assert.equal(await choice.getAttribute("aria-pressed"), "false");
    await page.evaluate(() => window.releaseLock());
    await choice.and(page.locator('[aria-pressed="true"]')).waitFor();
  });
}

for (const eraseKeys of [false, true]) {
  test("耐久の条件とお知らせの保存中に再訪し、キー別の集計を" + (eraseKeys ? "消す" : "残す"), async t => {
    const page = await visit(t, "/practice/endurance", { fixed: true });
    await selected(page);
    await holdRecordLock(page);
    await button(page, "3分").click();
    assert.equal(await timeNotice(page, true), "true");
    await (await toMenu(page, "endurance"))();
    assert.equal(await button(page, "5分").getAttribute("aria-pressed"), "true");
    if (eraseKeys) {
      await page.locator(".endurance-records summary").click();
      page.once("dialog", dialog => dialog.accept());
      await button(page, "キー別の集計を消す").click();
    }
    await page.evaluate(() => window.releaseLock());
    if (eraseKeys) await page.getByText("キー別の集計を消しました。").waitFor();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("dakenbu_endurance_cheers_v1"))?.time);
    assert.equal(await timeNotice(page), "true");
    assert.equal(await button(page, "3分").getAttribute("aria-pressed"), "true");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("dakenbu_endurance_v1")).conditions.minutes), 3);
    await start(page);
    await advance(page, 3000);
    assert.equal(await page.locator(".exercise-track").getAttribute("aria-valuemax"), "180");
  });
}

for (const name of ["endurance", "overtime"]) {
  for (const erase of [true, false]) {
    test(name + (erase ? " 保存後の消去だけ失敗したら条件を反映" : " 条件を保存できずに画面を離れても次回に通知"), async t => {
      const page = await visit(t, "/practice/" + name);
      await selected(page);
      const lock = "dakenbu_" + name + "_v1";
      await holdRecordLock(page, { lock, blockedKey: lock, operation: erase ? "removeItem" : "setItem" });
      const choice = button(page, name === "endurance" ? "3分" : "論文・レポート");
      await choice.click();
      const back = await toMenu(page, name);
      if (erase) {
        await back();
        if (name === "endurance") await eraseEndurance(page);
        else {
          await page.locator(".overtime-storage summary").click();
          page.once("dialog", dialog => dialog.accept());
          await button(page, "延長戦の記録を消す").click();
        }
      }
      await page.evaluate(async lock => {
        window.releaseLock();
        await navigator.locks.request(lock, () => {});
      }, lock);
      if (!erase) await back();
      const warning = page.getByRole("status").filter({ hasText: erase ? "は消せませんでした。" : "保存できませんでした。" });
      await warning.first().waitFor();
      assert.equal(await choice.getAttribute("aria-pressed"), String(erase));
      if (!erase) {
        await page.evaluate(() => window.allowRecord());
        await choice.click();
        await warning.first().waitFor({ state: "hidden" });
        await page.reload();
        await selected(page);
        assert.equal(await choice.getAttribute("aria-pressed"), "true");
      }
    });
  }
}

test("延長戦の完走直後に問題集の一覧へ戻っても最長記録の保存失敗を知らせる", async t => {
  const page = await visit(t, "/practice/overtime", { fixed: true });
  await selected(page);
  await countdown(page);
  await send(page, [...greeting, "Digit6", "KeyZ", "KeyT", "Semicolon"]);
  await holdRecordLock(page, { lock: "dakenbu_overtime_v1", blockedKey: "dakenbu_overtime_jis_kana_v1" });
  await advance(page, 32000);
  await button(page, "問題集を変える").click();
  await selected(page);
  await page.evaluate(() => window.releaseLock());
  await page.getByText("前の練習の最長記録を保存できませんでした。").waitFor();
});

test("お知らせを保存する間にメニューへ移っても失敗が分かる", async t => {
  const page = await visit(t, "/practice/endurance");
  await selected(page);
  await holdRecordLock(page, { blockedKey: "dakenbu_endurance_cheers_v1" });
  await timeNotice(page, true);
  const back = await toMenu(page, "endurance");
  await page.evaluate(() => window.releaseLock());
  await back();
  const warning = page.getByText(/応援と残り時間のお知らせの設定を保存できませんでした/);
  await warning.waitFor();
  await page.evaluate(() => window.allowRecord());
  const expected = await timeNotice(page, true);
  await warning.waitFor({ state: "hidden" });
  await page.reload();
  await selected(page);
  assert.equal(await timeNotice(page), expected);
});

test("デモで文字サイズを2倍にしても警告・促音・次のお題のキー案内が見える", async t => {
  const words = [{ id: "1", display: "学校", reading: "がっこう" },
    { id: "2", display: "おはようございます", reading: "おはようございます" }];
  const page = await visit(t, "/demo", { fixed: true, width: 320, height: 640, words });
  await selected(page);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await page.locator(".home-try").click();
  await focused(page);
  const hint = board(page).locator(".kana-hint");
  await board(page).dispatchEvent("compositionstart");
  await hint.getByRole("status").filter({ hasText: "IMEをオフ" }).waitFor();
  await page.waitForFunction(() => document.querySelector(".kana-hint").getBoundingClientRect().bottom <= innerHeight);
  await board(page).dispatchEvent("compositionend");
  await advance(page, 3100);
  for (const [keys, label] of [
    [["Numpad1"], "このキーは使えません"], [["KeyT"], "濁点"],
    [["BracketLeft"], "Shift ＋ つ"], [["Numpad1"], "このキーは使えません"],
    [["+KeyZ", "KeyB", "Digit4"], "お（6）"],
  ]) {
    await send(page, keys);
    await hint.filter({ hasText: label }).waitFor();
    await page.waitForFunction(() => {
      const r = document.querySelector(".kana-hint").getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight;
    }, null, { timeout: 1750 });
  }
});

for (const name of ["endurance", "overtime"]) {
  test(name + " で消去待ちに再訪し、条件を消せず読み戻せなくても選択を保つ", async t => {
    const page = await visit(t, "/practice/" + name);
    await selected(page);
    const endurance = name === "endurance";
    const choice = button(page, endurance ? "3分" : "論文・レポート");
    await choice.click();
    if (endurance) await timeNotice(page, true);
    const lock = "dakenbu_" + name + "_v1";
    await holdRecordLock(page, { lock, blockedKey: lock, operation: "removeItem" });
    if (endurance) await eraseEndurance(page);
    else {
      await page.locator(".overtime-storage summary").click();
      page.once("dialog", dialog => dialog.accept());
      await button(page, "延長戦の記録を消す").click();
    }
    await (await toMenu(page, name))();
    assert.equal(await choice.getAttribute("aria-pressed"), "true");
    await page.evaluate(lock => {
      const get = Storage.prototype.getItem;
      Storage.prototype.getItem = function (k) {
        if (k === lock) throw new DOMException("blocked", "SecurityError");
        return get.call(this, k);
      };
      window.releaseLock();
    }, lock);
    await page.getByRole("status").filter({ hasText: "は消せませんでした。" }).waitFor();
    assert.equal(await choice.getAttribute("aria-pressed"), "true");
    if (endurance) assert.equal(await timeNotice(page), "false");
  });
}

for (const key of ["Space", "Enter"]) {
  test("デモの操作ボタンを離れてから" + key + "で初打待ちに入る", async t => {
    const page = await visit(t, "/demo", { fixed: true });
    await selected(page);
    await page.locator(".home-shortcut").evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press(key);
    await focused(page);
    await advance(page, 61000);
    assert.ok(await page.locator(".demo-hint").isVisible());
    await send(page, ["Digit6"]);
    assert.equal(await page.locator(".demo-prompt .tracking-wider span").first().innerText(), "お");
  });
}

test("耐久のキー別集計を消す間に再訪して条件やお知らせを読み戻せなくても両方を保つ", async t => {
  const page = await visit(t, "/practice/endurance");
  await selected(page);
  await button(page, "3分").click();
  await timeNotice(page, true);
  await holdRecordLock(page);
  await page.locator(".endurance-records summary").click();
  page.once("dialog", dialog => dialog.accept());
  await button(page, "キー別の集計を消す").click();
  await (await toMenu(page, "endurance"))();
  await page.evaluate(() => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (k) {
      if (k === "dakenbu_endurance_v1" || k === "dakenbu_endurance_cheers_v1") throw new DOMException("blocked", "SecurityError");
      return get.call(this, k);
    };
    window.releaseLock();
  });
  await page.getByText("キー別の集計を消しました。").waitFor();
  await page.getByText(/練習条件を読み込めませんでした。応援と残り時間/).waitFor();
  assert.equal(await button(page, "3分").getAttribute("aria-pressed"), "true");
  assert.equal(await timeNotice(page), "true");
});

for (const where of ["再挑戦", "メニュー"]) {
  test("一度失敗した条件を " + where + " で保存できたら古い警告は出ない", async t => {
    const page = await visit(t, "/practice/endurance", { fixed: true });
    await selected(page);
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === "dakenbu_endurance_v1") {
          Storage.prototype.setItem = set;
          throw new DOMException("blocked", "SecurityError");
        }
        return set.call(this, k, v);
      };
    });
    const menu = where === "メニュー";
    if (menu) await holdRecordLock(page);
    await button(page, "3分").click();
    const warning = page.getByText(/条件を保存できません/);
    if (!menu) await warning.waitFor();
    await countdown(page);
    await send(page, greeting);
    const release = () => page.evaluate(async () => {
      window.releaseLock();
      await navigator.locks.request("dakenbu_endurance_v1", () => {});
    });
    if (menu) await release();
    await holdRecordLock(page);
    await advance(page, 180000);
    await page.getByText("記録を保存しています。").waitFor();
    if (menu) {
      const back = await toMenu(page, "endurance");
      await release();
      await back();
    } else {
      await button(page, "もう一度").click();
      await selected(page);
      await release();
    }
    await page.waitForFunction(() => JSON.parse(localStorage.getItem("dakenbu_endurance_v1"))?.conditions.minutes === 3);
    await warning.waitFor({ state: "hidden" });
    if (!menu) await button(page, "条件を変える").click();
    assert.equal(await warning.count(), 0);
    assert.equal(await button(page, "3分").getAttribute("aria-pressed"), "true");
  });
}

for (const field of ["条件", "お知らせ", "問題集", "キー別", "最長", "再挑戦"]) {
  test("途中終了の記録票で分かった保存・消去の失敗を引き継ぐ " + field, async t => {
    const timer = ["条件", "お知らせ", "キー別"].includes(field);
    const name = timer ? "endurance" : "overtime";
    const page = await visit(t, "/practice/" + name, { fixed: true });
    await selected(page);
    const lock = "dakenbu_" + name + "_v1";
    const erase = field === "キー別" || field === "最長";
    if (erase) {
      const blockedKey = "dakenbu_" + (timer ? "weakness" : name) + "_jis_kana_v1";
      await holdRecordLock(page, { lock, blockedKey, operation: "removeItem" });
      await page.locator(timer ? ".endurance-records summary" : ".overtime-storage summary").click();
      page.once("dialog", dialog => dialog.accept());
      await button(page, timer ? "キー別の集計を消す" : "延長戦の記録を消す").click();
    } else {
      await holdRecordLock(page, { lock, blockedKey: field === "お知らせ" ? "dakenbu_endurance_cheers_v1" : lock });
      if (field === "お知らせ") await timeNotice(page, true);
      else await button(page, timer ? "3分" : "論文・レポート").click();
    }
    await start(page);
    async function abort() {
      await advance(page, 3000);
      await focused(page);
      await page.keyboard.press("Escape");
      await page.locator("." + name + "-result").waitFor();
    }
    await abort();
    await page.evaluate(async lock => {
      window.releaseLock();
      await navigator.locks.request(lock, () => {});
    }, lock);
    if (field === "再挑戦") {
      await button(page, "もう一度").click();
      await abort();
      await button(page, "問題集を変える").click();
      await selected(page);
    } else await (await toMenu(page, name))();
    const hasText = erase ? /かな入力の.*は消せませんでした/ : /保存できませんでした/;
    const notice = page.getByRole("status").filter({ hasText });
    assert.equal(await notice.count(), 1);
    if (erase) {
      await page.evaluate(() => window.allowRecord());
      await page.locator(timer ? ".endurance-records summary" : ".overtime-storage summary").click();
      page.once("dialog", dialog => dialog.accept());
      await button(page, timer ? "キー別の集計を消す" : "延長戦の記録を消す").click();
      await page.getByText(timer ? "キー別の集計を消しました。" : "延長戦の記録を消しました。", { exact: true }).waitFor();
      assert.equal(await notice.count(), 0);
    }
    await (await toMenu(page, name))();
    assert.equal(await notice.count(), 0);
  });
}

// Restore and activate in one task. Space is a shortcut only when its hint
// is fully visible, and the next-method notice can move it on restoration.
async function startOnRestore(control, toKana, shortcut) {
  await control.waitFor();
  await control.evaluate((el, { methodKey, toKana, shortcut }) => {
    sessionStorage.setItem(methodKey, toKana ? "kana" : "roman");
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    if (!shortcut) return el.click();
    const hint = el.querySelector("kbd") ?? document.querySelector(".home-shortcut kbd");
    hint.scrollIntoView({ block: "center", behavior: "instant" });
    const event = new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true });
    Object.defineProperty(event, "timeStamp", { value: performance.now() });
    document.body.dispatchEvent(event);
    if (!event.defaultPrevented) throw new Error("Space が開始操作として受理されませんでした");
  }, { methodKey, toKana, shortcut });
}

async function firstHit(page, demo, isKana) {
  if (!demo) {
    await page.locator(".start-countdown").waitFor();
    await advance(page, 3000);
  }
  const guide = demo ? page.locator(".demo-prompt .tracking-wider") : preview(page);
  await guide.waitFor();
  if (isKana) await focused(page);
  else assert.equal(await board(page).count(), 0);
  assert.match(await guide.innerText(), isKana ? /^おはよう/ : /^ohay/);
  // Use the same clock for the event and the first-key/countdown boundary.
  if (isKana) await send(page, ["Digit6"]);
  else await send(page, [{ key: "o", code: "KeyO" }], page.locator("body"));
  assert.equal(await guide.locator("span").first().innerText(), isKana ? "お" : "o");
}

for (const path of ["/demo", "/practice/overtime"]) for (const retry of [false, true]) {
  const demo = path === "/demo";
  // Overtime offers a direct retry button without a Space shortcut.
  for (const shortcut of (!demo && retry ? [false] : [false, true])) for (const toKana of [false, true]) {
    const action = (shortcut ? "Space" : "クリック") + (retry ? "で再挑戦" : "で開始");
    test(path + " 履歴復元と同じ処理中に" + action + "し、" + (toKana ? "かな" : "英字") + "で正打できる", async t => {
      const context = await browser.newContext({ locale: "ja-JP", serviceWorkers: "block" });
      await context.addInitScript(() => Object.defineProperty(navigator, "doNotTrack", { value: "1" }));
      const page = await visit(t, path, { fixed: true, method: toKana ? "roman" : "kana", context, expectedViews: [] });
      t.after(() => context.close());
      await selected(page, toKana ? roman : kana);
      const begin = page.locator(demo ? ".home-try" : ".exercise-start");
      if (retry) {
        await begin.click();
        await firstHit(page, demo, !toKana);
        await advance(page, demo ? 60000 : 30000);
      }
      const again = demo ? page.getByRole("button", { name: /もう一度打つ/ }) : button(page, "もう一度");
      await startOnRestore(retry ? again : begin, toKana, shortcut);
      await firstHit(page, demo, toKana);
    });
  }
}

test("方式ボタンの Enter を押したまま長文のリンクに移っても開かない", async t => {
  const p = await visit(t, "/practice");
  await selected(p);
  await button(p, kana).focus();
  await p.keyboard.down("Enter");
  const link = p.locator('a[href="/practice/long-text"]');
  await link.evaluate(a => a.addEventListener("click", e => { e.preventDefault(); window.linkPressed = true; }, { once: true }));
  await link.focus();
  await p.keyboard.down("Enter");
  await p.keyboard.up("Enter");
  assert.equal(await p.evaluate(() => !!window.linkPressed), false);
  assert.equal(new URL(p.url()).pathname, "/practice");
  await p.keyboard.press("Enter");
  assert.ok(await p.evaluate(() => window.linkPressed));
});

test("耐久で集計が有効なら英字の表示だけ1件。かなへ戻して完走しても送らない", async t => {
  let mayCount = false;
  const page = await visit(t, "/practice/endurance", { fixed: true, allowEnduranceView() {
    if (!mayCount) return false;
    mayCount = false;
    return true;
  } });
  await selected(page);
  await button(page, "3分").click();
  await button(page, "日常").click();
  const view = Promise.withResolvers();
  page.on("response", r => { if (r.url() === origin + "/api/usage") view.resolve(r); });
  mayCount = true;
  await button(page, roman).click();
  await selected(page, roman);
  const enabled = await page.getByRole("link", { name: "集計と保存期間" }).count();
  if (process.env.KANA_TEST_EXPECT_USAGE === "1") assert.equal(enabled, 1);
  if (enabled) {
    assert.equal((await view.promise).status(), 201);
    assert.equal(mayCount, false);
  }
  mayCount = false;
  await button(page, kana).click();
  await selected(page);
  await countdown(page);
  await send(page, greeting);
  await advance(page, 180000);
  await page.locator(".endurance-result").waitFor();
});

for (const setting of ["条件", "お知らせ", "問題集"]) {
  for (const backFirst of [true, false]) {
    test("消去中の再選択で " + setting + " の保存に失敗 " + (backFirst ? "再訪後" : "再訪前"), async t => {
      const endurance = setting !== "問題集";
      const name = endurance ? "endurance" : "overtime";
      const page = await visit(t, "/practice/" + name);
      await selected(page);
      const lock = "dakenbu_" + name + "_v1";
      const blockedKey = setting === "お知らせ" ? "dakenbu_endurance_cheers_v1" : lock;
      await holdRecordLock(page, { lock, blockedKey });
      const details = page.locator(endurance ? ".endurance-records details" : ".overtime-storage");
      await details.locator("summary").click();
      page.once("dialog", dialog => dialog.accept());
      await details.locator("button").first().click();
      const option = button(page, endurance ? "10分" : "論文・レポート");
      if (setting === "お知らせ") await timeNotice(page, true);
      else await option.click();
      const back = await toMenu(page, name);
      if (backFirst) await back();
      await page.evaluate(async lock => {
        window.releaseLock();
        await navigator.locks.request(lock, () => {});
      }, lock);
      if (!backFirst) await back();
      await page.getByRole("status").filter({ hasText: /を消しました。/ }).first().waitFor();
      if (setting === "お知らせ") assert.equal(await timeNotice(page), "false");
      else assert.equal(await option.getAttribute("aria-pressed"), "false");
      assert.equal(await page.getByRole("status").filter({ hasText: /保存できませんでした/ }).count(), 1);
    });
  }
}

for (const path of [passage, "/practice/endurance", "/practice/overtime"]) {
  test(path + " 個人練習中の盤外のキーと古い Esc を受け付けない", async t => {
    const page = await visit(t, path, { fixed: true });
    await selected(page);
    await start(page);
    async function outside() {
      await focused(page);
      const before = await board(page).textContent();
      await send(page, [{ code: "Escape", key: "Escape", at: 1 }]);
      const sound = page.locator(".practice-tools button[aria-pressed]");
      await sound.focus();
      await page.keyboard.press("Escape");
      await page.keyboard.press("a");
      await sound.evaluate(el => el.blur());
      await page.evaluate(() => {
        for (const [key, code] of [["Escape", "Escape"], ["/", "Slash"], ["'", "Quote"], ["Process", "KeyA"]]) {
          const e = new KeyboardEvent("keydown", { key, code, isComposing: key === "Process", bubbles: true, cancelable: true });
          Object.defineProperty(e, "timeStamp", { value: performance.now() });
          if (!document.body.dispatchEvent(e)) throw Error(code);
        }
      });
      await board(page).focus();
      await focused(page);
      assert.equal(await board(page).textContent(), before);
    }
    if (path !== passage) {
      await outside();
      await advance(page, 3000);
    }
    await page.locator(".prompt-cursor").waitFor();
    await outside();
  });
}

test("トップの腕試しをかなで完走しても表示1件だけを送る", async t => {
  const page = await visit(t, "/", { fixed: true, expectedViews: ["/"] });
  await selected(page);
  await page.locator(".home-try").click();
  await send(page, ["Digit6"]);
  await advance(page, 60000);
  await page.getByRole("region", { name: "腕試しの記録票" }).waitFor();
});

test("耐久では旧版の控えが残っていても、保存済みのタブの方式で再読み込み・履歴復帰する", async t => {
  const p = await visit(t, "/practice/endurance");
  await selected(p);
  const legacyKey = "dakenbu_personal_method_revision_v1";
  const legacy = JSON.stringify({ id: 1, clock: 1, fallback: "roman", replaces: "kana" });
  await p.evaluate(({ methodKey, legacyKey, legacy }) => {
    localStorage.setItem(methodKey, "roman");
    sessionStorage.setItem(legacyKey, legacy);
  }, { methodKey, legacyKey, legacy });
  await p.reload();
  await selected(p);
  await p.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await selected(p);
  assert.equal(await p.locator(".practice-method [role=status]").innerText(), "");
  assert.equal(await p.evaluate(k => sessionStorage.getItem(k), legacyKey), legacy);
  await start(p);
  await p.locator(".start-countdown").waitFor();
  await focused(p);
});
