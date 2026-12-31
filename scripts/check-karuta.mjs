// npm run build && node scripts/check-karuta.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { JapaneseTypingEngine } from "../src/shared/typing-engine.ts";
import { localWorker, migrateTestDatabase } from "./local-worker.mjs";

const cards = JSON.parse(readFileSync("data/classics/pilot.json", "utf8"));
assert.deepEqual(cards.map(c => c.number).sort(), [1, 2, 3]);
const reading = parts => parts.map(s => s.reading).join("");
const button = (p, name) => p.getByRole("button", { name, exact: true });
const storage = p => p.evaluate(async () => JSON.stringify([
  { ...localStorage }, { ...sessionStorage }, document.cookie, await indexedDB.databases(),
]));
const worker = localWorker();
let browser;
let unexpected = false;
async function checkAdmission(origin) {
  const key = randomBytes(32).toString("hex");
  const second = randomBytes(32).toString("hex");
  const post = async body => {
    const response = await fetch(origin + "/api/karuta", {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    const data = await response.json();
    return { status: response.status, data };
  };
  const ticket = (await post({ op: "issue", key })).data;
  const join = { op: "join", code: ticket.code, key: second };
  assert.equal((await post(join)).status, 403);
  const create = { ...ticket, op: "create", key };
  const responses = await Promise.all([post(create), post(create)]);
  for (const { status, data } of responses) {
    assert.equal(status, 200);
    assert.ok(data.seat === 1 && data.phase === "waiting");
  }
  assert.equal((await post({ ...join, key })).status, 403);
  assert.equal((await post(join)).data.seat, 2);
  assert.equal((await post({ ...join, key: randomBytes(32).toString("hex") })).status, 403);
  assert.equal((await post(create)).data.phase, "ready");

  // Both seats submit the same correct answer concurrently against the built object.
  const deadline = Date.now() + 12000;
  let prompt;
  while (Date.now() < deadline) {
    const { data } = await post({ op: "sync", code: ticket.code, key });
    if (data.prompt?.length >= 2) { prompt = data.prompt; break; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  const card = cards.find(c => reading(c.segments.slice(0, 3)).startsWith(prompt));
  assert.ok(card);
  const answer = new JapaneseTypingEngine(reading(card.segments.slice(3))).getDisplayState().remainingRomaji;
  const claim = seat => post({ op: "answer", code: ticket.code, key: seat, round: 1, answer });
  const [one, two] = await Promise.all([claim(key), claim(second)]);
  assert.equal(one.status, 200);
  assert.equal(two.status, 200);
  assert.equal(one.data.results.length, 1);
  assert.equal(one.data.results[0].card.number, card.number);
  assert.deepEqual(one.data.results, two.data.results);
  assert.deepEqual(one.data.scores, two.data.scores);
  assert.equal(one.data.scores[0] + one.data.scores[1], 1);
  const repeated = await claim(second);
  assert.deepEqual(repeated.data.results, one.data.results);
  console.log("Concurrent answers and retry awarded a single card");
}

// Drive the built Durable Object with a test-only clock. The inspection
// endpoint and the clock exist only in this isolated Miniflare instance.
async function checkRetention() {
  const clock = localWorker({ moduleWrapper: `
    import { Karuta as Game } from "./worker.js";
    export * from "./worker.js";
    export class Karuta extends Game {
      async fetch(request) {
        const { now, command } = await request.json();
        const realNow = Date.now;
        Date.now = () => now;
        try {
          let response;
          if (command) {
            response = await super.fetch(new Request("https://karuta.internal/", {
              method: "POST", body: JSON.stringify(command),
            }));
          } else await super.alarm();
          return Response.json({
            status: response?.status, view: response && await response.json(),
            exists: !!(await this.ctx.storage.get("match")), alarm: await this.ctx.storage.getAlarm(),
          });
        } finally { Date.now = realNow; }
      }
    }
    export default {
      fetch(request, env, ctx) {
        return ctx.exports.Karuta.getByName(new URL(request.url).pathname).fetch(request);
      }
    };
  ` });
  try {
    const { origin } = await clock.ready;
    const start = Date.now() + 86_400_000; // Prevent real alarms during the virtual timeline.
    const create = { op: "create", key: "one", issued: start };
    const join = { op: "join", key: "two" };
    const sync = { op: "sync", key: "one" };
    for (const name of ["waiting", "offline", "alarm"]) {
      const step = async (now, command) => {
        const res = await fetch(origin + "/" + name, { method: "POST", body: JSON.stringify({ now, command }) });
        assert.equal(res.status, 200);
        return res.json();
      };
      const waiting = start + 600_000;
      assert.equal((await step(start, create)).alarm, waiting);
      assert.equal((await step(waiting - 1, sync)).view.phase, "waiting");
      let expiry = waiting;
      if (name !== "waiting") {
        assert.equal((await step(waiting - 1, join)).view.phase, "ready");
        // Both players go offline for all three cards and the two intervals.
        const end = waiting - 1 + 3_000 + 3 * 60_000 + 2 * 5_000;
        expiry = end + 3_600_000;
        assert.equal((await step(waiting)).alarm, expiry);
        const result = await step(expiry - 1, sync);
        assert.equal(result.view.phase, "finished");
        assert.equal(result.view.results.length, 3);
        assert.deepEqual(result.view.scores, [0, 0]);
        assert.equal(result.alarm, expiry);
        assert.deepEqual((await step(expiry - 1, join)).view.results, result.view.results);
      }
      const expired = await step(expiry, name === "alarm" ? undefined : sync);
      if (name !== "alarm") assert.equal(expired.status, 403);
      assert.equal(expired.exists, false);
      assert.equal(expired.alarm, null);
      for (const command of [create, join, sync]) assert.equal((await step(expiry + 1, command)).status, 403);
    }
    console.log("Karuta: waiting and result deadlines, alarm and record deletion OK");
  } finally {
    await clock.dispose();
  }
}

async function enter(origin, from, width, losses) {
  const context = await browser.newContext({ locale: "ja-JP", viewport: { width, height: width === 320 ? 568 : 860 } });
  const p = await context.newPage();
  p.setDefaultTimeout(12000);
  await p.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  p.on("pageerror", () => { unexpected = true; });
  await p.addInitScript(ops => {
    sessionStorage.setItem("dakenbu_training_method_v1", "kana");
    const send = window.fetch.bind(window);
    window.pendingLosses = ops;
    window.badHeaders = false;
    window.calls = 0;
    window.fetch = async (url, init) => {
      if (url !== "/api/karuta") return send(url, init);
      window.calls++;
      const response = await send(url, init);
      if (response.headers.get("cache-control") !== "no-store" ||
          response.headers.get("referrer-policy") !== "no-referrer") window.badHeaders = true;
      if (response.ok && ops[0] === JSON.parse(init.body).op) {
        ops.shift();
        await response.arrayBuffer();
        throw new TypeError("offline");
      }
      return response;
    };
  }, losses);
  await p.goto(origin + from);
  const start = await p.evaluate(() => performance.timeOrigin);
  if (from === "/") {
    await p.locator('#live-guide[href="/live"]').focus();
    await p.keyboard.press("Tab");
    const link = p.getByRole("link", { name: "打鍵かるたを開く", exact: true });
    assert.ok(await link.evaluate(el => document.activeElement === el && el.pathname === "/karuta"));
    await p.keyboard.press("Enter");
  } else if (from === "/practice/hyakunin-isshu") {
    await button(p, "一人練習　開く").waitFor();
    await p.locator('main a[href="/karuta"]').click();
  }
  const area = p.locator(".karuta");
  const create = button(area, "試合を作る");
  const join = button(area, "参加する");
  const code = area.getByLabel("一時コード");
  await create.waitFor();
  assert.equal(await p.evaluate(() => performance.timeOrigin), start);
  assert.equal(p.url(), origin + (from === "/karuta/" ? from : "/karuta"));
  assert.equal(await p.locator("h1").innerText(), "打鍵かるた");
  assert.doesNotMatch(await p.locator("main").innerText(), /時間制限なし/);
  assert.equal(await button(area, "かな入力（JIS）").getAttribute("aria-pressed"), "true");
  assert.match(await area.innerText(), /「英字・ローマ字」を選んでください/);
  assert.ok(await create.isDisabled() && await code.isDisabled() && await join.isDisabled());
  await button(area, "英字・ローマ字").click();
  assert.ok(await create.isEnabled() && await code.isEnabled() && await join.isDisabled());
  await p.waitForLoadState("networkidle");
  assert.equal(await p.evaluate(() => window.calls), 0);
  const rules = await area.innerText();
  for (const value of ["第1〜3番", "参加を受け付ける時点で試合作成から10分未満", "60秒", "サーバーの処理順", "1時間", "戻れません", "入力履歴は保存しません", "Wikisource 投稿者", "固定版 240235", "教材を CC BY-SA 4.0"]) {
    assert.ok(rules.includes(value), value);
  }
  assert.doesNotMatch(rules, /教材第\d+版/);
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  p.on("request", req => {
    if (req.method() !== "GET" && req.url() !== origin + "/api/karuta") unexpected = true;
  });
  p.on("websocket", () => { unexpected = true; });
  return { p, before: await storage(p) };
}

async function checkResult(p, card) {
  const result = p.locator(".karuta-result").filter({ hasText: card.author });
  await result.waitFor();
  assert.deepEqual((await result.innerText()).match(/第\d+番|教材第\d+版/g),
    [`第${card.number}番`, `教材第${card.revision}版`]);
  assert.doesNotMatch(await p.locator(".karuta .classic-sources").innerText(), /教材第\d+版/);
}

try {
  const { origin } = await worker.ready;
  await migrateTestDatabase(await worker.getD1Database("DB"));
  await checkAdmission(origin);
  await checkRetention();
  browser = await chromium.launch({ channel: "chrome" });
  const { p: direct } = await enter(origin, "/karuta/", 320, []);
  await direct.locator('main a[href="/practice/hyakunin-isshu"]').click();
  await button(direct, "一人練習　開く").waitFor();
  assert.equal(await direct.evaluate(() => window.calls), 0);
  await direct.context().close();
  const players = await Promise.all([
    enter(origin, "/", 1100, ["issue", "create"]),
    enter(origin, "/practice/hyakunin-isshu", 320, ["join", "answer"]),
  ]);
  const [host, guest] = players.map(({ p }) => p);
  await button(host, "試合を作る").click();
  const code = await host.locator(".karuta code").innerText();
  assert.ok(/^[\w-]{22}$/.test(code));
  assert.equal(await host.locator('main .practice-method, main nav, main a[href="/practice/hyakunin-isshu"]').count(), 0);
  assert.match(await host.locator(".karuta").innerText(), /試合に戻れません/);
  host.once("dialog", dialog => dialog.dismiss());
  await button(host, "対戦を閉じる").click();
  assert.equal(await host.locator(".karuta code").innerText(), code);
  await guest.getByLabel("一時コード").fill(code);
  await button(guest, "参加する").click();
  const seen = new Set();
  for (let i = 0; i < 3; i++) {
    const player = i === 1 ? guest : host;
    const input = player.getByLabel("下の句をローマ字で入力");
    await Promise.all(players.map(({ p }) => p.locator(".karuta-prompt").waitFor()));
    await player.waitForFunction(() => document.querySelector(".karuta-prompt")?.textContent.length >= 2);
    for (const { p } of players) {
      assert.equal(await p.locator('main .practice-method, main nav, main a[href="/practice/hyakunin-isshu"]').count(), 0);
      assert.ok(await p.locator(".karuta").evaluate(el => {
        const prompt = el.querySelector(".karuta-prompt").getBoundingClientRect();
        const field = el.querySelector("input").getBoundingClientRect();
        return prompt.top >= 60 && field.bottom <= innerHeight;
      }), "Both the clue and the input must be in view on each card");
    }
    const text = await player.locator(".karuta-prompt").innerText();
    const card = cards.find(c => reading(c.segments.slice(0, 3)).startsWith(text));
    assert.ok(card && !seen.has(card.number));
    seen.add(card.number);
    const area = player.locator(".karuta");
    const hidden = await area.innerHTML() + await area.ariaSnapshot();
    assert.doesNotMatch(hidden, /第\d+番|教材第\d+版|data-edition/);
    for (const c of cards) {
      assert.ok(!hidden.includes(c.author));
      for (const part of c.segments.slice(3)) assert.ok(!hidden.includes(part.text) && !hidden.includes(part.reading));
    }
    if (!i) {
      await input.fill("xyz");
      await input.press("Enter");
      await area.getByText("もう一度", { exact: true }).waitFor();
      await input.evaluate(el => el.setSelectionRange(1, 2));
      await button(area, "縦書き").click();
      assert.deepEqual(await input.evaluate(el => [el.selectionStart, el.selectionEnd]), [1, 2]);
      assert.equal(await area.locator(".karuta-prompt").evaluate(el => getComputedStyle(el).writingMode), "vertical-rl");
      assert.equal(await input.evaluate(el => getComputedStyle(el).writingMode), "horizontal-tb");
      await player.context().setOffline(true);
      await area.getByText(/再接続中/).waitFor();
      await player.context().setOffline(false);
      await area.getByText(/再接続中/).waitFor({ state: "hidden" });
      assert.ok(await input.inputValue() === "xyz");
      await button(area, "横書き").click();
    }
    const answer = new JapaneseTypingEngine(reading(card.segments.slice(3))).getDisplayState().remainingRomaji;
    await input.fill(answer);
    await button(area, "確定").click();
    await Promise.all(players.map(({ p }) => checkResult(p, card)));
  }
  const results = await Promise.all(players.map(async ({ p, before }) => {
    await p.getByText("第1席の勝ち", { exact: true }).waitFor();
    await p.locator('main a[href="/practice/hyakunin-isshu"]').waitFor();
    await button(p, "縦書き").click();
    for (const card of cards) await checkResult(p, card);
    const layout = await p.locator(".karuta").evaluate(el => {
      const score = el.querySelector("p .font-bold");
      return {
        scoresFit: score.getBoundingClientRect().height <= parseFloat(getComputedStyle(score).lineHeight) + 1,
        cardsFit: [...el.querySelectorAll(".karuta-result .classic-paper")].every(card => card.scrollWidth <= card.clientWidth),
      };
    });
    assert.deepEqual(layout, { scoresFit: true, cardsFit: true });
    assert.ok((await storage(p)) === before);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await p.evaluate(() => !window.pendingLosses.length && !window.badHeaders));
    const calls = await p.evaluate(() => window.calls);
    await p.waitForTimeout(1200);
    assert.equal(await p.evaluate(() => window.calls), calls);
    return p.locator(".karuta-result").allTextContents();
  }));
  assert.equal(results[0].length, 3);
  assert.ok(JSON.stringify(results[0]) === JSON.stringify(results[1]));
  assert.ok(!unexpected);
  console.log("Karuta: two Chrome contexts, recovery, three matching results, no progress changes");
} finally {
  await browser?.close();
  await worker.dispose();
}
