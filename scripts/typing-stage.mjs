import assert from "node:assert/strict";

// Finish any navbar shrink/expand triggered by navigating to the start
// button. The measurements during the countdown itself never wait for it.
export async function waitingGeometry(board) {
  await board.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(document.getAnimations().filter(a => a.transitionProperty === "height").map(a => a.finished));
  });
  return stageGeometry(board);
}

// Compare viewport coordinates, not offsets inside a moving parent. Use the
// visible title, number or Japanese text, not a fixed-height slot around it.
export async function stageGeometry(board) {
  return board.evaluate(el => {
    const cue = el.querySelector(".stage-title, .stage-notice, .start-countdown, .live-timer, .prompt-japanese, .room-word");
    const { x, y, width, height } = el.getBoundingClientRect();
    const rect = cue.getBoundingClientRect();
    return { x, y, width, height, centerX: rect.x + rect.width / 2, centerY: rect.y + rect.height / 2 };
  });
}

export async function checkStage(board, before) {
  const after = await stageGeometry(board);
  for (const [field, value] of Object.entries(before)) {
    assert.ok(Math.abs(after[field] - value) <= 1, `${board.page().viewportSize().width}px ${field}: ${value} → ${after[field]}`);
  }
}
