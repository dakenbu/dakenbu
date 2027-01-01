// Imported by check-room-live.mjs. All network faults are confined to the
// disposable local Worker. Run with LIVE_RECOVERY=1 npm run test:room-live.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { signSessionToken } from "../src/worker/lib/crypto.ts";
import { name, sessionSecret } from "./local-worker.mjs";
import { checkLiveStart } from "./check-live-start.mjs";
import { checkStage, stageGeometry } from "./typing-stage.mjs";

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// This account is a member of somebody else's room. Its independent member
// token remains usable, but neither of its two signed logins may keep a socket.
async function checkAccountRemoval(mf, db, origin, browser, button) {
  await db.batch([
    db.prepare("INSERT INTO users(id,email,name,created_at) VALUES ('visitor','member@example.org','部員',0)"),
    db.prepare("INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at) VALUES ('other','teacher','other','別室','{}',0)"),
  ]);
  const login = sid => signSessionToken({
    uid: "visitor", exp: Date.now() + 300000, sid,
  }, sessionSecret);
  const room = origin + "/api/r/other";
  const headers = { Origin: origin, "Content-Type": "application/json" };
  // Use the real enter form. A signed-in member's browser sends both the
  // account cookie and its saved member token on every subsequent request.
  const context = await browser.newContext({ locale: "ja-JP", serviceWorkers: "block" });
  await context.route("**/*", r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
  const browserLogin = await login("browser");
  await context.addCookies([{ name: "dakenbu_session", value: browserLogin, url: origin, httpOnly: true }]);
  const page = await context.newPage();
  await page.goto(origin + "/r/other/live");
  await page.getByLabel("ニックネーム").fill("鈴木");
  const issued = page.waitForResponse(r => r.url() === room + "/live/ticket" && r.status() === 200);
  await button(page, "入室する").click();
  const initial = await issued;
  const { anonymousToken } = initial.request().postDataJSON();
  assert.ok(anonymousToken && await initial.request().headerValue("cookie"));
  assert.equal((await initial.json()).view.signedIn, true);
  await page.getByText("今は募集していません").waitFor();
  const issue = async (session, withToken = true) => {
    const response = await fetch(room + "/live/ticket", {
      method: "POST", headers: session ? { ...headers, cookie: "dakenbu_session=" + session } : headers,
      body: JSON.stringify({ tab: randomBytes(16).toString("hex"), anonymousToken: withToken ? anonymousToken : undefined }),
    });
    assert.equal(response.status, 200);
    const { ticket, view } = await response.json();
    assert.equal(view.owner, false);
    assert.equal(view.signedIn, !!session);
    return ticket;
  };
  const connect = async ticket => {
    const { webSocket: ws } = await mf.dispatchFetch(room + "/live/socket", { headers: { Origin: origin, Upgrade: "websocket" } });
    ws.accept();
    const events = [];
    ws.addEventListener("message", e => events.push(JSON.parse(e.data).type));
    ws.addEventListener("close", e => events.push(e.code));
    ws.send(JSON.stringify({ type: "auth", ticket }));
    return { ws, events };
  };
  const expectEvents = async (peer, expected) => {
    for (let i = 0; i < 100 && peer.events.length < expected.length; i++) await wait(20);
    assert.deepEqual(peer.events, expected);
  };
  const beforeLogout = await issue(browserLogin);
  const dashboard = await context.newPage();
  await dashboard.goto(origin + "/dashboard");
  await button(dashboard, "ログアウト").click();
  await dashboard.waitForURL(origin + "/");
  await page.getByText(/ログインが終了したため/).waitFor();
  await expectEvents(await connect(beforeLogout), [4001]);
  // Even a room this account has never joined must not ask it to enroll
  // under a revoked cookie if the logout response went missing.
  await context.addCookies([{ name: "dakenbu_session", value: browserLogin, url: origin, httpOnly: true }]);
  await page.goto(origin + "/r/lab/live");
  await page.getByRole("link", { name: "ログインし直す" }).waitFor({ timeout: 5000 });
  assert.equal(await button(page, "入室する").count(), 0);
  assert.equal(await db.prepare("SELECT COUNT(*) FROM room_members WHERE user_id='visitor' AND room_id='room'").first("COUNT(*)"), 0);
  console.log("No enrollment under a revoked cookie in an unvisited room.");
  await context.close();
  console.log("Signed-in member browser with both credentials closed on cross-tab logout.");
  const first = await login("first");
  const signedIn = [await connect(await issue(first)), await connect(await issue(await login("second"), false))];
  const member = await connect(await issue());
  const all = [...signedIn, member];
  for (const peer of all) await expectEvents(peer, ["state"]);
  const remove = () => fetch(origin + "/api/auth/account", {
    method: "DELETE", headers: { ...headers, cookie: "dakenbu_session=" + first }, body: "{}",
  });
  await db.prepare("CREATE TRIGGER rollback_delete BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT, 'local test'); END").run();
  const failed = await remove();
  assert.equal(failed.status, 503);
  assert.match((await failed.json()).error, /削除.*確認.*やり直してください/);
  await db.prepare("DROP TRIGGER rollback_delete").run();
  for (const peer of all) {
    peer.ws.send(JSON.stringify({ type: "ping", sent: 1 }));
    await expectEvents(peer, ["state", "pong"]);
  }
  const unused = await issue(first);
  assert.equal((await remove()).status, 200);
  for (const peer of signedIn) await expectEvents(peer, ["state", "pong", "signed-out", 4003]);
  await expectEvents(await connect(unused), [4001]);
  member.ws.send(JSON.stringify({ type: "ping", sent: 2 }));
  await expectEvents(member, ["state", "pong", "pong"]);
  member.ws.close();
  console.log("Account deletion in another owner's room verified across two logins, one independent member token and an unused ticket.");
}

export function createRecoveryCheck() {
  const sockets = [];
  const posts = Array(6).fill(0);
  let delayedReady, statusBeforeOrder = false, offline = false, paused = false;
  let pendingOrder = [];
  let spectatorPolls = 0;
  const alerts = [];
  async function route(page, i) {
    await page.routeWebSocket("**/api/r/lab/live/socket", client => {
      const server = client.connectToServer();
      sockets[i] = async () => {
        await server.close({ code: 4000 });
        await client.close({ code: 4000 });
      };
      client.onMessage(message => {
        if (i === 5 && JSON.parse(message).type === "ready") {
          delayedReady = () => server.send(message);
        } else server.send(message);
      });
      server.onMessage(message => {
        const frame = JSON.parse(message);
        if (frame.type === "error") alerts.push([i, frame.op]);
        if (i === 0 && pendingOrder && (pendingOrder.length || frame.type === "order")) {
          pendingOrder.push(() => client.send(message));
        } else client.send(message);
      });
    });
    if (i === 0) await page.route("**/live/start", async request => {
      const response = await request.fetch();
      assert.ok(response.ok());
      await wait(50);
      await request.abort();
    });
    await page.route("**/live/ticket", request =>
      (i === 1 && paused) || (i === 4 && offline) ? request.abort() : request.continue());
    await page.route("**/live/status", async request => {
      if (i === 4 && offline) return request.abort();
      if (i === 5) spectatorPolls++;
      if (i !== 0 || !pendingOrder?.length) return request.continue();
      const response = await request.fetch();
      assert.equal((await response.json()).view.round.canPlay, true);
      await request.fulfill({ response });
      statusBeforeOrder = !!pendingOrder?.length;
    });
    await page.route("**/live/scores", async request => {
      posts[i]++;
      if (i === 1) await wait(1200); // slower than the old abort deadline
      if (i === 2) {
        const response = await request.fetch();
        await wait(1200);
        return request.fulfill({ response });
      }
      if (i === 3) return request.fulfill({ status: 404, json: { error: "確認できません" } });
      if (i === 4 && offline) return request.abort();
      return request.continue();
    });
  }

  async function run({ browser, mf, pages, origin, db, start, button, capture }) {
    const [host, slow, delayed, missing, lost, waiting] = pages;
    const players = pages.slice(0, 5);
    const ready = "準備OK・開始待ち";
    const join = "参加して待機";
    const board = '[aria-label="全体練習の打鍵画面"]';
    const hibernate = () => mf.unsafeEvictDurableObject(name, "RoomLive", { name: "room", webSockets: "hibernate" });
    await checkAccountRemoval(mf, db, origin, browser, button);
    const retired = await checkLogout(browser, origin, button);
    await checkDeletion(host, db, origin, hibernate);
    await checkTabLimit(missing.context(), origin, button);
    const absent = await waiting.context().newPage();
    const passcode = randomBytes(8).toString("hex");
    const created = await host.request.post(origin + "/api/rooms", {
      headers: { Origin: origin, "Content-Type": "application/json" }, data: { name: "合言葉の試験", passcode },
    });
    assert.equal(created.status(), 201);
    const { room } = await created.json();
    await absent.goto(origin + "/r/" + room.slug + "/live");
    await absent.getByLabel("ニックネーム").fill("佐藤");
    await absent.getByLabel("合言葉").fill("incorrect");
    await button(absent, "入室する").click();
    await absent.getByText("合言葉が正しくありません").waitFor();
    await absent.getByLabel("合言葉").fill(passcode);
    // Commit the first membership, but lose the HTTP response. Retrying the
    // same form must recover the original token and leave just one member.
    const path = origin + "/api/r/" + room.slug + "/join";
    let committed;
    await absent.route(path, async route => {
      const response = await route.fetch();
      assert.equal(response.status(), 201);
      committed = await response.json();
      await route.abort("failed");
    }, { times: 1 });
    await button(absent, "入室する").click();
    await absent.getByText(/通信に失敗しました/).waitFor();
    const retried = absent.waitForResponse(r => r.url() === path);
    await button(absent, "入室する").click();
    await absent.getByText("今は募集していません").waitFor();
    const joined = await (await retried).json();
    assert.ok(joined.anonymousToken && joined.anonymousToken === committed.anonymousToken);
    assert.equal(joined.member.id, committed.member.id);
    assert.equal(await db.prepare("SELECT COUNT(*) FROM room_members WHERE room_id=?").bind(room.id).first("COUNT(*)"), 1);
    console.log("Only one member after a committed join with a lost response and a browser retry.");
    // A new page has never had a live connection, even for a returning member.
    const fresh = await absent.context().newPage();
    const ticketUrl = origin + "/api/r/" + room.slug + "/live/ticket";
    await fresh.route(ticketUrl, route => route.abort("failed"), { times: 3 });
    await fresh.goto(origin + "/r/" + room.slug + "/live");
    await fresh.getByText(/接続に時間がかかっています/).waitFor();
    assert.equal(await fresh.getByText(/通信が切れました|WebSocket.*利用できません/).count(), 0);
    assert.equal(await fresh.getByText(/通常のルームに戻る/).getAttribute("href"), "/r/" + room.slug);
    await fresh.getByText("今は募集していません").waitFor();
    assert.equal(await fresh.getByText(/自動で再試行しています/).count(), 0);
    await fresh.close();
    console.log("Three initial ticket failures showed slow connection guidance and recovered automatically.");
    // One visitor has an open form. A second has a 401 still in flight
    // when deletion commits. Neither should be asked to join again.
    const form = await slow.context().newPage();
    const pendingEntry = await delayed.context().newPage();
    const entryUrl = origin + "/r/" + room.slug + "/live";
    const info = origin + "/api/r/" + room.slug;
    await form.route(info, route => route.fulfill({ status: 503, json: { error: "ルーム情報の取得に失敗しました。" } }),
      { times: 1 });
    await form.goto(entryUrl);
    await form.getByText(/ルーム情報の取得に失敗しました/).waitFor();
    await form.route(info + "/live/ticket", route => route.fulfill({ status: 429, json: { error: "混雑" } }),
      { times: 1 });
    await button(form, "再読み込み").click();
    await form.getByText(/接続が混み合っています/).waitFor();
    assert.equal(await form.getByText(/ルーム情報の取得に失敗しました/).count(), 0);
    await button(form, "接続し直す").click();
    await form.getByLabel("ニックネーム").fill("田中");
    await form.getByLabel("合言葉").fill(passcode);
    console.log("A 503 on room details did not obscure a later 429 or prevent entry after retry.");
    await pendingEntry.route(origin + "/api/r/" + room.slug + "/live/ticket", async route => {
      const ticket = await route.fetch();
      assert.equal(ticket.status(), 401);
      const removed = await host.request.delete(origin + "/api/rooms/" + room.id, {
        headers: { Origin: origin, "Content-Type": "application/json" }, data: {},
      });
      assert.ok(removed.ok());
      await route.fulfill({ response: ticket });
    }, { times: 1 });
    await pendingEntry.goto(entryUrl);
    await pendingEntry.getByText(/ルームが見つかりません/).waitFor({ timeout: 5000 });
    await button(form, "入室する").click();
    for (const guest of [form, pendingEntry]) {
      await guest.getByText(/ルームが見つかりません/).waitFor({ timeout: 5000 });
      assert.equal(await button(guest, "入室する").count(), 0);
      assert.equal(await guest.getByText(/ログインが終了/).count(), 0);
      assert.equal(await guest.getByRole("link", { name: "← トップへ" }).getAttribute("href"), "/");
      assert.equal(await guest.getByText(/通常のルームに戻る|管理者の合図/).count(), 0);
      await guest.close();
    }
    console.log("Room deletion resolved both an open form and a delayed entry response without signing out.");
    await absent.goto(origin + "/r/does-not-exist/live");
    await absent.getByText("ルームが見つかりません。", { exact: false }).waitFor({ timeout: 5000 });
    assert.equal(await absent.getByText(/削除されました/).count(), 0);
    await absent.addInitScript(() => { delete window.WebSocket; });
    await absent.goto(origin + "/r/lab/live");
    await absent.getByText(/WebSocket.*利用できません/).waitFor({ timeout: 5000 });
    await absent.close();
    await button(slow, join).click();
    await slow.getByText(ready).waitFor();
    paused = true;
    await sockets[1]();
    await host.getByText("準備OK 0人／1人").waitFor();
    await slow.getByText("通信が切れました。", { exact: false }).waitFor();
    await wait(4000);
    assert.equal(await slow.getByText(/準備OK|試し打ち|WebSocket/).count(), 0);
    await capture(slow, "offline-lobby");
    // Simulate a request retained upstream after the browser lost its
    // response. The replacement socket will cancel the original seat.
    let oldLeave;
    await slow.route("**/live/leave", route => {
      oldLeave = route.request().postDataJSON();
      return route.abort();
    }, { times: 1 });
    const refresh = slow.waitForResponse(r => r.url().endsWith("/live/status"));
    await button(slow, "待機をやめる").click();
    await refresh;
    assert.ok(oldLeave.seatVersion > 0);
    paused = false;
    await button(slow, "接続し直す").click();
    await button(slow, join).click();
    await slow.getByText(ready).waitFor();
    const delayedLeave = async () => {
      const response = await slow.request.post(origin + "/api/r/lab/live/leave", {
        headers: { Origin: origin, "Content-Type": "application/json" }, data: oldLeave,
      });
      assert.equal(response.status(), 200);
      const { view: { round } } = await response.json();
      assert.notEqual(round.seatVersion, oldLeave.seatVersion);
      return round;
    };
    assert.equal((await delayedLeave()).ready, true);
    await Promise.all(pages.filter(p => p !== slow).map(p => button(p, join).click()));
    await host.getByText("準備OK 5人／6人").waitFor();
    await host.getByText("田中（3）", { exact: true }).waitFor();
    for (const n of [1, 2, 3]) assert.equal(await host.getByText("田中（" + n + "）", { exact: true }).count(), 1);
    assert.equal(await retired.getByText("みんなの準備").count(), 0);
    const originalSize = host.viewportSize();
    await host.setViewportSize({ width: 800, height: 360 });
    await start.click();
    await waiting.getByText("次の回をお待ちください。").waitFor();
    assert.ok(delayedReady);
    delayedReady();
    // The HTTP snapshot has announced the start but the socket still owes
    // the host its order. Only that participant should consume a page Space.
    const pending = host.locator(".live-watch");
    await pending.locator(".stage-notice, .start-countdown").waitFor();
    const signal = await stageGeometry(pending);
    const pageSpace = page => page.evaluate(() => document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })));
    assert.equal(await pageSpace(waiting), true);
    assert.equal(await pageSpace(host), false);
    await host.keyboard.press("Space");
    await checkStage(pending, signal);
    // Simulate moving the page manually before the order arrives.
    await host.evaluate(() => scrollBy(0, 200));
    assert.ok((await stageGeometry(pending)).y < signal.y - 100);
    for (const release of pendingOrder) release();
    pendingOrder = null;
    await Promise.all(players.map(p => p.locator(board).waitFor()));
    await checkStage(host.locator(board), signal);
    assert.ok(statusBeforeOrder);
    assert.equal((await delayedLeave()).canPlay, true);
    console.log("A delayed HTTP cancellation cannot remove a replacement seat or withdraw its player.");
    const prompts = await checkLiveStart(players);
    await checkStage(host.locator(board), signal);
    assert.ok(await host.locator(board + " .tracking-wider").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
    await host.setViewportSize(originalSize);
    await Promise.all(players.map((page, i) => page.keyboard.type(prompts[i])));
    const starts = await Promise.all(players.map(p => p.evaluate(() => window.marks.play)));
    assert.ok(starts.every(times => times.length === 1));
    const spread = Math.max(...starts.flat()) - Math.min(...starts.flat());
    assert.ok(spread < 200);
    assert.equal(await waiting.locator('main [role="alert"]').count(), 0);
    assert.deepEqual(alerts, []);
    console.log("Recovered accepted start before the delayed order. Five boards started once, spread", spread.toFixed(1), "ms.");
    const total = Math.floor(prompts[0].length * 5 / 10) * 10;
    await host.getByText("みんなで 約" + total + "打（速報）").waitFor();
    await host.evaluate(() => {
      window.progress = [];
      new MutationObserver(() => {
        const value = document.querySelector(".live-page")?.textContent.match(/約([\d,]+)打（速報）/);
        if (value) window.progress.push(Number(value[1].replaceAll(",", "")));
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await hibernate();
    await wait(2400);
    const seen = await host.evaluate(() => window.progress);
    assert.ok(seen.length > 0 && seen.every(n => n >= total));
    offline = true;
    await sockets[4]();
    await lost.getByText(/通信が切れています/).waitFor();
    await Promise.all([host, slow, delayed, missing].map(p => p.locator("#live-results").waitFor({ timeout: 73000 })));
    await missing.getByText(/今回の集計には入りませんでした/).waitFor();
    assert.equal(await host.locator(".live-ranking tbody tr").count(), 3);
    assert.equal(await slow.locator(".live-ranking tbody tr").filter({ hasText: "自分" }).count(), 1);
    assert.deepEqual(posts.slice(0, 4), [1, 1, 1, 1]);
    assert.ok(posts[4] >= 1);
    assert.equal(spectatorPolls, 0);
    assert.equal(await retired.locator(".live-ranking").count(), 0);
    assert.equal(await waiting.locator(".live-ranking").count(), 0);
    await button(host, "募集を閉じる").click();
    await button(host, "募集を始める").waitFor();
    offline = false;
    await button(lost, "接続し直す").click();
    await lost.getByText("今は募集していません").waitFor();
    await lost.getByText(/記録が届いたか確認できませんでした/).waitFor();
    await lost.getByText("手元の記録　" + prompts[4].length * 10 + "点・" + prompts[4].length + "打").waitFor();
    await capture(lost, "local-record");
    console.log("Hibernation, stale readiness, spectator silence, slow uploads, 404, lost acknowledgements and local fallback verified.");
    await checkSocketLimit(mf, origin);
  }
  return { route, run };
}

async function checkSocketLimit(mf, origin) {
  // The socket can become busy after the ticket was issued. Fill only the
  // local Worker's counter, without creating 300 actual connections.
  const headers = { Origin: origin, "CF-Connecting-IP": "192.0.2.38" };
  const url = origin + "/api/r/lab/live/socket";
  for (let i = 0; i < 300; i++) {
    const res = await mf.dispatchFetch(url, { headers });
    assert.equal(res.status, 400);
    await res.body?.cancel();
  }
  const reply = await mf.dispatchFetch(url, { headers: { ...headers, Upgrade: "websocket" } });
  assert.equal(reply.status, 101);
  const socket = reply.webSocket;
  const frames = [];
  const closed = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("busy socket did not close")), 3000);
    socket.addEventListener("message", e => frames.push(e.data));
    socket.addEventListener("close", e => { clearTimeout(timer); resolve([e.code, e.reason]); });
  });
  socket.accept();
  assert.deepEqual(await closed, [4005, "busy"]);
  assert.equal(frames.length, 0);
  console.log("Saturated socket upgrade returned 4005 busy without room data.");
}

async function checkTabLimit(context, origin, button) {
  const tabs = [];
  try {
    // The original page already uses one slot for this member.
    for (let i = 0; i < 4; i++) {
      const tab = await context.newPage();
      tabs.push(tab);
      if (i === 0) {
        await tab.route("**/api/r/lab/live/ticket", route => route.fulfill({
          status: 429, json: { error: "少し待ってから接続し直してください。" },
        }), { times: 1 });
      }
      await tab.goto(origin + "/r/lab/live");
      if (i === 0) {
        await tab.getByText(/接続が混み合っています/).waitFor();
        assert.equal(await tab.getByText(/ほかのタブを閉じて/).count(), 0);
        await button(tab, "接続し直す").click();
      }
      if (i < 3) await button(tab, "参加して待機").waitFor();
    }
    const fifth = tabs[3];
    await fifth.getByText(/タブの上限に達しました.*ほかのタブを閉じて/).waitFor();
    assert.equal(await fifth.getByText(/WebSocket/).count(), 0);
    await tabs[0].close();
    await button(fifth, "接続し直す").click();
    await button(fifth, "参加して待機").waitFor();
    console.log("Only the per-member tab limit suggested closing tabs. Generic HTTP 429 recovered.");
    console.log("The fifth tab displayed a capacity notice, then connected when a slot was freed.");
  } finally {
    await Promise.all(tabs.filter(t => !t.isClosed()).map(t => t.close()));
  }
}

async function checkLogout(browser, origin, button) {
  const context = await browser.newContext({ locale: "ja-JP", serviceWorkers: "block" });
  await context.route("**/*", r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
  const session = await signSessionToken({ uid: "teacher", exp: Date.now() + 300000, sid: "projector" }, sessionSecret);
  await context.addCookies([{ name: "dakenbu_session", value: session, url: origin, httpOnly: true }]);
  const projector = await context.newPage();
  const dashboard = await context.newPage();
  for (const page of [projector, dashboard]) page.setDefaultTimeout(8000);
  await projector.goto(origin + "/r/lab/live");
  await projector.getByText("みんなの準備").waitFor();
  await dashboard.goto(origin + "/dashboard");
  const logout = button(dashboard, "ログアウト");
  const logoutUrl = origin + "/api/auth/logout";
  let attempts = 0, release;
  const held = new Promise(resolve => { release = resolve; });
  await dashboard.route(logoutUrl, async route => {
    attempts++;
    await held;
    await route.continue();
  });
  try {
    const request = dashboard.waitForRequest(logoutUrl);
    await logout.evaluate(el => { el.click(); el.click(); });
    await request;
    assert.ok(await logout.isDisabled());
    assert.equal(await logout.getAttribute("aria-busy"), "true");
    await projector.getByText("みんなの準備").waitFor();
  } finally { release(); }
  await dashboard.waitForURL(origin + "/");
  assert.equal(attempts, 1);
  assert.equal((await context.cookies()).some(cookie => cookie.name === "dakenbu_session"), false);
  console.log("Two rapid clicks sent one logout. The control was disabled until the reply.");
  await projector.getByText(/ログインが終了したため/).waitFor();
  await projector.getByRole("link", { name: "ログインし直す" }).waitFor();
  assert.equal(await projector.getByText("みんなの準備").count(), 0);
  const response = await fetch(origin + "/api/r/lab/live/status", {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json", Cookie: "dakenbu_session=" + session },
    body: JSON.stringify({ tab: randomBytes(16).toString("hex") }),
  });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "signed-out");
  // Simulate a client which missed the clearing Set-Cookie after the D1
  // revocation was already committed. Do not reopen the membership form.
  await context.addCookies([{ name: "dakenbu_session", value: session, url: origin, httpOnly: true }]);
  const stale = await context.newPage();
  await stale.goto(origin + "/r/lab/live");
  const signIn = stale.getByRole("link", { name: "ログインし直す" });
  await signIn.waitFor({ timeout: 5000 });
  await stale.locator('nav a[href="/login"]').waitFor({ timeout: 5000 });
  assert.equal(await button(stale, "ログアウト").count(), 0);
  assert.equal(await button(stale, "再読み込み").count(), 0);
  assert.equal(await button(stale, "入室する").count(), 0);
  assert.equal(await stale.getByText("みんなの準備").count(), 0);
  await signIn.click();
  await stale.waitForURL(origin + "/login");
  await stale.locator("#auth-email").waitFor({ timeout: 5000 });
  await stale.close();
  console.log("Revoked login with stale cookie opened the login form without another enrollment.");
  return projector;
}

async function checkDeletion(host, db, origin, hibernate) {
  const headers = { Origin: origin, "Content-Type": "application/json" };
  const status = () => host.request.post(origin + "/api/r/lab/live/status", {
    headers, data: { tab: randomBytes(16).toString("hex") },
  });
  const current = (await (await status()).json()).view.round.id;
  await db.prepare("CREATE TRIGGER simulate_failure BEFORE DELETE ON rooms BEGIN SELECT RAISE(ABORT, 'local test'); END").run();
  const page = await host.context().newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  page.on("dialog", dialog => dialog.accept());
  const click = name => page.getByRole("button", { name, exact: true }).click();
  try {
    for (const account of [false, true]) {
      await page.goto(origin + (account ? "/dashboard" : "/dashboard/rooms/room"));
      if (account) await click("アカウントを削除");
      else await page.getByRole("tab", { name: "基本設定" }).click();
      const pending = page.waitForResponse(r => r.request().method() === "DELETE");
      await click(account ? "完全に削除する" : "このルームを削除する");
      assert.equal((await pending).status(), 503);
      // A transient message at the top of a long page is easy to miss.
      const guidance = page.getByRole("alert").filter({
        hasText: account ? /削除できたか分かりません。ログイン状態を確認/ : /削除.*確認.*やり直してください/,
      });
      await guidance.waitFor({ timeout: 5000 });
      const box = await guidance.boundingBox();
      assert.ok(box && box.y >= 80 && box.y + box.height <= 844);
      if (account) {
        await click("ログイン状態を確認");
        await page.getByText(/同じアカウントでログイン中/).waitFor({ timeout: 5000 });
      }
    }
  } finally {
    await page.close();
    await db.prepare("DROP TRIGGER simulate_failure").run();
  }
  await hibernate();
  const retained = await status();
  assert.equal(retained.status(), 200);
  assert.equal((await retained.json()).view.round.id, current);
  console.log("Cross-tab logout and resuming the same lobby after a failed D1 deletion verified.");
}
