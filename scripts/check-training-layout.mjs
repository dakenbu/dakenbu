import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { chromium } from "playwright-core";
import { buildCheerFixtures } from "./cheer-fixtures.mjs";
import { practiceToolsPosition } from "./typing-stage.mjs";
import { trainingVersion } from "./training-revisions.ts";
import { compileTrainingCourse } from "../src/shared/training-course.ts";
import definition from "../data/training.json" with { type: "json" };

const course = compileTrainingCourse(definition, readFileSync("data/training.csv", "utf8"));
const version = trainingVersion(course);
const lessons = course.flatMap(stage => stage.lessons).filter(lesson => lesson.japanese);
assert.ok(lessons.length, "日本語の課題が見つかりません");
const assets = ".cloudflare/output/v1/workers/default/assets";
const browser = await chromium.launch({ channel: "chrome" });
after(() => browser.close());

// Exercise the built page and its real CSS without a running Worker or external requests.
async function practiceBrowser(viewport, context, files = assets) {
  const page = context ? await context.newPage() : await browser.newPage({ viewport, locale: "ja-JP", serviceWorkers: "block" });
  await page.route("**/*", route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== "http://localhost") return route.abort();
    if (pathname === "/api/training/version") return route.fulfill({ json: { version } });
    if (pathname === "/api/auth/me") return route.fulfill({ json: { user: null } });
    if (pathname === "/api/demo/packs") return route.fulfill({ json: { packs: [] } });
    if (route.request().isNavigationRequest()) return route.fulfill({ path: join(files, "index.html") });
    if (pathname.startsWith("/assets/")) return route.fulfill({ path: join(files, pathname) });
    return route.abort();
  });
  return page;
}

test("ダーク表示ではトップの挿絵を透過し、手のマスクでキーボードを覆わない", async t => {
  const page = await practiceBrowser({ width: 393, height: 852 });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const portraits = [];
  page.on("request", request => {
    if (/\/typing-.*\.webp$/.test(request.url())) portraits.push(request.url());
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("http://localhost/");
  const hero = page.locator(".home-picture");
  const hands = page.locator(".drill-hands");
  await hero.evaluate(image => image.decode());
  const dark = await hero.evaluate(image => image.currentSrc);
  assert.deepEqual(portraits, [dark]);
  const mask = () => hands.evaluate(el => getComputedStyle(el).maskImage);
  assert.equal(await mask(), "none");
  const art = page.locator(".home-picture, .home-scene, #practice-guide img, #live-guide img");
  const images = await art.evaluateAll(async elements => {
    const ctx = document.createElement("canvas").getContext("2d");
    const result = [];
    for (const element of elements) {
      const style = getComputedStyle(element);
      const image = new Image();
      image.src = element.currentSrc || element.src || style.backgroundImage.match(/url\("(.+)"\)/)[1];
      await image.decode();
      ctx.clearRect(0, 0, 1, 1);
      ctx.drawImage(image, 0, 0);
      result.push([style.mixBlendMode, ctx.getImageData(0, 0, 1, 1).data[3]]);
    }
    return result;
  });
  assert.equal(images.length, 6);
  for (const image of images) assert.deepEqual(image, ["normal", 0]);
  const karuta = page.locator("#karuta-guide img.home-art");
  assert.equal(await karuta.evaluate(el => getComputedStyle(el).mixBlendMode), "normal");

  await page.emulateMedia({ colorScheme: "light" });
  assert.equal(await karuta.evaluate(el => getComputedStyle(el).mixBlendMode), "multiply");
  await page.waitForFunction(src => {
    const image = document.querySelector(".home-picture");
    return image.currentSrc !== src && image.naturalWidth > 0;
  }, dark);
  assert.notEqual(await mask(), "none");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(src => document.querySelector(".home-picture").currentSrc === src, dark);
  assert.equal(await mask(), "none");
});

let fixtures;
after(() => fixtures?.dispose());
async function cheerBrowser(viewport) {
  fixtures ??= await buildCheerFixtures();
  return practiceBrowser(viewport, undefined, fixtures.assets);
}

test("フォントが届く前にトップを開き、基礎練習を一度だけ先読みし、音声は試聴時に取得する", async t => {
  const page = await cheerBrowser();
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const requests = [];
  page.on("request", request => requests.push(new URL(request.url()).pathname));
  const training = () => requests.filter(path => path.match(/\/TrainingPage-.*\.js$/));
  const audio = () => requests.filter(path => /\.(mp3|wav)$/.test(path));
  await page.addInitScript(() => localStorage.setItem("dakenbu_sound_enabled", "false"));
  const fonts = Promise.withResolvers();
  await page.route("https://fonts.googleapis.com/**", async route => {
    await fonts.promise;
    await route.fulfill({ contentType: "text/css", body: "" });
  });
  try {
    await page.goto("http://localhost/", { waitUntil: "commit" });
    await page.locator('main a[href="/training"]').waitFor();
    assert.equal(await page.locator("#webfonts").getAttribute("rel"), "stylesheet");
  } finally {
    fonts.resolve();
  }
  assert.equal(training().length, 0);
  const link = page.locator('main a[href="/training"]');
  const fetched = page.waitForResponse(/\/TrainingPage-.*\.js$/);
  await link.focus();
  await fetched;
  assert.equal(page.url(), "http://localhost/");
  await link.press("Enter");
  const button = name => page.getByRole("button", { name, exact: true });
  await button("練習設定").click();
  assert.equal(training().length, 1);
  const cheer = page.getByRole("switch", { name: "応援", exact: true });
  assert.equal(await cheer.getAttribute("aria-checked"), "false");
  await cheer.click();
  await button("男性A").click();
  assert.deepEqual(audio(), []);
  const send = Promise.withResolvers();
  const sample = /\/good-0-.*\.(mp3|wav)$/;
  await page.route(sample, async route => {
    await send.promise;
    await route.fallback();
  });
  const clip = page.waitForResponse(sample);
  const preview = button("男性Aを試聴");
  try {
    // Exercise two events in the same task, before React commits the busy state.
    await preview.evaluate(el => { el.click(); el.click(); });
    await page.getByText("読み込み中…", { exact: true }).waitFor();
    assert.equal(await preview.getAttribute("aria-busy"), "true");
    await preview.click();
  } finally {
    send.resolve();
  }
  assert.ok((await clip).ok());
  await page.locator('.voice-preview[aria-busy="false"]').waitFor();
  assert.equal(await page.getByText("試聴できませんでした。").count(), 0);
  await preview.click();
  await button("完了").click();
  assert.equal(audio().length, 1);
});

test("使い方では「文字のみ」の隣に試聴が現れても、下の男女各3人は動かず特徴を1行ずつ読める", async t => {
  const page = await cheerBrowser({ width: 320, height: 568 });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.goto("http://localhost/");
  await page.getByRole("button", { name: "応援機能をオンにする" }).click();
  await page.getByRole("switch", { name: "応援", exact: true }).click();
  const choices = page.getByRole("group", { name: "応援の声" });
  const buttons = choices.getByRole("button");
  const textOnly = choices.getByRole("button", { name: "文字のみ" });
  const maleC = choices.getByRole("button", { name: "男性C", exact: true });
  const preview = choices.getByRole("button", { name: /を試聴$/ });

  async function measure(width) {
    assert.equal(await page.getByRole("dialog").evaluate(el => el.scrollTop), 0);
    assert.equal(await buttons.first().textContent(), "文字のみ");
    assert.ok(await buttons.evaluateAll(items => items.every(button =>
      button.getBoundingClientRect().height >= 44 && button.scrollWidth <= button.clientWidth
      && button.scrollHeight <= button.clientHeight)));
    const notes = await choices.locator("button[aria-describedby]").evaluateAll(buttons => buttons.map(button => {
      const note = document.getElementById(button.getAttribute("aria-describedby"));
      const footer = button.closest("dialog").querySelector("footer");
      const fits = button.contains(note) && note.offsetHeight > 0
        && note.offsetHeight <= parseFloat(getComputedStyle(note).lineHeight) + 1
        && button.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top;
      return [button.getAttribute("aria-label"), note.textContent, fits];
    }));
    assert.deepEqual(notes, [
      ["男性A", "低めで穏やか", true], ["男性B", "張りのある声", true], ["男性C", "高めで爽やか", true],
      ["女性A", "高めで明るい", true], ["女性B", "やわらかな声", true], ["女性C", "元気で軽快", true],
    ], `幅${width}pxでの応援の声`);
    return choices.locator("button[aria-pressed]").evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()));
  }

  for (const style of ["ふつう", "ヤジあり"]) {
    await page.getByRole("button", { name: style, exact: true }).click();
    for (const [width, height] of [[320, 568], [390, 844], [1280, 720]]) {
      await page.setViewportSize({ width, height });
      assert.equal(await preview.count(), 0);
      assert.equal(await textOnly.getAttribute("aria-pressed"), "true");
      assert.equal(await maleC.getAttribute("aria-pressed"), "false");
      const before = await measure(width);
      const [text, ...voices] = before;
      assert.equal(voices.length, 6);
      const men = voices.slice(0, 3), women = voices.slice(3);
      assert.ok(text.left === men[0].left && text.right === men[0].right && text.bottom <= men[0].top);
      for (const [a, b, c] of [men, women]) {
        assert.ok(a.top === b.top && b.top === c.top && a.right <= b.left && b.right <= c.left);
      }
      for (const [i, man] of men.entries()) {
        assert.ok(man.left === women[i].left && man.right === women[i].right && man.bottom <= women[i].top);
      }

      await maleC.click();
      assert.equal(await textOnly.getAttribute("aria-pressed"), "false");
      assert.equal(await maleC.getAttribute("aria-pressed"), "true");
      assert.equal(await buttons.nth(1).textContent(), "男性Cを試聴");
      assert.equal(await preview.getAttribute("aria-pressed"), null);
      const sample = await preview.evaluate(button => button.getBoundingClientRect().toJSON());
      assert.ok(sample.top === text.top && sample.bottom === text.bottom && text.right <= sample.left);
      assert.ok(sample.left === men[1].left && sample.right === men[2].right);
      assert.deepEqual(await measure(width), before, `${style}・幅${width}pxで男性Cを選んだ後の位置`);
      await textOnly.click();
      assert.equal(await preview.count(), 0);
    }
  }
});

test("使い方でヤジの声を選ぶと基礎練習に引き継ぎ、試聴を押すまで音声を取得しない", async t => {
  const page = await cheerBrowser({ width: 320, height: 568 });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => localStorage.setItem("dakenbu_sound_enabled", "false"));
  const requests = [];
  page.on("request", req => requests.push(new URL(req.url()).pathname));
  const audio = () => requests.filter(path => /\.(mp3|wav)$/.test(path));
  const button = name => page.getByRole("button", { name, exact: true });
  await page.goto("http://localhost/");
  assert.ok(!requests.some(path => /TrainingPage-|CheerSettings-/.test(path)));
  await button("応援機能をオンにする").click();
  await page.getByRole("switch", { name: "応援", exact: true }).click();
  await button("ヤジあり").click();
  assert.equal(await button("文字のみ").getAttribute("aria-pressed"), "true");
  await button("男性A").click();
  assert.deepEqual(audio(), []);
  const clip = page.waitForResponse(/\/heckle-0-.*\.(mp3|wav)$/);
  await button("男性Aを試聴").click();
  assert.ok((await clip).ok());
  await page.locator('.voice-preview[aria-busy="false"]').waitFor();
  assert.equal(await page.getByText("試聴できませんでした。").count(), 0);
  await button("目次に戻る").click();
  await page.goto("http://localhost/training");
  await button("練習設定").click();
  for (const name of ["ヤジあり", "男性A"]) assert.equal(await button(name).getAttribute("aria-pressed"), "true");
  assert.equal(audio().length, 1);
});

test("使い方で耐久の声を男性Cに切り替え、通常とヤジの試聴を使い分ける", async t => {
  const page = await cheerBrowser({ width: 1280, height: 1024 });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const button = name => page.getByRole("button", { name, exact: true });
  const speaker = "test-2";
  await page.goto("http://localhost/");
  await button("応援機能をオンにする").click();
  await button("耐久練習").click();
  await page.getByRole("switch", { name: "応援", exact: true }).click();
  await button("男性A").click();
  await button("男性C").click();
  for (const [style, id] of [["ふつう", "good-0"], ["ヤジあり", "heckle-0"]]) {
    await button(style).click();
    const clip = page.waitForResponse(new RegExp(`/${id}-.*\\.wav$`));
    await button("男性Cを試聴").click();
    const response = await clip;
    assert.ok(response.ok());
    assert.ok((await response.body()).equals(readFileSync(join(fixtures.audio, speaker, id + ".wav"))), id);
    await page.locator('.voice-preview[aria-busy="false"]').waitFor();
    assert.equal(await page.getByText("試聴できませんでした。").count(), 0);
  }
  await page.reload();
  await button("応援機能をオンにする").click();
  assert.equal(await page.getByRole("switch", { name: "応援", exact: true }).getAttribute("aria-checked"), "false");
  await button("耐久練習").click();
  for (const name of ["ヤジあり", "男性C"]) assert.equal(await button(name).getAttribute("aria-pressed"), "true");
});

test("打鍵音オフでも、試聴のデコードに失敗した後は再クリックで音声要素から再生できる", async t => {
  const page = await openTraining(true, false, cheerBrowser);
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.evaluate(() => {
    AudioContext.prototype.decodeAudioData = async () => { throw new Error("Unsupported audio"); };
    const play = HTMLMediaElement.prototype.play;
    window.previewPlays = 0;
    HTMLMediaElement.prototype.play = function () {
      window.previewPlays++;
      this.addEventListener("playing", () => { window.previewPlaying = true; });
      return play.call(this);
    };
  });
  const requests = [];
  page.on("request", req => {
    if (/\.(mp3|wav)$/.test(req.url())) requests.push(req.resourceType());
  });
  const button = name => page.getByRole("button", { name, exact: true });
  await button("練習設定").click();
  assert.equal(await page.getByRole("switch", { name: "打鍵音" }).getAttribute("aria-checked"), "false");
  await button("男性A").click();
  await button("男性Aを試聴").click();
  const failure = page.getByText("試聴できませんでした。");
  await failure.waitFor();
  assert.deepEqual(requests, ["fetch"]);
  assert.equal(await page.evaluate(() => window.previewPlays), 0);
  await button("男性Aを試聴").press("Enter");
  await page.waitForFunction(() => window.previewPlaying);
  assert.equal(await failure.count(), 0);
  assert.equal(await page.evaluate(() => window.previewPlays), 1);
  // Hiding the tab silences the clip but keeps the playback choice for this dialog.
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
    window.previewPlaying = false;
  });
  await button("男性Aを試聴").click();
  await page.waitForFunction(() => window.previewPlaying || document.body.innerText.includes("試聴できませんでした。"));
  assert.equal(await failure.count(), 0);
  assert.equal(await page.evaluate(() => window.previewPlays), 2);
  // The playing event above also covers cache hits. Range requests can repeat.
  assert.ok(requests.slice(1).every(type => type === "media"));
  await page.keyboard.press("Escape");
  await page.locator("dialog[open]").waitFor({ state: "detached" });
  await button("練習設定").click();
  await button("男性Aを試聴").click();
  await failure.waitFor();
  assert.equal(requests.at(-1), "fetch");
});

// Count actual cold-start requests, including shared chunks pulled in by imports.
for (const [path, ready, limit] of [
  ["/", 'main a[href="/training"]', 1],
  ["/practice", 'main a[href="/practice/overtime"]', 1],
  ["/training", ".drill-item", 5],
  ["/practice/overtime", ".exercise-start", 7],
  ["/practice/endurance", ".exercise-start", 9],
  ["/practice/long-text", 'main a[href^="/practice/long-text/"]', 6],
]) {
  test(path + " で練習に不要なJSを読み込まない", async t => {
    const page = await practiceBrowser();
    t.after(() => page.close());
    const scripts = [];
    page.on("request", request => {
      const file = new URL(request.url()).pathname;
      if (file.endsWith(".js")) scripts.push(file);
    });
    await page.goto("http://localhost" + path);
    await page.locator(ready).first().waitFor();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(scripts.length > 0 && scripts.length <= limit, scripts.join(" "));
    assert.doesNotMatch(scripts.join(" "), /RoomAdminPage|GuidePage|RoomIntroPage|RankingApiPage|TermsPage|PrivacyPage|Karuta/);
    if (path === "/") assert.ok(readFileSync(join(assets, scripts[0])).length <= 500_000, "初期JSが500 kBを超えています");
  });
}

for (const [path, id, module] of [
  ["/guide/teams", "workflows", "TeamsGuidePage"],
  ["/guide/room", "packs", "RoomGuidePage"],
  ["/guide/room", "notifications", "RoomGuidePage"],
  ["/guide/room", "large-groups", "RoomGuidePage"],
  ["/guide/teams", "troubleshooting", "TeamsGuidePage"],
]) {
  test(path + "#" + id + " は本文の読み込み後に見出しをヘッダーの下に表示する", async t => {
    const page = await practiceBrowser({ width: 390, height: 450 });
    t.after(() => page.close());
    const send = Promise.withResolvers();
    await page.route("**/assets/" + module + "-*.js", async route => {
      await send.promise;
      await route.fallback();
    });
    try {
      await page.goto("http://localhost" + path + "#" + id, { waitUntil: "domcontentloaded" });
      await page.locator('main [aria-busy="true"]').waitFor();
      assert.equal(await page.locator("#" + id).count(), 0);
    } finally {
      send.resolve();
    }
    const target = page.locator("#" + id);
    await target.waitFor();
    const { top, nav } = await target.evaluate(el => ({
      top: el.getBoundingClientRect().top, nav: document.querySelector("header").getBoundingClientRect().bottom,
    }));
    assert.ok(top >= nav && top < 200, JSON.stringify({ top, nav }));
    if (id === "notifications") {
      await page.keyboard.press("Tab");
      assert.equal(await page.locator(":focus").getAttribute("href"), "/guide/teams");
    }
  });
}

test("ルーム設定ガイドの目次と基礎練習の級選択は、ヘッダー下の余白を保ってスクロールする", async t => {
  const page = await practiceBrowser({ width: 390, height: 680 });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  async function follow(control, destination) {
    await control.focus();
    await page.evaluate(() => {
      window.positions = [scrollY];
      window.addEventListener("scroll", () => window.positions.push(scrollY));
    });
    await control.press("Enter");
    await page.waitForFunction(selector => {
      const section = document.querySelector(selector);
      return Math.abs(section.getBoundingClientRect().top - parseFloat(getComputedStyle(section).scrollMarginTop)) < 2;
    }, destination);
    assert.ok(await page.evaluate(() => window.positions.some(y => y > window.positions[0] + 20 && y < scrollY - 20)));
  }
  await page.goto("http://localhost/guide/room");
  await follow(page.locator('nav a[href="#notifications"]'), "#notifications");
  assert.equal(page.url(), "http://localhost/guide/room#notifications");
  assert.equal(await page.locator(":focus").getAttribute("id"), "notifications");
  await page.keyboard.press("Tab");
  assert.equal(await page.locator(":focus").getAttribute("href"), "/guide/teams");
  await page.goto("http://localhost/training");
  const levels = page.getByRole("navigation", { name: "練習を選ぶ" });
  await follow(levels.getByRole("button").nth(3), "#" + await page.locator(".drill-grade").nth(3).getAttribute("id"));
  assert.equal(page.url(), "http://localhost/training");
  assert.equal(await page.locator(".drill-grade").nth(3).locator("h3:focus").count(), 1);
  for (const index of [0, -1]) {
    await levels.getByRole("button").nth(index).press("Enter");
    const grade = page.locator(".drill-grade").nth(index);
    assert.equal(await grade.locator("h3:focus").count(), 1);
    await page.keyboard.press("Tab");
    if (index === 0) assert.ok(await grade.locator(".drill-item").first().evaluate(el => el.contains(document.activeElement)));
    else assert.ok(await grade.evaluate(el => {
      // The usage notice is optional. Tab skips the locked lessons to the next link.
      const nextLink = [...document.links].find(link => el.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING);
      return document.activeElement === nextLink;
    }));
  }
});

for (const path of ["/terms", "/guide/room#%70acks"]) {
  test(path + " は再読み込みや「戻る」で読んでいた位置を保つ", async t => {
    const page = await practiceBrowser({ width: 390, height: 510 });
    t.after(() => page.close());
    page.setDefaultTimeout(5000);
    await page.goto("http://localhost" + path);
    const article = page.locator("main article");
    await article.waitFor();
    if (path.includes("#")) {
      await page.waitForFunction(() => Math.abs(document.getElementById("packs").getBoundingClientRect().top - 112) < 4);
    }

    await page.evaluate(() => {
      history.replaceState({ ...history.state, other: "preserved" }, "");
      window.scrollTo({ top: 500, behavior: "instant" });
    });
    // Wait for the sticky header to finish shrinking before comparing the text position.
    await page.waitForFunction(() => document.querySelector("header").getBoundingClientRect().height <= 54);
    // Scroll once more after the transition so we save the position with the short header.
    await page.evaluate(() => new Promise(resolve => {
      document.addEventListener("scrollend", () => resolve(), { once: true });
      window.scrollTo({ top: 650, behavior: "instant" });
    }));
    const top = await article.evaluate(el => el.getBoundingClientRect().top);
    const restored = async () => {
      await article.waitFor();
      await page.waitForFunction(y => document.querySelector("header").getBoundingClientRect().height <= 54
        && Math.abs(document.querySelector("main article").getBoundingClientRect().top - y) < 5, top);
      assert.equal(await page.evaluate(() => history.state?.other), "preserved");
    };
    await page.reload();
    await restored();
    // Activate without scrolling the footer into view first.
    await page.locator('footer a[href="/docs/api"]').evaluate(link => link.click());
    await page.getByRole("heading", { name: "番付APIの使い方" }).waitFor();
    await page.goBack();
    await restored();
  });
}

test("自主練のメニューで本文を取得せず、選んだ練習だけを読み込む", async t => {
  const page = await practiceBrowser();
  t.after(() => page.close());
  const scripts = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith(".js")) scripts.push(path);
  });
  await page.goto("http://localhost/practice");
  const link = page.locator('main a[href="/practice/overtime"]');
  await link.waitFor();
  assert.doesNotMatch(scripts.join(" "), /PracticePage|LongTextPage|Classics|EndurancePractice|OvertimePractice|TrainingPage|CheerSettings/);
  await link.press("Enter");
  await page.locator(".overtime-page .exercise-start").waitFor();
  assert.match(scripts.join(" "), /OvertimePractice/);
  assert.doesNotMatch(scripts.join(" "), /LongTextPage|Classics|EndurancePractice/);
});

test("基礎練習の配信ファイルが古いときは、自動更新せず手動で復帰できる", async t => {
  const page = await practiceBrowser();
  t.after(() => page.close());
  await page.route("**/assets/TrainingPage-*.js", route =>
    route.fulfill({ path: join(assets, "index.html") }), { times: 1 });
  await page.goto("http://localhost/training");
  await page.getByRole("alert").filter({ hasText: "基礎練習を読み込めませんでした" }).waitFor();
  await page.getByRole("button", { name: "ページを再読み込み" }).click();
  await page.locator(".drill-item").first().waitFor();
});

test("版の確認中に配列を変えても、復習と一覧に新しい設定を引き継ぐ", async t => {
  const page = await returningStudent({ width: 1280, height: 800 }, true, "jis");
  t.after(() => page.close());
  const path = "**/api/training/version";
  const { promise, resolve } = Promise.withResolvers();
  await page.route(path, async route => {
    await promise;
    await route.fulfill({ json: { version } });
  });
  const requested = page.waitForRequest(path);
  await page.getByRole("button", { name: /新しいお題を試す/ }).click();
  await requested;
  await page.getByRole("slider", { name: "キーボード配列" }).press("ArrowRight");
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("dakenbu_training_v2"))?.layout === "us");
  resolve();
  await page.locator(".drill-spelling input:focus").waitFor();
  assert.equal(await page.locator(".drill-keys").getAttribute("data-layout"), "us");
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("slider", { name: "キーボード配列" }).getAttribute("aria-valuetext"), "英語 US");
});

test("力だめしで間違えたキーの復習も、教材の更新後は再読み込みを待つ", async t => {
  const page = await returningStudent({ width: 1280, height: 800 }, true, "jis");
  t.after(() => page.close());
  await page.getByRole("button", { name: "4級の力だめし" }).click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("zzzz");
  for (let i = 0; i < 8; i++) await page.keyboard.type(await page.locator(".drill-spelling > div").innerText());
  const retry = page.getByRole("button", { name: "このキーを復習する" });
  await retry.waitFor();
  await page.route("**/api/training/version", route => route.fulfill({ json: { version: "0".repeat(64) } }));
  await retry.click();
  await page.getByRole("button", { name: "ページを再読み込み" }).waitFor();
  assert.equal(await retry.count(), 0);
});

test("教材の更新後は課題を始めず、読み込み直すと同じ履歴で再開できる", async t => {
  const page = await returningStudent({ width: 320, height: 568 }, true, "jis");
  t.after(() => page.close());
  const path = "**/api/training/version";
  const reload = page.getByRole("button", { name: "ページを再読み込み" });
  await page.route(path, route => route.fulfill({ json: { version: "0".repeat(64) } }));
  await page.getByRole("button", { name: /新しいお題を試す/ }).click();
  await reload.waitFor();
  assert.equal(await page.locator(".drill-practice, .drill-item").count(), 0);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("dakenbu_training_v1")).resume), "kana");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.unroute(path);
  await reload.click();
  await page.getByRole("button", { name: /続きから練習する/ }).click();
  await page.locator(".drill-spelling input:focus").waitFor();
  assert.equal(await page.locator(".drill-spelling > div").innerText(), "neko");
});

test("打鍵中に教材の更新が分かっても今の課題を終えられる。次に進むには読み込み直す", async t => {
  const page = await returningStudent({ width: 1280, height: 800 }, false, "us");
  t.after(() => page.close());
  await page.route("**/api/training/version", route => route.abort(), { times: 1 });
  await page.getByRole("button", { name: /新しいお題を試す/ }).click();
  await page.locator(".drill-spelling input:focus").waitFor();
  const keys = revised[0].words.map(w => w.guide).join("");
  await page.keyboard.type(keys[0]);
  await page.route("**/api/training/version", route => route.fulfill({ json: { version: "0".repeat(64) } }));
  const checked = page.waitForResponse("**/api/training/version");
  await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
  await checked;
  await page.keyboard.type(keys.slice(1));
  await page.locator("#training-result").waitFor();
  await page.getByRole("button", { name: "ページを再読み込み" }).waitFor();
  assert.equal(await page.getByRole("button", { name: /次のお題を復習する|もう一度/ }).count(), 0);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("dakenbu_training_v2"))?.revisions?.reach?.revision === 2);
});

for (const title of ["「っ」「ん」「きょ」を含む文", "初段の力だめし"]) {
  test(`${title}の「やり直す」も版を確認し、更新時は今の入力を保つ`, async t => {
    const page = await openTraining(false);
    t.after(() => page.close());
    page.setDefaultTimeout(4000);
    const button = name => page.getByRole("button", { name, exact: true });
    const path = "**/api/training/version";
    await button(title).click();
    const line = page.locator(".drill-spelling > div");
    const retry = button("やり直す");
    const progress = page.locator(".drill-practice progress");
    const word = async () => (await line.innerText()).replaceAll("␣", " ");
    await page.locator(".drill-spelling input:focus").waitFor();
    for (const response of ["same", "offline", "changed"]) {
      const first = await word();
      await page.keyboard.type(first[0]);
      const before = await progress.getAttribute("value");
      assert.ok(Number(before) > 0);
      await page.route(path, route => response === "offline" ? route.abort()
        : route.fulfill({ json: { version: response === "same" ? version : "0".repeat(64) } }), { times: 1 });
      await retry.click();
      if (response !== "changed") {
        await page.locator(".drill-practice progress[value='0']").waitFor();
        continue;
      }
      await retry.waitFor({ state: "detached" });
      await page.getByText("教材が更新されました。今の課題は最後まで打てます。", { exact: true }).waitFor();
      assert.equal(await progress.getAttribute("value"), before);
      assert.equal(await word(), first);
      await page.locator(".drill-spelling input:focus").waitFor();
      await page.keyboard.type(first.slice(1));
    }
    for (let i = 0; i < 10 && await line.count(); i++) await page.keyboard.type(await word());
    await page.locator("#training-result").waitFor();
    await button("ページを再読み込み").waitFor();
  });
}

async function openTraining(cheer, firstLine = false, open = practiceBrowser) {
  const page = await open({ width: 320, height: 568 });
  await page.addInitScript(({ cheer, firstLine }) => {
    if (firstLine) Math.random = () => 0;
    const progress = { guide: true, cheer, completed: [], resume: null, exams: { dan4: ["solo"] } };
    localStorage.setItem("dakenbu_training_v1", JSON.stringify(progress));
    localStorage.setItem("dakenbu_training_v2", JSON.stringify(progress));
    localStorage.setItem("dakenbu_sound_enabled", "false");
  }, { cheer, firstLine });
  await page.goto("http://localhost/training");
  return page;
}

for (const [width, height] of [[320, 568], [1280, 720]]) {
  test(`基礎練習の開始前後で打鍵音と設定が枠の右上にあり、応援オフでも説明が見える（幅${width}px）`, async t => {
    const page = await practiceBrowser({ width, height });
    t.after(() => page.close());
    await page.goto("http://localhost/training");
    const sheet = page.locator(".drill-sheet");
    const settings = sheet.getByRole("button", { name: "練習設定" });
    const sound = sheet.getByRole("button", { name: /打鍵音/ });
    await settings.waitFor();
    const before = await practiceToolsPosition(sheet);
    await settings.click();
    const cheer = page.getByRole("switch", { name: "応援" });
    assert.equal(await cheer.getAttribute("aria-checked"), "false");
    const note = await cheer.evaluate(button => {
      const help = document.getElementById(button.getAttribute("aria-describedby"));
      const footer = button.closest("dialog").querySelector("footer");
      return { text: help.innerText, visible: help.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top };
    });
    assert.match(note.text, /文字.*応援.*「ヤジあり」/);
    assert.ok(note.visible);
    await page.keyboard.press("Escape");
    await sound.click();
    assert.deepEqual(await practiceToolsPosition(sheet), before);
    await page.getByRole("button", { name: "仮入部を始める" }).click();
    const field = page.locator(".drill-spelling input:focus");
    await field.waitFor();
    assert.deepEqual(await practiceToolsPosition(sheet), before);
    await page.keyboard.type("f");
    await sound.click();
    assert.ok(await field.isVisible());
    await settings.click();
    await page.getByRole("button", { name: "完了" }).click();
    await field.waitFor();
    await page.keyboard.type("j");
    assert.equal(await sheet.locator("progress").getAttribute("value"), "2");
  });
}

test("ヤジありの長い台詞が出ても次のお題とキーボードの位置が変わらない", async t => {
  const page = await openTraining(true, true);
  t.after(() => page.close());
  const button = name => page.getByRole("button", { name, exact: true });
  await button("練習設定").click();
  assert.equal(await button("ふつう").getAttribute("aria-pressed"), "true");
  await button("ヤジあり").click();
  await button("完了").click();
  const lesson = course.flatMap(stage => stage.lessons).find(item => item.id === "middle");
  const keys = lesson.words.map(word => word.guide).join("");
  await button(lesson.title).click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.setViewportSize({ width: 480, height: 720 });
  const position = () => page.locator(".drill-next p, .drill-practice .drill-keys").evaluateAll(
    elements => elements.map(el => el.getBoundingClientRect().top));
  await page.evaluate(() => { performance.now = () => 1000; });
  await page.keyboard.type("zzz");
  const bubble = page.locator(".drill-cheer");
  assert.equal(await bubble.textContent(), "ヘイヘイヘイヘーイ！");
  await page.evaluate(() => { performance.now = () => 4000; });
  await page.keyboard.type(keys.slice(0, 9));
  assert.equal(await bubble.textContent(), "おっ、やるじゃん！");
  const before = await position();
  await page.evaluate(() => { performance.now = () => 7000; });
  await page.keyboard.type(keys[9]);
  assert.equal(await bubble.textContent(), "ちょっと待って、うまくない？");
  assert.deepEqual(await position(), before);
});

test("幅320pxでも共通ヘッダーのロゴと操作ボタンが縮小前後で折り返さない", async t => {
  const page = await openTraining(false);
  t.after(() => page.close());
  const banner = page.getByRole("banner");
  await page.locator(".drill-item").first().waitFor();
  const expanded = await banner.evaluate(header => header.getBoundingClientRect().height);
  for (const width of [320, 330, 359, 360, 375]) {
    await page.setViewportSize({ width, height: 568 });
    for (const y of [100, 0]) {
      await page.evaluate(top => window.scrollTo({ top, behavior: "instant" }), y);
      await page.waitForFunction(({ top, expanded }) => {
        const header = document.querySelector("header");
        const height = header.getBoundingClientRect().height;
        return (top ? height < expanded : height === expanded) && !header.getAnimations({ subtree: true }).length;
      }, { top: y, expanded });
      const singleRow = await banner.evaluate(header => {
        const brand = header.querySelector("a");
        const nav = header.querySelector("nav");
        const title = brand.querySelector(".font-black");
        return brand.getBoundingClientRect().right <= nav.getBoundingClientRect().left &&
          nav.getBoundingClientRect().right <= innerWidth &&
          [title, ...nav.children].every(el => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return range.getClientRects().length === 1;
          });
      });
      assert.ok(singleRow, `幅${width}px、スクロール位置${y}px`);
    }
  }
});

function checkLayout(initialTop) {
  const practice = document.querySelector(".drill-practice");
  const field = practice.querySelector(".drill-spelling");
  const hint = practice.querySelector("#drill-hint");
  const tip = practice.querySelector('[role="status"]:not(.drill-cheer)');
  if (scrollY || document.documentElement.scrollWidth > innerWidth) return "スクロールが発生";
  if (document.activeElement !== field.querySelector("input")) return "入力欄からフォーカスが移動";
  const top = field.getBoundingClientRect().top;
  if (top !== initialTop) return `入力欄の位置が変化（${initialTop}px → ${top}px）`;
  for (const el of [field, hint, tip]) {
    const box = el.getBoundingClientRect();
    if (!box.height || box.top < 0 || box.bottom > innerHeight || el.scrollHeight > el.clientHeight) {
      return `${el.textContent} 下端 ${box.bottom}px`;
    }
  }
}

const revised = course.filter(s => [4, 3, 2].includes(s.grade)).flatMap(s => s.lessons);
async function returningStudent(viewport, guide, layout, context) {
  const page = await practiceBrowser(viewport, context);
  page.setDefaultTimeout(5000);
  await page.addInitScript(({ completed, guide, layout }) => {
    if (localStorage.getItem("dakenbu_training_v1")) return;
    const progress = { guide, layout, cheer: true, completed, resume: "kana", exams: { test2: ["solo"] } };
    localStorage.setItem("dakenbu_training_v1", JSON.stringify(progress));
    localStorage.setItem("dakenbu_sound_enabled", "false");
  }, { completed: ["intro", ...revised.map(l => l.id)], guide, layout });
  await page.goto("http://localhost/training");
  await page.getByRole("complementary", { name: "練習の更新" }).waitFor();
  return page;
}

for (const [width, height] of [[320, 568], [320, 800], [1280, 800]]) {
  test(`${width}×${height} で4〜2級の全558打を復習する（JIS・US、ガイドあり・なし）`, async t => {
    async function complete(layout, guide) {
      const page = await returningStudent({ width, height }, guide, layout);
      t.after(() => page.close());
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const button = name => page.getByRole("button", { name });
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      assert.equal(await fits(), true);
      assert.match(await page.locator("button:focus").innerText(), /続きから練習する/);
      await button(/新しいお題を試す/).click();
      let keys = 0, edges = 0;
      for (const [i, { title, words }] of revised.entries()) {
        await page.locator(".drill-spelling input:focus").waitFor();
        assert.match(await page.locator(".drill-title").innerText(), new RegExp(title));
        for (const [index, word] of words.entries()) {
          const actual = await page.locator(".drill-spelling > div").evaluate(line => ({
            word: line.textContent,
            next: document.querySelector(".drill-next p > span").textContent,
            cue: document.querySelector(".drill-next b")?.textContent,
            focus: document.activeElement === document.querySelector(".drill-spelling input"),
            fits: line.clientHeight <= Math.ceil(parseFloat(getComputedStyle(line).lineHeight)) &&
              line.scrollWidth <= line.clientWidth && document.documentElement.scrollWidth <= innerWidth,
          }));
          const cue = guide && word.transition ? [...word.transition.toUpperCase()].join(" → ") : undefined;
          assert.deepEqual(actual, { word: word.guide, next: words[index + 1]?.guide ?? "これで最後",
            cue, focus: true, fits: true }, `${title} ${word.guide} ${layout} guide=${guide}`);
          if (actual.cue) edges++;
          await page.keyboard.type(word.guide);
          keys += word.guide.length;
        }
        await page.locator("#training-result").waitFor();
        assert.equal(await fits(), true, title);
        assert.equal(await page.getByText("100.0%", { exact: true }).count(), 1);
        assert.match(await page.locator("button:focus").innerText(),
          i === revised.length - 1 ? /練習一覧へ/ : /次のお題を復習する/);
        await page.keyboard.press("Space");
      }
      await button(/続きから練習する/).waitFor();
      await page.getByText("お題更新", { exact: true }).first().waitFor({ state: "detached" });
      await page.waitForFunction(items => {
        const saved = JSON.parse(localStorage.getItem("dakenbu_training_v2"));
        return items.every(({ id, revision }) => saved?.revisions?.[id]?.revision === revision && saved.lastMisses[id] === 0);
      }, revised.map(({ id, revision }) => ({ id, revision })));
      await page.reload();
      await button(/続きから練習する/).waitFor();
      assert.equal(await page.getByText("お題更新", { exact: true }).count(), 0);
      assert.equal(await page.getByText("腕前　2級（ガイドなし）", { exact: true }).count(), 1);
      assert.equal(await page.locator(".drill-sheet h2:not(dialog h2)").innerText(), "ひらがなとローマ字");
      assert.deepEqual([keys, edges, errors], [558, guide ? 13 : 0, []]);
    }
    await Promise.all(["jis", "us"].flatMap(layout => [true, false].map(guide => complete(layout, guide))));
  });
}

test("初段から五段の44課題を打ち、反復直後の下線・次のお題・追加課題の再開先を確かめる", async t => {
  const items = course.filter(s => s.dan).flatMap(s => s.lessons);
  async function complete(layout, width, height, guide) {
    const page = await practiceBrowser({ width, height });
    t.after(() => page.close());
    page.setDefaultTimeout(6000);
    await page.addInitScript(({ layout, guide, resume }) => {
      if (localStorage.getItem("dakenbu_training_v2")) return;
      const p = JSON.stringify({ layout, guide, cheer: guide && layout === "jis", resume,
        completed: ["intro"], exams: { dan4: ["solo"] } });
      localStorage.setItem("dakenbu_training_v1", p);
      localStorage.setItem("dakenbu_training_v2", p);
      localStorage.setItem("dakenbu_sound_enabled", "false");
    }, { layout, guide, resume: items[0].id });
    await page.goto("http://localhost/training");
    const resume = page.getByRole("button", { name: /続きから練習する/ });
    await resume.click();
    await page.evaluate(() => document.fonts.ready);
    for (const [i, lesson] of items.entries()) {
      await page.locator(".drill-spelling input:focus").waitFor();
      assert.ok((await page.locator(".drill-title").innerText()).endsWith(lesson.title));
      let positions;
      for (const [j, word] of lesson.words.entries()) {
        const actual = await page.locator(".drill-spelling > div").evaluate(line => ({
          word: line.textContent,
          next: document.querySelector(".drill-next p > span").textContent,
          marked: line.querySelector(".underline")?.textContent,
          focus: document.activeElement === document.querySelector(".drill-spelling input"),
          positions: [line.parentElement.getBoundingClientRect().top,
            document.querySelector(".drill-keys")?.getBoundingClientRect().top ?? null],
          fits: line.scrollWidth <= line.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
            !scrollY && document.querySelector(".drill-practice [role=status]:not(.drill-cheer)").getBoundingClientRect().bottom <= innerHeight,
        }));
        const show = text => text.replaceAll(" ", "␣");
        const pair = lesson.words[j - 1]?.drill;
        // The cursor itself marks character one when a pair starts the word.
        const from = guide && pair ? [...word.guide].findIndex((k, n) =>
          k + word.guide[n + 1] === pair || k + word.guide[n + 1] === pair[1] + pair[0]) : -1;
        const marked = from < 0 ? undefined : show(word.guide.slice(Math.max(1, from), from + 2));
        positions ??= actual.positions;
        assert.equal(positions[1] !== null, guide);
        assert.deepEqual(actual, { word: show(word.guide), next: show(lesson.words[j + 1]?.target ?? "これで最後"),
          marked, positions, focus: true, fits: true }, `${lesson.id} ${word.guide} ${layout} guide=${guide}`);
        await page.keyboard.type(word.guide);
      }
      await page.locator("#training-result").waitFor();
      assert.equal(await page.getByText("100.00%", { exact: true }).count(), 1);
      if (i === 0) {
        await page.waitForFunction(id => JSON.parse(localStorage.getItem("dakenbu_training_v2")).resumeLesson === id, items[1].id);
        await page.reload();
        await resume.click();
      } else if (i + 1 < items.length) {
        // The score is visible before the progress write has finished.
        await page.locator("button[aria-describedby=training-result]:focus").waitFor();
        await page.keyboard.press("Space");
      }
    }
    await page.waitForFunction(ids => {
      const p = JSON.parse(localStorage.getItem("dakenbu_training_v2"));
      return p.resume === "dan5" && ids.every(id => p.completed.includes(id) && p.lastMisses[id] === 0);
    }, items.map(l => l.id));
  }
  await Promise.all([complete("jis", 320, 568, true), complete("us", 1280, 800, true),
    complete("jis", 1280, 800, false), complete("us", 320, 568, false)]);
});

test("一覧や復習結果に移る前の長押しを引き継がず、Space と Enter を押し直すと進む", async t => {
  for (const key of ["Space", "Enter"]) {
    for (const finish of [false, true]) {
      const page = await returningStudent({ width: 1024, height: 800 }, true, "jis");
      t.after(() => page.close());
      const button = name => page.getByRole("button", { name });
      const field = page.locator(".drill-spelling input:focus");
      await button(/新しいお題を試す/).click();
      await field.waitFor();
      await page.keyboard.down(key);
      if (finish) await page.keyboard.type(revised[0].words.map(w => w.guide).join(""));
      else await button("中断して一覧へ").click();
      const action = finish ? /次のお題を復習する/ : /続きから練習する/;
      await button(action).waitFor();
      assert.match(await page.locator("button:focus").innerText(), action);
      await page.keyboard.down(key);
      await page.keyboard.up(key);
      assert.equal(await field.count(), 0, `${key} の長押しで次の練習が始まった`);
      assert.match(await page.locator("button:focus").innerText(), action);
      await page.keyboard.press(key);
      await field.waitFor();
      assert.equal(await page.locator(".drill-spelling > div").innerText(), finish ? revised[1].words[0].guide : "neko");
    }
  }
});

test("別タブの非表示、復習の完了、通常の再開先と消去を反映する", async t => {
  const context = await browser.newContext({ viewport: { width: 1080, height: 800 }, locale: "ja-JP", serviceWorkers: "block" });
  t.after(() => context.close());
  const a = await returningStudent(undefined, true, "jis", context);
  const b = await practiceBrowser(undefined, context);
  b.setDefaultTimeout(5000);
  await b.goto("http://localhost/training");
  const notice = page => page.getByRole("complementary", { name: "練習の更新" });
  const row = (page, title) => page.locator("button.drill-item").filter({ hasText: title });
  await notice(b).waitFor();
  await notice(a).getByRole("button", { name: /新しいお題/ }).click();
  await notice(b).getByRole("button", { name: "閉じる" }).click();
  await a.locator(".drill-spelling input:focus").waitFor();
  await a.keyboard.type(revised[0].words.map(w => w.guide).join(""));
  await a.getByRole("button", { name: /次のお題を復習する/ }).waitFor();
  await row(b, revised[0].title).getByText("お題更新").waitFor({ state: "detached" });
  await b.getByRole("button", { name: /続きから練習する/ }).click();
  await b.locator(".drill-spelling input:focus").waitFor();
  await b.getByRole("button", { name: "中断して一覧へ" }).click();
  await b.getByRole("button", { name: "ひらがなとローマ字", exact: true }).click();
  await b.locator(".drill-spelling input:focus").waitFor();
  await b.keyboard.type(course.flatMap(s => s.lessons).find(l => l.id === "kana").words.map(w => w.guide).join(""));
  await b.locator("#training-result").waitFor();
  await a.getByText(/「前回の続き」は「長音/).waitFor();
  await a.getByRole("button", { name: /次のお題を復習する/ }).click();
  await a.locator(".drill-spelling input:focus").waitFor();
  await b.getByRole("button", { name: "練習一覧へ" }).click();
  b.once("dialog", dialog => dialog.accept());
  await b.getByRole("button", { name: "基礎練習の記録を消す" }).click();
  await a.getByRole("button", { name: "仮入部を始める" }).waitFor();
  await notice(a).waitFor({ state: "detached" });
  assert.equal(await a.evaluate(() => JSON.parse(localStorage.getItem("dakenbu_training_v2")).revisions), undefined);
});

for (const cheer of [false, true]) {
  test(`320×568 で日本語練習の説明文が打鍵中も画面に収まる（応援${cheer ? "あり" : "なし"}）`, async t => {
    const page = await openTraining(cheer);
    t.after(() => page.close());
    // Start from a scrolled list so the navbar expands during the first keystrokes.
    const first = page.getByRole("button", { name: lessons[0].title, exact: true });
    const expanded = await page.getByRole("banner").evaluate(el => el.getBoundingClientRect().height);
    await first.evaluate(el => el.scrollIntoView({ block: "center" }));
    await page.waitForFunction(height => {
      const header = document.querySelector("header");
      return header.getBoundingClientRect().height < height && !header.getAnimations({ subtree: true }).length;
    }, expanded);
    for (const { title, words } of lessons) {
      await page.getByRole("button", { name: title, exact: true }).click();
      await page.locator(".drill-practice .drill-keys").waitFor();
      await page.locator(".drill-spelling input:focus").waitFor();
      assert.equal(await page.locator(".drill-cheer").count(), Number(cheer));
      const lessonTop = await page.locator(".drill").evaluate(el => el.getBoundingClientRect().top);
      assert.equal(lessonTop, expanded, `${title} の上にヘッダーの高さを確保`);
      const initialTop = await page.locator(".drill-spelling").evaluate(el => el.getBoundingClientRect().top);
      for (const { target, guide } of words) {
        // The finger hint can grow to two lines in the middle of a word.
        for (const key of guide) {
          const problem = await page.evaluate(checkLayout, initialTop);
          assert.equal(problem, undefined, `${title}「${target}」${key} の入力前　${problem}`);
          await page.keyboard.type(key);
        }
      }
      await page.getByRole("button", { name: "練習一覧へ" }).click();
    }
  });
}

for (const stage of [course[0], course.find(stage => stage.dan === 5)]) {
  test(`${stage.dan ? "段" : "級"}の応援は長い次題の右に収まり、表示時に次題を動かさない`, async t => {
    const page = await openTraining(true);
    t.after(() => page.close());
    await page.getByRole("button", { name: stage.lessons[0].title, exact: true }).click();
    await page.locator(".drill-cheer").waitFor();
    for (const width of [320, 480, 767, 768, 1024]) {
      await page.setViewportSize({ width, height: 720 });
      // Force a long unbroken preview and a full bubble without waiting for a random cue.
      const result = await page.locator(".drill-next").evaluate(row => {
        const prompt = row.querySelector("p");
        prompt.querySelector("span").textContent = "measurement_value_2026".repeat(3);
        const before = prompt.getBoundingClientRect();
        const bubble = document.createElement("span");
        bubble.textContent = "キーボードも照れてます。";
        row.querySelector(".drill-cheer").append(bubble);
        const after = prompt.getBoundingClientRect();
        const box = bubble.getBoundingClientRect();
        const bounds = row.getBoundingClientRect();
        const ok = after.left === before.left && after.top === before.top && after.width === before.width
          && prompt.scrollWidth <= prompt.clientWidth && after.right < box.left
          && Math.abs(box.right - bounds.right) < 1 && bubble.scrollWidth <= bubble.clientWidth
          && document.documentElement.scrollWidth <= innerWidth;
        bubble.remove();
        return ok;
      });
      assert.ok(result, `画面幅 ${width}px`);
    }
  });
}
