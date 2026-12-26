// Only disposable rooms, profiles and a synthetic phrase, in the built local Worker.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright-core";
import { config, localWorker, migrateTestDatabase } from "./local-worker.mjs";

assert.equal(config.env.LIVE_PHRASE_REVEAL?.value, "1", "Run LIVE_PHRASE_REVEAL=1 npm run build first");
const safari = process.env.LIVE_ENTRY_BROWSER === "webkit";
const browser = safari ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
const mf = localWorker();
const button = (page, name) => page.getByRole("button", { name, exact: true });
const field = (page, name) => page.getByLabel(name, { exact: true });
const creationPhrase = page => page.getByLabel(/^合言葉(?:を決める)?$/);
const show = page => button(page, "合言葉を表示");
const word = page => page.locator(".live-host-word");
const value = "がっこう  Ａ🌸" + "鳥".repeat(24);
const emoji = "🌸".repeat(32);
const joined = "🐈\u200d".repeat(15) + "🐈";
const unusual = ["א" + joined, "a" + joined, "\ufdfd".repeat(32)];
assert.equal([...value].length, 32);
const errors = [];
const responses = [];
const width = 320;
const capture = async (page, name) => {
  if (process.env.LIVE_SCREENSHOTS) await page.screenshot({ path: resolve(process.env.LIVE_SCREENSHOTS, name + ".png") });
};
const hidden = async page => {
  assert.ok(await page.evaluate(s => !document.body.innerHTML.includes(s) &&
    !JSON.stringify([location.href, history.state, localStorage, sessionStorage]).normalize("NFC").includes(s), value));
};
const visible = async (page, expected = value) => {
  await button(page, "隠す").waitFor();
  assert.ok(await word(page).evaluate((el, s) => el.textContent === s && !el.closest("[aria-live],[role=status],button") &&
    el.children.length === 0 && el.scrollWidth <= el.clientWidth + 1 &&
    el.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth === innerWidth, expected));
};
const layout = page => page.evaluate(() => {
  const box = selector => document.querySelector(selector).getBoundingClientRect().top + scrollY;
  return [box(".live-host-phrase button"), box(".live-launch"), box("[data-room-code]")];
});

try {
  await migrateTestDatabase(await mf.getD1Database("DB"));
  const { origin } = await mf.ready;
  const open = async (url, director, expected = value) => {
    const context = await browser.newContext({ locale: "ja-JP", viewport: { width, height: 760 }, serviceWorkers: "block" });
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await context.addInitScript(({ director, value }) => {
      window.audit = { sent: 0, received: 0, unexpected: false };
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (text) {
        if (text.includes(value)) window.audit.unexpected = true;
        const request = JSON.parse(text);
        if (request.type === "auth") this.addEventListener("message", e => {
          const message = JSON.parse(e.data);
          if (message.type === "phraseRevealed") {
            window.audit.received++;
            if (!director || message.phrase !== value || window.audit.received > window.audit.sent) window.audit.unexpected = true;
          } else if (e.data.includes(value) || (!director && message.supportsPhraseReveal)) window.audit.unexpected = true;
        });
        if (request.type === "revealPhrase" && window.audit.refuseOnce) {
          window.audit.refuseOnce = false;
          const { id, requestId } = request;
          window.refuse = () => this.dispatchEvent(new MessageEvent("message", {
            data: JSON.stringify({ type: "phraseUnavailable", id, requestId }),
          }));
          return;
        }
        if (request.type === "revealPhrase") window.audit.sent++;
        return send.call(this, text);
      };
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.invitation = text; } } });
    }, { director, value: expected });
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on("pageerror", () => errors.push("page error"));
    page.on("response", res => {
      if (!new URL(res.url()).pathname.startsWith("/api/live/") || res.status() === 101) return;
      responses.push(res.text().then(text => !text.normalize("NFC").includes(expected)).catch(() => false));
    });
    await page.goto(url);
    return page;
  };

  const host = await open(origin + "/live", true);
  await button(host, "一時ルームを作る").click();
  await button(host, "招待方法へ").click();
  await host.getByText(/募集中は主催者だけが合言葉を見返せます/).waitFor();
  await creationPhrase(host).fill("　" + value.normalize("NFD") + " ");
  await button(host, "一時ルームを作る").click();
  await show(host).waitFor();
  await hidden(host);
  await host.evaluate(() => document.fonts.ready);
  assert.equal(await host.evaluate(() => window.audit.sent), 0);
  await capture(host, "host-initial");
  const initial = await layout(host);
  await host.evaluate(() => { window.audit.refuseOnce = true; });
  await show(host).click();
  await button(host, "取り消す").waitFor();
  assert.deepEqual(await layout(host), initial);
  const cancel = await button(host, "取り消す").boundingBox();
  await host.mouse.move(cancel.x + 30, cancel.y + 12);
  await host.mouse.down();
  await host.mouse.move(5, 5);
  await host.mouse.up();
  await host.evaluate(() => window.refuse());
  await host.getByText("合言葉を確認できませんでした。もう一度お試しください。").waitFor();
  await hidden(host);
  assert.deepEqual(await layout(host), initial);
  assert.equal(await host.evaluate(() => window.audit.sent), 0);
  // A standalone activation after releasing outside must work on the first try.
  await host.evaluate(() => { window.audit.refuseOnce = true; });
  await show(host).evaluate(el => el.click());
  await button(host, "取り消す").click();
  await host.evaluate(() => window.refuse());
  await hidden(host);
  // A context menu is not a press of the primary action. A later standalone
  // activation must work even if focus changed while the menu was open.
  await show(host).click({ button: "right" });
  await host.evaluate(() => dispatchEvent(new Event("blur")));
  await host.evaluate(() => dispatchEvent(new Event("focus")));
  await host.evaluate(() => { window.audit.refuseOnce = true; });
  await show(host).evaluate(el => el.click());
  assert.equal(await host.evaluate(() => window.audit.refuseOnce), false);
  await button(host, "取り消す").click();
  await host.evaluate(() => window.refuse());
  await hidden(host);
  for (const pixels of [320, 1160]) {
    await host.setViewportSize({ width: pixels, height: 830 });
    const old = await layout(host);
    await show(host).focus();
    await host.keyboard.press("Enter");
    await visible(host);
    assert.deepEqual(await layout(host), old, "Host controls moved on disclosure");
    await capture(host, "host-revealed-" + pixels);
    if (pixels === 320) {
      await host.keyboard.press("Escape");
      assert.ok(await show(host).evaluate(el => document.activeElement === el));
    } else {
      await button(host, "隠す").focus();
      await host.keyboard.press("Space");
    }
    await hidden(host);
    await host.waitForFunction(() => document.querySelector(".live-host-phrase button")?.getAttribute("aria-disabled") === "false");
  }

  await button(host, /^招待(?:URL|リンク)をコピー$/).click();
  assert.ok(await host.evaluate(() => window.invitation === location.href));
  const guest = await open(host.url(), false);
  await field(guest, "合言葉").fill(value);
  await button(guest, "部屋を確認する").click();
  await field(guest, "ニックネーム").fill("参加者");
  await button(guest, "参加して待機").click();
  await guest.getByText("準備OK・開始待ち").waitFor();
  await host.bringToFront();
  await button(host, "自分も打つ").click();
  const nickname = field(host, "ニックネーム");
  await nickname.fill("下書き");
  await show(host).click();
  await visible(host);
  assert.equal(await nickname.inputValue(), "下書き");
  await host.emulateMedia({ media: "print" });
  assert.equal(await word(host).isVisible(), false);
  await host.emulateMedia({ media: "screen" });
  await nickname.focus();
  assert.ok(await nickname.evaluate(el => el.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Process", code: "Escape", isComposing: true, cancelable: true, bubbles: true,
  }))));
  await hidden(host);
  assert.equal(await nickname.inputValue(), "下書き");
  await host.waitForFunction(() => document.querySelector(".live-host-phrase button")?.getAttribute("aria-disabled") === "false");
  await show(host).click();
  await visible(host);
  await host.evaluate(() => dispatchEvent(new Event("blur")));
  await hidden(host);
  await host.evaluate(() => dispatchEvent(new Event("focus")));
  assert.equal(await show(guest).count(), 0);
  await hidden(guest);
  assert.ok(await host.evaluate(() => !window.audit.unexpected && window.audit.received === 4));
  // A fresh document does not inherit the previous document's UI cooldown.
  // Wait until the room-level one-second limit has elapsed before testing reload.
  await host.waitForFunction(() => document.querySelector(".live-host-phrase button")?.getAttribute("aria-disabled") === "false");
  await host.reload();
  await show(host).waitFor();
  await hidden(host);
  assert.equal(await host.evaluate(() => window.audit.received), 0);
  await show(host).click();
  await visible(host);
  // Holding the hide button across auto-hide must not request another value.
  await button(host, "隠す").focus();
  await host.keyboard.down("Space");
  await show(host).waitFor({ timeout: 11000 });
  await host.keyboard.up("Space");
  await hidden(host);
  assert.ok(await host.evaluate(() => !window.audit.unexpected && window.audit.received === 1 && window.audit.sent === 1));
  assert.ok(await guest.evaluate(() => !window.audit.unexpected && !window.audit.received));
  await button(host, "一時ルームを終了").click();
  await button(host, "一時ルームを終了").click();
  await guest.getByText("この一時ルームは終了しました").waitFor();
  await hidden(host);

  // Some emoji take more space than a full-width Japanese character.
  const wide = await open(origin + "/live", true, emoji);
  await button(wide, "一時ルームを作る").click();
  await button(wide, "招待方法へ").click();
  await creationPhrase(wide).fill(emoji);
  await button(wide, "一時ルームを作る").click();
  await show(wide).waitFor();
  await wide.evaluate(() => document.fonts.ready);
  const positions = new Map();
  for (const width of [320, 335, 375, 401, 521, 640, 761, 1160]) {
    await wide.setViewportSize({ width, height: 920 });
    positions.set(width, await layout(wide));
  }
  await show(wide).click();
  for (const [width, position] of positions) {
    await wide.setViewportSize({ width, height: 920 });
    await visible(wide, emoji);
    assert.deepEqual(await layout(wide), position, "Controls moved for 32 emoji at " + width);
  }
  assert.ok(await wide.evaluate(() => !window.audit.unexpected && window.audit.received === 1));
  await button(wide, "一時ルームを終了").click();
  await button(wide, "一時ルームを終了").click();
  await wide.getByText("この一時ルームは終了しました").waitFor();
  // A joined emoji can be a single unbreakable cluster. Some individual
  // Unicode characters are themselves wider than several Japanese glyphs.
  for (const sample of unusual) {
    assert.equal([...sample].length, 32);
    const page = await open(origin + "/live", true, sample);
    await button(page, "一時ルームを作る").click();
    await button(page, "招待方法へ").click();
    await creationPhrase(page).fill(sample);
    await button(page, "一時ルームを作る").click();
    await show(page).waitFor();
    await page.evaluate(() => document.fonts.ready);
    const initial = await layout(page);
    await show(page).click();
    await button(page, "隠す").waitFor();
    const arrow = await word(page).evaluate(el => {
      if (el.scrollWidth > el.clientWidth) return getComputedStyle(el).direction === "rtl" ? "ArrowLeft" : "ArrowRight";
      if (el.scrollHeight > el.clientHeight) return "ArrowDown";
    });
    if (arrow) {
      await word(page).focus();
      await page.keyboard.press(arrow);
      assert.ok(await word(page).evaluate(el => Math.abs(el.scrollLeft) + el.scrollTop > 0));
    }
    const fits = await word(page).evaluate((el, expected) => {
      const button = document.querySelector(".live-host-phrase button").getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const dx = el.scrollWidth - el.clientWidth;
      const dy = el.scrollHeight - el.clientHeight;
      if (el.textContent !== expected || document.documentElement.scrollWidth !== innerWidth ||
          rect.right > innerWidth || (rect.left < button.right && rect.top < button.bottom)) return false;
      const cue = el.parentElement.textContent.includes("（スクロール可）");
      if (!dx && !dy) return !cue && el.tabIndex < 0;
      el.focus();
      el.scrollLeft = style.direction === "rtl" ? -dx : dx;
      el.scrollTop = dy;
      return cue && el.tabIndex === 0 && document.activeElement === el &&
        style.overflowX === "auto" && style.overflowY === "auto" &&
        Math.abs(el.scrollLeft) >= dx - 1 && el.scrollTop >= dy - 1;
    }, sample);
    assert.ok(fits, "Full phrase must be readable within its own column");
    assert.deepEqual(await layout(page), initial, "Unusual text moved the host controls");
    await page.keyboard.press("Escape");
    await show(page).waitFor();
    assert.ok(await word(page).evaluate(el => !el.textContent && el.tabIndex < 0));
    if (arrow) assert.ok(await show(page).evaluate(el => document.activeElement === el));
    await button(page, "一時ルームを終了").click();
    await button(page, "一時ルームを終了").click();
    await page.getByText("この一時ルームは終了しました").waitFor();
  }
  assert.ok((await Promise.all(responses)).every(Boolean), "Unexpected or unreadable HTTP response");
  assert.deepEqual(errors, []);
  console.log(safari ? "WebKit" : "Chrome", browser.version(), "verified host-only disclosure, geometry, input, reload, timeout, HTTP and guest traffic.");
} catch (error) {
  if ([value, emoji, ...unusual].some(s => String(error.stack).normalize("NFC").includes(s))) {
    throw new Error("Host phrase check failed (test value omitted)");
  }
  throw error;
} finally {
  await browser.close();
  await mf.dispose();
}
