// Run after npm run build. This creates no real accounts or public rooms.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { chromium } from "playwright-core";
import { checkReturningHost, delayGuestClosure, holdFirstJoin } from "./check-temporary-recovery.mjs";
import { checkHostSignal, checkLiveStart, lobbyGeometry } from "./check-live-start.mjs";

function dropSuccessfulScores() {
  const replies = [];
  const handle = async route => {
    const response = await route.fetch({ maxRedirects: 0 });
    const reply = { status: response.status(), dropped: false };
    replies.push(reply);
    if (!response.ok()) return route.fulfill({ response });
    await route.abort("failed");
    reply.dropped = true;
  };
  return { handle, replies };
}

// Exercise the same Playwright route without submitting extra game results.
async function checkScoreRoute(browser) {
  let status;
  await using server = createServer((request, response) => {
    if (request.url === "/scores") return response.writeHead(status).end();
    response.writeHead(200, { "Content-Type": "text/html" }).end("<title>Scores</title>");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  await using page = await browser.newPage();
  const { handle, replies } = dropSuccessfulScores();
  await page.route(origin + "/scores", handle);
  await page.goto(origin);
  const received = [];
  for (status of [200, 201, 299, 300, 409, 500]) {
    received.push(await page.evaluate(() => fetch("/scores", { method: "POST" }).then(r => r.status, () => "failed")));
  }
  assert.deepEqual(received, ["failed", "failed", "failed", 300, 409, 500]);
  assert.deepEqual(replies, [
    { status: 200, dropped: true }, { status: 201, dropped: true }, { status: 299, dropped: true },
    { status: 300, dropped: false }, { status: 409, dropped: false }, { status: 500, dropped: false },
  ]);
}

// This check can also run before the Worker is built.
if (process.argv.includes("--score-route-only")) {
  const browser = await chromium.launch({ channel: "chrome" });
  try { await checkScoreRoute(browser); }
  finally { await browser.close(); }
  process.exit();
}

const { assertLiveHeaders, config, liveHeaderChecks, localWorker, migrateTestDatabase } = await import("./local-worker.mjs");
assert.ok(config.exports.TemporaryLive);
assert.ok(config.exports.TemporaryQuota);
assert.ok(config.exports.TemporaryDirectory);
const numbered = process.env.LIVE_LINK_ONLY !== "1";
const phrase = "あおぞら";
const mf = localWorker();
const browser = await chromium.launch({ channel: "chrome" });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const capture = async (page, name) => {
  if (!process.env.LIVE_SCREENSHOTS) return;
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  await page.screenshot({
    fullPage: true, path: resolve(process.env.LIVE_SCREENSHOTS, name + ".png"),
  });
};
const pages = [];
const errors = [];
const recovery = process.env.LIVE_RECOVERY === "1";
const checks = liveHeaderChecks();
let checkClosure;
let checkHostHistory;
try {
  await checkScoreRoute(browser);
  const db = await mf.getD1Database("DB");
  await migrateTestDatabase(db);
  const { origin } = await mf.ready;
  const entry = await fetch(origin + "/live");
  assert.equal(entry.status, 200);
  assert.match(entry.headers.get("content-security-policy"), /connect-src 'self'/);
  await entry.body.cancel();
  let inviteId;
  async function visit(path, width = 1160) {
    const context = await browser.newContext({ locale: "ja-JP", viewport: { width, height: 860 }, serviceWorkers: "block" });
    const page = await context.newPage();
    await checks.watch(page);
    pages.push(page);
    page.setDefaultTimeout(10000);
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === "/api/usage") {
        const headers = await request.allHeaders();
        if (headers.cookie || headers.referer || url.search) errors.push("Credentials or URL context in usage request");
      }
      if (url.origin !== origin || url.pathname === "/api/visits" || url.pathname === "/api/usage") {
        const sent = [url.href, request.headers().referer, request.postData()].join(" ");
        if ((inviteId && sent.includes(inviteId)) || /live(?:\/|%2f)[\w-]{22}/i.test(sent) || sent.includes(phrase)) {
          errors.push("Invitation in an external or analytics request");
        }
      }
      return url.origin === origin ? route.continue() : route.abort();
    });
    await page.addInitScript(() => {
      localStorage.setItem("dakenbu_sound_enabled", "false");
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.invite = text; } } });
    });
    page.on("pageerror", err => errors.push(err.message.slice(0, 80)));
    page.on("response", r => {
      if (r.url().includes("/api/live/") && r.status() >= 500) errors.push([r.status(), r.url().split("/").at(-1)]);
    });
    const response = await page.goto(origin + path);
    if (path.startsWith("/live/")) {
      assert.match(response.headers()["content-security-policy"], /connect-src 'self'/);
      assert.equal(response.headers()["x-robots-tag"], "noindex");
      assert.equal(response.headers()["referrer-policy"], "no-referrer");
      assert.equal(response.headers()["cache-control"], "no-store");
      if (numbered) {
        await page.getByLabel("合言葉", { exact: true }).fill(phrase);
        await button(page, "部屋を確認する").click();
      }
    }
    return page;
  }

  const host = await visit("/");
  await capture(host, "home");
  await host.getByRole("link", { name: /^(?:一時ルームを作る|全員登録不要の一時ルームへ|全体練習を開く(?:（全員登録不要）)?)$/ }).click();
  await button(host, "参加する").waitFor();
  await capture(host, "temporary-start");
  await button(host, "一時ルームを作る").click();
  await button(host, "招待方法へ").click();
  const canReveal = numbered && !!await host.getByText(/募集中は主催者だけが合言葉を見返せます/).count();
  if (numbered) {
    assert.ok(await host.getByRole("radio", { name: "部屋番号＋合言葉" }).isChecked());
    await host.getByLabel("合言葉を決める", { exact: true }).fill(phrase);
  } else {
    await host.getByRole("radio", { name: "招待リンクだけ", exact: true }).check();
    assert.equal(await host.locator("[name=passcode]").count(), 0);
  }
  await button(host, "一時ルームを作る").click();
  if (numbered) assert.match(await host.locator("[data-room-code]").innerText(), /^[a-hjkm-np-z2-9]{3}$/);
  await host.setViewportSize({ width: 320, height: 568 });
  await button(host, "一時ルームを終了").click();
  const confirm = host.getByRole("group", { name: "一時ルームを終了しますか？" });
  await confirm.getByText(/全員の成績と履歴が消えます/).waitFor();
  assert.equal(await confirm.getByRole("button").count(), 2);
  assert.ok(await confirm.evaluate(el => document.documentElement.scrollWidth === innerWidth &&
    Array.from(el.querySelectorAll("p, button")).every(item => item.getBoundingClientRect().right <= innerWidth)));
  await button(host, "キャンセル").click();
  await host.setViewportSize({ width: 1160, height: 860 });
  await button(host, "招待リンクをコピー").click();
  const invite = await host.evaluate(() => window.invite);
  assert.equal(invite, host.url());
  const path = new URL(invite).pathname;
  assert.match(path, /^\/live\/[\w-]{22}$/);
  inviteId = path.split("/").at(-1);
  const guest = await visit(path, 390);
  const join = async (page, name) => {
    await page.getByLabel(/ニックネーム/).fill(name);
    await button(page, "参加して待機").click();
    await page.getByText("準備OK・開始待ち").waitFor();
  };
  await guest.getByText(/一時ルームが終了すると成績/).waitFor();
  await capture(guest, "temporary-guest");
  const releaseJoin = recovery && await holdFirstJoin(guest, button);
  await host.getByRole("combobox", { name: "問題集" }).selectOption("preset-ja-academic");
  await guest.getByText("論文・レポート", { exact: true }).waitFor();
  if (releaseJoin) await releaseJoin();
  assert.equal(await button(guest, "準備OKの人でスタート").count(), 0);
  const opened = guest.waitForEvent("popup");
  await guest.evaluate(() => { window.open(location.href, "_blank"); });
  const copy = await opened;
  copy.setDefaultTimeout(10000);
  await copy.getByLabel("ニックネーム").waitFor();
  await join(guest, "参加太郎");
  await button(copy, "このタブに移す").waitFor();
  await button(copy, "このタブに移す").click();
  await copy.getByText("準備OK・開始待ち").waitFor();
  await guest.getByText("別のタブへ移しました。").waitFor();
  assert.equal(await button(guest, "待機をやめる").count(), 0);
  await button(guest, "このタブに移す").click();
  await guest.getByText("準備OK・開始待ち").waitFor();
  await copy.getByText("別のタブへ移しました。").waitFor();
  await host.getByText("準備OK 1人／1人").waitFor();
  await button(host, "参加太郎を待機から外す").click();
  await button(guest, "参加して待機").waitFor();
  await copy.getByText("参加太郎 さん", { exact: true }).waitFor();
  assert.equal(await copy.getByLabel("ニックネーム").count(), 0);
  await button(guest, "参加して待機").click();
  await guest.getByText("準備OK・開始待ち").waitFor();
  await host.reload();
  await button(host, "招待リンクをコピー").waitFor();
  // A tab opened with an opener starts with a copy of sessionStorage.
  // It must not be able to displace the host who still holds the socket.
  const popup = host.waitForEvent("popup");
  await host.evaluate(() => { window.open(location.href, "_blank"); });
  const duplicate = await popup;
  try {
    await duplicate.getByText(/別のタブで進行中なら、元のタブで続けてください/).waitFor({ timeout: 8000 });
    assert.equal(await button(duplicate, "準備OKの人でスタート").count(), 0);
    await button(host, "準備OKの人でスタート").waitFor();
    if (recovery) {
      let tickets = 0;
      duplicate.on("request", req => { if (req.url().endsWith("/ticket")) tickets++; });
      checkHostHistory = await checkReturningHost(host, button, mf);
      assert.equal(tickets, 0);
    }
  } finally { await duplicate.close(); }
  const count = Number(process.env.LIVE_PLAYERS ?? 2);
  const hostOnly = process.env.LIVE_HOST_ONLY === "1";
  assert.ok(Number.isInteger(count) && count >= 2 && count <= 20);
  const players = [guest];
  if (!hostOnly) {
    await button(host, "自分も打つ").click();
    await join(host, "主催花子");
    players.push(host);
  }
  players.push(...await Promise.all(Array.from({ length: count - players.length }, async (_, i) => {
    const page = await visit(path);
    await join(page, "部員" + (i + 1));
    return page;
  })));
  const late = await visit(path);
  if (count === 20) await late.getByText("今回は満員です").waitFor();
  else await button(late, "参加して待機").waitFor();
  assert.doesNotMatch(await late.locator("main").innerText(), /主催花子|参加太郎|部員1/);
  const url = origin + "/api" + path + "/";
  const external = { guest: randomBytes(16).toString("hex"), tab: randomBytes(16).toString("hex") };
  const post = async (op, data = external) => fetch(url + op, {
    method: "POST", headers: { Origin: origin, "content-type": "application/json" }, body: JSON.stringify(data),
  });
  if (numbered) {
    assert.equal((await post("status")).status, 401);
    const entered = await fetch(origin + "/api/live/enter", {
      method: "POST", headers: { Origin: origin, "content-type": "application/json" },
      body: JSON.stringify({ guest: external.guest, code: await host.locator("[data-room-code]").innerText(), passcode: phrase }),
    });
    assert.equal(entered.status, 200);
    external.guest = (await entered.json()).guest;
  }
  const state = await post("status");
  assert.equal(state.status, 200);
  assertLiveHeaders(state.headers, "status");
  assert.equal((await fetch(url + "status", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(external),
  })).status, 403);
  const publicView = (await state.json()).view;
  assert.equal(publicView.owner, false);
  assert.equal(publicView.round.roster, undefined);
  // The HTTP fallback also acknowledges an already absent seat.
  const left = await post("leave", { ...external, id: publicView.round.id, seatVersion: 1 });
  assert.equal(left.status, 200);
  assertLiveHeaders(left.headers, "leave");
  assert.equal((await left.json()).view.round.count, count);
  for (const op of ["start", "close"]) {
    const unauthorized = await post(op, { ...external, id: publicView.round.id, owner: true });
    assert.equal(unauthorized.status, 403);
  }
  await capture(host, "temporary-lobby");
  console.log("Private guest lobby, host reload, duplicate tab, change of pack and seat removal verified.");
  const scores = dropSuccessfulScores();
  await guest.route(url + "scores", scores.handle);
  const rounds = Number(process.env.LIVE_ROUNDS ?? 2);
  assert.ok([1, 2].includes(rounds));
  for (let n = 1; n <= rounds; n++) {
    const firstReply = scores.replies.length;
    if (n > 1) await Promise.all(players.map(page => button(page, "次も参加する").click()));
    if (hostOnly && n === 2) await host.setViewportSize({ width: 640, height: 360 });
    await host.getByText(`準備OK ${count}人／${count}人`).waitFor();
    if (canReveal) {
      await host.bringToFront();
      // Return to the invitation as a playing host. At 1160 × 860 the
      // guide fits below the title, but the bottom of the board does not.
      if (!hostOnly) await host.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
      await button(host, "合言葉を表示").click();
      await button(host, "隠す").waitFor();
      assert.ok(await host.locator(".live-host-word").evaluate((el, value) => el.textContent === value, phrase));
    }
    const start = button(host, "準備OKの人でスタート");
    await start.scrollIntoViewIfNeeded();
    const waiting = await lobbyGeometry(hostOnly ? [...players, host] : players);
    if (hostOnly && n === 2 && process.env.LIVE_SCREENSHOTS) {
      await host.screenshot({ path: resolve(process.env.LIVE_SCREENSHOTS, "temporary-rematch.png") });
    }
    await start.click();
    const [opening] = await Promise.all([
      checkLiveStart(players, async () => {
        assert.equal(await button(host, "合言葉を表示").count(), 0);
        assert.ok(!await host.locator("main").textContent().then(text => text.includes(phrase)));
      }, waiting),
      hostOnly && checkHostSignal(host, waiting.at(-1)),
    ]);
    await Promise.all(players.map((page, i) => page.keyboard.type(opening[i])));
    console.log("Temporary round", n, "started for", count, "players.");
    await Promise.all(players.map(page => page.locator("#live-results").waitFor({ timeout: 75000 })));
    if (hostOnly) {
      await host.locator("#live-results").waitFor();
      assert.equal(await host.locator(".live-ranking tbody tr").count(), count);
      assert.equal(await host.getByText(/このルームでの自己ベスト/).count(), 0);
    }
    for (const page of players) {
      assert.equal(await page.locator(".live-ranking tbody tr").count(), count);
      await page.getByText(/このルームでの自己ベスト/).waitFor();
      const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
      assert.doesNotMatch(stored, /主催花子|参加太郎|correctKeys|accuracy|score|dakenbu_member|あおぞら/);
      const cta = page.getByRole("link", { name: /登録して通常のルームを作る/ });
      assert.equal(await cta.getAttribute("href"), "/login?mode=register");
      assert.equal(await cta.getAttribute("rel"), "noopener noreferrer");
    }
    assert.deepEqual((await (await post("history")).json()).results, []);
    const replies = scores.replies.slice(firstReply);
    assert.ok(replies.some(({ status, dropped }) => status >= 200 && status < 300 && dropped),
      "lost score acknowledgement in round " + n);
    for (const { status, dropped } of replies) assert.equal(dropped, status >= 200 && status < 300);
    assert.doesNotMatch(await guest.locator("main").innerText(), /送信を確認中|記録が届いたか|今回の集計には入りませんでした/);
    assert.equal(await late.locator(".live-ranking").count(), 0);
    assert.equal(await button(late, "このルームの履歴").count(), 0);
    if (n === 1) {
      await capture(host, "temporary-result");
      if (checkHostHistory) await checkHostHistory();
      await button(copy, "次も参加する").waitFor();
      await button(copy, "このルームの履歴").click();
      await copy.getByRole("region", { name: "全体練習の履歴" }).getByText(/第1回.*論文・レポート/).waitFor();
      assert.equal(await copy.getByLabel("ニックネーム").count(), 0);
      await copy.close();
    }
    if (recovery && n === rounds) checkClosure = await delayGuestClosure(guest);
    await guest.reload();
    await guest.locator("#live-results").waitFor();
    await button(guest, "このルームの履歴").click();
    const history = guest.getByRole("region", { name: "全体練習の履歴" });
    await history.getByText(/第1回.*論文・レポート/).click();
    await history.getByText("この回の番付").waitFor();
    assert.equal(await history.locator(".live-ranking tbody tr").count(), count);
    assert.equal(await history.getByRole("button", { name: /第\d+回.*論文・レポート/ }).count(), n);
    assert.equal(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await capture(guest, "temporary-history");
    await button(guest, "このルームの履歴").click();
    console.log("History after reload:", n, "round(s). No result disclosure to late visitors.");
  }
  async function close() {
    await button(host, "一時ルームを終了").click();
    await host.getByRole("group", { name: "一時ルームを終了しますか？" }).getByRole("button", { name: "一時ルームを終了" }).click();
    await host.getByText("この一時ルームは終了しました").waitFor();
    assert.equal((await post("history")).status, 410);
  }
  if (checkClosure) await checkClosure(close);
  else await close();
  for (const page of pages) {
    await page.getByText("この一時ルームは終了しました").waitFor();
    assert.equal(await page.locator(".live-ranking").count(), 0);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(sessionStorage)), /dakenbu_temporary/);
  }
  assert.equal((await post("history")).status, 410);
  await guest.reload();
  await guest.getByText("この一時ルームは終了しました").waitFor();
  for (const table of ["rooms", "room_members", "room_live_logins", "play_sessions", "scores", "notification_logs"]) {
    assert.equal(await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first("n"), 0);
  }
  // The host starts at the home page, which may record one anonymous visit.
  const visits = (await db.prepare("SELECT * FROM home_visits").all()).results;
  assert.ok(visits.length <= 1 && visits.every(row => row.page === "home"));
  assert.ok(!JSON.stringify(visits).includes(inviteId));
  console.log("No invitation in attempted external requests or local visit data.");
  checks.verify("pack", "remove");
  assert.deepEqual(errors, []);
  console.log("Closed in all browsers. No saved rooms, memberships, scores, or notifications.");
} catch (error) {
  for (const [i, page] of pages.entries()) {
    const text = await page.locator("main").innerText({ timeout: 1200 }).catch(() => "");
    console.log(text.replaceAll(phrase, "[hidden]").slice(0, 460));
    if (!numbered) await capture(page, "temporary-failure-" + i).catch(() => {});
  }
  if (JSON.stringify(errors).includes(phrase) || String(error.stack).includes(phrase)) {
    throw new Error("Temporary live check failed (test value omitted)");
  }
  console.log(errors);
  throw error;
} finally {
  await browser.close();
  await mf.dispose();
}
