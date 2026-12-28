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

export async function checkCleared(page, names) {
  await page.getByText("この一時ルームは終了しました").waitFor();
  assert.equal(await page.locator("#live-results, .live-ranking, .relay-board, .cup-board, .series-board").count(), 0);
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
  const sides = await root.locator(".exchange-score > [data-exchange-team]").evaluateAll(cells => cells.map(cell => {
    const { width, top, bottom } = cell.getBoundingClientRect();
    return {
      team: cell.dataset.exchangeTeam, width, top, bottom,
      name: parseFloat(getComputedStyle(cell.querySelector(".exchange-score-name")).fontSize),
      value: parseFloat(getComputedStyle(cell.querySelector("strong")).fontSize),
      trophy: !!cell.querySelector("svg"),
      overflow: cell.scrollWidth > cell.clientWidth,
    };
  }));
  assert.deepEqual(sides.map(s => s.team), ["blue", "white"]);
  assert.ok(sides.every(s => !s.overflow && s.trophy === (s.team === winner)));
  const [won, lost] = winner === "blue" ? sides : [sides[1], sides[0]];
  assert.ok(won.width > lost.width && won.top < lost.top, JSON.stringify(sides));
  assert.equal(won.bottom, lost.bottom, JSON.stringify(sides));
  assert.ok(won.name > lost.name && won.value > lost.value, JSON.stringify(sides));
}
