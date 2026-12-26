import assert from "node:assert/strict";
import { test } from "node:test";
import data from "../data/kana-training.json" with { type: "json" };
import { strokes } from "../src/shared/kana-training.ts";
import {
  course, tasks, storage, progress, checkStamps, button, board, task, saved, savedPass, active, correct, switchKana, visit, start,
  backFromTab, send, shot, nextVersion, leave, exitSummary, reading, nextQuestion, checkNext, checkExam, finish, painted,
  releaseVersion, checkTraffic,
} from "./kana-training-browser.mjs";

test("個人の仮入部。英字の設定、予告、Shift + 2、Tab、結果と切り替え", async t => {
  const page = await visit(t, { init: () => localStorage.setItem("dakenbu_training_layout", "us") });
  await button(page, "英字・ローマ字").waitFor();
  assert.ok(!page.requestsSeen.some(([, name]) => name.match(/\/Course-.*\.js$/)));
  const roman = await page.evaluate(() => localStorage.getItem("dakenbu_training_v2"));
  await switchKana(page);
  await shot(page, "list");
  assert.ok(await task(page, "jk-g5-middle").isDisabled());
  await button(page, "仮入部を始める").click();
  await active(page);
  assert.equal(await page.locator(".kana-reading").textContent(), "はま");
  assert.equal((await page.locator(".kana-next").textContent()).slice(-2), "まは");
  const noSwitch = async () => assert.equal(await button(page, "英字・ローマ字").count(), 0);
  await noSwitch();
  await shot(page, "trial");
  await send(page, [{ code: "Digit2", label: '"', shift: true }]);
  await page.getByText("ミス 1", { exact: true }).waitFor();
  await page.keyboard.press("f");
  assert.equal(await correct(page), 1);
  assert.equal(await board(page).evaluate(el => el.tabIndex), 0);
  await page.keyboard.press("Tab");
  await page.getByText("一時停止中").waitFor();
  await noSwitch();
  await page.keyboard.press("j");
  assert.equal(await correct(page), 1);
  await backFromTab(page);
  await button(page, "やり直す").focus();
  await page.getByText("一時停止中").waitFor();
  await board(page).click();
  await active(page);
  await send(page, strokes("ままは"));
  assert.equal(await correct(page), 4);
  assert.equal(await page.locator(".kana-next").textContent(), "");
  await send(page, strokes("はまはま"));
  await page.locator(".kana-score").waitFor();
  await noSwitch();
  await shot(page, "trial-result");
  await page.waitForFunction(k => !!JSON.parse(localStorage.getItem(k))?.completed["jk-trial"], storage);
  assert.deepEqual((await saved(page)).completed, { "jk-trial": { revision: 1, misses: 1 } });
  assert.equal((await saved(page)).resume, "jk-g5-middle");
  assert.equal(await page.evaluate(() => localStorage.getItem("dakenbu_training_layout")), "us");
  assert.equal(await page.evaluate(() => localStorage.getItem("dakenbu_training_v2")), roman);
  await button(page, "練習一覧へ").click();
  assert.equal(await page.locator(".kana-course h1:focus").count(), 1);
  assert.ok(await task(page, "jk-g5-middle").isEnabled());
  assert.ok(await task(page, "jk-g4-hg").isDisabled());
  await button(page, "英字・ローマ字").click();
  await switchKana(page);
  await button(page, "続きから練習する").click();
  await active(page);
  assert.equal(await page.locator(".kana-reading").textContent(), "しの");
  await page.keyboard.press("Escape");
  await page.locator(".kana-intro").waitFor();
  await page.reload();
  assert.equal(await button(page, "英字・ローマ字").getAttribute("aria-pressed"), "true");
  await switchKana(page);
  assert.ok(await task(page, "jk-g5-middle").isEnabled());
  await button(page, "続きから練習する").click();
  await active(page);
  assert.equal(await page.locator(".kana-reading").textContent(), "しの");
});

test("数字段の右端、半濁点と空白、JISの全49位置。小さい画面でも横にはみ出さない", async t => {
  const page = await visit(t, { initial: progress(10) });
  await switchKana(page);
  await start(page, "jk-g2-o-long");
  const lesson = tasks.find(l => l.id === "jk-g2-o-long");
  await send(page, strokes(lesson.words.slice(0, 4).map(w => w.reading).join("") + "れ"));
  const key = page.locator(".kana-keys .lit");
  assert.equal(await key.getAttribute("data-code"), "IntlYen");
  assert.equal(await page.locator(".kana-keys [data-code]").count(), 49);
  await shot(page, "yen");
  await page.keyboard.press("Escape");
  await start(page, "jk-g1-pa");
  await page.keyboard.press("f");
  await page.locator(".kana-part").waitFor();
  assert.equal(await key.getAttribute("data-code"), "BracketRight");
  await shot(page, "mark");
  await page.keyboard.press("Escape");
  await start(page, "jk-d4-unit");
  await page.getByText(/0と「わ」は同じ位置です/).waitFor();
  const zero = page.locator(".kana-keys [data-code=Digit0]");
  for (const label of ["0", "わ", "を"]) assert.ok((await zero.innerText()).includes(label));
  const practice = tasks.find(l => l.id === "jk-d4-unit");
  await send(page, strokes(practice.words.slice(0, 4).map(w => w.reading).join("") + "0"));
  assert.equal(await key.getAttribute("data-code"), "Space");
  await shot(page, "space");
  await page.keyboard.press("Space");
  assert.equal(await key.getAttribute("data-code"), "Digit0");
  await page.keyboard.press("Escape");
  await start(page, "jk-g1-soku");
  await page.keyboard.press("z");
  assert.equal(await key.getAttribute("data-code"), "KeyZ");
  assert.equal(await page.locator(".shift.right.held").count(), 1);
  assert.equal(await key.locator("[data-faint]").count(), 0);
  assert.equal(await page.locator('[data-code="Digit7"] .kana-shift[data-faint]').count(), 1);
  await shot(page, "shift");
  for (const [width, height] of [[1280, 720], [768, 740], [390, 844], [320, 650]]) {
    await page.setViewportSize({ width, height });
    await shot(page, "practice-" + width);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const box = await page.locator(".shift.right").boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width, JSON.stringify(box));
  }
  await page.keyboard.press("Shift+z");
  assert.equal(await correct(page), 2);
});

test("初めての人が打つ全47課題・全10試験で、次の予告、打数、下線と解放を検査", async t => {
  const page = await visit(t);
  await switchKana(page);
  const requests = page.requestsSeen.length;
  let total = 0;
  for (const [stage, group] of course.entries()) {
    for (const [index, item] of group.lessons.entries()) {
      const resume = page.locator("[data-entry=resume]");
      assert.equal(await resume.getAttribute("data-task"), item.id);
      if (index % 2 === 1) {
        await button(page, "続きから練習する").click();
        await active(page);
      } else await start(page, item.id);
      for (const [i, word] of item.words.entries()) {
        assert.equal(await reading(page), word.reading);
        if (word.display !== word.reading) assert.equal(await page.locator(".kana-display").textContent(), word.display.replaceAll(" ", "␣"));
        else assert.equal(await page.locator(".kana-display").count(), 0);
        checkNext(await nextQuestion(page), item.words[i + 1]);
        const bars = await page.locator(".kana-strokes > span").evaluateAll(els =>
          els.flatMap((el, i) => el.hasAttribute("data-pair") ? [i] : []));
        assert.deepEqual(bars, word.movement ?? []);
        if (word.reading === "ちちはきく") assert.deepEqual(bars, [2, 3]);
        await send(page, strokes(word.reading));
      }
      await page.locator(".kana-score").waitFor();
      assert.equal(await page.locator(".kana-score dd").first().textContent(), String(item.hits));
      total += item.hits;
      await exitSummary(page);
      const next = group.lessons[index + 1] ?? group.exam ?? course[1].lessons[0];
      await page.waitForFunction(([k, task]) => JSON.parse(localStorage.getItem(k))?.completed[task],
        [storage, item.id]);
      assert.equal((await saved(page)).resume, next.id);
      assert.equal(await resume.getAttribute("data-task"), next.id);
    }
    if (!group.exam) continue;
    const exam = group.exam;
    const preview = page.locator("#kana-stage-" + stage);
    if (stage > 5) await button(page, "キーの位置を確かめる").click();
    await button(preview, "第1問を見る").click();
    assert.equal(await preview.locator(".kana-keys,.kana-home,.kana-strokes,.kana-hint").count(), 0);
    if (stage > 5) {
      assert.equal(await page.locator(".kana-keys,.kana-home,.kana-check,.kana-hint,.kana-strokes").count(), 0);
      assert.doesNotMatch(await page.locator(".kana-course").ariaSnapshot(), /キーの位置|人差し指|小指|を押し|Space/);
      await button(page, "練習設定").click();
      assert.equal(await page.getByRole("switch", { name: "キーと指のガイド" }).count(), 0);
      await button(page, "設定を閉じる").click();
      if (stage === 9) await shot(page, "preview");
    }
    await button(preview, "予告を閉じる").click();
    assert.ok(await button(preview, "第1問を見る").evaluate(el => el === document.activeElement));
    await button(preview, "第1問を見る").click();
    const shown = await preview.locator("p.text-lg").textContent();
    await button(preview, "この順で受ける").click();
    await active(page);
    assert.equal(await reading(page), shown.replaceAll("␣", " "));
    if (stage > 5) {
      assert.equal(await page.locator(".kana-keys, .kana-strokes, .kana-hint").count(), 0);
      await button(page, "練習設定").click();
      assert.equal(await page.getByRole("switch", { name: "キーと指のガイド" }).count(), 0);
      await button(page, "設定を閉じる").click();
      await board(page).focus();
      await active(page);
    }
    checkExam(stage, await finish(page, stage > 5 ? 6 : 8, 0, stage));
    await page.getByText(stage > 5 ? /合格ライン.*ガイドなし$/ : /合格ライン.*ガイドあり$/).waitFor();
    assert.equal(await page.locator(".kana-score dd").first().textContent(), String(exam.hits));
    total += exam.hits;
    await page.getByRole("heading", { name: "合格", exact: true }).waitFor();
    assert.equal(await page.getByText("五段合格　コース完了", { exact: true }).count(), stage === 10 ? 1 : 0);
    await exitSummary(page);
  }
  assert.equal(total, 2598);
  await page.getByRole("heading", { name: "五段合格　コース完了" }).waitFor();
  const p = await savedPass(page, "jk-d5-exam", 1);
  assert.equal(Object.keys(p.completed).length, 47);
  assert.equal(Object.keys(p.exams).length, 10);
  assert.equal(p.resume, null);
  assert.equal(p.guide, true);
  assert.deepEqual(p.exams["jk-d5-exam"], ["solo"]);
  await checkTraffic(page, requests);
});

test("5級の39打で中断しても合格は付かず、40打目で1回だけ合格を保存する", async t => {
  const page = await visit(t, { initial: progress(1), init: () => {
    const write = Storage.prototype.setItem;
    window.passWrites = 0;
    Storage.prototype.setItem = function (key, value) {
      if (key === "dakenbu_training_jis_kana_v1" && JSON.parse(value).exams["jk-g5-exam"]) window.passWrites++;
      return write.call(this, key, value);
    };
  } });
  await switchKana(page);
  for (const complete of [false, true]) {
    await start(page, "jk-g5-exam");
    for (let i = 0; i < 7; i++) await send(page, strokes(await reading(page)));
    const last = strokes(await reading(page));
    await send(page, last.slice(0, -1));
    assert.equal(await correct(page), 39);
    await page.evaluate(k => navigator.locks.request(k, () => {}), storage);
    assert.deepEqual((await saved(page)).exams, {});
    assert.equal(await page.evaluate(() => window.passWrites), 0);
    if (!complete) {
      await leave(page);
      const peer = await visit(t, { context: page.context() });
      await switchKana(peer);
      assert.ok(await task(peer, "jk-g4-hg").isDisabled());
      await peer.close();
      await page.bringToFront();
      continue;
    }
    assert.deepEqual(await board(page).evaluate((el, stroke) =>
      [[stroke.code, stroke.label], ["KeyF", "f"], ["Escape", "Escape"]].map(([code, key]) =>
        el.dispatchEvent(new KeyboardEvent("keydown", { code, key, bubbles: true, cancelable: true }))), last.at(-1)),
      [false, true, true]);
    await page.getByRole("heading", { name: "合格", exact: true }).waitFor();
    await savedPass(page, "jk-g5-exam", 1);
    await page.evaluate(k => navigator.locks.request(k, () => {}), storage);
    assert.equal(await page.evaluate(() => window.passWrites), 1);
    assert.deepEqual((await page.locator(".kana-score dd").allTextContents()).slice(0, 2), ["40", "0"]);
  }
});

test("同じ開始はまとめ、別のボタンへのフォーカス移動だけで取り消す", async t => {
  const page = await visit(t, { initial: progress(4) });
  await switchKana(page);
  const gate = await nextVersion(page);
  const count = () => page.evaluate(() => window.versionRequests.length);
  const before = await count();
  const exam = task(page, "jk-g2-exam");
  await exam.click();
  const held = await gate.intercepted;
  await exam.evaluate(el => { el.click(); el.click(); });
  assert.equal(await count(), before + 1);
  const other = task(page, "jk-trial");
  await other.focus();
  await releaseVersion(page, held);
  assert.ok(await other.evaluate(el => el === document.activeElement));
  assert.equal(await board(page).count(), 0);
  assert.deepEqual(await saved(page), progress(4));
  await start(page, "jk-g2-exam");
  checkExam(4, await finish(page, 8), 0);
});

test("全10試験で合格できるミス数の上限、その1打上、合格印、解放の境界を照合する", async t => {
  const page = await visit(t, { initial: progress(1, { guide: false }) });
  await switchKana(page);
  await page.evaluate(() => { Math.random = () => .999; }); // Force a first-word collision in each fixed bank.
  const limits = [
    [40, 90, 4], [40, 93, 3], [40, 93, 3], [40, 95, 2], [40, 95, 2],
    [62, 95, 3], [68, 96, 2], [77, 97, 2], [70, 97.5, 1], [79, 98, 1],
  ];
  for (const [i, [hits, line, allowed]] of limits.entries()) {
    const exam = course[i + 1].exam;
    let previous;
    for (const misses of [allowed + 1, allowed]) {
      const ok = misses === allowed;
      await start(page, exam.id);
      const key = strokes(await reading(page))[0];
      await send(page, Array(misses).fill({ ...key, shift: !key.shift }));
      assert.equal(await correct(page), 0);
      assert.equal(await page.locator("#kana-state").textContent(), "ミス " + misses + "回。今の文字から続けてください。");
      assert.equal(await page.locator(".kana-keys,.kana-hint,.kana-strokes").count(), 0);
      assert.doesNotMatch(await board(page).getAttribute("aria-describedby"), /\bkana-hint\b/);
      const words = await finish(page, i < 5 ? 8 : 6, 0, i + 1);
      checkExam(i + 1, words, Number(ok));
      if (previous) {
        assert.notDeepEqual(words, previous);
        if (i >= 4) assert.notEqual(words[0], previous[0]);
      }
      previous = words;
      await page.getByRole("heading", { name: ok ? "合格" : "不合格", exact: true }).waitFor();
      await page.getByText("合格ライン　正確率 " + line + "% 以上").waitFor();
      const dd = await page.locator(".kana-score dd").allTextContents();
      assert.deepEqual(dd, [String(hits), String(misses), (100 * hits / (hits + misses)).toFixed(1) + "%"]);
      await exitSummary(page);
      await page.evaluate(k => navigator.locks.request(k, () => {}), storage);
      await page.waitForFunction(([key, n]) => Object.keys(JSON.parse(localStorage.getItem(key)).exams).length === n,
        [storage, i + Number(ok)]);
      const p = await saved(page);
      assert.deepEqual(Object.keys(p.completed), ["jk-trial"]);
      assert.deepEqual(p.exams[exam.id], ok ? ["solo"] : undefined);
      await checkStamps(page, i + 1, ok ? ["なし"] : []);
      if (i < 9) assert.equal(await task(page, course[i + 2].exam.id).isEnabled(), ok);
    }
  }
  await page.getByRole("heading", { name: "五段合格　コース完了", exact: true }).waitFor();
});

test("がっこう。かの後で半濁点を誤ってもカーソルを送らず、濁点で進む", async t => {
  const page = await visit(t, { initial: progress(5), init: () => { Math.random = () => .999; } });
  await switchKana(page);
  await start(page, "jk-g1-exam");
  assert.equal(await reading(page), "がっこう");
  const check = async (hit, miss, index, code, hint, wrong = null) => {
    assert.equal(await correct(page), hit);
    await page.getByText("ミス " + miss, { exact: true }).waitFor();
    assert.equal(await page.locator(".kana-reading .text-pine").textContent(), "がっこう".slice(0, index));
    assert.equal(await page.locator(".kana-keys .lit").getAttribute("data-code"), code);
    const errors = await page.locator(".kana-keys .missed").evaluateAll(els => els.map(e => e.dataset.code));
    assert.deepEqual(errors, wrong ? [wrong] : []);
    assert.match(await page.locator("#kana-hint").textContent(), hint);
    assert.match(await board(page).getAttribute("aria-describedby"), /\bkana-hint\b/);
  };
  await check(0, 0, 0, "KeyT", /か.*左手の人差し指.*T/);
  await page.keyboard.press("t");
  await check(1, 0, 0, "BracketLeft", /濁点.*右手の小指/);
  await page.keyboard.press("]");
  await check(1, 1, 0, "BracketLeft", /押した位置は ゜.*「濁点」/, "BracketRight");
  assert.equal(await page.locator(".kana-part").textContent(), "1/2打");
  await page.keyboard.press("[");
  await check(2, 1, 1, "KeyZ", /右手の小指で Shift.*左手の小指.*Z/);
  assert.equal(await page.locator(".shift.right.held").count(), 1);
  for (const key of ["Shift+z", "b", "4"]) await page.keyboard.press(key);
  assert.equal(await correct(page), 5);
  assert.equal(await reading(page), "えんぴつ");
  await page.keyboard.press("Shift+5");
  await page.getByText(/Shift を離してください/).waitFor();
  await page.keyboard.press("5");
  await page.getByText(/Shift を離してください/).waitFor({ state: "hidden" });
});

test("参考速度は初打を除いた正打を数え、初打ミス・経過0でも式どおりに表示する", async t => {
  const page = await visit(t, { initial: progress(5, { guide: false }) });
  await switchKana(page);
  for (const [miss, seconds, expected] of [[false, 10, "3.90 打／秒"], [true, 10, "4.00 打／秒"], [false, 0, "参考値なし"]]) {
    await start(page, "jk-g1-exam");
    for (let i = 0; i < 8; i++) {
      const keys = strokes(await reading(page));
      if (!i && miss) keys.unshift({ ...keys[0], shift: !keys[0].shift });
      await board(page).evaluate((el, { keys, i, seconds }) => {
        if (!i) window.originMs = performance.now();
        // Separate the first attempt, the first correct key after a miss,
        // the start of the last question and the final correct key.
        const original = performance.now;
        try {
          for (const [j, { code, shift, label }] of keys.entries()) {
            const step = !i && !j ? 0 : i === 7 && j + 1 === keys.length ? 10 : i + 1;
            const offset = step * seconds * 100;
            performance.now = () => window.originMs + offset;
            const event = new KeyboardEvent("keydown", { code, key: label, shiftKey: shift, cancelable: true, bubbles: true });
            Object.defineProperty(event, "timeStamp", { value: window.originMs + offset / 2 });
            el.dispatchEvent(event);
          }
        } finally { performance.now = original; }
      }, { keys, i, seconds });
    }
    await page.getByText("参考速度　" + expected, { exact: true }).waitFor();
    assert.equal((await page.locator(".kana-score dd").allTextContents())[1], miss ? "1" : "0");
    await exitSummary(page);
  }
});

test("キーの確認は単独の濁点を含む13位置。Shift違い・IME・未対応位置は未確認", async t => {
  const page = await visit(t);
  await switchKana(page);
  await button(page, "キーの位置を確かめる").click();
  const check = page.locator(".kana-check");
  await check.getByText(/キーボード設定で配列/).waitFor();
  const choices = check.locator("button[aria-pressed]");
  assert.equal(await choices.count(), 13);
  await page.keyboard.press("Shift+f");
  await page.keyboard.press("g");
  assert.equal(await check.locator(".missed").count(), 1);
  await page.keyboard.press("Enter");
  await check.locator(".kana-board").evaluate(el => el.dispatchEvent(new KeyboardEvent("keydown",
    { code: "KeyF", key: "f", isComposing: true, bubbles: true })));
  assert.match(await check.getByRole("status").textContent(), /未確認/);
  assert.equal(await check.locator(".missed").count(), 0);
  await page.keyboard.press("f");
  assert.equal(await choices.locator("span").count(), 1);
  await check.locator(".kana-board").evaluate(el => {
    const event = new KeyboardEvent("keydown", { code: "KeyF", key: "f", isComposing: true });
    Object.defineProperty(event, "timeStamp", { value: 0 });
    el.dispatchEvent(event);
  });
  assert.equal(await choices.locator("span").count(), 1);
  for (const [code, key] of [["", ""], ["Unidentified", "Unidentified"], ["Unidentified", "e\u0301"], ["KeyF", "Dead"],
    ["IntlBackslash", ""], ["IntlBackslash", "Unidentified"], ["IntlBackslash", "<"], ["", "𠮷"], ["Unidentified", "𠮷"]]) {
    assert.ok(await check.locator(".kana-board").evaluate((el, [code, key]) => el.dispatchEvent(
      new KeyboardEvent("keydown", { code, key, cancelable: true })), [code, key]));
    assert.equal(await choices.locator("span").count(), 0);
    await check.getByText(/キーボード設定で配列/).waitFor();
    await page.keyboard.press("f");
    assert.equal(await choices.locator("span").count(), 1);
  }
  await page.keyboard.press("Numpad0");
  assert.equal(await choices.locator("span").count(), 0);
  await page.keyboard.press("f");
  const target = check.locator(".kana-board");
  await target.evaluate(el => el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
  await check.getByText(/変換中です/).waitFor();
  await target.evaluate(el => el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
  await check.getByText(/変換中です/).waitFor({ state: "hidden" });
  // Losing the input connection need not end the composition.
  for (const end of [false, true]) {
    await target.evaluate(async (el, end) => {
      el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      document.body.append(dialog);
      await new Promise(requestAnimationFrame);
      if (end) el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      dialog.remove();
      await new Promise(requestAnimationFrame);
    }, end);
    await page.keyboard.press("f");
    assert.equal(await choices.locator("span").count(), Number(end));
    if (!end) {
      assert.match(await check.getByRole("status").textContent(), /未確認.*変換中/);
      await target.evaluate(el => el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
    }
  }
  await page.keyboard.press("Shift+f");
  // A dialog can become visible without the board first losing focus.
  await target.evaluate(async el => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.textContent = "確認中";
    document.body.append(dialog);
    await new Promise(requestAnimationFrame);
    const key = () => new KeyboardEvent("keydown", { code: "KeyF", key: "f" });
    el.dispatchEvent(key());
    const old = key();
    await new Promise(requestAnimationFrame);
    dialog.remove();
    await new Promise(requestAnimationFrame);
    el.dispatchEvent(old);
  });
  assert.equal(await choices.locator("span").count(), 0);
  await page.keyboard.press("f");
  assert.equal(await choices.locator("span").count(), 1);
  await page.keyboard.press("Shift+f");
  await target.evaluate(el => {
    el.blur();
    const event = new KeyboardEvent("keydown", { code: "KeyF", key: "f", bubbles: true });
    Object.defineProperty(event, "timeStamp", { value: performance.now() - 1 });
    el.focus();
    el.dispatchEvent(event);
  });
  assert.equal(await choices.locator("span").count(), 0);
  await page.keyboard.press("f");
  assert.equal(await choices.locator("span").count(), 1);
  await page.keyboard.press("Shift+f");
  assert.equal(await choices.locator("span").count(), 0);
  await shot(page, "key-check");
  const keys = [...strokes("はまほへーろむ"), strokes("が")[1], strokes("ぱ")[1], ...strokes("を、。 ")];
  for (const [i, stroke] of keys.entries()) {
    await choices.nth(i).click();
    await check.locator(".kana-board").evaluate((el, { code, shift }) => {
      el.dispatchEvent(new KeyboardEvent("keydown", { code, shiftKey: shift, bubbles: true }));
    }, stroke);
    await check.getByText("確認できました", { exact: true }).waitFor();
  }
  assert.equal(await choices.locator("span").count(), 13);
  assert.equal(await saved(page), null);
  await button(page, "キーの確認を閉じる").focus();
  await page.keyboard.press("Enter");
  const opener = button(page, "キーの位置を確かめる");
  assert.equal(await opener.getAttribute("aria-expanded"), "false");
  assert.ok(await opener.evaluate(el => document.activeElement === el));
  await start(page, "jk-trial");
  await send(page, strokes("はま"));
  assert.equal(await correct(page), 2);
});

test("練習設定を閉じると開いたボタンに戻り、盤に戻るまでは採点しない", async t => {
  const page = await visit(t);
  await switchKana(page);
  await start(page, "jk-trial");
  const opener = button(page, "練習設定");
  for (const method of ["Escape", "完了", "設定を閉じる", "背景"]) {
    await opener.click();
    await page.locator("dialog[open]").waitFor();
    if (method === "Escape") await page.keyboard.down("Escape");
    else if (method === "背景") await page.mouse.click(2, 2);
    else await button(page, method).click();
    await page.locator("dialog[open]").waitFor({ state: "detached" });
    if (method === "Escape") await page.keyboard.down("Escape");
    assert.ok(await opener.evaluate(el => document.activeElement === el), method);
    await page.keyboard.press("f");
    assert.equal(await correct(page), 0);
    await page.getByText("一時停止中").waitFor();
    await board(page).focus();
    await active(page);
    if (method === "Escape") {
      await page.keyboard.down("Escape");
      await page.keyboard.up("Escape");
      assert.equal(await correct(page), 0);
    }
  }
});

async function guideSettings(page, toggles) {
  await button(page, "練習設定").click();
  const contents = () => board(page).evaluate(el => ({
    describedBy: el.getAttribute("aria-describedby"),
    hint: el.querySelector("#kana-hint")?.textContent,
    steps: el.querySelector(".kana-strokes")?.textContent,
    keys: el.querySelectorAll(".kana-keys").length,
    spoken: [...el.querySelectorAll(".sr-only, [aria-label], [aria-live]")].map(n => [n.textContent, n.getAttribute("aria-label")]),
  }));
  const before = await contents();
  for (let i = 0; i < toggles; i++) {
    await page.getByRole("switch", { name: "キーと指のガイド" }).click();
    assert.deepEqual(await contents(), before);
  }
  await page.keyboard.press("Escape");
  await page.locator("dialog[open]").waitFor({ state: "detached" });
  await board(page).focus();
  await active(page);
}

test("合格印のない級で途中だけガイドを表示し、再開後に隠しても付くのはガイドありの印だけ", async t => {
  const page = await visit(t, { initial: progress(1, { guide: false }) });
  await switchKana(page);
  await start(page, "jk-g5-exam");
  await send(page, strokes(await reading(page)));
  await guideSettings(page, 1);
  await page.locator(".kana-keys").waitFor();
  await page.keyboard.press("Tab");
  await backFromTab(page);
  await guideSettings(page, 1);
  assert.equal(await page.locator(".kana-keys").count(), 0);
  await finish(page, 8, 1);
  await page.getByText(/合格ライン.*ガイドあり$/).waitFor();
  await exitSummary(page);
  assert.deepEqual((await savedPass(page, "jk-g5-exam", 1)).exams["jk-g5-exam"], ["guided"]);
  await checkStamps(page, 1, ["あり"]);
});

test("ガイドなしの級。閉じる前の変更を使わず、途中で提示した回だけガイドあり", async t => {
  const page = await visit(t, { initial: progress(1, { guide: false }) });
  await switchKana(page);
  await start(page, "jk-g5-exam");
  await guideSettings(page, 2);
  assert.equal(await page.locator(".kana-keys,.kana-strokes,.kana-hint").count(), 0);
  const previous = await finish(page, 8);
  await page.getByText(/合格ライン.*ガイドなし$/).waitFor();
  await button(page, "もう一度受ける").click();
  await active(page);
  assert.deepEqual((await savedPass(page, "jk-g5-exam", 1)).exams["jk-g5-exam"], ["solo"]);
  await guideSettings(page, 1);
  assert.equal(await page.locator(".kana-keys").count(), 1);
  await guideSettings(page, 1);
  assert.equal(await page.locator(".kana-keys").count(), 0);
  const next = await finish(page, 8);
  await page.getByText(/合格ライン.*ガイドあり$/).waitFor();
  assert.notDeepEqual(previous, next);
  await exitSummary(page);
  const p = await savedPass(page, "jk-g5-exam", 2);
  assert.deepEqual(new Set(p.exams["jk-g5-exam"]), new Set(["solo", "guided"]));
  await checkStamps(page, 1, ["なし", "あり"]);
  await start(page, "jk-g5-exam");
  await send(page, strokes("ををををを"));
  await finish(page, 8);
  await page.getByRole("heading", { name: "不合格", exact: true }).waitFor();
  await exitSummary(page);
  assert.equal(await page.locator('[data-entry="resume"]').getAttribute("data-task"), "jk-g4-hg");
  await page.reload();
  await switchKana(page);
  await checkStamps(page, 1, ["なし", "あり"]);
  assert.ok(await task(page, "jk-g4-hg").isEnabled());
  const after = await saved(page);
  assert.equal(after.resume, "jk-g4-hg");
  assert.deepEqual(after.completed, p.completed);
  assert.deepEqual(after.exams, p.exams);
  assert.deepEqual(Object.keys(after.completed), ["jk-trial"]);
  assert.equal(await page.locator('[data-entry="resume"]').getAttribute("data-task"), after.resume);
});

test("不合格の最初のミスから、指定の復習ボタンで正しい課題を開く。完了後も試験から再開", async t => {
  for (const [stage, char, label, id, first] of [
    [2, "し", "中指「し」「の」", "jk-g5-middle", "しの"],
    [2, "と", "薬指「と」「り」", "jk-g5-ring", "とり"],
    [3, "る", "「ら」と「る」", "jk-g3-operiod", "りらりらり"],
    [5, "ー", "「お」と「ー」", "jk-g2-o-long", "まおまおま"],
    [5, "わ", "「よ」と「わ」", "jk-g2-yowa", "りよりより"],
    [5, "を", "助詞の「を」", "jk-g1-particle", "わをわ"],
    [9, ".", "回数と小数", "jk-d4-point", "76767"],
    [9, " ", "時間と単位", "jk-d4-unit", "45454"],
  ]) {
    const page = await visit(t, { initial: progress(stage) });
    const exam = course[stage].exam.id;
    await switchKana(page);
    await start(page, exam);
    let at;
    for (let i = 0; i < (stage === 9 ? 6 : 8); i++) {
      const word = await reading(page);
      const index = word.indexOf(char);
      if (!at && index >= 0) {
        at = "「" + word.replaceAll(" ", "（空白）") + "」の" + (index + 1) + "文字目";
        await send(page, [...strokes(word.slice(0, index)), ...strokes("ちちちちちち"), ...strokes(word.slice(index))]);
      } else await send(page, strokes(word));
    }
    assert.ok(at, char);
    await page.getByRole("heading", { name: "不合格", exact: true }).waitFor();
    const where = char === "." ? "は小数点" : char === " " ? "は空白" : "「" + char + "」";
    assert.ok((await page.locator(".kana-course aside p").textContent()).startsWith(at + where));
    const review = button(page, label + "を復習する");
    assert.equal(await review.getAttribute("data-task"), id);
    await review.click();
    await active(page);
    assert.equal(await reading(page), first);
    const lesson = tasks.find(l => l.id === id);
    await finish(page, lesson.words.length);
    await exitSummary(page);
    await page.waitForFunction(([k, id]) => !!JSON.parse(localStorage.getItem(k)).completed[id], [storage, id]);
    assert.equal((await saved(page)).resume, exam);
    assert.equal(await page.locator('[data-entry="resume"]').getAttribute("data-task"), exam);
    await page.close();
  }
});

for (const mode of ["終了通知なし", "終了通知なしで再開直後に Esc", "一時停止中に変換を終える", "再開後も変換が続く"])
test("最初の誤りがぴの2打目。半濁点待ちで非表示、" + mode, async t => {
  const page = await visit(t, { initial: progress(5, { guide: false }), init: () => { Math.random = () => .999; } });
  await switchKana(page);
  await start(page, "jk-g1-exam");
  const cursor = page.locator("#kana-cursor");
  assert.match(await cursor.ariaSnapshot(), /1文字目「が」/);
  await send(page, strokes("か"));
  assert.match(await cursor.ariaSnapshot(), /1文字目「が」.*1\/2打/);
  await send(page, [strokes("が")[1], ...strokes("っこう")]);
  assert.match(await cursor.ariaSnapshot(), /1文字目「え」/);
  await send(page, strokes("えんひ"));
  assert.equal(await reading(page), "えんぴつ");
  await page.locator(".kana-part").waitFor();
  assert.match(await cursor.ariaSnapshot(), /3文字目「ぴ」.*1\/2打/);
  assert.doesNotMatch(await board(page).ariaSnapshot(), /濁点|を押し|Shift|小指/);
  await send(page, [strokes("が")[1]]);
  await board(page).evaluate(el => el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
  await page.keyboard.press("Escape");
  await page.locator("#kana-state").getByText(/変換中/).waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.getByText("一時停止中").waitFor();
  assert.ok(!await board(page).evaluate(el => document.activeElement === el));
  const end = () => board(page).evaluate(el => el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
  if (mode === "一時停止中に変換を終える") await end();
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await board(page).focus();
  for (const [code, key] of [["Escape", "Escape"], ["Space", " "]]) {
    assert.ok(await board(page).evaluate((el, [code, key]) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { code, key, cancelable: true, bubbles: true })), [code, key]));
  }
  assert.equal(await correct(page), 8);
  await page.getByText("ミス 1", { exact: true }).waitFor();
  await button(page, "再開").click();
  await active(page);
  await page.locator(".kana-part").waitFor();
  // Blur cleared the earlier composition (spec §4). After resume,
  // individual composing events are still reserved for the IME.
  assert.equal(await page.locator("#kana-state").getByText(/変換中/).count(), 0);
  if (mode === "終了通知なしで再開直後に Esc") {
    await page.keyboard.press("Escape");
    await page.locator(".kana-intro").waitFor();
    assert.equal(await page.locator(".kana-score, .kana-practice").count(), 0);
    return;
  }
  if (mode === "再開後も変換が続く") {
    assert.deepEqual(await board(page).evaluate(el => {
      const seen = [];
      const listen = e => seen.push(e.code);
      document.addEventListener("keydown", listen);
      for (const code of ["Escape", "BracketRight", "KeyQ", "Escape", "BracketRight", "KeyQ"]) {
        const composing = seen.length < 3;
        const event = new KeyboardEvent("keydown", { code, key: code === "Escape" ? code : "a",
          isComposing: composing, cancelable: true, bubbles: true });
        if (!composing) Object.defineProperty(event, "keyCode", { value: 229 });
        if (!el.dispatchEvent(event)) throw new Error("変換中のキーを横取りしました");
      }
      document.removeEventListener("keydown", listen);
      return seen;
    }), ["Escape", "BracketRight", "KeyQ", "Escape", "BracketRight", "KeyQ"]);
    assert.equal(await correct(page), 8);
    await page.getByText("ミス 1", { exact: true }).waitFor();
    await page.locator(".kana-part").waitFor();
    await page.locator("#kana-state").getByText(/変換中/).waitFor();
    await end();
  }
  await send(page, [strokes("ぱ")[1], ...strokes("つ")]);
  assert.equal(await correct(page), 10);
  await page.keyboard.press("Shift+2");
  await page.keyboard.press("Shift+2");
  await finish(page, 8, 2);
  assert.deepEqual((await page.locator(".kana-score dd").allTextContents()).slice(0, 2), ["40", "3"]);
  await page.getByText("不合格", { exact: true }).waitFor();
  await page.getByText(/参考値なし/).waitFor();
  await page.getByText(/ぴ.*2打目.*半濁点/).waitFor();
  if (mode === "終了通知なし") await shot(page, "exam-miss");
  await button(page, "ぱ行を復習する").click();
  await active(page);
  assert.equal(await reading(page), "ぱぱは");
  await finish(page, 8);
  await button(page, "もう一度").click();
  await active(page);
  await leave(page);
  const p = await saved(page);
  assert.equal(p.resume, "jk-g1-exam");
  assert.equal(p.completed["jk-g1-pa"].revision, 1);
});

test("不合格の再受験や下位の合格の結果に、以前の達成や五段合格を表示しない", async t => {
  const page = await visit(t, { initial: progress(11) });
  await switchKana(page);
  for (const [id, miss, count] of [["jk-g5-exam", 5, 8], ["jk-d5-exam", 2, 6], ["jk-g5-exam", 0, 8]]) {
    await start(page, id);
    const first = strokes(await reading(page))[0];
    await send(page, Array(miss).fill({ ...first, shift: !first.shift }));
    await finish(page, count);
    await page.getByRole("heading", { name: miss ? "不合格" : "合格", exact: true }).waitFor();
    assert.doesNotMatch(await page.locator(".kana-course").innerText(), /かな入力　五段|五段合格|次へ/);
    await exitSummary(page);
    await page.getByText("かな入力　五段（ガイドなし）", { exact: true }).waitFor();
  }
});

test("四段の予告・次問の空白を記号と文字で示し、変換終了を次の打鍵前に反映する", async t => {
  const page = await visit(t, { initial: progress(9), init: () => { Math.random = () => .999; } });
  await switchKana(page);
  const stage = page.locator("#kana-stage-9");
  await button(stage, "第1問を見る").click();
  assert.match(await stage.innerText(), /␣ は空白です/);
  assert.match(await stage.ariaSnapshot(), /空白 g/);
  await button(stage, "この順で受ける").click();
  await active(page);
  await board(page).evaluate(el => el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
  await page.getByText(/変換中です/).waitFor();
  await board(page).evaluate(el => el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
  await page.getByText(/変換中です/).waitFor({ state: "hidden" });
  assert.equal(await correct(page), 0);
  assert.match(await page.locator(".kana-next").ariaSnapshot(), /空白/);
  await send(page, strokes("おもさは12"));
  assert.match(await page.locator("#kana-cursor").ariaSnapshot(), /7文字目「空白」/);
  assert.doesNotMatch(await board(page).ariaSnapshot(), /Space|Shift|親指/);
  await page.keyboard.press("Escape");
  await page.locator(".kana-intro").waitFor();
});

test("閉じた予告は使い回さず、開いた予告から始めるときは再抽選しない", async t => {
  const page = await visit(t, { initial: progress(5) });
  await switchKana(page);
  const stage = page.locator("#kana-stage-5");
  const draw = n => page.evaluate(n => { Math.random = () => n; }, n);
  await draw(.999);
  await button(stage, "第1問を見る").click();
  const first = await stage.locator("p.text-lg").textContent();
  await button(stage, "予告を閉じる").click();
  await draw(0);
  await button(stage, "第1問を見る").click();
  const next = await stage.locator("p.text-lg").textContent();
  assert.notEqual(next, first);
  await draw(.999);
  await button(stage, "この順で受ける").click();
  await active(page);
  assert.equal(await reading(page), next);
  const fromPreview = await finish(page, 8);
  const control = await visit(t, { initial: progress(5), init: () => { Math.random = () => 0; } });
  await switchKana(control);
  const other = control.locator("#kana-stage-5");
  await button(other, "第1問を見る").click();
  await button(other, "この順で受ける").click();
  await active(control);
  assert.deepEqual(fromPreview, await finish(control, 8));
});

test("受験回数は予告や復帰では進まず、方式を替えても設定・抽選を保存する", async t => {
  const page = await visit(t, { initial: progress(4), init: () => { Math.random = () => .999; } });
  await switchKana(page);
  const stage = page.locator("#kana-stage-4");
  for (let n = 0; n < 2; n++) {
    await button(stage, "第1問を見る").click();
    await button(stage, "予告を閉じる").click();
  }
  const check = await nextVersion(page);
  await task(page, "jk-g2-exam").click();
  const delayed = await check.intercepted;
  await button(page, "練習設定").click();
  await page.keyboard.press("Escape");
  await releaseVersion(page, delayed);
  assert.equal(await board(page).count(), 0);
  await start(page, "jk-g2-exam");
  await page.keyboard.press("Tab");
  await backFromTab(page);
  const lines = await finish(page, 8);
  checkExam(4, lines, 0);
  await exitSummary(page);
  await button(page, "英字・ローマ字").click();
  await switchKana(page);
  await start(page, "jk-g2-exam");
  await send(page, strokes(await reading(page)).slice(0, 1));
  assert.equal(await correct(page), 1);
  await button(page, "やり直す").click();
  await page.locator(".kana-course progress[value='0']").waitFor();
  await active(page);
  const third = await finish(page, 8);
  checkExam(4, third, 2);
  const stored = await saved(page);
  assert.deepEqual(Object.keys(stored).sort(), Object.keys(progress(0, { resumeEpoch: 2 })).sort());
  assert.equal(stored.resumeEpoch, 2);
});

test("Tab・設定・非表示からの再開とやり直しで、それ以前の正打・ミス・Escを使わない", async t => {
  const page = await visit(t);
  await switchKana(page);
  await start(page, "jk-trial");
  for (const mode of ["tab", "settings", "hidden", "retry"]) {
    if (mode === "tab") await button(page, "中断して一覧へ").focus();
    if (mode === "settings") await button(page, "練習設定").click();
    if (mode === "hidden") await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.evaluate(() => {
      window.stale = [["KeyF", "f"], ["KeyZ", "z"], ["Escape", "Escape"]].map(([code, key]) =>
        new KeyboardEvent("keydown", { code, key, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => performance.now() > window.stale.at(-1).timeStamp);
    if (mode === "settings") await button(page, "設定を閉じる").click();
    if (mode === "hidden") await button(page, "再開").click();
    else if (mode === "retry") {
      await page.keyboard.press("f");
      assert.equal(await correct(page), 1);
      await button(page, "やり直す").click();
      await page.locator(".kana-course progress[value='0']").waitFor();
    } else await board(page).focus();
    await active(page);
    await board(page).evaluate(el => window.stale.forEach(e => el.dispatchEvent(e)));
    assert.equal(await correct(page), 0);
    await page.getByText("ミス 0", { exact: true }).waitFor();
    await page.keyboard.press("f");
    assert.equal(await correct(page), 1);
    await leave(page);
    if (mode !== "retry") await start(page, "jk-trial");
  }
});

test("変換中の Esc、古い打鍵、修飾キー、貼り付け、ダイアログを閉じた直後の長押しは採点しない", async t => {
  const page = await visit(t);
  await switchKana(page);
  await start(page, "jk-trial");
  await board(page).evaluate(el => {
    for (const extra of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { repeat: true }]) {
      for (const [code, key] of [["KeyF", "f"], ["Escape", "Escape"]]) {
        const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, code, key, ...extra });
        if (extra.keyCode) Object.defineProperty(event, "keyCode", { value: 229 });
        el.dispatchEvent(event);
      }
    }
    for (const [code, key] of [["KeyF", "f"], ["Escape", "Escape"]]) {
      const prior = new KeyboardEvent("keydown", { code, key, bubbles: true, cancelable: true });
      prior.preventDefault();
      el.dispatchEvent(prior);
    }
    el.dispatchEvent(new Event("paste", { bubbles: true, cancelable: true }));
    el.dispatchEvent(new InputEvent("input", { data: "はま", bubbles: true }));
    el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    window.dispatchEvent(new Event("blur"));
    el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    window.delayed = new KeyboardEvent("keydown", { key: "Escape", code: "Escape", cancelable: true, bubbles: true });
  });
  await button(page, "練習設定").click();
  await page.keyboard.press("Escape");
  await board(page).focus();
  await page.keyboard.press("f");
  assert.equal(await correct(page), 0);
  await button(page, "再開").click();
  await board(page).evaluate(el => {
    el.dispatchEvent(window.delayed);
    for (const [code, key] of [["KeyF", "f"], ["KeyJ", "j"], ["Escape", "Escape"]])
      el.dispatchEvent(new KeyboardEvent("keydown", { key, code, repeat: true }));
  });
  assert.equal(await correct(page), 0);
  await page.getByText("ミス 0", { exact: true }).waitFor();
  await page.keyboard.press("f");
  assert.equal(await correct(page), 1);
  await page.keyboard.press("Escape");
  await page.locator(".kana-intro").waitFor();
});

test("再開前に練習盤で始まった変換は終了まで Esc も通常のキーも受け付けない", async t => {
  const page = await visit(t);
  await switchKana(page);
  await start(page, "jk-trial");
  await board(page).getByRole("group", { name: "打つ順番" }).waitFor();
  await page.keyboard.press("f");
  await board(page).evaluate(el => {
    window.dispatchEvent(new Event("blur"));
    el.focus();
    el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  });
  await button(page, "再開").evaluate(el => el.click());
  await active(page);
  await page.getByText(/変換中です/).waitFor();
  assert.ok(await board(page).evaluate(el => document.activeElement === el &&
    ["Escape", "KeyJ", "KeyH"].every(code => el.dispatchEvent(new KeyboardEvent("keydown", {
      code, key: code === "Escape" ? code : code.at(-1).toLowerCase(), cancelable: true, bubbles: true,
    })))));
  assert.equal(await correct(page), 1);
  assert.match(await page.locator(".kana-practice").innerText(), /ミス 0/);
  await board(page).evaluate(el => el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
  await page.keyboard.press("j");
  assert.equal(await correct(page), 2);
  await page.keyboard.press("Escape");
  await page.locator(".kana-intro").waitFor();
});

test("狭い画面で中断とやり直しを押せる。一覧の下から始めたときにも更新の案内が見える", async t => {
  const page = await visit(t, { initial: progress(3), width: 390, height: 720 });
  await switchKana(page);
  await start(page, "jk-g3-exam");
  await send(page, strokes((await reading(page))[0]));
  assert.ok(await correct(page) > 0);
  await button(page, "やり直す").click();
  await page.locator(".kana-course progress[value='0']").waitFor();
  await active(page);
  await leave(page);
  const gate = await nextVersion(page);
  await task(page, "jk-g3-exam").click();
  await (await gate.intercepted).fulfill({ json: { kanaVersion: "b".repeat(64) } });
  const msg = page.getByText(/かな入力のお題が更新/);
  await msg.waitFor();
  assert.ok(await msg.evaluate(el => {
    const box = el.getBoundingClientRect();
    return box.top >= 64 && box.bottom <= innerHeight;
  }));
  assert.equal(await board(page).count(), 0);
});

test("版の更新を予告中に検知したら、開始を無効にして予告を閉じられる", async t => {
  const page = await visit(t, { initial: progress(1) });
  await switchKana(page);
  await button(page, "第1問を見る").click();
  const check = await nextVersion(page);
  await button(page, "この順で受ける").click();
  await (await check.intercepted).fulfill({ json: { kanaVersion: "a".repeat(64) } });
  await page.getByText(/かな入力のお題が更新/).waitFor();
  assert.ok(await button(page, "この順で受ける").isDisabled());
  await button(page, "予告を閉じる").click();
  assert.equal(await button(page, "この順で受ける").count(), 0);
  assert.equal(await page.locator("#kana-stage-1 h3:focus").count(), 1);
  assert.equal((await saved(page)).resume, null);
});

test("段位試験の読み上げ対象に打つ位置を含めない。長い混在文を狭い画面と2倍の文字で確認", async t => {
  const page = await visit(t, { initial: progress(10), init: () => { Math.random = () => .999; } });
  await switchKana(page);
  await start(page, "jk-d5-exam");
  assert.equal(await firstWord(page), "apiでひょうをひらく。");
  const a11y = await board(page).ariaSnapshot();
  assert.match(a11y, /apiでひょうをひらく。/);
  assert.doesNotMatch(a11y, /Shift|キーの位置|人差し指|小指|を押し|ガイド|Space/);
  for (const count of [1, 2]) {
    await send(page, [{ code: "KeyA", shift: true }]);
    assert.equal(await page.locator("#kana-state").textContent(), "ミス " + count + "回。今の文字から続けてください。");
  }
  assert.equal(await correct(page), 0);
  assert.equal(await page.locator(".missed,.kana-keys,.kana-strokes,.kana-hint").count(), 0);
  await leave(page);
  await start(page, "jk-d5-data");
  const lesson = tasks.find(t => t.id === "jk-d5-data");
  await send(page, strokes(lesson.words.slice(0, 5).map(w => w.reading).join("")));
  assert.equal(await firstWord(page), "このひょうのへいきんは5 gです。");
  await send(page, strokes("このひょうのへいきんは5 gて"));
  await page.locator(".kana-part").waitFor();
  for (const [width, height, scale] of [[320, 568, 1], [640, 440, 1], [640, 800, 2]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(zoom => { document.documentElement.style.fontSize = (16 * zoom) + "px"; }, scale);
    await shot(page, "long-" + width + "-" + scale);
    const metrics = await page.evaluate(() => {
      const rows = [".kana-display", ".kana-reading", ".kana-strokes", ".kana-prompt p.text-xs", ".kana-part", ".kana-next",
        ".kana-hint", ".kana-keys", ".drill-controls"]
        .map(selector => document.querySelector(selector).getBoundingClientRect());
      return { width: document.documentElement.scrollWidth,
        boxes: rows.map(({ left, right, top, bottom }) => [left, right, top, bottom]) };
    });
    assert.ok(metrics.width <= width, JSON.stringify(metrics));
    for (const [i, [left, right, top, bottom]] of metrics.boxes.entries()) {
      assert.ok(left >= 0 && right <= width && top < bottom, JSON.stringify(metrics));
      if (i > 0) assert.ok(metrics.boxes[i - 1][3] <= top + 1, JSON.stringify(metrics));
    }
  }
  await button(page, "練習設定").click();
  await page.getByRole("switch", { name: "キーと指のガイド" }).click();
  await button(page, "設定を閉じる").click();
  assert.doesNotMatch(await board(page).ariaSnapshot(), /人差し指|小指|を押し|Shift|Space/);
});

async function firstWord(page) {
  await active(page);
  return reading(page);
}

test("中断した同じ処理内でクリックやフォーカスを戻しても、最後の1打を受け付けない", async t => {
  const page = await visit(t);
  await switchKana(page);
  for (const method of ["Escape", "focus", "button"]) {
    await start(page, "jk-trial");
    assert.equal(await correct(page), 0);
    await send(page, strokes("はままははまは"));
    assert.equal(await correct(page), 7);
    await board(page).evaluate((el, method) => {
      const key = (code, key) => el.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true }));
      if (method === "button") el.closest("section").querySelector(".drill-controls button").click();
      else key("Escape", "Escape");
      if (method === "focus") { el.blur(); el.focus(); }
      else el.click();
      if (!key("KeyJ", "j")) throw new Error("中断後に打鍵を受け付けました");
    }, method);
    await page.locator(".kana-intro").waitFor();
    assert.equal(await page.locator(".kana-course h1:focus").count(), 1);
    assert.ok(await task(page, "jk-g5-middle").isDisabled());
    assert.equal((await saved(page))?.completed["jk-trial"], undefined);
  }
});

const panelKinds = ["attribute", "popover", "native-popover", "hover", "contents", "contents-text"];

async function installPanel(page, kind) {
  await page.addStyleTag({ content: `
    [data-probe=on][data-contents] { display: contents; }
    [data-probe=off], #hover-probe:not(:hover) > div { display: none; }
    #hover-probe { position: fixed; top: 20px; left: 20px; width: 20px; height: 20px; z-index: 1000; }` });
  await page.evaluate(kind => {
    const panel = document.createElement(kind === "native-popover" ? "dialog" : "div");
    panel.setAttribute("role", kind === "contents" ? "  dialog " :
      kind === "contents-text" ? "future-role\talertdialog" : "dialog");
    panel.textContent = "確認中";
    if (kind.startsWith("contents")) {
      panel.dataset.contents = "";
      if (kind === "contents") {
        const child = document.createElement("div");
        child.textContent = panel.textContent;
        panel.replaceChildren(child);
      }
    }
    if (kind === "hover") {
      const parent = document.createElement("div");
      parent.id = "hover-probe";
      parent.append(panel);
      document.body.append(parent);
      return;
    }
    if (kind.endsWith("popover")) panel.popover = "manual";
    else panel.dataset.probe = "off";
    document.body.append(panel);
    window.toggleProbe = show => {
      if (kind.endsWith("popover")) show ? panel.showPopover() : panel.hidePopover();
      else panel.dataset.probe = show ? "on" : "off";
      if (kind === "native-popover" && (panel.open || panel.matches(":popover-open") !== show)) throw new Error(kind);
    };
  }, kind);
}

async function togglePanel(page, show, returnFocus = false) {
  if (returnFocus) await board(page).focus();
  if (await page.locator("#hover-probe").count()) await page.mouse.move(show ? 30 : 60, 30);
  else await page.evaluate(show => window.toggleProbe(show), show);
  await painted(page);
}

for (const key of ["Enter", "Space"]) test(key + "で開始・再開・やり直し・中断しても、そのキーを採点しない", async t => {
  const page = await visit(t);
  await switchKana(page);
  const activate = async name => {
    await button(page, name).focus();
    await page.keyboard.press(key);
  };
  await activate("仮入部を始める");
  await active(page);
  assert.equal(await correct(page), 0);
  await page.keyboard.press("f");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await activate("再開");
  await active(page);
  assert.equal(await correct(page), 1);
  await page.getByText("ミス 0", { exact: true }).waitFor();
  await activate("やり直す");
  await active(page);
  assert.equal(await correct(page), 0);
  await page.getByText("ミス 0", { exact: true }).waitFor();
  await activate("中断して一覧へ");
  await page.locator(".kana-intro").waitFor();
  assert.equal((await saved(page))?.completed["jk-trial"], undefined);
});

test("設定とスイッチの空白長押しは押している間は動作せず、離すと一度だけ操作する", async t => {
  const page = await visit(t);
  await switchKana(page);
  await start(page, "jk-trial");
  const settings = button(page, "練習設定");
  const hold = async target => {
    await target.focus();
    await page.keyboard.down("Space");
    await page.keyboard.down("Space");
  };
  await hold(settings);
  assert.equal(await page.locator("dialog[open]").count(), 0);
  await page.keyboard.up("Space");
  const guide = page.getByRole("switch", { name: "キーと指のガイド" });
  await hold(guide);
  assert.equal(await guide.getAttribute("aria-checked"), "true");
  await page.keyboard.up("Space");
  assert.equal(await guide.getAttribute("aria-checked"), "false");
  await hold(button(page, "完了"));
  assert.equal(await page.locator("dialog[open]").count(), 1);
  await page.keyboard.up("Space");
  await page.locator("dialog[open]").waitFor({ state: "detached" });
  assert.equal(await correct(page), 0);
  await page.getByText("ミス 0", { exact: true }).waitFor();
});

for (const shifted of [false, true]) test((shifted ? "Shift+" : "") + "Enterを長押ししても、設定の開閉とガイドの切り替えはそれぞれ1回だけ", async t => {
  const page = await visit(t, { initial: progress(1, { guide: false }) });
  await switchKana(page);
  await start(page, "jk-g5-exam");
  const settings = button(page, "練習設定");
  async function hold(target) {
    await target.focus();
    assert.ok(await target.evaluate(el => {
      for (const extra of [{}, { shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }, { modifierAltGraph: true }]) {
        for (const key of [" ", "Enter"]) {
          const event = new KeyboardEvent("keydown", { key, code: key === " " ? "Space" : key, bubbles: true, cancelable: true, repeat: true, ...extra });
          if (extra.modifierAltGraph) Object.defineProperty(event, "getModifierState", { value: key => key === "AltGraph" });
          if (extra.keyCode) Object.defineProperty(event, "keyCode", { value: 229 });
          if (!el.dispatchEvent(event)) return false;
        }
      }
      return true;
    }));
    if (shifted) await page.keyboard.down("Shift");
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    if (shifted) await page.keyboard.up("Shift");
  }
  for (const close of ["完了", "設定を閉じる"]) {
    await hold(settings);
    await page.locator("dialog[open]").waitFor();
    const guide = page.getByRole("switch", { name: "キーと指のガイド" });
    if (close === "完了") await hold(guide);
    assert.equal(await guide.getAttribute("aria-checked"), "true");
    await hold(button(page, close));
    assert.equal(await page.locator("dialog[open]").count(), 0);
    assert.ok(await settings.evaluate(el => document.activeElement === el));
    assert.equal(await board(page).getAttribute("data-active"), "false");
  }
  await board(page).focus();
  await active(page);
  assert.equal(await page.locator(".kana-keys").count(), 1);
  await finish(page, 8);
  await exitSummary(page);
  assert.deepEqual((await savedPass(page, "jk-g5-exam", 1)).exams["jk-g5-exam"], ["guided"]);
  await checkStamps(page, 1, ["あり"]);
  await start(page, "jk-g5-exam");
  await guideSettings(page, 1);
  await leave(page);
  await start(page, "jk-g5-exam");
  await finish(page, 8);
  await exitSummary(page);
  assert.deepEqual(new Set((await savedPass(page, "jk-g5-exam", 2)).exams["jk-g5-exam"]), new Set(["guided", "solo"]));
  await checkStamps(page, 1, ["あり", "なし"]);
});

test("既存ダイアログとポップオーバーで停止し、閉じる直前に盤に戻ったら新しい打鍵だけ受ける", async t => {
  for (const kind of panelKinds) {
    const page = await visit(t, { initial: progress(1, { guide: false }) });
    await switchKana(page);
    await installPanel(page, kind);
    await start(page, "jk-g5-exam");
    const keys = strokes(await reading(page));
    await send(page, keys.slice(0, 1));
    await togglePanel(page, true);
    await page.getByText("一時停止中").waitFor();
    assert.ok(await board(page).evaluate(el => el !== document.activeElement));
    await board(page).focus();
    await board(page).evaluate((el, stroke) => {
      window.queued = [[stroke.code, stroke.label], ["KeyQ", "q"], ["Escape", "Escape"]]
        .map(([code, key]) => new KeyboardEvent("keydown", { code, key, bubbles: true, cancelable: true }));
      for (const event of window.queued) el.dispatchEvent(event);
    }, keys[1]);
    assert.equal(await correct(page), 1);
    await page.getByText("ミス 0", { exact: true }).waitFor();
    // A timestamp equal to the start is valid. Firefox can round both
    // instants to the same millisecond, so establish strict precedence.
    await page.waitForFunction(() => performance.now() > window.queued.at(-1).timeStamp);
    await togglePanel(page, false, true);
    await active(page);
    await board(page).evaluate(el => window.queued.forEach(event => el.dispatchEvent(event)));
    assert.equal(await correct(page), 1);
    await page.getByText("ミス 0", { exact: true }).waitFor();
    await send(page, keys.slice(1));
    await finish(page, 8, 1);
    await page.getByText(/参考値なし/).waitFor();
  }
});

test("キーの位置確認でも、属性の変更で開いたダイアログ内の古い入力は無効で変換には終了を待つ", async t => {
  for (const kind of panelKinds) {
    const page = await visit(t);
    await switchKana(page);
    await installPanel(page, kind);
    await button(page, "キーの位置を確かめる").click();
    const check = page.locator(".kana-check");
    const el = check.locator(".kana-board");
    const marks = check.locator("button[aria-pressed] span");
    await togglePanel(page, true);
    await el.focus();
    await el.evaluate(target => {
      window.queued = new KeyboardEvent("keydown", { code: "KeyF", key: "f" });
      target.dispatchEvent(window.queued);
    });
    await page.waitForFunction(() => performance.now() > window.queued.timeStamp);
    assert.equal(await marks.count(), 0);
    await togglePanel(page, false);
    await el.focus();
    await el.evaluate(target => target.dispatchEvent(window.queued));
    assert.equal(await marks.count(), 0);
    await page.keyboard.press("f");
    assert.equal(await marks.count(), 1);
    await togglePanel(page, true);
    await el.focus();
    await el.evaluate(target => target.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
    await togglePanel(page, false);
    await page.keyboard.press("f");
    await check.getByText(/変換中です/).waitFor();
    assert.equal(await marks.count(), 0);
    await el.evaluate(target => target.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
    await page.keyboard.press("f");
    assert.equal(await marks.count(), 1);
  }
});

test("版確認中のダイアログで、一覧・予告・やり直し・結果からの開始要求を取り消す", async t => {
  for (const kind of panelKinds) {
    const page = await visit(t, { initial: progress(1) });
    await switchKana(page);
    await installPanel(page, kind);
    async function interrupt(control) {
      const before = await saved(page);
      const gate = await nextVersion(page);
      await control.evaluate(el => el.click());
      const reply = await gate.intercepted;
      await togglePanel(page, true);
      await togglePanel(page, false);
      await releaseVersion(page, reply);
      assert.deepEqual(await saved(page), before);
    }
    await interrupt(task(page, "jk-g5-ring"));
    assert.equal(await board(page).count(), 0);
    const preview = button(page.locator("#kana-stage-1"), "第1問を見る");
    await preview.click();
    await interrupt(button(page, "この順で受ける"));
    await button(page, "予告を閉じる").focus();
    await page.keyboard.down("Enter");
    await preview.waitFor();
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    assert.ok(await preview.evaluate(el => el === document.activeElement));
    await start(page, "jk-trial");
    await page.keyboard.press("f");
    await interrupt(button(page, "やり直す"));
    assert.equal(await correct(page), 1);
    await board(page).focus();
    await active(page);
    await send(page, strokes("ままははまはま"));
    await interrupt(button(page, "もう一度"));
    assert.equal(await board(page).count(), 0);
    assert.equal(await page.locator(".kana-score").count(), 1);
  }
});
