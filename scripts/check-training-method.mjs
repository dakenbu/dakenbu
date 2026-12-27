import assert from "node:assert/strict";
import { test } from "node:test";
import { strokes } from "../src/shared/kana-training.ts";
import {
  active, board, button, checkExam, checkList, checkTraffic, correct, currentVersions, exitSummary, finish, gatePath,
  interception, leave, methodKey, nextVersion, painted, progress, reading, received, releaseVersion,
  saved, savedPass, send, start, storage, switchKana, task, visit,
} from "./kana-training-browser.mjs";

const kana = page => button(page, "かな入力（JIS）");
const roman = page => button(page, "英字・ローマ字");
const values = page => page.evaluate(key => [sessionStorage.getItem(key), localStorage.getItem(key)], methodKey);
const focused = locator => locator.evaluate(el => document.activeElement === el);
const chunk = "**/Course-*.js";
const downloads = page => page.requestsSeen.filter(([, name]) => /\/Course-.*\.js$/.test(name)).length;

test("初回と明示選択、別々のタブ、複製、同じ方式の押し直し。再読み込みの順序に依存しない", async t => {
  const a = await visit(t);
  await checkList(a, "roman");
  assert.deepEqual(await values(a), ["roman", null]);
  const b = await visit(t, { context: a.context() });
  await switchKana(b);
  await a.reload();
  await checkList(a, "roman");
  assert.deepEqual(await values(a), ["roman", "kana"]);
  assert.equal(downloads(a), 0);
  await switchKana(a);
  await roman(b).click();
  for (const p of [a, b, b, a]) {
    await p.reload();
    await checkList(p, p === a ? "kana" : "roman");
    assert.deepEqual(await values(p), [p === a ? "kana" : "roman", "roman"]);
  }
  const fresh = await visit(t, { context: a.context() });
  await checkList(fresh, "roman");
  const copy = await visit(t, { opener: a });
  await checkList(copy);
  assert.deepEqual(await values(copy), ["kana", "roman"]);
  await roman(copy).click();
  assert.deepEqual(await values(a), ["kana", "roman"]);
  await kana(a).click();
  assert.deepEqual(await values(a), ["kana", "kana"]);
  const later = await visit(t, { context: a.context() });
  await checkList(later);
  await copy.reload();
  await checkList(copy, "roman");
  assert.deepEqual(await values(copy), ["roman", "kana"]);
  await a.bringToFront();
  await start(a, "jk-trial");
  await a.keyboard.press("f");
  await roman(later).evaluate(el => el.click());
  await painted(a);
  assert.equal(await correct(a), 1);
  assert.deepEqual(await values(a), ["kana", "roman"]);
  await leave(a);
  await checkList(a);
});

for (const layout of ["jis", "us"]) test("個人でかなを復元した直後の通信と英字の配列 " + layout, async t => {
  const page = await visit(t, { init: layout === "jis" ? () => {
    localStorage.setItem("dakenbu_training_layout", "jis");
    localStorage.setItem("dakenbu_training_method_v1", "kana");
  } : () => {
    localStorage.setItem("dakenbu_training_layout", "us");
    localStorage.setItem("dakenbu_training_method_v1", "kana");
  } });
  await checkList(page);
  await checkTraffic(page, 0, { opening: true });
  const reload = page.requestsSeen.length;
  await page.reload();
  await checkList(page);
  await checkTraffic(page, reload, { opening: true });
  const count = page.requestsSeen.length;
  await kana(page).click();
  await painted(page);
  assert.deepEqual(page.requestsSeen.slice(count).map(([, , , url]) => url), []);
  await roman(page).click();
  await checkList(page, "roman");
  await checkTraffic(page, count);
  assert.deepEqual(page.requestsSeen.slice(count).filter(([, path]) => path.startsWith("/api/"))
    .map(([, path]) => path), ["/api/training/version"]);
  const again = page.requestsSeen.length;
  await roman(page).press("Space");
  await painted(page);
  assert.equal(page.requestsSeen.length, again);
  assert.equal(await page.locator(".drill-layout").first().getAttribute("data-layout"), layout);
  assert.equal(await page.evaluate(() => localStorage.getItem("dakenbu_training_layout")), layout);
});

for (const method of ["roman", "kana"]) test(method + "で課題を始める前の方式ボタンに、一覧復帰時のフォーカスを戻さない", async t => {
  const page = await visit(t);
  if (method === "kana") await switchKana(page);
  const selected = method === "kana" ? kana(page) : roman(page);
  await selected.focus();
  // A pointer or assistive control can activate the start button without
  // moving focus to it first. Preserve that condition on all browsers.
  await button(page, "仮入部を始める").evaluate(el => el.click());
  await page.locator(method === "kana" ? ".kana-board:focus" : ".drill-spelling input:focus").waitFor();
  await page.evaluate(() => {
    window.methodFocus = 0;
    document.addEventListener("focusin", event => {
      if (event.target.closest('[aria-label="入力方式"]')) window.methodFocus++;
    });
  });
  await button(page, "中断して一覧へ").click();
  await checkList(page, method);
  if (method === "kana") await page.locator(".kana-course h1:focus").waitFor();
  else assert.ok(await focused(button(page, "続きから練習する")));
  assert.equal(await page.evaluate(() => window.methodFocus), 0);
});

test("かなを選んだ直後、教材を受け取る前でも保存し、復元中に英字を描画したり開始にフォーカスしたりしない", async t => {
  const page = await visit(t);
  const pending = interception();
  await page.route(chunk, pending.resolve, { times: 1 });
  await kana(page).click();
  const request = await pending.promise;
  assert.deepEqual(await values(page), ["kana", "kana"]);
  await page.getByText("かな入力の基礎練習を読み込み中…").waitFor();
  await page.addInitScript(() => {
    window.romanSeen = [];
    document.addEventListener("focusin", event => {
      if (event.target.matches('[aria-describedby="drill-personal-info"]')) window.romanSeen.push("focus");
    });
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node instanceof Element && (node.matches("#drill-personal-info") || node.querySelector("#drill-personal-info")))
          window.romanSeen.push("list");
      }
    }).observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await request.abort();
  await checkList(page);
  assert.deepEqual(await page.evaluate(() => window.romanSeen), []);
  assert.equal(await saved(page), null);
  assert.equal(await page.locator(".drill-spelling input:focus").count(), 0);
});

test("課題の途中と結果、試験の予告から再読み込みすると一覧に戻り、続きは課題の先頭から", async t => {
  const page = await visit(t, { initial: progress(3) });
  await switchKana(page);
  await start(page, "jk-g3-exam");
  checkExam(3, await finish(page, 8));
  await savedPass(page, "jk-g3-exam", 1);
  await page.reload();
  await checkList(page);
  assert.ok(await task(page, "jk-g4-hg").isEnabled());
  assert.ok(await task(page, "jk-g2-exam").isEnabled());
  await page.locator("#kana-stage-3 [data-preview]").click();
  await button(page, "この順で受ける").waitFor();
  await page.reload();
  await checkList(page);
  assert.equal(await button(page, "この順で受ける").count(), 0);
  await start(page, "jk-g3-exam");
  checkExam(3, await finish(page, 8), 0);
  await exitSummary(page);
  await start(page, "jk-g2-o-long");
  const first = await reading(page);
  await send(page, strokes(first[0]));
  assert.equal(await correct(page), 1);
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k))?.resume === "jk-g2-o-long", storage);
  await page.reload();
  await checkList(page);
  await button(page, "続きから練習する").click();
  await active(page);
  assert.equal(await reading(page), first);
  assert.equal(await correct(page), 0);
});

test("教材更新の案内は往復後も残り、再読み込みでかなの一覧から選び直せる", async t => {
  const page = await visit(t, { width: 320, height: 320, initial: progress(3) });
  await switchKana(page);
  await painted(page);
  await page.route(gatePath, route => route.fulfill({ json: { ...currentVersions, kanaVersion: "a".repeat(64) } }), { times: 1 });
  await task(page, "jk-trial").click();
  await page.getByText(/かな入力のお題が更新/).waitFor();
  await roman(page).click();
  await switchKana(page);
  assert.ok(await task(page, "jk-trial").isDisabled());
  await painted(page);
  for (const target of [kana(page), page.getByText(/かな入力のお題が更新/)]) {
    const box = await target.boundingBox();
    assert.ok(box.y >= 64 && box.y + box.height <= 320);
  }
  await Promise.all([page.waitForEvent("domcontentloaded"), button(page, "ページを再読み込み").click()]);
  await checkList(page);
  assert.ok(await task(page, "jk-trial").isEnabled());
  await start(page, "jk-trial");
  assert.equal(await correct(page), 0);
});

test("英字の教材更新が届いても方式ボタンからフォーカスを外さない", async t => {
  const page = await visit(t);
  await checkList(page, "roman");
  await painted(page);
  await roman(page).focus();
  await page.route(gatePath, route => route.fulfill({ json: { ...currentVersions, version: "0".repeat(64) } }));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await button(page, "ページを再読み込み").waitFor();
  assert.ok(await focused(roman(page)));
  await switchKana(page);
  await checkList(page);
  await roman(page).press("Enter");
  assert.ok(await focused(roman(page)));
  assert.ok(await button(page, "ページを再読み込み").isVisible());
});

for (const kind of ["roman", "kana"]) test(kind + "で同じ方式に操作を移したら保留中の開始は無効", async t => {
  const page = await visit(t);
  if (kind === "kana") await switchKana(page);
  // A cold visit can finish navigation before the list has mounted.
  // Never intercept its initial version request in place of the start.
  await checkList(page, kind);
  await page.waitForFunction(() => window.versionRequests.length > 0);
  const selected = kind === "kana" ? kana(page) : roman(page);
  const begin = kind === "kana" ? task(page, "jk-trial") : button(page, "仮入部を始める");
  for (const action of ["focus", "pointerdown", "click"]) {
    await begin.focus();
    const gate = await nextVersion(page);
    await begin.click();
    const request = await gate.intercepted;
    if (action === "focus") await selected.focus();
    else if (action === "pointerdown") await selected.dispatchEvent("pointerdown");
    else await selected.evaluate(el => el.click());
    await releaseVersion(page, request);
    await checkList(page, kind);
    assert.equal(await saved(page, kind === "kana" ? storage : "dakenbu_training_v2"), null);
  }
  await selected.press("Space");
  await selected.press("Enter");
  assert.deepEqual(await values(page), [kind, kind]);
  await checkList(page, kind);
});

test("英字の開始待ちでかなに切り替え、英字に戻っても古い応答で始まらない", async t => {
  const page = await visit(t);
  await checkList(page, "roman");
  const gate = await nextVersion(page);
  await button(page, "仮入部を始める").click();
  const request = await gate.intercepted;
  await switchKana(page);
  await roman(page).click();
  await releaseVersion(page, request);
  await checkList(page, "roman");
  assert.equal(await saved(page, "dakenbu_training_v2"), null);
  assert.deepEqual(await values(page), ["roman", "roman"]);
});

for (const from of ["roman", "kana"]) for (const to of ["roman", "kana"]) {
  test(from + "の開始を待つ間に" + to + "でSpaceを押し下げたら、離す前に応答が届いても始まらない", async t => {
    const page = await visit(t, { initial: progress(3) });
    if (from === "kana") await switchKana(page);
    await checkList(page, from);
    const mode = to === "kana" ? kana(page) : roman(page);
    const launch = from === "kana" ? task(page, "jk-g3-exam") : button(page, "仮入部を始める");
    const before = await values(page);
    const record = from === "kana" ? storage : "dakenbu_training_v2";
    const progressBefore = await saved(page, record);
    await mode.focus();
    const gate = await nextVersion(page);
    // Starting through an assistive control need not move keyboard focus.
    await launch.evaluate(el => el.click());
    const request = await gate.intercepted;
    assert.ok(await focused(mode));
    await page.keyboard.down("Space");
    await releaseVersion(page, request);
    assert.equal(await page.locator(".drill-spelling, .kana-board").count(), 0);
    assert.ok(await focused(mode));
    assert.deepEqual(await values(page), before);
    assert.deepEqual(await saved(page, record), progressBefore);
    await page.keyboard.up("Space");
    await checkList(page, to);
    assert.deepEqual(await values(page), [to, to]);
    if (from === "kana") {
      if (to === "roman") await switchKana(page);
      await start(page, "jk-g3-exam");
      checkExam(3, await finish(page, 8), 0);
    }
  });
}

const warning = "再読み込みしたり、履歴から戻ったりすると、入力方式を選び直す必要があるかもしれません";
const tabOnly = "このタブでのみ入力方式を覚えました";
async function notice(page, text) {
  const group = page.getByRole("group", { name: "入力方式" });
  const message = page.locator("#training-method-notice");
  assert.equal(await message.getAttribute("role"), "status");
  assert.equal(await message.textContent(), text);
  const selected = group.locator('button[aria-pressed="true"]');
  assert.equal(await selected.getAttribute("aria-describedby"), text ? "training-method-notice" : null);
  if (text) assert.equal(await group.getByRole("button", { description: text }).count(), 1);
}

// Restrict only the choice key. Practice itself should still be able to save.
function storageFaults() {
  window.faults = [];
  const key = "dakenbu_training_method_v1";
  for (const action of ["getItem", "setItem", "removeItem"]) {
    const original = Storage.prototype[action];
    Storage.prototype[action] = function (name, ...args) {
      const store = this === sessionStorage ? "tab" : "shared";
      if (name === key && window.faults.includes(store + "." + action)) throw new Error("保存先を使えません");
      return original.call(this, name, ...args);
    };
  }
}

test("両方に保存できない間も、練習と中断、結果からの復帰で選択を失わない。再選択で案内が消える", async t => {
  const page = await visit(t, { init: storageFaults });
  await checkList(page, "roman");
  await page.evaluate(() => { window.faults = ["tab.setItem", "shared.setItem"]; });
  await switchKana(page);
  await notice(page, warning);
  assert.deepEqual(await values(page), [null, null]);
  await start(page, "jk-trial");
  await leave(page);
  await checkList(page);
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  await page.waitForFunction(k => !!JSON.parse(localStorage.getItem(k))?.completed["jk-trial"], storage);
  await checkList(page);
  await notice(page, warning);
  await page.evaluate(() => { window.faults = ["shared.setItem"]; });
  await kana(page).press("Enter");
  await notice(page, tabOnly);
  assert.ok(await focused(kana(page)));
  assert.deepEqual(await values(page), ["kana", null]);
  await page.evaluate(() => { window.faults = []; dispatchEvent(new Event("focus")); });
  await button(page, "第1問を見る").click();
  await button(page, "予告を閉じる").click();
  await checkList(page);
  assert.deepEqual(await values(page), ["kana", null]);
  await kana(page).press("Space");
  await notice(page, "");
  assert.ok(await focused(kana(page)));
  assert.deepEqual(await values(page), ["kana", "kana"]);
  await page.reload();
  await checkList(page);
  assert.ok(await task(page, "jk-g5-middle").isEnabled());
});

for (const remove of [false, true]) {
  test("タブに書けないとき、古い値の削除に" + (remove ? "成功" : "失敗") + "してから再読み込みする", async t => {
    const page = await visit(t, { init: storageFaults });
    await checkList(page, "roman");
    await page.evaluate(remove => {
      window.faults = remove ? ["tab.setItem"] : ["tab.setItem", "tab.removeItem"];
      sessionStorage.setItem("unrelated", "leave");
    }, remove);
    await switchKana(page);
    await notice(page, warning);
    assert.deepEqual(await values(page), [remove ? null : "roman", "kana"]);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("unrelated")), "leave");
    await page.reload();
    await checkList(page, remove ? "kana" : "roman");
    await notice(page, "");
    await kana(page).click();
    await checkList(page);
    assert.deepEqual(await values(page), ["kana", "kana"]);
    await notice(page, "");
  });
}

test("ブラウザーの既定だけ保存できなくても同じタブでは再読み込み後もかなを使う", async t => {
  const page = await visit(t, { init: storageFaults });
  await checkList(page, "roman");
  await roman(page).click();
  await page.evaluate(() => { window.faults = ["shared.setItem"]; });
  await switchKana(page);
  await notice(page, tabOnly);
  await page.reload();
  await checkList(page);
  assert.deepEqual(await values(page), ["kana", "roman"]);
  const other = await visit(t, { context: page.context() });
  await checkList(other, "roman");
});

test("個人の既定が一時的に読めない間は初期表示を保存しない。次の再読み込みで元の選択を戻す", async t => {
  const page = await visit(t, { init: () => {
    const key = "dakenbu_training_method_v1";
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, "kana");
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (name) {
      if (this === localStorage && name === key) {
        Storage.prototype.getItem = read;
        throw new Error("初回だけ読み出し不可");
      }
      return read.call(this, name);
    };
  } });
  await checkList(page, "roman");
  await notice(page, warning);
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await painted(page);
  assert.deepEqual(await values(page), [null, "kana"]);
  await page.reload();
  await checkList(page);
  await notice(page, "");
  assert.deepEqual(await values(page), ["kana", "kana"]);
});

test("進捗を保存できないブラウザーでも方式は別に復元する", async t => {
  const page = await visit(t, { init: () => Object.defineProperty(navigator, "locks", { value: undefined }) });
  await switchKana(page);
  await page.getByText(/この画面では新しい記録を保存できません/).waitFor();
  await notice(page, "");
  await start(page, "jk-trial");
  await finish(page, 3);
  await page.reload();
  await checkList(page);
  assert.ok(await task(page, "jk-g5-middle").isDisabled());
  assert.deepEqual(await values(page), ["kana", "kana"]);
  assert.equal(await saved(page), null);
});

test("かな・英字の履歴消去の確認と実行。両方で選択が残り、サイトデータのない環境は英字で開く", async t => {
  const page = await visit(t, { initial: progress(2) });
  await switchKana(page);
  for (const method of ["kana", "roman"]) {
    if (method === "roman") await roman(page).click();
    const erase = button(page, method === "kana" ? "かな入力の履歴と設定を消す" : "基礎練習の記録を消す");
    await erase.scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(() => window.scrollY > 0));
    const message = page.waitForEvent("dialog").then(async dialog => {
      await dialog.accept();
      return dialog.message();
    });
    await erase.click();
    assert.match(await message, /入力方式の選択は残ります。/);
    if (method === "kana") await page.waitForFunction(k => JSON.parse(localStorage.getItem(k))?.generation === 1, storage);
    await painted(page);
    if (method === "kana") assert.equal(await page.evaluate(() => window.scrollY), 0);
    assert.deepEqual(await values(page), [method, method]);
    await page.reload();
    await checkList(page, method);
  }
  await switchKana(page);
  await page.evaluate(() => localStorage.clear());
  const context = page.context();
  await page.close();
  const clean = await visit(t, { context });
  await checkList(clean, "roman");
  assert.deepEqual(await values(clean), ["roman", null]);
});

for (const back of [false, true]) test("教材を待たずにかなから英字へ切り替え、" +
    (back ? "かなに戻っても取得は1回でフォーカスを保つ" : "遅い成功でかなに戻らない"), async t => {
  const page = await visit(t);
  const pending = interception();
  await page.route(chunk, pending.resolve, { times: 1 });
  await kana(page).press("Enter");
  const request = await pending.promise;
  await page.getByText("かな入力の基礎練習を読み込み中…").waitFor();
  assert.ok(await focused(kana(page)));
  await kana(page).press("Space");
  await roman(page).click();
  await checkList(page, "roman");
  if (back) await kana(page).press("Enter");
  const selected = back ? kana(page) : roman(page);
  assert.ok(await focused(selected));
  await request.fallback();
  await received(page, request);
  await checkList(page, back ? "kana" : "roman");
  assert.ok(await focused(selected));
  assert.equal(downloads(page), 1);
  assert.deepEqual(await values(page), back ? ["kana", "kana"] : ["roman", "roman"]);
});

for (const action of ["Space", "クリック", "押し直し", "ボタン外で離す", "狭い画面でスクロール後のクリック", "教材の更新と重なるクリック"]) {
  test("方式ボタンを押したまま教材の読み込みが終わる場合の" + action, async t => {
    const narrow = action.startsWith("狭い");
    const update = action.startsWith("教材");
    const page = await visit(t, narrow || update ? { width: 320, height: update ? 240 : 680, initial: progress(3) } : {});
    if (update) {
      await checkList(page, "roman");
      const gate = await nextVersion(page);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      const response = await gate.intercepted;
      await response.fulfill({ json: { ...currentVersions, kanaVersion: "a".repeat(64) } });
      await received(page, response);
    }
    const pending = interception();
    await page.route(chunk, pending.resolve, { times: 1 });
    await kana(page).press("Enter");
    const request = await pending.promise;
    await page.getByText("かな入力の基礎練習を読み込み中…").waitFor();
    if (narrow) {
      await page.evaluate(() => window.scrollTo({ top: 55, behavior: "instant" }));
      await painted(page);
    }
    const again = action === "押し直し";
    if (again) await page.evaluate(k => localStorage.setItem(k, "roman"), methodKey);
    const target = again ? kana(page) : roman(page);
    const held = await target.elementHandle();
    const before = await target.boundingBox();
    const keyboard = again || action === "Space";
    if (keyboard) { await target.focus(); await page.keyboard.down("Space"); }
    else { await target.hover(); await page.mouse.down(); }
    await request.fallback();
    await received(page, request);
    await checkList(page);
    if (update) await page.getByText(/かな入力のお題が更新/).waitFor();
    assert.ok(await held.evaluate(el => el.isConnected));
    assert.deepEqual(await target.boundingBox(), before);
    assert.deepEqual(await values(page), ["kana", again ? "roman" : "kana"]);
    const cancel = action === "ボタン外で離す";
    if (cancel) await page.mouse.move(2, 2);
    if (keyboard) await page.keyboard.up("Space");
    else await page.mouse.up();
    const method = again || cancel ? "kana" : "roman";
    await checkList(page, method);
    assert.deepEqual(await values(page), [method, method]);
    assert.equal(downloads(page), 1);
  });
}

for (const width of [320, 1152]) test("スクロール後、方式ボタンを押したまま教材の取得に失敗してもクリックできる 幅" + width, async t => {
  const page = await visit(t, { width, height: width === 320 ? 568 : 900 });
  const pending = interception();
  await page.route(chunk, pending.resolve, { times: 1 });
  await kana(page).press("Enter");
  const request = await pending.promise;
  await page.getByText("かな入力の基礎練習を読み込み中…").waitFor();
  await page.evaluate(() => window.scrollTo({ top: 55, behavior: "instant" }));
  await painted(page);
  const target = roman(page);
  await target.hover();
  await page.mouse.down();
  const before = await target.boundingBox();
  assert.equal(await page.evaluate(() => window.scrollY), 55);
  await request.abort();
  await button(page, "もう一度試す").waitFor();
  await painted(page);
  assert.deepEqual(await target.boundingBox(), before);
  assert.deepEqual(await values(page), ["kana", "kana"]);
  await page.mouse.up();
  await checkList(page, "roman");
  assert.deepEqual(await values(page), ["roman", "roman"]);
});

test("教材を待つ間にリンクへ移ったら、取得後に方式ボタンへフォーカスを引き戻さない", async t => {
  const page = await visit(t);
  const pending = interception();
  await page.route(chunk, pending.resolve, { times: 1 });
  await kana(page).press("Enter");
  const request = await pending.promise;
  assert.ok(await focused(kana(page)));
  const link = page.locator('a[href="/"]:visible').first();
  await link.focus();
  assert.ok(await focused(link));
  await request.fallback();
  await received(page, request);
  await checkList(page);
  assert.ok(await focused(link));
});

test("読み込みを取り消した後の失敗では、エラーもフォーカスも元に戻らない", async t => {
  const page = await visit(t);
  const pending = interception();
  await page.route(chunk, pending.resolve, { times: 1 });
  await kana(page).click();
  const request = await pending.promise;
  await roman(page).click();
  const failed = page.waitForEvent("requestfailed", r => r === request.request());
  await request.abort();
  await failed;
  await painted(page);
  await checkList(page, "roman");
  assert.ok(await focused(roman(page)));
  assert.equal(await button(page, "もう一度試す").count(), 0);
  assert.equal(await board(page).count(), 0);
});

test("教材をキーボードで再試行したら、方式ボタンのフォーカスと保存失敗の案内を保つ", async t => {
  const page = await visit(t, { init: storageFaults });
  await checkList(page, "roman");
  await page.evaluate(() => { window.faults = ["tab.setItem", "shared.setItem"]; });
  await page.route(chunk, route => route.abort());
  await kana(page).press("Enter");
  const retry = button(page, "もう一度試す");
  await retry.waitFor();
  await notice(page, warning);
  await page.unroute(chunk);
  const pending = interception();
  await page.route(chunk, pending.resolve, { times: 1 });
  await retry.press("Enter");
  const request = await pending.promise;
  assert.ok(await focused(kana(page)));
  await notice(page, warning);
  await request.fallback();
  await received(page, request);
  await checkList(page);
  assert.ok(await focused(kana(page)));
  await notice(page, warning);
  assert.deepEqual(await values(page), [null, null]);
});

test("再試行のEnterを長押ししても、移動先の方式ボタンを作動させない", async t => {
  const page = await visit(t);
  await checkList(page, "roman");
  // Start from the tab's saved choice with a cold import cache, including
  // on WebKit where a previous successful import can outlive a reload.
  await page.evaluate(k => sessionStorage.setItem(k, "kana"), methodKey);
  const other = await visit(t, { context: page.context() });
  await roman(other).click();
  await page.bringToFront();
  assert.deepEqual(await values(page), ["kana", "roman"]);
  await page.route(chunk, route => route.abort());
  await page.reload();
  const retry = button(page, "もう一度試す");
  await retry.focus();
  await page.evaluate(k => {
    const write = Storage.prototype.setItem;
    window.methodWrites = [];
    Storage.prototype.setItem = function (key, value) {
      if (key === k) window.methodWrites.push([this === sessionStorage, value]);
      return write.call(this, key, value);
    };
  }, methodKey);
  await page.unroute(chunk);
  const gate = interception();
  await page.route(chunk, gate.resolve, { times: 1 });
  await page.keyboard.down("Enter");
  const request = await gate.promise;
  assert.ok(await focused(kana(page)));
  await page.keyboard.down("Enter");
  await request.fallback();
  await received(page, request);
  await checkList(page);
  assert.ok(await focused(kana(page)));
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  assert.deepEqual(await page.evaluate(() => window.methodWrites), []);
  assert.deepEqual(await values(page), ["kana", "roman"]);
  await kana(page).press("Enter");
  assert.deepEqual(await page.evaluate(() => window.methodWrites), [[true, "kana"], [false, "kana"]]);
  assert.deepEqual(await values(page), ["kana", "kana"]);
});

test("復元時の教材取得が失敗しても方式を変えず、再試行を重ねない", async t => {
  const page = await visit(t);
  await checkList(page, "roman");
  // Start from a restored choice without warming the module cache first.
  await page.evaluate(k => sessionStorage.setItem(k, "kana"), methodKey);
  await page.route(chunk, route => route.abort());
  await page.reload();
  const error = page.getByText("かな入力の基礎練習を読み込めませんでした。");
  await error.waitFor();
  assert.deepEqual(await values(page), ["kana", null]);
  const count = downloads(page);
  await kana(page).click();
  await painted(page);
  assert.ok(await error.isVisible());
  assert.equal(downloads(page), count);
  await page.unroute(chunk);
  const retry = button(page, "もう一度試す");
  await retry.evaluate(el => { el.click(); el.click(); });
  await checkList(page);
  assert.equal(downloads(page), count + 1);
  assert.deepEqual(await values(page), ["kana", "kana"]);
});
