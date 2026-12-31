// Run after npm run build. All pages use a disposable local Worker and D1.
import assert from "node:assert/strict";
import { CHALLENGE_IDS, CHALLENGES, OPEN_WEEKLY_ENABLED } from "../src/shared/challenges.ts";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { buildCheerFixtures } from "./cheer-fixtures.mjs";
import { signSessionToken } from "../src/worker/lib/crypto.ts";
import { localWorker, migrateTestDatabase, sessionSecret } from "./local-worker.mjs";
import { checkStage, practiceToolsPosition, waitingGeometry } from "./typing-stage.mjs";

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

const homeSnapshots = process.env.HOME_LAYOUT_SNAPSHOTS;

async function openHome(t, { touch = false, clock = false, assets } = {}) {
  const page = await browser.newPage({ locale: "ja-JP", hasTouch: touch, isMobile: touch });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  if (clock) await page.clock.install();
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (assets && route.request().isNavigationRequest()) return route.fulfill({ path: join(assets, "index.html") });
    if (assets && url.pathname.startsWith("/assets/")) return route.fulfill({ path: join(assets, url.pathname) });
    return route.continue();
  });
  await page.goto(origin + "/");
  const trial = page.getByRole("button", { name: "日常のことばで試す" });
  const course = page.locator('main a[href="/open/often"]');
  await trial.waitFor();
  await page.locator(".home-picture").evaluate(image => image.decode());
  return { page, trial, course };
}

async function resizeHome(page, width, height) {
  await page.setViewportSize({ width, height });
  // Check for overflow even during the wordmark transition, then let the
  // browser deliver matchMedia changes before checking visual and Tab order.
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function checkBodyActions(page, actions, primary) {
  let previous;
  for (const action of actions) {
    const box = await action.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= page.viewportSize().width, String(action));
    if (previous) assert.ok(box.y >= previous.y + previous.height || box.x >= previous.x + previous.width, String(action));
    previous = box;
    if (action === primary) {
      assert.ok(await action.evaluate(el => el.matches(".btn-keycap") && getComputedStyle(el).boxShadow !== "none"));
    } else {
      assert.ok(await action.evaluate(el => {
        const label = el.querySelector(":scope > span:only-child");
        return el.matches(".action-link") && label && getComputedStyle(label).borderBottomWidth === "1px" &&
          el.getBoundingClientRect().height >= 44 && getComputedStyle(el).boxShadow === "none";
      }), String(action));
    }
  }
  await actions[0].focus();
  for (const action of actions.slice(1)) {
    await page.keyboard.press("Tab");
    assert.ok(await action.evaluate(el => el === document.activeElement), String(action));
  }
}

async function landed(page, id) {
  await page.waitForFunction(id => {
    const section = document.getElementById(id);
    return section && Math.abs(section.getBoundingClientRect().top - parseFloat(getComputedStyle(section).scrollMarginTop)) < 2;
  }, id);
}

async function captureIntro(page, prefix, width, height) {
  if (!homeSnapshots) return;
  const room = await page.locator("#room-guide").boundingBox();
  const clip = { x: 0, y: 0, width, height: Math.ceil(room.y + room.height) + 8 };
  // Keep the crop in one viewport to avoid repeating the sticky header across screenshot tiles.
  await page.setViewportSize({ width, height: clip.height + 120 });
  await page.screenshot({ path: `${homeSnapshots}/${prefix}-${width}.jpg`, clip, animations: "disabled", quality: 90 });
  await page.setViewportSize({ width, height });
}

test("トップの腕試しと公開コースが画面に収まり、藤本研の説明をたどれる", async t => {
  const { page, trial, course } = await openHome(t);
  const art = await page.locator(".home-scene").evaluateAll(steps => steps.map(step => getComputedStyle(step).backgroundImage));
  assert.equal(art.length, 3);
  assert.ok(art.every(image => image.includes(".webp")));
  for (const [width, height] of [[1280, 720], [768, 900], [640, 800], [639, 800], [390, 844], [360, 740], [320, 568]]) {
    await resizeHome(page, width, height);
    const card = await course.boundingBox();
    const button = await trial.boundingBox();
    await practiceToolsPosition(page.locator(".home-demo"));
    assert.ok(card.y + card.height <= height, `幅${width}pxで物理あるあるが画面外`);
    assert.equal(card.y < button.y, width < 640);
    assert.ok(await course.getByText(/^「.+」$/).evaluate(el => el.offsetHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1),
      `幅${width}pxで短いお題が折り返します`);
    assert.ok(await page.locator(".home-shortcut").isVisible());
    await captureIntro(page, "home", width, height);
  }
  await page.getByRole("link", { name: "仲間と使う" }).click();
  await page.waitForURL(origin + "/#room-guide");
  await landed(page, "room-guide");
  const heading = await page.locator("#room-heading").boundingBox();
  assert.ok(heading.y >= (await page.locator("header").first().boundingBox()).height && heading.y < 180);
  await page.getByRole("link", { name: "打鍵部（だけんぶ）" }).click();
  await page.waitForURL(origin + "/");
  await page.waitForFunction(() => scrollY === 0);
  await trial.click();
  await page.getByText("最初の1打で計測開始").waitFor();
  await practiceToolsPosition(page.locator(".demo-head"));
  assert.equal(await page.locator(".tracking-wider").innerText(), "ohayougozaimasu");
  await page.keyboard.press("Escape");
  await trial.waitFor();
  await page.setViewportSize({ width: 1280, height: 720 });
  const options = page.getByRole("button", { name: "お題を選ぶ", exact: true });
  await options.click();
  const academic = page.getByRole("button", { name: "論文・レポート", exact: true });
  await academic.click();
  const preview = await page.locator(".home-demo [aria-live] .font-mono").innerText();
  await page.keyboard.press("Space");
  await page.getByText("最初の1打で計測開始").waitFor();
  assert.equal(await page.locator(".tracking-wider").innerText(), preview);
  await page.keyboard.press("Escape");
  await options.focus();
  await page.keyboard.press("Space");
  await academic.waitFor();
  await academic.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  assert.equal(await academic.getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "練習設定" }).press("Enter");
  const settings = page.getByRole("dialog");
  await settings.waitFor();
  for (const width of [639, 640, 390, 1280]) {
    await resizeHome(page, width, 800);
    assert.ok(await settings.evaluate(el => el.matches(":modal") && el.contains(document.activeElement)),
      `幅${width}pxで設定ダイアログの外に操作が移りました`);
  }
  await settings.getByRole("switch").first().press("Space");
  await settings.getByRole("switch").first().press("Enter");
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "hidden" });
  assert.equal(await options.getAttribute("aria-expanded"), "true");
  for (const name of [/打鍵音/, "練習設定"]) {
    await page.locator(".home-demo").getByRole("button", { name }).click();
    if (name === "練習設定") await page.getByRole("button", { name: "設定を閉じる" }).click();
    await page.keyboard.press("Space");
    await page.getByText("最初の1打で計測開始").waitFor();
    await page.keyboard.press("Escape");
    await options.click();
  }
  await page.getByRole("button", { name: "このお題で試す" }).press("Enter");
  await page.getByText("最初の1打で計測開始").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator(".tracking-wider").innerText(), preview, "画面を回転しても第1問を保ちます");
});

test("ページ内リンクは途中を通って移動し、同じリンクの再選択や戻る・進むにも対応する", async t => {
  const { page } = await openHome(t);
  const guide = page.getByRole("link", { name: "使い方", exact: true });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => {
    window.positions = [];
    window.addEventListener("scroll", () => window.positions.push(scrollY));
  });
  await guide.click();
  await landed(page, "how-to");
  assert.ok(await page.evaluate(() => window.positions.some(y => y > 0 && y < scrollY - 20)));
  const count = await page.evaluate(() => history.length);
  await page.evaluate(() => scrollTo(0, 350));
  await guide.click();
  await landed(page, "how-to");
  assert.equal(await page.evaluate(() => history.length), count);
  await page.getByRole("link", { name: "仲間と使う" }).click();
  await landed(page, "room-guide");
  await page.goBack();
  await page.waitForURL(origin + "/#how-to");
  await landed(page, "how-to");
  await page.goForward();
  await page.waitForURL(origin + "/#room-guide");
  await landed(page, "room-guide");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const offset = await guide.evaluate(link => {
    link.click();
    const target = document.getElementById("how-to");
    return target.getBoundingClientRect().top - parseFloat(getComputedStyle(target).scrollMarginTop);
  });
  assert.ok(Math.abs(offset) < 2);
});

test("使い方の直リンクを開くと目次が見え、Tabで最初の体験を選べる", async t => {
  const { page, trial } = await openHome(t);
  for (const [width, height] of [[1280, 860], [320, 568]]) {
    await resizeHome(page, width, height);
    await page.goto("about:blank");
    await page.goto(origin + "/#how-to");
    await trial.waitFor();
    await page.waitForFunction(() => document.querySelector("header").offsetHeight <= 53);
    const guide = page.locator("#how-to");
    const bounds = await guide.boundingBox();
    assert.ok(bounds.y + bounds.height <= height && (await guide.getByRole("heading").boundingBox()).y >= 53);
    await page.keyboard.press("Tab");
    assert.ok(await guide.getByRole("button").first().evaluate(el => el === document.activeElement));
  }
});

test("ヘッダーの使い方から記録を残さずに打ち、変更した音がそのまま腕試しに反映される", async t => {
  const { page, trial } = await openHome(t);
  const nav = page.getByRole("link", { name: "使い方", exact: true });
  const guide = page.getByRole("region", { name: "使い方：打鍵部の作法" });
  const dialog = page.getByRole("dialog");
  const options = guide.locator("li button");
  const saved = () => page.evaluate(() => JSON.stringify(localStorage));
  const initial = await saved();
  for (const width of [320, 361, 390, 768, 1280]) {
    await resizeHome(page, width, 720);
    const logo = await page.getByRole("link", { name: "打鍵部（だけんぶ）" }).boundingBox();
    const link = await nav.boundingBox();
    assert.ok(link.x >= logo.x + logo.width && link.height >= 44);
    assert.equal(await nav.evaluate(el => el.parentElement.clientHeight), link.height);
  }
  await nav.press("Enter");
  await page.waitForURL(origin + "/#how-to");
  await landed(page, "how-to");
  await page.waitForFunction(() => document.querySelector("header").offsetHeight <= 53);
  const heading = await guide.getByRole("heading").boundingBox();
  assert.ok(heading.y >= 53 && heading.y < 160);
  await page.keyboard.press("Tab");
  assert.ok(await options.first().evaluate(el => el === document.activeElement));
  await page.keyboard.press("Space");
  assert.equal(await dialog.getByRole("heading").innerText(), "ローマ字の打ち方を試す");
  assert.equal(await dialog.evaluate(el => document.getElementById(el.getAttribute("aria-describedby")).innerText),
    "表示されるローマ字は一例です。\n下の打ち方はどれも正解です。");
  const examples = dialog.getByRole("group", { name: "試す文字を選ぶ" });
  const textbox = dialog.getByRole("textbox");
  const feedback = dialog.getByRole("status");
  await page.keyboard.type("x");
  assert.match(await feedback.innerText(), /もう一度/);
  for (const [kana, spellings] of Object.entries({
    し: ["shi", "si", "ci"], ち: ["chi", "ti"], つ: ["tsu", "tu"], ふ: ["fu", "hu"],
  })) {
    const choice = examples.getByRole("button", { name: new RegExp("^" + kana) });
    assert.ok((await choice.innerText()).includes(spellings.join("／")));
    if (kana !== "し") {
      await choice.click();
      assert.equal(await textbox.inputValue(), "");
    }
    assert.equal(await choice.getAttribute("aria-pressed"), "true");
    assert.equal(await textbox.getAttribute("aria-label"), kana + "をローマ字で入力");
    assert.equal(await textbox.getAttribute("placeholder"), spellings[0]);
    for (const keys of spellings) {
      await page.keyboard.type(keys);
      assert.equal(await textbox.inputValue(), keys);
      assert.match(await feedback.innerText(), /正解/);
    }
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await options.first().evaluate(el => el === document.activeElement));

  await resizeHome(page, 320, 568);
  const press = name => dialog.getByRole("button", { name, exact: true }).click();
  await options.first().click();
  await press("S");
  await press("I");
  assert.match(await dialog.getByRole("status").innerText(), /正解/);
  await press("打ち直す");
  assert.equal(await dialog.getByRole("textbox").inputValue(), "");
  await press("目次に戻る");
  assert.equal(await saved(), initial);
  await options.nth(1).click();
  assert.equal(await dialog.getByRole("heading").innerText(), "打鍵音を変更する");
  assert.equal(await dialog.getByRole("button", { name: "練習設定" }).count(), 0);
  assert.match(await dialog.innerText(), /練習画面では\s*「\s*練習設定」から変更できます。/);
  assert.equal(await saved(), initial);
  const keyboards = dialog.getByRole("group", { name: "打鍵音の種類" });
  assert.ok((await keyboards.boundingBox()).y < (await dialog.locator(".misses").boundingBox()).y);
  for (const [name, key] of [["メカニカル", "mechanical"], ["静電容量式", "capacitive"], ["パンタグラフ", "pantograph"]]) {
    const choice = keyboards.getByRole("button", { name: new RegExp(name) });
    await choice.click();
    assert.equal(await choice.getAttribute("aria-pressed"), "true");
    assert.equal(await page.evaluate(() => localStorage.getItem("dakenbu_sound_keyboard")), key);
  }
  await press("ポン");
  assert.equal(await page.evaluate(() => localStorage.getItem("dakenbu_sound_miss")), "pop");
  await press("なし");
  assert.match(await dialog.getByRole("status").innerText(), /正しく打ったときだけ/);
  assert.equal(await dialog.getByRole("button", { name: "正しく打った音を試す" }).count(), 0);
  const sound = dialog.getByRole("switch", { name: "打鍵音" });
  await sound.click();
  assert.equal(await sound.getAttribute("aria-checked"), "false");
  await press("目次に戻る");
  const board = page.locator(".home-demo");
  assert.equal(await board.locator(".practice-tools [aria-pressed]").getAttribute("aria-pressed"), "false");
  await board.getByRole("button", { name: "練習設定" }).click();
  assert.match(await keyboards.locator('[aria-pressed="true"]').innerText(), /パンタグラフ/);
  assert.equal(await dialog.locator(".misses [aria-pressed=true]").innerText(), "なし");
  await keyboards.getByRole("button", { name: /静電容量式/ }).click();
  await press("ブッ");
  await press("完了");
  await options.nth(1).click();
  assert.match(await keyboards.locator('[aria-pressed="true"]').innerText(), /静電容量式/);
  assert.equal(await dialog.locator(".misses [aria-pressed=true]").innerText(), "ブッ");
  assert.equal(await dialog.getByRole("switch", { name: "打鍵音" }).getAttribute("aria-checked"), "false");
  await press("使い方を閉じる");
  assert.ok(await trial.isVisible());
  assert.equal(await page.locator(".demo-stage").count(), 0);
  await page.reload();
  await trial.waitFor();
  assert.equal(await board.locator(".practice-tools [aria-pressed]").getAttribute("aria-pressed"), "false");
});

test("使い方で文字を切り替えると、画面のキーと次の打ち方も切り替わる", async t => {
  const { page } = await openHome(t, { touch: true });
  await resizeHome(page, 320, 568);
  await page.getByRole("button", { name: "ローマ字の打ち方を試す" }).tap();
  const dialog = page.getByRole("dialog");
  const examples = dialog.getByRole("group", { name: "試す文字を選ぶ" });
  for (const width of [390, 375, 320]) {
    await resizeHome(page, width, 568);
    assert.ok(await examples.locator(".font-mono").evaluateAll(items =>
      items.length === 4 && items.every(el => el.offsetHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1)),
      `幅${width}pxで打ち方の例が折り返します`);
  }
  const press = name => dialog.getByRole("button", { name, exact: true }).tap();
  const feedback = dialog.getByRole("status");
  for (const [kana, first, next, last] of [["し", "S", "h か i", "I"], ["ち", "T", "i", "I"],
    ["つ", "T", "s か u", "U"], ["ふ", "H", "u", "U"]]) {
    await dialog.getByRole("button", { name: new RegExp("^" + kana) }).tap();
    assert.ok(await dialog.getByRole("textbox").evaluate(el => el !== document.activeElement && el.value === ""));
    await press(first);
    assert.ok((await feedback.innerText()).includes("次は " + next));
    await press(last);
    assert.match(await feedback.innerText(), /正解/);
    const box = await feedback.boundingBox();
    assert.ok(box.y + box.height <= (await dialog.locator("footer").boundingBox()).y);
    assert.ok(await dialog.evaluate(el => el.scrollTop === 0 && el.scrollWidth <= el.clientWidth));
  }
});

test("幅320pxでも打鍵音の変更から練習設定の案内までがフッターの上に収まる", async t => {
  const { page } = await openHome(t, { touch: true });
  await resizeHome(page, 320, 568);
  await page.getByRole("button", { name: "打鍵音を変更する" }).tap();
  const dialog = page.getByRole("dialog");
  const box = await dialog.getByText(/練習画面では/).boundingBox();
  assert.ok(box.y + box.height <= (await dialog.locator("footer").boundingBox()).y);
  assert.ok(await dialog.getByRole("group", { name: "打鍵音の種類" }).getByRole("button")
    .evaluateAll(choices => choices.length === 3 && choices.every(el => el.offsetHeight >= 44)));
  assert.ok(await dialog.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth));
});

test("ローマ字入力ガイドを使い方から開き、別の打ち方、分解入力、単語を同じ判定で試せる", async t => {
  const { page } = await openHome(t);
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "ローマ字の打ち方を試す" }).click();
  await dialog.getByRole("link", { name: /ローマ字入力ガイド/ }).press("Enter");
  await page.waitForURL(origin + "/guide/romaji");
  const title = page.getByRole("heading", { level: 1, name: "ローマ字入力ガイド" });
  await title.waitFor();
  assert.equal(await page.title(), "ローマ字入力ガイド | 打鍵部");
  assert.ok(await title.evaluate(el => el === document.activeElement));
  const search = page.getByRole("searchbox");
  const saved = await page.evaluate(() => JSON.stringify(localStorage));
  await search.fill("ＺＩ");
  const row = page.locator("tbody tr");
  assert.deepEqual(await row.locator("code").allTextContents(), ["ji", "zi"]);
  const tryJi = row.getByRole("button", { name: "「じ」を試す" });
  await tryJi.press("Enter");
  const feedback = dialog.getByRole("status");
  const input = dialog.getByRole("textbox");
  for (const keys of ["ji", "zi"]) {
    await page.keyboard.type(keys);
    assert.equal(await input.inputValue(), keys);
    assert.match(await feedback.innerText(), /正解/);
  }
  await input.fill("zizi");
  assert.match(await feedback.innerText(), /もう一度/);
  for (const value of ["ＺＩ", "ⓏⒾ"]) {
    await input.fill(value);
    assert.match(await feedback.innerText(), /半角英数/);
  }
  await input.fill("");
  const ime = await page.context().newCDPSession(page);
  for (const text of ["ｊ", "じ"]) {
    await ime.send("Input.imeSetComposition", { text, selectionStart: 1, selectionEnd: 1 });
    assert.equal(await input.inputValue(), text);
  }
  await ime.send("Input.insertText", { text: "じ" });
  await ime.detach();
  assert.equal(await input.inputValue(), "じ");
  assert.match(await feedback.innerText(), /半角英数/);
  await input.fill("x".repeat(64));
  await page.keyboard.type("zi");
  assert.match(await feedback.innerText(), /正解/);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await tryJi.evaluate(el => el === document.activeElement));
  await search.fill("silya");
  await row.getByRole("button", { name: "「しゃ」を試す" }).click();
  assert.match(await feedback.innerText(), /silya/);
  await page.keyboard.type("silya");
  assert.match(await feedback.innerText(), /正解/);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "ほんやを試す" }).click();
  await page.keyboard.type("hon");
  assert.match(await feedback.innerText(), /次は n か '/);
  await page.keyboard.type("ya");
  assert.doesNotMatch(await feedback.innerText(), /正解/);
  await input.fill("honnya");
  assert.match(await feedback.innerText(), /正解/);
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), saved);
});

test("ローマ字入力ガイドとトップで、IMEの変換中でも画面キーや別の例に切り替えられる", async t => {
  const { page } = await openHome(t);
  const ime = await page.context().newCDPSession(page);
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("textbox");
  const press = name => dialog.getByRole("button", { name, exact: true }).click();
  async function compose(text) {
    await input.fill("");
    await ime.send("Input.imeSetComposition", { text, selectionStart: 1, selectionEnd: 1 });
    assert.equal(await input.inputValue(), text);
  }
  async function expectAnswer(keys) {
    for (const key of keys) await press(key.toUpperCase());
    assert.equal(await input.inputValue(), keys);
    assert.match(await dialog.getByRole("status").innerText(), /正解/);
  }
  await page.getByRole("button", { name: "ローマ字の打ち方を試す" }).click();
  await compose("し");
  await expectAnswer("si");
  await compose("し");
  await dialog.getByRole("button", { name: /^ち/ }).click();
  await expectAnswer("ti");
  await dialog.getByRole("link", { name: /ローマ字入力ガイド/ }).click();
  await page.getByRole("button", { name: "「じ」を試す" }).click();
  await compose("じ");
  await expectAnswer("zi");
  await compose("ｊ");
  await press("打ち直す");
  assert.equal(await input.inputValue(), "");
  await page.keyboard.type("ji");
  assert.match(await dialog.getByRole("status").innerText(), /正解/);
  await ime.detach();
});

test("ローマ字入力ガイドで直前の閉じる操作が次の試し打ちに影響しない", async t => {
  const { page } = await openHome(t);
  await page.goto(origin + "/guide/romaji");
  await page.getByRole("button", { name: "「じ」を試す" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("zi");
  // Open the next trial in the same task, before the previous close event.
  await page.getByRole("button", { name: "「し」を試す" }).evaluate(button => {
    document.querySelector("dialog[open]").close();
    button.click();
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await dialog.getByRole("textbox", { name: "しをローマ字で入力" }).inputValue(), "");
  await page.keyboard.type("ci");
  assert.match(await dialog.getByRole("status").innerText(), /正解/);
});

test("ローマ字入力ガイドの履歴とフッター再選択で、表示中の節からTab移動を再開する", async t => {
  const { page } = await openHome(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await resizeHome(page, 320, 568);
  await page.goto(origin + "/guide/romaji/");
  await page.getByRole("button", { name: "すべて", exact: true }).click();
  await page.locator('a[href="#tips"]').press("Enter");
  await page.locator('#tips a[href="#lookup"]').press("Enter");
  await page.goBack();
  await page.waitForFunction(() => document.activeElement.id === "tips");
  await page.goForward();
  await page.waitForFunction(() => document.activeElement.id === "lookup");
  await page.keyboard.press("Tab");
  assert.ok(await page.locator("#lookup").evaluate(el => el.contains(document.activeElement)));
  await page.locator('a[href="#tips"]').press("Enter");
  const link = page.locator('footer a[href="/guide/romaji"]');
  for (let i = 0; i < 2; i++) {
    await link.press("Enter");
    await page.waitForFunction(() => document.activeElement === document.querySelector("main h1") && scrollY === 0);
  }
  await resizeHome(page, 1280, 720);
  await page.keyboard.press("Tab");
  assert.ok(await page.locator('a[href="#tips"]').evaluate(el => el === document.activeElement && el.offsetWidth > 1));
  await page.getByRole("button", { name: "「ひ」を試す" }).focus();
  for (let step = 0; step < 26; step++) {
    await page.keyboard.press("Shift+Tab");
    assert.ok(await page.evaluate(() => document.activeElement.getBoundingClientRect().top >=
      document.querySelector("header").getBoundingClientRect().bottom), "前の行に戻るときにフォーカスが隠れています");
  }
  await page.getByRole("searchbox").fill("silya");
  assert.ok(!await page.evaluate(() => JSON.stringify(history.state).includes("silya")));
  await page.locator('footer a[href="/terms"]').press("Enter");
  await page.waitForURL(origin + "/terms");
  await page.goBack();
  assert.equal(await page.getByRole("searchbox").inputValue(), "");
  assert.equal(await page.getByRole("button", { name: "すべて", exact: true }).getAttribute("aria-pressed"), "true");
});

test("ローマ字入力ガイドのフッター経由の表示と、狭い画面での検索・試し打ち", async t => {
  const { page } = await openHome(t, { touch: true });
  await resizeHome(page, 320, 568);
  await page.locator("footer").getByRole("link", { name: "ローマ字入力ガイド" }).tap();
  const search = page.getByRole("searchbox");
  await search.waitFor();
  await page.getByRole("button", { name: "2文字", exact: true }).tap();
  await search.fill("ｼﾞ");
  await page.getByRole("button", { name: "「じ」を試す" }).tap();
  const dialog = page.getByRole("dialog");
  assert.ok(await dialog.getByRole("textbox").evaluate(el => el !== document.activeElement));
  for (const name of ["Z", "I"]) await dialog.getByRole("button", { name, exact: true }).tap();
  assert.match(await dialog.getByRole("status").innerText(), /正解/);
  await dialog.getByRole("button", { name: "閉じる", exact: true }).tap();
  await search.fill("zzz");
  await page.getByText(/一致する打ち方がありません/).waitFor();
  await page.getByRole("button", { name: "検索をクリア" }).tap();
  assert.equal(await page.getByRole("button", { name: "2文字", exact: true }).getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "すべて", exact: true }).tap();
  for (const size of ["100%", "200%"]) {
    await page.evaluate(size => { document.documentElement.style.fontSize = size; }, size);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth &&
      [...document.querySelectorAll("tbody td, tbody th")].every(el => el.scrollWidth <= el.clientWidth + 1)), size);
    await page.setViewportSize({ width: 320, height: size === "100%" ? 480 : 568 });
    await page.getByRole("button", { name: "きってを試す" }).tap();
    for (const name of "KITTE") await dialog.getByRole("button", { name, exact: true }).tap();
    const result = dialog.getByRole("status");
    assert.match(await result.innerText(), /正解/);
    assert.ok(await result.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const modal = el.closest("dialog");
      return rect.top >= modal.querySelector("header").getBoundingClientRect().bottom &&
        rect.bottom <= modal.getBoundingClientRect().bottom && modal.scrollWidth <= modal.clientWidth;
    }), size);
    await dialog.getByRole("button", { name: "閉じる", exact: true }).tap();
  }
  await page.getByRole("button", { name: "しゃを試す", exact: true }).tap();
  assert.match(await dialog.getByRole("status").innerText(), /silya/);
});

test("使い方の打鍵と試聴も、ミス音なしと打鍵音オフを区別する", async t => {
  const { page } = await openHome(t);
  // Observe existing audio sources without replacing playback or depending on a speaker.
  await page.evaluate(() => {
    window.guideSounds = 0;
    for (const node of [AudioBufferSourceNode, OscillatorNode]) {
      const start = node.prototype.start;
      node.prototype.start = function (...args) {
        window.guideSounds++;
        return start.apply(this, args);
      };
    }
  });
  const dialog = page.getByRole("dialog");
  const press = name => dialog.getByRole("button", { name, exact: true }).click();
  const count = () => page.evaluate(() => window.guideSounds);
  const sounded = before => page.waitForFunction(n => window.guideSounds > n, before);
  await page.getByRole("button", { name: "打鍵音を変更する" }).click();
  assert.equal(await count(), 0);
  await dialog.getByRole("button", { name: /パンタグラフ/ }).click();
  await sounded(0);
  const afterKeyboard = await count();
  await press("ポン");
  await sounded(afterKeyboard);
  const afterPop = await count();
  await press("なし");
  assert.equal(await count(), afterPop);
  await dialog.getByRole("button", { name: /静電容量式/ }).click();
  await sounded(afterPop);
  await press("目次に戻る");
  await page.getByRole("button", { name: "ローマ字の打ち方を試す" }).click();
  const before = await count();
  await page.keyboard.type("x");
  assert.equal(await count(), before);
  await page.keyboard.type("s");
  await sounded(before);
  await press("打鍵音 ON");
  const muted = await count();
  await page.keyboard.type("i");
  assert.match(await dialog.getByRole("status").innerText(), /正解/);
  assert.equal(await count(), muted);
  await press("打鍵音 OFF");
  await press("S");
  await sounded(muted);
});

test("使い方で選んだ応援は指定した練習だけに保存し、進捗と残り時間のお知らせを保つ", async t => {
  const fixtures = await buildCheerFixtures();
  t.after(fixtures.dispose);
  const { page } = await openHome(t, { touch: true, assets: fixtures.assets });
  await resizeHome(page, 320, 568);
  await page.evaluate(() => {
    const progress = { guide: false, completed: [], resume: null, layout: "us", exams: { dan4: ["solo"] } };
    localStorage.setItem("dakenbu_training_v1", JSON.stringify(progress));
    localStorage.setItem("dakenbu_training_v2", JSON.stringify(progress));
    localStorage.setItem("dakenbu_endurance_cheers_v1", JSON.stringify({ time: true, cheer: false }));
  });
  const dialog = page.getByRole("dialog");
  const button = name => dialog.getByRole("button", { name, exact: true });
  const cheer = dialog.getByRole("switch", { name: "応援", exact: true });
  await page.getByRole("button", { name: "応援機能をオンにする" }).tap();
  assert.equal(await dialog.getByRole("heading").innerText(), "応援機能をオンにする");
  assert.equal(await button("練習設定").count(), 0);
  assert.match(await dialog.innerText(), /練習画面では\s*「\s*練習設定」から変更できます。/);
  assert.equal(await cheer.getAttribute("aria-checked"), "false");
  assert.equal(await button("ヤジあり").count(), 0);
  await cheer.press("Space");
  assert.equal(await button("ふつう").getAttribute("aria-pressed"), "true");
  await button("ヤジあり").tap();
  await dialog.getByText(/ヘイヘイヘイヘーイ/).waitFor();
  await button("男性A").tap();
  const sample = await button("男性Aを試聴").boundingBox();
  assert.ok(sample.height >= 44 && sample.y + sample.height <= (await dialog.locator("footer").boundingBox()).y);
  assert.equal(await dialog.evaluate(el => el.scrollTop), 0);
  assert.ok(await dialog.getByRole("group", { name: "応援の声" }).locator("button[aria-describedby]")
    .evaluateAll(items => items.length === 6 && items.every(el => el.offsetHeight >= 44)));
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("dakenbu_training_v2")).cheerStyle === "heckle");
  const progress = await page.evaluate(() => JSON.parse(localStorage.getItem("dakenbu_training_v2")));
  assert.ok(progress.cheer && !progress.guide);
  assert.deepEqual(progress.exams.dan4, ["solo"]);
  await button("耐久練習").tap();
  assert.equal(await cheer.getAttribute("aria-checked"), "false");
  await cheer.tap();
  assert.equal(await button("ふつう").getAttribute("aria-pressed"), "true");
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await button("目次に戻る").tap();
  for (const [path, style] of [["/training", "ヤジあり"], ["/practice/endurance", "ふつう"]]) {
    await page.goto(origin + path);
    await page.getByRole("button", { name: "練習設定", exact: true }).tap();
    assert.equal(await cheer.getAttribute("aria-checked"), "true");
    assert.equal(await button(style).getAttribute("aria-pressed"), "true");
    if (path === "/practice/endurance") {
      assert.equal(await dialog.getByRole("switch", { name: "残り時間のお知らせ" }).getAttribute("aria-checked"), "true");
    }
  }
});

test("使い方の設定を保存できない場合は、選択を試しつつ保存エラーを確認できる", async t => {
  const { page } = await openHome(t);
  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
  });
  const dialog = page.getByRole("dialog");
  const press = name => dialog.getByRole("button", { name, exact: true }).click();
  const warning = dialog.getByRole("alert");
  await page.getByRole("button", { name: "応援機能をオンにする" }).click();
  const cheer = dialog.getByRole("switch", { name: "応援", exact: true });
  await cheer.click();
  await warning.waitFor();
  assert.equal(await cheer.getAttribute("aria-checked"), "true");
  await press("耐久練習");
  assert.equal(await warning.count(), 0);
  await cheer.click();
  await warning.waitFor();
  await press("目次に戻る");
  await page.getByRole("button", { name: "打鍵音を変更する" }).click();
  assert.equal(await warning.count(), 0);
  await press("なし");
  assert.match(await warning.innerText(), /保存できません/);
  assert.equal(await dialog.locator(".misses [aria-pressed=true]").innerText(), "なし");
});

test("トップの練習カードにマウスを重ねても別ページのアイコンがボタン内でずれない", async t => {
  const { page } = await openHome(t);
  await page.evaluate(() => document.fonts.ready);
  for (const id of ["training", "practice", "live", "karuta"]) {
    const action = page.locator(`#${id}-action`);
    const offset = () => action.evaluate(async button => {
      const icon = button.querySelector(".page-link-icon");
      await Promise.all(icon.getAnimations().map(animation => animation.finished));
      const key = button.getBoundingClientRect();
      const mark = icon.getBoundingClientRect();
      return [mark.x - key.x, mark.y - key.y];
    });
    const resting = await offset();
    await page.locator(`#${id}-intro`).hover();
    assert.deepEqual(await offset(), resting, id);
    await action.hover();
    assert.deepEqual(await offset(), resting, id);
  }
});

test("打鍵かるたの絵とリンクは幅320px・文字2倍でも枠に収まり、全体練習の次にTabで開ける", async t => {
  const { page } = await openHome(t);
  const card = page.getByRole("link", { name: "打鍵かるたを開く", exact: true });
  await card.scrollIntoViewIfNeeded();
  await card.locator("img").evaluate(image => image.decode());
  for (const [width, size] of [[1280, "100%"], [320, "100%"], [320, "200%"]]) {
    await resizeHome(page, width, 720);
    await page.evaluate(size => { document.documentElement.style.fontSize = size; }, size);
    const layout = await card.evaluate(link => {
      const rect = link.getBoundingClientRect();
      const image = link.querySelector("img").getBoundingClientRect();
      const button = link.querySelector("#karuta-action").getBoundingClientRect();
      const icon = link.querySelector(".page-link-icon").getBoundingClientRect();
      const fits = (child, parent) => child.left >= parent.left && child.right <= parent.right &&
        child.top >= parent.top && child.bottom <= parent.bottom;
      return {
        fits: document.documentElement.scrollWidth <= innerWidth && link.scrollWidth <= link.clientWidth &&
          fits(image, rect) && fits(button, rect) && fits(icon, button),
        square: image.width > 0 && image.width === image.height, height: image.height,
      };
    });
    assert.ok(layout.fits && layout.square, width + "px " + size);
    if (width === 1280) assert.equal(layout.height, 160);
  }
  await page.locator("#live-guide").focus();
  await page.keyboard.press("Tab");
  assert.ok(await card.evaluate(el => el === document.activeElement));
  await page.keyboard.press("Enter");
  await page.waitForURL(origin + "/karuta");
  await page.getByRole("heading", { level: 1, name: "打鍵かるた", exact: true }).waitFor();
  await page.locator(".karuta form").waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
});

test("トップとルーム紹介は作成だけを強調し、案内リンクと表示順にたどれる", async t => {
  const { page } = await openHome(t);
  const create = page.locator('a[aria-describedby="room-invite"]');
  const details = page.getByRole("link", { name: "もっと詳しく" });
  for (const width of [1280, 320]) {
    await resizeHome(page, width, 720);
    await checkBodyActions(page, [create, details], create);
  }
  assert.equal(await page.locator("header .action-link, footer .action-link").count(), 0);
  await page.keyboard.press("Enter");
  const guide = page.locator('article a[href="/guide/room"]');
  const register = page.locator('article a[href="/login?mode=register"]');
  await checkBodyActions(page, [guide, register], register);
});

test("トップの自主練からTabで全体練習へ進み、Enterで専用ページを開ける", async t => {
  const { page } = await openHome(t);
  await page.locator("#practice-guide").focus();
  await page.keyboard.press("Tab");
  const card = page.getByRole("link", { name: "全体練習を開く", exact: true });
  assert.ok(await card.evaluate(el => el === document.activeElement));
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().isNavigationRequest() && r.url() === origin + "/live"),
    page.keyboard.press("Enter"),
  ]);
  assert.equal(response.headers()["referrer-policy"], "no-referrer");
  await page.getByRole("button", { name: "参加する", exact: true }).click();
  await page.getByLabel("部屋番号", { exact: true }).waitFor();
  await page.getByLabel("合言葉", { exact: true }).waitFor();
});

test("トップは横向きのスマホでも公開タイピングを先に表示し、Tabでも順にたどれる", async t => {
  const { page, trial, course } = await openHome(t, { touch: true });
  for (const [width, height] of [[390, 844], [844, 390], [640, 360], [568, 320], [320, 568]]) {
    await resizeHome(page, width, height);
    await page.locator("[data-courses-first]").waitFor();
    const card = await course.boundingBox();
    assert.ok(card.y + card.height <= height, `${width}×${height}で物理あるあるの下端が${card.y + card.height}px`);
    assert.ok(card.y < (await trial.boundingBox()).y);
    assert.equal(await page.locator(".home-shortcut").isVisible(), false);
    if (height > width) await captureIntro(page, "phone", width, height);
    else if (homeSnapshots) {
      await page.screenshot({ path: `${homeSnapshots}/touch-${width}.jpg`, animations: "disabled", quality: 90 });
    }
    await page.locator('nav a[href="/login"]').focus();
    await page.keyboard.press("Tab");
    assert.ok(await course.evaluate(el => el === document.activeElement));
  }
  await page.getByRole("button", { name: "お題を選ぶ", exact: true }).tap();
  await page.getByRole("button", { name: "論文・レポート", exact: true }).tap();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  if (homeSnapshots) {
    const options = page.locator(".home-demo");
    await options.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await options.screenshot({ path: `${homeSnapshots}/options-320.jpg`, quality: 90 });
  }
  await page.getByRole("button", { name: "このお題で試す" }).tap();
  await page.getByText("最初の1打で計測開始").waitFor();
  await page.waitForFunction(() => document.querySelector("header").offsetHeight >= 80);
  if (homeSnapshots) await page.screenshot({ path: `${homeSnapshots}/demo-320.jpg`, quality: 90 });
  const close = page.getByRole("button", { name: /終了/ });
  const target = await close.boundingBox();
  assert.ok(target.width >= 44 && target.height >= 44);
  assert.ok(target.y >= (await page.locator("header").first().boundingBox()).height);
  assert.ok(await page.locator(".tracking-wider").evaluate(guide => guide.scrollWidth <= guide.clientWidth));
  for (const [width, height] of [[844, 390], [640, 360], [568, 320]]) {
    await resizeHome(page, width, height);
    const hint = await page.getByText("最初の1打で計測開始").boundingBox();
    if (homeSnapshots) await page.screenshot({ path: `${homeSnapshots}/demo-${width}.jpg`, quality: 90 });
    assert.ok(hint.y + hint.height <= height, `${width}×${height}で初打の案内が${hint.y + hint.height}px`);
    assert.ok((await close.boundingBox()).y >= (await page.locator("header").first().boundingBox()).height);
  }
  await close.tap();
  await page.getByRole("button", { name: "論文・レポートで試す" }).waitFor();
});

test("トップでSpaceの案内を隠すタッチ端末では、外付けキーボードのSpaceもスクロールに使える", async t => {
  const { page, trial } = await openHome(t, { touch: true });
  await resizeHome(page, 390, 844);
  const button = await trial.boundingBox();
  assert.ok(button.height >= 44);
  assert.ok(button.y >= 80 && button.y + button.height <= 844);
  assert.equal(await page.locator(".home-shortcut").isVisible(), false);
  await page.keyboard.press("Space");
  await page.waitForFunction(() => scrollY > 50);
  assert.ok(await trial.isVisible());
  await trial.press("Space");
  await page.getByText("最初の1打で計測開始").waitFor();
});

test("動きを減らす設定では入力位置の下線とミスの枠を静止表示する", async t => {
  const { page, trial } = await openHome(t, { clock: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await trial.click();
  await page.locator(".animate-caret").waitFor();
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
  const animation = selector => page.locator(selector).evaluate(el => getComputedStyle(el).animationName);
  assert.equal(await animation(".animate-caret"), "none");
  assert.equal(await page.locator(".animate-caret").evaluate(el => getComputedStyle(el).borderBottomWidth), "2px");
  await page.keyboard.press("x");
  assert.equal(await animation(".animate-shake"), "none");
  assert.equal(await page.locator(".animate-shake .border-b-2").evaluate(el => getComputedStyle(el).outlineWidth), "2px");
  await page.clock.fastForward(200);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  assert.equal(await animation(".animate-caret"), "caret-pulse");
  await page.keyboard.press("x");
  assert.equal(await animation(".animate-shake"), "shake-x");
});

test("文字を2倍にしてもロゴやメニューの語を分割せず、ページからはみ出さない", async t => {
  const page = await browser.newPage({ locale: "ja-JP", reducedMotion: "reduce" });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Page.setFontSizes", { fontSizes: { standard: 32, fixed: 26 } });
  for (const [path, selector] of [
    ["/", "#room-guide"], ["/login?mode=register", "#auth-name"], ["/live", "#live-pack"],
    ["/open/quantum", ".exercise-start"], ["/training", ".drill-grade"], ["/docs/api", "pre"],
  ]) {
    await page.goto(origin + path);
    await page.locator(selector).first().waitFor();
    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 852 });
      const result = await page.evaluate(async () => {
        await document.fonts.ready;
        const range = document.createRange();
        const labels = document.querySelectorAll('header .font-black, header nav a, [aria-label="新規登録とログインの切り替え"] :is(span,button:last-child)');
        return {
          font: getComputedStyle(document.documentElement).fontSize,
          width: document.documentElement.scrollWidth,
          ruby: document.querySelector("header .absolute").getBoundingClientRect().top >= 0,
          broken: [...labels].filter(el => {
            range.selectNodeContents(el);
            return range.getClientRects().length !== 1 || el.getBoundingClientRect().right > innerWidth;
          }).map(el => el.innerText),
        };
      });
      assert.deepEqual(result, { font: "32px", width, ruby: true, broken: [] }, path + " " + width);
    }
  }
});

test("トップの設定をマウスで操作しホイールで読み進めても、Spaceは画面外の操作を起動しない", async t => {
  const { page, trial } = await openHome(t);
  await page.getByRole("button", { name: "お題を選ぶ", exact: true }).click();
  await page.getByRole("button", { name: "日常", exact: true }).click();
  await page.mouse.wheel(0, 850);
  await page.waitForFunction(() => scrollY > 600);
  assert.ok((await trial.boundingBox()).y < 0);
  await page.keyboard.press("Space");
  await page.waitForFunction(() => scrollY > 950);
  assert.ok(await trial.isVisible());
  assert.equal(await page.getByText("最初の1打で計測開始").count(), 0);
});

test("トップの説明欄ではSpaceでスクロールでき、記録票から問題集を選び直せる", async t => {
  const { page, trial } = await openHome(t, { clock: true });
  async function readRoomGuide() {
    // Test the actual fragment landing. Clicking a locator here can scroll it
    // back into a different position before the key event.
    await landed(page, "room-guide");
    await page.waitForFunction(() => document.querySelector("header").offsetHeight <= 53);
    const heading = await page.locator("#room-heading").boundingBox();
    assert.ok(heading.y >= 53 && heading.y < 180);
    assert.ok(await page.evaluate(() => document.activeElement === document.getElementById("room-guide")));
    const before = await page.evaluate(() => scrollY);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await page.waitForFunction(y => scrollY > y + 50, before);
    assert.equal(await page.getByText("最初の1打で計測開始").count(), 0);
  }
  await page.getByRole("link", { name: "仲間と使う" }).click();
  await readRoomGuide();
  await trial.click();
  await page.keyboard.type("ohayougozaimasu");
  await page.clock.fastForward(61_000);
  const choose = page.getByRole("button", { name: "お題を選び直す" });
  await choose.waitFor();
  const summary = page.getByRole("heading", { level: 1 });
  assert.equal((await summary.textContent()).replace(/\s/g, ""), "腕試しの結果、60秒で1問、150点");
  assert.ok(await summary.evaluate(el => el === document.activeElement));
  if (homeSnapshots) {
    await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
    await page.screenshot({ path: `${homeSnapshots}/result-1280.jpg`, animations: "disabled", quality: 90 });
  }
  await page.getByRole("link", { name: "ルームの使い方", exact: true }).click();
  await readRoomGuide();
  await choose.click();
  const choices = page.getByRole("group", { name: "腕試しのお題" });
  assert.ok(await choices.evaluate(el => el === document.activeElement));
  const shortcut = await page.locator(".home-shortcut kbd").boundingBox();
  assert.ok(shortcut.y >= (await page.locator("header").first().boundingBox()).height);
  await page.getByRole("button", { name: "論文・レポート", exact: true }).click();
  await page.keyboard.press("Space");
  await page.getByText("最初の1打で計測開始").waitFor();
  await page.getByText("本研究の目的は", { exact: true }).waitFor();
});

test("トップの記録票は幅320pxでも再挑戦とお題の選び直しが横にはみ出さない", async t => {
  const { page, trial } = await openHome(t, { touch: true, clock: true });
  await resizeHome(page, 320, 568);
  await trial.tap();
  await page.getByText("最初の1打で計測開始").waitFor();
  await page.keyboard.type("ohayougozaimasu");
  await page.clock.fastForward(61_000);
  const result = page.getByRole("region", { name: "腕試しの記録票" });
  await result.waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  const retry = result.getByRole("button", { name: /もう一度打つ/ });
  const pick = result.getByRole("button", { name: "お題を選び直す" });
  if (homeSnapshots) {
    await page.setViewportSize({ width: 320, height: 880 });
    await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
    const box = await result.boundingBox();
    const clip = { x: 0, y: 0, width: 320, height: Math.ceil(box.y + box.height) };
    await page.screenshot({ path: `${homeSnapshots}/result-320.jpg`, clip, animations: "disabled", quality: 90 });
    await page.setViewportSize({ width: 320, height: 568 });
  }
  await checkBodyActions(page, [retry, pick, result.getByRole("link", { name: "ルームの使い方" })], retry);
  await retry.tap();
  await page.getByText("最初の1打で計測開始").waitFor();
});

test("公開の基礎練習を直接開くときだけ、アプリの起動前から練習用のJSを読み込む", async t => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  t.after(() => page.close());
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  for (const path of ["/", "/practice", "/practice/hyakunin-isshu", "/karuta", "/r/lab/training", "/training", "/training/"]) {
    await page.goto(origin + path);
    const links = await page.locator('head link[rel="modulepreload"]').evaluateAll(els => els.map(el => el.href));
    const training = path === "/training" || path === "/training/";
    assert.equal(links.some(url => url.includes("/TrainingPage-")), training, path);
    assert.equal(links.some(url => url.includes("/CheerSettings-")), training, path);
    assert.ok(!links.some(url => /LongTextPage|Classics|Karuta|OvertimePractice|EndurancePractice/.test(url)), path);
  }
});

async function signInHost(page) {
  const session = await signSessionToken({ uid: "host", exp: Date.now() + 600_000 }, sessionSecret);
  await page.context().addCookies([{ name: "dakenbu_session", value: session, url: origin, httpOnly: true }]);
}

async function narrowRoomPage(t) {
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  return page;
}

test("入室前の3リンクと練習後の移動は、元のルームに戻る操作も含めて同列", async t => {
  const page = await narrowRoomPage(t);
  await page.goto(origin + "/r/lab?packId=words");
  const links = ["全体練習を開く", "今週の番付を見る", "個人練習（通知なし）"];
  await checkBodyActions(page, links.map(name => page.getByRole("link", { name, exact: true })));
  await page.keyboard.press("Enter");
  const nav = page.getByRole("navigation", { name: "練習後の移動" });
  const back = nav.getByRole("link", { name: "元のルームに戻る" });
  assert.equal(await back.getAttribute("href"), "/r/lab?packId=words");
  const courses = CHALLENGE_IDS.map(id => nav.getByRole("link", { name: CHALLENGES[id].label, exact: true }));
  await checkBodyActions(page, [back, ...courses]);
});

test("管理一覧は末尾の設定だけが主操作で、管理画面の見出しには波及しない", async t => {
  const page = await narrowRoomPage(t);
  await signInHost(page);
  await page.goto(origin + "/dashboard");
  const settings = page.getByRole("link", { name: "設定・お題管理" });
  await checkBodyActions(page, [
    page.getByRole("button", { name: "招待URLをコピー" }),
    page.getByRole("link", { name: "ルームを開く", exact: true }),
    page.getByRole("link", { name: "番付", exact: true }),
    settings,
  ], settings);
  await page.keyboard.press("Enter");
  await page.getByRole("tablist").waitFor();
  assert.deepEqual(await page.locator('main a.btn-scissor-light[href^="/r/lab"]').allTextContents(), ["ルームを開く", "今週の番付"]);
});

test("招待文のコピーが失敗したらコピーを主操作に保ち、成功後に次へ進むを強調する", async t => {
  const page = await narrowRoomPage(t);
  await page.addInitScript(() => {
    let first = true;
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {
      if (first) { first = false; throw new Error("copy failed"); }
    } } });
    document.execCommand = () => false;
  });
  await signInHost(page);
  await page.goto(origin + "/dashboard/rooms/room?setup=invite");
  const copy = page.getByRole("button", { name: "招待文をコピー" });
  const next = page.getByRole("link", { name: "次へ進む" });
  await checkBodyActions(page, [copy, next], copy);
  await copy.press("Enter");
  await page.getByText(/コピーできませんでした/).waitFor();
  await checkBodyActions(page, [copy, next], copy);
  await copy.press("Space");
  await checkBodyActions(page, [page.getByRole("button", { name: "もう一度コピー" }), next], next);
  await page.keyboard.press("Enter");
  await page.getByRole("link", { name: "招待文に戻る" }).waitFor();
});

test("ルーム設定の小さなキーは表面だけが1px沈み、保存キーの厚みはそのまま", async t => {
  const page = await browser.newPage({ reducedMotion: "no-preference" });
  t.after(() => page.close());
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await signInHost(page);
  await page.goto(origin + "/dashboard/rooms/room?tab=settings");
  const copy = page.getByRole("button", { name: "招待URLをコピー" });
  const live = page.getByRole("link", { name: "全体練習", exact: true });
  const save = page.getByRole("button", { name: "基本設定を保存" });
  assert.match(await save.evaluate(el => getComputedStyle(el).backgroundImage), /gradient/);

  for (const [key, travel] of [[copy, 1], [live, 1], [copy, 0]]) {
    if (!travel) await page.emulateMedia({ reducedMotion: "reduce" });
    await key.hover();
    const hitArea = await key.boundingBox();
    const face = key.locator(":scope > span");
    const resting = await face.boundingBox();
    assert.equal(await face.evaluate(el => getComputedStyle(el).backgroundImage), "none");
    await page.mouse.down();
    try {
      await face.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
      assert.equal((await face.boundingBox()).y - resting.y, travel);
      assert.deepEqual(await key.boundingBox(), hitArea);
    } finally {
      await page.mouse.move(0, 0);
      await page.mouse.up();
    }
  }
});

test("タッチ操作では小さなキーの上下にも押せる範囲を確保する", async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 720 }, isMobile: true, hasTouch: true });
  t.after(() => page.close());
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {} } }));
  await signInHost(page);
  await page.goto(origin + "/dashboard/rooms/room?tab=packs");
  const copy = page.getByRole("button", { name: "招待URLをコピー" });
  const initial = await copy.boundingBox();
  await copy.tap();
  const copied = page.getByRole("button", { name: "URLをコピー済み" });
  assert.equal((await copied.boundingBox()).y, initial.y);

  await page.setViewportSize({ width: 320, height: 720 });
  await page.getByRole("button", { name: /カスタム問題集を作る/ }).tap();
  for (const name of [/URLをコピー/, "CSV / AI出力から一括取込", "＋ 行を追加"]) {
    const key = page.getByRole("button", { name });
    await key.scrollIntoViewIfNeeded();
    assert.ok(await key.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const x = rect.x + rect.width / 2;
      return rect.height >= 44 && el.firstElementChild.offsetHeight <= 30 &&
        [rect.top + 1, rect.bottom - 1].every(y => el.contains(document.elementFromPoint(x, y)));
    }), String(name));
  }
});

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
  // The tournament and the temporary room share their clock and results.
  // Allow that one live chunk while keeping the budget for all other JS.
  const shared = scripts.filter(path => /\/live-[^/]+\.js$/.test(path));
  assert.ok(shared.length <= 1 && scripts.length > shared.length && scripts.length - shared.length <= 5,
    scripts.join(" "));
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

test("公開番付の期間を矢印で選び、Tabでその集計へ進める", async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const { start } = await openBoard(page, "/open/quantum");
  if (!OPEN_WEEKLY_ENABLED) {
    await page.locator(".open-ranking-meta").waitFor();
    assert.equal(await page.locator(".open-ranking :is([role=tablist], [role=tab], [role=tabpanel])").count(), 0);
    assert.doesNotMatch(await page.locator(".open-ranking").innerText(), /今週|対象週/);
    return;
  }
  const weekly = page.getByRole("tab", { name: "今週" });
  const all = page.getByRole("tab", { name: "歴代ベスト" });
  await weekly.focus();
  for (const [key, tab] of [["ArrowRight", all], ["ArrowRight", weekly], ["ArrowLeft", all], ["Home", weekly], ["End", all]]) {
    await page.keyboard.press(key);
    assert.ok(await tab.evaluate(el => el === document.activeElement && el.tabIndex === 0 && el.ariaSelected === "true"));
    assert.equal(await page.locator('[role="tab"][tabindex="0"]').count(), 1);
  }
  await page.keyboard.press("Tab");
  const panel = page.getByRole("tabpanel", { name: "歴代ベスト" });
  assert.ok(await panel.evaluate(el => el === document.activeElement));
  assert.equal(await panel.getAttribute("id"), await all.getAttribute("aria-controls"));
  await page.keyboard.press("Space");
  assert.ok(await start.isVisible());
});

for (const [width, height] of [[320, 568], [393, 852], [1280, 660]]) {
  test(`公開コースの記録票は読む操作で閉じず、再挑戦ボタンで戻れる（${width}px）`, async t => {
    const touch = width < 600;
    const page = await browser.newPage({ viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" });
    t.after(() => page.close());
    page.setDefaultTimeout(5000);
    await page.clock.install();
    const { board, start } = await openBoard(page, "/open/quantum");
    await start.click();
    await board.locator(".start-countdown").waitFor();
    await page.clock.fastForward(3100);
    const guide = board.locator(".prompt-guide");
    for (let i = 0; i < 4; i++) await page.keyboard.type(await guide.textContent());
    await page.clock.fastForward(61_000);
    const card = page.locator(".challenge-result");
    await card.locator("h2:focus").waitFor();
    assert.equal(await card.locator("button kbd").count(), 0);
    for (const key of ["Space", "Space", "Shift+Space", "Enter"]) await page.keyboard.press(key);
    const submit = card.locator('button[type="submit"]');
    assert.ok((await submit.boundingBox()).height >= 44);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    const nickname = card.locator("#open-nickname-input");
    await nickname.fill("部員");
    await nickname.press("Space");
    assert.equal(await nickname.inputValue(), "部員 ");
    const checkbox = card.locator('input[name="boardOnly"]');
    if (await checkbox.count()) {
      const row = card.locator("#open-registration-notice label");
      const box = await row.boundingBox();
      assert.ok(box.height >= 44);
      assert.equal(await checkbox.isChecked(), false);
      const position = { x: box.width - 5, y: 5 };
      if (touch) await row.tap({ position });
      else await row.click({ position });
      assert.equal(await checkbox.isChecked(), true);
      assert.ok(await submit.isEnabled());
      await checkbox.press("Space");
      assert.equal(await checkbox.isChecked(), false);
    }
    await card.getByRole("button", { name: "もう一度打つ", exact: true }).press(touch ? "Space" : "Enter");
    await start.waitFor();
    assert.equal(await card.count(), 0);
  });
}

test("長文の全文欄はTabで選び、矢印とSpaceで読んでからスタートできる", async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin + "/practice/long-text");
  await page.locator('main a[href^="/practice/long-text/"]').first().click();
  const text = page.getByRole("region", { name: "全文", exact: true });
  await text.waitFor();
  await page.locator('main a[href="/practice/long-text"]').first().focus();
  await page.keyboard.press("Tab");
  assert.ok(await text.evaluate(el => el === document.activeElement));
  for (const key of ["ArrowDown", "Space"]) {
    const top = await text.evaluate(el => el.scrollTop);
    await page.keyboard.press(key);
    await page.waitForFunction(y => document.activeElement.scrollTop > y, top);
    assert.ok(await page.locator(".exercise-start").isVisible());
  }
  await page.locator(".exercise-start").press("Space");
  await page.locator(".prompt-cursor").waitFor();
});

test("開始の案内が見えない延長戦ではSpaceでページを読み、表示後はSpaceで開始できる", async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 540 } });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const { board, start } = await openBoard(page, "/practice/overtime");
  assert.ok(await start.locator("kbd").evaluate(el => el.getBoundingClientRect().bottom > innerHeight));
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await page.waitForFunction(() => scrollY > 0);
  assert.ok(await start.isVisible());
  await start.evaluate(el => el.scrollIntoView({ behavior: "instant", block: "center" }));
  await page.keyboard.press("Space");
  await board.locator(".start-countdown").waitFor();
});

test("長文打ちの開始後も練習設定と打鍵音を同じ位置に保つ", async t => {
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  t.after(() => page.close());
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin + "/practice/long-text");
  await page.locator('main a[href^="/practice/long-text/"]').first().click();
  const board = page.locator(".exercise");
  await board.waitFor();
  const tools = await practiceToolsPosition(board);
  const first = await board.locator(".prompt-guide").innerText();
  await board.locator(".exercise-start").tap();
  await board.locator(".prompt-cursor").waitFor();
  assert.deepEqual(await practiceToolsPosition(board), tools);
  assert.equal(await board.locator(".prompt-guide").innerText(), first);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
});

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
      const settingsLabel = path.startsWith("/open/") ? "音の設定" : "練習設定";
      if (mobile && !room) {
        await board.getByRole("button", { name: settingsLabel, exact: true }).tap();
        const dialog = page.getByRole("dialog", { name: settingsLabel, exact: true });
        const legend = await dialog.getByText("ミスしたときの音", { exact: true }).boundingBox();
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
      const tools = await practiceToolsPosition(board, settingsLabel);
      const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
      assert.ok(clientWidth <= width);
      if (mobile) await start.tap();
      else if (!room && height === 768) await page.keyboard.press("Space");
      else await start.click();
      for (const seconds of [3, 2, 1]) {
        await board.locator(".start-countdown").filter({ hasText: `開始まで${seconds}秒` }).waitFor();
        assert.equal(await hidden.count(), 0);
        await checkStage(board, before);
        assert.deepEqual(await practiceToolsPosition(board, settingsLabel), tools);
      }
      await board.locator(".prompt-cursor, .room-word").waitFor();
      await checkStage(board, before);
      assert.deepEqual(await practiceToolsPosition(board, settingsLabel), tools);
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
  test(`${path} ${width}×${height}で${scroll ? "スクロール後に" : ""}開始ボタンの${key}でカウントと第1問のガイドが見える`, async t => {
    const page = await browser.newPage({ viewport: { width, height }, locale: "ja-JP", hasTouch, isMobile: hasTouch, serviceWorkers: "block" });
    t.after(() => page.close());
    const { board, room, start } = await openBoard(page, path);
    if (scroll) {
      if (height === 720) await page.locator(".endurance-records summary").click();
      await board.locator(".stage-title").click();
      await board.evaluate(el => scrollBy(0, el.getBoundingClientRect().top + 80));
      assert.ok((await waitingGeometry(board)).y <= -79);
    }
    // Preserve the starting scroll position even if the page shortcut is hidden.
    await start.evaluate(el => el.focus({ preventScroll: true }));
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

test("幅320pxのページ先頭から開始ボタンをSpaceで押しても折り返したガイドが収まる", async t => {
  // Choose a long opening in endurance and a long second prompt in the
  // public course and room, where the first word is fixed.
  await Promise.all([
    [400, "/practice/endurance", 1 / 1019.5],
    [300, "/practice/endurance", 1 / 1019.5],
    [400, "/open/often"],
    [300, "/open/often"],
    [400, "/r/lab"],
    [300, "/r/lab"],
  ].map(async ([height, path, random]) => {
    const page = await browser.newPage({ viewport: { width: 320, height }, locale: "ja-JP", serviceWorkers: "block" });
    t.after(() => page.close());
    const { board, room, start } = await openBoard(page, path, random);
    if (path === "/open/often") {
      // Public play now shuffles with the seed from the Worker. Pick the
      // two-line Q2 「熱力学極限を取る」 for this layout-only run.
      await page.route("**/v2/sessions", async route => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...await response.json(), seed: 186 } });
      });
    }
    if (room) {
      // Selecting the pack leaves keyboard focus on a button.
      await board.locator(".stage-title").click();
      await page.evaluate(() => scrollTo(0, 0));
      await waitingGeometry(board);
    }
    assert.equal(await page.evaluate(() => scrollY), 0);
    await start.evaluate(el => el.focus({ preventScroll: true }));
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
      assert.equal(await board.locator(".prompt-japanese").innerText(), "熱力学極限を取る");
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
