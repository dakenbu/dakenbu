// Disposable local tournament. Only synthetic names and selected UI panels
// are captured. Never persist invitation links, session data or raw frames.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { typeKeys } from "./exchange-browser.mjs";
import { button, checkWidth, competition, until } from "./tournament-match.mjs";

const stage = '[aria-label="固定題数リレーの打鍵画面"]';
const board = '[aria-label="固定題数リレーの速報"]';
const result = '[aria-label="固定題数リレーの結果"]';
const records = '[aria-label="固定題数リレーの区間記録"]';
const guide = ".live-stage .tracking-wider";

async function capture(locator, name) {
  if (!process.env.LIVE_SCREENSHOTS) return;
  await locator.evaluate(element => element.scrollIntoView({block:"center", behavior:"instant"}));
  await locator.screenshot({path: resolve(process.env.LIVE_SCREENSHOTS, name + ".png")});
}

async function prepare(client, fault) {
  const {page} = client;
  client.sent = [];
  client.receipts = [];
  client.echoes = 0;
  page.on("websocket", socket => {
    socket.on("framesent", ({payload}) => {
      const input = JSON.parse(payload);
      if (input.type === "fixed-echo") client.echoes++;
      if (["fixed-submit", "fixed-receipt", "fixed-start", "fixed-withdraw"].includes(input.type)) {
        client.sent.push(input);
      }
    });
    socket.on("framereceived", ({payload}) => {
      const output = JSON.parse(payload);
      if (output.type === "fixed-receipt") client.receipts.push(output.receipt);
      if (output.type === "fixed-missing") client.missing = true;
    });
  });
  await page.addInitScript(mode => {
    localStorage.setItem("dakenbu_sound_enabled", "false");
    if (!mode) return;
    let lost = false;
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        window.disconnectRunner = () => this.close();
        this.addEventListener("message", event => {
          if (mode === "receipt" && !lost && JSON.parse(event.data).type === "fixed-receipt") {
            lost = true;
            event.stopImmediatePropagation();
          }
        });
      }
      send(frame) {
        if (mode === "submission" && !lost && JSON.parse(frame).type === "fixed-submit") {
          lost = true;
          return;
        }
        super.send(frame);
      }
    };
  }, fault);
}

function watch(view, client, errors) {
  const race = view.fixedRelay;
  if (!race) return;
  const {me, watch, result} = race;
  if (view.role === "director" && me) errors.add("director got player data");
  if (me?.phase === "active" && watch) errors.add("own leg visible");
  if (me?.turn) {
    if (me.seat !== "here" || me.phase !== "active" || me.turn.words.length !== 2) errors.add("wrong keyboard");
    client.turn ??= me.turn;
  }
  if (result && view.phase !== "published") errors.add("unpublished ranking");
  if (watch && (watch.expiresAt > watch.issuedAt + 3000 || /"words"|"reading"|"logs"/.test(JSON.stringify(watch)))) {
    errors.add("unexpected watch data");
  }
}

async function typing(client, countdown = true) {
  const {page} = client;
  const screen = page.locator(stage);
  await screen.waitFor();
  assert.equal(await page.locator(board).count(), 0);
  if (countdown) {
    assert.equal(await screen.locator(".room-word, .tracking-wider").count(), 0);
    await page.keyboard.press("z");
  }
  await page.locator(guide).waitFor();
  assert.equal(await page.locator(guide + " span").first().textContent(), "");
  await until(() => client.sent.some(m => m.type === "fixed-start"), "start notice");
  assert.equal(await screen.locator(".room-word").textContent(), client.turn.words[0].display);
  assert.ok(client.echoes >= 3);
}

async function finish(client, {mistake, disconnect} = {}) {
  const {page, turn} = client;
  for (let i = 0; i < 2; i++) {
    const word = turn.words[i];
    const label = page.locator(stage + " .room-word");
    await until(async () => await label.textContent() === word.display, "prompt " + (i+1));
    const keys = await page.locator(guide).innerText();
    if (i === 1 && mistake) {
      await typeKeys(page, keys.length - 1);
      await page.keyboard.type(keys.at(-1) === "x" ? "q" : "x");
      assert.equal(await label.textContent(), word.display);
      assert.ok(!client.sent.some(m => m.type === "fixed-submit"));
      if (disconnect) {
        let resume;
        const restored = new Promise(resolve => { resume = resolve; });
        await page.route("**/api/tournaments/live", async route => {
          await restored;
          await route.continue();
        }, {times: 1});
        await page.evaluate(() => window.disconnectRunner());
        await page.getByText(/通信が切れています/).waitFor();
        await typeKeys(page, 1);
        await page.getByText(/まだ送信していません/).waitFor();
        assert.ok(!client.sent.some(m => m.type === "fixed-submit"));
        resume();
      } else await typeKeys(page, 1);
    } else await typeKeys(page, keys.length);
  }
  await page.locator(stage).waitFor({state:"detached"});
  await until(() => client.receipts.some(r => r.accepted), "confirmed submission");
  const sent = client.sent.filter(m => m.type === "fixed-submit");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].logs.length, 2);
  assert.equal(client.sent.filter(m => m.type === "fixed-start").length, 1);
  const receipt = client.receipts.find(r => r.accepted);
  assert.ok(receipt.id === sent[0].submission && receipt.correctionMs >= 0 && receipt.correctionMs <= 100);
  client.split = receipt.arrivedAt - turn.startsAt - receipt.correctionMs;
  assert.ok(client.split > 0);
}

async function run(mode) {
  const dual = mode === "dual", empty = mode === "void";
  console.log("Starting fixed relay", mode);
  await competition({
    mode: "relay", players: 4, dual, loginRequired: dual, outcome: empty ? "void" : "completed",
    prepare: client => prepare(client, dual ? (client.n === 1 ? "disconnect" : null)
      : empty ? null : [null, "receipt", "submission"][client.n] ?? null),
    async configure(page) {
      await page.getByLabel("固定題数（タイム）").check();
      await page.locator('select[name="teamSize"]').selectOption("2");
      await page.locator('select[name="wordsPerLeg"]').selectOption("2");
      await page.locator('[name="signupMinutes"]').fill("15");
      assert.match(await page.locator("form").innerText(), /1人2題・チーム計4題・最長2分3秒/);
      if (!dual && !empty) await capture(page.locator("form"), "settings");
    },
    async choose(page, i) {
      await page.getByText(/同じ区間のお題と順番は全チーム共通/).first().waitFor();
      await page.locator('select[name="team"]').selectOption(i % 2 ? "white" : "blue");
      await page.locator('select[name="leg"]').selectOption(i < 2 ? "1" : "2");
    },
    watch,
  }, async ({field, host, current}) => {
    const [blue, white, third, fourth] = field;
    await until(() => blue.turn && white.turn, "first pair");
    assert.equal(blue.turn.startsAt, white.turn.startsAt);
    assert.deepEqual(blue.turn.words, white.turn.words);
    assert.ok(!third.turn && !fourth.turn);
    assert.equal((await current()).config.wordsPerLeg, 2);
    if (empty) {
      await Promise.all([blue, white].map(c => button(c.page, "開始できないため棄権する").click()));
    } else {
      await Promise.all([typing(blue), typing(white)]);
      await checkWidth([host, ...field], "typing");
      await third.page.locator(board).waitFor();
      if (!dual) {
        await capture(blue.page.locator(stage), "typing-mobile");
        await capture(white.page.locator(stage), "typing");
        await capture(third.page.locator(board), "watch");
        await third.page.reload();
        await button(third.page, "この画面で準備する").click();
        await until(() => third.player.fixedRelay?.me?.ready, "renewed waiting seat");
      }
      assert.equal((await current()).result, null);
      await finish(blue, {mistake:true});
      await until(() => third.turn, "first independent handoff");
      assert.equal(white.player.fixedRelay.me.phase, "active");
      assert.ok(!fourth.turn);
      assert.ok(third.turn.startsAt >= blue.receipts[0].arrivedAt + 3000);
      const passBaton = async () => {
        await finish(white, {mistake:true, disconnect:dual});
        await until(() => fourth.turn, "second independent handoff");
        assert.ok(fourth.turn.startsAt >= white.receipts[0].arrivedAt + 3000);
        assert.deepEqual(third.turn.words, fourth.turn.words);
        if (dual) await button(fourth.page, "開始できないため棄権する").click();
        else await typing(fourth);
      };
      await Promise.all([typing(third), passBaton()]);
      if (dual) {
        await finish(third);
      } else {
        await Promise.all([finish(third), finish(fourth)]);
        const lookups = blue.sent.filter(m => m.type === "fixed-receipt");
        assert.ok(lookups.length && blue.receipts.length > 1 && lookups.every(m => m.submission === blue.receipts[0].id));
        assert.ok(white.missing);
        const steps = white.sent.filter(m => m.type !== "fixed-start");
        assert.deepEqual(steps.slice(0, 2).map(m => m.type), ["fixed-receipt", "fixed-submit"]);
        assert.equal(steps.filter(m => m.type === "fixed-submit").length, 1);
        assert.ok(steps.every(m => m.submission === steps[0].submission));
      }
    }
    await until(() => host.director.phase === "published" && field.every(c => c.player.phase === "published"), "standings");
    for (const c of new Set([host, ...field])) {
      await c.page.locator(result).first().waitFor();
      assert.equal(await c.page.locator(result).count(), 1);
      if (empty) {
        assert.match(await c.page.locator(result).innerText(), /試合不成立/);
        assert.equal(await c.page.locator(records).count(), 0);
      } else if (field.includes(c)) {
        assert.equal(c.player.result.players.length, 1);
        const own = c.player.result.players[0];
        assert.equal(own.name, "選手" + (field.indexOf(c) + 1));
        if (c.split) assert.equal(own.elapsedMs, c.split);
        assert.equal(await c.page.locator(records + " li").count(), 1);
      }
    }
    if (!empty && !dual) {
      assert.equal(await host.page.locator(records + " li").count(), 4);
      await capture(host.page.locator(result), "standings");
      await capture(host.page.locator(records), "splits");
    }
    return async saved => {
      if (empty) return assert.equal(saved, null);
      assert.equal(saved.mode, "fixed-relay");
      assert.equal(saved.players.length, 4);
      const blueTeam = saved.standings.find(s => s.team === "blue");
      assert.equal(blueTeam.timeMs, blue.split + 3000 + third.split);
      const whiteTeam = saved.standings.find(s => s.team === "white");
      if (dual) assert.deepEqual(whiteTeam, {team:"white", status:"dnf", leg:2, reason:"unable"});
      else assert.equal(whiteTeam.timeMs, white.split + 3000 + fourth.split);
      await until(async () => await host.page.locator(records + " li").count() === 4, "owner history after closure");
    };
  });
}

for (const mode of ["standard", "dual", "void"]) await run(mode);
