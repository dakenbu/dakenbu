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
    page.once("dialog", d => d.accept());
    await button(page, "基礎練習の記録を消す").click();
    await page.getByRole("alert").first().waitFor();
    const message = await page.locator(".drill").innerText();
    assert.doesNotMatch(message, /もう一度消去/);
    assert.match(message, after ? /履歴を消去しましたが/ : /履歴は消去していません/);
    assert.equal(await button(page, "5級の力だめし").count(), 0);
    assert.equal(await reread(page).count(), 1);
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
  await roman(page).click();
  await reload(page).waitFor();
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
