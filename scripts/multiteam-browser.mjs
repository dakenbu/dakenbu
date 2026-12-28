// Additional checks for the real-clock relay harness. Keep the reference data
// independent of the shared ranking code and the palette in the application.
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { capture } from "./exchange-browser.mjs";

export const fieldTeams = ["white", "blue", "red", "green", "orange", "purple", "aqua", "pink", "gold", "black"];
const names = [
  ["ゆうき", "みずき", "はるか", "そうた", "千夏", "かえで", "きい", "優", "かずき", "結衣"],
  ["りん", "つばさ", "ひなた", "太一", "なつ", "周", "歩", "みお", "朔", "葵"],
];
export const fieldName = (team, leg) => (names[leg - 1]?.[fieldTeams.indexOf(team)] ?? names[0][fieldTeams.indexOf(team)] + leg);

export function fieldKeys(count, leg) {
  // The four-team fixture produces joint winners after a change at anchor.
  if (count === 4) return leg % 2 ? [32, 31, 30, 28] : [27, 33, 34, 30];
  return Array.from({ length: count }, (_, i) => 22 + (7 * i + (leg === 1 ? 5 : 13)) % 23);
}

function ranking(teams, values, team) {
  return {
    rank: 1 + teams.filter(other => values[other] > values[team]).length,
    gap: Math.max(...teams.map(other => values[other])) - values[team],
  };
}

export function checkField({ relay }, teams) {
  const { board, notice } = relay.watch;
  const { multi, focus, values, phase } = board;
  assert.equal(relay.teamCount, teams.length);
  assert.deepEqual(Object.keys(relay.lineup), teams);
  assert.deepEqual(Object.keys(values).sort(), [...teams].sort());
  assert.equal(focus.output, "screen");
  if (relay.me) assert.equal(focus.team, relay.me.team);
  if (notice) {
    for (const key of ["focus", "pairs", "target", "base", "opponent", "gap", "name"]) assert.ok(!(key in notice), key);
    if (notice.leaders) assert.deepEqual(notice.leaders, multi.leaders);
  }
  const ranked = ["live", "confirmed", "final"].includes(phase);
  const eligible = phase === "final" ? teams.filter(team => !board.noRecord?.includes(team)) : teams;
  if (ranked) {
    for (const team of teams) {
      assert.deepEqual(multi.ranks[team], eligible.includes(team) ? ranking(eligible, values, team) : undefined);
    }
    assert.deepEqual(multi.leaders, eligible.filter(team => multi.ranks[team].rank === 1));
    assert.equal(focus.pairs.length, eligible.includes(focus.team) ? eligible.length - 1 : 0);
    assert.equal(!!focus.target, phase !== "final");
  } else {
    assert.ok(!multi.ranks && !multi.leaders && !focus.target);
    if (phase !== "stale") assert.equal(focus.pairs.length, 0);
  }
  assert.equal(new Set(focus.pairs.map(pair => pair.opponent)).size, focus.pairs.length);
  for (const { opponent, second, base, other, leader, gap } of focus.pairs) {
    assert.ok(eligible.includes(opponent) && opponent !== focus.team);
    for (const team of [opponent, focus.team]) {
      if (!multi.excluded[team]) assert.ok(second <= multi.seconds[team]);
    }
    assert.equal(Math.abs(base - other), gap);
    assert.equal(leader, base === other ? "draw" : base > other ? focus.team : opponent);
    if (ranked) {
      assert.equal(second, multi.excluded[opponent] && multi.excluded[focus.team] ? 0 : board.second);
      assert.equal(base, values[focus.team]);
      assert.equal(other, values[opponent]);
    }
  }
}

export async function checkFocus(host, watching, teams) {
  const { page } = host;
  const picker = page.locator("select[name=relayFocus]");
  assert.equal(await picker.inputValue(), "white");
  assert.deepEqual(await picker.locator("option").evaluateAll(opts => opts.map(el => el.value)), teams);
  await picker.selectOption("blue");
  await page.locator('.relay-comparisons[data-focus=blue] [data-opponent=red]').waitFor();
  await Promise.all(watching.map(async ({ team, page }) => {
    assert.equal(await page.locator("[name=relayFocus]").count(), 0);
    await page.locator('.relay-comparisons[data-focus=' + team + ']').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const field = await page.locator(".relay-field").evaluate(table => {
      const rows = Array.from(table.tBodies[0].rows);
      const headings = Array.from(table.tHead.rows[0].cells).slice(0, 4);
      return {
        order: rows.map(row => row.dataset.exchangeTeam),
        // In the narrow layout names move to the second line, but the
        // heading for each score still needs to line up with its column.
        aligned: headings.every((cell, i) => {
          const head = cell.getBoundingClientRect(), body = rows[0].cells[i].getBoundingClientRect();
          return Math.abs(head.left - body.left) < 2 && Math.abs(head.right - body.right) < 2;
        }),
        inks: rows.map(row => getComputedStyle(row.querySelector(".exchange-team")).backgroundColor),
      };
    });
    assert.deepEqual(field.order, teams);
    assert.equal(new Set(field.inks).size, teams.length);
    assert.ok(field.aligned, "relay scoreboard headings and scores must share columns");
  }));
  await capture(page, "focus");
}

export async function checkMultiResult(panel, teams, totals, eligible) {
  const winners = eligible.filter(t => ranking(eligible, totals, t).rank === 1);
  assert.deepEqual(await panel.locator(".relay-champions [data-exchange-team]").evaluateAll(
    cells => cells.map(c => c.dataset.exchangeTeam)), winners);
  assert.equal(await panel.locator(".relay-champions p").innerText(), winners.length > 1 ? "同時優勝" : "優勝");
  assert.equal(await panel.locator(".relay-target").count(), 0);
  const rows = await panel.locator(".relay-field tbody tr").evaluateAll(list => list.map(el => [
    el.dataset.exchangeTeam, el.querySelector(".relay-rank").textContent, el.querySelector(".relay-points").textContent,
    el.querySelector(".relay-first-gap").textContent,
  ]));
  assert.deepEqual(rows, teams.map(team => {
    if (!eligible.includes(team)) return [team, "—", "記録なし", "—"];
    const { rank, gap } = ranking(eligible, totals, team);
    return [team, rank + "位", totals[team].toLocaleString("ja-JP") + "点", gap ? gap.toLocaleString("ja-JP") + "点" : "—"];
  }));
}

// Lose one real upload, deliver its retry during the next leg, and hold a
// different runner's uploads until the deadline has passed. Their live points
// must never substitute for the missing record.
async function lateSubmissions(host, lineup) {
  const end = host.view.relay.firstStartsAt + 60_000;
  let attempts = 0, delivered = 0, delayed = 0;
  await lineup[0][0].page.route("**/scores", async route => {
    if (++attempts === 1) return route.abort();
    await wait(Math.max(0, end + 3450 - Date.now()));
    delivered ||= Date.now();
    await route.continue();
  });
  await lineup[0][2].page.route("**/scores", async route => {
    await wait(Math.max(0, end + 4010 - Date.now()));
    delayed ||= Date.now();
    await route.continue();
  });
  return {
    async checkHandoff() {
      assert.ok(attempts >= 2 && delivered >= end + 3000 && delivered < end + 4000);
      assert.ok(delayed >= end + 4000);
      assert.equal(host.view.relay.watch.results[0].status.red, "missing");
      assert.equal(host.view.relay.watch.results[0].status.white, "accepted");
      assert.equal(host.view.relay.watch.results[0].revealedAt, end + 5000);
      assert.ok(lineup[1].every(p => p.samples.includes(1)));
      console.log("Retry and late upload after handoff (ms):", delivered - end, delayed - end);
    },
    async finish() {
      assert.match(await host.page.locator(".relay-legs").textContent(), /未提出/);
    },
  };
}

// Drop only this spectator's application updates for five seconds.
// The room, the other pages and this page's heartbeat remain live.
export function delayViewer() {
  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args);
      this.addEventListener("message", event => {
        const board = JSON.parse(event.data).view?.relay?.watch?.board;
        if (board?.leg === 1 && board.phase === "live" && board.second >= 8 && board.second < 13) {
          event.stopImmediatePropagation();
        }
      });
    }
  };
}

// Let the room clock keep running. Only withhold one team's outgoing
// samples; never change the game clock, scores or on-wire payload.
async function delayGreen(page, start, recover) {
  await page.evaluate(({ start, recover }) => {
    const send = WebSocket.prototype.send;
    const resume = new Promise(resolve => { window.releaseGreen = resolve; });
    WebSocket.prototype.send = function (payload) {
      const msg = JSON.parse(payload);
      if (msg.type !== "relay-progress" || msg.second <= 30 || msg.second >= 39) return send.call(this, payload);
      if (msg.second < 35 || (!recover && msg.second > 35)) return;
      const forward = () => { if (this.readyState === WebSocket.OPEN) send.call(this, payload); };
      // Let the host check the paused scoreboard before the 36th sample
      // can restore it. Keep the actual room deadline running throughout.
      if (msg.second === 36) {
        resume.then(forward);
        return;
      }
      const due = start + 1000 * msg.second + 1450;
      setTimeout(forward, Math.max(0, due - Date.now()));
    };
  }, { start, recover });
}

async function checkBreak(host, runners, until, recover) {
  const board = () => host.view.relay.watch.board;
  const start = host.view.round.startsAt;
  const pair = () => board().focus.pairs.find(p => p.opponent === "red");
  await delayGreen(runners[3].page, start, recover);
  await until(() => board().phase === "stale", "missing pause at 33s", 40_000);
  const panel = host.page.locator(".relay-board");
  await panel.locator("h3", { hasText: "全体順位待ち" }).waitFor();
  assert.equal(await panel.locator(".relay-target").count(), 0);
  assert.ok((await panel.locator(".relay-rank, .relay-first-gap").allTextContents()).every(text => text === "—"));
  await until(() => pair()?.second === 35, "unaffected red and blue could not compare");
  assert.ok(!board().focus.pairs.some(p => p.opponent === "green"));
  await panel.locator('[data-opponent=red][data-second="35"]').waitFor();
  await capture(host.page, recover ? "stale" : "stale-anchor");
  await until(() => board().multi.seconds.green === 35, "delayed green row");
  await until(() => runners.slice(0, 3).every(p => p.samples.includes(37)), "37th samples");
  await wait(40);
  assert.equal(board().phase, "stale");
  assert.equal(board().multi.seconds.blue, 36);
  assert.equal(pair()?.second, 36);
  if (recover) {
    await runners[3].page.evaluate(() => window.releaseGreen());
    await until(() => board().phase === "live" && board().second === 36, "resumption without rollback");
    await capture(host.page, "recovered");
  } else {
    await until(() => pair()?.second >= 37, "did not release the waiting rows");
    assert.ok(Date.now() - start >= 37900);
    assert.equal(board().phase, "stale");
    await until(() => board().phase === "live", "no recovery on a later common second");
  }
  console.log("Green delayed after 30s:", recover ? "recovered at common second 36" : "released on timeout");
}

export async function fieldFaults(host, lineup, until) {
  if (lineup[0].length === 3) return lateSubmissions(host, lineup);
  const delayed = lineup[1][0].page;
  await delayed.locator('.relay-board[data-phase="stale"]').waitFor();
  assert.equal(host.view.relay.watch.board.phase, "live");
  assert.equal(await delayed.locator(".relay-target, [data-opponent][data-second]").count(), 0);
  assert.ok((await delayed.locator(".relay-rank, .relay-first-gap").allTextContents()).every(text => text === "—"));
  await delayed.locator('.relay-board[data-phase="live"]').waitFor();
  console.log("Verified timeout and recovery on a single spectator page.");
  await checkBreak(host, lineup[0], until, true);
  return {
    checkHandoff: () => checkBreak(host, lineup[1], until, false),
    async finish() {},
  };
}
