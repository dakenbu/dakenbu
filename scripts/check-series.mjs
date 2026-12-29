// Run after npm run build. A local Worker, isolated profiles and two real five-minute breaks.
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { matchBrowser } from "./live-browser.mjs";
import { button, capture, checkCleared, checkMatchClock, checkWinningSide, checkStart, close, typeKeys, watchPrompts } from "./exchange-browser.mjs";
import { liveHeaderChecks, localWorker, migrateTestDatabase } from "./local-worker.mjs";

const count = Number(process.env.LIVE_PLAYERS ?? 6);
assert.ok(Number.isInteger(count) && count >= 6 && count <= 20 && count % 2 === 0);
const scenario = process.env.LIVE_SERIES_CASE ?? "comeback";
assert.ok(["comeback", "shared", "draw", "hold"].includes(scenario));
const playing = process.env.LIVE_HOST_PLAYER === "1";
const rest = 300_000;
const teams = ["blue", "white"];
const roster = teams.flatMap((team, t) => {
  const names = t ? ["ひなた", "樹", "なぎ", "葵", "拓海", "あや", "灯", "航平", "かな", "健"] :
    ["はるか", "颯", "つばめ", "あおい", "みずき", "桜", "まこと", "凛", "光", "彩乃"];
  // Each press follows the real guide. Extra players contribute equally.
  const scores = t ? [[85, 75, 75], [75, 70, 70], [100, 105, 95]] :
    [[90, 100, scenario === "shared" ? 110 : 100], [80, 80, 90],
      [50, 60, scenario === "hold" ? 90 : scenario === "draw" ? 100 : 110]];
  return names.slice(0, count / 2).map((name, i) => ({ name, team, keys: scores[i] ?? [12, 10, 20] }));
});
const totals = Array.from({ length: 3 }, (_, n) => Object.fromEntries(teams.map(team =>
  [team, roster.filter(c => c.team === team).reduce((v, c) => v + c.keys[n] * 10, 0)])));
const errors = [];
const checks = liveHeaderChecks();
const mf = localWorker();
const { origin } = await mf.ready;
const browser = await matchBrowser(origin, process.env.LIVE_ENTRY_BROWSER === "webkit");
const mobile = process.env.LIVE_ENTRY_BROWSER === "mixed" ? await matchBrowser(origin, true) : browser;
console.log(browser.version(), mobile.version(), count, "players", playing ? "including host" : "plus director", scenario);

async function until(fn, error, timeout = 14000) {
  const end = Date.now() + timeout;
  while (!fn()) {
    if (Date.now() >= end) throw new Error(error);
    await wait(40);
  }
}

async function visit(path, small = false, visitor = false) {
  const page = await (small ? mobile : browser).newPage({
    locale: "ja-JP", viewport: { width: small ? 390 : 1080, height: 870 },
    isMobile: small, hasTouch: small,
  });
  page.setDefaultTimeout(14000);
  const client = { page, orders: new Map() };
  await checks.watch(page);
  page.on("pageerror", err => errors.push(err.name));
  page.on("response", r => {
    if (r.url().includes("/api/live/") && r.status() >= 500) errors.push(r.status());
  });
  page.on("websocket", socket => {
    socket.on("framesent", ({ payload }) => {
      if (JSON.parse(payload).type === "progress") errors.push("sent progress");
    });
    socket.on("framereceived", ({ payload }) => {
      const data = JSON.parse(payload);
      if (data.type === "total") errors.push("received progress");
      if (visitor && (data.type === "pack" || data.type === "order")) errors.push("visitor received pack");
      if (data.type === "order") client.orders.set(data.id, data.order);
      if (data.type !== "state") return;
      const { round, result, series, temporary, owner } = client.view = data.view;
      if (visitor && (series || result || round?.roster || temporary.hasHistory)) errors.push("visitor data");
      if (series && ((!owner && !series.me) || /"memberId"|"seatVersion"|"tab"/.test(JSON.stringify(series)))) errors.push("roster");
      if (series?.awards && (round || series.rounds.length !== 3 || !result)) errors.push("early award");
      if (result && (data.now < result.revealedAt || Date.now() < result.revealedAt)) errors.push("early result frame");
      if (result && !owner && !result.participant) errors.push("unauthorized standings");
      if (round?.kind === "game" && (result || "total" in round || "received" in round ||
        series?.rounds.length !== round.number - 1)) errors.push("unannounced scores");
    });
  });
  await page.addInitScript(watchPrompts);
  await page.addInitScript(() => {
    localStorage.setItem("dakenbu_sound_enabled", "false");
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (message) {
      window.liveLink = this;
      return send.call(this, message);
    };
    const marks = window.matchMarks = { opened: [], published: {} };
    let last;
    new MutationObserver(() => {
      const main = document.querySelector(".live-page");
      if (!main) return;
      const now = performance.timeOrigin + performance.now();
      const board = main.querySelector(".live-stage");
      const open = board?.querySelector(".tracking-wider");
      if (board?.querySelector(".start-countdown") &&
          (open || board.querySelector(".room-word, .prompt-reading, .next-prompt, .animate-caret"))) marks.leak = true;
      if (open && board !== last) {
        marks.opened.push(now);
        last = board;
      }
      const n = main.querySelector("[data-series-announced]")?.dataset.seriesAnnounced;
      if (n) marks.published[n] ??= Date.now();
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-series-announced"] });
  });
  await page.goto(origin + path);
  return client;
}

// Reconnecting collapses the document while the score sheet is private.
// The same row should come back into view only after a fresh history request.
async function checkRecovery(page, mode) {
  const history = page.locator('section[aria-label="3戦マッチの履歴"]');
  await button(page, "各戦の個人得点表").click();
  await history.getByRole("button").filter({ hasText: /第1戦/ }).click();
  const sheet = history.locator("section[aria-labelledby]");
  await sheet.waitFor();
  const toggle = sheet.locator("button[aria-controls]");
  if (mode === "expanded" && await toggle.count()) await toggle.click();
  const rowSelector = mode === "refolded" ? ".live-ranking tbody tr:first-child" : ".live-ranking tbody tr:last-child";
  const position = () => sheet.evaluate(async (el, selector) => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const list = el.querySelector(".live-ranking")?.parentElement;
    const row = el.querySelector(selector) ?? el;
    return { bottom: row.getBoundingClientRect().bottom, inside: list?.scrollTop ?? 0,
      expanded: el.querySelector("button[aria-controls]")?.getAttribute("aria-expanded") };
  }, rowSelector);
  await sheet.evaluate(el => {
    const list = el.querySelector(".live-ranking")?.parentElement;
    if (list) list.scrollTop = list.scrollHeight;
  });
  if (mode === "refolded") {
    assert.ok((await position()).inside > 0);
    await toggle.click();
    await toggle.click();
  }
  await sheet.evaluate((el, selector) => {
    const row = el.querySelector(selector) ?? el;
    window.scrollTo({ top: scrollY + row.getBoundingClientRect().bottom - innerHeight / 2, behavior: "instant" });
  }, rowSelector);
  const before = await position();
  if (mode === "refolded") {
    assert.equal(before.inside, 0);
    assert.equal(before.expanded, "false");
  }
  assert.ok(before.bottom > 0 && before.bottom < page.viewportSize().height);
  const fresh = page.waitForResponse(r => r.url().endsWith("/history"));
  await page.evaluate(() => window.liveLink.close());
  await sheet.waitFor({ state: "detached" });
  assert.ok((await fresh).ok());
  await sheet.waitFor();
  const after = await position();
  assert.equal(after.expanded, before.expanded);
  assert.ok(Math.abs(after.inside - before.inside) <= 1);
  assert.ok(Math.abs(after.bottom - before.bottom) <= 4);
  await button(page, "各戦の個人得点表").click();
}

async function compete() {
  const host = await visit("/live");
  const { page } = host;
  await button(page, "交流戦を開く").click();
  await page.locator('[name=mode][value=series]').check();
  await page.locator('[name=teamSize]').selectOption(String(count / 2));
  await page.locator('[name=signupMinutes]').fill("60");
  await page.reload();
  assert.equal(await page.locator('[name=mode]:checked').inputValue(), "series");
  assert.equal(await page.locator('[name=teamSize]').inputValue(), String(count / 2));
  await page.getByText(/47分42秒/).first().waitFor();
  await capture(page, "settings");
  await button(page, "招待方法へ").click();
  await page.getByRole("radio", { name: "招待リンクだけ", exact: true }).check();
  await button(page, "交流戦を作る").click();
  await button(page, "自分も打つ").waitFor();
  const path = new URL(page.url()).pathname;
  assert.match(path, /^\/live\/[\w-]{22}$/);
  assert.equal(host.view.round.exchange.mode, "series");
  const visitor = await visit(path, false, true);
  await visitor.page.locator('[name=nickname]').waitFor();
  const entry = await visitor.page.locator("form").innerText();
  assert.match(entry, /60秒×3戦・休憩各5分/);
  assert.match(entry, /までに第1戦を開始/);
  assert.doesNotMatch(entry, /1回限り/);
  await capture(visitor.page, "signup");
  const entrants = await Promise.all(roster.map(async (p, i) => {
    const c = playing && i === 0 ? host : await visit(path, i === 2);
    if (c === host) await button(page, "自分も打つ").click();
    await c.page.locator('[name=nickname]').fill(p.name);
    await c.page.locator('[name=team][value=' + p.team + ']').check();
    await button(c.page, "参加して待機").click();
    await button(c.page, "待機をやめる").waitFor();
    return Object.assign(c, p);
  }));
  const members = [...new Set([host, ...entrants])];
  const small = entrants[2].page;
  const sync = fn => Promise.all(members.map(fn));
  const board = page.locator(".series-board");
  await until(() => host.view.round.readyCount === count, "missing players");
  assert.equal(await button(page, "第1戦をスタート").isEnabled(), false);
  await sync(c => button(c.page, "名簿を確認").click());
  await until(() => host.view.round.canStart, "roster not confirmed");
  await capture(page, "lineup");
  let previous;
  const aggregate = { blue: 0, white: 0 };
  for (let n = 1; n <= 3; n++) {
    const start = button(page, "第" + n + "戦をスタート");
    const id = host.view.round.id;
    const resumeAt = host.view.series?.resumeAt;
    if (n > 1) {
      assert.ok(!await start.isEnabled());
      assert.equal(host.view.round.count, 0);
      assert.equal(resumeAt - host.view.result.revealedAt, rest);
      if (n === 3) assert.match(await board.innerText(), /501点/);
      await Promise.all(entrants.map(c => button(c.page, "次も参加する").click()));
      await until(() => host.view.round.readyCount === count, "rejoin failed");
      if (n === 2) {
        // A player can change tabs but neither team nor nickname.
        const c = entrants[1];
        await c.page.reload();
        await button(c.page, "このタブに移す").click();
        await button(c.page, "待機をやめる").click();
        await button(c.page, "次も参加する").click();
        await until(() => host.view.round.readyCount === count && c.view.round.ready, "lost seat");
        assert.equal(c.view.series.me, c.name);
      }
      assert.equal(host.view.round.canStart, false);
      assert.ok(!await start.isEnabled());
      await capture(page, "ready-" + n);
      await until(() => host.view.round.canStart, "break did not end", rest + 8000);
      assert.ok(Date.now() >= resumeAt);
      assert.equal(host.view.round.kind, "lobby");
      console.log("Break before", n, "elapsed", Date.now() - host.view.result.revealedAt, "ms, waiting for host");
    }
    await start.click();
    await until(() => members.every(c => c.view.round?.kind === "game"), "game not started");
    const game = host.view.round;
    assert.equal(game.number, n);
    assert.equal(game.id, id);
    assert.equal(game.endsAt - game.startsAt, 60000);
    if (resumeAt) assert.ok(game.startsAt - 4000 >= resumeAt);
    await visitor.page.getByText(/このルームの参加受付は終了しました/).waitFor();
    assert.equal(visitor.view.round, null);
    const opened = await Promise.all(entrants.map(async c => {
      const stage = c.page.locator(".live-stage");
      await stage.locator(".start-countdown").waitFor();
      const input = stage.getByLabel("ローマ字入力", { exact: true });
      if (c.page === small) {
        await input.tap({ timeout: 2200 });
        assert.ok(await input.evaluate(el => {
          window.focusBefore = el;
          return document.activeElement === el;
        }));
      }
      await stage.locator(".tracking-wider").waitFor();
      await checkStart(c.page, game.startsAt);
      if (c.page === small) assert.ok(await input.evaluate(el => window.focusBefore === el && document.activeElement === el));
      const timing = await c.page.evaluate(() => window.matchMarks);
      assert.ok(!timing.leak);
      return timing.opened.at(-1);
    }));
    const spread = Math.max(...opened) - Math.min(...opened);
    assert.ok(spread <= 200, "start spread " + spread);
    const order = entrants[0].orders.get(id);
    assert.ok(order?.length);
    assert.notDeepEqual(order, previous);
    previous = order;
    for (const c of entrants) assert.deepEqual(c.orders.get(id), order);
    if (!playing) assert.ok(!host.orders.has(id));
    await checkMatchClock(page, playing);
    await Promise.all(entrants.map(c => typeKeys(c.page, c.keys[n - 1])));
    console.log("Game", n, "typing", count, "start spread", spread.toFixed(1), "ms");
    await until(() => members.every(c => c.view.series?.rounds.length === n), "no result", 72000);
    await sync(c => c.page.locator('[data-series-announced="' + n + '"]').waitFor());
    for (const team of teams) aggregate[team] += totals[n - 1][team];
    const elapsed = await sync(async c => {
      const { result, series } = c.view;
      assert.deepEqual(series.values, aggregate);
      assert.deepEqual(series.rounds[n - 1].values, totals[n - 1]);
      assert.deepEqual(result.rows.map(p => [p.name, p.score]).sort(),
        roster.map(p => [p.name, p.keys[n - 1] * 10]).sort());
      assert.equal(result.exchange.mode, "series");
      assert.equal(result.number, n);
      assert.equal(series.me, c.name);
      assert.deepEqual(series.roster.map(p => [p.name, p.team]).sort(), roster.map(p => [p.name, p.team]).sort());
      assert.ok(await c.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      const shown = await c.page.evaluate(n => window.matchMarks.published[n], n);
      return shown - game.endsAt;
    });
    const slowest = Math.max(...elapsed);
    const scheduled = host.view.result.revealedAt - game.endsAt;
    assert.ok(scheduled >= 2000 && Math.min(...elapsed) >= scheduled && slowest <= 5000);
    console.log("Published", n, "cumulative", aggregate, "max after end", slowest, "ms",
      "after announcement", slowest - scheduled, "ms");
    if (n < 3) {
      assert.deepEqual(host.view.series.chase, { team: "blue", needed: n === 1 ? 401 : 501 });
      assert.equal(host.view.series.outcome, undefined);
      assert.equal(host.view.series.awards, undefined);
      assert.equal(await page.locator("[data-series-award]").count(), 0);
    }
    await capture(page, "result-" + n);
    await capture(small, "result-" + n + "-small");
    if (n === 1) await Promise.all([checkRecovery(small, "expanded"), checkRecovery(entrants[3].page, "folded")]);
    if (n === 2 && count >= 12) {
      await Promise.all([small, entrants[3].page].map(p => checkRecovery(p, "refolded")));
    }
  }
  const { outcome, awards } = host.view.series;
  const comeback = scenario === "comeback" || scenario === "shared";
  assert.equal(outcome, comeback ? "blue" : scenario === "hold" ? "white" : "draw");
  assert.deepEqual(awards.mvps.map(a => a.name).sort(), (scenario === "shared" ? ["はるか", "なぎ"] : ["なぎ"]).sort());
  assert.ok(awards.mvps.every(a => a.total === 3000));
  assert.deepEqual(awards.comebacks.map(a => [a.name, a.improvement]), comeback ? [["つばめ", 500]] : []);
  if (outcome !== "draw") await checkWinningSide(board, outcome);
  await sync(async c => {
    assert.deepEqual(c.view.series.awards, awards);
    assert.equal(await c.page.locator('[data-series-award="mvp"]').count(), awards.mvps.length);
    assert.equal(await c.page.locator('[data-series-award="comeback"]').count(), awards.comebacks.length);
    const request = c.page.waitForResponse(r => r.url().endsWith("/history"));
    await button(c.page, "各戦の個人得点表").click();
    const { results } = await (await request).json();
    assert.deepEqual(results.map(r => r.number), [3, 2, 1]);
    for (const row of results) {
      assert.equal(row.rows.length, count);
      assert.deepEqual(row.exchange.values, totals[row.number - 1]);
      assert.ok(!row.exchange.awards);
    }
  });
  await capture(page, "history");
  await entrants[2].page.reload();
  await entrants[2].page.locator('[data-series-announced="3"]').waitFor();
  assert.deepEqual(entrants[2].view.series.awards, awards);
  await close(page);
  await Promise.all([...members, visitor].map(c => checkCleared(c.page, roster.map(p => p.name))));
  console.log("All three games verified:", outcome, awards.mvps.length, "MVP(s),", awards.comebacks.length, "comeback award(s)");
}

try {
  const db = await mf.getD1Database("DB");
  await migrateTestDatabase(db);
  await compete();
  checks.verify("confirm");
  for (const name of ["rooms", "room_members", "room_live_logins", "play_sessions", "scores", "notification_logs"]) {
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM " + name).first("n"), 0);
  }
  assert.deepEqual(errors, []);
} finally {
  await Promise.allSettled([browser.close(), mobile !== browser && mobile.close(), mf.dispose()]);
}
