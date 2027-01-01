import assert from "node:assert/strict";
import { test } from "node:test";
import { strokes } from "../src/shared/kana-training.ts";
import { applyChange } from "../src/client/training/kana/progress.ts";
import {
  course, version, currentVersions, checkStamps, storage, browser, progress, button, board, task, saved, savedPass, active, correct, switchKana, visit,
  start, send, shot, gatePath, nextVersion, leave, exitSummary, reading, finish, painted, received,
  checkExam, releaseVersion, checkTraffic, interception, methodKey, checkList,
} from "./kana-training-browser.mjs";

test("開始待ちで別の課題、別の方式、別の操作に移れば古い応答で始まらない", async t => {
  const page = await visit(t, { initial: progress(1) });
  await switchKana(page);
  const old = await nextVersion(page);
  await task(page, "jk-g5-middle").click();
  const delayed = await old.intercepted;
  assert.equal(delayed.request().headers().referer, undefined);
  await task(page, "jk-g5-ring").click();
  await active(page);
  await releaseVersion(page, delayed);
  await page.keyboard.press("s");
  assert.equal(await reading(page), "とり");
  assert.equal(await correct(page), 1);
  await leave(page);
  // Test the order of the response and the two switches independently
  // of scrolling time. A separate test checks the 1999/2000 ms boundary.
  const now = new Date("2026-01-02T00:00:00.000Z");
  await page.clock.install({ time: now });
  const stale = await nextVersion(page);
  await page.clock.pauseAt(new Date(now.getTime() + 60000));
  await task(page, "jk-g5-middle").click();
  const previous = await stale.intercepted;
  await button(page, "英字・ローマ字").click();
  await switchKana(page);
  await page.clock.resume();
  await releaseVersion(page, previous);
  assert.equal(await board(page).count(), 0);
  await button(page, "キーの位置を確かめる").click();
  await button(page, "キーの確認を閉じる").click();
  assert.equal((await saved(page)).resume, "jk-g5-ring");
  const inFlight = await nextVersion(page);
  await task(page, "jk-g5-exam").click();
  const late = await inFlight.intercepted;
  await button(page, "練習設定").click();
  await page.keyboard.press("Escape");
  await releaseVersion(page, late);
  assert.equal(await board(page).count(), 0);
  assert.equal((await saved(page)).resume, "jk-g5-ring");
});

test("やり直しの版を待つ間の再開と更新検知。古い版でも今の回を完了できる", async t => {
  const page = await visit(t);
  await switchKana(page);
  await start(page, "jk-trial");
  await page.keyboard.press("f");
  const delayed = await nextVersion(page);
  await button(page, "やり直す").click();
  const response = await delayed.intercepted;
  await board(page).focus();
  await active(page);
  await page.keyboard.press("j");
  await releaseVersion(page, response);
  assert.equal(await correct(page), 2);
  const newer = await nextVersion(page);
  await button(page, "やり直す").click();
  await (await newer.intercepted).fulfill({ json: { kanaVersion: "0".repeat(64) } });
  await page.getByText(/かな入力のお題が更新/).waitFor();
  assert.ok(await button(page, "やり直す").isDisabled());
  await board(page).focus();
  await active(page);
  await send(page, strokes("まははまはま"));
  await exitSummary(page);
  await button(page, "英字・ローマ字").click();
  assert.ok(await page.locator(".drill-item").first().isEnabled());
  await page.route(gatePath, route => route.abort());
  await switchKana(page);
  assert.ok(await task(page, "jk-trial").isDisabled());
  assert.ok((await saved(page)).completed["jk-trial"]);
});

test("保留したやり直しは、再開だけでも正打だけでも取り消す", async t => {
  const page = await visit(t);
  await switchKana(page);
  await start(page, "jk-trial");
  await page.keyboard.press("f");
  for (const resume of [true, false]) {
    const gate = await nextVersion(page);
    const restart = button(page, "やり直す");
    if (resume) await restart.focus();
    await restart.evaluate(el => el.click());
    const reply = await gate.intercepted;
    if (resume) {
      await board(page).focus();
      await active(page);
    } else await page.keyboard.press("j");
    await releaseVersion(page, reply);
    assert.equal(await correct(page), resume ? 1 : 2);
  }
  const gate = await nextVersion(page);
  await button(page, "やり直す").evaluate(el => el.click());
  const late = await gate.intercepted;
  await page.keyboard.press("Escape");
  await releaseVersion(page, late);
  await page.locator(".kana-intro").waitFor();
  assert.equal(await board(page).count(), 0);
});

test("版確認の上限は2秒。応答がなくても1999ミリ秒では待ち、2000で始める", async t => {
  const page = await visit(t);
  await switchKana(page);
  const now = new Date("2026-01-02T00:00:00.000Z");
  await page.clock.install({ time: now });
  const gate = await nextVersion(page);
  await page.clock.pauseAt(new Date(now.getTime() + 60000));
  await task(page, "jk-trial").evaluate(el => el.click());
  const held = await gate.intercepted;
  await page.clock.fastForward(1999);
  // Drain tasks without advancing virtual time, including a queued React update.
  await page.evaluate(() => new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); port2.close(); resolve(); };
    port2.postMessage(null);
  }));
  assert.equal(await board(page).count(), 0);
  await page.clock.fastForward(1);
  await active(page);
  assert.equal(await correct(page), 0);
  await held.abort().catch(() => {});
});

test("通信失敗・形式違い・旧API応答・2秒のタイムアウトでは手元のお題を使う", async t => {
  const page = await visit(t);
  await switchKana(page);
  for (const json of [{ kanaVersion: "X".repeat(64) }, { kanaVersion: "A".repeat(64) }, { kanaVersion: "0".repeat(63) },
    { version: "1".repeat(64) }, "500", null, "delay"]) {
    const check = await nextVersion(page);
    await task(page, "jk-trial").click();
    const route = await check.intercepted;
    if (!json) await route.abort();
    else if (json === "500") await route.fulfill({ status: 500, json: { kanaVersion: "0".repeat(64) } });
    else if (json !== "delay") await route.fulfill({ json });
    await active(page);
    if (json === "delay") {
      await route.fulfill({ json: { kanaVersion: "0".repeat(64) } }).catch(() => {});
    }
    await leave(page);
    assert.ok(await task(page, "jk-trial").isEnabled());
  }
});

test("別タブの履歴消去は一時停止と未開始の回を終了し、遅い応答を無効にする", async t => {
  const context = await browser.newContext({ locale: "ja-JP", serviceWorkers: "block", viewport: { width: 1152, height: 900 } });
  t.after(() => context.close());
  const page = await visit(t, { context });
  await switchKana(page);
  await start(page, "jk-trial");
  await page.keyboard.press("f");
  await page.keyboard.press("Tab");
  const other = await visit(t, { context });
  await switchKana(other);
  const erase = async () => {
    other.once("dialog", dialog => dialog.accept());
    await button(other, "かな入力の履歴と設定を消す").click();
  };
  await erase();
  await page.locator(".kana-intro").waitFor();
  assert.equal((await saved(page)).generation, 1);
  await page.bringToFront();
  const request = await nextVersion(page);
  await task(page, "jk-trial").click();
  const response = await request.intercepted;
  // Clear from the other page without activating it. A window blur must
  // not mask a missing generation check in this test.
  await page.evaluate(() => {
    window.lostFocus = false;
    window.addEventListener("blur", () => { window.lostFocus = true; }, { once: true });
    document.addEventListener("visibilitychange", () => { if (document.hidden) window.lostFocus = true; });
  });
  other.once("dialog", dialog => dialog.accept());
  await button(other, "かな入力の履歴と設定を消す").evaluate(el => el.click());
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).generation === 2, storage);
  await releaseVersion(page, response);
  assert.equal(await board(page).count(), 0);
  assert.deepEqual(await saved(page), progress(0, { generation: 2 }));
  assert.equal(await page.evaluate(() => window.lostFocus), false);
});

const roomNames = new WeakMap();
const revisions = new WeakMap();
const roomFixtureMembers = new WeakMap();
const roomFixture = (route, path) => {
  if (/^\/api\/r\/[^/]+$/.test(path)) {
    const slug = path.split("/").at(-1);
    return route.fulfill({ json: { room: { slug, id: slug, name: "研究室", weeklyTotalKeys: 0, memberCount: 2,
      hasPasscode: false, packs: [{ id: "regular", title: "テスト" }] } } });
  }
  if (path.endsWith("/join")) return route.fulfill({ json: processJoin(route, path) });
  return route.abort();
};

// Change server state at processing time, separately from response delivery.
function processJoin(route, path) {
  // A known credential renames its owner. A name alone never restores an ID.
  const { nickname, anonymousToken, expectedNickname } = route.request().postDataJSON();
  const slug = path.split("/")[3];
  const context = route.request().frame().page().context();
  const known = roomFixtureMembers.get(context) ?? new Map([["test-only-lab-C", "lab-C"]]);
  roomFixtureMembers.set(context, known);
  let id = known.get(anonymousToken);
  if (!id?.startsWith(slug + "-")) {
    const base = slug + "-" + nickname;
    id = base;
    for (let n = 2; known.has("test-only-" + id); n++) id = base + "-" + n;
    known.set("test-only-" + id, id);
  }
  const names = roomNames.get(context) ?? new Map();
  roomNames.set(context, names);
  const versions = revisions.get(context) ?? new Map();
  revisions.set(context, versions);
  const previous = names.get(id);
  if (!names.has(id) || expectedNickname === undefined || previous === expectedNickname) names.set(id, nickname);
  if (previous && previous !== names.get(id)) versions.set(id, (versions.get(id) ?? 0) + 1);
  assert.equal(route.request().postDataJSON().nicknameRevision, undefined);
  return { anonymousToken: "test-only-" + id, member: {
    id, nickname: names.get(id), nicknameRevision: versions.get(id) ?? 0, linkedUserId: null, training: { bestGrade: null, passes: [], notification: null },
  } };
}

const lastJoin = page => JSON.parse(page.requestsSeen.filter(([, path]) => path.endsWith("/join")).at(-1)[2]);

async function enter(page, name, { restored = false } = {}) {
  await page.locator('input[name="nickname"]').fill(name);
  // Use the submit button's native keyboard action for repeated setup.
  // Dedicated entry and request-order tests also exercise pointer clicks.
  await page.locator('button[value="training"]').press("Enter");
  if (restored) await checkList(page);
  else await switchKana(page);
  await page.locator("#kana-storage").getByText(new RegExp(name)).waitFor();
}

test("一覧を開いた後のアイコン取得を許し、クエリ付きの通信は検出する", async t => {
  const page = await visit(t);
  await button(page, "かな入力（JIS）").waitFor();
  const index = page.requestsSeen.length;
  await switchKana(page);
  // Force the browser's optional favicon request to arrive after the list.
  const status = await page.evaluate(async () => (await fetch("/favicon.svg")).status);
  assert.equal(status, 200);
  await checkTraffic(page, index);

  await page.evaluate(async () => { await fetch("/favicon.svg?unexpected=1"); });
  await assert.rejects(checkTraffic(page, index), {
    code: "ERR_ASSERTION", actual: "http://localhost/favicon.svg?unexpected=1",
  });
});

for (const room of [false, true]) test((room ? "ルーム" : "個人") +
  "で誤打・中断・不合格・再受験を含め、方式選択から一覧復帰まで記録を送らない", async t => {
  const page = await visit(t, { room: room ? roomFixture : undefined });
  if (room) {
    await page.locator('input[name="nickname"]').fill("A");
    await page.locator('button[value="training"]').click();
  }
  await button(page, "かな入力（JIS）").waitFor();
  const index = page.requestsSeen.length;
  await switchKana(page);
  await start(page, "jk-trial");
  await page.keyboard.press("s");
  await leave(page);
  await start(page, "jk-trial");
  await page.keyboard.press("s");
  await finish(page, 3);
  await exitSummary(page);
  await start(page, "jk-g5-exam");
  for (const misses of [5, 1]) {
    await send(page, Array(misses).fill({ code: "KeyZ", label: "z", shift: false }));
    await finish(page, 8);
    await page.getByRole("heading", { name: misses === 5 ? "不合格" : "合格", exact: true }).waitFor();
    if (misses === 5) {
      await button(page, "もう一度受ける").click();
      await active(page);
    }
  }
  await exitSummary(page);
  await checkTraffic(page, index);
});

test("ルームで参加者が確定する前は個人用も含めてかなの記録を開かない", async t => {
  const held = interception();
  const page = await visit(t, {
    room: (route, path) => path.endsWith("/join") ? held.resolve(route) : roomFixture(route, path),
    init: () => {
      const key = "dakenbu_training_jis_kana_v1";
      localStorage.setItem(key, "personal");
      window.reads = [];
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function (name) {
        if (name.startsWith(key)) window.reads.push(name);
        return read.call(this, name);
      };
    },
  });
  await page.locator('input[name="nickname"]').fill("A");
  await page.locator('button[value="training"]').click();
  const route = await held.promise;
  await painted(page);
  assert.deepEqual(await page.evaluate(() => window.reads), []);
  await roomFixture(route, "/api/r/lab/join");
  await switchKana(page);
  await start(page, "jk-trial");
  await finish(page, 3);
  assert.deepEqual(await page.evaluate(() => [...new Set(window.reads)]), [storage + ":lab-A"]);
  assert.equal(await page.evaluate(k => localStorage.getItem(k), storage), "personal");
});

test("入力方式は入室確定後にタブの参加者IDで復元し、改名と問題集への往復で引き継ぐ", async t => {
  const gate = interception();
  const page = await visit(t, { room: (route, path) => path.endsWith("/join") ? gate.resolve(route) : roomFixture(route, path),
    init: () => {
      const key = "dakenbu_training_method_v1";
      localStorage.setItem(key, "kana");
      sessionStorage.setItem(key, "kana");
      window.methods = [];
      for (const op of ["getItem", "setItem", "removeItem"]) {
        const original = Storage.prototype[op];
        Storage.prototype[op] = function (name, ...args) {
          if (name.startsWith(key)) window.methods.push([this === sessionStorage, op, name, ...args]);
          return original.call(this, name, ...args);
        };
      }
    },
  });
  const access = () => page.evaluate(() => window.methods);
  const memberKey = methodKey + ":lab-A";
  await page.locator('input[name="nickname"]').fill("A");
  await page.locator('button[value="training"]').click();
  const pending = await gate.promise;
  assert.deepEqual(await access(), []);
  await roomFixture(pending, "/api/r/lab/join");
  await checkList(page, "roman");
  assert.deepEqual(await access(), [[true, "getItem", memberKey]]);
  await switchKana(page);
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  await page.waitForFunction(k => !!JSON.parse(localStorage.getItem(k))?.completed["jk-trial"], storage + ":lab-A");
  assert.deepEqual(await access(), [[true, "getItem", memberKey], [true, "setItem", memberKey, "kana"]]);
  await page.route("**/api/r/**", req => roomFixture(req, new URL(req.request().url()).pathname));
  const beforeRestore = page.requestsSeen.length;
  await page.reload();
  await checkList(page);
  await checkTraffic(page, beforeRestore, {
    opening: true, roomJoin: { nickname: "A", anonymousToken: "test-only-lab-A", expectedNickname: "A" },
  });
  assert.ok(await task(page, "jk-g5-middle").isEnabled());
  await page.getByRole("link", { name: "ルームの問題集に戻る" }).click();
  await page.getByRole("link", { name: /基礎練習へ/ }).click();
  await checkList(page);
  await renameForm(page);
  await page.locator('input[name="nickname"]').fill("改名後");
  await page.locator('button[value="training"]').click();
  await checkList(page);
  await page.locator("#kana-storage").getByText(/改名後 さん/).waitFor();
  assert.deepEqual(await access(), Array.from({ length: 3 }, () => [true, "getItem", memberKey]));
  const fresh = await visit(t, { context: page.context(), room: roomFixture });
  await checkList(fresh, "roman");
  const copy = await visit(t, { opener: page, room: roomFixture });
  await checkList(copy);
  await replaceMember(copy, true);
  await copy.locator('input[name="nickname"]').fill("B");
  await copy.locator('button[value="training"]').click();
  await checkList(copy, "roman");
  await switchKana(copy);
  await copy.goto("http://localhost/r/other/training");
  await copy.locator('input[name="nickname"]').fill("B");
  await copy.locator('button[value="training"]').click();
  await checkList(copy, "roman");
  await button(copy, "英字・ローマ字").click();
  const records = await copy.evaluate(key => [sessionStorage, localStorage].map(store =>
    Object.fromEntries(Object.keys(store).filter(k => k.startsWith(key)).map(k => [k, store.getItem(k)]))), methodKey);
  assert.deepEqual(records, [{
    [methodKey]: "kana", [memberKey]: "kana", [methodKey + ":lab-B"]: "kana", [methodKey + ":other-B"]: "roman",
  }, { [methodKey]: "kana" }]);
});

test("入力方式の変更と教材取得の完了前に参加者が交代したら、旧画面から選択を書き戻さない", async t => {
  const page = await visit(t, { room: roomFixture });
  const held = interception();
  await page.route("**/Course-*.js", held.resolve, { times: 1 });
  await page.locator('input[name="nickname"]').fill("A");
  await page.locator('button[value="training"]').click();
  await button(page, "かな入力（JIS）").click();
  const request = await held.promise;
  const old = methodKey + ":lab-A";
  assert.equal(await page.evaluate(k => sessionStorage.getItem(k), old), "kana");
  // Deliberately omit the storage notification. The operator can click
  // before the browser delivers the event from another tab.
  await button(page, "英字・ローマ字").evaluate(el => {
    localStorage.removeItem("dakenbu_member_lab");
    el.click();
  });
  await page.locator('input[name="nickname"]').fill("B");
  await page.locator('button[value="training"]').click();
  await checkList(page, "roman");
  await button(page, "英字・ローマ字").focus();
  await request.fallback();
  await received(page, request);
  await checkList(page, "roman");
  assert.ok(await button(page, "英字・ローマ字").evaluate(el => document.activeElement === el));
  assert.deepEqual(await page.evaluate(keys => keys.map(k => sessionStorage.getItem(k)), [old, methodKey + ":lab-B"]), ["kana", null]);
  assert.equal(await saved(page, storage + ":lab-A"), null);
  assert.equal(await saved(page, storage + ":lab-B"), null);
});

for (const phase of ["開始直前", "版の確認中"]) test("英字の" + phase + "に参加者が替わったら、通知が届く前でも開始しない", async t => {
  const page = await visit(t, { room: roomFixture });
  await page.locator('input[name="nickname"]').fill("A");
  await page.locator('button[value="training"]').click();
  await checkList(page, "roman");
  await button(page, "英字・ローマ字").click();
  if (phase === "開始直前") {
    await painted(page);
    const before = page.requestsSeen.length;
    await button(page, "仮入部を始める").evaluate(el => {
      localStorage.removeItem("dakenbu_member_lab");
      el.click();
    });
    await painted(page);
    assert.ok(!page.requestsSeen.slice(before).some(([, path]) => path === "/api/training/version"));
  } else {
    const gate = await nextVersion(page);
    await button(page, "仮入部を始める").click();
    const pending = await gate.intercepted;
    await page.evaluate(() => localStorage.removeItem("dakenbu_member_lab"));
    await releaseVersion(page, pending);
  }
  await page.getByText(/参加者を確認するため/).waitFor();
  assert.equal(await page.locator(".drill-spelling input").count(), 0);
  assert.equal(await saved(page, "dakenbu_training_v2:lab-A"), null);
  assert.equal(await page.evaluate(k => sessionStorage.getItem(k), methodKey + ":lab-A"), "roman");
  await enter(page, "B");
  await checkList(page);
});

test("ルームの方式が初回だけ読めないときは記録を残し、押し直すと案内を消す", async t => {
  const page = await visit(t, { room: roomFixture, init: () => {
    const key = "dakenbu_training_method_v1:lab-A";
    sessionStorage.setItem(key, "kana");
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (name) {
      if (this === sessionStorage && name === key) {
        Storage.prototype.getItem = read;
        throw new Error("初回だけ読み出し不可");
      }
      return read.call(this, name);
    };
  } });
  await page.locator('input[name="nickname"]').fill("A");
  await page.locator('button[value="training"]').press("Enter");
  await checkList(page, "roman");
  const notice = page.locator("#training-method-notice");
  assert.match(await notice.textContent(), /選び直す/);
  const choice = () => page.evaluate(k => [sessionStorage.getItem(k), localStorage.getItem(k)], methodKey + ":lab-A");
  assert.deepEqual(await choice(), ["kana", null]);
  await button(page, "英字・ローマ字").press("Space");
  await checkList(page, "roman");
  assert.equal(await notice.textContent(), "");
  assert.deepEqual(await choice(), ["roman", null]);
});

test("ルームでは同じ方式の再保存が失敗しても画面は保ち、消せた古い選択を読み戻さない", async t => {
  const page = await visit(t, { room: roomFixture });
  await enter(page, "A");
  const memberKey = methodKey + ":lab-A";
  await page.evaluate(k => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === sessionStorage && key === k) throw new Error("一時保存不可");
      return write.call(this, key, value);
    };
  }, memberKey);
  await button(page, "かな入力（JIS）").click();
  await checkList(page);
  assert.match(await page.locator("#training-method-notice").textContent(), /選び直す/);
  assert.deepEqual(await page.evaluate(k => [sessionStorage.getItem(k), localStorage.getItem(k)], memberKey), [null, null]);
  await page.reload();
  await checkList(page, "roman");
});

test("ルームでかな・英字の履歴を消しても入力方式は残り、再読み込みでその一覧を開く", async t => {
  const page = await visit(t, { room: roomFixture });
  await enter(page, "A");
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  const kanaKey = storage + ":lab-A";
  await page.waitForFunction(k => !!JSON.parse(localStorage.getItem(k))?.completed["jk-trial"], kanaKey);
  for (const method of ["kana", "roman"]) {
    if (method === "roman") {
      await button(page, "英字・ローマ字").click();
      await button(page, "仮入部を始める").click();
      await page.locator(".drill-spelling input:focus").waitFor();
      await button(page, "中断して一覧へ").click();
      await button(page, "続きから練習する").waitFor();
    }
    const message = page.waitForEvent("dialog").then(async dialog => {
      await dialog.accept();
      return dialog.message();
    });
    await button(page, method === "kana" ? "かな入力の履歴と設定を消す" : "このブラウザの練習履歴を消す").click();
    assert.match(await message, /入力方式の選択は残ります。/);
    if (method === "kana") await page.waitForFunction(k => JSON.parse(localStorage.getItem(k))?.generation === 1, kanaKey);
    else await page.waitForFunction(() => JSON.parse(localStorage.getItem("dakenbu_training_v2:lab-A"))?.state === "cleared");
    assert.equal(await page.evaluate(k => sessionStorage.getItem(k), methodKey + ":lab-A"), method);
    await page.reload();
    await checkList(page, method);
    assert.ok(await button(page, "仮入部を始める").isVisible());
  }
});

for (const phase of ["成功", "失敗", "再試行"]) test("かな教材の取得" + phase + "時に交代通知を待たず、前の人の表示要求を取り消す", async t => {
  const page = await visit(t, { room: roomFixture });
  await page.locator('input[name="nickname"]').fill("A");
  await page.locator('button[value="training"]').click();
  await checkList(page, "roman");
  const held = interception();
  let calls = 0;
  await page.route("**/Course-*.js", route => ++calls === 1 ? held.resolve(route) : route.abort());
  await button(page, "かな入力（JIS）").click();
  const request = await held.promise;
  const failure = page.getByText("かな入力の基礎練習を読み込めませんでした。");
  const entry = page.getByText(/参加者を確認するため/);
  if (phase !== "再試行") await page.evaluate(() => localStorage.removeItem("dakenbu_member_lab"));
  if (phase === "成功") {
    await request.fallback();
    await received(page, request);
  } else await request.abort();
  if (phase === "再試行") {
    await failure.waitFor();
    const before = calls;
    await button(page, "もう一度試す").evaluate(el => {
      localStorage.removeItem("dakenbu_member_lab");
      el.click();
    });
    await painted(page);
    assert.equal(calls, before);
  }
  await entry.or(failure).first().waitFor();
  assert.ok(await entry.isVisible());
  assert.equal(await failure.count(), 0);
  assert.equal(await page.getByRole("group", { name: "入力方式" }).count(), 0);
  await page.locator('input[name="nickname"]').fill("B");
  await page.locator('button[value="training"]').click();
  await checkList(page, "roman");
  assert.deepEqual(await page.evaluate(key => [sessionStorage.getItem(key + ":lab-A"),
    sessionStorage.getItem(key + ":lab-B")], methodKey), ["kana", null]);
});

test("入室の応答で参加者IDが空なら入力方式を読み書きせず、入室画面でやり直せる", async t => {
  let valid = false;
  const page = await visit(t, {
    room: (route, path) => {
      if (!path.endsWith("/join") || valid) return roomFixture(route, path);
      const reply = processJoin(route, path);
      reply.member.id = "";
      return route.fulfill({ json: reply });
    },
    init: () => {
      window.access = [];
      for (const op of ["getItem", "setItem", "removeItem"]) {
        const original = Storage.prototype[op];
        Storage.prototype[op] = function (name, ...args) {
          if (name.startsWith("dakenbu_training_method_v1")) window.access.push([op, name]);
          return original.call(this, name, ...args);
        };
      }
    },
  });
  await page.locator('input[name="nickname"]').fill("A");
  await page.locator('button[value="training"]').click();
  await page.getByText(/参加者を確認するため/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.access), []);
  assert.equal(await button(page, "英字・ローマ字").count(), 0);
  valid = true;
  await enter(page, "B");
  assert.deepEqual(await page.evaluate(() => window.access), [["getItem", methodKey + ":lab-B"], ["setItem", methodKey + ":lab-B"]]);
});

test("入力方式の復元は英字の通知先・未送信の合格・かなの合格を混ぜない", async t => {
  const reports = [];
  const page = await visit(t, {
    room: (route, path) => {
      if (path.endsWith("/join")) {
        const reply = processJoin(route, path);
        reply.member.training.notification = { provider: "slack", target: "test-team" };
        return route.fulfill({ json: reply });
      }
      if (path.endsWith("/training/passes/check")) {
        // The first write was interrupted before it reached the room.
        const { memberId, examId, anonymousToken } = route.request().postDataJSON();
        assert.deepEqual([memberId, examId, anonymousToken], ["lab-A", "test5", "test-only-lab-A"]);
        return route.fulfill({ json: { memberId, examId, guided: null } });
      }
      if (path.endsWith("/training/passes")) {
        reports.push(route.request().postDataJSON());
        return reports.length === 1 ? route.abort() : route.fulfill({ json: { status: "sent" } });
      }
      return roomFixture(route, path);
    },
    init: () => {
      const key = "dakenbu_training_v1:lab-A";
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
        guide: true, completed: ["intro"], resume: "middle", exams: {},
      }));
    },
  });
  await page.locator('input[name="nickname"]').fill("A");
  await page.locator('button[value="training"]').click();
  const notify = page.getByRole("checkbox", { name: /各級の初合格/ });
  await notify.check();
  await button(page, "5級の力だめし").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  for (let i = 0; i < 8; i++) await page.keyboard.type(await page.locator(".drill-spelling > div").innerText());
  const retry = button(page, "もう一度保存する");
  await retry.waitFor();
  const expected = {
    examId: "test5", guided: true, correctKeys: 40, missKeys: 0, notifyTarget: "test-team", anonymousToken: "test-only-lab-A",
  };
  assert.deepEqual(reports, [expected]);
  await button(page, "練習一覧へ").click();
  await switchKana(page);
  const queued = () => page.evaluate(() => sessionStorage.getItem("dakenbu_training_retry:lab-A:test5"));
  const before = await queued();
  assert.equal(JSON.parse(before).correctKeys, 40);
  await page.reload();
  await checkList(page);
  assert.equal(await queued(), before);
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  await start(page, "jk-g5-exam");
  await finish(page, 8);
  const kana = await savedPass(page, "jk-g5-exam", 1, storage + ":lab-A");
  await page.reload();
  await checkList(page);
  assert.equal(await queued(), before);
  assert.equal(reports.length, 1);
  await button(page, "英字・ローマ字").click();
  assert.ok(await notify.isChecked());
  await retry.click();
  await page.getByText(/合格をルームに記録し、連携先に通知しました/).waitFor();
  assert.deepEqual(reports, [expected, expected]);
  assert.equal(await queued(), null);
  assert.deepEqual(await saved(page, storage + ":lab-A"), kana);
});

test("同じ世代の古い未完了通知は、新しい練習済みの行や試験の開始を取り消さない", async t => {
  const page = await visit(t, { initial: progress(1) });
  await switchKana(page);
  for (const id of ["jk-trial", "jk-g5-exam"]) {
    const gate = await nextVersion(page);
    await task(page, id).click();
    const reply = await gate.intercepted;
    await page.evaluate(([key, p]) => window.dispatchEvent(new StorageEvent("storage", {
      storageArea: localStorage, url: location.href,
      key, newValue: JSON.stringify(p),
    })), [storage, progress()]);
    await releaseVersion(page, reply);
    await active(page);
    assert.equal(await correct(page), 0);
    assert.equal(await page.getByText(/練習の記録が変わりました/).count(), 0);
    await leave(page);
  }
  assert.equal((await saved(page)).resume, "jk-g5-exam");
});

test("再表示を挟んでも古い開始要求を復活させない。盤から一度離れたら自分で戻って再開する", async t => {
  const page = await visit(t, { initial: progress(1) });
  await switchKana(page);
  const before = await saved(page);
  const ring = task(page, "jk-g5-ring");
  for (const event of ["blur", "visibilitychange", "pagehide", "popstate"]) {
    const gate = await nextVersion(page);
    await ring.focus();
    await page.keyboard.press("Enter");
    const delayed = await gate.intercepted;
    await page.evaluate(event => {
      if (event === "visibilitychange") {
        Object.defineProperty(document, "hidden", { configurable: true, value: true });
        document.dispatchEvent(new Event(event));
        delete document.hidden;
        document.dispatchEvent(new Event(event));
      } else {
        window.dispatchEvent(new Event(event));
        if (event !== "popstate") window.dispatchEvent(new Event(event === "blur" ? "focus" : "pageshow"));
      }
    }, event);
    await releaseVersion(page, delayed);
    assert.equal(await board(page).count(), 0);
    assert.deepEqual(await saved(page), before);
  }
  await start(page, "jk-trial");
  await button(page, "やり直す").focus();
  await page.getByText("一時停止中").waitFor();
  assert.ok(await page.evaluate(() => document.hasFocus()));
  await board(page).focus();
  await active(page);
  await page.keyboard.press("f");
  assert.equal(await correct(page), 1);
});

test("実際の2タブで同時に進める。遅い仮入部完了や5級不合格で4級の解放や再開先を戻さない", async t => {
  for (const exam of [false, true]) {
    const early = await visit(t);
    await switchKana(early);
    const late = await visit(t, { context: early.context() });
    await switchKana(late);
    await start(late, "jk-trial");
    if (exam) {
      await finish(late, 3);
      await exitSummary(late);
      await start(late, "jk-g5-exam");
      const first = strokes(await reading(late))[0];
      await send(late, Array(5).fill({ ...first, shift: !first.shift }));
    } else await late.keyboard.press("Shift+2");
    const pending = await reading(late);
    await early.bringToFront();
    if (!exam) {
      await start(early, "jk-trial");
      await finish(early, 3);
      await exitSummary(early);
    }
    await start(early, "jk-g5-exam");
    await finish(early, 8);
    await early.waitForFunction(k => JSON.parse(localStorage.getItem(k)).resume === "jk-g4-hg", storage);
    await late.bringToFront();
    assert.equal(await reading(late), pending);
    if (await button(late, "再開").isVisible()) await button(late, "再開").click();
    else await board(late).click();
    await active(late);
    await finish(late, exam ? 8 : 3);
    if (exam) await late.getByRole("heading", { name: "不合格", exact: true }).waitFor();
    await exitSummary(late);
    await late.evaluate(k => navigator.locks.request(k, () => {}), storage);
    const p = await saved(late);
    assert.equal(p.resume, "jk-g4-hg");
    assert.deepEqual(p.exams["jk-g5-exam"], ["guided"]);
    assert.equal(p.completed["jk-trial"].misses, exam ? 0 : 1);
    await button(late, "続きから練習する").click();
    await active(late);
    assert.equal(await reading(late), course[2].lessons[0].words[0].reading);
  }
});

test("ルームでは参加者ごとに分離。合格・打鍵・通知の送信なし。別の参加者と別のルーム", async t => {
  const page = await visit(t, { room: roomFixture });
  assert.equal(await saved(page), null);
  await enter(page, "A");
  const a = storage + ":lab-A";
  const b = storage + ":lab-B";
  const roman = "dakenbu_training_v2:lab-A";
  const before = await saved(page, roman);
  assert.equal(await task(page, "jk-trial").getAttribute("aria-describedby"), "kana-storage");
  assert.match(await page.locator("#kana-storage").textContent(), /ルームへの保存や通知はありません/);
  assert.equal(await page.getByRole("link", { name: "ルームの問題集に戻る" }).getAttribute("href"), "/r/lab?packId=regular");
  await shot(page, "room");
  const index = page.requestsSeen.length;
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  await start(page, "jk-g5-exam");
  await finish(page, 8);
  await exitSummary(page);
  assert.deepEqual((await savedPass(page, "jk-g5-exam", 1, a)).exams["jk-g5-exam"], ["guided"]);
  assert.deepEqual(await saved(page, roman), before);
  assert.equal(await saved(page), null);
  await checkTraffic(page, index);

  await start(page, "jk-g4-hg");
  await page.keyboard.press("Tab");
  await page.getByText("一時停止中").waitFor();
  await page.evaluate(() => {
    const key = "dakenbu_member_lab", oldValue = localStorage.getItem(key);
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage, url: location.href, key, oldValue, newValue: null }));
  });
  await enter(page, "B");
  assert.equal(await board(page).count(), 0);
  assert.equal(await saved(page, b), null);
  assert.ok(await task(page, "jk-g5-exam").isDisabled());
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  await page.waitForFunction(k => !!JSON.parse(localStorage.getItem(k))?.completed["jk-trial"], b);
  assert.ok((await saved(page, b)).completed["jk-trial"]);
  assert.equal((await saved(page, a)).resume, "jk-g4-hg");
  await page.goto("http://localhost/r/other/training");
  await enter(page, "A");
  assert.ok(await task(page, "jk-g5-middle").isDisabled());
  assert.equal(await saved(page, storage + ":other-A"), null);
});

for (const reload of [false, true]) test("読めない場合の一時記録を、方式を替えても保持する。" +
  (reload ? "再読み込みで元の世代と合格印に戻る" : "参加者を替えて戻ったら保存分だけを読む"), async t => {
  const page = await visit(t, { room: roomFixture, init: () => {
    const original = Storage.prototype.getItem;
    window.blockTraining = !sessionStorage.getItem("first-read-blocked");
    sessionStorage.setItem("first-read-blocked", "1");
    Storage.prototype.getItem = function (key) {
      if (window.blockTraining && key.endsWith("jis_kana_v1:lab-A")) throw new Error("読み出し不可");
      return original.call(this, key);
    };
  } });
  const a = storage + ":lab-A";
  const original = progress(2, { generation: 3 });
  await page.evaluate(([k, p]) => localStorage.setItem(k, JSON.stringify(p)), [a, original]);
  await enter(page, "A");
  await page.getByText(/前の記録を開けません/).waitFor();
  assert.ok(await button(page, "かな入力の履歴と設定を消す").isDisabled());
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  await page.evaluate(() => { window.blockTraining = false; });
  await button(page, "英字・ローマ字").click();
  await switchKana(page);
  assert.ok(await task(page, "jk-g5-exam").isEnabled());
  assert.ok(await task(page, "jk-g4-hg").isDisabled());
  for (const exam of ["jk-g5-exam", "jk-g4-exam"]) {
    await start(page, exam);
    await finish(page, 8);
    await exitSummary(page);
  }
  assert.ok(await task(page, "jk-g3-exam").isEnabled());
  assert.ok(await button(page, "かな入力の履歴と設定を消す").isDisabled());
  assert.deepEqual(await saved(page, a), original);
  if (reload) {
    await page.reload();
    await checkList(page);
    assert.equal(await page.getByText(/新しい記録を保存できません|前の記録を開けません/).count(), 0);
    assert.equal(lastJoin(page).anonymousToken, "test-only-lab-A");
    assert.deepEqual(await saved(page, a), original);
    await checkStamps(page, 1, ["なし"]);
    await checkStamps(page, 2, []);
    assert.ok(await task(page, "jk-g4-hg").isEnabled());
    assert.ok(await task(page, "jk-g4-exam").isEnabled());
    assert.ok(await task(page, "jk-g3-exam").isDisabled());
    assert.equal(await page.locator('[data-entry="resume"]').getAttribute("data-task"), "jk-g4-hg");
    await start(page, "jk-g4-hg");
    await finish(page, course[2].lessons[0].words.length);
    await page.waitForFunction(k => !!JSON.parse(localStorage.getItem(k))?.completed["jk-g4-hg"], a);
    const resumed = await saved(page, a);
    assert.equal(resumed.generation, 3);
    assert.deepEqual(resumed.exams, original.exams);
    return;
  }
  const credential = await saved(page, "dakenbu_member_lab");
  for (const who of ["B", "A"]) {
    await page.evaluate(value => {
      const key = "dakenbu_member_lab";
      const oldValue = localStorage.getItem(key);
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
      window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage, url: location.href, key, oldValue, newValue: value }));
    }, who === "A" ? JSON.stringify(credential) : null);
    await enter(page, who);
    assert.equal(lastJoin(page).anonymousToken, who === "A" ? credential.anonymousToken : undefined);
    if (who === "B") {
      assert.equal(await page.locator(".kana-course [role=alert]").count(), 0);
      await start(page, "jk-trial");
      await finish(page, 3);
      await exitSummary(page);
      await page.waitForFunction(k => !!JSON.parse(localStorage.getItem(k))?.completed["jk-trial"], storage + ":lab-B");
    }
  }
  await page.getByText(/新しい記録を保存できません/).waitFor();
  assert.ok(await task(page, "jk-g4-hg").isEnabled());
  assert.ok(await task(page, "jk-g3-exam").isDisabled());
  assert.ok(await button(page, "かな入力の履歴と設定を消す").isEnabled());
  await start(page, "jk-g4-hg");
  await finish(page, 10);
  await exitSummary(page);
  assert.deepEqual(await saved(page, a), original);
  const message = page.waitForEvent("dialog").then(async dialog => {
    await dialog.accept();
    return dialog.message();
  });
  await button(page, "かな入力の履歴と設定を消す").click();
  assert.ok((await message).startsWith("A さん"));
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).generation === 4, a);
  assert.deepEqual(await saved(page, a), progress(0, { generation: 4 }));
  await page.getByText(/新しい記録を保存できません/).waitFor();
});

for (const reset of [false, true]) test("5級を保存できなければ4級だけも保存しない。" +
  (reset ? "消去失敗後に再読み込み" : "そのまま再読み込み"), async t => {
  const page = await visit(t, { initial: progress(1), init: () => {
    const original = Storage.prototype.setItem;
    window.rejected = window.writes = 0;
    Storage.prototype.setItem = function (key, value) {
      if (key === "dakenbu_training_jis_kana_v1") window.writes++;
      if (window.failWrite && key === "dakenbu_training_jis_kana_v1") {
        window.rejected++;
        throw new DOMException("No room", "QuotaExceededError");
      }
      return original.call(this, key, value);
    };
  } });
  await switchKana(page);
  await start(page, "jk-g5-exam");
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k))?.resume === "jk-g5-exam", storage);
  await page.evaluate(() => { window.failWrite = true; });
  await finish(page, 8);
  await page.getByText(/新しい記録を保存できません/).waitFor();
  await exitSummary(page);
  const stopped = await saved(page);
  const writes = await page.evaluate(() => { window.failWrite = false; return window.writes; });
  await start(page, "jk-g4-exam");
  await finish(page, 8);
  await exitSummary(page);
  assert.ok(await task(page, "jk-g3-exam").isEnabled());
  assert.deepEqual(await saved(page), stopped);
  assert.equal(await page.evaluate(() => window.writes), writes);
  assert.equal(await page.evaluate(() => window.rejected), 1);
  if (reset) {
    await page.evaluate(() => { window.failWrite = true; });
    page.once("dialog", dialog => dialog.accept());
    await button(page, "かな入力の履歴と設定を消す").click();
    await page.getByText(/履歴を消せませんでした/).waitFor();
    assert.ok(await task(page, "jk-g3-exam").isEnabled());
    assert.equal(await page.evaluate(() => window.rejected), 2);
  }
  await page.reload();
  await checkList(page);
  assert.deepEqual(await saved(page), stopped);
  assert.deepEqual(stopped.exams, {});
  await checkStamps(page, 1, []);
  await checkStamps(page, 2, [], true);
  assert.ok(await task(page, "jk-g4-exam").isDisabled());
  assert.ok(await task(page, "jk-g3-exam").isDisabled());
  await start(page, "jk-g5-exam");
  await finish(page, 8);
  await page.waitForFunction(k => !!JSON.parse(localStorage.getItem(k)).exams["jk-g5-exam"], storage);
  assert.deepEqual((await saved(page)).exams, { "jk-g5-exam": ["guided"] });
  await exitSummary(page);
  await checkStamps(page, 1, ["あり"]);
  await checkStamps(page, 2, []);
});

async function otherTab(page, record) {
  await page.evaluate(([key, next]) => {
    const oldValue = localStorage.getItem(key);
    const newValue = JSON.stringify(next);
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage, url: location.href, key, oldValue, newValue }));
  }, [storage, record]);
}

test("未合格の5級で通常課題のもう一度を中断すると、その課題の先頭から再開する", async t => {
  const page = await visit(t, { initial: progress(1) });
  await switchKana(page);
  await start(page, "jk-g5-middle");
  await finish(page, course[1].lessons[0].words.length);
  await button(page, "もう一度").click();
  await active(page);
  await send(page, strokes("し"));
  await leave(page);
  await button(page, "続きから練習する").click();
  await active(page);
  assert.equal(await reading(page), "しの");
  assert.equal(await correct(page), 0);
  assert.equal((await saved(page)).resume, "jk-g5-middle");
});

test("版の確認中に同じボタンが別の再開先や復習に替わったら、選び直した操作だけを受ける", async t => {
  const page = await visit(t, { initial: progress(1) });
  await switchKana(page);
  const resume = button(page, "続きから練習する");
  const gate = await nextVersion(page);
  await resume.click();
  const first = await gate.intercepted;
  await otherTab(page, progress(1, { resume: "jk-g5-ring" }));
  await page.getByText(/練習の記録が変わりました/).waitFor();
  await resume.click();
  await active(page);
  await releaseVersion(page, first);
  assert.equal(await reading(page), "とり");
  await leave(page);
  const next = await nextVersion(page);
  await task(page, "jk-g5-middle").click();
  const late = await next.intercepted;
  const p = progress(1, { resume: "jk-g5-little" });
  p.completed["jk-g5-middle"] = { revision: 1, misses: 1 };
  await otherTab(page, p);
  await page.getByText(/練習の記録が変わりました/).waitFor();
  await start(page, "jk-g5-middle");
  await releaseVersion(page, late);
  await finish(page, 8);
  await exitSummary(page);
  assert.equal((await saved(page)).resume, "jk-g5-little");
});

test("版確認中に再開先が変わり、通知より前に元へ戻っていても始めない", async t => {
  const p = progress(1, { resume: "jk-g5-middle" });
  const page = await visit(t, { initial: p });
  await switchKana(page);
  const resume = button(page, "続きから練習する");
  const gate = await nextVersion(page);
  await resume.focus();
  await page.keyboard.press("Enter");
  const waiting = await gate.intercepted;
  await page.evaluate(key => {
    const a = localStorage.getItem(key);
    const b = JSON.stringify({ ...JSON.parse(a), resume: "jk-g5-ring" });
    for (const [oldValue, newValue] of [[a, b], [b, a]])
      window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage, url: location.href, key, oldValue, newValue }));
  }, storage);
  await page.getByText(/練習の記録が変わりました/).waitFor();
  await releaseVersion(page, waiting);
  assert.ok(await resume.evaluate(el => el === document.activeElement));
  assert.equal(await board(page).count(), 0);
  assert.deepEqual(await saved(page), p);
  await resume.click();
  await active(page);
});

test("版の応答後に通知が遅れても、再開先と完了版の往復だけを検出する", async t => {
  const [trial] = course[0].lessons;
  const [middle, ring] = course[1].lessons;
  for (const repeat of [false, true]) {
    const page = await visit(t, { initial: progress(1, { resume: middle.id }) });
    await switchKana(page);
    if (repeat) {
      await start(page, trial.id);
      await finish(page, 3);
    }
    const control = button(page, repeat ? "もう一度" : "続きから練習する");
    const before = await saved(page);
    const change = (p, back) => applyChange(course, p, repeat
      ? { type: "finish", entry: { task: { ...trial, revision: back ? 1 : 2 }, from: "review" }, misses: 0 }
      : { type: "start", entry: { task: back ? middle : ring, from: "new" } });
    const away = change(before, false), again = change(away, true);
    assert.equal(repeat ? again.editionEpoch[trial.id] : again.resumeEpoch, 2);
    const gate = await nextVersion(page);
    await control.focus();
    await page.keyboard.press("Enter");
    const waiting = await gate.intercepted;
    await page.evaluate(([key, p]) => localStorage.setItem(key, JSON.stringify(p)), [storage, again]);
    await releaseVersion(page, waiting);
    await page.getByText(/練習の記録が変わりました/).waitFor();
    assert.ok(await control.evaluate(el => el === document.activeElement));
    assert.equal(await board(page).count(), 0);
    assert.deepEqual(await saved(page), again);
    const retry = await nextVersion(page);
    await control.click();
    const second = await retry.intercepted;
    await page.evaluate(([key, ...values]) => {
      localStorage.setItem(key, JSON.stringify(values.at(-1)));
      for (let i = 1; i < values.length; i++)
        window.dispatchEvent(new StorageEvent("storage", {
          storageArea: localStorage, url: location.href,
          key, oldValue: JSON.stringify(values[i - 1]), newValue: JSON.stringify(values[i]),
        }));
    }, [storage, before, away, again, { ...again, cheer: true }]);
    await releaseVersion(page, second);
    await active(page);
    assert.equal(await reading(page), (repeat ? trial : middle).words[0].reading);
    assert.equal((await saved(page)).cheer, true);
  }
});

test("版確認より前のミスと完了が、保留したやり直しを取り消す", async t => {
  const page = await visit(t);
  await switchKana(page);
  await start(page, "jk-trial");
  await page.keyboard.press("f");
  for (const end of [false, true]) {
    if (end) {
      await send(page, strokes("ままははまは"));
      assert.equal(await correct(page), 7);
    }
    const gate = await nextVersion(page);
    // Activation without a focus change, as for a pointer click on macOS.
    await button(page, "やり直す").evaluate(el => el.click());
    const reply = await gate.intercepted;
    if (end) await page.keyboard.press("j");
    else await page.keyboard.press("s");
    await releaseVersion(page, reply);
    if (!end) {
      assert.equal(await correct(page), 1);
      await page.getByText("ミス 1", { exact: true }).waitFor();
    } else {
      await page.locator(".kana-score").waitFor();
      assert.equal(await page.locator(".kana-score").count(), 1);
      assert.equal(await board(page).count(), 0);
      await page.waitForFunction(k => !!JSON.parse(localStorage.getItem(k)).completed["jk-trial"], storage);
      const result = await saved(page);
      assert.equal(result.completed["jk-trial"].misses, 1);
      assert.equal(result.resume, "jk-g5-middle");
    }
  }
});

test("練習設定で元に戻した項目は別タブの新設定を保つ", async t => {
  const page = await visit(t, { initial: progress() });
  await switchKana(page);
  await button(page, "練習設定").click();
  const guide = page.getByRole("switch", { name: "キーと指のガイド" });
  await guide.click();
  await guide.click();
  await otherTab(page, progress(0, { guide: false }));
  assert.equal(await guide.getAttribute("aria-checked"), "true");
  await page.getByRole("switch", { name: "応援" }).click();
  await button(page, "設定を閉じる").click();
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).cheer, storage);
  assert.equal((await saved(page)).guide, false);
  await button(page, "練習設定").click();
  await guide.click();
  const cleared = progress(0, { generation: 1 });
  await otherTab(page, cleared);
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.deepEqual(await saved(page), cleared);
});

test("履歴の消去待ちと失敗を方式変更で失わず、もう一度消去できる", async t => {
  const page = await visit(t, { initial: progress(1), init: () => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (window.failErase && key === "dakenbu_training_jis_kana_v1") {
        window.failErase = false;
        throw new Error("書き込み不可");
      }
      return write.call(this, key, value);
    };
  } });
  await switchKana(page);
  await page.evaluate(key => new Promise(resolve => {
    void navigator.locks.request(key, () => new Promise(release => {
      window.failErase = true;
      window.releaseErase = release;
      resolve();
    }));
  }), storage);
  const clear = button(page, "かな入力の履歴と設定を消す");
  page.on("dialog", dialog => dialog.accept());
  await clear.click();
  await page.getByText(/履歴を消しています/).waitFor();
  await button(page, "英字・ローマ字").click();
  await switchKana(page);
  await page.getByText(/履歴を消しています/).waitFor();
  assert.ok(await clear.isDisabled());
  assert.ok(await task(page, "jk-g5-middle").isDisabled());
  assert.equal(await button(page, "練習設定").count(), 0);
  await page.evaluate(() => window.releaseErase());
  await page.getByText(/履歴を消せませんでした/).waitFor();
  assert.ok(await task(page, "jk-g5-middle").isEnabled());
  await start(page, "jk-trial");
  await leave(page);
  assert.equal(await page.getByText(/履歴を消せませんでした/).count(), 0);
  await clear.click();
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).generation === 1, storage);
  assert.equal(await page.getByText(/履歴を消せませんでした/).count(), 0);
  assert.ok(await task(page, "jk-g5-middle").isDisabled());
});

test("別タブの消去時に保存先が読めなくても、一時停止・結果・開始待ちを破棄する", async t => {
  for (const phase of ["pause", "done", "pending"]) {
    const page = await visit(t, { initial: progress(1, { generation: 3 }), init: () => {
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function (k) {
        if (window.deny && k === "dakenbu_training_jis_kana_v1") throw new Error("拒否");
        return read.call(this, k);
      };
    } });
    await switchKana(page);
    let late;
    if (phase === "pending") {
      const gate = await nextVersion(page);
      await task(page, "jk-g5-exam").click();
      late = await gate.intercepted;
    } else {
      await start(page, "jk-g5-exam");
      if (phase === "pause") await page.keyboard.press("Tab");
      else await finish(page, 8);
    }
    await page.evaluate(([key, value]) => {
      const oldValue = localStorage.getItem(key), newValue = JSON.stringify(value);
      window.deny = true;
      window.dispatchEvent(new Event("focus"));
      localStorage.setItem(key, newValue);
      window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage, url: location.href, key, oldValue, newValue }));
    }, [storage, progress(0, { generation: 4 })]);
    if (late) await releaseVersion(page, late);
    await page.getByText(/新しい記録を保存できません/).waitFor();
    await page.locator(".kana-intro").waitFor();
    assert.ok(await task(page, "jk-g5-exam").isDisabled());
    assert.equal(await page.locator(".kana-score,.kana-practice").count(), 0);
  }
});

async function replaceMember(page, remove) {
  await page.evaluate(remove => {
    const key = "dakenbu_member_lab";
    const oldValue = localStorage.getItem(key);
    const newValue = remove ? null : JSON.stringify({ nickname: "B", anonymousToken: "test-only-lab-B" });
    // The later write restoring A has already happened when either event arrives.
    for (const vals of [{ oldValue, newValue }, { oldValue: newValue, newValue: oldValue }])
      window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage, url: location.href, key, ...vals }));
  }, remove);
  await page.locator('input[name="nickname"]').waitFor();
}

test("問題集の表示中と基礎練習の読み込み中にも入室の失効を検知する", async t => {
  for (const loading of [true, false]) for (const remove of [true, false]) {
    const page = await visit(t, { room: roomFixture });
    let held;
    if (loading) {
      const request = interception();
      await page.route("**/TrainingPage-*.js", request.resolve, { times: 1 });
      await page.locator('input[name="nickname"]').fill("A");
      await page.locator('button[value="training"]').click();
      await page.locator('input[name="nickname"]').waitFor({ state: "hidden" });
      held = await request.promise;
    } else {
      await enter(page, "A");
      await page.getByRole("link", { name: "ルームの問題集に戻る" }).click();
      await page.getByRole("link", { name: /基礎練習へ/ }).waitFor();
    }
    await replaceMember(page, remove);
    if (held) await held.fallback();
    await enter(page, "B");
    assert.equal(await saved(page, storage + ":lab-A"), null);
    await start(page, "jk-trial");
    await page.keyboard.press("f");
    assert.equal(await correct(page), 1);
  }
});

async function moveTo(page, path) {
  await page.evaluate(path => {
    history.pushState({}, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path);
}

async function renameForm(page) {
  await page.getByRole("link", { name: "ルームの問題集に戻る" }).click();
  await button(page, "名前変更").click();
  await page.getByText(/名前を変えても/).waitFor();
}

async function checkEraseName(page, nickname) {
  const message = page.waitForEvent("dialog").then(async dialog => {
    await dialog.dismiss();
    return dialog.message();
  });
  await button(page, "かな入力の履歴と設定を消す").click();
  assert.ok((await message).startsWith(nickname + " さん"));
}

async function checkMember(page, nickname, revision = revisions.get(page.context()).get("lab-A") ?? 0) {
  const { change, nicknameRevision, ...member } = await saved(page, "dakenbu_member_lab");
  assert.equal(nicknameRevision, revision);
  assert.ok(typeof change === "string" && change.length);
  assert.deepEqual(member, { nickname, anonymousToken: "test-only-lab-A" });
  assert.equal(lastJoin(page).change, undefined);
}

async function deliverNames(page, names, focusFirst = false, unreadable = false) {
  await page.waitForFunction(n => window.queued.length >= n, names.length);
  const delivered = await page.evaluate(([first, blocked]) => {
    window.failRead = blocked;
    const queued = window.queued;
    delete window.queued;
    const seen = [];
    const record = e => seen.push(JSON.parse(e.newValue).nickname);
    addEventListener("storage", record);
    if (first) dispatchEvent(new Event("focus"));
    for (const { key, oldValue, newValue } of queued) {
      dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue, storageArea: localStorage }));
    }
    if (!first) dispatchEvent(new Event("focus"));
    removeEventListener("storage", record);
    return seen;
  }, [focusFirst, unreadable]);
  assert.deepEqual(delivered, names);
}

function memberStorageFaults() {
  addEventListener("storage", event => {
    if (event.key !== "dakenbu_member_lab") return;
    window.lastMemberNotice = JSON.parse(event.newValue)?.nickname;
    if (window.queued) {
      event.stopImmediatePropagation();
      window.queued.push(event);
    }
  }, true);
  const read = Storage.prototype.getItem, write = Storage.prototype.setItem;
  window.readDiskName = () => JSON.parse(read.call(localStorage, "dakenbu_member_lab"))?.nickname;
  Storage.prototype.getItem = function (key) {
    if (key === "dakenbu_member_lab" && window.failRead) {
      if (window.failRead === "once") window.failRead = false;
      throw new Error("読めません");
    }
    return read.call(this, key);
  };
  Storage.prototype.setItem = function (key, value) {
    if (key === "dakenbu_member_lab" && window.failWrite) throw new Error("書けません");
    return write.call(this, key, value);
  };
}

for (const mode of ["保存済みの入室を削除", "初回から保存不可", "連続して改名", "改名中に別タブが自動入室"]) {
  test("改名の応答直前に読み出しが戻る場合の本人確認：" + mode, async t => {
    const page = await visit(t, { room: roomFixture, init: memberStorageFaults });
    if (mode === "初回から保存不可") await page.evaluate(() => { window.failWrite = true; });
    await enter(page, "A");
    await start(page, "jk-trial");
    await finish(page, 3);
    await exitSummary(page);
    const key = "dakenbu_member_lab", history = await saved(page, storage + ":lab-A");
    assert.ok(history.completed["jk-trial"]);
    const initial = await saved(page, key);
    assert.equal(initial?.nickname, mode === "初回から保存不可" ? undefined : "A");
    await renameForm(page);
    await page.evaluate(() => { window.failRead = true; });
    if (mode === "連続して改名" || mode === "改名中に別タブが自動入室") {
      await enter(page, "A2");
      await renameForm(page);
    }
    const held = interception();
    await page.route("**/api/r/lab/join", held.resolve, { times: 1 });
    await page.locator('[name="nickname"]').fill("A3");
    await page.locator('button[value="training"]').click();
    const route = await held.promise;
    let peer;
    if (mode === "改名中に別タブが自動入室") {
      peer = await visit(t, { context: page.context(), room: roomFixture });
      await switchKana(peer);
      await peer.locator("#kana-storage").getByText(/A2 さん/).waitFor();
      await page.bringToFront();
      await page.waitForFunction(() => window.lastMemberNotice === "A2", null, { timeout: 5000 });
    }
    const body = processJoin(route, "/api/r/lab/join");
    assert.equal(body.member.id, "lab-A");
    assert.equal(body.member.nickname, "A3");
    // Delay the deletion notification until after the response.
    await page.evaluate(remove => {
      if (remove) localStorage.removeItem("dakenbu_member_lab");
      window.failRead = window.failWrite = false;
    }, mode === "保存済みの入室を削除");
    await route.fulfill({ json: body });
    if (mode === "保存済みの入室を削除") {
      await page.getByText(/参加者を確認するため/).waitFor();
      assert.equal(await saved(page, key), null);
      await page.evaluate(([key, value]) => dispatchEvent(new StorageEvent("storage", {
        key, oldValue: JSON.stringify(value), newValue: null, storageArea: localStorage, url: location.href,
      })), [key, initial]);
      assert.equal(await saved(page, key), null);
    } else {
      await switchKana(page);
      await page.locator("#kana-storage").getByText(/A3 さん/).waitFor();
      await checkMember(page, "A3");
      assert.ok(await task(page, "jk-g5-middle").isEnabled());
      await checkEraseName(page, "A3");
      if (peer) {
        await peer.bringToFront();
        await peer.locator("#kana-storage").getByText(/A3 さん/).waitFor();
        await checkMember(peer, "A3");
        await checkEraseName(peer, "A3");
      }
    }
    assert.deepEqual(await saved(page, storage + ":lab-A"), history);
  });
}

for (const order of ["通知より先に復帰", "復旧後に通知", "読み出し不可のまま通知"])
test("未保存の改名を別タブで元に戻したら書き戻しを止める。" + order, async t => {
  const page = await visit(t, { room: roomFixture, init: memberStorageFaults });
  await enter(page, "A");
  await renameForm(page);
  await page.evaluate(hold => {
    window.failRead = true;
    if (hold) window.queued = [];
    else {
      window.notices = [];
      addEventListener("storage", e => {
        if (e.key === "dakenbu_member_lab") window.notices.push(JSON.parse(e.newValue).nickname);
      });
    }
  }, order !== "読み出し不可のまま通知");
  await enter(page, "A2");
  const peer = await visit(t, { context: page.context(), room: roomFixture });
  await switchKana(peer);
  await peer.locator("#kana-storage").getByText(/A2 さん/).waitFor();
  await renameForm(peer);
  await enter(peer, "A");
  await page.bringToFront();
  if (order === "読み出し不可のまま通知") {
    await page.waitForFunction(() => window.notices.length >= 2);
    assert.deepEqual(await page.evaluate(() => window.notices), ["A2", "A"]);
    await page.locator("#kana-storage").getByText(/A さん/).waitFor();
    await page.evaluate(() => { window.failRead = false; dispatchEvent(new Event("focus")); });
  } else {
    await page.waitForFunction(() => window.queued.length >= 2);
    assert.match(await page.locator("#kana-storage").innerText(), /A2 さん/);
    await deliverNames(page, ["A2", "A"], order === "通知より先に復帰");
  }
  await checkMember(page, "A");
  assert.equal(roomNames.get(page.context()).get("lab-A"), "A");
  for (const p of [page, peer]) {
    await p.bringToFront();
    await p.locator("#kana-storage").getByText(/A さん/).waitFor();
    await checkEraseName(p, "A");
  }
});

test("改名の送信時や別タブの通知時だけ保存名が読めなくても、復帰時と消去前に名前を確認する", async t => {
  const page = await visit(t, { room: roomFixture, init: memberStorageFaults });
  await enter(page, "A");
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  await renameForm(page);
  await page.evaluate(() => { window.failRead = "once"; });
  await enter(page, "A2");
  assert.equal((await saved(page, "dakenbu_member_lab")).nickname, "A2");
  await renameForm(page);
  await page.evaluate(() => { window.failRead = true; });
  await enter(page, "A2a");
  assert.equal(await page.evaluate(() => window.readDiskName()), "A2");
  await page.evaluate(() => { window.failRead = false; window.dispatchEvent(new Event("focus")); });
  assert.equal((await saved(page, "dakenbu_member_lab")).nickname, "A2a");
  await checkEraseName(page, "A2a");
  const peer = await visit(t, { context: page.context(), room: roomFixture });
  await switchKana(peer);
  for (const nickname of ["A3", "A4", "A5"]) {
    await page.evaluate(() => { window.failRead = true; window.lastMemberNotice = null; });
    await renameForm(peer);
    await enter(peer, nickname);
    await page.bringToFront();
    await painted(page);
    await page.waitForFunction(name => window.lastMemberNotice === name, nickname, { timeout: 5000 });
    await page.locator("#kana-storage").getByText(new RegExp(nickname + " さん")).waitFor();
    await page.evaluate(name => {
      if (name !== "A5") window.failRead = false;
      if (name === "A3") window.dispatchEvent(new Event("focus"));
    }, nickname);
    await page.locator("#kana-storage").getByText(new RegExp(nickname + " さん")).waitFor();
    await checkEraseName(page, nickname);
    assert.ok(await task(page, "jk-g5-middle").isEnabled());
  }
});

for (const mode of ["前と同名", "未保存", "別タブが意図的に戻す", "同名で再入室", "送信と確定の間に自動入室",
  "古い自動入室が2回・保存済み", "古い自動入室が2回・未保存", "古い自動入室が2回・改名前に受信"]) {
  test("2回目の改名を確定したとき、1回目の名前の自動入室応答で戻らない。" + mode, async t => {
    const page = await visit(t, { room: roomFixture, init: memberStorageFaults });
    await enter(page, "A");
    const key = "dakenbu_member_lab";
    const original = await saved(page, key);
    const twice = mode.startsWith("古い自動入室が2回");
    const save = mode === "前と同名" || mode.endsWith("保存済み");
    let peer = twice ? await visit(t, { context: page.context(), room: roomFixture }) : null;
    let first, firstReply;
    if (peer) {
      await switchKana(peer);
      const old = interception();
      await peer.route("**/api/r/lab/join", old.resolve, { times: 1 });
      await peer.reload();
      first = await old.promise;
      firstReply = processJoin(first, "/api/r/lab/join");
      assert.equal(firstReply.member.nickname, "A");
      await page.bringToFront();
    }
    await renameForm(page);
    await page.evaluate(() => { window.failRead = true; });
    await enter(page, "A2");
    const early = mode.endsWith("改名前に受信");
    const requested = (twice && !early) || save ? "A" : "A3";
    async function submit() {
      await renameForm(page);
      const held = interception();
      await page.route("**/api/r/lab/join", held.resolve, { times: 1 });
      await page.locator('[name="nickname"]').fill(requested);
      await page.locator('button[value="training"]').click();
      return held.promise;
    }
    const overlapping = twice || mode === "送信と確定の間に自動入室" ? await submit() : null;
    const gate = interception();
    let restoring = true;
    if (peer) {
      // The first reply repeats A after the second rename was submitted.
      await first.fulfill({ json: firstReply });
      await switchKana(peer);
      await checkMember(peer, "A", 0);
      await peer.route("**/api/r/lab/join", gate.resolve, { times: 1 });
      await peer.reload();
    } else {
      peer = await visit(t, { context: page.context(), room: (route, path) => {
        if (restoring && path.endsWith("/join")) {
          restoring = false;
          return gate.resolve(route);
        }
        return roomFixture(route, path);
      } });
    }
    const restore = await gate.promise;
    const response = processJoin(restore, "/api/r/lab/join");
    assert.equal(response.member.nickname, "A2");
    if (early) {
      // Both old responses arrive before the server processes A2 → A3.
      await restore.fulfill({ json: response });
      await switchKana(peer);
      await checkMember(peer, "A2");
      await page.waitForFunction(() => window.lastMemberNotice === "A2", null, { timeout: 5000 });
    }
    const route = overlapping ?? await submit();
    const renamed = processJoin(route, "/api/r/lab/join");
    assert.equal(renamed.member.nickname, requested);
    if (save) await page.evaluate(() => { window.failRead = false; });
    await route.fulfill({ json: renamed });
    if (early) {
      const conflict = page.getByText(/名前が先に変更されました/);
      await conflict.or(button(page, "かな入力（JIS）")).waitFor();
      assert.equal(await conflict.count(), 0);
    }
    await switchKana(page);
    await page.locator("#kana-storage").getByText(requested + " さん", { exact: false }).waitFor();
    if (save) {
      const current = await saved(page, key);
      assert.notEqual(current.change, original.change);
      assert.equal(current.nicknameRevision, 2);
    }
    if (mode === "同名で再入室") {
      await renameForm(page);
      await page.goBack();
      await page.getByText("参加受付").waitFor();
      assert.equal(await page.locator('input[name="nickname"]').inputValue(), requested);
      await enter(page, requested);
      assert.equal(lastJoin(page).anonymousToken, original.anonymousToken);
    }
    if (!early) {
      await restore.fulfill({ json: response });
      await switchKana(peer);
    }
    if (!save) {
      if (!early) await page.waitForFunction(() => window.lastMemberNotice === "A2", null, { timeout: 5000 });
      await checkEraseName(page, requested);
    }
    await page.evaluate(() => { window.failRead = false; dispatchEvent(new Event("focus")); });
    await checkMember(peer, requested);
    await peer.locator("#kana-storage").getByText(requested + " さん", { exact: false }).waitFor();
    let expected = requested;
    if (mode === "別タブが意図的に戻す") {
      await renameForm(peer);
      await enter(peer, "A2");
      expected = "A2";
    }
    assert.equal(roomNames.get(page.context()).get("lab-A"), expected);
    for (const p of [page, peer]) {
      await p.bringToFront();
      await p.locator("#kana-storage").getByText(expected + " さん", { exact: false }).waitFor();
      await checkMember(p, expected);
      await checkEraseName(p, expected);
    }
  });
}

for (const target of ["A2", "A"]) test("2タブとも保存できず、後の改名を自動入室で確認する。" +
  (target === "A" ? "保存名に戻す" : "別名に戻す"), async t => {
  const page = await visit(t, { room: roomFixture, init: memberStorageFaults });
  await enter(page, "A");
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  for (const name of ["A2", "A3"]) {
    await renameForm(page);
    await page.evaluate(() => { window.failRead = true; });
    await enter(page, name);
  }
  // Keep A on disk for one variant. A fresh restore can confirm that
  // same name after two unsaved renames in different tabs.
  let first = true;
  const peer = await visit(t, { context: page.context(), init: memberStorageFaults, room: async (route, path) => {
    if (first && path.endsWith("/join")) {
      first = false;
      if (target === "A") await route.request().frame().page().evaluate(() => { window.failWrite = true; });
    }
    return roomFixture(route, path);
  } });
  await switchKana(peer);
  await peer.locator("#kana-storage").getByText(/A3 さん/).waitFor();
  await renameForm(peer);
  await peer.evaluate(() => { window.failRead = true; });
  await enter(peer, target);
  assert.equal(roomNames.get(page.context()).get("lab-A"), target);
  assert.equal(await peer.evaluate(() => window.readDiskName()), target === "A" ? "A" : "A3");
  await peer.reload();
  await checkList(peer);
  await checkMember(peer, target);
  await checkEraseName(peer, target);
  await page.evaluate(() => { window.failRead = false; dispatchEvent(new Event("focus")); });
  await checkMember(page, target);
  for (const p of [page, peer]) {
    await p.bringToFront();
    await p.locator("#kana-storage").getByText(target + " さん", { exact: false }).waitFor();
    await checkEraseName(p, target);
    assert.ok(await task(p, "jk-g5-middle").isEnabled());
  }
});

for (const timing of ["応答前に通知", "応答後も読み出し不可", "最初から読めず応答前に通知",
  "最初から読めず応答後に通知", "通知より先に読み出し復旧", "応答直前に読み出し復旧",
  "往復後に再読み込みして同名に改名・応答前に通知"])
test("変更前の往復通知は今回の改名を取り消さない。" + timing, async t => {
  const page = await visit(t, { room: roomFixture, init: memberStorageFaults });
  await enter(page, "A");
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  const peer = await visit(t, { context: page.context(), room: roomFixture });
  await switchKana(peer);
  // Do not let the initial restore enter the pair of delayed notices.
  await page.waitForFunction(() => window.lastMemberNotice === "A", null, { timeout: 5000 });
  const fromStart = !["応答前に通知", "応答後も読み出し不可"].includes(timing);
  await page.evaluate(block => { window.queued = []; window.failRead = block; }, fromStart);
  for (const name of ["Z", "A"]) {
    await renameForm(peer);
    await enter(peer, name);
  }
  const reload = timing.startsWith("往復後");
  const wanted = reload ? "Z" : "A1";
  if (reload) {
    await peer.reload();
    await checkList(peer);
  }
  await page.bringToFront();
  const held = interception();
  await page.route("**/api/r/lab/join", held.resolve, { times: 1 });
  await renameForm(page);
  await page.locator('[name="nickname"]').fill(wanted);
  await page.locator('button[value="training"]').click();
  const route = await held.promise;
  const result = processJoin(route, "/api/r/lab/join");
  assert.equal(result.member.nickname, wanted);
  const early = timing.endsWith("応答前に通知");
  if (early) await deliverNames(page, reload ? ["Z", "A", "A"] : ["Z", "A"], false, fromStart);
  else await page.evaluate(block => { window.failRead = block; }, timing !== "応答直前に読み出し復旧");
  await route.fulfill({ json: result });
  if (reload) {
    const conflict = page.getByText(/名前が先に変更されました/);
    await conflict.or(button(page, "かな入力（JIS）")).waitFor();
    assert.equal(await conflict.count(), 0);
  }
  await switchKana(page);
  if (!early) {
    const resumed = timing.endsWith("読み出し復旧");
    await deliverNames(page, ["Z", "A"], resumed, !resumed);
  }
  await checkEraseName(page, wanted);
  await page.evaluate(() => { window.failRead = false; dispatchEvent(new Event("focus")); });
  for (const p of [page, peer]) {
    await p.bringToFront();
    await p.locator("#kana-storage").getByText(wanted + " さん", { exact: false }).waitFor();
    await checkMember(p, wanted);
    await checkEraseName(p, wanted);
    assert.ok(await task(p, "jk-g5-middle").isEnabled());
  }
});

test("改名より先に始まった2つの自動入室が順に新名と旧名を返しても確定した改名を保つ", async t => {
  const main = await visit(t, { room: roomFixture, init: memberStorageFaults });
  await enter(main, "A");
  async function restore() {
    const wait = interception();
    const page = await visit(t, { context: main.context(), room: (route, path) =>
      path.endsWith("/join") ? wait.resolve(route) : roomFixture(route, path) });
    return { page, route: await wait.promise };
  }
  const first = await restore();
  const second = await restore();
  const old = processJoin(second.route, "/api/r/lab/join");
  assert.equal(old.member.nickname, "A");
  await main.bringToFront();
  const wait = interception();
  await main.route("**/api/r/lab/join", wait.resolve, { times: 1 });
  await renameForm(main);
  await main.locator('[name="nickname"]').fill("A1");
  await main.locator('button[value="training"]').click();
  const rename = await wait.promise;
  const reply = processJoin(rename, "/api/r/lab/join");
  assert.equal(reply.member.nickname, "A1");
  await roomFixture(first.route, "/api/r/lab/join");
  await switchKana(first.page);
  await main.waitForFunction(() => window.lastMemberNotice === "A1", null, { timeout: 5000 });
  await second.route.fulfill({ json: old });
  await switchKana(second.page);
  await checkMember(second.page, "A1");
  await second.page.locator("#kana-storage").getByText(/A1 さん/).waitFor();
  await rename.fulfill({ json: reply });
  await button(main, "かな入力（JIS）").or(main.getByText(/名前が先に変更されました/)).waitFor();
  await checkMember(main, "A1");
  await switchKana(main);
  for (const p of [main, first.page, second.page]) {
    await p.bringToFront();
    await p.locator("#kana-storage").getByText(/A1 さん/).waitFor();
    await checkEraseName(p, "A1");
  }
});

test("B、A、B の順に改名し、最初の B の入室応答を後で受けても3回目の B を保つ", async t => {
  const page = await visit(t, { room: roomFixture, init: memberStorageFaults });
  await enter(page, "A");
  await page.evaluate(() => { window.failWrite = true; });
  await renameForm(page);
  await enter(page, "B");
  const stale = interception();
  let first = true;
  const peer = await visit(t, { context: page.context(), room: (route, path) => {
    if (first && path.endsWith("/join")) {
      first = false;
      return stale.resolve(route);
    }
    return roomFixture(route, path);
  } });
  const old = await stale.promise;
  const previous = processJoin(old, "/api/r/lab/join");
  assert.equal(previous.member.nicknameRevision, 1);
  await page.bringToFront();
  await renameForm(page);
  await enter(page, "A");
  await renameForm(page);
  const wait = interception();
  await page.route("**/api/r/lab/join", wait.resolve, { times: 1 });
  await page.locator('[name="nickname"]').fill("B");
  await page.locator('button[value="training"]').click();
  const last = await wait.promise;
  await old.fulfill({ json: previous });
  await switchKana(peer);
  await page.waitForFunction(() => window.lastMemberNotice === "B", null, { timeout: 5000 });
  await peer.reload();
  await checkList(peer);
  await checkMember(peer, "A", 2);
  await page.evaluate(() => { window.failWrite = false; });
  await roomFixture(last, "/api/r/lab/join");
  await switchKana(page);
  for (const tab of [page, peer]) {
    await tab.bringToFront();
    await tab.locator("#kana-storage").getByText(/B さん/).waitFor();
    await checkMember(tab, "B", 3);
    await checkEraseName(tab, "B");
  }
});

test("改名の要求が届く前に別タブでも改名した場合は、同じ人の変更を順に送る", async t => {
  const slow = await visit(t, { room: roomFixture });
  await enter(slow, "A");
  await start(slow, "jk-trial");
  await finish(slow, 3);
  await exitSummary(slow);
  const peer = await visit(t, { room: roomFixture, context: slow.context(), init: memberStorageFaults });
  await switchKana(peer);
  await peer.evaluate(() => { window.queued = []; });
  const held = interception();
  await slow.route("**/api/r/lab/join", held.resolve, { times: 1 });
  await renameForm(slow);
  await slow.locator('[name="nickname"]').fill("A1");
  await slow.locator('button[value="training"]').click();
  const request = await held.promise;
  await peer.bringToFront();
  await renameForm(peer);
  await peer.locator('[name="nickname"]').fill("A2");
  const second = interception();
  await peer.route("**/api/r/lab/join", second.resolve, { times: 1 });
  await peer.locator('button[value="training"]').click();
  await peer.waitForFunction(async () => (await navigator.locks.query()).pending
    .some(lock => lock.name === "dakenbu-member-rename:lab-A"));
  assert.equal(lastJoin(peer).nickname, "A");
  await roomFixture(request, "/api/r/lab/join");
  const next = await second.promise;
  // The first value is on disk, but its real event is still queued.
  assert.equal(next.request().postDataJSON().expectedNickname, "A1");
  await deliverNames(peer, ["A1"]);
  await roomFixture(next, "/api/r/lab/join");
  await switchKana(peer);
  assert.equal(lastJoin(peer).expectedNickname, "A1");
  assert.equal(roomNames.get(slow.context()).get("lab-A"), "A2");
  await switchKana(slow);
  for (const page of [slow, peer]) await page.locator("#kana-storage").getByText(/A2 さん/).waitFor();
  await renameForm(peer);
  await enter(peer, "A");
  assert.equal(lastJoin(peer).expectedNickname, "A2");
  assert.equal(roomNames.get(slow.context()).get("lab-A"), "A");
  for (const page of [slow, peer]) {
    await page.locator("#kana-storage").getByText(/A さん/).waitFor();
    assert.equal((await saved(page, "dakenbu_member_lab")).nickname, "A");
    await checkEraseName(page, "A");
    await page.reload();
    await checkList(page);
    assert.equal(lastJoin(page).nickname, "A");
    assert.ok(await task(page, "jk-g5-middle").isEnabled());
  }
});

test("別タブで改名が済んだ後に届く古い応答で、名前・参加者・消去の確認が戻らない", async t => {
  for (const mode of ["rename", "restore", "delayedRestore", "roundtrip", "reloadAfterRename", "reloadAfterReturn",
    "unsaved", "unsavedReturn", "unsavedBoth", "unsavedNoSession", "unsavedReentry", "unsavedEarlyRestore",
    "unsavedThird", "unsavedParallel", "unsavedReverse", "unsavedBlind"]) {
    const third = ["unsavedThird", "unsavedParallel", "unsavedReverse"].includes(mode);
    const both = mode === "unsavedBoth" || mode === "unsavedReentry" || third;
    const noSession = ["unsavedNoSession", "unsavedEarlyRestore", "unsavedBlind"].includes(mode);
    const restore = mode === "restore" || mode === "delayedRestore";
    const slow = await visit(t, { room: roomFixture, init: memberStorageFaults });
    await enter(slow, "A");
    await start(slow, "jk-trial");
    await finish(slow, 3);
    await exitSummary(slow);
    const fast = await visit(t, { context: slow.context(), room: roomFixture, init: memberStorageFaults });
    await switchKana(fast);
    let early;
    if (mode === "unsavedEarlyRestore") {
      const wait = interception();
      await fast.route("**/api/r/lab/join", wait.resolve, { times: 1 });
      await fast.reload();
      early = await wait.promise;
    }
    await slow.bringToFront();
    const held = interception();
    await slow.route("**/api/r/lab/join", held.resolve, { times: 1 });
    if (restore) await slow.reload();
    else {
      // Simulate a second client that cannot serialize an explicit rename.
      await slow.evaluate(() => Object.defineProperty(navigator, "locks", { value: undefined }));
      await renameForm(slow);
      if (mode === "unsavedBlind") await slow.evaluate(() => { window.failRead = true; });
      await slow.locator('[name="nickname"]').fill("A1");
      await slow.locator('button[value="training"]').click();
    }
    const request = await held.promise;
    if (mode === "unsavedBlind") await slow.evaluate(() => { window.failRead = false; });
    await fast.bringToFront();
    let prepared;
    if (mode === "delayedRestore") {
      prepared = processJoin(request, "/api/r/lab/join");
      assert.equal(prepared.member.nickname, "A");
    }
    const unsaved = mode.startsWith("unsaved");
    const returned = mode === "roundtrip" || mode === "reloadAfterReturn" || mode === "unsavedReturn";
    const processed = returned || mode === "reloadAfterRename" || unsaved;
    if (processed) {
      prepared = processJoin(request, "/api/r/lab/join");
      assert.equal(roomNames.get(slow.context()).get("lab-A"), "A1");
      if (both) {
        await fast.route("**/api/r/lab/join", async route => {
          await fast.evaluate(() => { window.failWrite = true; });
          await route.fallback();
        }, { times: 1 });
      }
      if (early) await roomFixture(early, "/api/r/lab/join");
      else await fast.reload();
      await checkList(fast);
      assert.equal(lastJoin(fast).expectedNickname, "A");
      await fast.locator("#kana-storage").getByText(/A1 さん/).waitFor();
    }
    await renameForm(fast);
    const marker = "dakenbu_member_pending_rename";
    if (unsaved) await fast.evaluate(block => {
      window.failRead = true;
      if (block) {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (this === sessionStorage) throw new Error("一時保存不可");
          return write.call(this, key, value);
        };
      }
    }, noSession);
    // A rename must restore the choice without writing it again, even
    // when this tab can still read sessionStorage but can no longer save.
    await enter(fast, "A2", { restored: true });
    if (noSession) {
      assert.equal(await fast.evaluate(k => sessionStorage.getItem(k), methodKey + ":lab-A"), "kana");
      assert.equal(await fast.locator("#training-method-notice").textContent(), "");
    }
    assert.equal(lastJoin(fast).expectedNickname, processed ? "A1" : "A");
    const latest = returned ? "A" : "A2";
    if (returned) {
      await renameForm(fast);
      await enter(fast, "A");
      assert.equal(lastJoin(fast).expectedNickname, "A2");
      assert.equal(prepared.member.nickname, "A1");
    }
    if (unsaved) {
      assert.equal(await fast.evaluate(() => window.readDiskName()), both ? "A" : "A1");
      assert.equal(await fast.evaluate(key => sessionStorage.getItem(key), marker), null);
    }
    if (third) {
      // Both restores start with the old name on disk. The order of
      // delivery must not affect the final name or revision.
      let reload;
      if (mode !== "unsavedThird") {
        const pause = interception();
        await fast.route("**/api/r/lab/join", pause.resolve, { times: 1 });
        await fast.reload();
        reload = await pause.promise;
      }
      const wait = interception();
      let restoring = true;
      const peer = await visit(t, { context: slow.context(), room: (route, path) => {
        if (restoring && path.endsWith("/join")) {
          restoring = false;
          return wait.resolve(route);
        }
        return roomFixture(route, path);
      } });
      const pending = await wait.promise;
      assert.equal(lastJoin(peer).expectedNickname, "A");
      const response = processJoin(pending, "/api/r/lab/join");
      assert.equal(response.member.nickname, "A2");
      if (mode === "unsavedReverse") {
        await pending.fulfill({ json: response });
        await switchKana(peer);
        await checkMember(peer, latest);
      }
      if (reload) {
        await roomFixture(reload, "/api/r/lab/join");
        await checkList(fast);
      } else {
        await fast.evaluate(() => { window.failWrite = window.failRead = false; dispatchEvent(new Event("focus")); });
      }
      await checkMember(fast, latest);
      if (mode !== "unsavedReverse") {
        await pending.fulfill({ json: response });
        await switchKana(peer);
      }
      await checkMember(peer, latest);
      assert.equal((await saved(peer, "dakenbu_member_lab")).nicknameRevision, 2);
    }
    if (mode === "unsavedReentry") {
      // A focus event repairs A2 before this ordinary re-entry finishes.
      await renameForm(fast);
      await fast.goBack();
      await fast.getByText("参加受付").waitFor();
      const again = interception();
      await fast.route("**/api/r/lab/join", again.resolve, { times: 1 });
      await fast.locator('[name="nickname"]').fill("A2");
      await fast.locator('button[value="training"]').click();
      const reentry = await again.promise;
      const reply = processJoin(reentry, "/api/r/lab/join");
      assert.equal(lastJoin(fast).expectedNickname, "A2");
      await fast.evaluate(() => { window.failWrite = window.failRead = false; dispatchEvent(new Event("focus")); });
      await checkMember(fast, "A2");
      await reentry.fulfill({ json: reply });
      await switchKana(fast);
      await checkMember(fast, "A2");
    }
    if (mode === "reloadAfterRename" || mode === "reloadAfterReturn" || unsaved) {
      await fast.reload();
      await checkList(fast);
      await checkMember(fast, latest);
      assert.equal(await fast.evaluate(key => sessionStorage.getItem(key), marker), null);
      if (returned) {
        await fast.reload();
        await checkList(fast);
        await checkMember(fast, latest);
      }
    }
    if (prepared) await request.fulfill({ json: prepared });
    else await roomFixture(request, "/api/r/lab/join");
    assert.equal(request.request().postDataJSON().expectedNickname, "A");
    assert.equal(roomNames.get(slow.context()).get("lab-A"), latest);
    await slow.bringToFront();
    if (restore) await checkList(slow);
    else {
      const warning = slow.getByText("名前が先に変更されました。現在の名前は「" + latest + "」です。", { exact: false });
      await warning.or(button(slow, "かな入力（JIS）")).waitFor();
      await checkMember(slow, latest);
      await warning.waitFor();
      assert.equal(await slow.locator('[name="nickname"]').inputValue(), "A1");
      await enter(slow, latest);
    }
    for (const page of [slow, fast]) {
      await page.locator("#kana-storage").getByText(new RegExp(latest + " さん")).waitFor();
      assert.ok(await task(page, "jk-g5-middle").isEnabled());
      await checkMember(page, latest);
    }
    await checkEraseName(slow, latest);
    await slow.reload();
    await checkList(slow);
    assert.equal(lastJoin(slow).nickname, latest);
    assert.equal(lastJoin(slow).anonymousToken, "test-only-lab-A");
    assert.ok(await task(slow, "jk-g5-middle").isEnabled());
  }
});

test("自動入室に失敗した古いフォームで別タブの改名を上書きせず、新規参加にもしない", async t => {
  const page = await visit(t, { room: roomFixture });
  await enter(page, "A");
  await page.route("**/api/r/lab/join", route => route.abort(), { times: 1 });
  await page.reload();
  await page.getByText("参加受付").waitFor();
  const joins = () => page.requestsSeen.filter(([, path]) => path.endsWith("/join")).length;
  const count = joins();
  const peer = await visit(t, { context: page.context(), room: roomFixture });
  await switchKana(peer);
  await renameForm(peer);
  await enter(peer, "A2");
  assert.equal(roomNames.get(page.context()).get("lab-A"), "A2");
  await page.bringToFront();
  await page.locator('button[value="training"]').click();
  await page.getByText(/参加者を確認するため/).waitFor();
  assert.equal(joins(), count);
  assert.equal(await page.locator('[name="nickname"]').inputValue(), "A2");
  await enter(page, "A2");
  assert.equal(lastJoin(page).anonymousToken, "test-only-lab-A");
});

test("保存停止で開いた3級は交代して戻ると消える。Bは保存でき、Aの読み直し結果で消去可否が決まる", async t => {
  for (const unavailable of [true, false]) {
    const a = storage + ":lab-A", b = storage + ":lab-B";
    const original = progress(2, { generation: 5 });
    const page = await visit(t, { room: roomFixture, init: () => {
      const read = Storage.prototype.getItem, write = Storage.prototype.setItem;
      Storage.prototype.getItem = function (key) {
        if (window.blockA && key.endsWith("jis_kana_v1:lab-A")) throw new Error("読めません");
        return read.call(this, key);
      };
      Storage.prototype.setItem = function (key, value) {
        if (window.failA && key.endsWith("jis_kana_v1:lab-A")) throw new Error("書けません");
        return write.call(this, key, value);
      };
    } });
    await page.evaluate(([key, p]) => {
      localStorage.setItem(key, JSON.stringify(p));
      window.failA = true;
    }, [a, original]);
    await enter(page, "A");
    await start(page, "jk-g4-exam");
    await finish(page, 8);
    await exitSummary(page);
    assert.ok(await task(page, "jk-g3-exam").isEnabled());
    const token = await saved(page, "dakenbu_member_lab");
    await replaceMember(page, false);
    await enter(page, "B");
    await start(page, "jk-trial");
    await finish(page, 3);
    await page.waitForFunction(k => !!JSON.parse(localStorage.getItem(k))?.completed["jk-trial"], b);
    await page.evaluate(([member, block]) => {
      const key = "dakenbu_member_lab", newValue = JSON.stringify(member), oldValue = localStorage.getItem(key);
      localStorage.setItem(key, newValue);
      window.failA = false;
      window.blockA = block;
      window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage, url: location.href, key, oldValue, newValue }));
    }, [token, unavailable]);
    await enter(page, "A");
    await page.getByText(/新しい記録を保存できません/).waitFor();
    assert.ok(await task(page, "jk-g3-exam").isDisabled());
    assert.equal(await task(page, "jk-g4-exam").isDisabled(), unavailable);
    assert.ok(await task(page, "jk-trial").isEnabled());
    assert.equal(await task(page, "jk-g5-middle").isDisabled(), unavailable);
    assert.equal(await task(page, "jk-g5-exam").isDisabled(), unavailable);
    assert.equal(await page.locator('[data-entry="resume"]').getAttribute("data-task"), unavailable ? "jk-trial" : "jk-g4-hg");
    assert.equal(await button(page, "かな入力の履歴と設定を消す").isDisabled(), unavailable);
    await page.evaluate(() => { window.blockA = false; });
    assert.deepEqual(await saved(page, a), original);
    await page.reload();
    await checkList(page);
    assert.equal(await page.getByText(/新しい記録を保存できません/).count(), 0);
    assert.ok(await task(page, "jk-g4-exam").isEnabled());
    assert.ok(await task(page, "jk-g3-exam").isDisabled());
  }
});

test("記録が読めてロックがないときと、壊れた記録で世代が分からないときを区別する", async t => {
  for (const broken of [true, false]) {
    const page = await visit(t, { initial: progress(2) });
    await page.evaluate(([k, broken]) => {
      if (broken) localStorage.setItem(k, "{");
      else Object.defineProperty(navigator, "locks", { value: undefined });
    }, [storage, broken]);
    await switchKana(page);
    await page.getByText(/新しい記録を保存できません/).waitFor();
    assert.equal(await task(page, "jk-g4-exam").isDisabled(), broken);
    const clear = button(page, "かな入力の履歴と設定を消す");
    assert.equal(await clear.isDisabled(), broken);
    if (!broken) {
      page.once("dialog", dialog => dialog.accept());
      await clear.click();
      await page.getByText(/履歴を消せませんでした/).waitFor();
      assert.deepEqual(await saved(page), progress(2));
    } else assert.equal(await page.evaluate(k => localStorage.getItem(k), storage), "{");
  }
});

test("名前変更を途中で離れたら、別名での入室に前の参加者の記録を使わない", async t => {
  const page = await visit(t, { room: roomFixture });
  await enter(page, "A");
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  const before = await saved(page, storage + ":lab-A");
  await renameForm(page);
  await page.locator('input[name="nickname"]').fill("入力途中");
  await page.goBack();
  await page.getByText("参加受付").waitFor();
  assert.equal(await page.locator('input[name="nickname"]').inputValue(), "A");
  await enter(page, "B");
  assert.equal(lastJoin(page).anonymousToken, undefined);
  assert.ok(await task(page, "jk-g5-middle").isDisabled());
  assert.deepEqual(await saved(page, storage + ":lab-A"), before);
  assert.equal(await saved(page, storage + ":lab-B"), null);
});

test("ロック非対応でも同じ人の改名なら一時記録が残り、他のタブの改名も表示する", async t => {
  const page = await visit(t, { room: roomFixture, init: () => {
    Object.defineProperty(navigator, "locks", { value: undefined });
  } });
  await enter(page, "A");
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  await renameForm(page);
  await enter(page, "A2");
  assert.equal(lastJoin(page).anonymousToken, "test-only-lab-A");
  assert.ok(await task(page, "jk-g5-middle").isEnabled());
  await page.evaluate(() => {
    const key = "dakenbu_member_lab", oldValue = localStorage.getItem(key);
    const prior = JSON.parse(oldValue);
    const newValue = JSON.stringify({ ...prior, nickname: "改名後", nicknameRevision: prior.nicknameRevision + 1 });
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage, url: location.href, key, oldValue, newValue }));
  });
  await page.locator("#kana-storage").getByText(/改名後/).waitFor();
  assert.ok(await task(page, "jk-g5-middle").isEnabled());
  assert.equal(await saved(page, storage + ":lab-A"), null);
});

test("改名の入力中や送信後にも交代・削除の通知を見落とさない", async t => {
  for (const pending of [false, true]) {
    const page = await visit(t, { room: roomFixture });
    await enter(page, "A");
    await renameForm(page);
    await page.locator('input[name="nickname"]').fill("A2");
    const held = interception();
    if (pending) {
      await page.route("**/api/r/lab/join", held.resolve, { times: 1 });
      await page.locator('button[value="training"]').click();
      await held.promise;
    } else await page.evaluate(() => {
      const get = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        if (key === "dakenbu_member_lab") throw new Error("読めません");
        return get.call(this, key);
      };
      window.restoreRead = () => { Storage.prototype.getItem = get; };
    });
    if (pending) await replaceMember(page, false);
    else await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", {
      storageArea: localStorage, url: location.href,
      key: "dakenbu_member_lab", newValue: null,
    })));
    await page.getByText(/参加者を確認するため/).waitFor();
    if (pending) {
      const route = await held.promise;
      await roomFixture(route, "/api/r/lab/join");
      await (await route.request().response()).finished();
    } else {
      await page.evaluate(() => window.restoreRead());
      // After a read failure, first confirm the restored identity shown by the new form.
      await page.locator('input[name="nickname"]').fill("B");
      await page.locator('button[value="training"]').click();
      await page.waitForFunction(() => document.querySelector('[name=nickname]')?.value === "A");
    }
    assert.equal((await saved(page, "dakenbu_member_lab")).nickname, "A");
    await enter(page, "B");
    assert.equal(lastJoin(page).anonymousToken, undefined);
    assert.equal((await saved(page, "dakenbu_member_lab")).anonymousToken, "test-only-lab-B");
  }
});

for (const destination of ["トップページ", "問題集", "名前変更"]) test(destination +
  "へ移動しても、受付済みの完了・合格・消去を処理し、交代時には破棄する", async t => {
  const room = destination !== "トップページ", rename = destination === "名前変更";
  const key = room ? storage + ":lab-A" : storage;
  for (const scenario of ["trial", "pass", "erase", "failure", "replace", "replaceErase"]) {
    const page = await visit(t, { room: room ? roomFixture : undefined, init: () => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (window.failClear && key === window.failClear) throw new Error("保存不可");
        return write.call(this, key, value);
      };
    } });
    const initial = progress(["trial", "replace"].includes(scenario) ? 0 : 1);
    await page.evaluate(([key, p]) => localStorage.setItem(key, JSON.stringify(p)), [key, initial]);
    if (room) await enter(page, "A");
    else await switchKana(page);
    await page.evaluate(([key, fail]) => new Promise(resolve => {
      void navigator.locks.request(key, () => new Promise(release => {
        window.failClear = fail && key;
        window.releaseSave = release;
        resolve();
      }));
    }), [key, scenario === "failure"]);
    if (["erase", "failure", "replaceErase"].includes(scenario)) {
      page.once("dialog", dialog => dialog.accept());
      await button(page, "かな入力の履歴と設定を消す").click();
      await page.getByText("履歴を消しています。").waitFor();
    } else {
      const pass = scenario === "pass";
      await start(page, pass ? "jk-g5-exam" : "jk-trial");
      await finish(page, pass ? 8 : 3);
      await exitSummary(page);
    }
    const replaced = scenario.startsWith("replace");
    const back = page.getByRole("link", { name: /基礎練習へ/ });
    if (room) {
      await page.getByRole("link", { name: "ルームの問題集に戻る" }).click();
      await back.waitFor();
      if (rename) {
        await button(page, "名前変更").click();
        if (!replaced) await enter(page, "A2");
      }
      if (replaced) {
        await replaceMember(page, false);
        await page.getByText(/参加者を確認するため/).waitFor();
      }
    } else {
      await moveTo(page, "/");
      await page.locator(".kana-course").waitFor({ state: "detached" });
      if (replaced) {
        await page.route("**/api/r/**", route => roomFixture(route, new URL(route.request().url()).pathname));
        await moveTo(page, "/r/lab/training");
        await page.locator('input[name="nickname"]').waitFor();
      }
    }
    await page.evaluate(async key => {
      window.releaseSave();
      await navigator.locks.request(key, () => {});
    }, key);
    if (replaced) {
      await enter(page, "B");
      assert.deepEqual(await saved(page, key), initial);
      assert.equal(await saved(page, storage + ":lab-B"), null);
      continue;
    }
    if (!rename) {
      if (room) await back.click();
      else await moveTo(page, "/training");
      await switchKana(page);
    }
    if (scenario === "trial" || scenario === "pass") await page.waitForFunction(([key, scenario]) => {
      const p = JSON.parse(localStorage.getItem(key));
      return scenario === "trial" ? !!p.completed["jk-trial"] : !!p.exams["jk-g5-exam"];
    }, [key, scenario]);
    if (scenario === "failure") await page.getByText(/履歴を消せませんでした/).waitFor();
    const p = await saved(page, key);
    if (scenario === "erase") assert.deepEqual(p, progress(0, { generation: 1 }));
    if (scenario === "failure") assert.deepEqual(p, initial);
    if (scenario === "trial") assert.equal(p.completed["jk-trial"].misses, 0);
    if (scenario === "pass") assert.deepEqual(p.exams["jk-g5-exam"], ["guided"]);
  }
});

test("別参加者を経て同じIDで戻った後に届く開始・保存・消去を捨て、本人の出題回数は保つ", async t => {
  for (const mode of ["start", "finish", "erase"]) {
    const key = storage + ":lab-A", member = "dakenbu_member_lab";
    const page = await visit(t, { room: roomFixture, init: () => {
      // Hold the version response across two full room admissions even on slow CI.
      const schedule = window.setTimeout;
      window.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 2000 ? 60000 : ms, ...args);
    } });
    const peer = await visit(t, { context: page.context() });
    const initial = progress(4);
    await peer.evaluate(([k, p]) => {
      for (const id of ["A", "B"]) localStorage.setItem(k + ":lab-" + id, JSON.stringify(p));
    }, [storage, initial]);
    await page.bringToFront();
    await enter(page, "A");
    const token = await saved(page, member);
    let late;
    if (mode === "start") {
      const gate = await nextVersion(page);
      await task(page, "jk-g2-exam").click();
      late = await gate.intercepted;
    } else {
      await page.evaluate(k => new Promise(resolve => {
        void navigator.locks.request(k, () => new Promise(release => { window.free = release; resolve(); }));
      }), key);
      if (mode === "finish") {
        await start(page, "jk-g2-exam");
        checkExam(4, await finish(page, 8));
        await exitSummary(page);
      } else {
        page.once("dialog", d => d.accept());
        await button(page, "かな入力の履歴と設定を消す").click();
        await page.getByText("履歴を消しています。").waitFor();
      }
    }
    await peer.evaluate(k => localStorage.removeItem(k), member);
    await enter(page, "B");
    if (mode === "finish") {
      await start(page, "jk-g2-exam");
      checkExam(4, await finish(page, 8));
      await exitSummary(page);
    }
    await peer.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [member, token]);
    await enter(page, "A");
    assert.equal(lastJoin(page).anonymousToken, token.anonymousToken);
    await checkMember(page, "A");
    assert.notEqual((await saved(page, member)).change, token.change);
    await task(page, "jk-trial").focus();
    if (late) await releaseVersion(page, late);
    else await page.evaluate(async k => { window.free(); await navigator.locks.request(k, () => {}); }, key);
    assert.ok(await task(page, "jk-trial").evaluate(el => document.activeElement === el));
    assert.equal(await board(page).count(), 0);
    assert.deepEqual(await saved(page, key), initial);
    await start(page, "jk-g2-exam");
    checkExam(4, await finish(page, 8), Number(mode === "finish"));
    if (mode === "finish") {
      await exitSummary(page);
      await page.reload();
      await checkList(page);
      await start(page, "jk-g2-exam");
      checkExam(4, await finish(page, 8));
      await exitSummary(page);
      page.once("dialog", d => d.accept());
      await button(page, "かな入力の履歴と設定を消す").click();
      await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).generation === 1, key);
      await peer.evaluate(([k, p]) => localStorage.setItem(k, JSON.stringify(p)), [key, progress(4, { generation: 1 })]);
      await start(page, "jk-g2-exam");
      checkExam(4, await finish(page, 8));
    }
  }
});

test("参加者が替わって戻るとき、値が既にAでも開始・一時停止・結果を破棄する", async t => {
  const page = await visit(t, { room: roomFixture });
  for (const remove of [true, false]) for (const phase of ["pending", "pause", "done"]) {
    await enter(page, "A");
    let late;
    if (phase === "pending") {
      const gate = await nextVersion(page);
      await task(page, "jk-trial").click();
      late = await gate.intercepted;
    } else {
      await start(page, "jk-trial");
      if (phase === "pause") await page.keyboard.press("Tab");
      else await finish(page, 3);
    }
    await replaceMember(page, remove);
    if (late) await releaseVersion(page, late);
    assert.equal(await page.locator(".kana-course").count(), 0);
  }
  assert.equal(await saved(page, storage + ":lab-B"), null);
});

test("入室情報が一度だけ読めない場合や保存失敗から復帰した場合に、次回も同じ記録を開く", async t => {
  for (const failure of ["read", "write", "untilFocus"]) {
    const page = await visit(t, { room: roomFixture });
    await page.locator('input[name="nickname"]').fill("A");
    const held = interception();
    await page.route("**/api/r/lab/join", held.resolve, { times: 1 });
    await page.locator('button[value="training"]').click();
    const request = await held.promise;
    await page.evaluate(mode => {
      window.fault = mode;
      for (const method of ["getItem", "setItem"]) {
        const original = Storage.prototype[method];
        Storage.prototype[method] = function (key, ...args) {
          if (key === "dakenbu_member_lab" && window.fault &&
              (window.fault === "read") === (method === "getItem")) {
            if (window.fault !== "untilFocus") window.fault = null;
            throw new Error("入室情報の一時的な障害");
          }
          return original.call(this, key, ...args);
        };
      }
    }, failure);
    await roomFixture(request, "/api/r/lab/join");
    await switchKana(page);
    const warning = page.getByText(/入室情報を保存できません/);
    if (failure === "untilFocus") await warning.waitFor();
    await start(page, "jk-trial");
    await finish(page, 3);
    await exitSummary(page);
    if (failure === "untilFocus") {
      await warning.waitFor();
      await page.evaluate(() => { window.fault = null; window.dispatchEvent(new Event("focus")); });
    }
    await warning.waitFor({ state: "detached" });
    await checkMember(page, "A");
    await page.reload();
    await checkList(page);
    assert.equal(lastJoin(page).anonymousToken, "test-only-lab-A");
    assert.ok(await task(page, "jk-g5-middle").isEnabled());
  }
});

test("入室の保存だけが失敗したときは、保存済みの別の人に戻らない", async t => {
  for (const old of [null, JSON.stringify({ nickname: "C", anonymousToken: "test-only-lab-C" }),
    "{}", "{invalid", '{"anonymousToken":"test-only-C"}']) {
    const page = await visit(t, { room: roomFixture });
    await page.locator('input[name="nickname"]').waitFor();
    const other = progress(4, { generation: 6 });
    await page.evaluate(([key, p]) => localStorage.setItem(key, JSON.stringify(p)), [storage + ":lab-C", other]);
    await page.evaluate(old => {
      if (old) localStorage.setItem("dakenbu_member_lab", old);
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === "dakenbu_member_lab") throw new Error("書き込み不可");
        return write.call(this, k, v);
      };
    }, old);
    if (old?.includes("nickname")) {
      await page.locator('input[name="nickname"]').fill("A");
      await page.locator('button[value="training"]').click();
      await page.getByText(/参加者を確認するため/).waitFor();
      assert.equal(await page.locator('input[name="nickname"]').inputValue(), "C");
      assert.equal(page.requestsSeen.filter(([, path]) => path.endsWith("/join")).length, 0);
    }
    await enter(page, "A");
    assert.equal(lastJoin(page).anonymousToken, undefined);
    await page.getByText(/入室情報を保存できません/).waitFor();
    assert.ok(await task(page, "jk-g5-middle").isDisabled());
    await start(page, "jk-trial");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    assert.equal(await page.evaluate(() => localStorage.getItem("dakenbu_member_lab")), old);
    await finish(page, 3);
    await page.waitForFunction(k => !!JSON.parse(localStorage.getItem(k))?.completed["jk-trial"], storage + ":lab-A");
    assert.deepEqual(await saved(page, storage + ":lab-C"), other);
    if (old?.includes("nickname")) {
      await exitSummary(page);
      await page.getByRole("link", { name: "ルームの問題集に戻る" }).click();
      await button(page, "名前変更").click();
      await enter(page, "A2");
      assert.equal(lastJoin(page).anonymousToken, "test-only-lab-A");
      assert.ok(await task(page, "jk-g5-middle").isEnabled());
      assert.equal(await saved(page, storage + ":lab-A2"), null);
      assert.deepEqual(await saved(page, storage + ":lab-C"), other);
    }
    await replaceMember(page, false);
  }
});

test("入室記録を読めない間も、別のタブから削除の通知が届けば退出する", async t => {
  const page = await visit(t, { room: roomFixture, init: () => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === "dakenbu_member_lab") throw new Error("読み出し不可");
      return read.call(this, key);
    };
  } });
  await enter(page, "A");
  await start(page, "jk-trial");
  await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", {
    storageArea: localStorage, url: location.href,
    key: "dakenbu_member_lab", newValue: null,
    oldValue: JSON.stringify({ nickname: "A", anonymousToken: "test-only-lab-A" }),
  })));
  await page.locator('input[name="nickname"]').waitFor();
  assert.equal(await board(page).count(), 0);
});

test("従来の仮入部は開始要求を取り消し、保存エラー中の進捗もかなとの往復で保つ", async t => {
  const page = await visit(t, { init: () => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, value) {
      if (!window.recovered && /^dakenbu_training_v[12]$/.test(k)) throw new Error("保存できない");
      return write.call(this, k, value);
    };
  } });
  const startRoman = page.getByRole("button", { name: /仮入部を始める/ });
  await startRoman.waitFor();
  for (const back of [false, true]) {
    const gate = await nextVersion(page);
    await startRoman.click();
    const late = await gate.intercepted;
    await switchKana(page);
    const roman = button(page, "英字・ローマ字");
    if (back) await roman.click();
    const selected = back ? roman : button(page, "かな入力（JIS）");
    await selected.focus();
    await releaseVersion(page, late);
    assert.ok(await selected.evaluate(el => el === document.activeElement));
    assert.equal(await page.locator(".drill-spelling input").count(), 0);
    assert.ok(await startRoman.isVisible());
    if (!back) await roman.click();
  }
  await startRoman.click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjfj");
  const retry = button(page, "今回の結果を保存し直す");
  const back = button(page, "練習一覧へ");
  const exam = button(page, "5級の力だめし");
  const waiting = async () => {
    await retry.waitFor();
    assert.match(await page.locator("#training-result").innerText(), /8文字打てました/);
    assert.equal(await page.locator("button[aria-describedby=training-result]").count(), 0);
    assert.equal(await exam.count() + await back.count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("dakenbu_training_v2")), null);
  };
  await waiting();
  await switchKana(page);
  assert.ok(await task(page, "jk-g5-exam").isDisabled());
  assert.ok(await button(page, "かな入力（JIS）").evaluate(el => el === document.activeElement));
  await button(page, "英字・ローマ字").click();
  assert.ok(await button(page, "英字・ローマ字").evaluate(el => el === document.activeElement));
  await waiting();
  await page.evaluate(() => { window.recovered = true; });
  await waiting();
  await retry.click();
  await back.click();
  assert.ok(await exam.isEnabled());
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("dakenbu_training_v2")).completed), ["intro"]);
});

test("英字の合格保存の遅い401は同じ入室だけを失効させ、遅い成功で再入室後の再送を消さない", async t => {
  for (const destination of ["kana", "loading", "noChannel", "postFails", "noMarker", "play", "back", "B", "A", "success", "backSuccess"]) {
    const context = await browser.newContext({ locale: "ja-JP", serviceWorkers: "block" });
    t.after(() => context.close());
    if (["noChannel", "postFails", "noMarker"].includes(destination)) {
      const restrict = mode => {
        if (mode === "noChannel") Object.defineProperty(window, "BroadcastChannel", { value: undefined });
        if (mode === "postFails") BroadcastChannel.prototype.postMessage = () => { throw new Error("通知不可"); };
        if (mode === "noMarker") {
          const write = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (key.startsWith("dakenbu_member_expired:")) throw new Error("保存不可");
            return write.call(this, key, value);
          };
        }
      };
      await context.addInitScript(restrict, destination);
    }
    const page = await visit(t, { context, room: roomFixture, init: () => {
      localStorage.setItem("dakenbu_training_v1:lab-A", JSON.stringify({
        guide: true, completed: ["intro"], resume: "middle", exams: {},
      }));
    } });
    if (destination === "noChannel") assert.equal(await page.evaluate(() => typeof BroadcastChannel), "undefined");
    await page.locator('input[name="nickname"]').fill("A");
    await page.locator('button[value="training"]').click();
    const held = interception();
    await page.route("**/api/r/lab/training/passes", held.resolve, { times: 1 });
    await button(page, "5級の力だめし").click();
    await page.locator(".drill-spelling input:focus").waitFor();
    for (let i = 0; i < 8; i++) await page.keyboard.type(await page.locator(".drill-spelling > div").innerText());
    await page.getByRole("heading", { name: "5級に合格しました" }).waitFor();
    const delayed = await held.promise;
    await button(page, "練習一覧へ").click();
    if (destination === "loading") {
      const chunk = interception();
      await page.route("**/Course-*.js", chunk.resolve, { times: 1 });
      await button(page, "かな入力（JIS）").click();
      const request = await chunk.promise;
      await delayed.fulfill({ status: 401, json: { error: "確認してください" } });
      await page.locator('input[name="nickname"]').fill("B");
      await page.locator('button[value="training"]').click();
      await checkList(page, "roman");
      await button(page, "英字・ローマ字").focus();
      await request.fallback();
      await received(page, request);
      await checkList(page, "roman");
      assert.ok(await button(page, "英字・ローマ字").evaluate(el => document.activeElement === el));
      assert.deepEqual(await page.evaluate(key => [sessionStorage.getItem(key + ":lab-A"),
        sessionStorage.getItem(key + ":lab-B")], methodKey), ["kana", null]);
      continue;
    }
    await switchKana(page);
    const replace = ["B", "A", "success"].includes(destination);
    if (replace) {
      const who = destination === "B" ? "B" : "A";
      await replaceMember(page, false);
      await enter(page, who, { restored: who === "A" });
      assert.equal(lastJoin(page).anonymousToken, who === "A" ? "test-only-lab-A" : undefined);
      assert.equal((await saved(page, "dakenbu_member_lab")).anonymousToken, "test-only-lab-" + who);
    }
    if (["play", "back", "backSuccess"].includes(destination)) {
      await page.getByRole("link", { name: "ルームの問題集に戻る" }).click();
      const back = page.getByRole("link", { name: /基礎練習へ/ });
      await back.waitFor();
      if (destination !== "play") {
        await back.click();
        await checkList(page);
      }
    }
    if (destination === "success" || destination === "backSuccess") {
      const retry = "dakenbu_training_retry:lab-A:test5";
      const newer = await page.evaluate(key => {
        const old = JSON.parse(sessionStorage.getItem(key));
        if (!old?.guided || old.correctKeys !== 40) throw new Error("5級の再送記録がありません");
        const next = JSON.stringify({ ...old, guided: false, missKeys: 1 });
        sessionStorage.setItem(key, next);
        return next;
      }, retry);
      await delayed.fulfill({ json: { status: "saved" } });
      await received(page, delayed);
      assert.equal(await page.evaluate(k => sessionStorage.getItem(k), retry), newer);
      continue;
    }
    if (["kana", "noChannel", "postFails", "noMarker"].includes(destination)) {
      // Existing tabs share the member, but never share a typing session.
      const peers = [];
      const pending = [];
      for (const form of [true, false]) {
        let attempt = 0;
        const gate = interception();
        const peer = await visit(t, { context: page.context(), room: (route, path) => {
          if (path.endsWith("/join")) {
            if (++attempt === 1 && form) return route.abort();
            if (attempt === (form ? 2 : 1)) return gate.resolve(route);
          }
          return roomFixture(route, path);
        } });
        if (form) await peer.locator('button[value="training"]').click();
        const join = await gate.promise;
        const reply = processJoin(join, "/api/r/lab/join");
        assert.equal(reply.member.id, "lab-A");
        pending.push([peer, join, reply]);
      }
      for (const mode of ["done", "pause", "waiting"]) {
        const peer = await visit(t, { room: roomFixture, context: page.context(), init: destination !== "noChannel" ? undefined : () => {
          Object.defineProperty(window, "BroadcastChannel", { value: undefined });
          window.denied = 0;
          window.recovered = false;
          const read = Storage.prototype.getItem;
          Storage.prototype.getItem = function (key) {
            if (key === "dakenbu_member_expired:lab" && !window.recovered) {
              window.denied++;
              throw new Error("未読");
            }
            return read.call(this, key);
          };
          // The marker becomes readable just before the storage event.
          window.addEventListener("storage", e => {
            if (e.key === "dakenbu_member_expired:lab") {
              window.recovered = true;
              window.dispatchEvent(new Event("focus"));
            }
          }, { capture: true });
        } });
        await switchKana(peer);
        await peer.bringToFront();
        if (destination === "noChannel") assert.ok(await peer.evaluate(() =>
          typeof BroadcastChannel === "undefined" && window.denied > 0 && !window.recovered));
        if (mode === "waiting") {
          const gate = await nextVersion(peer);
          await task(peer, "jk-g5-exam").click();
          peers.push([peer, await gate.intercepted]);
        } else {
          await start(peer, "jk-trial");
          if (mode === "done") await finish(peer, 3);
          else await peer.keyboard.press("Tab");
          peers.push([peer]);
        }
      }
      await delayed.fulfill({ status: 401, json: { error: "確認してください" } });
      for (const [peer, held] of peers) {
        await peer.locator('input[name="nickname"]').waitFor();
        if (held) await releaseVersion(peer, held);
        if (destination === "noChannel") assert.ok(await peer.evaluate(() => window.recovered));
        assert.equal(await peer.locator(".kana-course").count(), 0);
      }
      await page.locator('input[name="nickname"]').waitFor();
      for (const [peer, join, reply] of pending) {
        await join.fulfill({ json: reply });
        await peer.getByText(/参加者を確認するため/).waitFor();
        assert.equal(await peer.locator(".kana-course").count(), 0);
        await enter(peer, "A");
        assert.ok(await task(peer, "jk-g5-middle").isEnabled());
      }
      assert.ok((await saved(page, storage + ":lab-A")).completed["jk-trial"]);
      const marker = await page.evaluate(() => localStorage.getItem("dakenbu_member_expired:lab"));
      assert.equal(!!marker, destination !== "noMarker");
      if (marker) await page.evaluate(() => {
        const read = Storage.prototype.getItem;
        Storage.prototype.getItem = function (key) {
          if (key === "dakenbu_member_expired:lab") throw new Error("未読");
          return read.call(this, key);
        };
        window.restoreMarker = () => { Storage.prototype.getItem = read; };
      });
      await enter(page, "A", { restored: true });
      await start(page, "jk-trial");
      if (marker) await page.evaluate(() => {
        window.restoreMarker();
        dispatchEvent(new Event("focus"));
      });
      await page.keyboard.press("f");
      assert.equal(await correct(page), 1);
      if (marker) {
        await page.evaluate(oldValue => {
          const key = "dakenbu_member_expired:lab";
          const newValue = JSON.stringify({ id: "lab-A", change: "second-401" });
          localStorage.setItem(key, newValue);
          dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue, storageArea: localStorage }));
        }, marker);
        await page.locator('input[name="nickname"]').waitFor();
        assert.equal(await board(page).count(), 0);
      }
      continue;
    }
    if (destination !== "play") await start(page, "jk-trial");
    await delayed.fulfill({ status: 401, json: { error: "確認してください" } });
    if (replace) {
      await received(page, delayed);
      await page.keyboard.press("f");
      assert.equal(await correct(page), 1);
      assert.ok((await page.locator("#kana-storage").innerText()).includes(destination + " さん"));
    } else {
      await page.locator('input[name="nickname"]').waitFor();
      assert.equal(await board(page).count(), 0);
    }
  }
});

test("別の方式を表示中に知った更新はその方式だけに適用し、通信が切れても覚えておく", async t => {
  for (const kana of [true, false]) {
    const page = await visit(t);
    await button(page, "かな入力（JIS）").waitFor();
    const prepared = await nextVersion(page);
    await switchKana(page);
    await releaseVersion(page, await prepared.intercepted);
    if (!kana) {
      const roman = await nextVersion(page);
      await button(page, "英字・ローマ字").click();
      await releaseVersion(page, await roman.intercepted);
    }
    const gate = await nextVersion(page);
    if (kana) await button(page, "英字・ローマ字").click();
    else await switchKana(page);
    const response = await gate.intercepted;
    await response.fulfill({ json: { ...currentVersions, [kana ? "kanaVersion" : "version"]: "e".repeat(64) } });
    await received(page, response);
    await page.route(gatePath, route => route.abort());
    assert.ok(await button(page, "仮入部を始める").isEnabled());
    if (kana) {
      await switchKana(page);
      await page.getByText(/かな入力のお題が更新/).waitFor();
      assert.ok(await task(page, "jk-trial").isDisabled());
    } else {
      await button(page, "英字・ローマ字").click();
      await page.getByText("基礎練習のお題が更新されました").waitFor();
    }
  }
});

test("取り消した開始の応答でも、両方の版の不一致をルーム移動後まで保つ", async t => {
  const page = await visit(t);
  await switchKana(page);
  const held = await nextVersion(page);
  await task(page, "jk-trial").click();
  const route = await held.intercepted;
  await button(page, "英字・ローマ字").click();
  await route.fulfill({ json: { version: "e".repeat(64), kanaVersion: "f".repeat(64) } });
  await received(page, route);
  await page.getByText("基礎練習のお題が更新されました").waitFor();
  await page.route(gatePath, req => req.abort());
  await page.route("**/api/r/**", req => roomFixture(req, new URL(req.request().url()).pathname));
  await moveTo(page, "/r/lab/training");
  await enter(page, "A");
  await page.getByText(/かな入力のお題が更新/).waitFor();
  assert.ok(await task(page, "jk-trial").isDisabled());
  assert.equal(await saved(page, storage + ":lab-A"), null);
  await button(page, "英字・ローマ字").click();
  await page.getByText("基礎練習のお題が更新されました").waitFor();
});

test("力だめしの予告から一覧に戻った時にも版を調べる", async t => {
  const page = await visit(t, { initial: progress(1) });
  await switchKana(page);
  await button(page, "第1問を見る").click();
  await page.route(gatePath, route => route.fulfill({ json: { kanaVersion: "b".repeat(64) } }));
  await button(page, "予告を閉じる").click();
  await page.getByText(/かな入力のお題が更新/).waitFor();
  assert.ok(await task(page, "jk-trial").isDisabled());
});

test("かなの教材を取得できないときは再読み込みせず英字に戻れる", async t => {
  const page = await visit(t);
  await page.route("**/Course-*.js", route => route.abort());
  await button(page, "かな入力（JIS）").click();
  await page.getByText("かな入力の基礎練習を読み込めませんでした。").waitFor();
  await button(page, "英字・ローマ字").click();
  await button(page, "仮入部を始める").waitFor();
  assert.equal(await saved(page), null);
});

test("同名で入室し直して別の参加者IDが割り当てられたら、合格と消去を分離する", async t => {
  const page = await visit(t, { room: roomFixture });
  await enter(page, "A");
  const old = storage + ":lab-A", next = storage + ":lab-A-2";
  const original = progress(4, { generation: 7, guide: false });
  await page.evaluate(([k, p]) => {
    localStorage.setItem(k, JSON.stringify(p));
    localStorage.setItem("dakenbu_member_lab", JSON.stringify({ nickname: "A", anonymousToken: "test-only-old-A" }));
  }, [old, original]);
  await page.reload();
  await checkList(page, "roman");
  await switchKana(page);
  assert.equal((await saved(page, "dakenbu_member_lab")).anonymousToken, "test-only-lab-A-2");
  assert.ok(await task(page, "jk-g5-exam").isDisabled());
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  await start(page, "jk-g5-exam");
  await finish(page, 8);
  await exitSummary(page);
  const p = await savedPass(page, "jk-g5-exam", 1, next);
  assert.equal(p.generation, 0);
  assert.ok(p.completed["jk-trial"]);
  assert.deepEqual(p.exams["jk-g5-exam"], ["guided"]);
  assert.deepEqual(await saved(page, old), original);
  page.once("dialog", d => d.accept());
  await button(page, "かな入力の履歴と設定を消す").click();
  await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).generation === 1, next);
  assert.deepEqual(await saved(page, next), progress(0, { generation: 1 }));
  assert.deepEqual(await saved(page, old), original);
  await replaceMember(page, true);
});

test("版の応答や消去の確認より先に参加者が替わったら、通知前でも開始・消去・保存を止める", async t => {
  for (const phase of ["start", "clear", "save", "temporary", "confirm", "preview"]) {
    const page = await visit(t, { room: roomFixture, init: phase === "temporary"
      ? () => Object.defineProperty(navigator, "locks", { value: undefined }) : undefined });
    const key = storage + ":lab-A";
    if (phase === "preview") await page.evaluate(([k, p]) => localStorage.setItem(k, JSON.stringify(p)), [key, progress(1)]);
    await enter(page, "A");
    const change = () => localStorage.setItem("dakenbu_member_lab", JSON.stringify({
      nickname: "B", anonymousToken: "test-only-lab-B",
    }));
    if (phase === "confirm" || phase === "preview") {
      await page.evaluate(change);
      await page.evaluate(() => { window.confirm = () => { throw new Error("旧参加者の消去確認"); }; });
      await button(page, phase === "confirm" ? "かな入力の履歴と設定を消す" : "第1問を見る").click();
    } else if (phase === "clear") {
      await page.evaluate(() => {
        window.confirm = () => {
          localStorage.setItem("dakenbu_member_lab", JSON.stringify({ nickname: "B", anonymousToken: "test-only-lab-B" }));
          return true;
        };
      });
      await button(page, "かな入力の履歴と設定を消す").click();
    } else if (phase === "start") {
      const check = await nextVersion(page);
      await task(page, "jk-trial").click();
      const route = await check.intercepted;
      await page.evaluate(change);
      await releaseVersion(page, route);
    } else {
      await start(page, "jk-trial");
      if (phase === "temporary") await page.getByText(/新しい記録を保存できません/).waitFor();
      else await page.waitForFunction(k => !!localStorage.getItem(k), key);
      await page.evaluate(change);
      await send(page, strokes("はままははまはま"));
    }
    await page.locator('input[name="nickname"]').waitFor();
    assert.equal(await board(page).count(), 0);
    assert.deepEqual(await saved(page, key), phase === "save" ? progress(0, { resume: "jk-trial" }) : phase === "preview" ? progress(1) : null);
    assert.equal(await saved(page, storage + ":lab-B"), null);
  }
});

test("不合格の復習先を表示したまま参加者を替えても、別の人の一覧には持ち越さない", async t => {
  const page = await visit(t, { room: roomFixture });
  await enter(page, "A");
  await start(page, "jk-trial");
  await finish(page, 3);
  await exitSummary(page);
  await start(page, "jk-g5-exam");
  await send(page, strokes("ををををを"));
  await finish(page, 8);
  await page.getByRole("heading", { name: "不合格", exact: true }).waitFor();
  const review = page.locator('[data-entry="mistake"]');
  await review.waitFor();
  assert.match(await review.innerText(), /を復習する/);
  const savedA = await saved(page, storage + ":lab-A");
  assert.equal(savedA.resume, "jk-g5-exam");
  await replaceMember(page, false);
  await enter(page, "B");
  assert.equal(await page.locator('.kana-score, [data-entry="mistake"]').count(), 0);
  assert.equal(await page.locator('[data-entry="resume"]').getAttribute("data-task"), "jk-trial");
  assert.equal(await page.getByText("最初に間違えたところ").count(), 0);
  assert.ok(await task(page, "jk-g5-exam").isDisabled());
  assert.equal(await saved(page, storage + ":lab-B"), null);
  await start(page, "jk-trial");
  assert.equal(await correct(page), 0);
  assert.deepEqual(await saved(page, storage + ":lab-A"), savedA);
});

test("入室処理中の参加者交代と同じ参加者の復帰。旧画面への移動要求を復活させない", async t => {
  for (const scenario of ["away", "restore", "replacement", "transient", "unreadable"]) {
    const auto = scenario === "restore" || scenario === "replacement";
    const held = interception();
    const key = "dakenbu_member_lab";
    const page = await visit(t, { room: (route, path) => path.endsWith("/join") ? held.resolve(route) : roomFixture(route, path),
      init: auto ? () => {
        localStorage.setItem("dakenbu_member_lab", JSON.stringify({ nickname: "A", anonymousToken: "test-only-old-A" }));
      } : undefined });
    if (!auto) {
      await page.locator('input[name="nickname"]').fill("A");
      if (scenario === "unreadable") await page.evaluate(k => {
        const read = Storage.prototype.getItem;
        Storage.prototype.getItem = function (name) {
          if (name === k) {
            Storage.prototype.getItem = read;
            throw new Error("一時的な失敗");
          }
          return read.call(this, name);
        };
      }, key);
      await page.locator('button[value="play"]').click();
    }
    const route = await held.promise;
    const another = scenario === "restore" ? "A" : "B";
    if (scenario === "away") {
      for (const slug of ["other", "lab"]) {
        const loaded = page.waitForResponse("**/api/r/" + slug);
        await page.evaluate(slug => {
          history.pushState({}, "", "/r/" + slug + "/training");
          window.dispatchEvent(new PopStateEvent("popstate"));
        }, slug);
        await loaded;
        await page.locator('input[name="nickname"]').waitFor();
      }
    } else await page.evaluate(([key, name, scenario]) => {
      const value = JSON.stringify({ nickname: name, anonymousToken: "test-only-lab-" + name });
      if (scenario === "transient") {
        for (const newValue of [value, null])
          window.dispatchEvent(new StorageEvent("storage", { storageArea: localStorage, url: location.href, key, newValue }));
      } else localStorage.setItem(key, value);
    }, [key, another, scenario]);
    await roomFixture(route, "/api/r/lab/join");
    if (scenario === "restore") await switchKana(page);
    else if (scenario === "away") {
      await received(page, route);
      await page.locator('input[name="nickname"]').waitFor();
      assert.ok(page.url().endsWith("/r/lab/training"));
    } else {
      await page.getByText(/参加者を確認するため/).waitFor();
      assert.equal(await page.locator('input[name="nickname"]').inputValue(), scenario === "transient" ? "" : "B");
    }
    const identity = (await saved(page, key))?.nickname;
    assert.equal(identity, ["away", "transient"].includes(scenario) ? undefined : another);
  }
});

test("かなを読み込む間に移動したフォーカスを取り戻さない", async t => {
  const page = await visit(t);
  const held = interception();
  await page.route("**/Course-*.js", held.resolve, { times: 1 });
  await button(page, "かな入力（JIS）").click();
  const request = await held.promise;
  const link = page.locator('a[href="/"]:visible').first();
  await link.focus();
  await request.fallback();
  await page.locator(".kana-intro").waitFor();
  assert.ok(await link.evaluate(el => document.activeElement === el));
});

test("かなの初回読み込み前に知った更新を、応答の順序や通信失敗にかかわらず保つ", async t => {
  const newer = "c".repeat(64);
  for (const order of [[newer], [newer, version], [version, newer], [version, version]]) {
    const page = await visit(t);
    await button(page, "かな入力（JIS）").waitFor();
    const pending = [];
    for (const _ of order) {
      const next = await nextVersion(page);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      pending.push(await next.intercepted);
    }
    for (const kanaVersion of order) {
      const route = pending.pop();
      await route.fulfill({ json: { ...currentVersions, kanaVersion } });
      await (await route.request().response()).finished();
    }
    await page.route(gatePath, route => route.abort());
    assert.ok(await button(page, "仮入部を始める").isEnabled());
    await switchKana(page);
    if (order.includes(newer)) await page.getByText(/かな入力のお題が更新/).waitFor();
    assert.equal(await task(page, "jk-trial").isDisabled(), order.includes(newer));
  }
});
