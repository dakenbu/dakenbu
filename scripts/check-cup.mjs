// Run after npm run build. Everything (including all players and the database) is local.
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { matchBrowser } from "./live-browser.mjs";
import { button, capture, checkCleared, checkCupScores, checkMatchClock, checkStart, close, typeKeys, watchPrompts } from "./exchange-browser.mjs";
import { liveHeaderChecks, localWorker, migrateTestDatabase } from "./local-worker.mjs";

const size = Number(process.env.LIVE_PLAYERS ?? 4);
const rounds = Math.log2(size);
const scenario = process.env.LIVE_CUP_CASE ?? "normal";
const playingHost = process.env.LIVE_HOST_PLAYER === "1";
const ties = scenario === "ties";
const leave = scenario === "decline";
const byes = scenario === "byes";
assert.ok([4, 8, 16].includes(size));
assert.ok(scenario === "normal" || ties || leave || byes);
const names = ["ゆうき", "はるか", "そうた", "みずき", "かえで", "太一", "りん", "颯",
  "あおい", "千夏", "歩", "つばさ", "結衣", "優", "なつ", "葵"];
const mf = localWorker();
const checks = liveHeaderChecks();
const errors = [];
const chrome = process.env.LIVE_ENTRY_BROWSER !== "webkit";
const { origin } = await mf.ready;
const browser = await matchBrowser(origin, !chrome);
const second = process.env.LIVE_ENTRY_BROWSER === "mixed" ? await matchBrowser(origin, true) : null;
console.log(chrome ? "Chrome" : "WebKit", browser.version(), second ? "and WebKit " + second.version() : "",
  size, "players", playingHost ? "including host" : "plus director", scenario);
async function until(fn, message, delay = 12000) {
  const limit = Date.now() + delay;
  while (!fn()) {
    if (Date.now() >= limit) throw new Error(message);
    await wait(30);
  }
}

async function visit(path, { small = false, visitor = false, engine = browser } = {}) {
  const page = await engine.newPage({
    locale: "ja-JP", viewport: { width: small ? 390 : 1080, height: 870 },
    isMobile: small, hasTouch: small,
  });
  page.setDefaultTimeout(12000);
  await checks.watch(page);
  page.on("pageerror", err => errors.push(err.name));
  page.on("response", res => {
    if (res.url().includes("/api/live/") && res.status() >= 500) errors.push(res.status());
  });
  const client = { page, orders: new Map(), view: undefined, played: [], results: [] };
  page.on("websocket", socket => {
    socket.on("framesent", ({ payload }) => {
      if (JSON.parse(payload).type === "progress") errors.push("sent progress");
    });
    socket.on("framereceived", ({ payload }) => {
      const data = JSON.parse(payload);
      if (data.type === "total") errors.push("received progress");
      if (data.type === "order") client.orders.set(data.id, data.order);
      if (visitor && (data.type === "pack" || data.type === "order")) errors.push("visitor got pack");
      if (data.type !== "state") return;
      const { cup, round, result, owner, temporary } = client.view = data.view;
      if (visitor && (cup || result || round?.roster || round?.cup?.slots || temporary.hasHistory)) errors.push("visitor data");
      if (result && (data.now < result.revealedAt || Date.now() < result.revealedAt)) errors.push("early result frame");
      if (result && !owner && !result.participant) errors.push("unexpected personal scores");
      if (round?.kind === "game" && ("total" in round || "received" in round)) errors.push("partial scores");
      if (cup && (!owner && !cup.me || /"score"|"memberId"|"correctKeys"|"accuracy"/.test(JSON.stringify(cup)))) {
        errors.push("unfiltered draw");
      }
      if (cup?.notice && (cup.notice.output !== "common" || names.some(n => cup.notice.text.includes(n)) ||
          round?.kind === "game")) errors.push("inappropriate announcement");
    });
  });
  await page.addInitScript(watchPrompts);
  await page.addInitScript(() => {
    localStorage.setItem("dakenbu_sound_enabled", "false");
    const marks = window.cupMarks = { opened: [], published: {} };
    let last;
    new MutationObserver(() => {
      const root = document.querySelector(".live-page");
      if (!root) return;
      const now = performance.timeOrigin + performance.now();
      const stage = root.querySelector(".live-stage");
      const open = stage?.querySelector(".tracking-wider");
      if (stage?.querySelector(".start-countdown") &&
          (open || stage.querySelector(".room-word, .prompt-reading, .next-prompt, .animate-caret"))) marks.leak = true;
      if (open && last !== stage) {
        marks.opened.push(now);
        last = stage;
      }
      const count = root.querySelector("[data-cup-announced]")?.dataset.cupAnnounced;
      if (count) marks.published[count] ??= Date.now();
    }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-cup-announced"] });
  });
  await page.goto(origin + path);
  return client;
}

async function tournament() {
  const host = await visit("/live");
  const { page } = host;
  await button(page, "打鍵杯を開く").click();
  await page.locator('input[name="size"][value="' + size + '"]').check();
  await page.locator('[name="replySeconds"]').clear();
  await page.reload();
  assert.equal(await page.locator('[name="size"]:checked').inputValue(), String(size));
  assert.equal(await page.locator('[name="replySeconds"]').inputValue(), "");
  await page.locator('[name="replySeconds"]').fill("60");
  await capture(page, "settings");
  await button(page, "招待方法へ").click();
  await page.getByRole("radio", { name: "招待リンクだけ", exact: true }).check();
  await button(page, "打鍵杯を作る").click();
  await button(page, "自分も打つ").waitFor();
  const path = new URL(page.url()).pathname;
  assert.match(path, /^\/live\/[\w-]{22}$/);
  assert.equal(host.view.round.cup.size, size);
  const visitor = await visit(path, { small: true, visitor: true });
  await visitor.page.locator('[name="nickname"]').waitFor();
  await capture(visitor.page, "signup");
  const checkVisitor = async () => {
    await visitor.page.getByText(/このルームの参加受付は終了しました/).waitFor();
    assert.equal(visitor.view.round, null);
    assert.equal(await visitor.page.locator(".cup-board, .live-stage, [data-cup-score], .cup-scores, .match-clock").count(), 0);
    assert.ok(await visitor.page.getByRole("link", { name: "全体練習に戻る", exact: true }).isVisible());
  };
  const entrants = await Promise.all(names.slice(0, size).map(async (name, i) => {
    const c = i === 0 && playingHost ? host : await visit(path, {
      small: i === 1, engine: i === 1 && second ? second : browser,
    });
    c.name = name;
    if (c === host) await button(page, "自分も打つ").click();
    await c.page.locator('[name="nickname"]').fill(name);
    await button(c.page, "参加して待機").click();
    await button(c.page, "待機をやめる").waitFor();
    return c;
  }));
  const members = [...new Set([host, ...entrants])];
  const player = name => entrants.find(c => c.name === name);
  await until(() => host.view.round.readyCount === size, "incomplete roster");
  const start = button(page, "打鍵杯をスタート");
  const confirm = async () => {
    assert.equal(await start.isEnabled(), false);
    await Promise.all(members.map(c => button(c.page, "名簿を確認").click()));
    await until(() => host.view.round.canStart, "draw did not settle");
    await page.locator("[data-cup-pair]").first().waitFor();
    return host.view.round.cup.slots;
  };
  const first = await confirm();
  assert.deepEqual([...first].sort(), entrants.map(c => c.name).sort());
  if (size === 4) {
    const last = entrants.at(-1);
    await button(last.page, "待機をやめる").click();
    await button(last.page, "参加して待機").click();
    assert.deepEqual(await confirm(), first);
  }
  await capture(page, "draw");
  let slots = first;
  let previousOrder;
  const guests = entrants.filter(c => c !== host);
  for (let number = 1; number <= rounds; ++number) {
    const final = number === rounds;
    const id = host.view.round.id;
    if (number > 1) {
      const pending = slots.filter(Boolean);
      const withdrawals = new Set();
      if (number === 2 && leave) withdrawals.add(slots[1]);
      if (number === 2 && byes) slots.forEach((name, i) => { if (i % 2) withdrawals.add(name); });
      await Promise.all(pending.map(async name => {
        const { page } = player(name);
        if (withdrawals.has(name)) {
          if (leave) {
            await button(page, "次も参加する").click();
            await page.getByText("準備OK・開始待ち", { exact: true }).waitFor();
          }
          await button(page, "辞退する").click();
          await button(page, "辞退を確定").click();
        } else await button(page, "次も参加する").click();
      }));
      slots = slots.map(name => withdrawals.has(name) ? null : name);
      await until(() => host.view.round.canStart, "players could not return");
      await capture(page, "ready-" + number);
    }
    const playing = slots.filter((name, i) => name && slots[i ^ 1]).map(player);
    const resting = members.filter(c => !playing.includes(c));
    const command = number === 1 ? start : button(page, "第" + number + "回をスタート");
    const signalled = Date.now();
    await command.click();
    let end;
    if (playing.length) {
      await until(() => members.every(c => c.view.round?.kind === "game"), "start failed");
      await checkVisitor();
      assert.equal(host.view.round.count, playing.length);
      end = host.view.round.endsAt;
      for (const c of resting) assert.equal(c.view.round.participant, false);
      const prompts = await Promise.all(playing.map(async c => {
        const board = c.page.locator(".live-stage");
        const input = board.getByLabel("ローマ字入力", { exact: true });
        await board.locator(".start-countdown").waitFor();
        assert.equal(await board.getByRole("region", { name: "打鍵杯のお題" }).count(), 1);
        if (c === entrants[1]) {
          await input.tap({ timeout: 2200 });
          assert.ok(await input.evaluate(el => {
            window.keyboardBefore = el;
            return document.activeElement === el;
          }));
        }
        await board.locator(".tracking-wider").waitFor();
        await checkStart(c.page, host.view.round.startsAt);
        if (c === entrants[1]) assert.ok(await input.evaluate(el => window.keyboardBefore === el && document.activeElement === el));
        c.played.push(number);
        return board.locator(".tracking-wider").innerText();
      }));
      assert.equal(new Set(prompts).size, 1);
      const order = playing[0].orders.get(id);
      assert.ok(order?.length);
      assert.notDeepEqual(order, previousOrder);
      previousOrder = order;
      for (const c of playing) assert.deepEqual(c.orders.get(id), order);
      for (const c of resting) assert.ok(!c.orders.has(id));
      await Promise.all(members.map(c => checkMatchClock(c.page, playing.includes(c))));
      if (resting.length) await capture(resting[0].page, "watch-" + number);
      const opened = await Promise.all(playing.map(c => c.page.evaluate(() => window.cupMarks.opened.at(-1))));
      const spread = Math.max(...opened) - Math.min(...opened);
      assert.ok(spread <= 200, "start spread " + spread);
      const keys = new Map(playing.map(c => {
        const i = slots.indexOf(c.name);
        return [c.name, ties && i < 2 ? 30 : 32 + 2 * number - i];
      }));
      await Promise.all(playing.map(c => typeKeys(c.page, keys.get(c.name))));
      // A host checking the previous standings should see the next call to action.
      if (resting.includes(host)) await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      console.log("Round", number, "typing", playing.length, "start spread", spread.toFixed(1), "ms");
      await until(() => host.view.cup?.rounds.length === number, "no result", 71000);
      assert.deepEqual(host.view.result.rows.map(row => [row.name, row.score]).sort(),
        [...keys].map(([name, n]) => [name, n * 10]).sort());
      for (const c of playing) c.results.push(number);
    } else {
      await until(() => host.view.cup?.rounds.length === number, "byes did not advance", 2000);
      assert.ok(Date.now() - signalled < 2000);
      console.log("Round", number, "byes only, no countdown");
    }
    await Promise.all(members.map(c => c.page.locator('[data-cup-announced="' + number + '"]').waitFor()));
    await checkVisitor();
    const elapsed = await Promise.all(members.map(async c => {
      const timings = await c.page.evaluate(() => window.cupMarks);
      assert.ok(!timings.leak, "early question");
      assert.equal(timings.opened.length, c.played.length);
      assert.ok(await c.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      assert.ok(await c.page.locator(".cup-board h2").first().evaluate(el => {
        const box = el.getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight;
      }), "new round out of view");
      return timings.published[number] - (end ?? signalled);
    }));
    const latest = Math.max(...elapsed);
    const scheduled = end ? host.view.result.revealedAt - end : undefined;
    if (end) assert.ok(scheduled >= 2000 && Math.min(...elapsed) >= scheduled && latest <= 5000,
      "announcement time " + elapsed);
    const board = host.view.cup;
    const row = board.rounds.at(-1);
    assert.equal(row.number, number);
    assert.deepEqual(row.slots, slots);
    for (const c of members) {
      assert.deepEqual(c.view.cup.rounds, board.rounds);
      if (!c.view.owner && !playing.includes(c)) assert.notEqual(c.view.result?.number, number);
      const sheet = c.page.locator(`[data-cup-score="${number}"]`);
      if (c.view.result?.number === number) await checkCupScores(sheet, row, c.view.result.rows);
      else assert.equal(await sheet.count(), 0);
      assert.equal(await c.page.locator(".cup-board .score-bars").count(), 0);
    }
    const width = size / 2 ** (number - 1);
    const places = Array.from({ length: size }, () => []);
    const next = Array(size).fill(null);
    for (let i = 0; i < size; i += 2) {
      const [a, b] = slots.slice(i, i + 2);
      const out = row.outcomes[i / 2];
      const tied = ties && !i && !!a && !!b;
      if (!a && !b) assert.equal(out, "empty");
      else if (!a || !b) assert.equal(out, "bye");
      else if (tied && !final) assert.ok(out === "draw-left" || out === "draw-right");
      else assert.equal(out, tied ? "draw" : "left");
      if (final) {
        if (a || b) places[i].push(a ?? b);
        if (a && b) places[tied ? i : i + 1].push(b);
      } else {
        const start = Math.floor(i / width) * width;
        const k = start + (i - start) / 2;
        next[k] = out === "draw-right" ? b : a ?? b;
        next[k + width / 2] = !a ? null : out === "draw-right" ? a : b;
      }
    }
    if (final) {
      assert.deepEqual(board.ranks, places);
      assert.equal(await page.locator("[data-cup-rank]").count(), size);
    } else {
      assert.deepEqual(board.current.slots, next);
      slots = next;
    }
    await capture(page, final ? "final" : "round-" + number);
    await capture(entrants[1].page, final ? "final-small" : "round-" + number + "-small");
    console.log("Published", number, end ? "max after end" : "max after click", latest, "ms",
      end ? "after announcement " + (latest - scheduled) + " ms" : "byes", row.outcomes.join(" "));
  }
  const final = host.view.cup.ranks;
  await Promise.all(members.map(async c => {
    const sheet = c.page.waitForResponse(r => r.url().endsWith("/history"));
    await button(c.page, "各回の個人得点表").click();
    const { results } = await (await sheet).json();
    const allowed = c === host ? host.view.cup.rounds.filter(row =>
      row.outcomes.some(out => !["empty", "bye"].includes(out))).map(row => row.number) : c.results;
    assert.deepEqual(results.map(result => result.number), [...allowed].reverse());
    assert.equal(await c.page.locator("[data-cup-rank]").count(), size);
    if (c === entrants[1]) {
      const viewport = c.page.viewportSize();
      await c.page.setViewportSize({ ...viewport, width: 320 });
      const history = c.page.getByRole("region", { name: "打鍵杯の履歴" });
      await history.getByRole("button").filter({ hasText: /第1回/ }).click();
      const first = results.find(result => result.number === 1);
      await checkCupScores(history.locator('[data-cup-score="1"]'), c.view.cup.rounds[0], first.rows);
      assert.ok(await c.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await c.page.setViewportSize(viewport);
    }
  }));
  for (const number of Array.from({ length: rounds }, (_, i) => i + 1)) {
    await page.getByRole("group", { name: "対戦表の回を選ぶ" }).getByRole("button", { name: "第" + number + "回" }).click();
    assert.equal(await page.locator('[data-cup-round="' + number + '"]').count(), size / 2);
  }
  const reconnect = guests[0];
  await reconnect.page.reload();
  await reconnect.page.locator("[data-cup-rank]").first().waitFor();
  assert.deepEqual(reconnect.view.cup.ranks, final);
  assert.deepEqual(reconnect.view.cup.rounds, host.view.cup.rounds);
  await close(page);
  await Promise.all([...members, visitor].map(c => checkCleared(c.page, names.slice(0, size))));
  console.log("Completed", rounds, "rounds, checked each draw, personal score sheets, reconnection and closure.");
}

try {
  const db = await mf.getD1Database("DB");
  await migrateTestDatabase(db);
  await tournament();
  checks.verify("confirm", ...(leave || byes ? ["decline"] : []));
  for (const name of ["rooms", "room_members", "room_live_logins", "play_sessions", "scores", "notification_logs"]) {
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM " + name).first("n"), 0);
  }
  assert.deepEqual(errors, []);
} finally {
  await Promise.allSettled([browser.close(), second?.close(), mf.dispose()]);
}
