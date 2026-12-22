import assert from "node:assert/strict";

// Read the opening only after play starts. Waiting on the guide itself would
// silently postpone a test of early keystrokes until they count against a player.
export async function checkLiveStart(pages, duringCountdown) {
  const boards = pages.map(page => page.getByRole("region", { name: "全体練習の打鍵画面" }));
  await Promise.all(boards.map(async board => {
    await board.locator(".start-countdown").waitFor({ timeout: 8000 });
    assert.equal(await board.locator(".tracking-wider, .animate-caret").count(), 0);
    assert.doesNotMatch(await board.textContent(), /おはようございます|こんにちは|こんばんは|次　/);
  }));
  await duringCountdown?.();
  const prompts = await Promise.all(boards.map(async board => {
    await board.getByText("打/秒").first().waitFor({ timeout: 8000 });
    assert.equal(await board.locator(".start-countdown").count(), 0);
    const prompt = (await board.locator(".tracking-wider").innerText()).replace(/\s/g, "");
    assert.match(prompt, /^[a-z]+$/);
    return prompt;
  }));
  assert.equal(new Set(prompts).size, 1);
  return prompts;
}
