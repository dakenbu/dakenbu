// Run after npm run build. Uses the real 60 s clock, local Worker and synthetic identities only.
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { matchBrowser } from "./live-browser.mjs";
import { button, capture, checkCleared, checkWinningSide, checkStart, close, typeKeys, watchPrompts } from "./exchange-browser.mjs";
import { checkField, checkFocus, checkMultiResult, delayViewer, fieldFaults, fieldKeys, fieldName, fieldTeams } from "./multiteam-browser.mjs";
import { liveHeaderChecks, localWorker, migrateTestDatabase } from "./local-worker.mjs";

const multi = process.argv.includes("--multi");
const count = multi ? Number(process.env.LIVE_TEAMS ?? 4) : 2;
assert.ok(!multi || Number.isInteger(count) && count >= 3 && count <= 10);
const teams = multi ? fieldTeams.slice(0, count) : ["blue", "white"];
const withdrawal = process.env.LIVE_WITHDRAW === "1";
const size = Number(process.env.LIVE_PLAYERS ?? (multi ? count * 2 : withdrawal ? 4 : 6)) / count;
assert.ok(Number.isInteger(size) && size >= 2 && size <= 10);
assert.ok(size * count <= 20);
const faults = multi && process.env.LIVE_RECOVERY === "1";
const recovery = !multi && process.env.LIVE_RECOVERY === "1";
if (faults) assert.ok((count === 3 || count === 4) && size === 2);
if (withdrawal) assert.ok(!faults && !recovery);
if (recovery) assert.equal(size, 3, "The interrupted match uses two teams of three.");
if (withdrawal) assert.equal(size, 2, "The withdrawal match uses teams of two.");
const whiteStatus = leg => recovery && leg === 3 ? "missing" : withdrawal && leg === 1 ? "withdrawn" : "accepted";
const keyCounts = leg => multi ? fieldKeys(count, leg) : [[90, 85], [80, 75], [50, 100]][leg - 1] ?? [10, 10];
const statusFor = (leg, team) => faults && count === 3 && leg === 1 && team === "red" ? "missing"
  : withdrawal && team === "red" ? "withdrawn"
  : team === "white" ? whiteStatus(leg) : "accepted";
// A missing score keeps collection open for all four seconds plus the
// one-second publication delay. This also applies to intermediate legs.
const minRevealDelay = leg => teams.some(team => statusFor(leg, team) === "missing") ? 5000 : 2000;
const mobile = 390;
const mf = localWorker();
const checks = liveHeaderChecks();
const errors = [];
const useWebKit = process.env.LIVE_ENTRY_BROWSER === "webkit";
const { origin } = await mf.ready;
const browser = await matchBrowser(origin, useWebKit);
const secondBrowser = process.env.LIVE_ENTRY_BROWSER === "mixed" ? await matchBrowser(origin, true) : undefined;

async function until(fn, message, timeout = 12_000) {
  const limit = Date.now() + timeout;
  while (!fn()) {
    if (Date.now() > limit) throw new Error(message);
    await wait(50);
  }
}

// The participant watching the previous leg must stop watching before Q1 can appear.
// Check what arrived over the wire, not just what React left visible.
function inspect(client, { view, now }) {
  const { relay, round } = client.view = view;
  if (client.visitor && (relay || view.result || round?.roster || view.temporary?.hasHistory)) errors.push("visitor data");
  if (round?.kind === "game" && ("total" in round || "received" in round || "revealAt" in round)) {
    errors.push("partial submissions");
  }
  if (!relay) return;
  const { me, watch, firstStartsAt } = relay;
  if (me) {
    const start = firstStartsAt + (me.leg - 1) * 63_000;
    const restricted = now >= start - (me.leg === 1 ? 10000 : 3000) && now < start + 60_000;
    if (restricted && (watch || view.temporary.hasHistory || view.result)) errors.push("player saw the scoreboard");
    if (restricted && client.otherTab) {
      if (round?.canPlay || me.seat !== "elsewhere" || view.owner) errors.push("other tab took a seat or host role");
      if (now < start) client.sawCountdown = true;
      else client.sawPlay = true;
    }
    if (me.absent) errors.push("unexpected absence");
  }
  if (!watch) return;
  for (const { leg, revealedAt } of watch.results) {
    const end = firstStartsAt + (leg - 1) * 63_000 + 60_000;
    if (!(revealedAt >= end + minRevealDelay(leg) && now >= revealedAt && Date.now() >= revealedAt)) {
      errors.push("early relay result frame for leg " + leg);
    }
    if (client.reveals.has(leg) && client.reveals.get(leg) !== revealedAt) errors.push("changed publication time");
    client.reveals.set(leg, revealedAt);
  }
  if (/"(?:missKeys|correctKeys|wordLogs|memberId|order|words|rows)"\s*:/.test(JSON.stringify(watch)) ||
      watch.results.some(r => "values" in r)) errors.push("private records on spectator feed");
  const { board, notice } = watch;
  if (multi) {
    try { checkField(view, teams); }
    catch (error) { if (!errors.length) errors.push(error.message); }
  }
  if (notice && (notice.output !== "common" || /選手|みずき|ゆうき|さくら/.test(JSON.stringify(notice)))) {
    errors.push("private commentary");
  }
  if (board.phase !== "final" && board.outcome) errors.push("early result");
  if (board.phase === "live") {
    if (board.second < 1 || board.second >= 60 ||
        !multi && Math.abs(board.values.blue - board.values.white) !== board.gap) errors.push("invalid comparison");
    client.comparisons.add(board.leg);
  }
  if (["waiting", "stale", "collecting", "no-record", "finalizing"].includes(board.phase) &&
      (board.leader || board.gap !== undefined)) errors.push("stale lead");
  if (board.phase === "live") client.seconds.add(board.leg + ":" + board.second);
}

async function observe(page, visitor = false) {
  page.setDefaultTimeout(12_000);
  await checks.watch(page);
  const client = {
    page, visitor, view: null, orders: [], samples: [], reveals: new Map(), comparisons: new Set(), seconds: new Set(), watchBytes: 0,
  };
  page.on("pageerror", error => errors.push(error.name));
  page.on("response", res => {
    if (res.url().includes("/api/live/") && res.status() >= 500) errors.push(res.status());
  });
  page.on("websocket", socket => {
    socket.on("framesent", ({ payload }) => {
      const msg = JSON.parse(payload);
      if (msg.type === "relay-progress") client.samples.push(msg.second);
      if (msg.type === "progress") errors.push("ordinary progress sent");
    });
    socket.on("framereceived", ({ payload }) => {
      const msg = JSON.parse(payload);
      if (msg.type === "total") errors.push("ordinary progress broadcast");
      if ((visitor || client.otherTab) && ["pack", "order"].includes(msg.type)) errors.push("non-playing tab received prompts");
      if (msg.type === "order") client.orders.push(msg.id);
      if (msg.type === "state") {
        if (msg.view.relay?.watch) client.watchBytes += Buffer.byteLength(payload);
        inspect(client, msg);
      }
    });
  });
  return client;
}

async function visit(path, width = 1080, visitor = false, engine = browser) {
  const page = await engine.newPage({
    locale: "ja-JP", viewport: { width, height: 840 },
    isMobile: width === mobile, hasTouch: width === mobile,
  });
  const client = await observe(page, visitor);
  await page.addInitScript(watchPrompts);
  await page.addInitScript(() => {
    localStorage.setItem("dakenbu_sound_enabled", "false");
    const marks = window.relayMarks = { published: {} };
    const visible = element => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility === "visible";
    };
    new MutationObserver(() => {
      const main = document.querySelector(".live-page");
      if (!main) return;
      const now = performance.timeOrigin + performance.now();
      const play = main.querySelector('[aria-label="打鍵リレーの打鍵画面"]');
      const countdown = play?.querySelector(".start-countdown");
      const notice = document.querySelector("[data-relay-notice]");
      if (notice && visible(notice)) {
        marks.notice ??= now;
        if (countdown || play?.querySelector(".tracking-wider")) marks.overlap = true;
      }
      if (countdown) {
        if (!marks.countdown && visible(countdown)) marks.countdown = now;
        if (play.querySelector(".room-word, .prompt-reading, .tracking-wider, .animate-caret, .next-prompt")) {
          marks.exposed = true;
        }
      }
      const guide = play?.querySelector(".tracking-wider");
      if (guide && !marks.open && visible(guide)) marks.open = now;
      if (play && main.querySelector(".relay-board")) marks.leak = true;
      const panel = main.querySelector(".relay-board");
      if (panel?.dataset.phase === "live") {
        const { leg, second } = panel.dataset;
        if (leg && second) (marks.seen ??= {})[leg + ":" + second] ??= now;
        else marks.unknownTime = true;
      }
      if (panel?.dataset.phase === "stale") marks.paused ??= now;
      else if (marks.paused) {
        (marks.pauses ??= []).push(now - marks.paused);
        delete marks.paused;
      }
      // Two-team results are rows. A larger field uses one section per leg.
      for (const label of panel?.querySelectorAll("tbody th[scope=row], .relay-legs h4") ?? []) {
        const leg = /^第(\d+)区$/.exec(label.textContent)?.[1];
        if (leg) marks.published[leg] ??= Date.now();
      }
      if (main.querySelector("#live-results")) marks.result ??= Date.now();
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  if (faults && count === 4 && width === mobile) await page.addInitScript(delayViewer);
  await page.goto(origin + path);
  return client;
}

async function open() {
  const host = await visit("/live");
  const { page } = host;
  await button(page, "交流戦を開く").click();
  await page.locator('[name="mode"][value="relay"]').check();
  if (multi) await page.locator('[name="teamCount"]').selectOption(String(count));
  await page.locator('[name="teamSize"]').selectOption(String(size));
  await page.reload();
  assert.equal(await page.locator('[name="mode"]:checked').inputValue(), "relay");
  if (multi) assert.equal(await page.locator('[name="teamCount"]').inputValue(), String(count));
  assert.equal(await page.locator('[name="teamSize"]').inputValue(), String(size));
  await capture(page, "settings");
  await button(page, "招待方法へ").click();
  await page.getByRole("radio", { name: "招待リンクだけ", exact: true }).check();
  await button(page, "交流戦を作る").click();
  await button(page, "自分も打つ").waitFor();
  assert.equal(host.view.round.exchange.mode, "relay");
  assert.equal(host.view.round.exchange.teamCount ?? 2, count);
  return host;
}

async function join(path, leg, team, director) {
  const client = director ?? await visit(path, team === "white" && leg === 2 ? mobile : 1080, false,
    team === "white" ? secondBrowser : browser);
  const { page } = client;
  if (director) await button(page, "自分も打つ").click();
  const names = team === "blue" ? ["みずき", "つばさ", "ハル"] : ["ゆうき", "りん", "さくら"];
  const name = multi ? fieldName(team, leg) : names[leg - 1] ?? (team === "blue" ? "青選手" : "白選手") + leg;
  await page.locator('[name="nickname"]').fill(name);
  await page.locator('[name="team"][value="' + team + '"]').check();
  await page.locator('select[name="leg"]').selectOption(String(leg));
  if (leg === 1 && team === "blue") await capture(page, "signup");
  await button(page, "参加して待機").click();
  await button(page, "待機をやめる").waitFor();
  return Object.assign(client, { leg, name, team });
}

async function turn({ page }, touch) {
  const started = Date.now();
  const countdownTimeout = 74_000, promptTimeout = 12_000;
  const stage = page.locator('[aria-label="打鍵リレーの打鍵画面"]');
  const input = stage.getByLabel("ローマ字入力", { exact: true });
  if (touch) {
    await stage.locator(".start-countdown").waitFor({ timeout: countdownTimeout });
    await input.tap({ timeout: 1800 });
    await input.evaluate(el => { window.touchInput = el; });
  }
  // Each runner plays exactly once. Keep the two deadlines in the page's
  // timeline, even when Playwright misses the three-second handoff.
  const guide = stage.locator(".tracking-wider");
  const remaining = started + countdownTimeout + promptTimeout - Date.now();
  assert.ok(remaining > 0, "relay handoff timed out");
  await guide.waitFor({ timeout: remaining });
  const { countdown, open, leak, exposed, notice, overlap } = await page.evaluate(() => window.relayMarks);
  assert.ok(notice < countdown && !overlap, "missing notice or overlapping countdown");
  assert.ok(countdown <= started + countdownTimeout, "missing or late visible relay countdown");
  assert.ok(open > countdown && open - countdown <= promptTimeout, "missing or late visible relay prompt");
  assert.ok(!leak && !exposed, "scoreboard or prompt visible during handoff");
  assert.equal(await page.locator(".relay-board").count(), 0);
  if (touch) assert.ok(await input.evaluate(el => el === window.touchInput && document.activeElement === el));
  return guide.textContent();
}

async function checkHistory(page, legs, lineup) {
  const response = page.waitForResponse(res => new URL(res.url()).pathname.endsWith("/history"));
  await button(page, "区間別の個人得点表").click();
  const { results } = await (await response).json();
  assert.deepEqual(results.map(r => r.number).sort((a, b) => a - b), legs);
  for (const { number, count, rows } of results) {
    assert.equal(count, teams.length);
    const expected = keyCounts(number).map((keys, i) => [lineup[number - 1][i].name, keys * 10])
      .filter((_, i) => statusFor(number, teams[i]) === "accepted");
    assert.deepEqual(rows.map(r => [r.name, r.score]).sort(), expected.sort());
  }
}

// Recreate the documented 3-on-3 turnaround on the real clock. The observers
// must see the tie, then the new leader, without ever seeing an early winner.
async function turnaround(pair, monitor, observer) {
  async function compare(second, blue, white, label) {
    await until(() => monitor()?.phase === "live" && monitor().second >= second, "no comparison at " + second, 33_000);
    const board = monitor();
    assert.equal(board.second, second);
    assert.deepEqual(board.values, { blue, white });
    assert.equal(board.gap, Math.abs(blue - white));
    assert.equal(board.leader, blue === white ? "draw" : blue > white ? "blue" : "white");
    const panel = observer.locator(".relay-board");
    // The graph's permanent zero line also says 同点. Check the current
    // comparison, its timestamp and its two numbers on this exact second.
    const frame = observer.locator(`.relay-board[data-phase="live"][data-leg="3"][data-second="${second}"]`);
    await frame.locator(".relay-lead").filter({ hasText: new RegExp("^" + label + "$") }).waitFor({ timeout: 800 });
    const displayed = await panel.evaluate(el => ({
      stamp: el.querySelector(".relay-score-head").textContent,
      scores: [...el.querySelectorAll(".exchange-score .score-value strong")].map(n => n.textContent),
    }));
    assert.ok(displayed.stamp.includes("第3区・" + second + "秒時点"));
    assert.deepEqual(displayed.scores, [blue, white].map(n => n.toLocaleString("ja-JP")));
    await capture(observer, "turn-" + second);
  }
  const hit = (blue, white) => Promise.all([typeKeys(pair[0].page, blue), typeKeys(pair[1].page, white)]);
  await hit(28, 35);
  await compare(30, 1980, 1950, "青が30点リード");
  await until(() => monitor().second === 31, "missing 31st second");
  await hit(2, 5);
  await compare(32, 2000, 2000, "同点");
  await hit(0, 1);
  await compare(33, 2000, 2010, "白が10点リード");
  console.log("Anchor: blue +30, tied, white +10 at 30, 32 and 33 seconds.");
}

// Simulated failures run separately from the normal timing measurements.
// Open the duplicate before navigation so even the first socket frame is
// checked. A former director keeps the same player but no host privileges.
async function duplicate(player, path, formerHost) {
  const popup = player.page.waitForEvent("popup");
  await player.page.evaluate(() => { window.open("about:blank", "_blank"); });
  const page = await popup;
  const client = await observe(page);
  client.otherTab = true;
  if (formerHost) await page.addInitScript(() => {
    const key = "dakenbu_temporary_" + location.pathname.split("/").at(-1);
    const access = JSON.parse(sessionStorage.getItem(key));
    delete access.host;
    delete access.pending;
    sessionStorage.setItem(key, JSON.stringify(access));
  });
  page.on("request", request => {
    if (request.url().endsWith("/ticket")) client.ticket = request;
  });
  await page.goto(origin + path);
  await page.locator(".relay-board").waitFor();
  assert.equal(client.view.relay.me.team, player.team);
  assert.equal(client.view.relay.me.leg, 2);
  return client;
}

async function noHistory(page, request) {
  const { guest, tab, host } = request.postDataJSON();
  const hidden = await page.evaluate(async body => {
    const response = await fetch("/api" + location.pathname + "/history", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return response.ok && (await response.json()).results.length === 0;
  }, { guest, tab, host });
  assert.ok(hidden, "history was not empty during the player's leg");
}

async function interrupt(host, lineup, path, signal) {
  const first = lineup[0][0].page;
  const last = lineup[2][1].page;
  const scores = origin + "/api" + path + "/scores";
  const end = host.view.relay.firstStartsAt + 60_000;
  let attempts = 0, delivered = 0, lost = 0;
  await first.route(scores, async route => {
    if (++attempts === 1) return route.abort();
    // The original page is already spectating when the retry reaches the room.
    await wait(Math.max(0, end + 3300 - Date.now()));
    delivered ||= Date.now();
    await route.continue();
  });
  await last.route(scores, route => { lost++; return route.abort(); });
  const mirrors = await Promise.all([duplicate(host, path, true), duplicate(lineup[1][1], path, false)]);
  const copy = mirrors[1].page;
  await first.evaluate(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (message) {
      const msg = JSON.parse(message);
      if (msg.type !== "relay-progress" || msg.second < 8 || msg.second > 12) send.call(this, message);
    };
  });
  const board = copy.locator(".relay-board");
  await copy.locator('[data-phase="stale"]').waitFor();
  assert.match(await board.textContent(), /更新待ち.*点差\s*—/);
  assert.doesNotMatch(await board.textContent(), /リード|逆転/);
  assert.equal((await board.textContent()).match(/同点/g)?.length ?? 0, await board.locator(".relay-y").getByText("同点", { exact: true }).count());
  assert.equal(await board.locator(".relay-current, .relay-cursor, .score-track, [data-winner=true]").count(), 0);
  assert.equal(await board.locator(".exchange-score .score-value strong").count(), 2);
  assert.ok((await board.locator(".relay-score-head").textContent()).includes(await board.getAttribute("data-second") + "秒時点"));
  await capture(copy, "stale");
  await copy.locator('[data-phase="live"]').waitFor();
  return {
    async checkHandoff() {
      await noHistory(host.page, signal);
      await Promise.all(mirrors.map(async client => {
        const { page } = client;
        assert.ok(client.sawCountdown, "missing handoff on a duplicate");
        assert.equal(await page.locator(".relay-board, .live-ranking, .tracking-wider").count(), 0);
        await noHistory(page, client.ticket);
        client.sawPlay = false;
        await page.reload();
        await until(() => client.sawPlay, "missing restricted snapshot after reload");
        assert.equal(await page.locator(".relay-board, .live-ranking, .tracking-wider").count(), 0);
        assert.equal(await button(page, "区間別の個人得点表").count(), 0);
        await noHistory(page, client.ticket);
      }));
      assert.ok(attempts >= 2 && delivered >= end + 3000 && delivered < end + 4000);
    },
    async finish() {
      assert.ok(lost > 0);
      await copy.locator("#live-results").waitFor();
      assert.match(await board.textContent(), /未提出のため加点なし/);
      await Promise.all(mirrors.map(async client => {
        await client.page.locator("#live-results").waitFor();
        assert.ok(client.comparisons.has(3));
        await client.page.close();
      }));
      console.log("Verified stale, resumption, playing director, both duplicate tabs, retry after handoff and missing anchor.");
    },
  };
}

// Exercise the HTTP fallback when the original tab cannot send a leave
// message over the socket. The score must be removed on every spectator.
async function withdraw(client, confirmation, monitor) {
  const { guest, tab } = confirmation.postDataJSON();
  const { round, relay } = client.view;
  const status = await client.page.evaluate(async body => {
    const res = await fetch("/api" + location.pathname + "/leave", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!res.ok) return res.status;
    const { view } = await res.json();
    return view.relay.watch ? "unexpected audience" : view.round.receipt;
  }, { guest, tab, id: round.id, seatVersion: relay.me.seatVersion });
  assert.equal(status, "withdrawn");
  await until(() => monitor()?.noRecord?.includes(client.team) && monitor().values[client.team] === 0, "withdrawal still counted");
  assert.equal(await client.page.locator(".relay-board, .live-ranking").count(), 0);
  console.log("HTTP withdrawal removed the provisional score and kept the player off the spectator feed.");
}

// On this single machine the room and browser share the same epoch. Compare
// each displayed second with its scheduled instant, including sampling and
// delivery. MutationObserver sees the DOM change, not the screen's next paint.
async function spectatorTiming(viewers, firstStart) {
  const delays = [], pauses = [];
  let expected = 0, received = 0;
  for (const { page, leg: own, seconds } of viewers) {
    const marks = await page.evaluate(() => window.relayMarks);
    assert.ok(!marks.unknownTime);
    pauses.push(...(marks.pauses ?? []));
    for (let leg = 1; leg <= size; leg++) {
      for (let second = 1; second <= 59; second++) {
        const key = leg + ":" + second;
        const shown = marks.seen?.[key];
        if (leg === own) {
          assert.ok(!seconds.has(key) && shown === undefined, "runner saw own comparison");
          continue;
        }
        expected++;
        if (seconds.has(key)) received++;
        if (shown !== undefined) delays.push(shown - firstStart - (leg - 1) * 63_000 - second * 1000);
      }
    }
  }
  assert.ok(delays.length);
  if (multi && !faults) {
    assert.equal(received, expected, "missing common seconds on the wire");
    assert.equal(delays.length, expected, "missing common seconds on screen");
    assert.equal(pauses.length, 0, "unexpected comparison timeout");
  }
  delays.sort((a, b) => a - b);
  const percentile = p => delays[Math.ceil(delays.length * p) - 1].toFixed(1);
  console.log("Spectator seconds: expected", expected, "received", received, "displayed", delays.length,
    "lag (ms) median", percentile(0.5), "p95", percentile(0.95), "max", percentile(1),
    "stale periods", pauses.length, "longest (ms)", Math.max(0, ...pauses).toFixed(1));
}

async function play() {
  const host = await open();
  const path = new URL(host.page.url()).pathname;
  const visitor = await visit(path, 360, true);
  await visitor.page.locator('[name="nickname"]').waitFor();
  // Join in reverse order so a server using the registration order would fail.
  const lineup = [];
  for (let leg = size; leg > 0; leg--) {
    lineup.unshift(await Promise.all(teams.map(team => join(path, leg, team,
      recovery && leg === 2 && team === "blue" ? host : undefined))));
  }
  const all = lineup.flat();
  const phone = lineup[1].find(p => p.team === "white").page;
  // White withdraws in the first leg. In a larger field both red runners
  // withdraw, leaving red without a qualifying record at the finish.
  const confirmations = new Map(all.filter(p => statusFor(p.leg, p.team) === "withdrawn")
    .map(p => [p, p.page.waitForRequest(origin + "/api" + path + "/confirm")]));
  await Promise.all(all.map(p => button(p.page, "名簿を確認").click()));
  if (!recovery) await button(host.page, "名簿を確認").click();
  await button(host.page, "交流戦をスタート").click({ trial: true });
  await capture(phone, "lineup");
  const signal = recovery && host.page.waitForRequest(origin + "/api" + path + "/start");
  const totals = Object.fromEntries(teams.map(team => [team, 0]));
  await button(host.page, "交流戦をスタート").click();
  await Promise.all(lineup[0].map(async ({ page, team }, i) => {
    const full = page.locator('[data-relay-notice="full"]');
    await full.waitFor();
    assert.equal(await full.locator("[data-exchange-team]").getAttribute("data-exchange-team"), team);
    assert.match(await full.innerText(), /あなたがトップバッターです/);
    if (i === 0) {
      await full.getByRole("button").click();
      await page.locator('[data-relay-notice="bar"]').waitFor();
    }
  }));
  for (const client of [host, visitor, ...lineup[1]]) {
    assert.equal(await client.page.locator("[data-relay-notice]").count(), 0);
  }
  let interruptions;
  for (const [index, pair] of lineup.entries()) {
    const leg = index + 1;
    const watching = all.filter(p => p.leg !== leg);
    const monitor = () => (pair.includes(host) ? watching[0] : host).view.relay?.watch?.board;
    const words = await Promise.all(pair.map(p => turn(p, p.page === phone)));
    assert.ok(words[0] && words.every(word => word === words[0]));
    const game = host.view.round;
    assert.equal(game.number, leg);
    assert.equal(game.startsAt - host.view.relay.firstStartsAt, index * 63_000);
    assert.equal(game.endsAt - game.startsAt, 60_000);
    await Promise.all(pair.map(p => checkStart(p.page, game.startsAt)));
    const opens = await Promise.all(pair.map(p => p.page.evaluate(() => window.relayMarks.open)));
    const counts = keyCounts(leg);
    const race = !multi && size === 3 && leg === 3;
    if (race) await turnaround(pair, monitor, lineup[0][0].page);
    await Promise.all(pair.map(async (p, i) => {
      assert.equal(host.view.relay.lineup[p.team][index], p.name);
      assert.deepEqual(p.orders, [game.id]);
      await typeKeys(p.page, counts[i] - (race ? [30, 41][i] : 0));
      totals[p.team] += 10 * counts[i];
    }));
    await until(() => monitor()?.phase === "live" && monitor().leg === leg &&
      teams.every(team => monitor().values[team] === totals[team]), "missing live totals at leg " + leg);
    await until(() => watching.every(p => p.comparisons.has(leg)), "spectators missed leg " + leg);
    await Promise.all(watching.map(async p => {
      await p.page.locator(".relay-board").waitFor();
      assert.equal(await p.page.locator(".tracking-wider").count(), 0);
    }));
    const spectator = watching[0].page;
    await capture(spectator, "leg-" + leg);
    if (index === 0) await capture(phone, "watch-small");
    assert.deepEqual(errors, []);
    const spread = Math.max(...opens) - Math.min(...opens);
    console.log("Leg", leg, "live:", monitor().values, "watchers", watching.length + Number(!recovery),
      "start spread", spread.toFixed(1), "ms");
    if (!recovery) assert.ok(spread <= 200);
    if (multi && !index) {
      await checkFocus(host, watching, teams);
      if (faults) interruptions = await fieldFaults(host, lineup, until);
    }
    if (faults && !index && count === 3) totals.red = 0;
    if (faults && index) await interruptions.checkHandoff();
    if (recovery && index === 0) interruptions = await interrupt(host, lineup, path, await signal);
    if (recovery && index === 1) await interruptions.checkHandoff();
    for (const client of pair) {
      if (!confirmations.has(client)) continue;
      await withdraw(client, await confirmations.get(client), monitor);
      totals[client.team] = 0;
    }
  }
  await host.page.locator("#live-results").waitFor({ timeout: 73_000 });
  if (recovery) {
    await interruptions.finish();
    totals.white -= 1000;
  }
  if (faults) await interruptions.finish();
  const viewers = recovery ? all : [host, ...all];
  await Promise.all(viewers.map(async ({ page, reveals }) => {
    await page.locator("#live-results").waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const marks = await page.evaluate(() => window.relayMarks);
    assert.ok(!marks.leak && !marks.exposed);
    assert.equal(reveals.size, size);
    for (const [leg, at] of reveals) {
      assert.ok(marks.published[leg] >= at, "early or missing result on screen for leg " + leg);
    }
    if (page !== host.page || recovery) assert.ok(marks.countdown && marks.open > marks.countdown);
    const panel = page.locator(".relay-board");
    if (multi) return checkMultiResult(panel, teams, totals, teams.filter(team =>
      lineup.some((_, i) => statusFor(i + 1, team) === "accepted")));
    await checkWinningSide(panel, totals.blue > totals.white ? "blue" : "white");
    for (const team of teams) {
      const value = await panel.locator('.exchange-score [data-exchange-team="' + team + '"] strong').textContent();
      assert.equal(value, totals[team].toLocaleString("ja-JP"));
    }
  }));
  const end = host.view.relay.firstStartsAt + (size - 1) * 63_000 + 60_000;
  const shown = await Promise.all(viewers.map(({ page }) => page.evaluate(() => window.relayMarks.result)));
  const announced = host.view.relay.watch.results.at(-1).revealedAt;
  assert.ok(announced >= end + minRevealDelay(size) && shown.every(t => t >= announced));
  if (!recovery) assert.ok(Math.max(...shown) - end <= 5000);
  for (const { view, orders, samples } of viewers) {
    const { board, results } = view.relay.watch;
    assert.equal(view.round, null);
    assert.deepEqual(board.values, totals);
    assert.equal(board.phase, "final");
    if (!multi) assert.equal(board.outcome, totals.blue > totals.white ? "blue" : "white");
    assert.equal(results.length, size);
    assert.ok(results.every((result, i) => result.leg === i + 1 &&
      teams.every(team => result.status[team] === statusFor(i + 1, team))));
    assert.equal(orders.length, view.relay.me ? 1 : 0);
    if (view.relay.me) {
      assert.ok(samples.length > 0 && samples.every(s => s > 0 && s < 60));
      assert.equal(samples.length, new Set(samples).size);
    }
  }
  assert.equal(await visitor.page.locator(".relay-board, #live-results, .live-ranking").count(), 0);
  assert.deepEqual(errors, []);
  console.log("Final scores", totals, "comparisons seen by host", host.seconds.size,
    "max render after scheduled end", (Math.max(...shown) - end).toFixed(1), "ms",
    "after announcement", (Math.max(...shown) - announced).toFixed(1), "ms");
  console.log("WebSocket state bytes with spectator data, before reload (uncompressed):",
    viewers.reduce((sum, client) => sum + client.watchBytes, 0), "across", viewers.length, "pages.");
  await spectatorTiming(viewers, host.view.relay.firstStartsAt);
  await capture(phone, "final-small");
  await capture(lineup[0][0].page, "final");
  await checkHistory(host.page, lineup.map((_, i) => i + 1), lineup);
  if (multi) {
    await host.page.reload();
    await host.page.locator("#live-results").waitFor();
    assert.equal(await host.page.locator("[name=relayFocus]").inputValue(), "blue");
  }
  await phone.reload();
  await phone.locator("#live-results").waitFor();
  await checkHistory(phone, [2], lineup);
  await close(host.page);
  await Promise.all([...viewers, visitor].map(c => checkCleared(c.page, all.map(p => p.name))));
  assert.deepEqual(errors, []);
}

try {
  const db = await mf.getD1Database("DB");
  await migrateTestDatabase(db);
  console.log(useWebKit ? "Playwright WebKit" : "Chrome", browser.version(), size * count,
    recovery ? "players including director" : "players + director");
  if (secondBrowser) console.log("White team uses Playwright WebKit", secondBrowser.version());
  await play();
  checks.verify("confirm");
  for (const name of ["rooms", "room_members", "room_live_logins", "play_sessions", "scores", "notification_logs"]) {
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM " + name).first("n"), 0);
  }
  console.log("Verified relay lineups, restricted feeds, countdowns, handoffs, final scores, history and closure.");
} finally {
  await secondBrowser?.close();
  await browser.close();
  await mf.dispose();
}
