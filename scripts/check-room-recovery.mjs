// Run against a local build. No production bindings or real recipients.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { signSessionToken } from "../src/worker/lib/crypto.ts";
import { localWorker, migrateTestDatabase, sessionSecret } from "./local-worker.mjs";

let browser;
before(async () => { browser = await chromium.launch({ channel: "chrome" }); });
after(async () => { await browser?.close(); });

async function fixture(t, { admin = true, room = true, narrow = false } = {}) {
  const worker = localWorker();
  const context = await browser.newContext({
    serviceWorkers: "block", locale: "ja-JP", viewport: narrow ? { width: 320, height: 640 } : undefined,
  });
  t.after(async () => { try { await context.close(); } finally { await worker.dispose(); } });
  const { origin } = await worker.ready;
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  const db = await worker.getD1Database("DB");
  await migrateTestDatabase(db);
  await db.prepare("INSERT INTO users(id,email,name,created_at) VALUES('host','host@example.org','先生',0)").run();
  if (room) await db.prepare(`INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at)
    VALUES ('room','host','lab','確認用ルーム','{}',0)`).run();
  context.setDefaultTimeout(9000);
  await context.route("**/*", route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  if (admin) {
    const value = await signSessionToken({ uid: "host", exp: Date.now() + 300_000 }, sessionSecret);
    await context.addCookies([{ name: "dakenbu_session", value, url: origin, httpOnly: true }]);
  }
  return { db, origin, page: await context.newPage() };
}

const button = (page, name) => page.getByRole("button", { name, exact: true });
const retry = page => button(page, "もう一度試す");
const adminPage = "/dashboard/rooms/room?tab=packs";
const detail = "/api/rooms/room";
const unavailable = route => route.fulfill({ status: 503, body: "unavailable" });

async function localResponse(route) {
  // Playwright's raw failure message can include the session cookie.
  try { return await route.fetch({ maxRedirects: 0 }); }
  catch { throw new Error("ローカルで応答を取得できませんでした"); }
}

// Let the Worker finish the write. Drop only the acknowledgement.
async function loseResponse(page, path, status) {
  let count = 0;
  await page.route(path, async route => {
    if (route.request().method() === "GET") return route.fallback();
    const response = await localResponse(route);
    if (++count !== 1) return route.fulfill({ response });
    assert.equal(response.status(), status);
    await route.abort("failed");
  });
  return () => count;
}

for (const initialVersion of ["", "67296ead-8841-4215-a54a-cbed89b14f26"]) {
  const suffix = initialVersion ? "（旧版は編集済みのUUID）" : "";
  test("別タブで更新後の削除を拒否し、成績と進行中の練習を残す" + suffix,
    t => checkPackDeletion(t, { initialVersion, playing: true }));
  test("練習中でなくても別タブで更新後の削除を拒否し、再確認した最新版だけ削除できる" + suffix,
    t => checkPackDeletion(t, { initialVersion, playing: false }));
  test("題名と出題語を別タブで更新後、旧版と最新版の削除を拒否し、練習開始時の3語を残す" + suffix,
    t => checkPackDeletion(t, { initialVersion, playing: true, editWords: true }));
  test("出題語だけを別タブで更新後、旧版と最新版の削除を拒否し、練習開始時の3語を残す" + suffix,
    t => checkPackDeletion(t, { initialVersion, playing: true, editWords: true, editTitle: false }));
}

async function checkPackDeletion(t, { initialVersion, playing, editWords = false, editTitle = true }) {
  const { page, db, origin } = await fixture(t);
  const now = Date.now();
  await db.batch([
    db.prepare("INSERT INTO word_packs(id,room_id,title,created_at,edit_version) VALUES ('words','room','旧演習',0,?)")
      .bind(initialVersion),
    db.prepare(`INSERT INTO words(id,pack_id,display,reading,sort_order) VALUES
      ('w1','words','論文','ろんぶん',0),('w2','words','理論','りろん',1),('w3','words','実験','じっけん',2)`),
    db.prepare(`INSERT INTO room_members(id,room_id,anonymous_token,nickname,created_at)
      VALUES ('m','room','local-fixture','確認用',0)`),
    db.prepare(`INSERT INTO scores(id,room_id,member_id,pack_id,score,keys_per_sec,accuracy,
      correct_keys,miss_keys,completed_words,week_key,created_at)
      VALUES('sc','room','m','words',1000,1.67,100,100,0,3,'2026-W52',?)`).bind(now - 250000),
  ]);
  const session = {
    id: "s", room_id: "room", member_id: "m", pack_id: "words",
    started_at: now, expires_at: now + 150_000, consumed: 0,
  };
  if (playing) await db.prepare(`INSERT INTO play_sessions(id,room_id,member_id,pack_id,started_at,expires_at,consumed)
    VALUES (?,?,?,?,?,?,?)`).bind(session.id, session.room_id, session.member_id, session.pack_id, session.started_at,
      session.expires_at, session.consumed).run();
  const tab = await page.context().newPage();
  for (const p of [page, tab]) {
    await p.goto(origin + adminPage);
    await p.getByText("旧演習", { exact: true }).waitFor();
  }
  await button(tab, "編集").click();
  const title = editTitle ? "今学期の演習" : "旧演習";
  if (editTitle) await tab.getByPlaceholder(/例：機械学習研究室/).fill(title);
  if (editWords) {
    await tab.getByPlaceholder(/^表示（/).first().fill("課題");
    await tab.getByPlaceholder(/^読み（/).first().fill("かだい");
  }
  // 題名が変わらない場合も、版番号の検査前に書き込みの完了を待つ。
  const saved = tab.waitForResponse(r => r.request().method() === "PUT" && r.url() === origin + detail + "/packs/words");
  await button(tab, "問題集を保存").click();
  assert.equal((await saved).status(), 200);
  await tab.getByText(title, { exact: true }).waitFor();
  async function state() {
    const [scores, words, packs, sessions, sessionWords] = await db.batch([
      db.prepare("SELECT * FROM scores ORDER BY id"),
      db.prepare("SELECT * FROM words ORDER BY sort_order, id"),
      db.prepare("SELECT * FROM word_packs ORDER BY id"),
      db.prepare("SELECT * FROM play_sessions ORDER BY id"),
      db.prepare("SELECT * FROM play_session_words ORDER BY session_id"),
    ]);
    return {
      scores: scores.results, words: words.results, packs: packs.results,
      sessions: sessions.results, sessionWords: sessionWords.results,
    };
  }
  function assertSession({ sessions }) {
    assert.deepEqual(sessions, playing ? [session] : []);
    if (playing) assert.ok(sessions[0].expires_at >= Date.now(), "進行中の練習が期限内であること");
  }
  const preserved = await state();
  assert.deepEqual(preserved.packs.map(p => [p.id, p.room_id, p.title]), [["words", "room", title]]);
  const version = preserved.packs[0].edit_version;
  assert.notEqual(version, initialVersion, "別タブでの更新で版番号が変わること");
  assert.ok(typeof version === "string" && version.length > 0, "更新後の版番号は空でないこと");
  assert.deepEqual(preserved.scores.map(s => [s.id, s.member_id, s.pack_id, s.score]), [["sc", "m", "words", 1000]]);
  assertSession(preserved);
  const original = [
    { id: "w1", display: "論文", reading: "ろんぶん" },
    { id: "w2", display: "理論", reading: "りろん" },
    { id: "w3", display: "実験", reading: "じっけん" },
  ];
  const expected = editWords ? [{ display: "課題", reading: "かだい" }, ...original.slice(1)] : original;
  assert.deepEqual(preserved.words.map(w => [w.pack_id, w.display, w.reading, w.sort_order]),
    expected.map((w, i) => ["words", w.display, w.reading, i]));
  const ids = preserved.words.map(w => w.id);
  if (editWords) {
    assert.ok(ids.every(id => id && !original.some(w => w.id === id)), "更新後は全語に新しいIDを付ける");
    assert.deepEqual(preserved.sessionWords.map(row => row.session_id), [session.id]);
    const archived = JSON.parse(preserved.sessionWords[0].words_json);
    assert.ok(Array.isArray(archived), "退避した出題語が配列であること");
    assert.equal(archived.length, original.length);
    for (const { id } of original) {
      assert.ok(archived.some(word => word?.id === id), `退避した出題語に ${id} があること`);
    }
    assert.deepEqual(archived.sort((a, b) => a.id.localeCompare(b.id)), original);
  } else {
    assert.deepEqual(ids, original.map(w => w.id));
    assert.deepEqual(preserved.sessionWords, [], "題名だけの変更では出題語を退避しない");
  }
  async function remove(name, editVersion) {
    let question;
    page.once("dialog", async dialog => { question = dialog.message(); await dialog.accept(); });
    const [result, refreshed] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "DELETE" && r.url() === origin + detail + "/packs/words"),
      page.waitForResponse(r => r.request().method() === "GET" && r.url() === origin + detail),
      button(page, "削除").click(),
    ]);
    assert.equal(refreshed.status(), 200);
    assert.ok(question.includes(name) && question.includes("履歴1件"));
    assert.deepEqual(result.request().postDataJSON(), { editVersion, scoreCount: 1 });
    return result;
  }
  async function refused(result, reason) {
    assert.equal(result.status(), 409);
    const { error } = await result.json();
    assert.match(error, reason);
    await page.getByText(title, { exact: true }).waitFor();
    await button(page, "削除").click({ trial: true });
    assert.deepEqual(await page.getByRole("alert").allInnerTexts(), [error]);
    const current = await state();
    assert.deepEqual(current, preserved);
    assertSession(current);
  }
  await refused(await remove("旧演習", initialVersion), /^問題集かスコアが更新されたため削除しませんでした/);
  const latest = await remove(title, version);
  if (playing) await refused(latest, /^練習中またはスコアを再送できる間は削除できません/);
  else {
    assert.equal(latest.status(), 200);
    await page.getByText(title, { exact: true }).waitFor({ state: "detached" });
    assert.deepEqual(await state(), { scores: [], words: [], packs: [], sessions: [], sessionWords: [] });
  }
}

for (const [mode, status] of [["確定後に応答を失う", 200], ["保存が失敗する", 500], ["別のタブで更新する", 409]]) {
  test("通知設定を1回で保存して実際の状態を再取得する　" + mode, async t => {
    const { page, origin, db } = await fixture(t);
    await db.prepare("UPDATE rooms SET notify_config_json=? WHERE id='room'").bind(JSON.stringify({ onEveryPlay: true })).run();
    await db.prepare(`INSERT INTO room_webhooks(id,room_id,provider,encrypted_url,url_hint,enabled,created_at,updated_at)
      VALUES ('test','room','slack','invalid','placeholder',0,0,0)`).run();
    await page.goto(origin + "/dashboard/rooms/room?tab=webhook");
    const each = page.getByRole("switch", { name: "全プレイ結果を毎回通知" });
    const enabled = page.getByRole("switch", { name: "Webhook 通知を有効にする" });
    assert.equal(await each.getAttribute("aria-checked"), "true");
    assert.equal(await enabled.getAttribute("aria-checked"), "false");
    await enabled.click();
    await each.click();
    const writes = [];
    page.on("request", r => {
      if (r.url().startsWith(origin + detail) && r.method() !== "GET") writes.push([r.method(), new URL(r.url()).pathname]);
    });
    const path = origin + detail + "/notifications";
    const success = status === 200;
    if (success) await loseResponse(page, path, status);
    if (status === 500) {
      await db.prepare(`CREATE TRIGGER injected_failure BEFORE UPDATE ON room_webhooks
        BEGIN SELECT RAISE(ABORT, 'injected failure'); END;`).run();
    }
    if (status === 409) await db.prepare("UPDATE room_webhooks SET encrypted_url='changed'").run();
    const outcome = success ? page.waitForEvent("requestfailed", r => r.url() === path && r.method() === "PUT")
      : page.waitForResponse(path);
    const refresh = page.waitForResponse(origin + detail);
    await button(page, "通知設定を保存").click();
    const [result, latest] = await Promise.all([outcome, refresh]);
    if (!success) assert.equal(result.status(), status);
    assert.equal(latest.status(), 200);
    const warning = page.getByRole("alert").filter({ hasText: "通知設定" });
    await warning.waitFor();
    assert.match(await warning.innerText(), status === 409
      ? /^通知設定が変更されていたため保存しませんでした/
      : /^通知設定の保存結果を確認できませんでした/);
    const stored = await db.prepare(`SELECT enabled, json_extract(notify_config_json,'$.onEveryPlay') AS each
      FROM rooms JOIN room_webhooks ON room_webhooks.room_id=rooms.id WHERE rooms.id='room'`).first();
    assert.deepEqual(writes, [["PUT", detail + "/notifications"]]);
    assert.deepEqual(stored, { enabled: Number(success), each: Number(!success) });
    assert.equal(await enabled.getAttribute("aria-checked"), String(success));
    assert.equal(await each.getAttribute("aria-checked"), String(!success));
  });
}

for (const lost of ["未着", "応答喪失", "失効", "別の管理者"]) {
  test("作成の確認期限後は下書きを保って一覧だけを更新する　" + lost, async t => {
    const { db, page, origin } = await fixture(t, { room: false, narrow: true });
    const startedAt = Date.now();
    await page.clock.setFixedTime(startedAt);
    await page.goto(origin + "/dashboard");
    const fields = page.locator("form input");
    await fields.first().fill("下書き");
    await fields.nth(1).fill("仮の合言葉");
    const create = button(page, "作成してメンバーを招待");
    const url = origin + "/api/rooms";
    let writes = 0;
    await page.route(url, async route => {
      if (route.request().method() === "GET") return route.fallback();
      writes++;
      if (lost === "応答喪失" && writes === 1) assert.equal((await localResponse(route)).status(), 201);
      await route.abort();
    });
    await create.click();
    await page.getByRole("alert").filter({ hasText: /作成結果を確認/ }).waitFor();
    await page.clock.setFixedTime(startedAt + 86_400_000);
    await create.click();
    await page.getByText(/確認期限が過ぎました/).waitFor();
    const refresh = button(page, "ルーム一覧を更新");
    if (lost === "失効") await page.context().clearCookies();
    if (lost === "別の管理者") await page.route(origin + "/api/auth/me", route => route.fulfill({
      json: { user: { id: "other", name: "別の管理者", email: "other@example.invalid" } },
    }));
    if (lost === "失効" || lost === "別の管理者") {
      await refresh.click();
      await page.getByRole("link", { name: "ログインし直す" }).waitFor();
      assert.equal(await fields.count(), 0);
      assert.equal(writes, 1);
      return;
    }
    await page.route(url, unavailable, { times: 1 });
    await refresh.click();
    await page.getByText(/一覧を更新できません/).waitFor();
    assert.equal(await page.getByText("まだルームがありません").count(), 0);
    assert.equal(await fields.first().inputValue(), "下書き");
    assert.equal(await fields.nth(1).inputValue(), "仮の合言葉");
    await refresh.click();
    await page.getByText(/一覧を更新しました/).waitFor();
    await page.getByText(lost === "未着" ? "まだルームがありません" : "下書き", { exact: true }).first().waitFor();
    assert.equal(await fields.first().inputValue(), "下書き");
    assert.equal(await fields.nth(1).inputValue(), "仮の合言葉");
    assert.equal(await create.isDisabled(), true);
    assert.equal(await button(page, "＋ 新しいルームを作る").count(), 0);
    await fields.first().fill("別のルーム");
    let confirmations = 0;
    page.on("dialog", d => ++confirmations === 1 ? void d.dismiss() : void d.accept());
    await create.click();
    assert.equal(confirmations, 1);
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM rooms").first("n"), Number(lost === "応答喪失"));
    assert.equal(writes, 1);
    await create.click();
    await page.getByRole("alert").filter({ hasText: /作成結果を確認/ }).waitFor();
    assert.equal(confirmations, 2);
    assert.equal(writes, 2);
  });
}

for (const lost of ["未着", "応答喪失", "401の本文が読めない", "失効", "別の管理者"]) {
  test("アカウント削除後はログイン状態だけを調べる　" + lost, async t => {
    const { page, origin, db } = await fixture(t, { room: false, narrow: true });
    await page.goto(origin + "/dashboard");
    const draft = page.locator('form input[type="text"]');
    await draft.first().fill("下書き");
    await draft.nth(1).fill("仮の合言葉");
    await button(page, "アカウントを削除").click();
    const password = page.locator('input[type="password"]');
    await password.fill("入力中");
    let writes = 0;
    await page.route(origin + "/api/auth/account", async route => {
      writes++;
      if (lost === "401の本文が読めない") return route.fulfill({ status: 401, body: "{" });
      if (lost === "応答喪失") assert.equal((await localResponse(route)).status(), 200);
      await route.abort();
    });
    const remove = button(page, "完全に削除する");
    page.once("dialog", d => void d.dismiss());
    await remove.click();
    assert.equal(writes, 0);
    page.once("dialog", d => void d.accept());
    await remove.click();
    const check = button(page, "ログイン状態を確認");
    assert.match(await page.getByRole("alert").innerText(), /削除できたか分かりません/);
    await check.waitFor();
    assert.equal(await password.count(), 0);
    assert.equal(await remove.count(), 0);
    assert.equal(await draft.first().evaluate(el => !!el.closest("[inert]")), true);
    const me = origin + "/api/auth/me";
    let reads = 0;
    page.on("request", req => {
      if (req.url() === me) {
        assert.equal(req.method(), "GET");
        reads++;
      }
    });
    await page.route(me, unavailable, { times: 1 });
    await check.click();
    await page.getByText(/ログイン状態を確認できません/).waitFor();
    assert.equal(await draft.first().inputValue(), "下書き");
    assert.equal(await draft.nth(1).inputValue(), "仮の合言葉");
    assert.equal(await draft.first().evaluate(el => !!el.closest("[inert]")), true);
    if (lost === "失効") await page.context().clearCookies();
    if (lost === "別の管理者") await page.route(me, route => route.fulfill({
      json: { user: { id: "other", name: "別の管理者", email: "other@example.invalid" } },
    }));
    await check.click();
    if (lost === "未着" || lost === "401の本文が読めない") {
      await page.getByText(/同じアカウントでログイン中/).waitFor();
      assert.equal(await draft.first().inputValue(), "下書き");
      assert.equal(await draft.nth(1).inputValue(), "仮の合言葉");
      assert.equal(await draft.first().evaluate(el => !!el.closest("[inert]")), false);
      await button(page, "アカウントを削除").click();
      assert.equal(await password.inputValue(), "");
      page.once("dialog", d => void d.dismiss());
      await remove.click();
    } else {
      await page.getByRole("link", { name: "ログインし直す" }).waitFor();
      assert.equal(await draft.count(), 0);
      assert.match(await page.getByRole("alert").innerText(), /削除の結果は確認できません/);
    }
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM users").first("n"), Number(lost !== "応答喪失"));
    assert.equal(reads, 2);
    assert.equal(writes, 1);
  });
}

test("招待URLのコピーが成功したルームだけ手動の案内を消す", async t => {
  const { page, db, origin } = await fixture(t, { narrow: true });
  await db.prepare("INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at) VALUES ('room2','host','lab2','別室','{}',1)").run();
  await page.addInitScript(() => {
    let count = 0;
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {
      if (++count < 4) throw new Error("Denied");
    } } });
    document.execCommand = () => false;
  });
  await page.goto(origin + "/dashboard");
  const row = name => page.getByRole("heading", { name, exact: true }).locator("../../..");
  const first = row("確認用ルーム"), second = row("別室");
  await button(page, "＋ 新しいルームを作る").click();
  const name = page.locator("form input").first();
  await name.fill("下書き");
  await page.route(origin + "/api/rooms", r => r.abort(), { times: 1 });
  await button(page, "作成してメンバーを招待").click();
  const creation = page.getByRole("alert").filter({ hasText: /作成結果を確認/ });
  await creation.waitFor();
  for (const room of [first, second, first]) {
    await button(room, "招待URLをコピー").click();
    await room.getByRole("alert").waitFor();
    const url = room.getByRole("alert").locator("span");
    assert.match(await url.innerText(), room === first ? /\/r\/lab$/ : /\/r\/lab2$/);
    await url.click();
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), await url.innerText());
    assert.equal(await button(room, "URLをコピー済み").count(), 0);
  }
  await button(first, "招待URLをコピー").click();
  await button(first, "URLをコピー済み").waitFor();
  assert.equal(await first.getByRole("alert").count(), 0);
  assert.equal(await second.getByRole("alert").count(), 1);
  assert.equal(await creation.count(), 1);
  assert.equal(await name.inputValue(), "下書き");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
});

test("アカウント削除の完了を確認したらログアウトしてトップに戻る", async t => {
  const { page, origin, db } = await fixture(t, { room: false });
  await page.goto(origin + "/dashboard");
  await button(page, "アカウントを削除").click();
  page.once("dialog", d => void d.accept());
  await button(page, "完全に削除する").click();
  await page.waitForURL(origin + "/");
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM users").first("n"), 0);
  assert.equal((await page.context().cookies()).some(c => c.name === "dakenbu_session"), false);
});

test("明示的にキャンセルすれば作成欄を開き直して新しいルームを作れる", async t => {
  const { db, page, origin } = await fixture(t, { room: false });
  await page.goto(origin + "/dashboard");
  const form = page.locator("form input");
  const open = button(page, "＋ 新しいルームを作る");
  await form.first().fill("入力中");
  await button(page, "キャンセル").click();
  await open.click();
  assert.equal(await form.first().inputValue(), "");
  await form.first().fill("確認用の部屋");
  await button(page, "作成してメンバーを招待").click();
  await page.waitForURL(/\/dashboard\/rooms\/[^/]+\?setup=invite/);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM rooms").first("n"), 1);
});

test("ルーム作成の応答が失われても同じ1室に戻れる", async t => {
  const { db, page, origin } = await fixture(t, { room: false });
  await page.goto(origin + "/dashboard");
  const form = page.locator("form input");
  await form.first().fill("確認用の部屋");
  await form.nth(1).fill("確認用");
  const startedAt = Date.now();
  await page.clock.setFixedTime(startedAt);
  const create = button(page, "作成してメンバーを招待");
  const writes = await loseResponse(page, origin + "/api/rooms", 201);
  await create.click();
  await page.getByRole("alert").filter({ hasText: /作成結果を確認/ }).waitFor();
  const id = await db.prepare("SELECT id FROM rooms").first("id");
  assert.equal(writes(), 1);
  await form.first().clear();
  await form.nth(1).clear();
  await form.first().fill("別の部屋");
  page.once("dialog", dialog => void dialog.dismiss());
  await create.click();
  assert.equal(writes(), 1);
  await form.first().fill("確認用の部屋");
  await form.nth(1).fill("確認用");
  const me = page.waitForResponse(origin + "/api/auth/me");
  await page.evaluate(() => window.dispatchEvent(new Event("dakenbu-session-changed")));
  await me;
  await page.clock.setFixedTime(startedAt + 86_399_999);
  await create.click();
  await page.waitForURL(origin + "/dashboard/rooms/" + id + "?setup=invite");
  assert.equal(writes(), 2);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM rooms").first("n"), 1);
});

for (const destination of ["入室する", "基礎練習をする"]) {
  test("初回入室の再試行で部員を増やさない　" + destination, async t => {
    const { db, page, origin } = await fixture(t, { admin: false });
    await page.goto(origin + "/r/lab");
    await page.locator("[name=nickname]").fill("確認用");
    const writes = await loseResponse(page, origin + "/api/r/lab/join", 201);
    await button(page, "入室する").click();
    await page.getByRole("alert").filter({ hasText: /結果を確認/ }).waitFor();
    const saved = await db.prepare("SELECT id FROM room_members").first("id");
    assert.ok(saved);
    assert.equal(writes(), 1);
    await button(page, destination).click();
    if (destination === "入室する") await page.getByText("名前変更").waitFor();
    else await page.waitForURL(origin + "/r/lab/training");
    assert.equal(writes(), 2);
    assert.deepEqual((await db.prepare("SELECT id FROM room_members").all()).results, [{ id: saved }]);
  });
}

for (const [path, chunk] of [
  ["/open/quantum", "ChallengePage"], ["/live", "TemporaryRoom"], ["/r/lab/live", "RoomLivePage"],
  ["/live/" + "x".repeat(22), "RoomLivePage"],
  ["/training", "TrainingPage"],
]) {
  test(chunk + " の取得失敗から復帰できる " + (path.startsWith("/live/") ? "一時招待" : path), async t => {
    const { page, origin } = await fixture(t, { narrow: true });
    const pattern = "**/" + chunk + "-*.js";
    await page.route(pattern, r => r.fulfill({ status: 404, body: "missing" }));
    await page.goto(origin + path);
    await page.getByRole("alert").filter({ hasText: /読み込めません/ }).waitFor();
    assert.ok(!(await page.locator("#root").innerText()).includes("x".repeat(22)));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await retry(page).focus();
    await page.keyboard.press("Enter");
    const reload = button(page, "ページを再読み込み");
    await reload.waitFor();
    await page.unroute(pattern);
    const loaded = page.waitForResponse(r => r.ok() && r.url().includes("/" + chunk + "-"));
    await reload.click();
    await loaded;
    await page.waitForFunction(() => !document.querySelector(".page-loading") &&
      !!document.querySelector("#root")?.textContent.trim());
    assert.equal(await reload.count(), 0);
  });
}

for (const [path, url, message] of [
  ["/api/auth/me", adminPage, "ログイン状態"], ["/api/rooms", "/dashboard", "ルーム一覧"],
  [detail, adminPage, "ルーム設定"],
]) {
  test(message + " の取得失敗は未ログイン・0件と区別して同じURLで再試行する", async t => {
    const { page, origin } = await fixture(t, { narrow: true });
    await page.clock.install();
    await page.route(origin + path, unavailable, { times: 1 });
    await page.goto(origin + url);
    await page.getByRole("alert").filter({ hasText: message }).waitFor();
    await page.clock.fastForward(60000);
    assert.equal(page.url(), origin + url);
    assert.doesNotMatch(await page.locator("main").innerText(), /まだルームがありません|新しいルームを作る|読み込み中/);
    await retry(page).click();
    await page.getByText("確認用ルーム", { exact: true }).first().waitFor();
    if (url === adminPage) await button(page, "＋ カスタム問題集を作る").waitFor();
    assert.equal(page.url(), origin + url);
  });
}

for (const target of ["作成", "保存"]) {
  test("ログイン期限後の" + target + "は操作を止めてログインに戻せる", async t => {
    const { page, origin, db } = await fixture(t);
    if (target === "作成") {
      await page.goto(origin + "/dashboard");
      await button(page, "＋ 新しいルームを作る").click();
      await page.locator("form input[required]").first().fill("追加");
    } else {
      await page.goto(origin + "/dashboard/rooms/room?tab=settings");
      await button(page, "有効にしてキーを発行").click();
      await page.getByLabel("番付APIキー", { exact: true }).waitFor();
      await page.locator("form input[required]").first().fill("更新");
    }
    await page.context().clearCookies();
    await button(page, target === "作成" ? "作成してメンバーを招待" : "基本設定を保存").click();
    const login = page.getByRole("link", { name: "ログインし直す" });
    await login.waitFor();
    assert.equal(await page.locator("main form").count(), 0);
    assert.equal(await page.getByLabel("番付APIキー", { exact: true }).count(), 0);
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM rooms").first("n"), 1);
    assert.equal(await db.prepare("SELECT name FROM rooms").first("name"), "確認用ルーム");
    await login.click();
    await page.getByRole("main").locator("form").first().waitFor();
    assert.equal(page.url(), origin + "/login");
  });
}

test("削除済みルームの404は一覧へ戻れる", async t => {
  const { page, origin } = await fixture(t, { room: false });
  await page.goto(origin + adminPage);
  await page.getByRole("link", { name: "ルーム一覧に戻る" }).click();
  await page.getByText("まだルームがありません").waitFor();
  assert.equal(page.url(), origin + "/dashboard");
});

test("ログアウト後に届いた本人確認の応答で前の管理画面を取り戻さない", { timeout: 30000 }, async t => {
  const { page, origin } = await fixture(t);
  await page.goto(origin + adminPage);
  const room = page.getByText("確認用ルーム", { exact: true });
  const login = page.getByRole("main").locator("form").first();
  await room.first().waitFor();
  const held = Promise.withResolvers();
  await page.route(origin + "/api/auth/me", held.resolve, { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event("dakenbu-session-changed")));
  await page.getByText("認証確認中…").waitFor();
  const route = await held.promise;
  const request = route.request();
  const before = await localResponse(route);
  try {
    assert.equal(before.status(), 200);
    assert.equal((await before.json()).user?.id, "host");
    assert.equal(await room.first().isVisible(), false);
    const other = await page.context().newPage();
    await other.goto(origin + "/about");
    await other.evaluate(() => localStorage.setItem("dakenbu_logout", String(Date.now())));
    await page.waitForURL(origin + "/login");
    await login.waitFor();
    await page.bringToFront();
  } finally {
    await route.fulfill({ response: before }).catch(() => assert.ok(request.failure(), "本人確認の中断"));
  }
  // A fulfilled route can still be waiting in the browser's network queue.
  const response = await request.response();
  if (response) {
    assert.equal(response.status(), 200);
    await response.finished();
  } else assert.ok(request.failure());
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(page.url(), origin + "/login");
  assert.ok(await login.isVisible());
  assert.equal(await room.count(), 0);
});

test("保存後の再取得に失敗したら古い画面を止め、書き込みを繰り返さない", async t => {
  const { page, origin } = await fixture(t);
  await page.goto(origin + "/dashboard/rooms/room?tab=settings");
  await button(page, "有効にしてキーを発行").click();
  const key = page.getByLabel("番付APIキー", { exact: true });
  await key.waitFor();
  await key.evaluate(input => { input.dataset.before = "original"; });
  await page.locator("form input[required]").first().fill("新しいルーム名");
  let writes = 0;
  page.on("request", request => {
    if (request.url() === origin + detail && request.method() === "PATCH") writes++;
  });
  const denied = route => route.request().method() === "GET" ? unavailable(route) : route.continue();
  await page.route(origin + detail, denied);
  await button(page, "基本設定を保存").click();
  await page.getByRole("alert").filter({ hasText: "最新の設定を取得できません" }).waitFor();
  assert.ok(await key.evaluate(input => !!input.closest("[inert]")));
  assert.equal(await unknownKeyInAccessibilityTree(page), false);
  await page.unroute(origin + detail, denied);
  await retry(page).click();
  await page.getByText("新しいルーム名", { exact: true }).first().waitFor();
  assert.ok(await key.evaluate(input => input.dataset.before === "original" && !!input.value && !input.closest("[inert]")));
  assert.equal(writes, 1);
});

test("トップのデモは15秒で待機を終え、再試行して練習に戻れる", async t => {
  const { page, origin } = await fixture(t, { admin: false, narrow: true });
  await page.clock.install();
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const url = origin + "/api/demo/packs";
  await page.route(url, async route => {
    await hold;
    await route.abort("failed").catch(() => {});
  }, { times: 1 });
  try {
    const request = page.waitForRequest(url);
    await page.goto(origin + "/");
    await request;
    await page.clock.fastForward(15001);
    await button(page.locator(".home-demo"), "お題を再読み込み").click();
    await button(page, "日常のことばで試す").waitFor();
  } finally { release(); }
});

test("一括取込で読めないCSVを選んでも下書きが残り、確認した問題だけを追加する", async t => {
  const { page, origin, db } = await fixture(t, { narrow: true });
  await db.batch([
    db.prepare("INSERT INTO word_packs(id,room_id,title,created_at) VALUES ('words','room','旧演習',0)"),
    db.prepare(`INSERT INTO words(id,pack_id,display,reading,sort_order) VALUES
      ('w1','words','論文','ろんぶん',0),('w2','words','理論','りろん',1),('w3','words','実験','じっけん',2)`),
  ]);
  const words = async () => (await db.prepare("SELECT * FROM words ORDER BY sort_order").all()).results;
  const before = await words();
  await page.goto(origin + adminPage);
  await button(page, "編集").click();
  const title = page.getByPlaceholder(/例：機械学習研究室/);
  await title.fill("新しい演習");
  await button(page, "CSV / AI出力から一括取込").click();
  const draft = "下書き,したがき,メモ\n問題,もんだい";
  const field = page.getByLabel("CSV・TSV・Markdown 表を貼り付け");
  const file = page.locator("input[type=file]");
  const useDraft = button(page, "元の入力を使う");
  const useFile = button(page, "CSVに置き換えて編集");
  const confirm = page.getByRole("button", { name: /有効な .*問を取り込む/ });
  const choose = (buffer, name = "test.csv") => file.setInputFiles({ name, mimeType: "text/csv", buffer });
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      if (this.name === "io.csv") return Promise.reject(new DOMException("unavailable", "NotReadableError"));
      if (this.name === "slow.csv") return new Promise(resolve => { window.finishRead = () => resolve(read.call(this)); });
      return read.call(this);
    };
  });
  const failures = [
    [Buffer.alloc(256 * 1024 + 1), "256 KB"],
    [Buffer.of(0xff), "UTF-8"],
    [Buffer.from("紙,かみ"), "ファイルを読み込めません", false, "io.csv"],
    [Buffer.from(" \n"), "問題の行がありません"],
    [Buffer.from("表示,よみ\n"), "問題の行がありません"],
    [Buffer.from("本,ほん," + "あ".repeat(81)), "解説は80文字以内", "invalid"],
    [Buffer.from("読みなし"), "よみがなが空です", "invalid"],
    [Buffer.from("本,ほん\n".repeat(198)), "あと 197 問", "overflow"],
  ];
  for (const [bytes, reason, editable, name] of failures) {
    await field.fill("");
    await choose(bytes, name);
    if (editable === "invalid") {
      await page.getByText(reason, { exact: false }).waitFor();
    } else {
      await page.getByRole("alert").filter({ hasText: reason }).waitFor();
    }
    assert.equal(await field.inputValue(), editable ? bytes.toString() : "");
    assert.equal(await useDraft.count(), 0);
    assert.equal(await confirm.isDisabled(), true);

    await field.fill(draft);
    await choose(bytes, name);
    await useDraft.waitFor();
    assert.ok((await page.getByRole("alert").innerText()).includes(reason), reason);
    assert.equal(await field.inputValue(), draft);
    assert.equal(await title.inputValue(), "新しい演習");
    assert.equal(await confirm.isDisabled(), true);
    assert.equal(await useFile.count(), editable ? 1 : 0);
    await useDraft.click();
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.equal(await confirm.isEnabled(), true);
  }
  await choose(Buffer.from("本,ほん\n".repeat(198)));
  await useFile.click();
  assert.equal(await field.inputValue(), "本,ほん\n".repeat(198));
  assert.equal(await confirm.isDisabled(), true);
  await field.fill("本,ほん");
  assert.equal(await confirm.isEnabled(), true);
  await choose(Buffer.of(0xff));
  await useDraft.waitFor();
  const atLimit = Buffer.alloc(256 * 1024, " ");
  atLimit.write("本,ほん\n".repeat(197));
  await choose(atLimit);
  await button(page, "有効な 197 問を取り込む").waitFor();
  assert.equal(await confirm.isEnabled(), true);
  assert.equal(await page.getByRole("alert").count(), 0);
  await field.fill(draft);
  await choose(Buffer.from("誤り"));
  await useDraft.waitFor();
  await field.fill("本,ほん");
  assert.equal(await useDraft.count(), 0);
  assert.equal(await confirm.isEnabled(), true);
  await choose(Buffer.from("誤り"));
  await useFile.click();
  assert.equal(await field.inputValue(), "誤り");
  assert.equal(await confirm.isDisabled(), true);
  await field.fill(draft);
  await choose(Buffer.from("紙,かみ,資料\n読みなし"), "slow.csv");
  await page.waitForFunction(() => window.finishRead);
  for (const item of [file, field, confirm, button(page, "サンプルを挿入")]) assert.equal(await item.isDisabled(), true);
  await page.evaluate(() => window.finishRead());
  await button(page, "有効な 1 問を取り込む").waitFor();
  await page.getByText(/エラー 1 行/).waitFor();
  await confirm.click();
  await field.waitFor({ state: "detached" });
  assert.equal(await page.getByPlaceholder(/^表示（/).count(), 4);
  assert.equal(await page.getByPlaceholder(/^表示（/).last().inputValue(), "紙");
  assert.equal(await title.inputValue(), "新しい演習");
  assert.deepEqual(await words(), before);
  const saved = page.waitForResponse(r => r.request().method() === "PUT" && r.url() === origin + detail + "/packs/words");
  await button(page, "問題集を保存").click();
  assert.equal((await saved).status(), 200);
  const after = await words();
  assert.deepEqual(after.map(row => row.display), ["論文", "理論", "実験", "紙"]);
  assert.equal(after[3].reading, "かみ");
  assert.equal(after[3].hint, "資料");
});

async function unknownKeyInAccessibilityTree(page) {
  const session = await page.context().newCDPSession(page);
  try {
    const { nodes } = await session.send("Accessibility.getFullAXTree");
    return nodes.some(node => !node.ignored && node.role?.value === "StaticText" &&
      node.name?.value.includes("番付APIの変更結果が分かりません"));
  } finally { await session.detach(); }
}

for (const action of ["有効にしてキーを発行", "キーを再発行", "無効にする"]) {
  test("番付APIの応答を失った後は下書きを残して設定だけを取得する　" + action, async t => {
    const { page, origin, db } = await fixture(t, { narrow: true });
    await page.goto(origin + "/dashboard/rooms/room?tab=settings");
    const form = page.locator("form input[required]").first();
    const issue = "有効にしてキーを発行";
    if (action !== issue) {
      await button(page, issue).click();
      await page.getByLabel("番付APIキー").waitFor();
      page.once("dialog", dialog => void dialog.accept());
    }
    await form.fill("変更中");
    const passcode = page.getByPlaceholder("変更する場合のみ入力");
    await passcode.fill("編集中");
    const writes = await loseResponse(page, origin + detail + "/ranking-key", 200);
    await page.route(origin + detail, unavailable, { times: 1 });
    await button(page, action).click();
    await retry(page).waitFor();
    await page.getByRole("heading", { name: /番付API 未確認/ }).waitFor();
    assert.equal(await unknownKeyInAccessibilityTree(page), true);
    assert.ok(await page.getByRole("alert").evaluate(el => document.activeElement?.contains(el) && !el.closest("[inert]")));
    assert.equal(await page.getByLabel("番付APIキー").count(), 0);
    assert.equal(await form.evaluate(el => !!el.closest("[inert]")), true);
    await retry(page).click();
    const active = action !== "無効にする";
    await page.getByText(active ? /新しいキーが有効/ : /再取得しました。番付APIは無効/).waitFor();
    assert.equal(await page.getByLabel("番付APIキー").count(), 0);
    assert.equal(await page.getByText(/未確認|画面を再読み込み/).count(), 0);
    assert.equal(await unknownKeyInAccessibilityTree(page), false);
    assert.equal(await form.inputValue(), "変更中");
    assert.equal(await passcode.inputValue(), "編集中");
    assert.equal(await form.evaluate(el => !!el.closest("[inert]")), false);
    assert.equal(writes(), 1);
    assert.equal(await db.prepare("SELECT ranking_api_key_hash IS NOT NULL AS active FROM rooms").first("active"),
      Number(active));
  });
}
