import { test } from "node:test";
import assert from "node:assert/strict";
import {
  button, checkList, currentVersions, exitSummary, finish, gatePath, nextVersion,
  progress, saved, start, storage, switchKana, task, visit,
} from "./kana-training-browser.mjs";

const reload = page => button(page, "ページを再読み込み");
const discard = page => button(page, "未保存の結果を破棄して更新");
const retry = page => button(page, "英字・ローマ字の結果を再保存");
const roman = page => button(page, "英字・ローマ字");
const romanKey = "dakenbu_training_v2";

function blockWrites() {
  const write = Storage.prototype.setItem;
  window.failures = 0;
  Storage.prototype.setItem = function (key, value) {
    if (window.block && /^dakenbu_training_(v[12]|jis_kana_v1)(:|$)/.test(key)) {
      window.failures++;
      throw new DOMException("full", "QuotaExceededError");
    }
    return write.call(this, key, value);
  };
}

const retryResult = page => button(page, "今回の結果を保存し直す");
const leaveResult = page => button(page, "結果を破棄して一覧へ");
const reread = page => button(page, "進捗を読み直す");
const advance = page => page.locator("button[aria-describedby=training-result]");

async function failTrial(page) {
  await page.evaluate(() => { window.block = true; });
  await page.getByRole("button", { name: /仮入部を始める/ }).click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjfj");
  await leaveResult(page).waitFor();
  assert.equal(await advance(page).count(), 0);
  assert.match(await page.locator(".drill").innerText(), /今回の結果を保存できませんでした/);
  assert.equal(await button(page, "練習一覧へ").count(), 0);
}

async function discoverUpdate(page) {
  await page.route(gatePath, route => route.fulfill({ json: { version: "0".repeat(64) } }), { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.getByText(/基礎練習のお題が更新/).waitFor();
}

async function update(page, action, which = "version") {
  const gate = await nextVersion(page);
  await action.click();
  await (await gate.intercepted).fulfill({ json: { ...currentVersions, [which]: "0".repeat(64) } });
  await page.getByText(which === "version" ? /基礎練習のお題が更新/ : /かな入力のお題が更新/).waitFor();
}

async function confirmLoss(page, accept) {
  const dialog = page.waitForEvent("dialog");
  const click = discard(page).click();
  const prompt = await dialog;
  assert.equal(prompt.type(), "confirm");
  assert.match(prompt.message(), /未保存/);
  if (accept) await Promise.all([page.waitForEvent("domcontentloaded"), prompt.accept()]);
  else await prompt.dismiss();
  await click;
  return prompt.message();
}

test("教材更新時の仮入部は破棄を取り消せる。保存失敗後も再試行し、再読み込み後に5級を選べる", async t => {
  const page = await visit(t, { width: 390, height: 844, init: blockWrites });
  await failTrial(page);
  assert.doesNotMatch(await page.locator("body").innerText(), /記録はこのブラウザだけに残り/);
  await discoverUpdate(page);
  assert.equal(await reload(page).count(), 0);
  assert.equal(await saved(page, romanKey), null);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.match(await confirmLoss(page, false), /英字・ローマ字/);
  assert.ok(await button(page, "かな入力（JIS）").isVisible());
  await switchKana(page);
  await roman(page).click();
  await retry(page).waitFor();
  assert.match(await page.locator("#training-result").innerText(), /8文字打てました/);
  assert.equal(await advance(page).count(), 0);
  assert.match(await confirmLoss(page, false), /英字・ローマ字/);
  const attempts = await page.evaluate(() => window.failures);
  await retry(page).click();
  await page.waitForFunction(n => window.failures > n, attempts);
  await discard(page).waitFor();
  assert.equal(await saved(page, romanKey), null);
  await page.evaluate(() => { window.block = false; });
  await retry(page).click();
  await reload(page).waitFor();
  assert.equal(await discard(page).count(), 0);
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  await reload(page).click();
  await checkList(page, "roman");
  assert.ok(await button(page, "5級の力だめし").isEnabled());
});

test("かな5級を保存できないまま方式を往復。英字の教材更新からも失う合格を確認し、かなに書き戻さない", async t => {
  const page = await visit(t, { initial: progress(1), width: 390, height: 844, init: blockWrites });
  await switchKana(page);
  await start(page, "jk-g5-exam");
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k))?.resume === "jk-g5-exam", storage);
  await page.evaluate(() => { window.block = true; });
  await finish(page, 8);
  await page.getByText(/新しい記録を保存できません/).waitFor();
  await exitSummary(page);
  assert.ok(await task(page, "jk-g4-exam").isEnabled());
  await update(page, task(page, "jk-g4-exam"), "kanaVersion");
  assert.equal(await reload(page).count(), 0);
  assert.equal(await retry(page).count(), 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /練習は続けられます|記録はこのブラウザーにだけ残ります/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.match(await confirmLoss(page, false), /かな入力/);
  await page.evaluate(() => { window.block = false; });
  await roman(page).click();
  await update(page, page.getByRole("button", { name: /仮入部を始める/ }));
  assert.equal(await reload(page).count(), 0);
  assert.match(await confirmLoss(page, false), /かな入力/);
  await switchKana(page);
  assert.ok(await task(page, "jk-g4-exam").isDisabled());
  assert.ok(await page.getByText(/合格（ガイド/).count() > 0);
  assert.deepEqual((await saved(page)).exams, {});
  await confirmLoss(page, true);
  await checkList(page);
  assert.ok(await task(page, "jk-g4-exam").isDisabled());
  assert.deepEqual((await saved(page)).exams, {});
});

for (const fail of [false, true]) test("英字の打鍵中に更新。保存待ちの結果画面での再読み込みを防ぎ、" + (fail ? "失敗" : "成功") + "を反映する", async t => {
  const page = await visit(t, { init: blockWrites });
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("f");
  // Fail only the result write. The start-position write can still
  // be waiting for the same lock when the first character lands.
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key))?.resume === "intro", romanKey);
  await page.evaluate(async fail => {
    window.block = fail;
    // Hold a real cross-tab lock through the end of the lesson.
    await new Promise(ready => {
      navigator.locks.request("dakenbu_training_v1", () => new Promise(release => {
        window.release = release;
        ready();
      }));
    });
  }, fail);
  await page.route(gatePath, route => route.fulfill({ json: { version: "0".repeat(64) } }));
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.getByText(/今の課題は最後まで打てます/).waitFor();
  await page.keyboard.type("jjffjfj");
  await page.locator("#training-result").waitFor();
  await page.getByText(/進捗を保存しています/).waitFor();
  assert.equal(await reload(page).count() + await discard(page).count(), 0);
  await page.evaluate(() => window.release());
  if (fail) {
    await retry(page).waitFor();
    assert.equal(await reload(page).count(), 0);
    assert.match(await confirmLoss(page, false), /英字・ローマ字/);
    assert.equal((await saved(page, romanKey)).completed.length, 0);
  } else {
    await reload(page).waitFor();
    assert.equal(await discard(page).count(), 0);
    assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  }
});

test("かなの保存待ちで方式を切り替えても書き込みが終わるまで更新させない", async t => {
  const page = await visit(t);
  await switchKana(page);
  await start(page, "jk-trial");
  await page.evaluate(async key => {
    await new Promise(ready => {
      navigator.locks.request(key, () => new Promise(release => {
        window.release = release;
        ready();
      }));
    });
  }, storage);
  await finish(page, 3);
  await exitSummary(page);
  await roman(page).click();
  await update(page, button(page, "仮入部を始める"));
  await page.getByText(/進捗を保存しています/).waitFor();
  assert.equal(await reload(page).count() + await discard(page).count(), 0);
  await page.evaluate(() => window.release());
  await reload(page).waitFor();
  assert.ok((await saved(page)).completed["jk-trial"]);
});

test("両方式とも未保存なら、英字の再保存に成功してもかなの未保存は残る", async t => {
  const page = await visit(t, { init: blockWrites });
  await failTrial(page);
  await switchKana(page);
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  await update(page, task(page, "jk-g5-exam"), "kanaVersion");
  assert.match(await confirmLoss(page, false), /英字・ローマ字とかな入力/);
  await page.evaluate(() => { window.block = false; });
  await retry(page).click();
  await retry(page).waitFor({ state: "detached" });
  assert.equal(await reload(page).count(), 0);
  const message = await confirmLoss(page, false);
  assert.doesNotMatch(message, /英字/);
  assert.match(message, /かな入力/);
  assert.equal(await saved(page), null);
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  page.once("dialog", d => d.accept());
  await button(page, "かな入力の履歴と設定を消す").click();
  await reload(page).waitFor();
  assert.deepEqual((await saved(page)).completed, {});
});

test("かな教材の取得失敗から再試行しても英字の未保存を維持し、結果に戻れる", async t => {
  const page = await visit(t, { init: blockWrites });
  await failTrial(page);
  await page.route("**/Course-*.js", route => route.abort());
  await button(page, "かな入力（JIS）").click();
  const error = page.getByText("かな入力の基礎練習を読み込めませんでした。");
  await error.waitFor();
  assert.equal(await reload(page).count(), 0);
  await confirmLoss(page, false);
  await button(page, "もう一度試す").click();
  await error.waitFor();
  assert.equal(await reload(page).count(), 0);
  await roman(page).click();
  await leaveResult(page).waitFor();
  assert.equal(await advance(page).count(), 0);
  assert.equal(await saved(page, romanKey), null);
});

function room(route, path) {
  if (path.endsWith("/training/passes/check")) {
    const { memberId, examId } = route.request().postDataJSON();
    return route.fulfill({ json: { memberId, examId, guided: null } });
  }
  if (path === "/api/r/lab") return route.fulfill({ json: { room: {
    slug: "lab", id: "lab", name: "研究室", weeklyTotalKeys: 0, memberCount: 1,
    hasPasscode: false, packs: [{ id: "regular", title: "テスト" }],
  } } });
  if (path.endsWith("/join")) return route.fulfill({ json: {
    anonymousToken: "test-only-participant", member: {
      id: "A", nickname: "部員", nicknameRevision: 0, linkedUserId: null,
      training: { bestGrade: null, passes: [], notification: null },
    },
  } });
  return route.abort();
}

for (const temporary of [false, true]) test("ルームの保存先と再入室の注意を区別する。入室情報の保存 " + !temporary, async t => {
  const page = await visit(t, { room, init: blockWrites });
  await page.locator('input[name="nickname"]').fill("部員");
  if (temporary) await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, value) {
      if (k === "dakenbu_member_lab") throw Error("storage unavailable");
      return write.call(this, k, value);
    };
  });
  await page.locator('button[value="training"]').click();
  await failTrial(page);
  await discoverUpdate(page);
  assert.equal((await confirmLoss(page, false)).includes("同じ参加者"), temporary);
  await page.evaluate(() => { window.block = false; });
  await retry(page).click();
  await reload(page).waitFor();
  assert.equal(await saved(page, romanKey), null);
  assert.deepEqual((await saved(page, romanKey + ":A")).completed, ["intro"]);
  if (temporary) {
    const dialog = page.waitForEvent("dialog");
    const click = reload(page).click();
    const prompt = await dialog;
    assert.match(prompt.message(), /同じ参加者/);
    assert.doesNotMatch(prompt.message(), /未保存の結果/);
    await prompt.dismiss();
    await click;
    assert.ok(await reload(page).isVisible());
    page.once("dialog", d => d.accept());
    await reload(page).click();
    await page.locator('input[name="nickname"]').waitFor();
  } else {
    await reload(page).click();
    await checkList(page, "roman");
    assert.ok(await button(page, "5級の力だめし").isEnabled());
  }
});

test("再保存の前に別タブが消した完了を復活させない", async t => {
  const page = await visit(t, { init: blockWrites });
  await failTrial(page);
  await discoverUpdate(page);
  await retry(page).waitFor();
  const peer = await visit(t, { context: page.context() });
  peer.once("dialog", d => d.accept());
  await button(peer, "基礎練習の記録を消す").click();
  await reload(page).waitFor();
  assert.equal(await retry(page).count(), 0);
  await reload(page).click();
  await checkList(page, "roman");
  assert.ok(await button(page, "5級の力だめし").isDisabled());
});

async function holdRoman(page) {
  await page.evaluate(() => new Promise(ready => {
    navigator.locks.request("dakenbu_training_v1", () => new Promise(release => {
      window.release = release;
      ready();
    }));
  }));
}

for (const after of [false, true]) for (const once of [false, true]) {
  test("消去印の" + (after ? "保存後" : "保存前") + "に進捗を読めなければ、再消去せず読み直す 1回 " + once, async t => {
    const page = await visit(t);
    await button(page, "仮入部を始める").click();
    await page.locator(".drill-spelling input:focus").waitFor();
    await page.keyboard.type("fjjffjfj");
    await button(page, "練習一覧へ").click();
    await button(page, "5級の力だめし").waitFor();
    assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
    await page.evaluate(([key, after, once]) => {
      const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
      window.markers = 0;
      window.block = true;
      Storage.prototype.setItem = function (k, value) {
        set.call(this, k, value);
        if (k === key && JSON.parse(value).state === "cleared") window.markers++;
      };
      Storage.prototype.getItem = function (k) {
        if (k === key && window.block && (!after || window.markers)) {
          if (once) window.block = false;
          throw Error("blocked");
        }
        return get.call(this, k);
      };
    }, [romanKey, after, once]);
    if (!once) await holdRoman(page);
    page.once("dialog", d => d.accept());
    await button(page, "基礎練習の記録を消す").click();
    if (!once) {
      await page.keyboard.press("Shift+Digit2");
      await page.evaluate(() => window.release());
      await page.evaluate(() => navigator.locks.request("dakenbu_training_v1", () => {}));
    }
    await page.getByRole("alert").first().waitFor();
    const message = await page.locator(".drill").innerText();
    assert.doesNotMatch(message, /もう一度消去/);
    assert.match(message, after ? /履歴を消去しましたが/ : /履歴は消去していません/);
    assert.equal(await button(page, "5級の力だめし").count(), 0);
    assert.equal(await reread(page).count(), 1);
    if (!once) {
      await switchKana(page);
      const text = await page.locator(".drill").innerText();
      assert.match(text, after ? /履歴を消去しましたが/ : /履歴は消去していません/);
      assert.match(text, /英字・ローマ字.*切り替えて.*読み直し/);
      await roman(page).click();
    }
    await page.evaluate(() => { window.block = false; });
    await reread(page).click();
    await button(page, "5級の力だめし").waitFor();
    assert.equal(await button(page, "5級の力だめし").isDisabled(), after);
    assert.equal(await page.evaluate(() => window.markers), Number(after));
    if (after) assert.equal((await saved(page, romanKey)).state, "cleared");
    else assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
    await button(page, after ? "仮入部を始める" : "5級の力だめし").click();
    await page.locator(".drill-spelling input:focus").waitFor();
  });
}

test("英字の履歴を消去している間も再読み込みを待ち、完了後に消去済みの一覧を開く", async t => {
  const page = await visit(t);
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjfj");
  await button(page, "練習一覧へ").click();
  await holdRoman(page);
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  page.once("dialog", d => d.accept());
  await button(page, "基礎練習の記録を消す").click();
  await page.route(gatePath, route => route.fulfill({ json: { version: "0".repeat(64) } }), { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.getByText(/基礎練習のお題が更新/).waitFor();
  assert.equal(await reload(page).count() + await discard(page).count(), 0);
  await page.getByText(/履歴を消しています/).waitFor();
  await page.evaluate(() => window.release());
  await reload(page).click();
  await checkList(page, "roman");
  assert.ok(await button(page, "5級の力だめし").isDisabled());
});

for (const fail of [false, true]) test("保存待ちの仮入部を別タブの設定変更で失わない。完了の保存 " + !fail, async t => {
  const page = await visit(t, { init: blockWrites });
  const peer = await visit(t, { context: page.context() });
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await holdRoman(page);
  await page.evaluate(([key, fail]) => {
    window.block = fail;
    window.addEventListener("storage", event => {
      if (event.key === key) window.sawSetting = true;
    });
  }, [romanKey, fail]);
  await page.keyboard.type("fjjffjfj");
  await page.getByText(/進捗を保存しています/).waitFor();
  assert.equal(await advance(page).count(), 0);
  await peer.evaluate(key => {
    const p = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...p, guide: false }));
  }, romanKey);
  await page.waitForFunction(() => window.sawSetting);
  await page.route(gatePath, route => route.fulfill({ json: { kanaVersion: "0".repeat(64) } }));
  await switchKana(page);
  await page.getByText(/かな入力のお題が更新/).waitFor();
  await page.getByText(/進捗を保存しています/).waitFor();
  await page.evaluate(() => window.release());
  await (fail ? retry(page) : reload(page)).waitFor();
  await roman(page).click();
  if (fail) await retryResult(page).waitFor();
  else {
    await button(page, "練習一覧へ").click();
    assert.ok(await button(page, "5級の力だめし").isEnabled());
  }
  const after = await saved(page, romanKey);
  assert.deepEqual(after.completed, fail ? [] : ["intro"]);
  assert.equal(after.guide, false);
});

for (const locked of [true, false]) test("かなから戻っても英字の結果と安全な選択肢が残る ロックあり " + locked, async t => {
  const page = await visit(t, { init: blockWrites });
  if (!locked) await page.evaluate(() => Object.defineProperty(navigator, "locks", { value: undefined }));
  await failTrial(page);
  const title = await page.locator("#training-result").innerText();
  const failures = await page.evaluate(() => window.failures);
  await switchKana(page);
  await roman(page).click();
  assert.equal(await page.locator("#training-result").innerText(), title);
  assert.equal(await advance(page).count(), 0);
  assert.equal(await retryResult(page).count(), Number(locked));
  assert.equal(await page.evaluate(() => window.failures), failures);
  if (!locked) {
    assert.match(await page.locator(".drill").innerText(), /上書き.*この画面では保存し直せません/);
    page.once("dialog", d => d.dismiss());
    await leaveResult(page).click();
    assert.equal(await page.locator("#training-result").innerText(), title);
    assert.equal(await saved(page, romanKey), null);
    return;
  }
  await page.evaluate(() => { window.block = false; });
  await retryResult(page).click();
  await advance(page).waitFor();
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  await page.keyboard.press("Space");
  await page.locator(".drill-spelling input:focus").waitFor();
});

for (const fault of ["進捗", "書き込みの調整"]) test("保存先を確認できない結果はかな往復後も読み直すまで再保存を案内しない " + fault, async t => {
  const page = await visit(t);
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.evaluate(() => navigator.locks.request("dakenbu_training_v1", () => {}));
  await page.evaluate(([key, reason]) => {
    const value = localStorage.getItem(key);
    const request = navigator.locks.request.bind(navigator.locks);
    const set = Storage.prototype.setItem;
    window.writes = 0;
    Storage.prototype.setItem = function (k, v) {
      if (/^dakenbu_training_v[12]$/.test(k)) window.writes++;
      return set.call(this, k, v);
    };
    if (reason === "進捗") set.call(localStorage, key, "{broken");
    else navigator.locks.request = (name, ...args) => name === "dakenbu_training_v1"
      ? Promise.reject(Error("unavailable")) : request(name, ...args);
    window.restore = () => {
      navigator.locks.request = request;
      set.call(localStorage, key, value);
    };
  }, [romanKey, fault]);
  await page.keyboard.type("fjjffjfj");
  await leaveResult(page).waitFor();
  await switchKana(page);
  await roman(page).click();
  await leaveResult(page).waitFor();
  assert.equal(await retryResult(page).count(), 0);
  assert.match(await page.locator(".drill").innerText(), /保存先を確認できません/);
  await reread(page).click();
  await reread(page).waitFor();
  assert.equal(await page.evaluate(() => window.writes), 0);
  await discoverUpdate(page);
  assert.equal(await retry(page).count() + await reload(page).count(), 0);
  await confirmLoss(page, false);
  await page.evaluate(() => window.restore());
  await reread(page).click();
  await retry(page).waitFor();
  assert.equal(await page.evaluate(() => window.writes), 0);
  await retry(page).click();
  await reload(page).waitFor();
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
});

for (const clear of [false, true]) test("結果の破棄を取り消したときも確認できない保存先を読み直す 消去 " + clear, async t => {
  const page = await visit(t, { init: blockWrites });
  await failTrial(page);
  await retryResult(page).waitFor();
  await page.evaluate(key => {
    window.block = false;
    const { getItem, setItem } = Storage.prototype;
    window.denied = true;
    window.writes = 0;
    Storage.prototype.getItem = function (k) {
      if (window.denied && k === key) throw Error("blocked");
      return getItem.call(this, k);
    };
    Storage.prototype.setItem = function (k, v) {
      if (/^dakenbu_training_v[12]$/.test(k)) window.writes++;
      return setItem.call(this, k, v);
    };
    window.recover = erase => {
      if (erase) setItem.call(localStorage, key, JSON.stringify({ state: "cleared", generation: "000000000001" }));
      window.denied = false;
    };
  }, romanKey);
  if (clear) {
    // Simulate a missed storage event and discover the deletion only on recheck.
    await retryResult(page).click();
    await reread(page).waitFor();
  } else {
    page.once("dialog", d => d.dismiss());
    await leaveResult(page).click();
    assert.equal(await retryResult(page).count(), 0);
    assert.equal(await page.locator("#training-result").count(), 1);
  }
  await page.evaluate(erase => window.recover(erase), clear);
  await reread(page).click();
  if (clear) {
    await button(page, "仮入部を始める").waitFor();
    await page.getByText(/練習履歴が消去されました/).waitFor();
    assert.doesNotMatch(await page.locator(".drill").innerText(), /未保存の変更|保存できません/);
    assert.equal(await page.evaluate(() => window.writes), 0);
    assert.equal((await saved(page, romanKey)).state, "cleared");
  } else {
    await retryResult(page).waitFor();
    assert.equal(await page.evaluate(() => window.writes), 0);
    await retryResult(page).click();
    await advance(page).waitFor();
    assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  }
});

test("未保存の結果があれば旧形式の変更通知でも保存先の案内を更新する", async t => {
  const page = await visit(t, { init: blockWrites });
  const peer = await visit(t, { context: page.context() });
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.evaluate(() => navigator.locks.request("dakenbu_training_v1", () => {}));
  const old = "dakenbu_training_v1";
  const previous = await saved(page, romanKey);
  await page.evaluate(() => { window.block = true; });
  await page.keyboard.type("fjjffjfj");
  await retryResult(page).waitFor();
  const failures = await page.evaluate(key => {
    const get = Storage.prototype.getItem;
    window.addEventListener("storage", e => { if (e.key === key) window.received = true; });
    // The other tab writes valid data. Only this reader sees damaged v1.
    window.deny = true;
    Storage.prototype.getItem = function (k) {
      if (window.deny && k === key) return "{broken";
      return get.call(this, k);
    };
    return window.failures;
  }, old);
  await peer.evaluate(key => {
    const prior = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...prior, guide: !prior.guide }));
  }, old);
  await page.waitForFunction(() => window.received);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await retryResult(page).count(), 0);
  assert.equal(await reread(page).count(), 1);
  await discoverUpdate(page);
  assert.equal(await retry(page).count(), 0);
  await confirmLoss(page, false);
  await reread(page).click();
  await reread(page).waitFor();
  assert.equal(await page.evaluate(() => window.failures), failures);
  assert.deepEqual(await saved(page, romanKey), previous);
  await page.evaluate(() => { window.deny = false; window.block = false; });
  await reread(page).click();
  await retry(page).click();
  await reload(page).waitFor();
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
});

for (const onCancel of [false, true]) test("教材更新の表示と破棄の取消で保存先を再確認する 取消 " + onCancel, async t => {
  const page = await visit(t, { init: blockWrites, room: onCancel ? room : undefined });
  if (onCancel) {
    await page.locator('input[name="nickname"]').fill("部員");
    await page.locator('button[value="training"]').click();
  }
  await failTrial(page);
  if (onCancel) {
    await discoverUpdate(page);
    await retry(page).waitFor();
  } else await switchKana(page);
  const before = await page.evaluate(key => {
    const get = Storage.prototype.getItem;
    window.denied = true;
    Storage.prototype.getItem = function (k) {
      if (window.denied && k === key) throw Error("blocked");
      return get.call(this, k);
    };
    return window.failures;
  }, onCancel ? "dakenbu_member_lab" : romanKey);
  if (onCancel) await confirmLoss(page, false);
  else await update(page, task(page, "jk-trial"), "kanaVersion");
  await discard(page).waitFor();
  assert.equal(await retry(page).count(), 0);
  assert.match(await page.locator(".drill").innerText(), /保存先を確認できません/);
  await reread(page).click();
  await reread(page).waitFor();
  assert.equal(await page.evaluate(() => window.failures), before);
  await page.evaluate(() => { window.denied = false; window.block = false; });
  await reread(page).click();
  await retry(page).waitFor();
  const key = romanKey + (onCancel ? ":A" : "");
  assert.equal(await saved(page, key), null);
  await retry(page).click();
  await reload(page).waitFor();
  assert.deepEqual((await saved(page, key)).completed, ["intro"]);
});

test("ロックが使えない環境で英字の再保存は案内せず、破棄を取り消すと画面内に保つ", async t => {
  const page = await visit(t, { init: blockWrites });
  await page.evaluate(() => Object.defineProperty(navigator, "locks", { value: undefined }));
  await failTrial(page);
  await switchKana(page);
  await update(page, task(page, "jk-trial"), "kanaVersion");
  assert.equal(await retry(page).count(), 0);
  await page.getByText(/保存し直せません/).waitFor();
  await confirmLoss(page, false);
  await roman(page).click();
  await leaveResult(page).waitFor();
  assert.equal(await advance(page).count(), 0);
});

for (const success of [false, true]) test("履歴消去の世代を書き直す間は両方式で待ち、完了後に解除する。補修成功 " + success, async t => {
  const page = await visit(t);
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjfj");
  await button(page, "練習一覧へ").click();
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).completed.includes("intro"), romanKey);
  await page.evaluate(([key, success]) => {
    const write = Storage.prototype.setItem;
    const request = navigator.locks.request.bind(navigator.locks);
    let failed = false;
    Storage.prototype.setItem = function (k, value) {
      if (k === key && JSON.parse(value).state === "cleared" && (!failed || !success)) {
        failed = true;
        throw Error("blocked");
      }
      return write.call(this, k, value);
    };
    navigator.locks.request = async (name, ...args) => {
      if (failed && name === "dakenbu_training_v1") await new Promise(release => { window.release = release; });
      return request(name, ...args);
    };
  }, [romanKey, success]);
  page.once("dialog", d => d.accept());
  await button(page, "基礎練習の記録を消す").click();
  await page.waitForFunction(() => !!window.release);
  await page.route(gatePath, route => route.fulfill({ json: { version: "0".repeat(64), kanaVersion: "0".repeat(64) } }));
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.getByText(/基礎練習のお題が更新/).waitFor();
  assert.equal(await reload(page).count() + await discard(page).count(), 0);
  await switchKana(page);
  await page.getByText(/かな入力のお題が更新/).waitFor();
  assert.equal(await reload(page).count() + await discard(page).count(), 0);
  await page.evaluate(() => window.release());
  await reload(page).waitFor();
  assert.equal((await saved(page, romanKey)).state === "cleared", success);
  const partial = page.getByText(/履歴をリセットしました/);
  if (success) assert.match(await page.locator(".drill").innerText(), /履歴を消去しました。.*一覧/);
  assert.equal(await partial.count(), success ? 0 : 1);
  await roman(page).click();
  await reload(page).waitFor();
  assert.equal(await partial.count(), success ? 0 : 1);
});

test("合格の再保存は元の進捗が読み取れなければ書かず、復旧後に仮入部と5級合格を両方残す", async t => {
  const page = await visit(t, { init: blockWrites });
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjfj");
  await button(page, "練習一覧へ").click();
  await button(page, "5級の力だめし").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).resume === "test5", romanKey);
  await page.evaluate(() => { window.block = true; });
  for (let i = 0; i < 8; i++) await page.keyboard.type(await page.locator(".drill-spelling > div").innerText());
  await page.getByRole("heading", { name: "5級に合格しました" }).waitFor();
  await retryResult(page).waitFor();
  assert.equal(await advance(page).count(), 0);
  await switchKana(page);
  await update(page, task(page, "jk-trial"), "kanaVersion");
  const original = await saved(page, romanKey);
  const replace = data => page.evaluate(([k, p]) => {
    window.block = false;
    localStorage.setItem(k, JSON.stringify(p));
  }, [romanKey, data]);
  for (const invalid of [{ ...original, guide: "broken" }, { ...original, completed: [] }]) {
    await replace(invalid);
    await (invalid.guide === "broken" ? retry(page) : reread(page)).click();
    await page.evaluate(key => navigator.locks.request(key, () => {}), "dakenbu_training_v1");
    assert.deepEqual(await saved(page, romanKey), invalid);
    await discard(page).waitFor();
    await roman(page).click();
    await leaveResult(page).waitFor();
    assert.equal(await advance(page).count(), 0);
    await switchKana(page);
  }
  await replace(original);
  await reread(page).click();
  await retry(page).click();
  await reload(page).waitFor();
  const after = await saved(page, romanKey);
  assert.deepEqual(after.completed, ["intro"]);
  assert.deepEqual(after.exams.test5, ["guided"]);
});

test("更新を知った回の5級合格で仮入部の印が欠けても、結果を保持して復旧後に保存できる", async t => {
  const page = await visit(t);
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjfj");
  await button(page, "練習一覧へ").click();
  await button(page, "5級の力だめし").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).resume === "test5", romanKey);
  await page.route(gatePath, route => route.fulfill({ json: { version: "0".repeat(64) } }), { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.getByText(/教材が更新されました/).waitFor();
  const original = await saved(page, romanKey);
  const replace = p => page.evaluate(([key, data]) => localStorage.setItem(key, JSON.stringify(data)), [romanKey, p]);
  await replace({ ...original, completed: [] });
  for (let i = 0; i < 8; i++) await page.keyboard.type(await page.locator(".drill-spelling > div").innerText());
  await page.getByRole("heading", { name: "5級に合格しました" }).waitFor();
  await page.evaluate(() => navigator.locks.request("dakenbu_training_v1", () => {}));
  await reread(page).waitFor();
  assert.equal(await reload(page).count(), 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /4級.*開きました/);
  assert.deepEqual(await saved(page, romanKey), { ...original, completed: [] });
  await replace(original);
  await reread(page).click();
  await retry(page).click();
  await reload(page).waitFor();
  const after = await saved(page, romanKey);
  assert.deepEqual(after.completed, ["intro"]);
  assert.deepEqual(after.exams.test5, ["guided"]);
});

for (const damage of ["JSON", "absent"]) for (const viaPeer of [false, true])
test("ルーム履歴が壊れても消去とみなさず再保存を待つ " + damage + " 別タブからの通知 " + viaPeer, async t => {
  const key = romanKey + ":A";
  const page = await visit(t, { room, init: blockWrites });
  await page.locator('input[name="nickname"]').fill("部員");
  await page.locator('button[value="training"]').click();
  const peer = viaPeer ? await visit(t, { context: page.context() }) : page;
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k))?.historyId, key);
  const before = await saved(page, key);
  await page.evaluate(() => { window.block = true; });
  await page.keyboard.type("fjjffjfj");
  await retryResult(page).waitFor();
  assert.equal(await advance(page).count(), 0);
  await discoverUpdate(page);
  await page.evaluate(k => {
    window.block = false;
    window.addEventListener("storage", event => { if (event.key === k) window.sawDamage = true; });
  }, key);
  const broken = damage === "JSON" ? "{broken" : JSON.stringify({ ...before, state: damage });
  await peer.evaluate(([k, value]) => localStorage.setItem(k, value), [key, broken]);
  if (viaPeer) await page.waitForFunction(() => window.sawDamage);
  assert.equal(await reload(page).count(), 0);
  await (viaPeer ? reread(page) : retry(page)).click();
  await page.evaluate(() => navigator.locks.request("dakenbu_training_v1:A", () => {}));
  assert.equal(await page.evaluate(k => localStorage.getItem(k), key), broken);
  assert.equal(await reload(page).count(), 0);
  await discard(page).waitFor();
  await page.evaluate(([k, p]) => localStorage.setItem(k, JSON.stringify(p)), [key, before]);
  await reread(page).click();
  await retry(page).click();
  await reload(page).waitFor();
  const after = await saved(page, key);
  assert.equal(after.historyId, before.historyId);
  assert.deepEqual(after.completed, ["intro"]);
  await reload(page).click();
  await checkList(page, "roman");
  assert.ok(await button(page, "5級の力だめし").isEnabled());
});

for (const damage of ["消去の判定", "合格印"]) test("履歴の一部が壊れたら更新前の再保存を待つ。復旧後に仮入部と合格を残す " + damage, async t => {
  const page = await visit(t, { init: blockWrites });
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k))?.resume === "intro", romanKey);
  const original = await saved(page, romanKey);
  const previous = { ...original, completed: ["intro"], exams: { ...original.exams, test5: ["guided"] } };
  const damaged = damage === "消去の判定"
    ? { ...previous, legacyHistory: { local: [null], exams: [] } }
    : { ...previous, exams: { ...previous.exams, test5: ["guided", "broken"] } };
  await page.evaluate(() => { window.block = true; });
  await page.keyboard.type("fjjffjfj");
  await retryResult(page).waitFor();
  assert.equal(await advance(page).count(), 0);
  await discoverUpdate(page);
  const replace = p => page.evaluate(([key, data]) => {
    window.block = false;
    localStorage.setItem(key, JSON.stringify(data));
  }, [romanKey, p]);
  await replace(damaged);
  await retry(page).click();
  await page.evaluate(() => navigator.locks.request("dakenbu_training_v1", () => {}));
  assert.deepEqual(await saved(page, romanKey), damaged);
  assert.equal(await reload(page).count(), 0);
  await discard(page).waitFor();
  await replace(previous);
  await reread(page).click();
  await retry(page).click();
  await reload(page).waitFor();
  const after = await saved(page, romanKey);
  assert.equal(after.lastMisses.intro, 0);
  assert.deepEqual(after.exams.test5, ["guided"]);
  await reload(page).click();
  await checkList(page, "roman");
  assert.ok(await button(page, "4級の力だめし").isEnabled());
});

test("教材更新後に旧形式だけ読めなくても5級を開始し、上書きせず復旧後に合格を保存する", async t => {
  const page = await visit(t);
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjfj");
  await button(page, "練習一覧へ").click();
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).completed.includes("intro"), romanKey);
  const exam = button(page, "5級の力だめし");
  await update(page, exam);
  const previous = await saved(page, romanKey);
  const oldKey = "dakenbu_training_v1";
  const original = await page.evaluate(k => localStorage.getItem(k), oldKey);
  await page.evaluate(k => localStorage.setItem(k, "{broken"), oldKey);
  await reload(page).click();
  await checkList(page, "roman");
  assert.ok(await exam.isEnabled());
  await exam.click();
  await page.locator(".drill-spelling input:focus").or(page.getByText(/練習の記録が変わりました/)).waitFor();
  assert.ok(await page.locator(".drill-spelling input:focus").isVisible());
  await page.getByText(/進捗を保存できません/).waitFor();
  await page.route(gatePath, route => route.fulfill({ json: { version: "0".repeat(64) } }), { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.getByText(/今の課題は最後まで打てます/).waitFor();
  for (let i = 0; i < 8; i++) await page.keyboard.type(await page.locator(".drill-spelling > div").innerText());
  await page.getByRole("heading", { name: "5級に合格しました" }).waitFor();
  await reread(page).click();
  await page.evaluate(k => navigator.locks.request(k, () => {}), oldKey);
  await discard(page).waitFor();
  assert.deepEqual(await saved(page, romanKey), previous);
  assert.equal(await page.evaluate(k => localStorage.getItem(k), oldKey), "{broken");
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [oldKey, original]);
  await reread(page).click();
  await retry(page).click();
  await reload(page).waitFor();
  const after = await saved(page, romanKey);
  assert.deepEqual(after.completed, ["intro"]);
  assert.deepEqual(after.exams.test5, ["guided"]);
  await reload(page).click();
  await checkList(page, "roman");
  assert.ok(await button(page, "4級の力だめし").isEnabled());
});

function denyRead() {
  const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
  window.blockRead = true;
  window.writes = 0;
  Storage.prototype.getItem = function (k) {
    if (window.blockRead && k.startsWith("dakenbu_training_v2")) throw Error("blocked");
    return get.call(this, k);
  };
  Storage.prototype.setItem = function (k, v) {
    if (/^dakenbu_training_v[12]/.test(k)) window.writes++;
    return set.call(this, k, v);
  };
}

for (const first of ["教材更新", "進捗エラー"]) test("教材更新と進捗エラーの案内を両方残す 先に" + first, async t => {
  const page = await visit(t, { init: denyRead });
  await reread(page).waitFor();
  if (first === "教材更新") {
    await page.evaluate(() => { window.blockRead = false; });
    await reread(page).click();
    await button(page, "仮入部を始める").waitFor();
    await discoverUpdate(page);
    await page.evaluate(key => {
      window.blockRead = true;
      window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage, newValue: "{}" }));
    }, romanKey);
  } else await discoverUpdate(page);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await button(page, "仮入部を始める").count(), 0);
  assert.equal(await reread(page).count(), 1);
  assert.equal(await reload(page).count(), 1);
  assert.match(await page.locator(".drill").innerText(), /進捗を読み込めませんでした/);
  await page.evaluate(() => { window.blockRead = false; });
  await reread(page).click();
  assert.equal(await reread(page).count(), 0);
  assert.equal(await page.evaluate(() => window.writes), 0);
  assert.equal(await button(page, "仮入部を始める").count(), 0);
  await Promise.all([page.waitForEvent("domcontentloaded"), reload(page).click()]);
  await reread(page).waitFor();
  await page.evaluate(() => { window.blockRead = false; });
  await reread(page).click();
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
});

for (const member of [false, true]) test("最後の打鍵で同期保存中に変更を検知したら結果を復活させない 交代 " + member, async t => {
  const page = await visit(t, { room: member ? room : undefined });
  if (member) {
    await page.locator('input[name="nickname"]').fill("部員");
    await page.locator('button[value="training"]').click();
  }
  const key = romanKey + (member ? ":A" : "");
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjf");
  await page.evaluate(k => navigator.locks.request(k.replace("v2", "v1"), () => {}), key);
  const stored = await page.evaluate(([key, member]) => {
    Object.defineProperty(navigator, "locks", { value: undefined });
    const fail = member ? "dakenbu_member_lab" : key;
    if (member) localStorage.setItem(fail, JSON.stringify({ nickname: "部員B", anonymousToken: "test-only-B" }));
    else {
      localStorage.removeItem(key.replace("v2", "v1"));
      localStorage.setItem(key, JSON.stringify({ state: "cleared", generation: "000000000001" }));
    }
    const before = localStorage.getItem(key);
    const { getItem, setItem } = Storage.prototype;
    window.writes = 0;
    let once = true;
    Storage.prototype.getItem = function (k) {
      if (k === fail && once) { once = false; throw Error("unavailable"); }
      return getItem.call(this, k);
    };
    Storage.prototype.setItem = function (k, v) {
      if (/^dakenbu_training_v[12]/.test(k)) window.writes++;
      return setItem.call(this, k, v);
    };
    return before;
  }, [key, member]);
  await page.keyboard.type("j");
  await page.getByText(member ? /未保存の結果は引き継ぎません/ : /練習履歴が消去されました/).waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await advance(page).count() + await retryResult(page).count() + await leaveResult(page).count(), 0);
  if (member) assert.equal(await page.locator('input[name="nickname"]').count(), 1);
  else assert.equal(await button(page, "仮入部を始める").count(), 1);
  assert.equal(await page.evaluate(() => window.writes), 0);
  assert.equal(await page.evaluate(k => localStorage.getItem(k), key), stored);
});

for (const inRoom of [false, true]) test("進捗を読めなければ開始せず、再確認だけでは保存しない ルーム " + inRoom, async t => {
  const page = await visit(t, { init: denyRead, width: 320, height: 640, room: inRoom ? room : undefined });
  const score = "dakenbu_training_retry:A:test5";
  if (inRoom) {
    await page.evaluate(k => sessionStorage.setItem(k, JSON.stringify({ correctKeys: 40, missKeys: 1, guided: false })), score);
    await page.locator('input[name="nickname"]').fill("部員");
    await page.locator('button[value="training"]').click();
  }
  await page.locator(".drill").waitFor();
  assert.equal(await button(page, "仮入部を始める").count(), 0);
  await reread(page).click();
  assert.ok(await reread(page).isVisible());
  assert.equal(await page.locator(".drill-spelling").count(), 0);
  if (inRoom) assert.ok(await page.evaluate(k => !!sessionStorage.getItem(k), score));
  assert.equal(await page.evaluate(() => window.writes), 0);
  await page.evaluate(() => { window.blockRead = false; });
  await reread(page).click();
  await button(page, "仮入部を始める").waitFor();
  assert.equal(await page.evaluate(() => window.writes), 0);
  assert.equal(await reread(page).count(), 0);
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
});

test("課題を選んだときだけ読めなければ、読み直した後に選び直せる", async t => {
  const page = await visit(t, { init: () => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (k) {
      if (window.block && k === "dakenbu_training_v2") throw Error("blocked");
      return get.call(this, k);
    };
  } });
  const begin = button(page, "仮入部を始める");
  await begin.waitFor();
  await page.evaluate(() => { window.block = true; });
  await begin.click();
  await reread(page).waitFor();
  assert.equal(await page.locator(".drill-spelling").count(), 0);
  await page.evaluate(() => { window.block = false; });
  assert.equal(await saved(page, romanKey), null);
  await reread(page).click();
  await begin.click();
  await page.locator(".drill-spelling input:focus").waitFor();
});

for (const drop of [true, false]) test("未保存の回は次に進めず、破棄の確認か再保存を選べる 破棄 " + drop, async t => {
  const page = await visit(t, { init: blockWrites, width: 320, height: 640 });
  await failTrial(page);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.keyboard.press("Space");
  assert.equal(await page.locator(".drill-spelling").count(), 0);
  page.once("dialog", dialog => dialog.dismiss());
  await leaveResult(page).click();
  await retryResult(page).waitFor();
  assert.equal(await saved(page, romanKey), null);
  if (drop) {
    page.once("dialog", dialog => dialog.accept());
    await leaveResult(page).click();
    await button(page, "仮入部を始める").waitFor();
    assert.ok(await button(page, "5級の力だめし").isDisabled());
    assert.equal(await saved(page, romanKey), null);
    return;
  }
  await retryResult(page).click();
  await retryResult(page).waitFor();
  await page.evaluate(() => { window.block = false; });
  await holdRoman(page);
  await retryResult(page).click();
  await page.getByText(/進捗を保存しています/).waitFor();
  assert.equal(await advance(page).count() + await leaveResult(page).count(), 0);
  await page.evaluate(() => window.release());
  await advance(page).waitFor();
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  assert.equal(await retryResult(page).count(), 0);
  await page.keyboard.press("Space");
  await page.locator(".drill-spelling input:focus").waitFor();
});

test("保存中のSpace連打と長押しを持ち越さず、保存後に1回押すと次の課題へ進む", async t => {
  const page = await visit(t);
  await button(page, "仮入部を始める").click();
  const field = page.locator(".drill-spelling input:focus");
  await field.waitFor();
  await holdRoman(page);
  await page.keyboard.type("fjjffjfj");
  await page.getByText(/進捗を保存しています/).waitFor();
  for (let i = 0; i < 3; i++) await page.keyboard.press("Space");
  await page.keyboard.down("Space");
  assert.equal(await field.count() + await advance(page).count(), 0);
  await page.evaluate(() => window.release());
  const next = page.locator("button[aria-describedby=training-result]:focus");
  await next.waitFor();
  await page.keyboard.down("Space"); // auto-repeat after the focus moved
  await page.keyboard.up("Space");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(await next.isVisible());
  assert.equal(await field.count(), 0);
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  await page.keyboard.press("Space");
  await field.waitFor();
  assert.equal(await page.locator("#training-result").count(), 0);
});

for (const key of ["dakenbu_training_v1", romanKey]) test("結果を書けた直後の読取失敗で破棄や再保存を求めない " + key, async t => {
  const page = await visit(t, { init: () => {
    const { getItem, setItem } = Storage.prototype;
    Storage.prototype.setItem = function (name, value) {
      setItem.call(this, name, value);
      if (name === "dakenbu_training_v2" && JSON.parse(value).completed?.includes("intro")) window.finished = true;
    };
    Storage.prototype.getItem = function (name) {
      if (window.finished && name === window.problem && !window.failed) {
        window.failed = true;
        throw Error("unavailable");
      }
      return getItem.call(this, name);
    };
  } });
  await page.evaluate(k => { window.problem = k; }, key);
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjfj");
  await advance(page).waitFor();
  assert.equal(await page.evaluate(() => window.failed), true);
  assert.equal(await retryResult(page).count() + await leaveResult(page).count(), 0);
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  await page.keyboard.press("Space");
  await page.locator(".drill-spelling input:focus").waitFor();
});

test("ルーム入室者の確認ができない間は再保存せず、確認できれば打ち直しなしで保存する", async t => {
  const page = await visit(t, { room, init: blockWrites });
  await page.locator('input[name="nickname"]').fill("部員");
  await page.locator('button[value="training"]').click();
  await failTrial(page);
  await page.evaluate(() => {
    window.block = false;
    window.denyMember = true;
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (window.denyMember && key === "dakenbu_member_lab") throw Error("unavailable");
      return get.call(this, key);
    };
  });
  await retryResult(page).click();
  await page.evaluate(() => navigator.locks.request("dakenbu_training_v1:A", () => {}));
  assert.equal(await saved(page, romanKey + ":A"), null);
  await reread(page).waitFor();
  await page.evaluate(() => { window.denyMember = false; });
  await reread(page).click();
  assert.equal(await saved(page, romanKey + ":A"), null);
  await retryResult(page).click();
  await advance(page).waitFor();
  assert.deepEqual((await saved(page, romanKey + ":A")).completed, ["intro"]);
});

test("開始位置の失敗は結果の保存待ちの間に知らせ、結果を保存できたら警告を消す", async t => {
  const page = await visit(t, { init: blockWrites });
  await checkList(page, "roman");
  await page.evaluate(() => {
    window.writes = [];
    const request = navigator.locks.request.bind(navigator.locks);
    navigator.locks.request = (key, write) => key !== "dakenbu_training_v1" ? request(key, write)
      : new Promise(resolve => { window.writes.push(() => resolve(write())); });
    window.block = true;
  });
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjfj");
  await page.waitForFunction(() => window.writes.length === 2);
  await page.evaluate(() => window.writes.shift()());
  await page.getByText(/進捗を保存できません|開始位置を保存できません/).waitFor({ timeout: 4000 });
  assert.equal(await advance(page).count(), 0);
  await page.evaluate(() => { window.block = false; window.writes.shift()(); });
  await advance(page).waitFor();
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  assert.doesNotMatch(await page.locator(".drill").innerText(), /保存できません/);
});

test("かなの画面でも英字の消去後に進捗を確認できなければ読み直す手順を案内する", async t => {
  const page = await visit(t, { init: blockWrites });
  await failTrial(page);
  await switchKana(page);
  await page.evaluate(key => {
    window.block = false;
    const get = Storage.prototype.getItem;
    window.deny = true;
    Storage.prototype.getItem = function (k) {
      if (window.deny && k === key) throw Error("blocked");
      return get.call(this, k);
    };
    const newValue = JSON.stringify({ state: "cleared", generation: "000000000001" });
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: localStorage }));
  }, romanKey);
  const interruption = page.getByText(/練習履歴が消去されました/);
  await interruption.waitFor();
  assert.match(await interruption.innerText(), /進捗を読み込めません.*英字・ローマ字.*読み直/);
  await roman(page).click();
  await reread(page).waitFor();
  await page.evaluate(() => { window.deny = false; });
  await reread(page).click();
  await button(page, "仮入部を始める").waitFor();
  assert.equal(await retryResult(page).count() + await advance(page).count(), 0);
  assert.equal((await saved(page, romanKey)).state, "cleared");
});

test("未保存の間に旧画面の履歴の作成と消去をまとめて検知したら再保存させない", async t => {
  const page = await visit(t, { init: () => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, value) {
      if (!window.recovered && /^dakenbu_training_v[12]$/.test(k)) throw Error("quota");
      return set.call(this, k, value);
    };
    window.queue = [];
    const add = window.addEventListener.bind(window);
    window.addEventListener = (type, listener, options) => {
      if (type !== "storage") return add(type, listener, options);
      add(type, event => {
        if (event.key !== "dakenbu_training_v1") return listener.call(window, event);
        window.queue.push(() => listener.call(window, event));
      }, options);
    };
    add("storage", event => {
      if (event.key === "dakenbu_training_v1" && event.newValue === null) window.received = true;
    });
  } });
  await failTrial(page);
  const peer = await visit(t, { context: page.context() });
  const old = "dakenbu_training_v1";
  await peer.evaluate(k => {
    localStorage.setItem(k, JSON.stringify({ guide: true, completed: [], exams: {}, resume: null }));
    localStorage.removeItem(k);
  }, old);
  await page.waitForFunction(() => window.received);
  await page.evaluate(() => {
    window.recovered = true;
    for (const send of window.queue) send();
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const offered = await retryResult(page).isVisible();
  if (offered) {
    await retryResult(page).click();
    await page.evaluate(() => navigator.locks.request("dakenbu_training_v1", () => {}));
  }
  assert.equal(await saved(page, romanKey), null);
  assert.equal(offered, false);
  await page.getByText(/練習履歴が消去されました/).waitFor();
});

test("進捗を読めない間に旧画面で消去し、空の履歴を読み直せたら開始できる", async t => {
  const page = await visit(t, { init: denyRead });
  await reread(page).waitFor();
  const peer = await visit(t, { context: page.context() });
  await peer.evaluate(() => {
    const key = "dakenbu_training_v1";
    localStorage.setItem(key, JSON.stringify({ guide: true, completed: [], resume: null, exams: {} }));
    localStorage.removeItem(key);
  });
  await page.getByText(/練習履歴が消去されました/).waitFor();
  await page.evaluate(() => { window.blockRead = false; });
  await reread(page).click();
  assert.equal(await reread(page).count(), 0);
  assert.equal(await page.evaluate(() => window.writes), 0);
  await finishTrial(page);
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
});

for (const phase of ["保存直後", "一覧へ戻る前"]) test("結果の保存後に読めなくなったら一覧で再確認する " + phase, async t => {
  const page = await visit(t, { init: () => {
    const { getItem, setItem } = Storage.prototype;
    Storage.prototype.setItem = function (key, value) {
      setItem.call(this, key, value);
      if (window.onSave && key === "dakenbu_training_v2" && JSON.parse(value).completed?.includes("intro")) window.blocked = true;
    };
    Storage.prototype.getItem = function (key) {
      if (window.blocked && key === "dakenbu_training_v2") throw Error("unavailable");
      return getItem.call(this, key);
    };
  } });
  await page.evaluate(early => { window.onSave = early; }, phase === "保存直後");
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjfj");
  await advance(page).waitFor();
  await page.evaluate(() => { window.blocked = true; });
  await button(page, "練習一覧へ").click();
  assert.ok(await reread(page).isVisible());
  assert.equal(await button(page, "5級の力だめし").count(), 0);
  assert.equal(await retryResult(page).count() + await leaveResult(page).count(), 0);
  await page.evaluate(() => { window.blocked = false; });
  await reread(page).click();
  assert.ok(await button(page, "5級の力だめし").isEnabled());
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
});

for (const phase of ["方式を戻す", "配列を選ぶ"]) test("英字一覧で進捗を読めなくなったら課題を選ぶ前に知らせる " + phase, async t => {
  const page = await visit(t, { init: () => {
    const { getItem, setItem } = Storage.prototype;
    window.writes = 0;
    Storage.prototype.getItem = function (key) {
      if (window.blocked && key === "dakenbu_training_v2") throw Error("unavailable");
      return getItem.call(this, key);
    };
    Storage.prototype.setItem = function (key, value) {
      if (/^dakenbu_training_v[12]$/.test(key)) window.writes++;
      return setItem.call(this, key, value);
    };
  } });
  await checkList(page, "roman");
  if (phase === "方式を戻す") await switchKana(page);
  await page.evaluate(() => { window.blocked = true; });
  if (phase === "方式を戻す") await roman(page).click();
  else await page.getByRole("slider", { name: "キーボード配列" }).press("ArrowRight");
  await page.evaluate(() => navigator.locks.request("dakenbu_training_v1", () => {}));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(await reread(page).isVisible());
  assert.equal(await button(page, "仮入部を始める").count(), 0);
  assert.equal(await page.evaluate(() => window.writes), 0);
  await page.evaluate(() => { window.blocked = false; });
  await reread(page).click();
  await checkList(page, "roman");
  assert.equal(await page.evaluate(() => window.writes), 0);
  if (phase === "配列を選ぶ") {
    assert.equal(await page.getByRole("slider", { name: "キーボード配列" }).getAttribute("aria-valuetext"), "英語 US");
    await button(page, "練習設定を保存し直す").click();
    await page.waitForFunction(k => JSON.parse(localStorage.getItem(k))?.layout === "us", romanKey);
  }
  await finishTrial(page);
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
});

for (const done of [false, true]) for (const cleared of [false, true]) {
  test("壊れた履歴を読んでも消去通知の有無で中断を判断する 完了 " + done + " 消去 " + cleared, async t => {
    const page = await visit(t, { init: blockWrites });
    if (done) await failTrial(page);
    else {
      await page.evaluate(() => { window.block = true; });
      await button(page, "仮入部を始める").click();
      await page.locator(".drill-spelling input:focus").waitFor();
    }
    await page.evaluate(() => navigator.locks.request("dakenbu_training_v1", () => {}));
    assert.equal(await saved(page, "dakenbu_training_v1"), null);
    const failures = await page.evaluate(() => window.failures);
    await page.evaluate(([key, cleared]) => {
      // Deliver the notification after the next change has already
      // damaged the record. Corruption alone cannot prove a deletion.
      window.block = false;
      localStorage.setItem(key, "{broken");
      window.block = true;
      const marker = JSON.stringify({ generation: "000000000001", state: "cleared" });
      if (cleared) window.dispatchEvent(new StorageEvent("storage", { key, newValue: marker, storageArea: localStorage }));
      window.dispatchEvent(new StorageEvent("storage", { key, oldValue: cleared ? marker : null,
        newValue: "{broken", storageArea: localStorage }));
    }, [romanKey, cleared]);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await retryResult(page).count(), 0);
    assert.equal(await leaveResult(page).count(), Number(done && !cleared));
    assert.equal(await page.locator(".drill-spelling input").count(), Number(!done && !cleared));
    assert.equal(await page.getByText(/練習履歴が消去されました/).count(), Number(cleared));
    assert.equal(await reread(page).count(), Number(cleared || done));
    assert.equal(await button(page, "基礎練習の記録を消す").count(), 0);
    assert.equal(await page.evaluate(() => window.failures), failures);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), romanKey), "{broken");
  });
}

test("旧画面の履歴を移せないときも破棄の確認で一覧に戻れる", async t => {
  const page = await visit(t, { init: () => {
    localStorage.setItem("dakenbu_training_v1", JSON.stringify({ guide: true, completed: [], resume: null, exams: {} }));
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "dakenbu_training_v2") throw Error("quota");
      return set.call(this, key, value);
    };
  } });
  await failTrial(page);
  page.once("dialog", dialog => dialog.dismiss());
  await leaveResult(page).click();
  await retryResult(page).waitFor();
  page.once("dialog", dialog => dialog.accept());
  await leaveResult(page).click();
  await page.evaluate(() => navigator.locks.request("dakenbu_training_v1", () => {}));
  assert.equal(await leaveResult(page).count(), 0);
  await button(page, "仮入部を始める").waitFor();
  assert.deepEqual((await saved(page, "dakenbu_training_v1")).completed, []);
  assert.equal(await saved(page, romanKey), null);
});

test("教材の確認待ちに一覧の再読が一度失敗しても、開始時に復旧したらSpaceで進める", async t => {
  const page = await visit(t, { init: () => {
    const { getItem, setItem } = Storage.prototype;
    Storage.prototype.setItem = function (key, raw) {
      setItem.call(this, key, raw);
      if (key === "dakenbu_training_v2" && JSON.parse(raw).layout === "us" && !window.failed) window.denyNext = true;
    };
    Storage.prototype.getItem = function (key) {
      if (key === "dakenbu_training_v2" && window.denyNext) {
        window.denyNext = false;
        window.failed = true;
        throw Error("unavailable");
      }
      return getItem.call(this, key);
    };
  } });
  await checkList(page, "roman");
  const gate = await nextVersion(page);
  await holdRoman(page);
  await page.getByRole("slider", { name: "キーボード配列" }).press("ArrowRight");
  await button(page, "仮入部を始める").click();
  const request = await gate.intercepted;
  await page.evaluate(() => window.release());
  await page.waitForFunction(() => window.failed);
  await reread(page).waitFor();
  await request.fulfill({ json: currentVersions });
  const field = page.locator(".drill-spelling input:focus");
  await field.waitFor();
  await page.keyboard.type("fjjffjfj");
  await page.locator("button[aria-describedby=training-result]:focus").waitFor();
  await page.keyboard.press("Space");
  await field.waitFor({ timeout: 4500 });
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
});

for (const fresh of [false, true]) test("初回の保存失敗中に消去印を受信したら、履歴番号が初期値でも中断する 新しい記録 " + fresh, async t => {
  const page = await visit(t, { init: blockWrites });
  await failTrial(page);
  const next = { guide: true, completed: ["intro"], resume: "test5", exams: {} };
  await page.evaluate(([key, value]) => {
    window.block = false;
    if (value) {
      localStorage.setItem("dakenbu_training_v1", value);
      localStorage.setItem(key, value);
    }
    const marker = JSON.stringify({ generation: "000000000001", state: "cleared" });
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: marker, storageArea: localStorage }));
  }, [romanKey, fresh && JSON.stringify(next)]);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await retryResult(page).count(), 0);
  await page.getByText(/練習履歴が消去されました/).waitFor();
  if (fresh) {
    assert.deepEqual(await saved(page, romanKey), next);
    assert.equal(await button(page, "基礎練習の記録を消す").count(), 0);
    return;
  }
  assert.equal(await saved(page, romanKey), null);
  await finishTrial(page);
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
});

async function finishTrial(page) {
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjfj");
  await button(page, "練習一覧へ").click();
}

for (const task of ["開始前", "打鍵中", "保存待ち", "再保存待ち"]) for (const change of ["履歴消去", "全消去", "参加者交代"]) {
  test("別タブの変更で前の練習を保存せずに戻る " + task + " " + change, async t => {
    const inRoom = change === "参加者交代";
    const key = romanKey + (inRoom ? ":A" : "");
    const lock = key.replace("v2", "v1");
    const page = await visit(t, { room: inRoom ? room : undefined, init: blockWrites });
    if (inRoom) {
      await page.locator('input[name="nickname"]').fill("部員");
      await page.locator('button[value="training"]').click();
    }
    await checkList(page, "roman");
    const peer = await visit(t, { context: page.context() });
    const wait = () => page.evaluate(k => navigator.locks.request(k, () => {}), lock);
    const hold = () => page.evaluate(k => new Promise(ready => {
      navigator.locks.request(k, () => new Promise(release => { window.release = release; ready(); }));
    }), lock);
    const erase = () => peer.evaluate(([action, key, lock]) => {
      if (action === "参加者交代") {
        localStorage.setItem("dakenbu_member_lab", JSON.stringify({ nickname: "部員B", anonymousToken: "test-only-B" }));
      } else if (action === "全消去") localStorage.clear();
      else {
        localStorage.removeItem(lock);
        localStorage.setItem(key, JSON.stringify({ generation: "000000000001", state: "cleared" }));
      }
    }, [change, key, lock]);
    // Even a global clear of unrelated keys leaves an observable notification.
    await page.evaluate(() => localStorage.setItem("dakenbu_training_layout", "jis"));
    const begin = button(page, "仮入部を始める");
    const saving = task === "保存待ち" || task === "再保存待ち";
    const gate = task === "開始前" ? await nextVersion(page) : null;
    if (task === "再保存待ち") {
      await failTrial(page);
      await page.evaluate(() => { window.block = false; });
      await hold();
      await retryResult(page).click();
      await page.getByText(/進捗を保存しています/).waitFor();
    } else {
      await begin.click();
      if (!gate) {
        await page.locator(".drill-spelling input:focus").waitFor();
        await wait();
        if (saving) {
          await hold();
          await page.keyboard.type("fjjffjfj");
          await page.getByText(/進捗を保存しています/).waitFor();
        }
      }
    }
    const request = gate && await gate.intercepted;
    await erase();
    const notice = page.getByText(inRoom ? /未保存の結果は引き継ぎません/ : /練習履歴が消去されました/);
    await notice.waitFor();
    if (request) await request.fulfill({ json: currentVersions });
    if (saving) await page.evaluate(() => window.release());
    await wait();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator(".drill-spelling input").count(), 0);
    assert.equal(await retry(page).count() + await discard(page).count(), 0);
    assert.deepEqual((await saved(page, key))?.completed ?? [], []);
    if (inRoom) {
      await page.locator('input[name="nickname"]').waitFor();
      assert.equal(await saved(page, romanKey + ":B"), null);
    } else if (task === "再保存待ち") {
      assert.equal(await retryResult(page).count(), 0);
    } else {
      assert.ok(await button(page, "5級の力だめし").isDisabled());
      await finishTrial(page);
      await wait();
      assert.equal(await notice.count(), 0);
      assert.deepEqual((await saved(page, key)).completed, ["intro"]);
    }
  });
}

async function passFifth(page, roomPass = false) {
  await button(page, "5級の力だめし").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await finishFifth(page, roomPass);
}

async function finishFifth(page, roomPass = false) {
  for (let i = 0; i < 8; i++) await page.keyboard.type(await page.locator(".drill-spelling > div").innerText());
  await page.getByRole("heading", { name: "5級に合格しました" }).waitFor();
  if (roomPass) await page.getByText(/合格をルームに記録しました/).waitFor();
  await button(page, "練習一覧へ").click();
}

async function roomWithRetry(t, phase, saved = true, marks = ["solo"]) {
  const reports = [];
  const page = await visit(t, {
    width: 390, height: 844,
    room: (route, path) => {
      if (!path.endsWith("/training/passes")) return room(route, path);
      const { guided, correctKeys, missKeys, notifyTarget } = route.request().postDataJSON();
      reports.push({ guided, correctKeys, missKeys, notifyTarget });
      if (!saved && guided && reports.length === 1) return route.abort();
      return route.fulfill({ json: { status: "saved" } });
    },
    init: () => {
      localStorage.setItem("dakenbu_training_v1:A", JSON.stringify({
        guide: true, completed: ["intro"], resume: "middle", exams: { test5: ["solo"] },
      }));
      const score = "dakenbu_training_retry:A:test5";
      sessionStorage.setItem(score, JSON.stringify({ correctKeys: 40, missKeys: 2, guided: false }));
      const get = Storage.prototype.getItem;
      window.score = () => JSON.parse(get.call(sessionStorage, score));
      Storage.prototype.getItem = function (key) {
        if ((window.block === "進捗" && key === "dakenbu_training_v2:A") ||
            (window.block === "打数" && key === score)) throw new Error("blocked");
        return get.call(this, key);
      };
    },
  });
  await page.evaluate(({ phase, marks }) => {
    if (marks.includes("guided")) {
      const key = "dakenbu_training_v1:A";
      const p = JSON.parse(localStorage.getItem(key));
      p.exams.test5 = marks;
      localStorage.setItem(key, JSON.stringify(p));
      sessionStorage.setItem("dakenbu_training_retry:A:test5", JSON.stringify({ ...window.score(), guided: true }));
    }
    if (phase === "解析") sessionStorage.setItem("dakenbu_training_retry:A:test5", "{");
    window.block = phase;
  }, { phase, marks });
  await page.locator('input[name="nickname"]').fill("部員");
  await page.locator('button[value="training"]').click();
  if (phase === "進捗") await reread(page).waitFor();
  else await checkList(page, "roman");
  return { page, reports };
}

const retryPass = page => button(page, "もう一度保存する");
const readCount = page => button(page, "打数を確認する");
const soloReport = { correctKeys: 40, missKeys: 2, guided: false, notifyTarget: undefined };

for (const part of ["進捗", "打数"]) test("合格の再送は入室時と押下時の読み取り障害から手動で戻せる " + part, async t => {
  const { page, reports } = await roomWithRetry(t, part);
  const read = part === "進捗" ? reread(page) : readCount(page);
  await read.click();
  assert.equal(await retryPass(page).count(), 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /打数が残っていません/);
  assert.equal(await page.evaluate(() => window.score().correctKeys), 40);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.evaluate(() => { window.block = ""; });
  await read.click();
  await retryPass(page).waitFor();
  await page.evaluate(part => { window.block = part; }, part);
  await retryPass(page).click();
  await readCount(page).waitFor();
  await page.evaluate(() => { window.block = ""; });
  await readCount(page).click();
  assert.equal(reports.length, 0);
  await retryPass(page).click();
  await page.getByText(/合格をルームに記録しました/).waitFor();
  assert.deepEqual(reports, [soloReport]);
  assert.equal(await page.evaluate(() => window.score()), null);
});

for (const saved of [true, false]) test("合格の再送で以前のガイドなしを残す。ガイドありの保存 " + saved, async t => {
  const { page, reports } = await roomWithRetry(t, "打数", saved);
  await passFifth(page, saved);
  await readCount(page).waitFor();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].guided, true);
  assert.equal(await page.evaluate(() => window.score().guided), false);
  await page.evaluate(() => { window.block = ""; });
  await readCount(page).click();
  assert.equal(reports.length, 1);
  await retryPass(page).click();
  // The guided result remains visible until the solo submission finishes.
  await page.getByText(/5級　合格をルームに記録しました/).waitFor();
  assert.deepEqual(reports.slice(1), [soloReport]);
  assert.equal(await page.evaluate(() => window.score()), null);
});

test("合格の再送でガイドありの打数を確認し直した後は、同じ合格の案内を残さない", async t => {
  const { page, reports } = await roomWithRetry(t, "打数", false, ["solo", "guided"]);
  await passFifth(page);
  await readCount(page).waitFor();
  assert.equal(reports.length, 1);
  await page.evaluate(() => { window.block = ""; });
  await readCount(page).click();
  await retryPass(page).waitFor();
  assert.equal(reports.length, 1);
  await retryPass(page).click();
  await page.getByText(/合格をルームに記録しました/).waitFor();
  assert.deepEqual(reports[1], { ...soloReport, guided: true });
  assert.equal(await retryPass(page).count() + await button(page, "ガイドありの合格を保存し直す").count(), 0);
  assert.match(await page.locator(".drill").innerText(), /5級（ガイドあり）.*合格をルームに記録しました/);
  assert.equal(await button(page, "5級の力だめしをガイドなしで受け直す").count(), 1);
  assert.equal(await page.evaluate(() => window.score()), null);
});

test("合格の再送で前のガイドありの打数が読めなくても、新しい合格をルームに保存できる", async t => {
  const { page, reports } = await roomWithRetry(t, "打数", true, ["guided"]);
  await readCount(page).waitFor();
  await passFifth(page, true);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].guided, true);
  assert.equal(await readCount(page).count() + await retryPass(page).count(), 0);
});

for (const step of ["初回だけ", "進捗照合後だけ", "連続"]) test("合格の再送で入室情報を読めなければ送らず、打数を残す " + step, async t => {
  const { page, reports } = await roomWithRetry(t, "");
  await page.evaluate(step => {
    const get = Storage.prototype.getItem;
    let inspected = false;
    window.denied = true;
    Storage.prototype.getItem = function (key) {
      if (key === "dakenbu_training_v2:A") inspected = true;
      if (window.denied && key === "dakenbu_member_lab" && (step !== "進捗照合後だけ" || inspected)) {
        if (step !== "連続") window.denied = false;
        throw Error("blocked");
      }
      return get.call(this, key);
    };
  }, step);
  await retryPass(page).click();
  await readCount(page).or(page.getByText(/合格をルームに記録しました/)).first().waitFor();
  assert.equal(reports.length, 0);
  assert.equal(await readCount(page).count(), 1);
  assert.equal(await page.evaluate(() => window.score().correctKeys), 40);
  await page.evaluate(() => { window.denied = false; });
  await readCount(page).click();
  assert.equal(reports.length, 0);
  await retryPass(page).click();
  await page.getByText(/合格をルームに記録しました/).waitFor();
  assert.deepEqual(reports, [soloReport]);
});

test("合格の再送を押す前に打数が変わったときは、送らずに変更を知らせる", async t => {
  const { page, reports } = await roomWithRetry(t, "");
  await retryPass(page).waitFor();
  await page.evaluate(() => sessionStorage.setItem("dakenbu_training_retry:A:test5",
    JSON.stringify({ ...window.score(), missKeys: 1 })));
  await retryPass(page).click();
  assert.equal(reports.length, 0);
  assert.match(await page.locator(".drill").innerText(), /再送用の記録が変わったため、送信していません。.*ミス1回/);
  await retryPass(page).click();
  await page.getByText(/合格をルームに記録しました/).waitFor();
  assert.deepEqual(reports, [{ ...soloReport, missKeys: 1 }]);
});

for (const member of [false, true]) test("合格の再送直前に消去や交代が判明したら理由を示して中断する。交代 " + member, async t => {
  const { page, reports } = await roomWithRetry(t, "");
  await retryPass(page).waitFor();
  // Change the value without relying on a storage event before the click.
  await page.evaluate(changed => {
    if (changed) {
      localStorage.setItem("dakenbu_member_lab", JSON.stringify({ nickname: "部員B", anonymousToken: "test-only-B" }));
    } else {
      localStorage.removeItem("dakenbu_training_v1:A");
      localStorage.setItem("dakenbu_training_v2:A", JSON.stringify({ generation: "000000000001", state: "cleared" }));
    }
  }, member);
  await retryPass(page).click();
  await page.getByText(member ? /未保存の結果は引き継ぎません/ : /練習履歴が消去されました/).waitFor();
  if (member) await page.locator('input[name="nickname"]').waitFor();
  else await checkList(page, "roman");
  assert.equal(reports.length, 0);
  assert.equal(await retryPass(page).count(), 0);
});

for (const changed of [false, true]) test("合格の再送で打数を読めない間も今回のガイドありを保存し直せる。交代 " + changed, async t => {
  const { page, reports } = await roomWithRetry(t, "打数", false);
  await passFifth(page, false);
  await readCount(page).waitFor();
  const again = button(page, "ガイドありの合格を保存し直す");
  assert.equal(await again.count(), 1);
  assert.equal(reports.length, 1);
  if (changed) await page.evaluate(() =>
    localStorage.setItem("dakenbu_member_lab", JSON.stringify({ nickname: "部員B", anonymousToken: "test-only-B" })));
  await again.click();
  if (changed) {
    await page.getByText(/未保存の結果は引き継ぎません/).waitFor();
    assert.equal(reports.length, 1);
    return;
  }
  await page.getByText(/ガイドあり.*合格をルームに記録しました/).waitFor();
  assert.deepEqual(reports, [reports[0], reports[0]]);
  assert.equal(reports[1].guided, true);
  assert.equal(await page.evaluate(() => window.score().guided), false);
  await page.evaluate(() => { window.block = ""; });
  await readCount(page).click();
  await retryPass(page).click();
  await page.getByText(/5級　合格をルームに記録しました/).waitFor();
  assert.deepEqual(reports[2], soloReport);
});

for (const entry of [true, false]) test("合格の再送用の記録を解析できないときは消さずに確認を案内する。初回 " + entry, async t => {
  const { page, reports } = await roomWithRetry(t, entry ? "解析" : "");
  if (!entry) {
    await page.evaluate(() => sessionStorage.setItem("dakenbu_training_retry:A:test5", "{"));
    await retryPass(page).click();
  }
  assert.equal(await readCount(page).count(), 1);
  assert.equal(await page.evaluate(() => sessionStorage.getItem("dakenbu_training_retry:A:test5")), "{");
  assert.equal(reports.length, 0);
  await page.evaluate(score => sessionStorage.setItem("dakenbu_training_retry:A:test5", JSON.stringify(score)), soloReport);
  await readCount(page).click();
  await retryPass(page).waitFor();
  assert.equal(reports.length, 0);
});

test("合格の再送でルームの休止中に残したガイドありの打数を、以前のガイドなしの印があっても復元する", async t => {
  let offline = true;
  const reports = [];
  const page = await visit(t, {
    room: (route, path) => {
      if (path.endsWith("/join") && offline) return route.fulfill({ json: {
        anonymousToken: "test-only-participant", member: {
          id: "A", nickname: "部員", nicknameRevision: 0, linkedUserId: null,
          training: { bestGrade: null, passes: [], notification: null, unavailable: true },
        },
      } });
      if (!path.endsWith("/training/passes")) return room(route, path);
      const { guided, correctKeys, missKeys } = route.request().postDataJSON();
      reports.push({ guided, correctKeys, missKeys });
      if (offline) return route.fulfill({ status: 503, json: { error: "ルームへの保存を一時休止しています。" } });
      return route.fulfill({ json: { status: "saved" } });
    },
  });
  await page.evaluate(() => localStorage.setItem("dakenbu_training_v1:A", JSON.stringify({
    guide: true, completed: ["intro"], resume: "middle", exams: { test5: ["solo"] },
  })));
  await page.locator('input[name="nickname"]').fill("部員");
  await page.locator('button[value="training"]').click();
  await passFifth(page);
  await retryPass(page).waitFor();
  assert.equal(reports[0].guided, true);
  const score = "dakenbu_training_retry:A:test5";
  assert.equal((await page.evaluate(k => JSON.parse(sessionStorage.getItem(k)), score)).guided, true);
  offline = false;
  await page.reload();
  await checkList(page, "roman");
  assert.equal(reports.length, 1);
  assert.equal(await retryPass(page).count(), 1);
  assert.match(await retryPass(page).locator("..").innerText(), /ガイドあり/);
  await retryPass(page).click();
  await page.getByText(/5級（ガイドあり）　合格をルームに記録しました/).waitFor();
  assert.equal(await button(page, "5級の力だめしをガイドなしで受け直す").count(), 1);
  assert.deepEqual(reports, [reports[0], reports[0]]);
});

test("合格の再送直前の本人確認中に交代を検知したら今回の合格も送らない", async t => {
  const { page, reports } = await roomWithRetry(t, "打数", false, ["guided"]);
  await passFifth(page);
  await retryPass(page).waitFor();
  assert.equal(reports.length, 1);
  await page.evaluate(() => {
    const get = Storage.prototype.getItem;
    let reads = 0;
    Storage.prototype.getItem = function (key) {
      if (key === "dakenbu_member_lab" && ++reads === 2)
        localStorage.setItem(key, JSON.stringify({ nickname: "部員B", anonymousToken: "test-only-B" }));
      return get.call(this, key);
    };
  });
  await retryPass(page).click();
  await page.locator('input[name="nickname"]').or(page.getByText(/合格をルームに記録しました/)).first().waitFor();
  assert.equal(reports.length, 1);
  await page.getByText(/未保存の結果は引き継ぎません/).waitFor();
});

async function prepareRoomRetry(page) {
  await page.locator('input[name="nickname"]').waitFor();
  await page.evaluate(score => {
    localStorage.setItem("dakenbu_member_lab", JSON.stringify({ nickname: "部員", anonymousToken: "test-only-participant" }));
    localStorage.setItem("dakenbu_training_v1:A", JSON.stringify({
      guide: true, completed: ["intro"], resume: "middle", exams: { test5: ["solo"] },
    }));
    sessionStorage.setItem("dakenbu_training_retry:A:test5", JSON.stringify(score));
  }, soloReport);
}

for (const entrance of ["/r/lab", "/r/lab/training"]) {
  for (const failures of [1, 2]) test("合格の再送前の入室で応答が届かないとき、同じタブで再入室を案内する。失敗 " + failures + " " + entrance, async t => {
    let joins = 0;
    const reports = [];
    const page = await visit(t, {
      room: (route, path) => {
        if (path.endsWith("/join") && ++joins <= failures) return route.abort();
        if (!path.endsWith("/training/passes")) return room(route, path);
        const { correctKeys, missKeys, guided, notifyTarget } = route.request().postDataJSON();
        reports.push({ correctKeys, missKeys, guided, notifyTarget });
        return route.fulfill({ json: { status: "saved" } });
      },
    });
    await prepareRoomRetry(page);
    await page.goto(new URL(entrance, page.url()).href);
    for (let i = 0; i < failures; i++) {
      const entry = page.locator('button[value="training"]:enabled');
      await entry.waitFor();
      assert.match(await page.locator("body").innerText(), /合格.*確認できませんでした。.*同じタブ.*基礎練習をする/);
      assert.equal(await page.locator('input[name="nickname"]').inputValue(), "部員");
      assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("dakenbu_training_retry:A:test5")).correctKeys), 40);
      assert.equal(joins, i + 1);
      await entry.click();
    }
    await retryPass(page).waitFor();
    assert.equal(reports.length, 0);
    assert.equal(joins, failures + 1);
    await retryPass(page).click();
    await page.getByText(/5級　合格をルームに記録しました/).waitFor();
    assert.deepEqual(reports, [soloReport]);
  });

  test("合格の再送前に入室情報を続けて読めなければ、初参加と区別して同じタブでの確認を案内する " + entrance, async t => {
    const reports = [];
    let joins = 0;
    const page = await visit(t, { room: (route, path) => {
      if (path.endsWith("/join")) joins++;
      if (!path.endsWith("/training/passes")) return room(route, path);
      const { correctKeys, missKeys, guided, notifyTarget } = route.request().postDataJSON();
      reports.push({ correctKeys, missKeys, guided, notifyTarget });
      return route.fulfill({ json: { status: "saved" } });
    } });
    const name = page.locator('input[name="nickname"]');
    await name.waitFor();
    assert.doesNotMatch(await page.locator("body").innerText(), /入室情報を読み込め/);
    await page.evaluate(score => {
      localStorage.setItem("dakenbu_member_lab", JSON.stringify({ nickname: "部員", anonymousToken: "test-only-participant" }));
      localStorage.setItem("dakenbu_training_v1:A", JSON.stringify({
        guide: true, completed: ["intro"], resume: "middle", exams: { test5: ["solo"] },
      }));
      sessionStorage.setItem("dakenbu_training_retry:A:test5", JSON.stringify(score));
      sessionStorage.setItem("block-read", "1");
    }, soloReport);
    await page.addInitScript(() => {
      if (sessionStorage.getItem("block-read")) {
        const get = Storage.prototype.getItem;
        Storage.prototype.getItem = function (key) {
          if (this === localStorage) throw Error("read denied");
          return get.call(this, key);
        };
      }
    });
    for (let i = 0; i < 2; i++) {
      await page.goto(new URL(entrance, page.url()).href);
      await name.waitFor();
      assert.match(await page.locator("body").innerText(), /入室情報を読み込め.*合格.*確認できませんでした。.*別の参加者.*同じタブ.*再読み込み/);
      assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("dakenbu_training_retry:A:test5")).correctKeys), 40);
      assert.equal(joins, 0);
    }
    await page.evaluate(() => sessionStorage.removeItem("block-read"));
    await page.reload();
    if (entrance === "/r/lab") await page.locator('a[href^="/r/lab/training"]').first().click();
    await retryPass(page).waitFor();
    assert.equal(joins, 1);
    assert.equal(reports.length, 0);
    await retryPass(page).click();
    await page.getByText(/5級　合格をルームに記録しました/).waitFor();
    assert.deepEqual(reports, [soloReport]);
  });
}

for (const failures of [1, 2]) test("合格の再送前に通常ルームで合格記録を確認できなかったときも再入室を案内する " + failures, async t => {
  let joins = 0;
  const reports = [];
  const page = await visit(t, { room: (route, path) => {
    if (path.endsWith("/join") && ++joins <= failures) return route.fulfill({ json: {
      anonymousToken: "test-only-participant", member: {
        id: "A", nickname: "部員", nicknameRevision: 0, linkedUserId: null,
        training: { bestGrade: null, passes: [], notification: null, unavailable: true },
      },
    } });
    if (!path.endsWith("/training/passes")) return room(route, path);
    const { correctKeys, missKeys, guided, notifyTarget } = route.request().postDataJSON();
    reports.push({ correctKeys, missKeys, guided, notifyTarget });
    return route.fulfill({ json: { status: "saved" } });
  } });
  await prepareRoomRetry(page);
  const training = page.locator('a[href^="/r/lab/training"]').first();
  const message = /合格記録を確認できませんでした。.*同じタブ.*入り直/;
  await page.goto(new URL("/r/lab", page.url()).href);
  for (let i = 0; i < failures; i++) {
    await training.waitFor();
    assert.match(await page.locator("body").innerText(), message);
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("dakenbu_training_retry:A:test5")).correctKeys), 40);
    assert.equal(reports.length, 0);
    await page.reload();
  }
  await training.waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), message);
  await training.click();
  await retryPass(page).waitFor();
  assert.equal(reports.length, 0);
  await retryPass(page).click();
  await page.getByText(/5級　合格をルームに記録しました/).waitFor();
  assert.deepEqual(reports, [soloReport]);
});

for (const failure of ["なし", "進捗", "進捗の連続", "打数", "ルーム"]) {
  test("合格の再送をかな一覧から確認し直せる " + failure, async t => {
    const reports = [];
    let unavailable = failure === "ルーム";
    const page = await visit(t, { room: (route, path) => {
      if (path.endsWith("/join") && unavailable) return route.fulfill({ json: {
        anonymousToken: "test-only-participant", member: {
          id: "A", nickname: "部員", nicknameRevision: 0, linkedUserId: null,
          training: { bestGrade: null, passes: [], notification: null, unavailable: true },
        },
      } });
      if (!path.endsWith("/training/passes")) return room(route, path);
      const { correctKeys, missKeys, guided, notifyTarget } = route.request().postDataJSON();
      reports.push({ correctKeys, missKeys, guided, notifyTarget });
      return route.fulfill({ json: { status: "saved" } });
    } });
    await prepareRoomRetry(page);
    await page.addInitScript(fault => {
      sessionStorage.setItem("dakenbu_training_method_v1:A", "kana");
      const get = Storage.prototype.getItem;
      window.block = fault;
      Storage.prototype.getItem = function (key) {
        if (window.block.startsWith("進捗") && key === "dakenbu_training_v2:A" ||
            window.block === "打数" && key === "dakenbu_training_retry:A:test5") {
          if (window.block !== "進捗の連続") window.block = "";
          throw Error("blocked");
        }
        return get.call(this, key);
      };
    }, failure);
    await page.reload();
    await page.locator(".kana-intro").first().waitFor();
    await checkList(page);
    const text = await page.locator("body").innerText();
    if (failure === "ルーム") {
      assert.match(text, /合格記録を確認できませんでした。.*同じタブ.*入り直/);
      unavailable = false;
      await page.reload();
      await page.locator(".kana-intro").first().waitFor();
    } else if (failure === "なし") assert.doesNotMatch(text, /進捗を読み込めません|打数を確認できません/);
    else assert.match(text, /英字・ローマ字.*(?:進捗を読み込めません|打数を確認できません).*英字・ローマ字.*(?:読み直|確認)/);
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("dakenbu_training_retry:A:test5")).correctKeys), 40);
    await roman(page).click();
    if (failure.startsWith("進捗")) {
      if (failure === "進捗の連続") await reread(page).click();
      await page.evaluate(() => { window.block = ""; });
      await reread(page).click();
    } else if (failure === "打数") await readCount(page).click();
    await retryPass(page).waitFor();
    assert.equal(reports.length, 0);
    await retryPass(page).click();
    await page.getByText(/5級　合格をルームに記録しました/).waitFor();
    assert.deepEqual(reports, [soloReport]);
    await switchKana(page);
    assert.doesNotMatch(await page.locator("body").innerText(), /進捗を読み込めません|打数を確認できません|合格記録を確認できません/);
  });
}

test("合格の再送時に入室情報を解析できなくても、新しい参加者として入り直さず本人を再確認する", async t => {
  const { page, reports } = await roomWithRetry(t, "");
  await retryPass(page).waitFor();
  const joins = () => page.requestsSeen.filter(([, path]) => path.endsWith("/join")).length;
  const before = await page.evaluate(() => {
    const saved = localStorage.getItem("dakenbu_member_lab");
    localStorage.setItem("dakenbu_member_lab", "{");
    return saved;
  });
  await retryPass(page).click();
  assert.equal(reports.length, 0);
  assert.equal(joins(), 1);
  assert.equal(await page.evaluate(() => window.score().correctKeys), 40);
  const alert = await page.locator("body").innerText();
  assert.doesNotMatch(alert, /もう一度入室してください/);
  assert.equal(await readCount(page).count(), 1);
  await readCount(page).click();
  assert.equal(reports.length, 0);
  await page.evaluate(value => localStorage.setItem("dakenbu_member_lab", value), before);
  await readCount(page).click();
  await retryPass(page).waitFor();
  assert.equal(reports.length, 0);
  await retryPass(page).click();
  await page.getByText(/5級　合格をルームに記録しました/).waitFor();
  assert.deepEqual(reports, [soloReport]);
  assert.equal(joins(), 1);
});

for (const retrying of [false, true]) test("合格の再送用の打数と違い、今回の合格は入室情報を解析できなくても本人のまま保存する。再試行 " + retrying, async t => {
  const { page, reports } = await roomWithRetry(t, "打数", !retrying, ["guided"]);
  const damage = () => page.evaluate(() => localStorage.setItem("dakenbu_member_lab", "{"));
  await button(page, "5級の力だめし").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  for (let i = 0; i < 8; i++) {
    const word = await page.locator(".drill-spelling > div").innerText();
    if (i === 7 && !retrying) await damage();
    await page.keyboard.type(word);
  }
  if (retrying) {
    await retryPass(page).waitFor();
    assert.equal(reports.length, 1);
    await damage();
    await retryPass(page).click();
  }
  const saved = page.getByText(/合格をルームに記録しました/);
  await saved.or(page.locator('input[name="nickname"]')).first().waitFor();
  assert.equal(reports.length, retrying ? 2 : 1);
  if (retrying) assert.deepEqual(reports[1], reports[0]);
  assert.equal(await saved.count(), 1);
  assert.equal(await page.evaluate(() => localStorage.getItem("dakenbu_member_lab")), "{");
  assert.equal(page.requestsSeen.filter(([, path]) => path.endsWith("/join")).length, 1);
});

async function notificationRoom(t, reply, soloMark = false) {
  const notices = [];
  const page = await visit(t, { width: 390, height: 844, init: blockWrites, room(route, path) {
    if (path.endsWith("/join")) return route.fulfill({ json: {
      anonymousToken: "test-only-participant", member: {
        id: "A", nickname: "部員", nicknameRevision: 0, linkedUserId: null,
        training: { bestGrade: null, passes: [], notification: { provider: "slack", target: "local-only" } },
      },
    } });
    if (path.endsWith("/training/passes")) {
      notices.push(!!route.request().postDataJSON().notifyTarget);
      if (reply) return reply(route, notices.length);
      return route.fulfill({ json: { status: "saved" } });
    }
    return room(route, path);
  } });
  if (soloMark) await page.evaluate(() => localStorage.setItem("dakenbu_training_v1:A", JSON.stringify({
    guide: true, completed: ["intro"], resume: "middle", exams: { test5: ["solo"] },
  })));
  await page.locator('input[name="nickname"]').fill("部員");
  await page.locator('button[value="training"]').click();
  const opt = page.getByRole("checkbox", { name: /各級の初合格を/ });
  const stored = () => page.evaluate(() => ["dakenbu_training_v1:A", "dakenbu_training_v2:A"]
    .every(k => !!JSON.parse(localStorage.getItem(k) ?? "{}").notifyTarget));
  const settle = () => page.evaluate(() => navigator.locks.request("dakenbu_training_v1:A", () => {}));
  return { page, notices, opt, stored, settle };
}

async function renameWithFifth(page) {
  await page.locator("#drill-room-info a").click();
  await button(page, "名前変更").click();
  await page.locator('input[name="nickname"]').fill("部員改");
  await page.route("**/api/r/lab/join", route => route.fulfill({ json: {
    anonymousToken: "test-only-participant", member: {
      id: "A", nickname: "部員改", nicknameRevision: 1, linkedUserId: null,
      training: { bestGrade: 5, passes: [{ examId: "test5", guided: true }], notification: null },
    },
  } }));
  await page.locator('button[value="training"]').click();
  await checkList(page, "roman");
  assert.match(await page.locator("#drill-room-info").innerText(), /部員改/);
}

for (const restored of [false, true]) test("合格の再送後に名前変更で記録を確認する。打数の復元 " + restored, async t => {
  const { page, notices, settle } = await notificationRoom(t, route => route.abort());
  await finishTrial(page);
  await passFifth(page);
  await settle();
  await retryPass(page).waitFor();
  if (restored) {
    await page.reload();
    await checkList(page, "roman");
  }
  const lost = page.waitForEvent("requestfailed", req => req.url().endsWith("/training/passes"));
  await retryPass(page).click();
  await lost;
  await retryPass(page).waitFor();
  await renameWithFifth(page);
  assert.deepEqual(notices, [false, false]);
  assert.equal(await retryPass(page).count(), 0);
  assert.doesNotMatch(await page.locator(".drill").innerText(), /記録は確認できていません|受け直す|連携先に通知しました/);
});

test("初合格通知の応答より先に練習一覧に戻っても、記録と通知の結果を分けて伝える", async t => {
  const reply = Promise.withResolvers();
  const { page, notices, opt, settle } = await notificationRoom(t, async route => {
    await reply.promise;
    return route.fulfill({ json: { status: "failed" } });
  });
  await finishTrial(page);
  await opt.check();
  await settle();
  await passFifth(page);
  reply.resolve();
  await page.getByText(/5級　合格を記録しました。連携先への通知は確認できませんでした/).waitFor();
  assert.deepEqual(notices, [true]);
  assert.equal(await retryPass(page).count(), 0);
});

for (const when of ["ガイドなし受験中", "ガイドなし保存中", "お題一覧から復帰", "名前変更で確認後"]) for (const denied of [true, false]) {
  test("合格の再送で先のガイドありの応答と後のガイドなしの保存を区別する。" + when + " 拒否 " + denied, async t => {
    const guided = Promise.withResolvers();
    const solo = Promise.withResolvers();
    const received = [];
    const { page, settle } = await notificationRoom(t, async route => {
      const first = route.request().postDataJSON().guided;
      received.push(first);
      if (first) {
        await guided.promise;
        return denied ? route.fulfill({ status: 503, json: { error: "ルームへの保存を一時休止しています。" } }) : route.abort();
      }
      await solo.promise;
      return route.fulfill({ json: { status: "saved" } });
    });
    try {
      await finishTrial(page);
      await passFifth(page);
      await button(page, "練習設定").click();
      await page.getByRole("switch", { name: "キーと指のガイド" }).click();
      await page.keyboard.press("Escape");
      await settle();
      if (when === "ガイドなし受験中") {
        await button(page, "5級の力だめし").click();
        await page.locator(".drill-spelling input:focus").waitFor();
        const result = page.waitForEvent(denied ? "response" : "requestfailed",
          event => event.url().endsWith("/training/passes"));
        guided.resolve();
        await result;
        await finishFifth(page);
      } else {
        await passFifth(page);
        if (when === "名前変更で確認後") await renameWithFifth(page);
        if (when === "お題一覧から復帰") {
          await page.locator("#drill-room-info a").click();
          await page.getByRole("link", { name: /基礎練習へ/ }).click();
          await checkList(page, "roman");
        }
        guided.resolve();
      }
      const list = page.locator(".drill");
      const detail = when === "名前変更で確認後" ? "この合格はルームに記録済みです。" :
        denied ? "ルームへの保存を一時休止しています。" : "ルームにこの合格記録が見つかりませんでした。";
      await list.getByText(detail, { exact: false }).first().waitFor({ timeout: 5000 });
      assert.match(await list.innerText(), /ガイドなし）.*合格をルームに記録しています/);
      assert.equal(await retryPass(page).count(), 0);
      solo.resolve();
      await list.getByText(/5級　合格をルームに記録しました/).waitFor({ timeout: 5000 });
      assert.ok(!(await list.innerText()).includes(detail));
      assert.deepEqual(received, [true, false]);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("dakenbu_training_retry:A:test5")), null);
    } finally {
      guided.resolve();
      solo.resolve();
    }
  });
}

for (const paused of [true, false]) test("合格の再送でお題一覧から戻る。保存休止時に入室 " + paused, async t => {
  const guides = [];
  const reply = Promise.withResolvers();
  let sent = 0;
  const page = await visit(t, { room(route, path) {
    if (path.endsWith("/join")) return route.fulfill({ json: {
      anonymousToken: "test-only-participant", member: {
        id: "A", nickname: "部員", nicknameRevision: 0, linkedUserId: null,
        training: { bestGrade: null, passes: [], unavailable: paused,
          notification: paused ? null : { provider: "slack", target: "local-only" } },
      },
    } });
    if (!path.endsWith("/training/passes")) return room(route, path);
    guides.push(route.request().postDataJSON().guided);
    sent++;
    return reply.promise.then(() => paused && sent === 1
      ? route.fulfill({ status: 503, json: { error: "保存は休止中です。" } })
      : route.fulfill({ json: { status: paused ? "saved" : "sent" } }));
  } });
  try {
    await page.evaluate(paused => {
      localStorage.setItem("dakenbu_training_v1:A", JSON.stringify({
        guide: true, completed: ["intro"], resume: "middle", exams: { test5: ["solo"] },
        notifyTarget: paused ? undefined : "local-only",
      }));
      if (paused) sessionStorage.setItem("dakenbu_training_retry:A:test5",
        JSON.stringify({ guided: false, correctKeys: 40, missKeys: 1 }));
    }, paused);
    await page.locator('input[name="nickname"]').fill("部員");
    await page.locator('button[value="training"]').click();
    await passFifth(page);
    await page.locator("#drill-room-info a").click();
    const back = page.getByRole("link", { name: /基礎練習へ/ });
    await back.waitFor();
    const done = page.waitForEvent("requestfinished", req => req.url().endsWith("/training/passes"));
    reply.resolve();
    await done;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await back.click();
    await checkList(page, "roman");
    assert.equal(sent, 1);
    const view = await page.locator(".drill").innerText();
    if (paused) {
      assert.match(view, /保存は休止中です/);
      await retryPass(page).click();
      await page.getByText(/合格をルームに記録しました/).waitFor();
      assert.deepEqual(guides, [true, true]);
      assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("dakenbu_training_retry:A:test5")).guided), false);
    } else {
      assert.match(view, /ガイドあり.*連携先に通知しました/);
      assert.match(view, /ガイドなしで受け直す/);
    }
    assert.equal(await retryPass(page).count(), 0);
  } finally {
    reply.resolve();
  }
});

for (const again of ["移動なし", "応答後に戻る", "応答前に戻る", "再送も遮断", "再送は拒否", "離室後に再入室", "書き込み完了前に再入室"]) test(
  "合格の再送で端末の初回書き込み前にお題一覧へ戻っても同じ打数で再保存できる。" + again, async t => {
    const reports = [];
    const reply = Promise.withResolvers();
    const page = await visit(t, { room(route, path) {
      if (path.endsWith("/join")) return route.fulfill({ json: {
        anonymousToken: "test-only-participant", member: {
          id: "A", nickname: "部員", nicknameRevision: 0, linkedUserId: null,
          training: { bestGrade: 5, passes: [{ examId: "test5", guided: true }], notification: null },
        },
      } });
      if (!path.endsWith("/training/passes")) return room(route, path);
      const { guided, correctKeys, missKeys } = route.request().postDataJSON();
      reports.push({ guided, correctKeys, missKeys });
      if (again === "離室後に再入室") return reply.promise.then(() => route.fulfill({ json: { status: "saved" } }));
      if (reports.length === 2 && again === "再送も遮断") return route.abort();
      if (reports.length === 2 && again === "再送は拒否")
        return route.fulfill({ status: 503, json: { error: "保存は休止中です。" } });
      return reports.length === 1 ? route.abort() : reply.promise.then(() => route.fulfill({ json: { status: "saved" } }));
    } });
    await page.locator('input[name="nickname"]').fill("部員");
    await page.locator('button[value="training"]').click();
    await checkList(page, "roman");
    await page.evaluate(() => new Promise(held => {
      navigator.locks.request("dakenbu_training_v1:A", () => new Promise(release => {
        window.release = release;
        held();
      }));
    }));
    try {
      const passFourth = async () => {
        await button(page, "4級の力だめし").click();
        await page.locator(".drill-spelling input:focus").waitFor();
        for (let i = 0; i < 18 && await page.locator(".drill-spelling > div").count(); i++) {
          await page.keyboard.type(await page.locator(".drill-spelling > div").innerText());
        }
      };
      if (again === "書き込み完了前に再入室") {
        await button(page, "練習設定").click();
        await page.getByRole("switch", { name: "キーと指のガイド" }).click();
        await page.keyboard.press("Escape");
      }
      await passFourth();
      if (again === "書き込み完了前に再入室") {
        await retryPass(page).waitFor();
        const raw = () => page.evaluate(() => sessionStorage.getItem("dakenbu_training_retry:A:test4"));
        const before = await raw();
        assert.ok(before);
        await page.getByRole("link", { name: "打鍵部（だけんぶ）" }).click();
        await page.waitForURL(url => url.pathname === "/");
        await page.goBack();
        await checkList(page, "roman");
        assert.equal(await raw(), before);
        assert.equal(JSON.parse(before).guided, false);
        assert.equal(await button(page, "4級の力だめし").isDisabled(), true);
        assert.equal(await button(page, "5級の力だめし").isEnabled(), true);
        assert.equal(reports.length, 1);
        assert.equal(await retryPass(page).count(), 0);
        await page.evaluate(() => window.release());
        await page.evaluate(() => navigator.locks.request("dakenbu_training_v1:A", () => {}));
        await retryPass(page).waitFor({ timeout: 3000 });
        assert.equal(await button(page, "4級の力だめし").isEnabled(), true);
        assert.deepEqual((await saved(page, romanKey + ":A")).exams.test4, ["solo"]);
        await page.reload();
        await checkList(page, "roman");
        assert.equal(reports.length, 1);
        assert.equal(JSON.parse(await raw()).correctKeys, reports[0].correctKeys);
        await retryPass(page).click();
        reply.resolve();
        await page.getByText(/合格をルームに記録しました/).waitFor();
        assert.deepEqual(reports, [reports[0], reports[0]]);
        assert.equal(await raw(), null);
        return;
      }
      if (again === "離室後に再入室") {
        await page.getByText(/合格をルームに記録しています/).waitFor();
        await page.getByRole("link", { name: "打鍵部（だけんぶ）" }).click();
        await page.waitForURL(url => url.pathname === "/");
        await page.evaluate(() => window.release());
        await page.evaluate(() => navigator.locks.request("dakenbu_training_v1:A", () => {}));
        assert.deepEqual((await saved(page, romanKey + ":A")).exams.test4, ["guided"]);
        await page.goBack();
        await checkList(page, "roman");
        assert.equal(reports.length, 1);
        await retryPass(page).click();
        await page.getByText(/合格をルームに記録しています/).waitFor();
        reply.resolve();
        await page.getByText(/合格をルームに記録しました/).waitFor();
        assert.equal(reports.length, 1);
        assert.equal(await retryPass(page).count(), 0);
        return;
      }
      await retryPass(page).waitFor();
      const score = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("dakenbu_training_retry:A:test4")));
      assert.equal(await saved(page, romanKey + ":A"), null);
      assert.equal((await score()).correctKeys, reports[0].correctKeys);
      await page.getByRole("link", { name: "元のルームに戻る" }).click();
      await page.getByRole("link", { name: /基礎練習へ/ }).click();
      await checkList(page, "roman");
      assert.equal(reports.length, 1);
      assert.equal(await retryPass(page).count(), 1);
      if (again !== "移動なし") {
        await retryPass(page).click();
        if (again.startsWith("再送")) {
          await retryPass(page).waitFor();
          assert.equal(reports.length, 2);
        }
        await page.locator("#drill-room-info a").click();
        await page.getByRole("link", { name: /基礎練習へ/ }).waitFor();
      }
      await page.evaluate(() => window.release());
      await page.evaluate(() => navigator.locks.request("dakenbu_training_v1:A", () => {}));
      if (again.startsWith("再送")) {
        assert.deepEqual((await saved(page, romanKey + ":A")).exams.test4, ["guided"]);
        await page.getByRole("link", { name: /基礎練習へ/ }).click();
        await checkList(page, "roman");
        await page.reload();
        await checkList(page, "roman");
        assert.equal(reports.length, 2);
        assert.equal(await retryPass(page).count(), 1);
        assert.equal((await score()).correctKeys, reports[0].correctKeys);
        await retryPass(page).click();
      } else if (again === "移動なし") {
        assert.equal((await score()).correctKeys, reports[0].correctKeys);
        await retryPass(page).click();
      } else {
        if (again === "応答後に戻る") {
          const done = page.waitForEvent("requestfinished", req => req.url().endsWith("/training/passes"));
          reply.resolve();
          await done;
        }
        await page.getByRole("link", { name: /基礎練習へ/ }).click();
        await checkList(page, "roman");
        if (again === "応答前に戻る") await passFourth();
      }
      reply.resolve();
      await page.getByText(/合格をルームに記録しました/).waitFor({ timeout: 3000 });
      assert.deepEqual(reports, Array(again.startsWith("再送") ? 3 : 2).fill(reports[0]));
      assert.equal(await score(), null);
    } finally {
      reply.resolve();
      await page.evaluate(() => window.release?.());
    }
  });

test("合格の再送で照会できないときは次の級を止め、再確認で記録が見つかれば一度も再送しない", async t => {
  const { page, notices } = await notificationRoom(t, route => route.abort());
  let checks = 0;
  await page.route("**/training/passes/check", route => {
    const { memberId, examId } = route.request().postDataJSON();
    assert.deepEqual([memberId, examId], ["A", "test5"]);
    if (++checks === 1) return route.abort();
    return route.fulfill({ json: { memberId, examId, guided: true } });
  });
  await finishTrial(page);
  await passFifth(page);
  const check = button(page, "合格記録を確認する");
  await check.waitFor();
  assert.equal(await retryPass(page).count(), 0);
  assert.equal(await button(page, "4級の力だめし").isDisabled(), true);
  assert.equal(await button(page, "5級の力だめし").isEnabled(), true);
  assert.equal(await page.locator('button[aria-describedby="drill-room-info"]').isDisabled(), true);
  assert.ok(await page.evaluate(() => sessionStorage.getItem("dakenbu_training_retry:A:test5")));
  await check.click();
  await page.getByText(/この合格はルームに記録済みです/).waitFor();
  assert.equal(await button(page, "4級の力だめし").isEnabled(), true);
  assert.equal(await page.locator('button[aria-describedby="drill-room-info"]').isEnabled(), true);
  assert.equal(await page.evaluate(() => sessionStorage.getItem("dakenbu_training_retry:A:test5")), null);
  assert.equal(checks, 2);
  assert.deepEqual(notices, [false]);
});

test("合格の再送で旧版に残った4級は5級の記録を確かめるまで送らない", async t => {
  const reports = [];
  const page = await visit(t, { room(route, path) {
    if (!path.endsWith("/training/passes")) return room(route, path);
    reports.push(route.request().postDataJSON().examId);
    return reports.length === 1 ? route.abort() : route.fulfill({ json: { status: "saved" } });
  } });
  // Earlier versions allowed several grades to remain unconfirmed.
  await page.evaluate(() => {
    localStorage.setItem("dakenbu_training_v1:A", JSON.stringify({
      guide: true, completed: ["intro"], resume: "middle", exams: { test5: ["guided"], test4: ["guided"] },
    }));
    for (const id of ["test5", "test4"]) sessionStorage.setItem("dakenbu_training_retry:A:" + id,
      JSON.stringify({ correctKeys: 40, missKeys: 0, guided: true }));
  });
  await page.locator('input[name="nickname"]').fill("部員");
  await page.locator('button[value="training"]').click();
  await checkList(page, "roman");
  const settle = () => page.evaluate(() => navigator.locks.request("dakenbu_training_v1:A", () => {}));
  await page.getByText(/先に5級の合格を保存してください/).waitFor();
  assert.equal(await button(page, "4級の力だめし").isDisabled(), true);
  await settle();
  await page.evaluate(() => new Promise(held => {
    navigator.locks.request("dakenbu_training_v1:A", () => new Promise(release => {
      window.release = release;
      held();
    }));
  }));
  try {
    await button(page, "5級の力だめし").click();
    await page.locator(".drill-spelling input:focus").waitFor();
    for (let i = 0; i < 8; i++) await page.keyboard.type(await page.locator(".drill-spelling > div").innerText());
    await retryPass(page).waitFor();
    await page.getByRole("link", { name: "打鍵部（だけんぶ）" }).click();
    await page.waitForURL(url => url.pathname === "/");
    await page.goBack();
    await checkList(page, "roman");
    assert.equal(await button(page, "5級の力だめし").isDisabled(), true);
    assert.equal(await retryPass(page).count(), 0);
    assert.match(await page.locator(".drill").innerText(), /先に5級の合格を保存してください/);
    await page.evaluate(() => window.release());
    await settle();
    await retryPass(page).click();
    await page.getByText(/5級　合格をルームに記録しました/).waitFor();
    await retryPass(page).click();
    await page.getByText(/4級　合格をルームに記録しました/).waitFor();
    assert.deepEqual(reports, ["test5", "test5", "test4"]);
  } finally {
    await page.evaluate(() => window.release?.());
  }
});

async function holdFifthMark(page, settle) {
  await finishTrial(page);
  await button(page, "5級の力だめし").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await settle();
  await page.evaluate(() => new Promise(held => {
    navigator.locks.request("dakenbu_training_v1:A", () => new Promise(release => {
      window.release = release;
      held();
    }));
  }));
  for (let i = 0; i < 8; i++) await page.keyboard.type(await page.locator(".drill-spelling > div").innerText());
  await retryPass(page).waitFor();
}

for (const leave of [false, true]) test("合格の再送で合格印の書き込み中に再読み込みを確認する。移動 " + leave, async t => {
  const { page, notices, settle } = await notificationRoom(t, (route, n) =>
    n === 1 ? route.abort() : route.fulfill({ json: { status: "saved" } }));
  await holdFifthMark(page, settle);
  try {
    assert.ok(!(await saved(page, romanKey + ":A")).exams.test5);
    let dialog;
    page.once("dialog", async prompt => {
      dialog = prompt.type();
      if (leave) await prompt.accept();
      else await prompt.dismiss();
    });
    await page.reload({ timeout: 3500 }).catch(error => {
      if (leave || dialog !== "beforeunload") throw error;
    });
    assert.equal(dialog, "beforeunload");
    if (!leave) {
      await retryPass(page).waitFor();
      await page.evaluate(() => window.release());
      await settle();
      assert.deepEqual((await saved(page, romanKey + ":A")).exams.test5, ["guided"]);
      page.once("dialog", async prompt => { dialog = "unexpected"; await prompt.accept(); });
      await page.reload();
      assert.equal(dialog, "beforeunload");
    }
    await checkList(page, "roman");
    assert.deepEqual(notices, [false]);
    if (leave) {
      assert.ok(!(await saved(page, romanKey + ":A")).exams.test5);
      assert.equal(await retryPass(page).count(), 0);
    } else {
      await retryPass(page).click();
      await page.getByText(/合格をルームに記録しました/).waitFor();
      assert.deepEqual(notices, [false, false]);
    }
  } finally {
    await page.evaluate(() => window.release?.());
  }
});

for (const denied of [false, true]) test("合格の再送で合格印の書き込み中にお題一覧を往復する。拒否 " + denied, async t => {
  const reports = [];
  const { page, settle } = await notificationRoom(t, async (route, n) => {
    const { guided, correctKeys, missKeys } = route.request().postDataJSON();
    reports.push({ guided, correctKeys, missKeys });
    if (n === 1) return denied ? route.fulfill({ status: 503, json: { error: "保存は休止中です。" } }) : route.abort();
    return route.fulfill({ json: { status: "saved" } });
  });
  await holdFifthMark(page, settle);
  try {
    const score = () => page.evaluate(() => sessionStorage.getItem("dakenbu_training_retry:A:test5"));
    const held = await score();
    assert.ok(held);
    assert.ok(!(await saved(page, romanKey + ":A")).exams.test5);
    await page.getByRole("link", { name: "元のルームに戻る" }).click();
    await page.getByRole("link", { name: /基礎練習へ/ }).click();
    await checkList(page, "roman");
    assert.equal(reports.length, 1);
    assert.equal(await score(), held);
    assert.match(await page.locator(".drill").innerText(), denied ? /保存は休止中です/ : /ルームにこの合格記録が見つかりませんでした/);
    const grade = button(page, "5級の力だめし").locator("xpath=ancestor::section[1]");
    assert.doesNotMatch(await grade.innerText(), /未受験/);
    assert.match(await grade.innerText(), /合格.*保存中/);
    await page.evaluate(() => window.release());
    await settle();
    assert.deepEqual((await saved(page, romanKey + ":A")).exams.test5, ["guided"]);
    await grade.getByText("合格　ガイドあり", { exact: true }).waitFor();
    await retryPass(page).click();
    await page.getByText(/合格をルームに記録しました/).waitFor();
    assert.deepEqual(reports, [reports[0], reports[0]]);
    assert.equal(await retryPass(page).count(), 0);
    assert.equal(await score(), null);
  } finally {
    await page.evaluate(() => window.release());
  }
});

test("初合格通知の返事がガイドありで再受験中に届いても一度だけ案内する", async t => {
  const reply = Promise.withResolvers();
  const { page, notices, opt, settle } = await notificationRoom(t, async route => {
    await reply.promise;
    return route.fulfill({ json: { status: "sent" } });
  }, true);
  try {
    await opt.check();
    await settle();
    await passFifth(page);
    await button(page, "5級の力だめし").click();
    await page.locator(".drill-spelling input:focus").waitFor();
    const done = page.waitForEvent("requestfinished", req => req.url().endsWith("/training/passes"));
    reply.resolve();
    await done;
    await finishFifth(page);
    const list = await page.locator(".drill").innerText();
    assert.deepEqual(notices, [true]);
    assert.match(list, /ガイドあり.*この合格はルームに記録済みです/);
    assert.equal(list.split("初合格は連携先に通知済みです。").length, 2);
    assert.match(list, /ガイドなしで受け直す/);
  } finally {
    reply.resolve();
  }
});

for (const away of [true, false]) for (const denied of [true, false]) test(
  `初合格通知の応答を${away ? "お題一覧" : "練習一覧"}で受ける。拒否 ${denied}`, async t => {
    const reply = Promise.withResolvers();
    const message = "ルームへの保存を一時休止しています。";
    const { page, notices, opt, settle } = await notificationRoom(t, async route => {
      await reply.promise;
      return denied ? route.fulfill({ status: 503, json: { error: message } }) : route.fulfill({ json: { status: "failed" } });
    });
    try {
      await finishTrial(page);
      await opt.check();
      await settle();
      await passFifth(page);
      await page.locator("#drill-room-info a").click();
      const back = page.getByRole("link", { name: /基礎練習へ/ });
      await back.waitFor();
      if (away) {
        const done = page.waitForEvent("requestfinished", request => request.url().endsWith("/training/passes"));
        reply.resolve();
        await done;
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      }
      await back.click();
      await checkList(page, "roman");
      if (!away) reply.resolve();
      await page.getByText(denied ? message : "連携先への通知は確認できませんでした", { exact: false }).first().waitFor({ timeout: 5000 });
      assert.deepEqual(notices, [true]);
      assert.equal(await retryPass(page).count(), Number(denied));
      assert.equal(page.requestsSeen.filter(([, path]) => path.endsWith("/join")).length, 1);
    } finally {
      reply.resolve();
    }
  });

for (const target of [false, true]) test("初合格通知を保存中にお題一覧を往復して初合格。オン " + target, async t => {
  const { page, notices, opt, stored, settle } = await notificationRoom(t);
  await finishTrial(page);
  if (!target) await opt.check();
  await settle();
  assert.equal(await stored(), !target);
  await page.evaluate(() => new Promise(held => {
    navigator.locks.request("dakenbu_training_v1:A", () => new Promise(release => { window.release = release; held(); }));
  }));
  try {
    await opt.setChecked(target);
    await page.locator("#drill-room-info a").click();
    await page.getByRole("link", { name: /基礎練習へ/ }).click();
    await checkList(page, "roman");
    const waiting = await page.getByText(/保存が済むまで通知はオフ/).isVisible();
    await button(page, "5級の力だめし").click();
    await page.locator(".drill-spelling input:focus").waitFor();
    for (let i = 0; i < 8; i++) await page.keyboard.type(await page.locator(".drill-spelling > div").innerText());
    await page.getByText(/合格をルームに記録しました/).waitFor();
    assert.deepEqual(notices, [false]);
    assert.equal(waiting, true);
  } finally {
    await page.evaluate(() => window.release());
  }
  await settle();
  await button(page, "練習一覧へ").click();
  await checkList(page, "roman");
  assert.equal(await stored(), target);
  assert.equal(await opt.isChecked(), target);
  assert.deepEqual(notices, [false]);
});

test("初合格通知が保存先でオフに変わった直後の再保存では合格だけを送る", async t => {
  const { page, notices, opt, settle } = await notificationRoom(t, (route, attempt) =>
    attempt === 1 ? route.abort() : route.fulfill({ json: { status: "saved" } }));
  await finishTrial(page);
  await opt.check();
  await settle();
  await passFifth(page);
  await retryPass(page).waitFor();
  await settle();
  // The storage event from the other page has not been handled yet.
  await page.evaluate(() => {
    for (const key of ["dakenbu_training_v1:A", "dakenbu_training_v2:A"]) {
      const p = JSON.parse(localStorage.getItem(key));
      delete p.notifyTarget;
      localStorage.setItem(key, JSON.stringify(p));
    }
  });
  assert.equal(await opt.isChecked(), true);
  await retryPass(page).click();
  await page.getByText(/5級　合格をルームに記録しました/).waitFor();
  assert.deepEqual(notices, [true, false]);
});

for (const target of [true, false]) for (const fail of [false, true]) {
  test("初合格通知を保存中に中断して一覧へ戻る オン " + target + " 保存失敗 " + fail, async t => {
    const { page, notices, opt, stored, settle } = await notificationRoom(t);
    await finishTrial(page);
    if (!target) {
      await opt.check();
      await settle();
    }
    assert.equal(await stored(), !target);
    await button(page, "5級の力だめし").click();
    await page.locator(".drill-spelling input:focus").waitFor();
    await page.evaluate(() => new Promise(ready => {
      navigator.locks.request("dakenbu_training_v1:A", () => new Promise(release => { window.release = release; ready(); }));
    }));
    await opt.setChecked(target);
    await button(page, "中断して一覧へ").click();
    await checkList(page, "roman");
    const pending = page.getByText(/保存が済むまで通知はオフ/);
    assert.ok(await pending.isVisible());
    assert.equal(await stored(), !target);
    await page.evaluate(block => { window.block = block; window.release(); }, fail);
    await settle();
    await pending.waitFor({ state: "hidden" });
    if (fail) {
      assert.equal(await opt.isChecked(), false);
      assert.equal(await stored(), !target);
      const retry = button(page, "各級の通知を" + (target ? "オン" : "オフ") + "で保存し直す");
      await page.evaluate(() => { window.block = false; });
      await retry.click();
      await settle();
      await retry.waitFor({ state: "hidden" });
    }
    assert.equal(await stored(), target);
    assert.equal(await opt.isChecked(), target);
    await passFifth(page, true);
    assert.deepEqual(notices, [target]);
    await page.reload();
    await checkList(page, "roman");
    assert.equal(await opt.isChecked(), target);
  });
}

for (const retryChoice of [true, false]) test("初合格通知をオフにできないまま配列を変更し、もう一度保存する " + retryChoice, async t => {
  const { page, notices, opt, stored, settle } = await notificationRoom(t);
  const retryOff = button(page, "各級の通知をオフで保存し直す");
  await opt.check();
  await settle();
  assert.equal(await stored(), true);
  await page.evaluate(() => { window.block = true; });
  await opt.uncheck();
  await retryOff.waitFor();
  await page.evaluate(() => { window.block = false; });
  await page.keyboard.press("Shift+Digit2");
  await settle();
  assert.equal(await retryOff.isVisible(), true);
  assert.equal(await opt.isChecked(), false);
  assert.equal(await stored(), true);
  await finishTrial(page);
  await passFifth(page, true);
  assert.deepEqual(notices, [false]);
  assert.equal(await retryOff.isVisible(), true);
  if (retryChoice) {
    await retryOff.click();
    await settle();
    assert.equal(await stored(), false);
    assert.equal(await retryOff.count(), 0);
  }
  await page.reload();
  await checkList(page, "roman");
  assert.equal(await opt.isChecked(), !retryChoice);
  assert.deepEqual(notices, [false]);
});

test("英字の消去に失敗しても教材更新とかな切替で案内を失わず、本人の再確認で消せる", async t => {
  const page = await visit(t, { init: blockWrites });
  await finishTrial(page);
  await holdRoman(page);
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  await page.evaluate(() => { window.block = true; });
  const erase = button(page, "基礎練習の記録を消す");
  page.once("dialog", d => d.accept());
  await erase.click();
  await page.route(gatePath, route => route.fulfill({ json: { version: "0".repeat(64), kanaVersion: "0".repeat(64) } }));
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.getByText(/履歴を消しています/).waitFor();
  await page.evaluate(() => window.release());
  await reload(page).waitFor();
  const message = page.getByRole("alert").filter({ hasText: "保存済みの記録を消去できません" });
  assert.equal(await message.count(), 1);
  await switchKana(page);
  await page.getByText(/かな入力のお題が更新/).waitFor();
  assert.equal(await message.count(), 1);
  await roman(page).click();
  const dialog = page.waitForEvent("dialog");
  const next = erase.click();
  const prompt = await dialog;
  await prompt.dismiss();
  await next;
  assert.match(prompt.message(), /新しい記録も消えます/);
  assert.equal(await message.count(), 1);
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  await page.evaluate(() => { window.block = false; });
  page.once("dialog", d => d.accept());
  await erase.click();
  await reload(page).waitFor();
  assert.equal((await saved(page, romanKey)).state, "cleared");
  assert.equal(await message.count(), 0);
  assert.equal(await erase.count(), 0);
  assert.match(await page.locator(".drill").innerText(), /履歴を消去しました/);
  await page.unroute(gatePath);
  await reload(page).click();
  await checkList(page, "roman");
  assert.ok(await button(page, "5級の力だめし").isDisabled());
});

for (const recovery of ["再消去", "読み直して保存", "読み直して破棄", "教材更新", "再保存中に切替"]) test("消去印の保存に失敗したまま" + recovery, async t => {
  const repeat = !recovery.startsWith("読み直");
  const page = await visit(t);
  await finishTrial(page);
  await page.evaluate(([key, repeat]) => {
    const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, value) {
      if (k === key && JSON.parse(value).state === "cleared") {
        window.denyRead ??= !repeat;
        if (!window.allowMarker) throw Error("blocked");
      }
      return set.call(this, k, value);
    };
    Storage.prototype.getItem = function (k) {
      if (window.denyRead && k === key) throw Error("blocked");
      return get.call(this, k);
    };
  }, [romanKey, repeat]);
  const erase = button(page, "基礎練習の記録を消す");
  page.once("dialog", d => d.accept());
  await erase.click();
  if (repeat) {
    await page.getByText(/履歴をリセットしました/).waitFor();
    page.once("dialog", d => d.accept());
    await erase.click();
  } else {
    await reread(page).waitFor();
    assert.match(await page.locator(".drill").innerText(), /履歴の消去を確認できません/);
    await switchKana(page);
    assert.match(await page.locator(".drill").innerText(), /英字・ローマ字.*切り替えて.*読み直し/);
    await roman(page).click();
    await page.evaluate(() => { window.denyRead = false; });
    await reread(page).click();
  }
  await checkList(page, "roman");
  await page.evaluate(() => navigator.locks.request("dakenbu_training_v1", () => {}));
  assert.ok(await button(page, "5級の力だめし").isDisabled());
  assert.equal(await saved(page, "dakenbu_training_v1"), null);
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  const warning = page.getByText(/履歴をリセットしましたが、端末からの削除は完了していません/);
  assert.equal(await warning.count(), 1);
  if (recovery === "再消去") {
    await page.evaluate(() => { window.allowMarker = true; });
    await page.getByRole("slider", { name: "キーボード配列" }).press("ArrowRight");
    await page.evaluate(() => navigator.locks.request("dakenbu_training_v1", () => {}));
    const fresh = await saved(page, romanKey);
    assert.deepEqual(fresh.completed, []);
    assert.equal(fresh.layout, "us");
    assert.equal(await warning.count(), 0);
    return;
  }
  // Only the marker write is still blocked. A fresh reader can
  // finish removing the old record without a new clear.
  await button(page, "仮入部を始める").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjfj");
  await leaveResult(page).waitFor();
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  if (recovery === "教材更新") {
    await discoverUpdate(page);
    await page.evaluate(() => { window.allowMarker = true; });
    await retry(page).click();
    await reload(page).waitFor();
    assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
    assert.equal(await warning.count(), 0);
    assert.match(await page.locator(".drill").innerText(), /履歴を消去しました。.*一覧/);
    await reload(page).click();
    await checkList(page, "roman");
    assert.equal(await button(page, "5級の力だめし").isDisabled(), false);
    return;
  }
  if (recovery === "再保存中に切替") {
    await holdRoman(page);
    await page.evaluate(() => { window.allowMarker = true; });
    await retryResult(page).click();
    await switchKana(page);
    await page.evaluate(() => window.release());
    await warning.waitFor({ state: "hidden" });
    await page.evaluate(() => navigator.locks.request("dakenbu_training_v1", () => {}));
    assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
    const message = await page.getByText(/以前の履歴を消去しました/).innerText();
    assert.doesNotMatch(message, /切り替えると、一覧/);
    assert.match(message, /英字・ローマ字.*今回の結果/);
    await roman(page).click();
    await button(page, "練習一覧へ").click();
    await checkList(page, "roman");
    assert.equal(await button(page, "5級の力だめし").isDisabled(), false);
    return;
  }
  await switchKana(page);
  const peer = await visit(t, { context: page.context() });
  await roman(peer).click();
  await checkList(peer, "roman");
  await peer.waitForFunction(k => JSON.parse(localStorage.getItem(k))?.state === "cleared", romanKey);
  await warning.waitFor({ state: "hidden", timeout: 3000 });
  assert.equal((await saved(page, romanKey)).state, "cleared");
  const receipt = page.getByText(/以前の履歴を消去しました/);
  assert.match(await receipt.innerText(), /英字・ローマ字.*今回の結果/);
  assert.doesNotMatch(await receipt.innerText(), /切り替えると、一覧/);
  await roman(page).click();
  assert.ok(await leaveResult(page).isVisible());
  assert.equal(await receipt.count(), 1);
  await retryResult(page).click();
  await leaveResult(page).waitFor();
  assert.equal(await receipt.count(), 1);
  if (recovery.endsWith("破棄")) {
    page.once("dialog", d => d.accept());
    await leaveResult(page).click();
  } else {
    await page.evaluate(() => { window.allowMarker = true; });
    await retryResult(page).click();
    await button(page, "練習一覧へ").click();
  }
  await checkList(page, "roman");
  assert.equal(await receipt.count(), 0);
  assert.equal(await button(page, "5級の力だめし").isDisabled(), recovery.endsWith("破棄"));
});

test("消去印の保存時に読めなくなり、配列の変更中に復旧しても消去完了とみなさない", async t => {
  const page = await visit(t);
  await finishTrial(page);
  await holdRoman(page);
  await page.evaluate(key => {
    const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
    let blocked = 0;
    Storage.prototype.setItem = function (k, value) {
      if (k === key && JSON.parse(value).state === "cleared") {
        blocked = 2;
        throw Error("blocked");
      }
      return set.call(this, k, value);
    };
    Storage.prototype.getItem = function (k) {
      if (k === key && blocked > 0) {
        blocked--;
        throw Error("blocked");
      }
      return get.call(this, k);
    };
  }, romanKey);
  page.once("dialog", d => d.accept());
  await button(page, "基礎練習の記録を消す").click();
  await page.keyboard.press("Shift+Digit2");
  await page.evaluate(() => window.release());
  await page.evaluate(() => navigator.locks.request("dakenbu_training_v1", () => {}));
  assert.equal(await saved(page, "dakenbu_training_v1"), null);
  assert.deepEqual((await saved(page, romanKey)).completed, ["intro"]);
  const text = await page.locator(".drill").innerText();
  assert.doesNotMatch(text, /練習履歴が消去されました/);
  assert.match(text, /履歴の消去を確認できません|履歴をリセットしましたが/);
});

test("英字の消去に失敗し、別タブで消去後に新しい記録ができたら対象を再確認する", async t => {
  const page = await visit(t, { init: blockWrites });
  await finishTrial(page);
  await page.evaluate(() => { window.block = true; });
  const erase = button(page, "基礎練習の記録を消す");
  page.once("dialog", d => d.accept());
  await erase.click();
  await page.getByText(/保存済みの記録を消去できません/).waitFor();
  await page.evaluate(() => { window.block = false; });
  const peer = await visit(t, { context: page.context() });
  peer.once("dialog", d => d.accept());
  await button(peer, "基礎練習の記録を消す").click();
  await page.getByText(/練習履歴が消去されました/).waitFor();
  await finishTrial(peer);
  const before = await saved(page, romanKey);
  assert.deepEqual(before.completed, ["intro"]);
  assert.doesNotMatch(await page.locator(".drill").innerText(), /再び「基礎練習の記録を消す/);
  const dialog = page.waitForEvent("dialog");
  const click = erase.click();
  const prompt = await dialog;
  await prompt.dismiss();
  await click;
  assert.match(prompt.message(), /新しい記録も消えます/);
  assert.deepEqual(await saved(page, romanKey), before);
  await page.evaluate(() => { window.block = true; });
  page.once("dialog", d => d.accept());
  await erase.click();
  await page.getByText(/保存済みの記録を消去できません/).waitFor();
  assert.doesNotMatch(await page.locator(".drill").innerText(), /練習履歴が消去されました/);
  assert.deepEqual(await saved(page, romanKey), before);
});

test("英字の履歴を消去する前に参加者が交代したら入口に戻り、消去し直さない", async t => {
  const page = await visit(t, { room });
  await page.locator('input[name="nickname"]').fill("部員");
  await page.locator('button[value="training"]').click();
  await finishTrial(page);
  const key = romanKey + ":A";
  const before = await saved(page, key);
  assert.deepEqual(before.completed, ["intro"]);
  const peer = await visit(t, { context: page.context() });
  await page.evaluate(() => new Promise(ready => {
    navigator.locks.request("dakenbu_training_v1:A", () => new Promise(release => { window.release = release; ready(); }));
  }));
  page.once("dialog", d => d.accept());
  await button(page, "このブラウザの練習履歴を消す").click();
  await peer.evaluate(() => localStorage.setItem("dakenbu_member_lab",
    JSON.stringify({ nickname: "部員B", anonymousToken: "test-only-B" })));
  await page.evaluate(() => window.release());
  await page.evaluate(() => navigator.locks.request("dakenbu_training_v1:A", () => {}));
  await page.locator('input[name="nickname"]').waitFor();
  assert.match(await page.locator("body").innerText(), /未保存の結果は引き継ぎません/);
  assert.doesNotMatch(await page.locator("body").innerText(), /新しい記録も消えます/);
  assert.deepEqual(await saved(page, key), before);
  assert.equal(await saved(page, romanKey + ":B"), null);
});

for (const part of ["共通の配列", "練習履歴", "ガイド"]) test("練習設定を保存できなかった部分を示し、選択を変えずに保存し直す " + part, async t => {
  const page = await visit(t, { width: 390, height: 844, init: () => {
    const layout = "dakenbu_training_layout";
    if (!localStorage.getItem(layout)) localStorage.setItem(layout, "jis");
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (window.deny === "共通の配列" ? key === layout :
          window.deny && key.startsWith("dakenbu_training_v")) throw Error("unavailable");
      return set.call(this, key, value);
    };
  } });
  await checkList(page, "roman");
  await page.evaluate(part => { window.deny = part; }, part);
  const guide = page.getByRole("switch", { name: "キーと指のガイド" });
  if (part === "ガイド") {
    await button(page, "練習設定").click();
    await guide.click();
    await page.locator("dialog footer [role=status]").waitFor();
    await page.keyboard.press("Escape");
  } else await page.keyboard.press("Shift+Digit2");
  const again = button(page, "練習設定を保存し直す");
  await again.waitFor({ timeout: 3500 });
  assert.match(await page.locator(".drill").innerText(), part === "共通の配列" ? /練習履歴にだけ保存/
    : part === "練習履歴" ? /共通の配列は保存/ : /ガイドを保存できません/);
  const layout = () => page.evaluate(() => localStorage.getItem("dakenbu_training_layout"));
  assert.equal(await layout(), part === "練習履歴" ? "us" : "jis");
  await page.evaluate(() => { window.deny = ""; });
  await finishTrial(page);
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).completed.includes("intro"), romanKey);
  assert.ok(await again.isEnabled());
  const history = await saved(page, romanKey);
  if (part === "共通の配列") assert.equal(history.layout, "us");
  if (part === "練習履歴") assert.equal(history.layout, "jis");
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    window.written = [];
    Storage.prototype.setItem = function (k, v) {
      window.written.push(k);
      return set.call(this, k, v);
    };
  });
  await again.click();
  await again.waitFor({ state: "detached" });
  const written = await page.evaluate(() => window.written);
  assert.equal(written.includes("dakenbu_training_layout"), part === "共通の配列");
  assert.equal(written.includes(romanKey), part !== "共通の配列");
  assert.equal(await layout(), part === "ガイド" ? "jis" : "us");
  assert.equal((await saved(page, romanKey)).guide, part !== "ガイド");
  await page.reload();
  await checkList(page, "roman");
  await button(page, "練習設定").click();
  assert.equal(await guide.getAttribute("aria-checked"), String(part !== "ガイド"));
  assert.equal(await page.locator('dialog [aria-label="キーボード配列"]').getAttribute("aria-valuetext"),
    part === "ガイド" ? "日本語 JIS" : "英語 US");
});
