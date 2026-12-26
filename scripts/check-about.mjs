// Exercise the built SPA on two simulated origins. Never contact the public site or open an email client.
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { chromium } from "playwright-core";
import { assets, config } from "./local-worker.mjs";

const browser = await chromium.launch({ channel: "chrome" });
after(() => browser.close());
const official = "https://dakenbu.com";
const appUrl = config.env.APP_URL.value;
const hasOfficialContact = !appUrl || appUrl === official;

async function openPrivacy(t, origin, width, signedIn = false) {
  const page = await browser.newPage({
    locale: "ja-JP", viewport: { width, height: width === 320 ? 568 : 720 },
    isMobile: width === 320, hasTouch: width === 320, serviceWorkers: "block",
  });
  t.after(() => page.close());
  page.setDefaultTimeout(6000);
  await page.route("**/*", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/api/auth/me") {
      const user = signedIn ? { id: "a", name: "管理者", email: "a@example.org", plan: "free" } : null;
      return route.fulfill({ json: { user, googleEnabled: false } });
    }
    if (request.isNavigationRequest()) return route.fulfill({ path: join(assets, "index.html") });
    if (url.pathname.startsWith("/assets/")) return route.fulfill({ path: join(assets, url.pathname) });
    return route.abort();
  });
  await page.goto(origin + "/privacy");
  await page.locator('main a[href="/about#contact"]').waitFor();
  return page;
}

async function expectFirstVisibleControl(page) {
  // Native history can restore the scroll position a frame before the article restores focus.
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await page.waitForFunction(() => document.querySelector("h1").getBoundingClientRect().bottom < 0);
  const firstVisible = await page.evaluateHandle(() => {
    const top = document.querySelector("header").getBoundingClientRect().bottom;
    return Array.from(document.querySelectorAll("article a, article button")).find(el => {
      const rect = el.getBoundingClientRect();
      return rect.bottom > top && rect.top < innerHeight;
    });
  });
  await page.keyboard.press("Tab");
  assert.ok(await firstVisible.evaluate(el => el === document.activeElement));
  await firstVisible.dispose();
}

for (const width of [1280, 320]) {
  test("フッターとお問い合わせ欄の移動で読み順を保つ（" + width + "px）", async t => {
    const page = await openPrivacy(t, official, width);
    const footer = page.locator('footer a[href="/about"]');
    const title = page.getByRole("heading", { name: "打鍵部について", exact: true });
    const room = page.locator('main a[href="/guide/start"]');
    const expectHeading = async () => {
      await page.waitForURL(official + "/about");
      await title.waitFor();
      await page.waitForFunction(() => document.activeElement?.id === "about-title" && scrollY === 0);
      await page.keyboard.press("Tab");
      assert.ok(await room.evaluate(el => el === document.activeElement));
    };
    await footer.press("Enter");
    await expectHeading();
    // Selecting the footer again returns to the title without adding a history entry.
    await footer.press("Enter");
    await expectHeading();
    await page.goBack();
    await page.locator('main a[href="/about#contact"]').press("Enter");
    await page.waitForURL(official + "/about#contact");
    const contact = page.locator("#contact");
    await contact.waitFor();
    assert.ok(await contact.evaluate(el => el === document.activeElement));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.keyboard.press("Tab");
    if (hasOfficialContact) {
      const reveal = contact.getByRole("button", { name: "メールアドレスを表示" });
      assert.ok(await reveal.evaluate(el => el === document.activeElement));
      const email = contact.locator('a[href^="mailto:"]');
      assert.equal(await email.count(), 0);
      assert.ok((await reveal.boundingBox()).height >= 44);
      if (width === 320) await reveal.tap();
      else await page.keyboard.press("Space");
      assert.ok(await email.evaluate(el => el === document.activeElement));
      assert.ok((await email.boundingBox()).height >= 44);
    }
    await page.goBack();
    const inquiry = page.locator('main a[href="/about#contact"]');
    await page.waitForFunction(() => document.activeElement?.getAttribute("href") === "/about#contact");
    assert.ok(await inquiry.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.bottom > document.querySelector("header").getBoundingClientRect().bottom && rect.top < innerHeight;
    }));
    await page.keyboard.press("Tab");
    assert.ok(await page.locator('main a[href$="/issues"]').evaluate(el => el === document.activeElement));
    await page.goForward();
    await page.waitForFunction(() => document.activeElement?.id === "contact");
    await page.keyboard.press("Tab");
    assert.ok(await contact.evaluate(el => el.contains(document.activeElement)));
    await footer.press("Enter");
    await expectHeading();

    // A direct visit to the fragment creates a different history entry from an SPA visit.
    await page.goto(official + "/about/#contact");
    await page.waitForFunction(() => document.activeElement?.id === "contact");
    // Go from a collapsed header to an expanded one before traversing history.
    if (hasOfficialContact) await page.waitForFunction(() => document.querySelector("header").offsetHeight <= 54);
    if (hasOfficialContact && width === 320) {
      assert.ok(await page.locator("footer nav a").evaluateAll(links =>
        links.length > 0 && links.every(link => link.getBoundingClientRect().height >= 44)));
      // Let the browser save the bottom position before activating the footer link.
      await footer.focus();
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForFunction(() =>
        Math.abs(history.state?.articleTop - document.querySelector("article").getBoundingClientRect().top) < 1);
    }
    await footer.press("Enter");
    await expectHeading();
    if (hasOfficialContact) await page.waitForFunction(() => document.querySelector("header").offsetHeight >= 80);
    await page.goBack();
    await page.waitForFunction(() => {
      const el = document.activeElement;
      if (el?.id !== "contact") return false;
      const rect = el.getBoundingClientRect();
      return rect.top < innerHeight && rect.bottom > 0;
    });
    await page.keyboard.press("Tab");
    assert.ok(await contact.evaluate(el => el.contains(document.activeElement)));
    await page.goForward();
    await expectHeading();

    // A saved reading position at the bottom takes precedence over the title.
    if (hasOfficialContact) {
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForFunction(() => history.state?.articleTop < 0);
      await page.goBack();
      await page.waitForFunction(() => document.activeElement?.id === "contact");
      if (width === 320) await page.waitForFunction(() =>
        document.querySelector("#contact button").getBoundingClientRect().top >= document.querySelector("header").getBoundingClientRect().bottom);
      await page.goForward();
      await page.waitForURL(official + "/about");
      await expectFirstVisibleControl(page);

      // A paragraph may extend below the fixed header while its first link is already hidden.
      await page.waitForFunction(() => document.querySelector("header").getBoundingClientRect().height <= 54);
      await room.evaluate(el => {
        const edge = document.querySelector("header").getBoundingClientRect().bottom;
        scrollBy(0, el.getBoundingClientRect().bottom - edge + 10);
      });
      await page.waitForFunction(() => {
        const top = document.querySelector("article").getBoundingClientRect().top;
        const edge = document.querySelector("header").getBoundingClientRect().bottom;
        const link = document.querySelector('main a[href="/guide/start"]');
        return Math.abs(history.state?.articleTop - top) < 1 &&
          link.getBoundingClientRect().bottom < edge && link.parentElement.getBoundingClientRect().bottom > edge;
      });
      await page.goBack();
      await page.waitForFunction(() => document.activeElement?.id === "contact");
      await page.goForward();
      await page.waitForURL(official + "/about");
      await expectFirstVisibleControl(page);

      // A title entirely behind the sticky header is also out of view.
      await page.waitForFunction(() => document.querySelector("header").getBoundingClientRect().height <= 54);
      await title.evaluate(el => {
        const header = document.querySelector("header").getBoundingClientRect();
        scrollBy(0, el.getBoundingClientRect().bottom - header.bottom / 2);
      });
      await page.waitForFunction(() => {
        const top = document.querySelector("article").getBoundingClientRect().top;
        return Math.abs(history.state?.articleTop - top) < 1;
      });
      await page.goBack();
      await page.waitForFunction(() => document.activeElement?.id === "contact");
      await page.goForward();
      await page.waitForURL(official + "/about");
      await page.waitForFunction(() => document.activeElement === document.querySelector("main h1 + p"));
      assert.ok(await page.evaluate(() => {
        const heading = document.querySelector("h1").getBoundingClientRect();
        const header = document.querySelector("header").getBoundingClientRect();
        const focus = document.activeElement.getBoundingClientRect();
        return heading.bottom > 0 && heading.bottom < header.bottom && focus.bottom > header.bottom && focus.top < innerHeight;
      }));
      await page.keyboard.press("Tab");
      assert.ok(await room.evaluate(el => el === document.activeElement));

      // Native fragment focus on Back must not obscure the link the reader chose.
      await page.goto(official + (width === 320 ? "/about/#contact" : "/about"));
      const privacy = page.locator('main a[href="/privacy"]');
      await privacy.evaluate(el => el.scrollIntoView({ block: "center" }));
      await page.waitForFunction(() => history.state?.articleTop < 0);
      await privacy.press("Enter");
      await page.locator('main a[href="/about#contact"]').waitFor();
      await page.goBack();
      await page.waitForFunction(() => document.activeElement?.getAttribute("href") === "/privacy" && scrollY > 0);
      await page.waitForFunction(() => document.querySelector("header").offsetHeight <= 54);
      await page.goForward();
      await page.locator('main a[href="/about#contact"]').waitFor();
      await page.goBack();
      await page.waitForFunction(() => document.activeElement?.getAttribute("href") === "/privacy");
      assert.ok(await privacy.evaluate(el => el === document.activeElement));
      await page.keyboard.press("Tab");
      assert.ok(await contact.evaluate(el => el.contains(document.activeElement)));

      // A second link can be activated without a scroll event to clear the first.
      await room.press("Enter");
      await page.waitForURL(official + "/guide/start");
      await page.locator("main article").waitFor();
      await page.goBack();
      await page.waitForFunction(() => document.activeElement?.getAttribute("href") === "/guide/start");
      assert.ok(await room.evaluate(el => el === document.activeElement));
      await page.keyboard.press("Tab");
      assert.ok(await page.locator('main a[href="/open/often"]').evaluate(el => el === document.activeElement));
    }
  });
}

test("フッターで利用規約を開いて戻るとお問い合わせ欄から操作を続けられる", async t => {
  const page = await openPrivacy(t, official, 320);
  await page.locator('main a[href="/about#contact"]').press("Enter");
  await page.waitForFunction(() => document.activeElement?.id === "contact");
  await page.locator('footer a[href="/terms"]').press("Enter");
  await page.waitForURL(official + "/terms");
  await page.getByRole("heading", { name: "利用規約", exact: true }).waitFor();
  await page.goBack();
  await page.waitForFunction(() => document.activeElement?.id === "contact");
  await page.keyboard.press("Tab");
  assert.ok(await page.locator("#contact").evaluate(el => el.contains(document.activeElement)));
});

test("お問い合わせ欄からフッターに移動して戻っても元のポリシーのリンクを選択する", async t => {
  const page = await openPrivacy(t, official, 320);
  const inquiry = page.locator('main a[href="/about#contact"]');
  await inquiry.press("Enter");
  await page.waitForFunction(() => document.activeElement?.id === "contact");
  const inFooter = () => page.locator("footer").evaluate(el => el.contains(document.activeElement));
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("Tab");
    if (await inFooter()) break;
  }
  assert.ok(await inFooter());
  await page.goBack();
  await page.waitForFunction(() => document.activeElement?.getAttribute("href") === "/about#contact");
  assert.ok(await inquiry.evaluate(el => el === document.activeElement));
  await page.keyboard.press("Tab");
  assert.ok(await page.locator('main a[href$="/issues"]').evaluate(el => el === document.activeElement));
});

for (const signedIn of [false, true]) {
  const action = signedIn ? "ヘッダーのボタンに移って" : "スマホを横向きから縦向きに変えて";
  test(action + "から戻っても問い合わせリンクが画面内で選択される", async t => {
    const page = await openPrivacy(t, official, 320, signedIn);
    if (!signedIn) await page.setViewportSize({ width: 844, height: 390 });
    const inquiry = page.locator('main a[href="/about#contact"]');
    await inquiry.evaluate(el => el.scrollIntoView({ block: "center" }));
    await inquiry.press("Enter");
    await page.waitForFunction(() => document.activeElement?.id === "contact");
    if (signedIn) {
      const logout = page.getByRole("button", { name: "ログアウト", exact: true });
      await logout.focus();
      assert.ok(await logout.evaluate(el => el === document.activeElement));
    } else {
      await page.setViewportSize({ width: 390, height: 844 });
    }
    const expectInquiry = () => page.waitForFunction(() => {
      const el = document.activeElement;
      if (el?.getAttribute("href") !== "/about#contact") return false;
      const rect = el.getBoundingClientRect();
      return rect.top >= document.querySelector("header").getBoundingClientRect().bottom && rect.bottom <= innerHeight;
    });
    await page.goBack();
    await expectInquiry();
    if (!signedIn) {
      // Rotating on the policy itself can also scroll it to the new bottom.
      await page.setViewportSize({ width: 844, height: 390 });
      await page.waitForFunction(() =>
        Math.abs(history.state?.articleTop - document.querySelector("article").getBoundingClientRect().top) < 2);
      await page.goForward();
      await page.locator("#contact").waitFor();
      await page.goBack();
      await expectInquiry();
    }
    await page.keyboard.press("Tab");
    assert.ok(await page.locator('main a[href$="/issues"]').evaluate(el => el === document.activeElement));
  });
}

test("ポリシーに戻って冒頭までスクロールした後は、新しい閲覧位置を優先する", async t => {
  const page = await openPrivacy(t, official, 320);
  const inquiry = page.locator('main a[href="/about#contact"]');
  await inquiry.press("Enter");
  await page.waitForFunction(() => document.activeElement?.id === "contact");
  await page.goBack();
  await page.waitForFunction(() => document.activeElement?.getAttribute("href") === "/about#contact");
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  await page.waitForFunction(() => history.state?.articleTop === "start");
  assert.ok(await inquiry.evaluate(el => el === document.activeElement));
  await page.goForward();
  await page.locator("#contact").waitFor();
  await page.goBack();
  await inquiry.waitFor();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.ok(await page.evaluate(() => scrollY === 0 && document.activeElement?.getAttribute("href") !== "/about#contact"));
});

test("外部リンクから戻ってページを読み直しても、前の内部リンクに戻らない", async t => {
  const page = await openPrivacy(t, official, 1280);
  await page.setViewportSize({ width: 1280, height: 1600 });
  await page.goto(official + "/about");
  const room = page.locator('main a[href="/guide/start"]');
  await room.press("Enter");
  await page.waitForURL(official + "/guide/start");
  await page.locator("main article").waitFor();
  await page.goBack();
  await page.waitForFunction(() => document.activeElement?.getAttribute("href") === "/guide/start");
  const issues = page.locator('main a[href$="/issues"]');
  const url = await issues.getAttribute("href");
  // Simulate a different origin locally. Reload to avoid depending on the back/forward cache.
  await page.route(url, route => route.fulfill({ contentType: "text/html", body: "<p>Issues</p>" }));
  await issues.press("Enter");
  await page.waitForURL(url);
  await page.goBack();
  await page.waitForURL(official + "/about");
  await page.reload();
  await issues.waitFor();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.ok(await issues.evaluate(el => el === document.activeElement));
});

test("本文を読み込む間に移したフォーカスを奪わない", async t => {
  const page = await openPrivacy(t, official, 1280);
  const resume = Promise.withResolvers();
  await page.route(/\/AboutPage-[^/]+\.js$/, async route => {
    await resume.promise;
    await route.fallback();
  });
  const next = page.locator('footer a[href="/docs/api"]');
  try {
    await page.locator('footer a[href="/about"]').press("Enter");
    await page.locator('main [aria-busy="true"]').waitFor();
    await page.keyboard.press("Tab");
    assert.ok(await next.evaluate(el => el === document.activeElement));
  } finally {
    resume.resolve();
  }
  await page.locator("#about-title").waitFor();
  assert.ok(await next.evaluate(el => el === document.activeElement));
});

test("別ドメインでは公式のメール窓口を表示しない", async t => {
  const page = await openPrivacy(t, "https://typing.example.org", 320);
  await page.locator('main a[href="/about#contact"]').tap();
  await page.locator("#contact").waitFor();
  assert.equal(await page.locator('#contact button, main a[href^="mailto:"]').count(), 0);
  assert.doesNotMatch(await page.locator("main").innerText(), /藤本|埼玉大学/);
});

test("ガイドの再読み込みを待つ間にフッターが選択されていても保存位置に戻る", async t => {
  const page = await openPrivacy(t, official, 320);
  await page.goto(official + "/guide/room#live");
  await page.locator("#live").waitFor();
  const terms = page.locator('footer a[href="/terms"]');
  await terms.focus();
  await page.waitForFunction(() => {
    const article = document.querySelector("article");
    return document.activeElement?.closest("footer") &&
      document.querySelector("header").offsetHeight <= 54 &&
      Math.abs(history.state?.articleTop - article.getBoundingClientRect().top) < 2;
  });
  const saved = await page.evaluate(() => history.state.articleTop);
  assert.ok(saved < 0);
  await terms.press("Enter");
  await page.waitForURL(official + "/terms");
  await page.reload();
  await page.locator("article").waitFor();
  await page.locator('footer a[href="/privacy"]').press("Enter");
  await page.locator('main a[href="/about#contact"]').waitFor();
  await page.goBack();
  await page.waitForURL(official + "/terms");
  await page.locator("article").waitFor();

  const resume = Promise.withResolvers();
  await page.route(/\/RoomGuidePage-[^/]+\.js$/, async route => {
    await resume.promise;
    await route.fallback();
  });
  try {
    await page.goBack();
    await page.waitForURL(official + "/guide/room#live");
    // The back/forward cache may have kept the whole document.
    await page.locator('main [aria-busy="true"], main #live').first().waitFor();
  } finally {
    resume.resolve();
  }
  await page.locator("#live").waitFor();
  await page.waitForFunction(y => Math.abs(document.querySelector("article").getBoundingClientRect().top - y) < 2, saved);
});
