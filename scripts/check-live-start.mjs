import assert from "node:assert/strict";
import { checkStage, practiceToolsPosition, waitingGeometry } from "./typing-stage.mjs";

export function lobbyGeometry(pages) {
  return Promise.all(pages.map(page => waitingGeometry(page.getByRole("region", { name: "全体練習の開始待ち" }))));
}

export async function checkHostSignal(page, waiting) {
  const board = page.locator(".live-watch");
  await board.locator(".stage-cue .stage-notice").waitFor({ timeout: 4000 });
  await checkStage(board, waiting);
  await board.locator(".stage-cue .start-countdown").waitFor();
  await checkStage(board, waiting);
  await board.locator(".live-timer").waitFor();
  await checkStage(board, waiting);
}

// Read the opening only after play starts. Waiting on the guide itself would
// silently postpone a test of early keystrokes until they count against a player.
export async function checkLiveStart(pages, duringCountdown, waiting) {
  const boards = pages.map(page => page.getByRole("region", { name: "全体練習の打鍵画面" }));
  const tools = await Promise.all(boards.map(async (board, i) => {
    if (waiting) {
      // With a delayed start message a player may join during the count.
      await board.locator(".stage-notice, .start-countdown").waitFor({ timeout: 8000 });
      await checkStage(board, waiting[i]);
    }
    await board.locator(".start-countdown").waitFor({ timeout: 8000 });
    if (waiting) await checkStage(board, waiting[i]);
    assert.ok(await board.locator(".live-round-heading h2").evaluate(el => el.scrollWidth <= el.clientWidth));
    if (waiting) assert.ok(await board.locator(".live-round-heading").evaluate(el => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.top + 1));
    }), "全体練習の見出しが隠れています");
    assert.equal(await board.locator(".tracking-wider, .animate-caret").count(), 0);
    assert.doesNotMatch(await board.textContent(), /おはようございます|こんにちは|こんばんは|次　/);
    return practiceToolsPosition(board.locator(".stage-head"));
  }));
  await duringCountdown?.();
  const prompts = await Promise.all(boards.map(async (board, i) => {
    await board.getByText("打/秒").first().waitFor({ timeout: 8000 });
    assert.equal(await board.locator(".start-countdown").count(), 0);
    assert.deepEqual(await practiceToolsPosition(board.locator(".stage-head")), tools[i]);
    if (waiting) await checkStage(board, waiting[i]);
    if (waiting) assert.ok(await board.locator(".tracking-wider").evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight;
    }), "第1問のガイドが隠れています");
    const prompt = (await board.locator(".tracking-wider").innerText()).replace(/\s/g, "");
    assert.match(prompt, /^[a-z]+$/);
    return prompt;
  }));
  assert.equal(new Set(prompts).size, 1);
  return prompts;
}
