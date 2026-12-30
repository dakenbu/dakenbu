// Run after npm run build. Four separate browser contexts, one local Worker.
// Only synthetic players. Do not print the invite, socket frames or credentials.
import assert from "node:assert/strict";
import { matchBrowser } from "./live-browser.mjs";
import { assertLiveHeaders, localWorker, migrateTestDatabase } from "./local-worker.mjs";
import { button, capture, checkCleared, checkStart, close, typeKeys, watchPrompts } from "./exchange-browser.mjs";

const lag = process.argv.includes("--lag");
const away = process.argv.includes("--away");
const lostReceipt = process.argv.includes("--lost-receipt");
const absent = away || process.argv.includes("--absent");
const recover = process.argv.includes("--recover");
const timeout = process.argv.includes("--timeout");
assert.ok(!absent || !timeout, "The same anchor cannot be absent and time out.");
const webkit = process.env.LIVE_ENTRY_BROWSER === "webkit";
const mf = localWorker();
const { origin } = await mf.ready;
const browser = await matchBrowser(origin, webkit);
const errors = [];
const checked = new Set();
const stage = '[aria-label="固定題数リレーの打鍵画面"]';
const board = '[aria-label="固定題数リレーの速報"]';
const result = '[aria-label="固定題数リレーの結果"]';
const guide = ".live-stage .tracking-wider";
let step = "opening";

async function visit(path, mobile = false, visitor = false) {
  const page = await browser.newPage({
    locale: "ja-JP", viewport: { width: mobile ? 390 : 1080, height: 840 }, isMobile: mobile, hasTouch: mobile,
  });
  page.setDefaultTimeout(12_000);
  const client = { page, submissions: [], progress: [], starts: [], inquiries: [], echoes: 0 };
  await page.addInitScript(watchPrompts);
  if ((recover || lostReceipt || lag) && path === "/live") {
    await page.addInitScript(({ dropFirst, delayed }) => {
      let dropped = false;
      window.WebSocket = class extends WebSocket {
        // Apply the same uplink delay to probes, start, progress and submission.
        send(frame) {
          if (!delayed) return super.send(frame);
          setTimeout(() => { if (this.readyState === WebSocket.OPEN) super.send(frame); }, 150);
        }
        constructor(...args) {
          super(...args);
          window.disconnectRunner = () => this.close();
          this.addEventListener("message", event => {
            if (dropFirst && !dropped && JSON.parse(event.data).type === "fixed-receipt") {
              dropped = true;
              event.stopImmediatePropagation();
            }
          });
        }
      };
    }, { dropFirst: lostReceipt, delayed: lag });
  }
  await page.addInitScript(() => localStorage.setItem("dakenbu_sound_enabled", "false"));
  page.on("pageerror", e => errors.push(e.name));
  page.on("response", response => {
    const op = new URL(response.url()).pathname.match(/^\/api\/live\/[^/]+\/(start|ticket|confirm|history|close)$/)?.[1];
    if (!op) return;
    if (!response.ok()) return errors.push(op + " " + response.status());
    try { assertLiveHeaders(new Headers(response.headers()), op); checked.add(op); }
    catch { errors.push(op + " headers"); }
  });
  page.on("websocket", socket => {
    socket.on("framesent", ({ payload }) => {
      const message = JSON.parse(payload);
      if (message.type === "fixed-echo") client.echoes++;
      if (message.type === "fixed-start") client.starts.push(message);
      if (message.type === "fixed-receipt") client.inquiries.push(message);
      if (message.type === "fixed-submit") client.submissions.push(message);
      if (message.type === "fixed-progress") client.progress.push(message);
      if (["progress", "relay-progress"].includes(message.type)) errors.push("timed progress");
    });
    socket.on("framereceived", ({ payload }) => {
      const message = JSON.parse(payload);
      if (["pack", "order", "total"].includes(message.type)) errors.push("timed message");
      if (message.type === "fixed-receipt") client.receipt = message.receipt;
      if (message.type !== "state") return;
      const { view, now } = message;
      const match = view.fixedRelay;
      if (visitor && (view.round?.roster || match || view.temporary?.hasHistory)) errors.push("visitor data");
      if (!match) return;
      client.match = match;
      const { me, watch, result } = match;
      if (result) client.resultAt ??= now;
      if (me?.phase === "active" && (watch || view.temporary.hasHistory || result)) errors.push("active viewer");
      if (me?.turn) {
        if (!client.turn) {
          client.turn = me.turn;
          client.cueAt = now;
        }
        if (me.phase !== "active" || me.seat !== "here" || me.turn.words.length !== 2 ||
            me.turn.startsAt !== client.turn.startsAt) errors.push("wrong order");
      }
      if (watch && (watch.expiresAt > now + 3000 || /"(?:correctKeys|missKeys|reading|words|wordId|logs)"/.test(JSON.stringify(watch)))) {
        errors.push("spectator data");
      }
    });
  });
  await page.goto(origin + path);
  return client;
}

async function join(client, name, team, leg) {
  const { page } = client;
  await page.locator("[name=nickname]").fill(name);
  await page.locator('[name=team][value="' + team + '"]').check();
  await page.locator("[name=leg]").selectOption(String(leg));
  await button(page, "参加して待機").click();
  await button(page, "待機をやめる").waitFor();
  Object.assign(client, { name, team, leg });
}

async function startTyping(client, phone = false) {
  const { page } = client;
  const screen = page.locator(stage);
  await screen.waitFor();
  assert.equal(await page.locator(board).count(), 0);
  assert.equal(await screen.locator(".room-word, .tracking-wider").count(), 0);
  await page.keyboard.press("z"); // No attempted key carries through the cue.
  if (phone) await button(page, "キーボードを開く").tap();
  await page.locator(guide).waitFor();
  await checkStart(page, client.turn.startsAt);
  assert.ok(client.echoes >= 3, "clock calibration");
  assert.deepEqual(client.starts, [{ type: "fixed-start", id: client.match.id, leg: client.leg }]);
  assert.equal(await page.locator(guide + " span").first().textContent(), "");
  assert.equal(await screen.locator(".room-word").textContent(), client.turn.words[0].display);
  assert.ok((await screen.innerText()).includes(client.turn.words[1].display));
  if (phone) assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "ローマ字入力");
}

async function completeWord(client, index, miss = false) {
  const { page, turn } = client;
  const screen = page.locator(stage);
  const word = turn.words[index];
  assert.equal(await screen.locator(".room-word").textContent(), word.display);
  const keys = await page.locator(guide).innerText();
  if (index === 1) {
    assert.doesNotMatch(await screen.innerText(), /次\s/);
    if (miss) {
      await typeKeys(page, keys.length - 1);
      const last = (await page.locator(guide).innerText()).at(-1);
      await page.keyboard.type(last === "x" ? "q" : "x");
      assert.equal(await screen.locator(".room-word").textContent(), word.display);
      assert.equal(client.submissions.length, 0);
      assert.equal(client.match.me.phase, "active");
      await capture(page, "fixed-correction");
      if (recover) {
        // Hold the next handshake while the original, already playing
        // document types the final key. No test hook touches the submission.
        let resume;
        const restored = new Promise(resolve => { resume = resolve; });
        await page.route("**/api/live/*/ticket", async route => {
          await restored;
          await route.continue();
        }, { times: 1 });
        await page.evaluate(() => window.disconnectRunner());
        await screen.getByText(/通信が切れています/).waitFor();
        await typeKeys(page, 1);
        await page.getByText("完了を確認中", { exact: true }).waitFor();
        assert.equal(client.submissions.length, 0);
        resume();
      } else await typeKeys(page, 1);
    } else await typeKeys(page, keys.length);
    await screen.waitFor({ state: "detached" });
    await page.locator(board + ", " + result).waitFor();
    assert.equal(client.submissions.length, 1);
    const sent = client.submissions[0];
    assert.equal(sent.leg, client.leg);
    assert.equal(sent.logs.length, 2);
    assert.ok(sent.logs.every(([no, done, count], i) =>
      done && count > 0 && turn.words[i].id.endsWith("-w-" + no)));
    assert.ok(client.receipt?.accepted && client.receipt.id === sent.submission);
    assert.equal(client.starts.length, 1);
    const { arrivedAt, correctionMs } = client.receipt;
    assert.ok(Number.isInteger(correctionMs) && correctionMs >= 0 && correctionMs <= 100);
    client.split = arrivedAt - turn.startsAt - correctionMs;
    assert.ok(client.split > 0);
  } else {
    await typeKeys(page, keys.length);
    await screen.locator(".room-word").filter({ hasText: turn.words[1].display }).waitFor();
    assert.equal(client.submissions.length, 0);
  }
}

async function play(db) {
  const a = await visit("/live");
  const host = a.page;
  await button(host, "交流戦を開く").click();
  await host.locator("[name=mode][value=relay]").check();
  await host.locator("[name=relayFormat][value=fixed]").check();
  assert.equal(await host.locator("[name=wordsPerLeg]").inputValue(), "10");
  assert.equal(await host.locator("[name=teamSize]").inputValue(), "3");
  await host.locator("[name=wordsPerLeg]").selectOption("2");
  await host.locator("[name=teamSize]").selectOption("2");
  await host.getByText("1人2題・チーム計4題・最長2分3秒").waitFor();
  await capture(host, "fixed-settings");
  await button(host, "招待方法へ").click();
  await host.getByRole("radio", { name: "招待リンクだけ", exact: true }).check();
  await button(host, "交流戦を作る").click();
  await button(host, "自分も打つ").waitFor();
  const path = new URL(host.url()).pathname;
  step = "signup";
  const [b, c, d, visitor] = await Promise.all([visit(path), visit(path), visit(path, true), visit(path, false, true)]);
  const players = [a, b, c, d];
  await visitor.page.locator("[name=nickname]").waitFor();
  await capture(d.page, "fixed-join");
  await Promise.all([join(c, "青アンカー", "blue", 2), join(d, "白アンカー", "white", 2)]);
  await button(host, "自分も打つ").click();
  await Promise.all([join(a, "青先頭", "blue", 1), join(b, "白先頭", "white", 1)]);
  await Promise.all(players.map(p => button(p.page, "名簿を確認").click()));
  await button(host, "交流戦をスタート").click({ trial: true });
  step = "opening cue";
  await button(host, "交流戦をスタート").click();
  await c.page.getByText(/次はあなたの番/).waitFor();
  await Promise.all([startTyping(a), startTyping(b)]);
  assert.equal(a.turn.startsAt, a.cueAt + 4000);
  assert.equal(a.match.deadline, a.turn.startsAt + 123000);
  assert.deepEqual(a.turn, b.turn);
  assert.ok(!c.turn && !d.turn);
  if (away) {
    await d.page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await d.page.locator(board).waitFor({ state: "detached" });
  } else if (absent) await d.page.close();
  step = "first runner";
  await completeWord(a, 0);
  await c.page.locator(board).getByText("通算1/4題").waitFor();
  await capture(c.page, "fixed-watch");
  await completeWord(a, 1, true);
  if (lag) assert.equal(a.receipt.correctionMs, 100);
  if (lostReceipt) {
    await host.getByText(/第1区の提出.*受理されました/).waitFor();
    assert.ok(a.inquiries.length && a.inquiries.every(m => m.submission === a.submissions[0].submission));
  }
  step = "blue handoff";
  await startTyping(c);
  assert.ok(c.turn.startsAt >= a.receipt.arrivedAt + 3000);
  assert.equal(b.match.me.phase, "active");
  assert.equal(b.submissions.length, 0);
  assert.ok(a.progress.some(p => p.completed === 1));
  await completeWord(c, 0);
  await completeWord(b, 0);
  await completeWord(b, 1);
  step = "common split";
  const gap = ((b.split - a.split) / 1000).toFixed(3);
  await host.locator(board).getByText("第1区通過時、青が" + gap + "秒先").waitFor();
  if (away) {
    await d.page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await d.page.locator(board).getByText(/未完走・第2区・欠場/).waitFor();
    assert.equal(await button(d.page, "待機に戻る").count(), 0);
  }
  await capture(host, "fixed-gap");
  if (!absent) {
    step = "white handoff";
    await startTyping(d, true);
    assert.deepEqual(c.turn.words, d.turn.words);
    assert.ok(d.turn.startsAt >= b.receipt.arrivedAt + 3000 && d.turn.startsAt > c.turn.startsAt);
  }
  assert.equal(new Set([...a.turn.words, ...c.turn.words].map(w => w.id)).size, 4);
  step = "finish";
  await completeWord(c, 1);
  if (!absent) {
    await c.page.getByText(/完走しました。ほかのチーム/).waitFor();
    assert.equal(await c.page.locator(result).count(), 0);
    await completeWord(d, 0);
    if (!timeout) await completeWord(d, 1);
    else step = "unfinished anchor at the shared deadline";
  }
  const viewing = absent && !away ? players.slice(0, 3) : players;
  const terminal = await Promise.all(viewing.map(async ({ page }) => {
    await page.locator(result).getByText("青の勝ち").waitFor({ timeout: timeout ? 130_000 : 12_000 });
    return page.locator(result).textContent();
  }));
  assert.ok(terminal.every(t => t === terminal[0]));
  const { result: final } = a.match;
  const cumulative = p => p.leg === 1 ? p.split : (p.team === "blue" ? a : b).split + 3000 + p.split;
  assert.deepEqual(final.winners, ["blue"]);
  assert.equal(final.standings[0].timeMs, cumulative(c));
  if (absent) {
    assert.deepEqual(final.standings[1], { team: "white", status: "dnf", leg: 2, reason: "absent" });
    assert.match(terminal[0], /未完走・第2区・欠場/);
  } else if (timeout) {
    assert.ok(viewing.every(p => p.resultAt >= p.match.deadline));
    assert.equal(d.submissions.length, 0);
    assert.equal(await d.page.locator(stage).count(), 0);
    assert.deepEqual(final.standings[1], { team: "white", status: "dnf", leg: 2, reason: "timeout" });
    assert.match(terminal[0], /未完走・第2区・時間切れ/);
  } else assert.equal(final.standings[1].timeMs, cumulative(d));
  step = "personal records";
  await capture(host, absent ? "fixed-dnf" : timeout ? "fixed-timeout" : "fixed-result");
  await Promise.all(viewing.map(async player => {
    const { page, name, team, leg } = player;
    if (away && player === d) {
      assert.equal(await button(page, "区間別の個人記録").count(), 0);
      return;
    }
    const history = page.waitForResponse(r => new URL(r.url()).pathname.endsWith("/history"));
    await button(page, "区間別の個人記録").click();
    const { fixedRelay } = await (await history).json();
    const missing = timeout && page === d.page;
    assert.deepEqual(fixedRelay.rows.map(r => [r.name, r.team, r.leg, r.status]),
      [[name, team, leg, missing ? "missing" : "accepted"]]);
    if (missing) {
      assert.equal(fixedRelay.rows[0].elapsedMs, undefined);
      assert.equal(fixedRelay.rows[0].cumulativeMs, undefined);
    } else {
      const [row] = fixedRelay.rows;
      assert.equal(row.elapsedMs, player.split);
      assert.equal(row.cumulativeMs, cumulative(player));
      assert.equal(row.correctionMs, player.receipt.correctionMs);
      await page.getByText("区間から差し引いた時間　" + row.correctionMs + "ミリ秒").waitFor();
    }
    await page.getByText(missing ? "未提出" : "提出済み", { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  }));
  if (!absent) await capture(d.page, "fixed-record");
  step = "close";
  await close(host);
  await Promise.all([...viewing, visitor].map(p => checkCleared(p.page, players.map(p => p.name))));
  for (const op of ["ticket", "confirm", "start", "history", "close"]) assert.ok(checked.has(op), op);
  assert.deepEqual(errors, []);
  for (const table of ["rooms", "room_members", "room_live_logins", "play_sessions", "scores", "notification_logs"]) {
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM " + table).first("n"), 0);
  }
  console.log("Passed: 2 × 2 players, 2 prompts per leg, playing host, private feeds, correction, independent handoffs, history and closure.");
  console.log("Official result (ms):", JSON.stringify(final.standings));
  console.log("Corrections (ms), in team order:", [a, c, b, d].map(p => p.receipt?.correctionMs ?? "—"));
}

try {
  const db = await mf.getD1Database("DB");
  await migrateTestDatabase(db);
  console.log(webkit ? "Playwright WebKit" : "Chrome", browser.version(),
    (away ? "return after absence" : absent ? "absent anchor" : timeout ? "anchor timeout" : "full race"),
    { recover, lostReceipt, lag });
  await play(db);
} catch (err) {
  console.error("Fixed relay failed at", step);
  throw err;
} finally {
  await browser.close();
  await mf.dispose();
}
