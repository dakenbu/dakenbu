import assert from "node:assert/strict";

// Focus mode can move the entire board. Keep the buttons anchored to its
// top right as the exit action appears and the question number changes.
export async function practiceToolsPosition(board, settingsLabel = "練習設定") {
  const { sound, settings, gap, top, right, soundRight } = await board.evaluate(el => {
    const frame = el.getBoundingClientRect();
    const audio = el.querySelector(".practice-tools button[aria-pressed]");
    const gear = el.querySelector('.practice-tools button[aria-haspopup="dialog"]');
    const a = audio.getBoundingClientRect(), g = gear.getBoundingClientRect();
    return {
      sound: audio.innerText, settings: gear.innerText, gap: g.left - a.right,
      top: Math.round(g.top - frame.top), right: Math.round(frame.right - g.right),
      soundRight: Math.round(frame.right - a.right),
    };
  });
  assert.match(sound, /打鍵音/);
  assert.equal(settings, settingsLabel);
  assert.ok(gap >= 4 && right >= 0 && right <= 34 && top >= -2 && top <= 34,
    `${board} 打鍵音との間隔 ${gap}px、右 ${right}px、上 ${top}px`);
  return { top, right, soundRight };
}

// Finish any navbar shrink/expand triggered by navigating to the start
// button. The measurements during the countdown itself never wait for it.
export async function waitingGeometry(board) {
  await board.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(document.getAnimations().filter(a => ["height", "min-height"].includes(a.transitionProperty)).map(a => a.finished));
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
