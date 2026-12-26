// Run after npm run build. Each visitor has a disposable browser profile.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright-core";
import { assertLiveHeaders, localWorker, migrateTestDatabase } from "./local-worker.mjs";
import { reconnectTogether } from "./check-temporary-recovery.mjs";

const mf = localWorker();
const useWebKit = process.env.LIVE_ENTRY_BROWSER === "webkit";
const browser = useWebKit ? await webkit.launch() :
  await chromium.launch({ channel: "chrome", ignoreDefaultArgs: ["--disable-back-forward-cache"] });
console.log(useWebKit ? "WebKit" : "Chrome", browser.version());
const button = (page, name) => page.getByRole("button", { name, exact: true });
const field = (page, name) => page.getByLabel(name, { exact: true });
const name = page => field(page, "ニックネーム");
const phrase = page => page.getByLabel(/^合言葉(?:を決める)?$/);
const code = page => field(page, "部屋番号");
const submit = page => button(page, "参加して待機");
const errors = [];
const checked = new Set();
const word = "あおぞら";
const progress = async (page, completed, total = 3) => {
  const bar = page.getByRole("progressbar");
  await bar.waitFor();
  assert.equal(await bar.getAttribute("aria-valuemax"), String(total));
  assert.equal(await bar.getAttribute("aria-valuenow"), String(completed));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
};
const capture = async (page, label) => {
  if (!process.env.LIVE_SCREENSHOTS) return;
  await page.screenshot({ path: resolve(process.env.LIVE_SCREENSHOTS, label + ".png"), fullPage: true });
};
const compose = async input => {
  assert.equal(await input.evaluate(el => el.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", keyCode: 229, isComposing: true, bubbles: true, cancelable: true,
  }))), false);
};
const cursor = async input => input.evaluate(el => [document.activeElement === el, el.selectionStart, el.selectionEnd]);
async function delayJoin(page, nickname) {
  await page.evaluate(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function(data) {
      if (JSON.parse(data).type !== "join") return send.call(this, data);
      WebSocket.prototype.send = send;
      window.submitLate = () => send.call(this, data);
    };
  });
  await name(page).fill(nickname);
  await submit(page).click();
  await page.waitForFunction(() => !!window.submitLate);
  return () => page.evaluate(() => window.submitLate());
}
const checkStorage = async page => {
  assert.ok(await page.evaluate(value => !JSON.stringify([localStorage, sessionStorage, history.state, location.href])
    .normalize("NFC").includes(value), word));
};
try {
  await migrateTestDatabase(await mf.getD1Database("DB"));
  const { origin } = await mf.ready;
  let creates = 0;
  async function visit(url = origin + "/live", width = 375) {
    const context = await browser.newContext({ locale: "ja-JP", viewport: { width, height: 740 }, serviceWorkers: "block" });
    await context.route("**/*", route => {
      const request = route.request();
      const dest = new URL(request.url());
      if (dest.pathname === "/api/live/create") creates++;
      if (decodeURIComponent(dest.href).normalize("NFC").includes(word) ||
        (!/^\/api\/live\/(create|enter)$/.test(dest.pathname) && request.postData()?.normalize("NFC").includes(word))) {
        errors.push("phrase beyond creation/admission");
      }
      return dest.origin === origin ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", err => errors.push(err.name));
    page.on("response", response => {
      const op = new URL(response.url()).pathname.match(/^\/api\/live\/(enter|recover)$/)?.[1];
      if (!op) return;
      assertLiveHeaders(new Headers(response.headers()), op);
      checked.add(op);
    });
    await page.goto(url);
    return page;
  }
  const broken = await visit(origin + "/live/invalid");
  await broken.getByText("この招待リンクは使えません。").waitFor();
  assert.equal(await broken.locator("main input").count(), 0);
  await broken.getByRole("link", { name: "全体練習に戻る" }).click();
  await button(broken, "参加する").waitFor();
  await broken.close();
  const host = await visit(undefined, 320);
  await button(host, "一時ルームを作る").waitFor();
  assert.equal(await host.getByRole("link", { name: "通常ルームを作る", exact: true }).getAttribute("href"), "/login?mode=register");
  await progress(host, 0);
  assert.equal(await host.locator("main input").count(), 0);
  await capture(host, "mobile-choice");
  assert.ok(await host.locator("#live-check").evaluate(el =>
    el.offsetHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1), "参加手順が途中で折り返されています");
  await button(host, "一時ルームを作る").click();
  await progress(host, 1);
  const daily = host.getByRole("radio", { name: "日常", exact: true });
  const academic = host.getByRole("radio", { name: "論文・レポート", exact: true });
  const ai = host.getByRole("radio", { name: "情報科学・AI", exact: true });
  assert.ok(await daily.isChecked());
  await capture(host, "mobile-pack");
  await host.getByText("「仮説を検証する」", { exact: true }).click();
  assert.ok(await academic.isChecked());
  assert.ok(!await daily.isChecked());
  await academic.press("ArrowDown");
  assert.ok(await ai.isChecked());
  await ai.press("ArrowUp");
  assert.ok(await academic.isChecked());
  await button(host, "招待方法へ").click();
  await host.reload();
  await host.getByText(/論文・レポート.*2〜20人/).waitFor();
  await button(host, "戻る").click();
  assert.ok(await academic.isChecked());
  await daily.check();
  await button(host, "招待方法へ").click();
  await progress(host, 2);
  await capture(host, "mobile-method");
  await host.getByRole("radio", { name: "招待リンク＋合言葉" }).check();
  const canReveal = !!await host.getByText(/募集中は主催者だけが合言葉を見返せます/).count();
  const reveal = async page => {
    await page.bringToFront();
    await button(page, "合言葉を表示").click();
    await button(page, "隠す").waitFor();
    assert.ok(await page.locator(".live-host-word").evaluate((el, value) => el.textContent === value, word));
    await button(page, "隠す").click();
    assert.ok(!await page.locator("main").textContent().then(s => s.includes(word)));
    await checkStorage(page);
  };
  await button(host, "一時ルームを作る").click();
  assert.equal((await cursor(phrase(host)))[0], true);
  const input = "　" + word.normalize("NFD") + " ";
  const mask = () => phrase(host).evaluate(el => [el.type, getComputedStyle(el).getPropertyValue("-webkit-text-security")]);
  assert.deepEqual(await mask(), ["text", "disc"]);
  const composition = useWebKit ? undefined : await host.context().newCDPSession(host);
  if (composition) await composition.send("Input.imeSetComposition", { text: input, selectionStart: 1, selectionEnd: input.length - 1 });
  else await host.keyboard.insertText(input);
  assert.equal(await phrase(host).inputValue(), input);
  await compose(phrase(host));
  await composition?.send("Input.insertText", { text: input });
  await composition?.detach();
  await button(host, "表示").click();
  assert.deepEqual(await mask(), ["text", "none"]);
  assert.equal(await phrase(host).inputValue(), input);
  await button(host, "隠す").click();
  assert.deepEqual(await mask(), ["text", "disc"]);
  assert.equal(await phrase(host).inputValue(), input);
  // Navigate away before the create response gets back, then return from
  // history. Exercise a real BFCache restoration where the browser allows it.
  await host.evaluate(() => addEventListener("pageshow", event => { window.restored = event.persisted; }));
  const created = Promise.withResolvers();
  const drop = Promise.withResolvers();
  await host.route("**/api/live/create", async route => {
    creates++;
    const response = await route.fetch();
    assert.ok(response.ok());
    assertLiveHeaders(new Headers(response.headers()), "create");
    checked.add("create");
    created.resolve(await response.json());
    await drop.promise;
    await route.abort().catch(() => {});
  }, { times: 1 });
  await button(host, "一時ルームを作る").click();
  const lost = await created.promise;
  await host.goto(origin + "/");
  drop.resolve();
  await host.evaluate(() => history.back());
  await host.waitForURL(origin + "/live", { waitUntil: "commit" });
  await button(host, "作成結果を確認する").waitFor();
  assert.equal(await phrase(host).count(), 0);
  assert.equal(await button(host, "一時ルームを作る").count(), 0);
  console.log("Returned to creation receipt via", await host.evaluate(() => window.restored) ? "BFCache." : "page load.");
  await button(host, "作成結果を確認する").click();
  const board = host.locator("[data-room-code]");
  const number = await board.innerText();
  await host.getByText("リンクとは別に合言葉を伝えてください。").waitFor();
  assert.equal(number, lost.code);
  assert.match(number, /^[a-hjkm-np-z2-9]{3}$/);
  assert.equal(host.url(), origin + "/live/" + lost.id);
  await progress(host, 3);
  await checkStorage(host);
  assert.ok(!await host.locator("main").innerText().then(s => s.includes(word)));
  await capture(host, "mobile-host");
  if (canReveal) await reveal(host);
  const position = await board.boundingBox();
  assert.ok(position && position.y > 40 && position.y + position.height < 740);
  await button(host, "自分も打つ").click();
  await progress(host, 0, 1);
  await name(host).fill("下書き");
  await button(host, "進行だけに戻る").click();
  await progress(host, 3);
  assert.equal(await name(host).count(), 0);
  const url = host.url();
  await host.evaluate(() => history.back());
  await button(host, "進行中のルームに戻る").click();
  await button(host, "招待リンクをコピー").waitFor();
  assert.equal(await board.innerText(), number);
  await host.getByText("リンクとは別に合言葉を伝えてください。").waitFor();
  assert.equal(host.url(), url);
  assert.equal(creates, 1);
  await host.setViewportSize({ width: 1120, height: 840 });
  console.log("Recovered exactly one creation after losing the response. Back returned to the same room.");

  const enter = async (page, invite = false) => {
    if (!invite) await code(page).fill(" " + [...number.toUpperCase()]
      .map(c => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join("") + "　");
    await phrase(page).fill(word);
    await button(page, "部屋を確認する").click();
  };
  // Back before the first socket state must invalidate an unused
  // admission too. Forward is now a fresh visit to the invitation.
  const early = await visit();
  // Exercise the native password fallback on engines with CSS masking.
  await early.evaluate(() => {
    const supports = CSS.supports.bind(CSS);
    CSS.supports = (...args) => args[0] !== "-webkit-text-security" && supports(...args);
  });
  await button(early, "参加する").click();
  await early.getByText(/日本語を入力するには「表示」を押してください/).waitFor();
  assert.equal(await phrase(early).getAttribute("type"), "password");
  await button(early, "表示").click();
  assert.equal(await phrase(early).getAttribute("type"), "text");
  const releaseTicket = Promise.withResolvers();
  const ticket = early.waitForRequest("**/api/live/*/ticket");
  await early.route("**/api/live/*/ticket", async route => {
    await releaseTicket.promise;
    await route.abort().catch(() => {});
  }, { times: 2 });
  try {
    await enter(early);
    await ticket;
    assert.equal(early.url(), url);
    assert.equal(await name(early).count(), 0);
    await progress(early, 2);
    await early.getByText("接続を確認中", { exact: true }).waitFor();
    // A reload loses page memory. Back must still recover just this
    // history entry's code even if neither socket received a snapshot.
    const retryTicket = early.waitForRequest("**/api/live/*/ticket");
    await early.reload();
    await retryTicket;
    await early.getByText("接続を確認中", { exact: true }).waitFor();
    await early.goBack();
    assert.equal(await code(early).inputValue(), number);
    assert.equal(await phrase(early).inputValue(), "");
    await checkStorage(early);
    assert.ok(await early.evaluate(() => !Object.keys(sessionStorage).some(key => key.startsWith("dakenbu_temporary_"))));
  } finally { releaseTicket.resolve(); }
  await early.goForward();
  await early.waitForURL(url);
  await phrase(early).waitFor();
  await progress(early, 0, 2);
  assert.equal(await name(early).count(), 0);
  await early.context().close();
  console.log("Back before the first ticket discarded the unused admission. Forward required the phrase again.");
  const guest = await visit(undefined, 320);
  await button(guest, "参加する").click();
  await progress(guest, 1);
  await capture(guest, "mobile-number");
  await code(guest).fill("Ｏ０１");
  await button(guest, "部屋を確認する").click();
  assert.equal((await cursor(code(guest)))[0], true);
  await code(guest).fill(number);
  await phrase(guest).fill("ちがう");
  await button(guest, "部屋を確認する").click();
  await guest.getByText(/部屋番号と合言葉を確認してください/).waitFor();
  assert.equal((await cursor(phrase(guest)))[0], true);
  assert.equal(await name(guest).count(), 0);
  await capture(guest, "mobile-retry");
  await enter(guest);
  await name(guest).waitFor();
  await progress(guest, 2);
  await capture(guest, "mobile-name-entry");
  await checkStorage(guest);
  assert.equal(guest.url(), url);
  await name(guest).fill("取り消し");
  await guest.reload();
  assert.equal(await name(guest).inputValue(), "");
  await button(guest, "戻る").click();
  assert.equal(await code(guest).inputValue(), number);
  assert.equal(await phrase(guest).inputValue(), "");
  await guest.evaluate(() => history.forward());
  await phrase(guest).waitFor();
  assert.equal(await name(guest).count(), 0);
  assert.equal(await phrase(guest).inputValue(), "");
  await guest.evaluate(() => history.back());
  assert.equal(await code(guest).inputValue(), number);
  await enter(guest);
  assert.equal(await name(guest).inputValue(), "");
  await submit(guest).click();
  assert.equal((await cursor(name(guest)))[0], true);
  await name(guest).fill("うちだ");
  await compose(name(guest));
  await name(guest).evaluate(el => el.setSelectionRange(1, 2));
  const pack = host.getByRole("combobox", { name: "問題集" });
  await pack.selectOption("preset-ja-academic");
  await guest.getByText("論文・レポート", { exact: true }).waitFor();
  assert.equal(await host.getByText(/問題集が.*変わりました/).count(), 0);
  assert.deepEqual(await cursor(name(guest)), [true, 1, 2]);
  assert.equal(await name(guest).inputValue(), "うちだ");
  await capture(guest, "mobile-name");
  await guest.getByText("待機 0 / 20人").waitFor();
  // A hidden tab can miss both changes and return to the original pack.
  // The delayed application must still be rejected and the retry explained.
  const stale = await delayJoin(guest, "うちだ");
  await guest.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  for (const value of ["preset-ja-daily", "preset-ja-academic"]) {
    const response = host.waitForResponse("**/api/live/*/pack");
    await pack.selectOption(value);
    assert.ok((await response).ok());
  }
  await stale();
  await guest.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await guest.getByText(/問題集が「論文・レポート」に戻りました。内容を確認/).waitFor();
  await guest.getByText("待機 0 / 20人").waitFor();
  assert.equal(await name(guest).inputValue(), "うちだ");
  console.log("A restored pack prompted a fresh application. The old request took no seat.");

  // Lose one frame before the room sees it. Reauthentication must resolve
  // the uncertainty without resubmitting the guest's application.
  await guest.evaluate(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function(data) {
      if (JSON.parse(data).type !== "join") return send.call(this, data);
      WebSocket.prototype.send = send;
      this.close();
    };
  });
  await name(guest).press("Enter");
  await guest.getByText(/待機は受け付けられていません/).waitFor();
  assert.equal(await name(guest).inputValue(), "うちだ");
  await guest.getByText("待機 0 / 20人").waitFor();
  assert.ok(await submit(guest).isEnabled());
  console.log("A dropped join was not replayed. The name survived a fresh connection.");

  const link = await visit(url);
  await phrase(link).waitFor();
  await progress(link, 0, 2);
  assert.equal(await code(link).count(), 0);
  await enter(link, true);
  await name(link).waitFor();
  await progress(link, 1, 2);
  await name(link).fill("取り消し");
  await button(link, "戻る").click();
  assert.equal(await phrase(link).inputValue(), "");
  await enter(link, true);
  assert.equal(await name(link).inputValue(), "");
  console.log("Number and link entry, Unicode, errors, back, progress, conversion Enter guard and cursor preservation verified.");

  // Two copies of an admitted tab share the guest proof. Delay the
  // second application until it has seen the first tab get the seat.
  const first = await visit();
  await button(first, "参加する").click();
  await enter(first);
  await name(first).waitFor();
  const copy = first.waitForEvent("popup");
  await first.evaluate(() => { window.open(location.href, "_blank"); });
  const second = await copy;
  second.setDefaultTimeout(10000);
  const deliver = await delayJoin(second, "二つ目");
  await name(first).fill("一つ目");
  await submit(first).click();
  await second.getByText("前の画面か別のタブに席が残っています。").waitFor();
  const move = button(second, "このタブに移す");
  assert.ok(await move.isEnabled());
  await deliver();
  await move.click();
  await second.getByText("準備OK・開始待ち").waitFor();
  await first.getByText("別のタブへ移しました。").waitFor();
  assert.match(await first.getByRole("progressbar").getAttribute("aria-valuetext"), /別のタブで待機中/);
  assert.equal(await first.getByText("待機を受け付けました").count(), 0);
  await host.getByText("準備OK 1人／1人").waitFor();
  await second.evaluate(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function(data) {
      if (JSON.parse(data).type !== "leave") return send.call(this, data);
      WebSocket.prototype.send = send;
      window.leaveLate = () => send.call(this, data);
    };
  });
  await button(second, "待機をやめる").click();
  await second.getByText("待機の取り消しを確認しています…").waitFor();
  assert.ok(await button(second, "待機をやめる").isDisabled());
  await second.evaluate(() => window.leaveLate());
  await guest.getByText("待機 0 / 20人").waitFor();
  await first.context().close();
  console.log("Simultaneous applications from two copies settled immediately. One seat transferred on request.");

  // A single tab can also see a seat on an earlier page, until the
  // disconnection grace period ends. Returning must not take it over.
  const returning = await visit();
  await button(returning, "参加する").click();
  await enter(returning);
  await name(returning).fill("さとう");
  await submit(returning).click();
  await returning.getByText("準備OK・開始待ち").waitFor();
  await returning.getByRole("link", { name: /全体練習に戻る/ }).first().click();
  await button(returning, "参加する").waitFor();
  await returning.goBack();
  await returning.getByText("前の画面か別のタブに席が残っています。").waitFor();
  await returning.getByText("待機中の席があります").waitFor();
  await button(returning, "このタブに移す").click();
  await returning.getByText("準備OK・開始待ち").waitFor();
  await host.getByText("準備OK 1人／1人").waitFor();
  await button(returning, "待機をやめる").click();
  await guest.getByText("待機 0 / 20人").waitFor();
  await returning.context().close();
  console.log("Returning in one tab recovered its one earlier seat on request.");

  // Fill the first 19 seats while the two candidates keep editing.
  const seated = await Promise.all(Array.from({ length: 19 }, async (_, i) => {
    const page = await visit();
    await button(page, "参加する").click();
    await enter(page);
    await name(page).fill("部員" + (i + 1));
    await submit(page).click();
    await page.getByText("準備OK・開始待ち").waitFor();
    return page;
  }));
  await guest.getByText("待機 19 / 20人").waitFor();
  await link.getByText("待機 19 / 20人").waitFor();
  const deliverLast = await delayJoin(link, "まつだ");
  await submit(guest).click();
  await guest.getByText("準備OK・開始待ち").waitFor();
  await progress(guest, 3);
  await capture(guest, "mobile-waiting");
  assert.ok(await guest.getByRole("progressbar").evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  }), "待機確定の表示が隠れています");
  await deliverLast();
  await link.getByText(/直前に満員になりました/).waitFor();
  await progress(link, 1, 2);
  assert.ok(await submit(link).isDisabled());
  assert.equal(await name(link).inputValue(), "まつだ");
  await host.getByText("準備OK 20人／20人").waitFor();
  const late = await visit();
  await button(late, "参加する").click();
  await enter(late);
  await late.getByText(/今回は満員です/).waitFor();
  assert.equal(await name(late).count(), 0);
  await progress(late, 2);
  await capture(late, "mobile-full");
  await button(host, "部員1を待機から外す").click();
  await link.getByText(/空きが出ました/).waitFor();
  await name(late).waitFor();
  assert.equal(await name(link).inputValue(), "まつだ");
  await link.getByText("待機 19 / 20人").waitFor();
  assert.ok(await submit(link).isEnabled());
  await submit(link).click();
  await link.getByText("準備OK・開始待ち").waitFor();
  await progress(link, 2, 2);
  await host.getByText("準備OK 20人／20人").waitFor();
  assert.ok(await submit(late).isDisabled());
  console.log("19 + 2 contenders: one winner, no automatic admission, late arrivals wait without giving a name.");

  // A healthy socket should let the guest return before the 30s seat
  // deadline even if the separate status request never comes back.
  const unblock = Promise.withResolvers();
  const status = guest.waitForRequest("**/api/live/*/status");
  await guest.route("**/api/live/*/status", async route => {
    await unblock.promise;
    await route.abort().catch(() => {});
  }, { times: 1 });
  await guest.evaluate(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function(data) {
      if (JSON.parse(data).check) {
        window.checkedOnSocket = true;
        WebSocket.prototype.send = send;
      }
      return send.call(this, data);
    };
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  try {
    await status;
    await button(guest, "待機に戻る").waitFor({ timeout: 5500 });
    assert.ok(await guest.evaluate(() => window.checkedOnSocket));
    await button(guest, "待機に戻る").click();
    await host.getByText("準備OK 20人／20人").waitFor();
  } finally { unblock.resolve(); }
  console.log("A fresh socket check restored a waiting guest when HTTP status stalled.");

  if (process.env.LIVE_RECOVERY === "1") {
    // Member 1 has been removed. The two contenders now occupy seats.
    await reconnectTogether(host, [...seated.slice(1), guest, link], button);
  }

  // A denial while the original is still connected cannot be saved up
  // and redeemed by navigating Back after the host has disconnected.
  const blocked = host.waitForEvent("popup");
  await host.evaluate(() => { window.open(location.href, "_blank"); });
  const denied = await blocked;
  denied.setDefaultTimeout(10000);
  const rejected = denied.waitForResponse("**/api/live/*/ticket");
  await button(denied, "接続し直す").click();
  assert.equal((await rejected).status(), 429);
  await denied.getByText(/元のタブで続けてください/).waitFor();
  await denied.getByRole("link", { name: "全体練習に戻る", exact: true }).click();
  await button(denied, "参加する").waitFor();
  // Copy sessionStorage now, but let the original disconnect before
  // loading the copy. It still needs explicit consent to take the role.
  const release = Promise.withResolvers();
  const copied = Promise.withResolvers();
  await host.context().route(url, async route => {
    copied.resolve();
    await release.promise;
    await route.continue();
  }, { times: 1 });
  const opened = host.waitForEvent("popup", { timeout: 20000 });
  await host.evaluate(() => { window.open(location.href, "_blank"); });
  await copied.promise;
  await host.evaluate(() => history.back());
  await late.getByText(/主催者の再接続を待っています/).waitFor();
  await denied.evaluate(() => history.back());
  await denied.getByText(/元のタブで続けてください/).waitFor();
  assert.equal(await button(denied, "準備OKの人でスタート").count(), 0);
  await denied.close();
  release.resolve();
  const duplicate = await opened;
  duplicate.setDefaultTimeout(10000);
  await duplicate.getByText(/元のタブで続けてください/).waitFor();
  assert.equal(await button(duplicate, "準備OKの人でスタート").count(), 0);
  assert.equal(await button(duplicate, "合言葉を表示").count(), 0);
  await button(duplicate, "接続し直す").click();
  await duplicate.getByText("準備OK 20人／20人").waitFor();
  if (canReveal) {
    await reveal(duplicate);
    console.log("Verified display after recovery and explicit handoff at full capacity.");
  }
  await button(host, "進行中のルームに戻る").click();
  await host.getByText(/別のタブで進行中です/).waitFor();
  assert.equal(await button(host, "準備OKの人でスタート").count(), 0);
  assert.equal(await button(host, "合言葉を表示").count(), 0);
  await host.getByRole("link", { name: /全体練習に戻る/ }).click();
  await button(host, "参加する").click();
  await enter(host);
  await host.getByText(/別のタブで進行中です/).waitFor();
  assert.equal(await name(host).count(), 0);
  console.log("The delayed duplicate took over only on request. The previous tab could not regain control.");
  await button(duplicate, "一時ルームを終了").click();
  await duplicate.getByRole("group", { name: "一時ルームを終了しますか？" }).getByRole("button", { name: "一時ルームを終了" }).click();
  for (const page of [host, duplicate, guest, link, late]) {
    await page.getByText("この一時ルームは終了しました").waitFor();
    assert.equal(await name(page).count(), 0);
    await checkStorage(page);
  }
  const retry = await visit();
  await button(retry, "参加する").click();
  await enter(retry);
  await retry.getByText(/部屋番号と合言葉を確認してください/).waitFor();
  assert.equal(await name(retry).count(), 0);
  // Check an undelivered creation from the chooser, where no previous
  // pack selection is available. Do not default to creating a daily room.
  const retryHost = await visit();
  await button(retryHost, "一時ルームを作る").click();
  const selection = retryHost.getByRole("radio", { name: "論文・レポート", exact: true });
  await selection.check();
  await button(retryHost, "招待方法へ").click();
  await phrase(retryHost).fill(word);
  let sent = 0;
  await retryHost.route("**/api/live/create", route => {
    sent++;
    assert.equal(route.request().postDataJSON().packId, "preset-ja-academic");
    return route.abort();
  });
  await button(retryHost, "一時ルームを作る").click();
  await button(retryHost, "作成結果を確認する").waitFor();
  await button(retryHost, "戻る").click();
  await selection.waitFor();
  assert.ok(await selection.isChecked());
  assert.equal(await retryHost.getByRole("radio", { disabled: true }).count(), 3);
  await button(retryHost, "作成結果の確認へ").click();
  await button(retryHost, "作成結果を確認する").waitFor();
  assert.equal(await button(retryHost, "一時ルームを作る").count(), 0);
  await button(retryHost, "戻る").click();
  await selection.waitFor();
  await button(retryHost, "戻る").click();
  await button(retryHost, "一時ルームを作る").waitFor();
  await retryHost.reload();
  await progress(retryHost, 0);
  await button(retryHost, "作成結果を確認する").click();
  await button(retryHost, "作成結果を確認する").click();
  await retryHost.getByText(/進行中のルームはありません/).waitFor();
  await progress(retryHost, 1);
  assert.equal(await button(retryHost, "一時ルームを作る").count(), 0);
  await selection.check();
  await button(retryHost, "招待方法へ").click();
  await retryHost.getByText(/論文・レポート.*2〜20人/).waitFor();
  assert.equal(await phrase(retryHost).inputValue(), "");
  await button(retryHost, "戻る").click();
  assert.ok(await selection.isChecked());
  assert.equal(sent, 1);
  await retryHost.context().close();
  console.log("An undelivered creation reached the pack chooser after recovery. No resubmission.");
  assert.deepEqual([...checked].sort(), ["create", "enter", "recover"]);
  assert.deepEqual(errors, []);
  console.log("No passphrase in browser storage, links or unrelated traffic. All views closed.");
} finally {
  await browser.close();
  await mf.dispose();
}
