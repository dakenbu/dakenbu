// Run after npm run build. Use only the local Worker, ephemeral rooms and test names.
import assert from "node:assert/strict";
import { button, capture, checkCleared, checkWinningSide, checkStart, close, typeKeys, watchPrompts } from "./exchange-browser.mjs";
import { matchBrowser } from "./live-browser.mjs";
import { localWorker, migrateTestDatabase, liveHeaderChecks } from "./local-worker.mjs";
import { checkStage, waitingGeometry } from "./typing-stage.mjs";

const players = Number(process.env.LIVE_PLAYERS ?? 6);
assert.ok(Number.isInteger(players) && players >= 6 && players <= 20 && players % 2 === 0);
const size = players / 2;
const phrase = page => page.getByLabel(/^合言葉(?:を決める)?$/);
const testPhrase = crypto.randomUUID().slice(0, 12);
const mf = localWorker();
const checks = liveHeaderChecks();
const errors = [];
const useWebKit = process.env.LIVE_ENTRY_BROWSER === "webkit";
const { origin } = await mf.ready;
const browser = await matchBrowser(origin, useWebKit);
console.log(useWebKit ? "Playwright WebKit" : "Chrome", browser.version());

async function visit(path, width = 1080, { visitor = false, interrupt = false } = {}) {
  const page = await browser.newPage({
    locale: "ja-JP", viewport: { width, height: 840 },
    isMobile: width === 320, hasTouch: width === 320,
  });
  page.setDefaultTimeout(12000);
  await checks.watch(page);
  if (interrupt) await page.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        window.dropConnection = () => this.close(4000, "local test");
      }
    };
  });
  page.on("pageerror", err => errors.push(err.name));
  page.on("response", res => {
    if (res.url().includes("/api/live/") && res.status() >= 500) errors.push(res.status());
  });
  const client = { page, view: null, starts: new Set(), results: new Set(),
    practice: false, sent: new Set(), totals: new Map(), firstResults: new Map() };
  page.on("websocket", socket => {
    socket.on("framesent", ({ payload }) => {
      const msg = JSON.parse(payload);
      if (msg.type !== "progress") return;
      if (!client.practice) errors.push("sent progress");
      client.sent.add(msg.id);
    });
    socket.on("framereceived", ({ payload }) => {
      const msg = JSON.parse(payload);
      if (msg.type === "total") {
        if (!client.practice) errors.push("received progress");
        client.totals.set(msg.id, msg.total);
      }
      if (visitor && ["pack", "order"].includes(msg.type)) errors.push("visitor received prompts");
      if (msg.type !== "state") return;
      const { round, result } = client.view = msg.view;
      if (visitor && (result || round?.roster || round?.exchange?.pairs || round?.exchange?.notice ||
        msg.view.temporary.hasHistory)) errors.push("visitor received private data");
      if (result && !client.firstResults.has(result.id)) {
        client.firstResults.set(result.id, { now: msg.now, revealedAt: result.revealedAt, received: Date.now() });
      }
      if (client.practice) {
        if (round?.exchange || result?.exchange || round?.roster?.some(row => row.team)) errors.push("practice kept teams");
        return;
      }
      if (round?.kind === "game" && ("total" in round || "received" in round)) errors.push("snapshot included progress");
      if (round?.kind === "game" && /青選手|白選手/.test(JSON.stringify(round.exchange))) errors.push("in-game roster");
      if (round?.exchange?.notice) client.starts.add(round.exchange.notice.id);
      if (result?.exchange?.notice) client.results.add(result.exchange.notice.id);
    });
  });
  await page.addInitScript(watchPrompts);
  await page.addInitScript(() => {
    localStorage.setItem("dakenbu_sound_enabled", "false");
    const marks = window.marks = { published: {} };
    new MutationObserver(() => {
      const main = document.querySelector(".live-page");
      if (!main) return;
      const now = performance.timeOrigin + performance.now();
      const board = main.querySelector(".live-stage");
      if (board?.querySelector(".start-countdown")) {
        if (board.querySelector(".room-word, .prompt-reading, .tracking-wider, .animate-caret, .next-prompt") ||
          /おはようございます|こんにちは|こんばんは|次　/.test(board.textContent)) marks.exposed = true;
        marks.countdown ??= now;
      }
      if (board?.querySelector(".tracking-wider")) marks.open ??= now;
      if (main.textContent.includes("そこまで！")) marks.end ??= now;
      const heading = main.querySelector("#live-results");
      if (heading) {
        marks.result ??= now;
        const number = /^第(\d+)回/.exec(heading.nextElementSibling?.textContent)?.[1];
        marks.published[number ?? "exchange"] ??= Date.now();
      }
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  await page.goto(origin + path);
  return client;
}

async function open(mode, count = size, numbered = false) {
  const client = await visit("/live");
  const { page } = client;
  await button(page, "交流戦を開く").click();
  await page.locator('input[name="mode"][value="' + mode + '"]').check();
  await page.locator('[name="teamSize"]').selectOption(String(count));
  if (mode === "wins") {
    await page.locator('[name="signupMinutes"]').clear();
    await page.reload();
    assert.equal(await page.locator('[name="mode"]:checked').inputValue(), mode);
    assert.equal(await page.locator('[name="teamSize"]').inputValue(), String(count));
    assert.equal(await page.locator('[name="signupMinutes"]').inputValue(), "");
  }
  await page.locator('[name="signupMinutes"]').fill("18");
  await capture(page, mode + "-settings");
  await button(page, "招待方法へ").click();
  await page.getByRole("radio", { name: numbered ? "部屋番号＋合言葉" : "招待リンクだけ", exact: true }).check();
  if (numbered) await phrase(page).fill(testPhrase);
  await button(page, "交流戦を作る").click();
  await button(page, "自分も打つ").waitFor();
  assert.match(page.url(), /\/live\/[\w-]{22}$/);
  assert.equal(client.view.round.exchange.mode, mode);
  assert.equal(client.view.round.exchange.signupMinutes, 18);
  assert.equal(client.view.round.exchange.teamSize, count);
  return client;
}

async function join({ page }, name, team, returning = false) {
  if (!returning) await page.locator('[name="nickname"]').fill(name);
  await page.locator('[name="team"][value="' + team + '"]').check();
  await button(page, "参加して待機").click();
  await button(page, "待機をやめる").waitFor();
}

async function checkPublication(client, round, minimum = 2000) {
  const key = round.exchange ? "exchange" : round.number;
  const displayed = await client.page.evaluate(k => window.marks.published[k], key);
  const first = client.firstResults.get(round.id);
  assert.ok(first && first.revealedAt >= round.endsAt + minimum, "early scheduled result");
  assert.ok(first.now >= first.revealedAt && first.received >= first.revealedAt, "early result frame");
  assert.ok(displayed >= first.revealedAt, "early or missing result on screen");
  return displayed;
}

async function practiceFallback() {
  const host = await open("total", 2, true);
  const oldId = host.view.round.id;
  const enter = async () => {
    const client = await visit("/live", 360);
    await button(client.page, "参加する").click();
    await client.page.getByLabel("部屋番号", { exact: true }).fill(host.view.temporary.code);
    await phrase(client.page).fill(testPhrase);
    await button(client.page, "部屋を確認する").click();
    return client;
  };
  const guest = await enter();
  await join(guest, "練習希望", "blue");
  await button(host.page, "自分も打つ").click();
  await join(host, "進行役", "white");
  await button(host.page, "全体練習に切り替える").click();
  await button(host.page, "交流戦を取りやめて募集する").click();
  await button(host.page, "準備OKの人でスタート").waitFor();
  await button(host.page, "自分も打つ").waitFor();
  assert.equal(await button(host.page, "進行だけに戻る").count(), 0);
  await button(guest.page, "参加して待機").waitFor();
  for (const { view } of [host, guest]) {
    assert.equal(view.round.exchange, undefined);
    assert.notEqual(view.round.id, oldId);
    assert.equal(view.round.count, 0);
    assert.equal(view.round.seat, null);
  }
  const group = [host, guest];
  if (process.env.LIVE_RECOVERY === "1") {
    const third = await enter();
    group.push(third);
    for (const client of group) client.practice = true;
    await third.page.locator('[name="nickname"]').fill("追加選手");
    await button(host.page, "自分も打つ").click();
    const ids = new Set([oldId]);
    for (const number of [1, 2]) {
      await Promise.all(group.map(c => button(c.page, number === 1 ? "参加して待機" : "次も参加する").click()));
      await host.page.getByText("準備OK 3人／3人").waitFor();
      const { id } = host.view.round;
      assert.ok(!ids.has(id));
      ids.add(id);
      await button(host.page, "準備OKの人でスタート").click();
      await Promise.all(group.map(async client => {
        const { page } = client;
        await page.locator(".live-stage .tracking-wider").waitFor();
        const game = client.view.round;
        assert.equal(game.id, id);
        assert.equal(game.number, number);
        await checkStart(page, game.startsAt);
        await typeKeys(page, 10);
        await page.getByText(/みんなで 約30打/).first().waitFor();
        await page.locator("#live-results").waitFor({ timeout: 74_000 });
        await checkPublication(client, game);
      }));
      for (const client of group) {
        assert.ok(client.sent.has(id));
        assert.equal(client.totals.get(id), 30);
        const { result } = client.view;
        assert.equal(result.id, id);
        assert.equal(result.number, number);
        assert.equal(result.total, 30);
        assert.equal(result.rows.length, 3);
        assert.equal(result.receipt, "accepted");
      }
    }
    await button(guest.page, "このルームの履歴").click();
    const history = guest.page.getByRole("region", { name: "全体練習の履歴" });
    await history.getByRole("button", { name: /第1回/ }).click();
    await history.getByText("この回の番付").waitFor();
    assert.equal(await history.getByRole("button", { name: /第\d+回/ }).count(), 2);
    assert.equal(await history.locator(".live-ranking tbody tr").count(), 3);
    console.log("Practice fallback: three players, live totals, two rounds and history verified.");
  }
  await close(host.page);
  await Promise.all(group.map(c => checkCleared(c.page, ["進行役", "練習希望", "追加選手"])));
  await Promise.all(group.map(c => c.page.close()));
  console.log("Number and passphrase: the playing host switched an incomplete match to ordinary practice.");
}

// Compare the actual painted colours, including on a player's highlighted row.
async function teamColors(root) {
  const marks = await root.locator(".exchange-band").evaluateAll(elements => elements.map(el => {
    const { backgroundColor, color, borderTopColor } = getComputedStyle(el);
    return [el.dataset.exchangeTeam, [backgroundColor, color, borderTopColor]];
  }));
  const colors = {};
  for (const [team, palette] of marks) {
    assert.ok(team === "blue" || team === "white");
    if (colors[team]) assert.deepEqual(palette, colors[team]);
    colors[team] = palette;
  }
  return colors;
}

async function checkMatchups(root, pairs, scores) {
  const table = root.getByRole("table", { name: "対戦表", exact: true });
  if (!pairs) return assert.equal(await table.count(), 0);
  const view = await table.evaluate(t => {
    const sides = [0, 2];
    const headers = sides.map(i => t.tHead.rows[0].cells[i]);
    const width = t.getBoundingClientRect().width;
    const rows = Array.from(t.tBodies[0].rows, row => sides.map((i, side) => {
      const cell = row.cells[i], name = cell.querySelector("bdi"), score = name.nextElementSibling;
      const r = cell.getBoundingClientRect(), h = headers[side].getBoundingClientRect();
      let aligned = Math.abs(r.left - h.left) < 1 && Math.abs(r.width - h.width) < 1;
      if (score && innerWidth < 640) {
        const label = name.getBoundingClientRect(), points = score.getBoundingClientRect();
        aligned &&= Math.abs((label.left + label.right) - (points.left + points.right)) < 3 &&
          points.top >= label.bottom - 1;
      }
      return { name: name.textContent, score: score?.textContent ?? null, aligned };
    }));
    return {
      headers: headers.map(h => [h.dataset.exchangeTeam, h.textContent, h.getBoundingClientRect().width > width / 3]),
      repeated: !!t.querySelector("tbody .exchange-team") || /青の勝ち|白の勝ち/.test(t.tBodies[0].innerText),
      overflow: Array.from(t.querySelectorAll("td")).some(td => td.scrollWidth > td.clientWidth),
      rows,
    };
  });
  assert.deepEqual(view.headers, [["blue", "青", true], ["white", "白", true]]);
  assert.ok(!view.repeated && !view.overflow);
  assert.deepEqual(view.rows, pairs.map(({ blue, white }) => [blue, white].map(name => ({
    name, score: scores ? "（" + scores.get(name).toLocaleString("ja-JP") + "点）" : null, aligned: true,
  }))));
}

async function competition(mode) {
  const wins = mode === "wins";
  const host = await open(mode);
  const path = new URL(host.page.url()).pathname;
  const observer = await visit(path, 375, { visitor: true });
  await observer.page.locator('[name="nickname"]').waitFor();
  await capture(observer.page, mode + "-join");
  // The host directs the total-points match and plays for blue in the other one.
  const teams = ["blue", "white"];
  const colors = await teamColors(observer.page);
  assert.deepEqual(Object.keys(colors).sort(), teams);
  assert.notEqual(colors.blue[0], colors.white[0]);
  assert.notEqual(colors.white[0], colors.white[2]);
  const list = await Promise.all(Array.from({ length: players }, async (_, i) => {
    const client = wins && !i ? host : await visit(path, i === 1 ? 320 : 980);
    if (client === host) await button(host.page, "自分も打つ").click();
    const name = (i < size ? "青選手" : "白選手") + (i % size + 1);
    await join(client, name, teams[Math.floor(i / size)]);
    return { client, name };
  }));
  const recipients = [host, ...list.map(p => p.client).filter(p => p !== host)];
  const start = button(host.page, "交流戦をスタート");
  async function confirm() {
    assert.ok(!await start.isEnabled());
    await Promise.all(recipients.slice(1).map(c => button(c.page, "名簿を確認").click()));
    assert.ok(!await start.isEnabled());
    await button(host.page, "名簿を確認").click();
    await start.click({ trial: true });
  }
  await confirm();
  const pairs = host.view.round.exchange.pairs;
  if (wins) {
    assert.equal(pairs.length, size);
    const last = list.at(-1);
    await button(last.client.page, "待機をやめる").click();
    await join(last.client, last.name, "white", true);
    await confirm();
    assert.deepEqual(host.view.round.exchange.pairs, pairs);

    // Swapping affiliations invalidates every confirmation. Returning to
    // exactly the original two sets of players must restore the first draw.
    const blue = list[size - 1];
    for (const swapped of [true, false]) {
      await Promise.all([blue, last].map(p => button(p.client.page, "待機をやめる").click()));
      await Promise.all([
        join(blue.client, blue.name, swapped ? "white" : "blue", true),
        join(last.client, last.name, swapped ? "blue" : "white", true),
      ]);
      await confirm();
      const draw = host.view.round.exchange.pairs;
      assert.ok(draw.some(p => p.blue === (swapped ? last : blue).name));
      assert.ok(draw.some(p => p.white === (swapped ? blue : last).name));
    }
    assert.deepEqual(host.view.round.exchange.pairs, pairs);
  } else assert.equal(pairs, undefined);
  await checkMatchups(host.page, pairs);
  await checkMatchups(list[1].client.page, pairs);
  await capture(host.page, mode + "-ready");
  await capture(list[1].client.page, mode + "-small-ready");
  assert.deepEqual(await teamColors(list[1].client.page), colors);
  assert.doesNotMatch(await observer.page.locator("main").innerText(), /青選手|白選手/);
  assert.equal(await list[1].client.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const sample = list[2].client.page;
  await sample.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  const waiting = await waitingGeometry(sample.locator(".live-stage"));

  const expected = new Map();
  for (let i = 0; i < size; i++) {
    const blue = list[i].name;
    const white = wins ? pairs.find(pair => pair.blue === blue).white : list[i + size].name;
    expected.set(blue, [900, 800, 500][i] ?? 10);
    expected.set(white, [850, 750, 1000][i] ?? 10);
  }
  await start.click();
  const prompts = await Promise.all(list.map(async ({ client: { page } }, index) => {
    const board = page.locator(".live-stage");
    await board.locator(".start-countdown").waitFor();
    if (page === sample) await checkStage(board, waiting);
    const input = board.getByLabel("ローマ字入力", { exact: true });
    if (index === 1) {
      await input.tap({ timeout: 1800 });
      assert.ok(await input.evaluate(el => {
        window.touchInput = el;
        return document.activeElement === el;
      }));
      await page.keyboard.insertText("q");
    }
    await board.locator(".tracking-wider").waitFor();
    await checkStart(page, host.view.round.startsAt);
    if (page === sample) await checkStage(board, waiting);
    const prompt = await board.locator(".tracking-wider").textContent();
    if (index === 1) {
      assert.ok(await input.evaluate(el => el === window.touchInput && document.activeElement === el));
      // A phone can send a character without keydown. The early one did not count.
      await page.keyboard.insertText(prompt[0]);
      assert.equal(await board.locator(".tracking-wider > span").first().textContent(), prompt[0]);
    }
    return prompt;
  }));
  assert.equal(new Set(prompts).size, 1);
  await Promise.all(list.map(({ client, name }, index) => typeKeys(client.page, expected.get(name) / 10 - (index === 1 ? 1 : 0))));
  for (const [i, team] of teams.entries()) {
    const board = list[i * size].client.page.locator(".live-stage");
    assert.deepEqual(await teamColors(board), { [team]: colors[team] });
  }
  const round = host.view.round;
  assert.equal(round.endsAt - round.startsAt, 60000);
  assert.equal(round.exchange.notice.kind, "start");
  assert.equal(round.exchange.notice.output, "screen");
  assert.equal(round.exchange.notice.at, round.startsAt);
  assert.equal(round.exchange.notice.expiresAt, round.endsAt);
  console.log(mode, players, "players started together; submitted keys using the shared prompts.");
  await Promise.all(recipients.map(c => c.page.locator("#live-results").waitFor({ timeout: 74000 })));
  const marks = await Promise.all(list.map(({ client }) => client.page.evaluate(() => window.marks)));
  for (const m of marks) {
    assert.ok(m.countdown && !m.exposed && m.open > m.countdown);
    assert.ok(Math.abs(m.end - m.open - 60000) < 500);
  }
  const spread = Math.max(...marks.map(m => m.open)) - Math.min(...marks.map(m => m.open));
  const reveal = Math.max(...marks.map(m => m.result - m.end));
  // Compare every recipient, including the non-playing director, to the
  // Worker's scheduled end and reveal on this machine's wall clock.
  const published = await Promise.all(recipients.map(client => checkPublication(client, round)));
  const elapsed = Math.max(...published) - round.endsAt;
  const delay = Math.max(...published.map((at, i) => at - recipients[i].view.result.revealedAt));
  const values = wins ? { blue: 2, white: 1 } : { blue: 2200 + (size - 3) * 10, white: 2600 + (size - 3) * 10 };
  for (const { page, view, starts, results } of recipients) {
    assert.equal(view.round, null);
    const { exchange, revealedAt } = view.result;
    assert.equal(exchange.notice.at, revealedAt);
    assert.equal(exchange.notice.kind, "result");
    assert.equal(exchange.notice.output, "screen");
    assert.equal(starts.size, 1);
    assert.equal(results.size, 1);
    assert.equal(exchange.mode, mode);
    assert.deepEqual(exchange.values, values);
    assert.equal(exchange.outcome, wins ? "blue" : "white");
    assert.equal(exchange.players.length, players);
    for (const row of exchange.players) {
      assert.equal(row.status, "accepted");
      assert.equal(row.score, expected.get(row.name));
    }
    assert.equal(await page.locator(".live-ranking tbody tr").count(), players);
    assert.equal(await button(page, "次も参加する").count(), 0);
    const summary = page.locator('section[aria-labelledby="live-results"] [aria-live]');
    assert.equal(await summary.locator("p").nth(1).innerText(), wins ? "青の勝ち" : "白の勝ち");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  assert.equal(await observer.page.locator("#live-results,.live-ranking").count(), 0);
  assert.doesNotMatch(await observer.page.locator("main").innerText(), /青選手|白選手|青の勝ち|白の勝ち/);
  await capture(host.page, mode + "-result");
  const guest = list[1].client.page;
  assert.deepEqual(await teamColors(guest), colors);
  const winner = wins ? "blue" : "white";
  await checkWinningSide(host.page, winner);
  await checkWinningSide(guest, winner);
  await capture(guest, mode + "-small-result");
  await checkMatchups(host.page, pairs, expected);
  await checkMatchups(guest, pairs, expected);
  await guest.reload();
  await guest.locator("#live-results").waitFor();
  await button(guest, "このルームの履歴").click();
  const history = guest.getByRole("region", { name: "交流戦の履歴" });
  await history.getByRole("button", { name: /交流戦/ }).click();
  await history.getByRole("heading", { name: "交流戦の結果" }).waitFor();
  assert.deepEqual(await teamColors(history), colors);
  await checkWinningSide(history, winner);
  await checkMatchups(history, pairs, expected);
  assert.equal(await history.locator(".live-ranking tbody tr").count(), players);
  await close(host.page);
  await Promise.all([...recipients, observer].map(async ({ page }) => {
    await checkCleared(page, list.map(p => p.name));
    await page.close();
  }));
  console.log(mode, players, "players:", values, "max start spread", spread.toFixed(1), "ms; max reveal", reveal.toFixed(1),
    "ms; max after scheduled end", elapsed.toFixed(1), "ms; max delay after scheduled reveal", delay.toFixed(1), "ms.");
  assert.ok(spread <= 200 && reveal <= 5000 && elapsed <= 5000);
}

// Keep deliberate connection failures out of the measurements for normal games.
async function recovery() {
  const host = await open("wins", 2);
  const path = new URL(host.page.url()).pathname;
  const api = origin + "/api" + path + "/";
  const clients = await Promise.all([0, 1, 2, 3].map(async i => {
    const player = await visit(path, 980, { interrupt: i === 0 });
    await join(player, "参加者" + i, i < 2 ? "blue" : "white");
    return player;
  }));
  const proofs = await Promise.all(clients.map(async ({ page }) => {
    const request = page.waitForRequest(api + "confirm");
    await button(page, "名簿を確認").click();
    return (await request).postDataJSON();
  }));
  await button(host.page, "名簿を確認").click();
  await button(host.page, "交流戦をスタート").click();
  await Promise.all(clients.map(async ({ page }) => {
    await page.locator(".live-stage .tracking-wider").waitFor();
    await checkStart(page, host.view.round.startsAt);
    await typeKeys(page, 2);
  }));
  const [original, refresh] = clients.map(c => c.page);
  const game = host.view.round;
  const id = game.id;
  // A real socket reconnect in the original document keeps both the seat and partial input.
  const restored = original.waitForEvent("websocket").then(socket => socket.waitForEvent("framereceived", {
    predicate: frame => JSON.parse(frame.payload).view?.round?.canPlay === true,
  }));
  await original.evaluate(() => window.dropConnection());
  await restored;
  await typeKeys(original, 3);
  let attempts = 0;
  await original.route(api + "scores", route => ++attempts === 1 ? route.abort() : route.continue());

  // Both a reload and a popup with copied sessionStorage are new documents.
  const reloadRequest = refresh.waitForRequest(api + "ticket");
  await refresh.reload();
  const popup = original.waitForEvent("popup");
  const copyRequest = original.context().waitForEvent("request", req => req.url() === api + "ticket");
  await original.evaluate(() => { window.open(location.href, "_blank"); });
  const copy = await popup;
  const otherPages = [copy, refresh];
  const otherProofs = await Promise.all([copyRequest, reloadRequest].map(async (request, i) => {
    const { guest, tab } = (await request).postDataJSON();
    assert.ok(guest === proofs[i].guest && tab && tab !== proofs[i].tab);
    const page = otherPages[i];
    await page.getByText(/参加したタブに戻って|打鍵を再開できません/).waitFor();
    assert.equal(await page.locator(".live-stage .tracking-wider").count(), 0);
    return { guest, tab };
  }));
  // Test the actual per-document credentials during the submission window.
  await host.page.getByText("そこまで！").waitFor({ timeout: 68000 });
  await Promise.all(otherPages.map(async (page, i) => {
    const status = await page.evaluate(async ({ url, body }) => (await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    })).status, { url: api + "scores", body: { ...otherProofs[i], id, wordLogs: [] } });
    assert.equal(status, 403);
  }));
  await Promise.all([host, ...clients].map(async client => {
    await client.page.locator("#live-results").waitFor();
    // A reload leaves one submission missing. Do not apply the normal
    // five-second upper bound to a deliberate full collection window.
    await checkPublication(client, game, 5000);
  }));
  assert.ok(attempts >= 2);
  const players = host.view.result.exchange.players;
  assert.equal(players.length, 4);
  assert.deepEqual(players.filter(p => p.status === "accepted").map(p => p.score).sort((a, b) => a - b), [20, 20, 50]);
  assert.equal(players.find(p => p.name === "参加者1").status, "missing");
  assert.equal(players.find(p => p.name === "参加者0").score, 50);
  await close(host.page);
  await Promise.all([host, ...clients, { page: copy }].map(c => checkCleared(c.page, ["参加者"])));
  await Promise.all([host, ...clients].map(c => c.page.close()));
  console.log("Recovery: reconnected and retried without losing keys. Reload and popup submissions rejected.");
}

try {
  const db = await mf.getD1Database("DB");
  await migrateTestDatabase(db);
  await practiceFallback();
  if (process.env.LIVE_RECOVERY === "1") await recovery();
  // Independent rooms use the real 60-second game clock.
  if (players > 6 || useWebKit) {
    // At capacity or on WebKit, measure one room at a time.
    await competition("total");
    await competition("wins");
  } else {
    await Promise.all([competition("total"), competition("wins")]);
  }
  checks.verify("confirm", "practice");
  for (const name of ["rooms", "room_members", "room_live_logins", "play_sessions", "scores", "notification_logs"]) {
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM " + name).first("n"), 0);
  }
  assert.deepEqual(errors, []);
  console.log("Both exchanges closed without publishing results or writing persistent scores.");
} finally {
  await browser.close();
  await mf.dispose();
}
