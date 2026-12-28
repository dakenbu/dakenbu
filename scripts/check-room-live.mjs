// Run after npm run build. Everything, including D1 and Durable Objects, is
// disposable and bound to loopback. Never load production credentials here.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { assertLiveHeaders, config, liveHeaderChecks, localWorker, migrateTestDatabase, name, sessionSecret } from "./local-worker.mjs";
import { launchLiveChrome } from "./live-browser.mjs";
import { signSessionToken } from "../src/worker/lib/crypto.ts";
import { createRecoveryCheck } from "./check-room-live-recovery.mjs";
import { checkLiveStart, lobbyGeometry } from "./check-live-start.mjs";
import { checkStage, stageGeometry } from "./typing-stage.mjs";

assert.equal(config.exports.RoomLive.storage, "sqlite");
const mf = localWorker();

async function seed(db) {
  await migrateTestDatabase(db);
  await db.batch([
    db.prepare("INSERT INTO users(id, email, name, created_at) VALUES ('teacher', 'test@example.org', '先生', 0)"),
    db.prepare("INSERT INTO rooms(id, owner_id, slug, name, notify_config_json, created_at) VALUES ('room', 'teacher', 'lab', '物理研究室', '{}', 0)"),
    db.prepare("INSERT INTO word_packs(id, room_id, title, created_at) VALUES ('letters', 'room', ?, 0)")
      .bind("研究室のアルファベット練習用問題集　春学期の輪講に向けた準備と復習　専門用語と人名・地名の読みを含む"),
    ...["a", "b", "c"].map((key, i) => db.prepare("INSERT INTO words(id,pack_id,display,reading,sort_order) VALUES (?1,'letters',?1,?1,?2)").bind(key, i)),
  ]);
}

try {
  const { origin } = await mf.ready;
  const db = await mf.getD1Database("DB");
  await seed(db);
  const session = await signSessionToken({ uid: "teacher", exp: Date.now() + 600_000 }, sessionSecret);
  const url = origin + "/api/r/lab/live/";
  const headers = { "Content-Type": "application/json", Origin: origin };
  const cookie = "dakenbu_session=" + session;
  const tab = randomBytes(16).toString("hex");
  const post = (op, body = {}, login = true) => fetch(url + op, {
    method: "POST", headers: login ? { ...headers, cookie } : headers,
    body: JSON.stringify({ tab, ...body }),
  });
  const noMember = await post("ticket", {}, false);
  assert.equal(noMember.status, 401);
  const ticket = await post("ticket");
  assert.equal(ticket.status, 200);
  assertLiveHeaders(ticket.headers, "ticket");
  const { ticket: key, view } = await ticket.json();
  assert.equal(view.owner, true);
  assert.equal(view.round, null);
  const open = await post("create", { packId: "letters", version: view.version });
  assert.equal(open.status, 200);
  const { view: { round } } = await open.json();
  assert.equal(round.kind, "lobby");
  const status = await post("status");
  assert.equal(status.status, 200);
  assertLiveHeaders(status.headers, "status");
  assert.equal((await status.json()).view.round.id, round.id);
  assert.equal((await post("start", { id: round.id })).status, 409);
  const socket = await mf.dispatchFetch(url + "socket", { headers: { Upgrade: "websocket", Origin: origin } });
  assert.equal(socket.status, 101);
  const ws = socket.webSocket;
  ws.accept();
  const first = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no authenticated state")), 4000);
    ws.addEventListener("message", event => {
      clearTimeout(timer);
      resolve(JSON.parse(event.data));
    }, { once: true });
  });
  ws.send(JSON.stringify({ type: "auth", ticket: key }));
  assert.equal((await first).view.round.id, round.id);
  ws.close();
  const reused = (await mf.dispatchFetch(url + "socket", { headers: { Upgrade: "websocket", Origin: origin } })).webSocket;
  reused.accept();
  const rejected = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("ticket replay did not close")), 3000);
    reused.addEventListener("message", () => reject(new Error("room data before authentication")));
    reused.addEventListener("close", event => { clearTimeout(timer); resolve(event.code); });
  });
  reused.send(JSON.stringify({ type: "auth", ticket: key }));
  assert.equal(await rejected, 4001);
  assert.equal((await post("close", { id: round.id })).status, 200);
  console.log("Worker, D1 and authenticated WebSocket are ready.");
  await browserCheck(origin, session, db);
} finally {
  await mf.dispose();
}

async function browserCheck(origin, session, db) {
  const interruptions = process.env.LIVE_FAULTS === "1";
  const recovery = process.env.LIVE_RECOVERY === "1" ? createRecoveryCheck() : null;
  const latency = process.env.LIVE_LATENCY === "1";
  const saveHistory = process.env.LIVE_SAVE === "1";
  const count = interruptions || recovery ? 6 : Number(process.env.LIVE_PLAYERS ?? 2);
  assert.ok(!recovery || !(interruptions || latency), "run each network simulation separately");
  const rounds = Number(process.env.LIVE_ROUNDS ?? 1);
  assert.ok(Number.isInteger(count) && count >= 2 && count <= 20);
  assert.ok(Number.isInteger(rounds) && rounds >= 1 && rounds <= 3);
  const browser = await launchLiveChrome(origin);
  const checks = liveHeaderChecks();
  const errors = [];
  const pages = [];
  const capture = async (page, file) => {
    if (process.env.LIVE_SCREENSHOTS) await page.screenshot({
      path: resolve(process.env.LIVE_SCREENSHOTS, file + ".png"), fullPage: true,
    });
  };
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  async function visit(i, overflow = false) {
    const small = !interruptions && !recovery && [[320, 690], [800, 420], [640, 400], [640, 360]][i - 1];
    const viewport = small ? { width: small[0], height: small[1] } : { width: 1200, height: 860 };
    const context = await browser.newContext({ locale: "ja-JP", viewport, serviceWorkers: "block" });
    const page = await context.newPage();
    await checks.watch(page);
    if (!overflow) pages[i] = page;
    page.setDefaultTimeout(10000);
    page.on("pageerror", e => errors.push([i, e.message.slice(0, 80)]));
    page.on("console", msg => {
      if (msg.type() === "error" && /Content Security Policy|WebSocket/.test(msg.text())) errors.push([i, msg.text().slice(0, 90)]);
    });
    if (recovery) await recovery.route(page, i);
    if (latency) {
      // Independent wall clocks and asymmetric network paths. Keep packets in
      // order within each direction, including the pack/order/state sequence.
      const [up, down] = [[5, 5], [25, 45], [120, 20], [20, 120], [125, 125]][i % 5];
      await page.addInitScript(({ wall, elapsed }) => {
        const now = Date.now;
        const clock = performance.now.bind(performance);
        const origin = performance.timeOrigin;
        const timestamp = Object.getOwnPropertyDescriptor(Event.prototype, "timeStamp").get;
        Date.now = () => now() + wall;
        // Simulate tabs opened at different times. Translate input timestamps
        // with the monotonic clock, keeping cross-tab measurement independent.
        Object.defineProperty(performance, "now", { value: () => clock() + elapsed });
        Object.defineProperty(performance, "timeOrigin", { value: origin - elapsed });
        Object.defineProperty(Event.prototype, "timeStamp", { get() { return timestamp.call(this) + elapsed; } });
      }, { wall: (i - 10) * 60_000, elapsed: i * 37_000 });
      await context.routeWebSocket("**/api/r/lab/live/socket", client => {
        const server = client.connectToServer();
        const forward = (target, delay) => {
          let due = 0, n = i;
          return message => {
            const now = performance.now();
            const jitter = [0, 17, 8, 60, 0, 25][n++ % 6];
            due = Math.max(due, now + delay + jitter);
            setTimeout(() => target.send(message), Math.ceil(due - now));
          };
        };
        client.onMessage(forward(server, up));
        server.onMessage(forward(client, down));
      });
      await context.route(origin + "/api/r/lab/live/scores", async route => {
        await new Promise(resolve => setTimeout(resolve, up));
        const response = await route.fetch();
        await new Promise(resolve => setTimeout(resolve, down));
        await route.fulfill({ response });
      });
    }
    if (i === 0) await page.context().addCookies([{ name: "dakenbu_session", value: session, url: origin, httpOnly: true }]);
    await page.addInitScript(() => {
      localStorage.setItem("dakenbu_sound_enabled", "false");
      // Verify the invite without touching the system clipboard.
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.invite = text; } } });
      window.marks = { play: [], end: [], results: [] };
      const visible = {};
      const track = () => {
        const root = document.querySelector(".live-page");
        if (!root) return;
        const text = root.textContent;
        for (const [phase, label] of [["play", "打/秒"], ["end", "そこまで！"], ["results", "今回の番付"]]) {
          const present = phase === "results" ? !!root.querySelector("#live-results") : text.includes(label);
          if (!visible[phase] && present) window.marks[phase].push(performance.timeOrigin + performance.now());
          visible[phase] = present;
        }
      };
      new MutationObserver(track).observe(document, { subtree: true, childList: true, characterData: true });
    });
    if (!i) {
      await page.goto(origin + "/dashboard/rooms/room");
      await page.getByRole("link", { name: "全体練習", exact: true }).click();
      await page.getByRole("combobox", { name: "問題集" }).selectOption("letters");
      const save = page.getByRole("checkbox", { name: /全体練習の成績を保存する/ });
      assert.equal(await save.isChecked(), false);
      if (saveHistory) await save.check();
      await button(page, "招待URLをコピー").click();
      assert.equal(await page.evaluate(() => window.invite), origin + "/r/lab/live");
      await capture(page, "recruit");
      await button(page, "募集を始める").click();
      await page.getByLabel("自分も打つときのニックネーム").fill("先生");
      return;
    }
    if (i <= 2) {
      await page.goto(origin + "/r/lab");
      if (i === 2) {
        await page.getByLabel("ニックネーム").fill("田中");
        await button(page, "入室する").click();
        await button(page, "名前変更").waitFor();
      }
      await page.getByRole("link", { name: "全体練習を開く" }).click();
    } else await page.goto(origin + "/r/lab/live");
    if (i !== 2) {
      await page.getByLabel("ニックネーム").fill(i < 3 ? "田中" : recovery && i === 3 ? "田中（1）" : `部員${i}`);
      await button(page, "入室する").click();
    }
    if (overflow) {
      await page.getByText("今回は満員です").waitFor();
      assert.equal(await button(page, "参加して待機").count(), 0);
      assert.equal(await page.getByText("みんなの準備").count(), 0);
    } else await button(page, "参加して待機").waitFor();
    return page;
  }
  try {
    await visit(0);
    await Promise.all(Array.from({ length: count - 1 }, (_, i) => visit(i + 1)));
    const host = pages[0];
    const start = button(host, "準備OKの人でスタート");
    let overflow;
    if (interruptions) await verifyInterruptions({ pages, origin, db, start, button, capture });
    if (recovery) await recovery.run({ browser, mf, pages, origin, db, start, button, capture });
    for (let n = 0; !interruptions && !recovery && n < rounds; n++) {
      const join = n ? "次も参加する" : "参加して待機";
      await capture(pages[1], "participate");
      await button(host, join).click();
      await host.getByText("準備OK・開始待ち").waitFor();
      assert.equal(await start.isDisabled(), true);
      await Promise.all(pages.slice(1).map(page => button(page, join).click()));
      await host.getByText(`準備OK ${count}人／${count}人`, { exact: true }).waitFor();
      if (count === 20 && !overflow) overflow = await visit(20, true);
      await capture(host, "lobby");
      console.log(`Round ${n + 1}: ${count} players ready.`);
      const waiting = await lobbyGeometry(pages);
      await start.click();
      await Promise.all(pages.map(p => p.getByText("半角英数に切り替えてください", { exact: true }).waitFor()));
      if (n) await host.getByText(/手元の記録/).waitFor();
      const prompts = await checkLiveStart(pages, () => capture(host, "countdown"), waiting);
      const next = await Promise.all(pages.map(async (page, i) => {
        await page.keyboard.type(prompts[i]);
        const current = page.locator('[aria-label="全体練習の打鍵画面"] .tracking-wider');
        const answer = (await current.innerText()).replace(/\s/g, "");
        assert.match(answer, /^[abc]$/);
        return answer;
      }));
      assert.equal(new Set(next).size, 1);
      if (n) assert.equal(await host.getByText(/手元の記録/).count(), 0);
      const starts = await Promise.all(pages.map(p => p.evaluate(() => window.marks.play.at(-1))));
      const spread = Math.max(...starts) - Math.min(...starts);
      console.log(`Start spread: ${spread.toFixed(1)} ms.`);
      const typing = pages.map((page, i) => typeLaps(page, i, prompts[i].length));
      if (count > 2) await host.getByText(/みんなで 約[1-9]/).waitFor();
      else await host.getByText("2人で挑戦中").waitFor();
      await capture(host, "play");
      const totals = await Promise.all(typing);
      let expected = totals.reduce((sum, run) => sum + run.correct, 0);
      if (count > 2) await host.getByText(`みんなで 約${(Math.floor(expected / 10) * 10).toLocaleString()}打（速報）`).waitFor();
      else assert.equal(await host.getByText(/速報/).count(), 0);
      if (latency) {
        await Promise.all(pages.map(page => page.evaluate(async () => {
          const elapsed = () => performance.timeOrigin + performance.now() - window.marks.play.at(-1);
          await new Promise(resolve => setTimeout(resolve, Math.max(0, 59200 - elapsed())));
          const key = document.querySelector('[aria-label="全体練習の打鍵画面"] .tracking-wider')?.textContent.trim();
          if (!/^[abc]$/.test(key) || elapsed() >= 60000) throw new Error("missed final-second input");
          window.dispatchEvent(new KeyboardEvent("keydown", { key, code: "Key" + key.toUpperCase(), cancelable: true }));
        })));
        for (const run of totals) run.correct++;
        expected += count;
      }
      await Promise.all(pages.map(p => p.locator("#live-results").waitFor({ timeout: 70000 })));
      await Promise.all(pages.map(p => button(p, "次も参加する").waitFor()));
      if (overflow) {
        await button(overflow, "参加して待機").waitFor();
        assert.equal(await overflow.locator(".live-ranking").count(), 0);
        assert.equal(await overflow.evaluate(() => window.marks.play.length), 0);
      }
      const marks = await Promise.all(pages.map(p => p.evaluate(() => window.marks)));
      for (const m of marks) {
        assert.equal(m.play.length, n + 1);
        assert.equal(m.results.length, n + 1);
        assert.ok(Math.abs(m.end[n] - m.play[n] - 60000) < 500);
      }
      const worst = Math.max(...marks.map(m => m.results[n] - m.end[n]));
      console.log(`Slowest reveal: ${worst.toFixed(1)} ms.`);
      for (const [i, page] of pages.entries()) {
        assert.equal(await page.locator(".live-ranking tbody tr").count(), count);
        const own = page.locator(".live-ranking tbody tr").filter({ hasText: "自分" });
        assert.equal(await own.count(), 1);
        const { correct, misses } = totals[i];
        const score = Math.round(correct * (correct / (correct + misses)) ** 2 * 10);
        assert.equal(await own.locator("td").nth(1).textContent(), score.toLocaleString());
        assert.equal(await own.locator("td").nth(2).textContent(), correct.toLocaleString());
        assert.ok((await page.locator(".live-sheet").first().textContent()).includes(`${count}人で${expected.toLocaleString()}打`));
      }
      console.log(`Confirmed all ${count} scores and ${expected} correct keys.`);
      if (count > 5) {
        await button(host, `${count}人の番付を広げる`).click();
        assert.equal(await button(host, "番付をたたむ").getAttribute("aria-expanded"), "true");
        await button(host, "番付をたたむ").click();
        assert.equal(await button(host, `${count}人の番付を広げる`).getAttribute("aria-expanded"), "false");
      }
      await capture(host, "results");
      assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM room_members").first("n"), count + Number(!!overflow));
      assert.ok(spread <= 200 && worst <= 5000);
    }
    if (!recovery && !interruptions) {
      await button(host, "募集を閉じる").click();
      await button(host, "募集を始める").waitFor();
      assert.equal(await host.getByRole("checkbox", { name: /全体練習の成績を保存する/ }).isChecked(), false);
      if (overflow) {
        await overflow.reload();
        await button(overflow, "全体練習の履歴").click();
        await overflow.getByText("まだ見られる履歴はありません。").waitFor();
      }
      for (const page of [host, pages[1]]) {
        await page.reload();
        await button(page, "全体練習の履歴").click();
        if (saveHistory) {
          const section = page.getByRole("region", { name: "全体練習の履歴" });
          await section.getByText(/第1回.*アルファベット/).first().click();
          await section.getByText("この回の番付").waitFor();
          assert.equal(await section.locator(".live-ranking tbody tr").count(), count);
          assert.equal(await section.getByText(/第\d+回.*アルファベット/).count(), rounds + 1);
          if (page === host) {
            await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
            await capture(page, "room-history");
          }
        } else await page.getByText("まだ見られる履歴はありません。").waitFor();
      }
      checks.verify();
      console.log("History after closing the lobby and reloading:", saveHistory ? rounds : 0);
    }
    for (const table of ["play_sessions", "scores", "notification_logs"]) {
      assert.equal(await db.prepare(`SELECT COUNT(*) FROM ${table}`).first("COUNT(*)"), 0);
    }
    assert.deepEqual(errors, []);
    console.log("No normal sessions, scores or notifications.");
  } catch (error) {
    for (const page of pages.slice(0, 2)) {
      if (!page) continue;
      console.log((await page.locator("main").innerText({ timeout: 1500 }).catch(() => "")).slice(0, 450));
      await capture(page, "failure-" + pages.indexOf(page)).catch(() => {});
    }
    console.log(errors.slice(0, 3));
    throw error;
  } finally {
    await browser.close();
  }
}

// Drive the real keyboard handler at different speeds, including errors, for
// almost the entire minute. Leave time for the final approximate count to arrive.
function typeLaps(page, i, openingKeys) {
  return page.evaluate(({ i, openingKeys }) => new Promise((resolve, reject) => {
    const panel = document.querySelector('[aria-label="全体練習の打鍵画面"]');
    const started = window.marks.play.at(-1) - performance.timeOrigin;
    let correct = openingKeys;
    let misses = 0;
    let step = 0;
    let preview = "";
    const interval = setInterval(() => {
      if (performance.now() - started >= 55000) {
        clearInterval(interval);
        resolve({ correct, misses });
        return;
      }
      const answer = panel.querySelector(".tracking-wider")?.textContent.trim();
      const next = panel.querySelector(".border-t span")?.textContent.trim();
      if (!/^[abc]$/.test(answer) || !next || next === answer || (preview && preview !== answer)) {
        clearInterval(interval);
        reject(new Error("the next prompt did not match the preview"));
        return;
      }
      const miss = ++step % (31 + i) === 0;
      const key = miss ? "x" : answer;
      preview = miss ? answer : next;
      if (miss) misses++;
      else correct++;
      window.dispatchEvent(new KeyboardEvent("keydown", { key, code: "Key" + key.toUpperCase(), cancelable: true }));
    }, 150 + i * 7);
  }), { i, openingKeys });
}

// A non-playing host, four players and a bystander. Exercise real hibernation,
// dropped connections, response loss, a reload, a withdrawal and an edit.
async function verifyInterruptions({ pages, origin, db, start, button, capture }) {
  const [host, first, second, dropout, retiring, bystander] = pages;
  const ready = "準備OK・開始待ち";
  const enroll = "参加して待機";
  const game = '[aria-label="全体練習の打鍵画面"]';
  const evict = webSockets => mf.unsafeEvictDurableObject(name, "RoomLive", { name: "room", webSockets });
  await Promise.all([first, second, dropout, retiring].map(p => button(p, enroll).click()));
  await host.getByText("準備OK 4人／4人").waitFor();
  await host.getByText("田中（1）", { exact: true }).waitFor();
  assert.equal(await bystander.getByText("みんなの準備").count(), 0);
  await bystander.setViewportSize({ width: 320, height: 640 });
  assert.ok(await bystander.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await capture(bystander, "phone");
  const extra = await first.context().newPage();
  extra.setDefaultTimeout(8000);
  await extra.goto(origin + "/r/lab/live");
  await button(extra, "このタブに移す").click();
  await extra.getByText(ready).waitFor();
  await button(first, "このタブに移す").click();
  await first.getByText(ready).waitFor();
  await extra.getByText("別のタブで参加中").waitFor();
  await extra.close();
  await evict("hibernate");
  await button(second, "待機をやめる").click();
  await host.getByText("準備OK 3人／3人").waitFor();
  await button(second, enroll).click();
  await host.getByText("準備OK 4人／4人").waitFor();
  await first.getByLabel("試し打ち", { exact: false }).fill("試し打ち");
  await first.getByText("半角英数に切り替えてください。", { exact: true }).waitFor();
  await db.prepare("UPDATE words SET display='変更後',reading='z' WHERE pack_id='letters'").run();
  await db.prepare("UPDATE word_packs SET title='次の問題集' WHERE id='letters'").run();
  await start.click();
  await Promise.all([first, second, dropout, retiring].map(p => p.locator(game).waitFor()));
  assert.equal(await host.locator(game).count(), 0);
  await bystander.getByText("次の回をお待ちください。").waitFor();
  const beforeSpace = await stageGeometry(first.locator(game));
  const [opening] = await checkLiveStart([first, second, dropout, retiring], async () => {
    await first.keyboard.press("Space");
    await first.keyboard.press("x");
    assert.equal(await first.locator(game + " .start-countdown").count(), 1);
  });
  await checkStage(first.locator(game), beforeSpace);
  await dropout.reload();
  await dropout.getByText("参加したタブでのみ打てます。", { exact: false }).waitFor();
  assert.equal(await dropout.locator(game).count(), 0);
  await retiring.keyboard.press("Escape");
  await retiring.getByText("今回は棄権しました。").waitFor();
  await first.keyboard.type(opening);
  await second.keyboard.type(opening);
  const current = first.locator(game + " .tracking-wider");
  const letter = (await current.innerText()).replace(/\s/g, "");
  assert.match(letter, /^[abc]$/);
  await host.getByText(/みんなで 約[1-9]\d+打/).waitFor();
  console.log("Transfer, hibernation, frozen pack, aggregate, reload and withdrawal verified.");
  // Finish over HTTP alone. Duplicate the first packet and lose its reply in
  // the page, so a stalled controller cannot hold the upload past the deadline.
  await first.evaluate(() => {
    const send = window.fetch.bind(window);
    const fault = window.liveFault = { sealed: true, attempts: 0 };
    window.fetch = async (url, init) => {
      if (url === "/api/r/lab/live/ticket" && fault.sealed) throw new TypeError("offline");
      if (url === "/api/r/lab/live/scores" && ++fault.attempts === 1) {
        // As with a lost reply on the wire, neither copy can be recalled.
        // Only the test observes these receipts. Real retries keep their signal.
        const deliver = async () => {
          const response = await send(url, { ...init, signal: null });
          const data = await response.json();
          return response.status === 200 && data.receipt === "accepted" && Object.keys(data).length === 1;
        };
        Promise.all([deliver(), deliver()]).then(
          receipts => { fault.receipts = receipts; },
          () => { fault.receipts = []; },
        );
        throw new TypeError("lost reply");
      }
      return send(url, init);
    };
  });
  const beforeDisconnect = await stageGeometry(first.locator(game));
  await evict("close");
  const warning = first.getByText("通信が切れています。", { exact: false });
  await warning.waitFor();
  await checkStage(first.locator(game), beforeDisconnect);
  assert.ok(await warning.evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }), "通信断の案内が隠れています");
  await first.keyboard.type(letter);
  await second.getByText("通信が切れています。", { exact: false }).waitFor({ state: "hidden" });
  await capture(first, "disconnected");
  await capture(host, "projector");
  await Promise.all([host, first, second, dropout, retiring].map(p => p.locator("#live-results").waitFor({ timeout: 72000 })));
  assert.equal(await button(first, "次も参加する").count(), 0);
  await first.getByText("接続が戻るまで、", { exact: false }).waitFor();
  await first.waitForFunction(() => window.liveFault.receipts !== undefined);
  assert.deepEqual(await first.evaluate(() => window.liveFault.receipts), [true, true]);
  assert.ok(await first.evaluate(() => window.liveFault.attempts >= 2), "missing retry after lost reply");
  await first.evaluate(() => { window.liveFault.sealed = false; });
  await button(first, "接続し直す").click();
  await button(first, "次も参加する").waitFor();
  assert.equal(await bystander.locator("#live-results").count(), 0);
  assert.equal(await bystander.locator(".live-ranking").count(), 0);
  assert.equal(await first.locator(".live-ranking tbody tr").count(), 2);
  assert.equal(await first.locator(".live-ranking").getByText("自分").count(), 1);
  assert.ok((await first.locator(".live-sheet").first().textContent()).includes(`2人で${opening.length * 2 + 1}打`));
  await host.getByText("次の問題集").waitFor();
  await host.getByText("参加4人のうち2人", { exact: false }).waitFor();
  await dropout.getByText("今回の集計には入りませんでした。").waitFor();
  await capture(host, "partial-results");
  await evict("hibernate");
  await button(second, "次も参加する").click();
  await host.getByText("準備OK 1人／1人").waitFor();
  assert.equal(await bystander.getByText("みんなの準備").count(), 0);
  await second.reload();
  await button(second, "このタブに移す").waitFor();
  assert.equal(await second.locator(".live-ranking tbody tr").count(), 2);
  const deleted = await host.request.delete(origin + "/api/rooms/room", {
    headers: { Origin: origin, "Content-Type": "application/json" }, data: {},
  });
  assert.ok(deleted.ok());
  await second.getByText("このルームは削除されました。").waitFor();
  assert.equal(await second.locator(".live-ranking").count(), 0);
  console.log("Offline play, HTTP retry, exclusion, spectator privacy, re-entry and deletion verified.");
}
