import assert from "node:assert/strict";
import { resolve } from "node:path";

export const button = (page, name) => page.getByRole("button", { name, exact: true });

export async function capture(page, name) {
  if (process.env.LIVE_SCREENSHOTS) {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await page.screenshot({ path: resolve(process.env.LIVE_SCREENSHOTS, name + ".png"), fullPage: true });
  }
}

export async function close(page) {
  await button(page, "一時ルームを終了").click();
  // The socket can announce closure before the HTTP headers arrive.
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/close") && r.request().method() === "POST"),
    page.getByRole("group", { name: "一時ルームを終了しますか？" })
      .getByRole("button", { name: "一時ルームを終了" }).click(),
  ]);
  assert.ok(response.ok());
  await page.getByText("この一時ルームは終了しました").waitFor();
}

// Worker and browsers run on this machine. A small spread between players
// alone would also pass if every screen showed the same prompt too early.
export function watchPrompts() {
  const seen = new WeakSet();
  new MutationObserver(() => {
    const stage = document.querySelector('.live-page [aria-label$="の打鍵画面"]');
    if (!stage || seen.has(stage) ||
        !stage.querySelector(".room-word, .prompt-reading, .tracking-wider, .animate-caret, .next-prompt")) return;
    seen.add(stage);
    window.firstPromptAt = Date.now();
  }).observe(document, { childList: true, subtree: true });
}

export async function checkStart(page, startsAt) {
  const shown = await page.evaluate(() => window.firstPromptAt);
  assert.ok(shown >= startsAt, "first prompt relative to start (ms): " + (shown - startsAt));
}

// Sample after the players have actually started typing.
export async function checkMatchClock(page, typing) {
  const clock = page.locator(".match-clock");
  if (typing) return assert.equal(await clock.count(), 0);
  const timer = page.locator('.match-clock[data-state="playing"]').getByRole("timer");
  await timer.waitFor();
  assert.equal(await clock.count(), 1);
  assert.match((await timer.innerText()).replace(/\s/g, ""), /^残り([1-9]|[1-5]\d|60)秒$/);
  assert.equal(await clock.locator(".score-bars").count(), 0);
}

export async function checkCupScores(sheet, round, rows) {
  await sheet.waitFor();
  const marks = new Map(rows.map(row => [row.name, row.score]));
  const expected = round.outcomes.flatMap((_, i) => {
    const names = round.slots.slice(i * 2, i * 2 + 2);
    const scores = names.map(name => marks.get(name));
    if (!scores.every(Number.isFinite)) return [];
    const gap = Math.abs(scores[0] - scores[1]);
    return [{ names, scores, heading: `第${i + 1}組` + (gap ? gap.toLocaleString("ja-JP") + "点差" : "同点") }];
  });
  const actual = await sheet.locator(".cup-scores > li").evaluateAll(groups => groups.map(group => {
    const axis = group.querySelector(".score-ticks");
    const { left, width } = axis.getBoundingClientRect();
    const limit = Number(axis.dataset.limit);
    const names = [], scores = [];
    for (const row of group.querySelectorAll(".score-row")) {
      names.push(row.querySelector("bdi").textContent);
      const value = Number(row.querySelector(".score-value strong").textContent.replaceAll(",", ""));
      scores.push(value);
      const fill = row.querySelector(".score-fill").getBoundingClientRect();
      if (!width || !limit || !fill.height || Math.abs(fill.left - left) > .5 ||
          Math.abs(fill.width - width * value / limit) > .5 || row.scrollWidth > row.clientWidth + 1) {
        throw new Error("cup score layout");
      }
    }
    return { names, scores, heading: group.querySelector("p").textContent };
  }));
  assert.deepEqual(actual, expected);
}

export async function checkCleared(page, names) {
  await page.getByText("この一時ルームは終了しました").waitFor();
  assert.equal(await page.locator("#live-results, .live-ranking, .relay-board, [data-fixed-relay], .cup-board, .series-board").count(), 0);
  // Return only a boolean. Even a failed test must not print credentials.
  assert.ok(await page.evaluate(players => {
    const stored = JSON.stringify([localStorage, sessionStorage]);
    return !/dakenbu_temporary|correctKeys|accuracy|exchangeResult|wordLogs/.test(stored) &&
      !players.some(name => stored.includes(name));
  }, names), "temporary participant data remained after closure");
}

// Follow the actual guide for each word in a shared round.
export async function typeKeys(page, count) {
  const guide = page.locator(".live-stage .tracking-wider");
  while (count > 0) {
    const next = await guide.evaluate(el => Array.from(el.children).slice(1)
      .map(span => span.textContent).join("").replaceAll("␣", " "));
    assert.ok(next.length > 0);
    const text = next.slice(0, count);
    await page.keyboard.type(text, { delay: 24 });
    count -= text.length;
  }
}

export async function checkWinningSide(root, winner) {
  const { sides, axis, limit, marks, unit } = await root.locator(".exchange-score").evaluate(score => {
    const box = el => {
      const { left, right, top, bottom, width, height } = el.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    const fits = (el, parent) => {
      const rect = box(el), bounds = box(parent), style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility === "visible" && style.opacity !== "0" &&
        rect.left >= bounds.left - .5 && rect.right <= bounds.right + .5 && el.scrollWidth <= el.clientWidth;
    };
    const ticks = score.querySelector(".score-ticks");
    const marks = [...ticks.children].filter(el => box(el).width).map(el => ({
      value: Number(el.dataset.mark.replaceAll(",", "")),
      x: box(el).left + (el === ticks.firstElementChild ? 0 : box(el).width / 2),
      fits: fits(el, ticks),
    }));
    const sides = [...score.querySelectorAll(":scope > [data-exchange-team]")].map(cell => {
      const name = cell.querySelector(".exchange-score-name"), badge = name.querySelector("span");
      const trophy = name.querySelector(".lucide-trophy");
      const value = cell.querySelector(".score-value"), digits = value.querySelector("strong");
      const track = cell.querySelector(".score-track"), fill = track.querySelector(".score-fill");
      const ink = getComputedStyle(badge), paint = getComputedStyle(fill);
      const rail = box(track);
      const clear = el => box(el).bottom <= rail.top || box(el).left >= rail.right || box(el).right <= rail.left;
      return {
        team: cell.dataset.exchangeTeam, winner: cell.dataset.winner, name: badge.innerText,
        paper: ink.backgroundColor, text: ink.color, edge: ink.borderTopColor,
        solid: paint.backgroundColor, pattern: paint.backgroundImage,
        trophies: cell.querySelectorAll("svg").length, trophy: !!trophy && fits(trophy, name),
        label: value.innerText, digits: digits.innerText, column: box(value), track: rail, fill: box(fill),
        fits: fits(cell, score) && fits(name, cell) && fits(badge, name) && fits(value, cell) && fits(track, cell) &&
          fits(digits, value) && digits.getClientRects().length === 1 && clear(name) && clear(value),
      };
    });
    const unit = score.parentElement.querySelector("p")?.textContent === "1対1の勝ち数" ? "勝" : "点";
    return { sides, axis: box(ticks), limit: Number(ticks.dataset.limit), marks, unit };
  });
  const near = (a, b) => assert.ok(Math.abs(a - b) < .5, `${a}px vs ${b}px`);
  assert.deepEqual(sides.map(s => s.team), ["blue", "white"]);
  assert.deepEqual(sides.map(s => s.name), ["青", "白"]);
  const [blue, white] = sides;
  assert.notEqual(blue.paper, white.paper);
  assert.equal(blue.text, white.paper);
  assert.equal(blue.solid, blue.paper);
  assert.equal(white.edge, white.text);
  assert.notEqual(white.paper, white.edge);
  assert.match(white.pattern, /repeating-linear-gradient/);
  assert.ok(sides[0].track.bottom <= sides[1].track.top && axis.width > 0 && limit > 0);
  assert.ok(marks.length >= 2 && marks[0].value === 0);
  for (const mark of marks) {
    assert.ok(mark.fits);
    near(mark.x, axis.left + axis.width * mark.value / limit);
  }
  for (const side of sides) {
    const won = side.team === winner;
    assert.equal(side.winner, String(won));
    assert.equal(side.trophies, Number(won));
    assert.equal(side.trophy, won);
    assert.ok(side.fits, JSON.stringify(side));
    const points = Number(side.digits.replaceAll(",", ""));
    assert.ok(Number.isSafeInteger(points) && points >= 0 && points <= limit);
    assert.equal(side.digits, points.toLocaleString("ja-JP"));
    assert.equal(side.label, points.toLocaleString("ja-JP") + unit);
    near(side.column.left, sides[0].column.left);
    near(side.column.right, sides[0].column.right);
    near(side.track.left, axis.left);
    near(side.track.right, axis.right);
    near(side.fill.left, axis.left);
    near(side.fill.top, side.track.top);
    near(side.fill.height, side.track.height);
    near(side.fill.width, axis.width * points / limit);
  }
}
