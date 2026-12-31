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

async function failTrial(page) {
  await page.evaluate(() => { window.block = true; });
  await page.getByRole("button", { name: /仮入部を始める/ }).click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjfj");
  await button(page, "練習一覧へ").click();
  await page.getByText(/進捗を保存できません/).waitFor();
  assert.ok(await button(page, "5級の力だめし").isEnabled());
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
  await update(page, button(page, "5級の力だめし"));
  assert.equal(await reload(page).count(), 0);
  assert.equal(await saved(page, romanKey), null);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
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

test("かな教材の取得失敗から再試行しても英字の未保存を維持し、一覧に戻れる", async t => {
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
  assert.ok(await button(page, "5級の力だめし").isEnabled());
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
  await update(page, button(page, "5級の力だめし"));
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
  await update(page, button(page, "5級の力だめし"));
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
  await button(page, "練習一覧へ").click();
  assert.ok(await button(page, "5級の力だめし").isEnabled());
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
  assert.ok(await button(page, "5級の力だめし").isEnabled());
  const after = await saved(page, romanKey);
  assert.deepEqual(after.completed, fail ? [] : ["intro"]);
  assert.equal(after.guide, false);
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
  assert.ok(await button(page, "5級の力だめし").isEnabled());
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
  await button(page, "練習一覧へ").click();
  await page.getByText(/進捗を保存できません/).waitFor();
  await switchKana(page);
  await update(page, task(page, "jk-trial"), "kanaVersion");
  const original = await saved(page, romanKey);
  const replace = data => page.evaluate(([k, p]) => {
    window.block = false;
    localStorage.setItem(k, JSON.stringify(p));
  }, [romanKey, data]);
  for (const invalid of [{ ...original, guide: "broken" }, { ...original, completed: [] }]) {
    await replace(invalid);
    await retry(page).click();
    await page.evaluate(key => navigator.locks.request(key, () => {}), "dakenbu_training_v1");
    assert.deepEqual(await saved(page, romanKey), invalid);
    await discard(page).waitFor();
    await roman(page).click();
    assert.ok(await button(page, "4級の力だめし").isEnabled());
    await switchKana(page);
  }
  await replace(original);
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
  await reload(page).or(retry(page)).waitFor();
  assert.equal(await reload(page).count(), 0);
  assert.match(await page.locator("body").innerText(), /4級.*開きました/);
  assert.deepEqual(await saved(page, romanKey), { ...original, completed: [] });
  await replace(original);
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
  await button(page, "練習一覧へ").click();
  await page.getByText(/進捗を保存できません/).waitFor();
  await update(page, button(page, "5級の力だめし"));
  await page.evaluate(k => {
    window.block = false;
    window.addEventListener("storage", event => { if (event.key === k) window.sawDamage = true; });
  }, key);
  const broken = damage === "JSON" ? "{broken" : JSON.stringify({ ...before, state: damage });
  await peer.evaluate(([k, value]) => localStorage.setItem(k, value), [key, broken]);
  if (viaPeer) await page.waitForFunction(() => window.sawDamage);
  assert.equal(await reload(page).count(), 0);
  await retry(page).click();
  await page.evaluate(() => navigator.locks.request("dakenbu_training_v1:A", () => {}));
  assert.equal(await page.evaluate(k => localStorage.getItem(k), key), broken);
  assert.equal(await reload(page).count(), 0);
  await discard(page).waitFor();
  await page.evaluate(([k, p]) => localStorage.setItem(k, JSON.stringify(p)), [key, before]);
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
  await button(page, "練習一覧へ").click();
  await page.getByText(/進捗を保存できません/).waitFor();
  await update(page, button(page, "5級の力だめし"));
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
  await retry(page).click();
  await page.evaluate(k => navigator.locks.request(k, () => {}), oldKey);
  await discard(page).waitFor();
  assert.deepEqual(await saved(page, romanKey), previous);
  assert.equal(await page.evaluate(k => localStorage.getItem(k), oldKey), "{broken");
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [oldKey, original]);
  await retry(page).click();
  await reload(page).waitFor();
  const after = await saved(page, romanKey);
  assert.deepEqual(after.completed, ["intro"]);
  assert.deepEqual(after.exams.test5, ["guided"]);
  await reload(page).click();
  await checkList(page, "roman");
  assert.ok(await button(page, "4級の力だめし").isEnabled());
});
